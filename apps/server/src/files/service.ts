import { once } from 'node:events'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { finished } from 'node:stream/promises'
import {
  cleanFileName,
  cleanFolder,
  FILES_FOLDERS_PATH,
  FileFrontmatter,
  FrontmatterError,
  fileIdOf,
  fileMimeType,
  filePointerPath,
  fileStoreKey,
  folderAncestors,
  isInFolder,
  newFilePointer,
  parseFrontmatter,
  patchFrontmatter,
  SPACE_LAYOUT,
  untrashedPath,
} from '@hotsauce/format'
import { ulid } from 'ulid'
import { isMemberEmail, type Principal } from '../auth/index.js'
import {
  createHasher,
  hmacBytes,
  randomBytes,
  randomToken,
  safeEqual,
  hash as sha256Hex,
} from '../crypto/index.js'
import { HotsauceError } from '../errors.js'
import { type Change, formatCommitMessage, type GitStore, withVia } from '../git/index.js'
import { type AudioStore, LocalAudioStore, R2AudioStore } from '../meetings/audio/index.js'
import { TEAM_SPACE } from '../spaces/index.js'
import { type Extracted, extractText } from './extract.js'
import {
  ABANDONED_MS,
  CHUNK_BYTES,
  chunkCount,
  EXPIRE_EVERY_MS,
  FILE_ID,
  FILE_MEDIA_PREFIX,
  FIRST_EXPIRE_MS,
  type FilesDeps,
  type FileView,
  type FolderListing,
  foldersJson,
  isDue,
  isoNow,
  type LocalMedia,
  MAX_CHUNKS,
  MAX_DELETE_AFTER_DAYS,
  MAX_FILE_BYTES,
  MAX_LIST,
  MAX_OPEN_UPLOADS,
  MAX_PDF_TOOL_BYTES,
  MIN_FREE_BYTES,
  nameIn,
  notShared,
  readMeta,
  toView,
  trashChanges,
  type UploadMeta,
  URL_WINDOW_SECONDS,
  WRITE_ATTEMPTS,
} from './helpers.js'

export {
  CHUNK_BYTES,
  FILE_MEDIA_PREFIX,
  type FilesDeps,
  type FileView,
  type FolderListing,
  type LocalMedia,
  MAX_CHUNKS,
  MAX_DELETE_AFTER_DAYS,
  MAX_FILE_BYTES,
  MAX_PDF_TOOL_BYTES,
}

/**
 * Hotsauce Files on the server (ARCHITECTURE §18): bytes in the object store, one pointer file
 * per file in Git, listed from the index. Every write is a commit authored by the member, but
 * for a file deleting itself (§18.6): that one is "Hotsauce" with the uploader's address.
 */
/** Pointers per `cat-file --batch` read: 100 × 200k characters stays far below git's output cap. */
const READ_BATCH = 100

export class Files {
  readonly #deps: FilesDeps
  readonly #now: () => Date
  readonly #uploadRoot: string
  readonly #mediaKey = randomBytes(32)
  #swept = 0
  #expireTimer: NodeJS.Timeout | null = null
  #expiring: Promise<number> | null = null
  #first: NodeJS.Timeout | null = null
  #stopping = false
  /** Uploads being finished now, and the last few finished, so a repeat complete is safe. */
  readonly #completing = new Map<string, { owner: string; job: Promise<FileView> }>()
  readonly #completed = new Map<string, { owner: string; space: string; fileId: string }>()

  constructor(deps: FilesDeps) {
    this.#deps = deps
    this.#now = deps.now ?? (() => new Date())
    this.#uploadRoot = path.join(deps.dataDir, 'file-uploads')
  }

  get available(): boolean {
    return this.#deps.store !== null
  }

  // ── reads ────────────────────────────────────────────────────────────────

  /** One folder of one space: its subfolders and files. With `q`, matches anywhere in the space. */
  async list(
    principal: Principal,
    opts: { space?: string | undefined; folder?: string | undefined; q?: string | undefined },
  ): Promise<FolderListing> {
    const space = opts.space ?? TEAM_SPACE
    this.#assertAccess(principal, space)
    const folder = cleanFolder(opts.folder ?? '')
    const all = this.#records(space)
    const q = opts.q?.trim()
    if (q) {
      const hits = this.#deps.index.search(q, { spaces: [space], kinds: ['file'], limit: 200 })
      const byPath = new Map(all.map((f) => [f.path, f]))
      const nameHits = all.filter((f) => f.name.toLowerCase().includes(q.toLowerCase()))
      const seen = new Set<string>()
      const files: FileView[] = []
      for (const f of [...nameHits, ...hits.map((h) => byPath.get(h.path))]) {
        if (f && !seen.has(f.path) && isInFolder(f.folder, folder)) {
          seen.add(f.path)
          files.push(f)
        }
      }
      return { space, folder, folders: [], files }
    }
    const known = new Set<string>(await this.#savedFolders(space, { cached: true }))
    for (const f of all) for (const a of folderAncestors(f.folder)) known.add(a)
    const depth = folder === '' ? 0 : folder.split('/').length
    const folders = [...known]
      .filter((f) => isInFolder(f, folder) && f !== folder && f.split('/').length === depth + 1)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }))
    const files = all
      .filter((f) => f.folder === folder)
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
      )
    return { space, folder, folders, files }
  }

  /** The member's most recent files across their spaces. */
  async recent(principal: Principal, limit = 50): Promise<FileView[]> {
    const spaces = await this.#deps.spaces.visibleSpaces(principal)
    return spaces
      .flatMap((s) => this.#records(s.name))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
  }

  /** Every file in the member's spaces (Tidy's duplicate check, docs/PLAN-tidy.md). */
  async all(principal: Principal): Promise<FileView[]> {
    const spaces = await this.#deps.spaces.visibleSpaces(principal)
    return spaces.flatMap((s) => this.#records(s.name))
  }

  async get(principal: Principal, space: string, id: string): Promise<FileView> {
    this.#assertAccess(principal, space)
    return (await this.#read(space, id)).view
  }

  /**
   * A PDF's bytes through this server, for PDF tools in the browser (docs/PLAN-pdf-tools.md):
   * the presigned R2 address is on another origin, which the page can't read. Refuses anything
   * but a PDF, and one over MAX_PDF_TOOL_BYTES.
   */
  async pdf(
    principal: Principal,
    space: string,
    id: string,
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number }> {
    const view = await this.get(principal, space, id)
    if (view.mime !== 'application/pdf' && view.preview !== 'pdf') {
      throw new HotsauceError('bad_request', 'That file isn’t a PDF')
    }
    if (view.size > MAX_PDF_TOOL_BYTES) {
      throw new HotsauceError('bad_request', 'This PDF is too big for PDF tools (over 300 MB)')
    }
    const got = await this.#store().get(fileStoreKey(id))
    if (!got) throw new HotsauceError('not_found', 'The file’s contents are missing')
    if (got.size > MAX_PDF_TOOL_BYTES) {
      await got.body.cancel().catch(() => {})
      throw new HotsauceError('bad_request', 'This PDF is too big for PDF tools (over 300 MB)')
    }
    return { body: got.body, size: got.size }
  }

  /**
   * Streams a stored file's bytes for server-side consumers (e.g. transcribing an audio/video
   * file into a meeting note), enforcing space access, optional filename validation, and a byte cap.
   */
  async openMedia(
    principal: Principal,
    space: string,
    id: string,
    opts: { maxBytes?: number; validateFile?: (file: FileView) => void } = {},
  ): Promise<{ file: FileView; body: ReadableStream<Uint8Array>; size: number }> {
    const file = await this.get(principal, space, id)
    opts.validateFile?.(file)
    if (file.size <= 0) {
      throw new HotsauceError('bad_request', 'That file is empty')
    }
    if (opts.maxBytes !== undefined && file.size > opts.maxBytes) {
      throw new HotsauceError(
        'bad_request',
        `This file is too big to transcribe (over ${Math.round(opts.maxBytes / (1024 * 1024))} MB)`,
        { status: 413 },
      )
    }
    const got = await this.#store().get(fileStoreKey(id))
    if (!got) throw new HotsauceError('not_found', 'The file’s contents are missing')
    if (opts.maxBytes !== undefined && got.size > opts.maxBytes) {
      await got.body.cancel().catch(() => {})
      throw new HotsauceError(
        'bad_request',
        `This file is too big to transcribe (over ${Math.round(opts.maxBytes / (1024 * 1024))} MB)`,
        { status: 413 },
      )
    }
    return { file, body: got.body, size: got.size > 0 ? got.size : file.size }
  }

  /** The text pulled from the file, as the pointer keeps it. */
  async text(principal: Principal, space: string, id: string): Promise<string> {
    this.#assertAccess(principal, space)
    return (await this.#read(space, id)).body.trim()
  }

  /** A file by its share token, for any signed-in member. */
  async shared(token: string): Promise<FileView> {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw notShared()
    for (const space of this.#allSpaceNames()) {
      for (const row of this.#deps.index.listFiles({ space, kind: 'file' })) {
        if (row.frontmatter?.share !== token) continue
        const id = row.path.slice('files/'.length, -'.md'.length)
        // Re-read from Git so a revoke is honored even before the index catches up.
        const file = await this.#read(space, id).catch(() => null)
        if (file?.view.shareToken === token) return file.view
      }
    }
    throw notShared()
  }

  /**
   * URLs the browser can open without Hotsauce's credentials (an <img> or <video> can't send a
   * bearer token): presigned R2 in production, so bytes never pass through this server;
   * HMAC-signed and served here with the local store. Only made for someone already allowed.
   */
  async urls(view: FileView): Promise<{ contentUrl: string; downloadUrl: string }> {
    const store = this.#store()
    if (store instanceof R2AudioStore) {
      const sign = (inline: boolean) =>
        store.presignGet(view.key, {
          windowSeconds: URL_WINDOW_SECONDS,
          ...(inline ? { inline: view.mime } : { download: view.name }),
          now: this.#now(),
        })
      const downloadUrl = await sign(false)
      return { contentUrl: view.preview === 'none' ? downloadUrl : await sign(true), downloadUrl }
    }
    const local = (download: boolean) => {
      const windowMs = URL_WINDOW_SECONDS * 1000
      const exp = (Math.floor(this.#now().getTime() / windowMs) + 2) * (windowMs / 1000)
      const params = new URLSearchParams({ exp: String(exp) })
      if (download) params.set('download', '1')
      params.set('sig', this.#sign(view.space, view.id, exp, download))
      return `${FILE_MEDIA_PREFIX}${encodeURIComponent(view.space)}/${view.id}?${params}`
    }
    return { contentUrl: local(false), downloadUrl: local(true) }
  }

  #sign(space: string, id: string, exp: number, download: boolean): string {
    return hmacBytes(
      this.#mediaKey,
      `${space}\n${id}\n${exp}\n${download ? 1 : 0}`,
      'sha256',
    ).toString('base64url')
  }

  /** The bytes behind a signed URL from `urls`; not_found for a bad or expired signature. */
  async localMedia(req: {
    space: string
    id: string
    exp: number
    sig: string
    download: boolean
  }): Promise<LocalMedia> {
    const refused = new HotsauceError('not_found', 'This link has expired; reload the page')
    const store = this.#deps.store
    if (!(store instanceof LocalAudioStore)) throw refused
    const expected = this.#sign(req.space, req.id, req.exp, req.download)
    if (!safeEqual(expected, req.sig)) throw refused
    if (req.exp * 1000 < this.#now().getTime()) throw refused
    const view = (await this.#read(req.space, req.id).catch(() => null))?.view
    if (!view) throw refused
    const file = store.pathOf(view.key)
    const size = (await stat(file).catch(() => null))?.size
    if (size === undefined) throw refused
    const inline = !req.download && view.preview !== 'none'
    return { path: file, size, mime: view.mime, name: view.name, inline }
  }

  // ── uploads ──────────────────────────────────────────────────────────────

  async startUpload(
    principal: Principal,
    input: {
      space: string
      folder?: string | undefined
      name: string
      size: number
      mime?: string | undefined
      /** Days until the file deletes itself (docs/PLAN-screenshots.md R1); absent keeps it. */
      deleteAfterDays?: number | undefined
    },
  ): Promise<{ id: string; chunkBytes: number; chunks: number }> {
    this.#store()
    this.#assertAccess(principal, input.space)
    const days = input.deleteAfterDays
    if (
      days !== undefined &&
      !(Number.isInteger(days) && days >= 1 && days <= MAX_DELETE_AFTER_DAYS)
    ) {
      throw new HotsauceError(
        'bad_request',
        `A file can delete itself after 1 to ${MAX_DELETE_AFTER_DAYS} days`,
      )
    }
    if (!Number.isInteger(input.size) || input.size < 0 || input.size > MAX_FILE_BYTES) {
      throw new HotsauceError('bad_request', 'A file can be at most 2 GB', { status: 413 })
    }
    await this.#sweep()
    const open = await this.#openUploads(principal.email)
    if (open >= MAX_OPEN_UPLOADS) {
      throw new HotsauceError('conflict', 'Too many uploads at once; wait for some to finish')
    }
    await this.#ensureRoom(input.size)
    const name = cleanFileName(input.name)
    const meta: UploadMeta = {
      id: ulid(),
      owner: principal.email.toLowerCase(),
      space: input.space,
      folder: cleanFolder(input.folder ?? ''),
      name,
      mime: fileMimeType(name, input.mime),
      size: input.size,
      createdAt: this.#now().getTime(),
      ...(days !== undefined ? { deleteAfterDays: days } : {}),
    }
    const dir = this.#uploadDir(meta.id)
    await mkdir(dir, { recursive: true })
    const tmpMeta = path.join(dir, 'meta.json.tmp')
    await writeFile(tmpMeta, JSON.stringify(meta))
    await rename(tmpMeta, path.join(dir, 'meta.json'))
    return { id: meta.id, chunkBytes: CHUNK_BYTES, chunks: chunkCount(meta.size) }
  }

  async putChunk(principal: Principal, id: string, seq: number, bytes: Uint8Array): Promise<void> {
    const meta = await this.#upload(principal, id)
    const chunks = chunkCount(meta.size)
    if (!Number.isInteger(seq) || seq < 0 || seq >= chunks) {
      throw new HotsauceError('bad_request', `This upload has chunks 0 to ${chunks - 1}`)
    }
    const expected = seq === chunks - 1 ? meta.size - seq * CHUNK_BYTES : CHUNK_BYTES
    if (bytes.length !== expected) {
      throw new HotsauceError('bad_request', `Chunk ${seq} should be ${expected} bytes`)
    }
    const file = path.join(this.#uploadDir(id), `${String(seq).padStart(6, '0')}.part`)
    const tmp = `${file}.${randomToken(4, 'hex')}.tmp`
    await writeFile(tmp, bytes)
    await rename(tmp, file)
  }

  /**
   * Joins the chunks, hashes and reads the file, stores it and commits its pointer. A repeat call
   * (a retry, a second tab) waits for the first and gets the same file; a failure keeps the
   * chunks so it can be retried.
   */
  async completeUpload(principal: Principal, id: string, via?: string): Promise<FileView> {
    const owner = principal.email.toLowerCase()
    const done = this.#completed.get(id)
    if (done && done.owner === owner) {
      return (await this.#read(done.space, done.fileId)).view
    }
    const running = this.#completing.get(id)
    if (running) {
      if (running.owner !== owner) {
        throw new HotsauceError('not_found', 'That upload isn’t there any more')
      }
      return running.job
    }
    const job = this.#complete(principal, id, via).finally(() => this.#completing.delete(id))
    this.#completing.set(id, { owner, job })
    return job
  }

  async #complete(principal: Principal, id: string, via?: string): Promise<FileView> {
    const meta = await this.#upload(principal, id)
    this.#assertAccess(principal, meta.space)
    const dir = this.#uploadDir(id)
    const chunks = chunkCount(meta.size)
    const present = new Set(await readdir(dir))
    const missing: number[] = []
    for (let s = 0; s < chunks; s++) {
      if (!present.has(`${String(s).padStart(6, '0')}.part`)) missing.push(s)
    }
    if (missing.length > 0) {
      throw new HotsauceError(
        'conflict',
        `Chunks ${missing.slice(0, 10).join(', ')} haven’t arrived`,
      )
    }
    const whole = path.join(dir, 'whole')
    const hash = createHasher('sha256')
    const out = createWriteStream(whole)
    try {
      for (let s = 0; s < chunks; s++) {
        const part = path.join(dir, `${String(s).padStart(6, '0')}.part`)
        for await (const chunk of createReadStream(part)) {
          hash.update(chunk as Buffer)
          if (!out.write(chunk)) await once(out, 'drain')
        }
      }
      out.end()
      await finished(out)
      const size = (await stat(whole)).size
      if (size !== meta.size)
        throw new HotsauceError('bad_request', 'The upload’s size doesn’t match')
      const sha256 = hash.digestHex()
      const extracted: Extracted = await extractText(whole, meta.name, meta.mime, size)
      const pointer = newFilePointer({
        name: meta.name,
        folder: meta.folder,
        size,
        sha256,
        mime: meta.mime,
        createdBy: principal.email,
        created: isoNow(this.#now()),
        deleteAfter: meta.deleteAfterDays
          ? isoNow(new Date(this.#now().getTime() + meta.deleteAfterDays * 86_400_000))
          : undefined,
        text: extracted.status === 'extracted' ? extracted.text : null,
        textStatus: extracted.status,
      })
      const key = fileStoreKey(pointer.id)
      await this.#store().put(key, createReadStream(whole), size, meta.mime)
      try {
        await this.#commit(principal, meta.space, {
          changes: [{ path: pointer.path, content: pointer.text }],
          verb: 'upload',
          title: meta.name,
          via,
        })
      } catch (err) {
        if (!(await this.#committedInHead(meta.space, pointer.path))) {
          await this.#store()
            .delete(key)
            .catch(() => {})
        }
        throw err
      }
      this.#remember(id, { owner: meta.owner, space: meta.space, fileId: pointer.id })
      await rm(dir, { recursive: true, force: true })
      return (await this.#read(meta.space, pointer.id)).view
    } finally {
      out.destroy()
      // On failure the chunks stay for a retry (the sweep removes them after a day).
      await rm(whole, { force: true })
    }
  }

  /**
   * Stores a small file for Hotsauce Forms (an answer's upload, ARCHITECTURE §21): hashed, text read,
   * put to the store and its pointer committed by `author`. The caller has checked who may write
   * to `space`; a signed-out person answering a public form has no principal of their own.
   */
  async storeFormFile(
    author: Pick<Principal, 'name' | 'email'>,
    input: {
      space: string
      folder: string
      name: string
      mime?: string
      bytes: Uint8Array
      /** The text already read from it (Links reads a PDF itself); else Files reads it. */
      extracted?: Extracted
    },
    via?: string,
  ): Promise<FileView> {
    this.#store()
    await this.#ensureRoom(input.bytes.length)
    const name = cleanFileName(input.name)
    const mime = fileMimeType(name, input.mime)
    const dir = path.join(this.#uploadRoot, `form-${ulid()}`)
    await mkdir(dir, { recursive: true })
    const whole = path.join(dir, 'whole')
    try {
      await writeFile(whole, input.bytes)
      const size = input.bytes.length
      const sha256 = sha256Hex(input.bytes)
      const extracted: Extracted = input.extracted ?? (await extractText(whole, name, mime, size))
      const pointer = newFilePointer({
        name,
        folder: cleanFolder(input.folder),
        size,
        sha256,
        mime,
        createdBy: author.email,
        created: isoNow(this.#now()),
        text: extracted.status === 'extracted' ? extracted.text : null,
        textStatus: extracted.status,
      })
      const key = fileStoreKey(pointer.id)
      await this.#store().put(key, createReadStream(whole), size, mime)
      try {
        await this.#commit(author, input.space, {
          changes: [{ path: pointer.path, content: pointer.text }],
          verb: 'upload',
          title: name,
          via,
        })
      } catch (err) {
        if (!(await this.#committedInHead(input.space, pointer.path))) {
          await this.#store()
            .delete(key)
            .catch(() => {})
        }
        throw err
      }
      return (await this.#read(input.space, pointer.id)).view
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  /**
   * Stores imported files (e.g. from Google Drive) into a space the member can access, as one
   * commit. Each of `sources` is loaded in turn and set aside on the volume; one that fails to
   * load (or to read) is answered with its error, and the rest go on, except that a `forbidden`
   * error stops the import. Before each is set aside the disk is checked for it and every one
   * before it, so a full disk refuses the whole import before it fills the volume. Then every
   * object is put, and one commit adds every pointer. If a put or the commit fails, the objects this call put
   * are deleted (no other object is touched) and the error is thrown.
   */
  async storeImportedFiles(
    principal: Principal,
    input: {
      space: string
      folder: string
      sources: Array<() => Promise<{ name: string; mime?: string | undefined; bytes: Uint8Array }>>
    },
    via?: string,
  ): Promise<Array<{ file: FileView } | { error: unknown }>> {
    this.#assertAccess(principal, input.space)
    const store = this.#store()
    const folder = cleanFolder(input.folder)
    const dir = path.join(this.#uploadRoot, `import-${ulid()}`)
    await mkdir(dir, { recursive: true })
    try {
      type Ready = {
        pointer: { id: string; path: string; text: string }
        whole: string
        name: string
        mime: string
        size: number
      }
      const results: Array<Ready | { error: unknown }> = []
      let setAside = 0
      for (const [i, load] of input.sources.entries()) {
        let loaded: Awaited<ReturnType<typeof load>>
        try {
          loaded = await load()
        } catch (err) {
          if (err instanceof HotsauceError && err.code === 'forbidden') throw err
          results.push({ error: err })
          continue
        }
        const size = loaded.bytes.length
        // Checked before the bytes go on the volume, for this file and those before it. The files
        // already set aside have taken their first copy out of the free space.
        await this.#ensureRoom(setAside + size, setAside)
        try {
          const name = cleanFileName(loaded.name)
          const mime = fileMimeType(name, loaded.mime)
          const whole = path.join(dir, String(i))
          await writeFile(whole, loaded.bytes)
          setAside += size
          const extracted: Extracted = await extractText(whole, name, mime, size)
          const pointer = newFilePointer({
            name,
            folder,
            size,
            sha256: sha256Hex(loaded.bytes),
            mime,
            createdBy: principal.email,
            created: isoNow(this.#now()),
            text: extracted.status === 'extracted' ? extracted.text : null,
            textStatus: extracted.status,
          })
          results.push({ pointer, whole, name, mime, size })
        } catch (err) {
          results.push({ error: err })
        }
      }
      const ready = results.flatMap((r) => ('pointer' in r ? [r] : []))
      if (ready.length > 0) {
        const put: Array<{ key: string; path: string }> = []
        try {
          for (const { pointer, whole, mime, size } of ready) {
            const key = fileStoreKey(pointer.id)
            await store.put(key, createReadStream(whole), size, mime)
            put.push({ key, path: pointer.path })
          }
          const only = ready.length === 1 ? ready[0] : undefined
          await this.#commit(principal, input.space, {
            changes: ready.map(({ pointer }) => ({ path: pointer.path, content: pointer.text })),
            verb: 'upload',
            title: only ? only.name : `${ready.length} files`,
            via,
          })
        } catch (err) {
          for (const item of put) {
            if (!(await this.#committedInHead(input.space, item.path))) {
              await store.delete(item.key).catch(() => {})
            }
          }
          throw err
        }
      }
      const views = new Map(
        (
          await this.#readAll(
            input.space,
            ready.map(({ pointer }) => ({ id: pointer.id })),
          )
        ).map(({ view }) => [view.id, view]),
      )
      return results.map((r) => {
        if (!('pointer' in r)) return r
        const file = views.get(r.pointer.id)
        return file
          ? { file }
          : { error: new HotsauceError('not_found', `No file ${r.pointer.id}`) }
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  #remember(uploadId: string, done: { owner: string; space: string; fileId: string }): void {
    this.#completed.set(uploadId, done)
    if (this.#completed.size > 500) {
      const oldest = this.#completed.keys().next().value
      if (oldest !== undefined) this.#completed.delete(oldest)
    }
  }

  async cancelUpload(principal: Principal, id: string): Promise<void> {
    if (this.#completing.has(id) || this.#completed.has(id)) return
    await this.#upload(principal, id)
    await rm(this.#uploadDir(id), { recursive: true, force: true })
  }

  // ── writes ───────────────────────────────────────────────────────────────

  /** Renames a file, moves it to another folder, or both. */
  async update(
    principal: Principal,
    space: string,
    id: string,
    patch: { name?: string | undefined; folder?: string | undefined },
    via?: string,
  ): Promise<FileView> {
    this.#assertAccess(principal, space)
    const name = patch.name === undefined ? undefined : cleanFileName(patch.name)
    const folder = patch.folder === undefined ? undefined : cleanFolder(patch.folder)
    return this.#edit(principal, space, id, via, (cur) => {
      const fields: Record<string, unknown> = {}
      if (name !== undefined && name !== cur.view.name) {
        fields.title = name
        fields.mime = fileMimeType(name, cur.view.mime)
      }
      if (folder !== undefined && folder !== cur.view.folder) fields.folder = folder
      if (Object.keys(fields).length === 0) return null
      fields.updated = isoNow(this.#now())
      const verb = fields.title !== undefined ? 'rename' : 'move'
      return { text: patchFrontmatter(cur.content, fields), verb, title: name ?? cur.view.name }
    })
  }

  /** Turns the share link on (returning its token) or off. */
  async setShared(
    principal: Principal,
    space: string,
    id: string,
    on: boolean,
    via?: string,
  ): Promise<FileView> {
    this.#assertAccess(principal, space)
    return this.#edit(principal, space, id, via, (cur) => {
      if (on === (cur.view.shareToken !== null)) return null
      const share = on ? randomToken(18) : undefined
      return {
        text: patchFrontmatter(cur.content, { share }),
        verb: on ? 'share' : 'unshare',
        title: cur.view.name,
      }
    })
  }

  /** Keeps a file that was going to delete itself (docs/PLAN-screenshots.md R3). */
  async keep(principal: Principal, space: string, id: string, via?: string): Promise<FileView> {
    this.#assertAccess(principal, space)
    return this.#edit(principal, space, id, via, (cur) => {
      if (cur.view.deleteAfter === null) return null
      return {
        text: patchFrontmatter(cur.content, {
          delete_after: undefined,
          updated: isoNow(this.#now()),
        }),
        verb: 'keep',
        title: cur.view.name,
      }
    })
  }

  /**
   * Deletes every file whose time is up (R2): the pointer leaves Git without a stop in
   * `.trash/`, and the bytes leave the store, since the point is the space. Returns how many
   * went. A file that fails stays for the next pass.
   */
  async expire(): Promise<number> {
    if (!this.available) return 0
    if (this.#expiring) return this.#expiring
    this.#expiring = this.#expire().finally(() => {
      this.#expiring = null
    })
    return this.#expiring
  }

  async #expire(): Promise<number> {
    const now = this.#now().getTime()
    let gone = 0
    for (const space of this.#allSpaceNames()) {
      let due: FileView[]
      try {
        due = this.#records(space).filter((f) => isDue(f.deleteAfter, now))
      } catch (err) {
        console.warn(`[files] couldn't list ${space} for expired files`, err)
        continue
      }
      for (const listed of due) {
        if (this.#stopping) return gone
        try {
          // Read from Git again: the index may be a moment behind a Keep.
          const { view } = await this.#read(space, listed.id)
          if (!isDue(view.deleteAfter, now)) continue
          await this.#discard(
            { name: 'Hotsauce', email: view.createdBy },
            view,
            'expire',
            undefined,
          )
          gone++
        } catch (err) {
          console.warn(`[files] couldn't delete expired file ${listed.id} in ${space}`, err)
        }
      }
    }
    return gone
  }

  /**
   * Removes a file for good: the pointer leaves Git without a stop in `.trash/`, then the bytes
   * leave the store and the link goes. The commit comes first, so a refusal changes nothing.
   */
  async #discard(
    author: Pick<Principal, 'name' | 'email'>,
    view: FileView,
    verb: string,
    via: string | undefined,
  ): Promise<void> {
    await this.#commit(author, view.space, {
      changes: [{ path: view.path, content: null }],
      verb,
      title: view.name,
      via,
      unchanged: { path: view.path, blobOid: view.blobOid },
    })
    await this.#store()
      .delete(view.key)
      .catch((err) => console.warn(`[files] bytes of deleted file left at ${view.key}`, err))
    this.#deps.onExpired?.(view)
  }

  /** Deletes expired files a minute after start and every hour. */
  start(): void {
    if (this.#expireTimer) return
    const pass = () =>
      void this.expire().catch((err) => console.warn('[files] expiry pass failed', err))
    this.#first = setTimeout(pass, FIRST_EXPIRE_MS)
    this.#first.unref()
    this.#expireTimer = setInterval(pass, EXPIRE_EVERY_MS)
    this.#expireTimer.unref()
  }

  /** Stops the passes and waits for one in flight, so shutdown never cuts a commit short. */
  async close(): Promise<void> {
    this.#stopping = true
    if (this.#first) clearTimeout(this.#first)
    if (this.#expireTimer) clearInterval(this.#expireTimer)
    this.#first = null
    this.#expireTimer = null
    await this.#expiring?.catch(() => {})
  }

  /** Moves the pointer between the team space and the member's personal space. */
  async moveSpace(
    principal: Principal,
    space: string,
    id: string,
    to: string,
    via?: string,
    opts: {
      /** The folder it lands in; the top folder by default. */
      folder?: string
      /** A saved link's PDF goes wherever its link goes, whoever stored it (Links checks). */
      withLink?: boolean
    } = {},
  ): Promise<FileView> {
    this.#assertAccess(principal, space)
    this.#assertAccess(principal, to)
    if (to === space) return this.get(principal, space, id)
    const file = await this.#read(space, id)
    const target = (await this.#deps.spaces.visibleSpaces(principal)).find((s) => s.name === to)
    if (
      !opts.withLink &&
      target?.kind === 'personal' &&
      !isMemberEmail(principal, file.view.createdBy)
    ) {
      throw new HotsauceError(
        'forbidden',
        'Only the person who uploaded a team file can make it private',
      )
    }
    // Lands in the target's top folder (or the one asked for); the share link stays with the file.
    const text = patchFrontmatter(file.content, {
      folder: cleanFolder(opts.folder ?? ''),
      updated: isoNow(this.#now()),
    })
    await this.#commit(principal, to, {
      changes: [{ path: file.view.path, content: text }],
      verb: 'move in',
      title: file.view.name,
      via,
    })
    try {
      // Refused if someone changed it in the old space meanwhile; then the copy is taken back.
      await this.#commit(principal, space, {
        changes: [{ path: file.view.path, content: null }],
        verb: 'move out',
        title: file.view.name,
        via,
        unchanged: { path: file.view.path, blobOid: file.view.blobOid },
      })
    } catch (err) {
      await this.#commit(principal, to, {
        changes: [{ path: file.view.path, content: null }],
        verb: 'move back',
        title: file.view.name,
        via,
      }).catch(() => {})
      throw err
    }
    return (await this.#read(to, id)).view
  }

  /**
   * A stored file's bytes, for a saved link's PDF read again (docs/PLAN-links-pdfs.md R8). No
   * access check: Links has checked the link's space. Null when it's gone or over `max` bytes.
   */
  async bytes(space: string, id: string, max: number): Promise<Uint8Array | null> {
    const file = await this.#read(space, id).catch(() => null)
    if (!file || file.view.size > max) return null
    const got = await this.#store().get(fileStoreKey(id))
    if (!got) return null
    if (got.size > max) {
      await got.body.cancel().catch(() => {})
      return null
    }
    const chunks: Uint8Array[] = []
    let total = 0
    const reader = got.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > max) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
    return new Uint8Array(Buffer.concat(chunks))
  }

  /**
   * Streams a stored file's bytes directly without buffering the whole payload in RAM. No access
   * check: the caller (Send, Sign) has already verified access to the link or space.
   */
  async stream(
    space: string,
    id: string,
    max: number,
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number; sha256: string } | null> {
    const file = await this.#read(space, id).catch(() => null)
    if (!file || file.view.size > max) return null
    const got = await this.#store().get(fileStoreKey(id))
    if (!got) return null
    if (got.size > max) {
      await got.body.cancel().catch(() => {})
      return null
    }
    let seen = 0
    const bounded = got.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          seen += chunk.byteLength
          if (seen > max) {
            controller.error(new Error('Stored file exceeds maximum size'))
            return
          }
          controller.enqueue(chunk)
        },
      }),
    )
    return {
      body: bounded,
      size: got.size > 0 ? got.size : file.view.size,
      sha256: file.view.sha256,
    }
  }

  /**
   * A file's details for a server feature that has checked access itself (Sign, for a signer
   * with no account); null when it's gone.
   */
  async peek(space: string, id: string): Promise<FileView | null> {
    return (await this.#read(space, id).catch(() => null))?.view ?? null
  }

  /** Moves a file Sign stored to `.trash/` again, when the signing it was for didn't land. */
  async removeStored(
    author: Pick<Principal, 'name' | 'email'>,
    space: string,
    id: string,
  ): Promise<void> {
    const file = await this.#read(space, id)
    await this.#commit(author, space, {
      changes: trashChanges(file.view.path, file.content, this.#now()),
      verb: 'delete',
      title: file.view.name,
      via: undefined,
    })
  }

  /**
   * Moves the pointer to `.trash/`. The bytes stay in the store for now (see §18.5). Answers where
   * it went, or null for a file that was going to delete itself (it goes for good).
   */
  async remove(
    principal: Principal,
    space: string,
    id: string,
    via?: string,
  ): Promise<string | null> {
    this.#assertAccess(principal, space)
    const file = await this.#read(space, id)
    // A file that was going to delete itself anyway goes for good now, bytes and link too.
    if (file.view.deleteAfter !== null) {
      await this.#discard(principal, file.view, 'delete', via)
      return null
    }
    const changes = trashChanges(file.view.path, file.content, this.#now())
    await this.#commit(principal, space, {
      changes,
      verb: 'delete',
      title: file.view.name,
      via,
    })
    return changes[1]?.path ?? null
  }

  /**
   * Brings a file back from the trash path `remove` answered (Tidy, docs/PLAN-tidy.md R5): the
   * pointer goes back where it was; the bytes never left the store.
   */
  async restoreFromTrash(
    principal: Principal,
    space: string,
    trashPath: string,
    via?: string,
  ): Promise<FileView> {
    this.#assertAccess(principal, space)
    const p = untrashedPath(trashPath)
    const id = p ? fileIdOf(p) : null
    if (!p || !id) throw new HotsauceError('bad_request', `${trashPath} isn’t a trashed file`)
    if (await this.#has(space, p)) {
      throw new HotsauceError('conflict', `That file is already back in ${space}`)
    }
    let file: { content: string; blobOid: string }
    try {
      file = await this.#deps.git.readFile(space, trashPath)
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found')
        throw new HotsauceError('not_found', 'That file is no longer in the trash')
      throw err
    }
    // Only Files writes pointers (§18.3), and a pointer names bytes by id alone: anything else put
    // in the trash (a doc saved there by hand) must never come back as a pointer. So the trashed
    // copy must be one this member's own Files delete wrote, and still name the same file.
    const [last] = await this.#deps.git.log(space, { path: trashPath, limit: 1 })
    if (
      !last ||
      !last.message.startsWith('files: delete ') ||
      last.author.email.toLowerCase() !== principal.email.toLowerCase()
    ) {
      throw new HotsauceError('forbidden', 'Only a file you deleted in Files can come back')
    }
    let pointerId: string | null = null
    try {
      const fm = FileFrontmatter.safeParse(parseFrontmatter(file.content).data)
      pointerId = fm.success ? fm.data.id : null
    } catch {
      pointerId = null
    }
    if (pointerId !== id)
      throw new HotsauceError('bad_request', `${trashPath} isn’t a trashed file`)
    await this.#commit(principal, space, {
      changes: [
        { path: p, content: file.content },
        { path: trashPath, content: null },
      ],
      verb: 'restore',
      title: nameIn(file.content) ?? p,
      via,
      unchanged: { path: trashPath, blobOid: file.blobOid },
    })
    return (await this.#read(space, id)).view
  }

  async #has(space: string, p: string): Promise<boolean> {
    try {
      await this.#deps.git.readFile(space, p)
      return true
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found') return false
      throw err
    }
  }

  async createFolder(principal: Principal, space: string, folder: string, via?: string) {
    this.#assertAccess(principal, space)
    const clean = cleanFolder(folder)
    if (!clean) throw new HotsauceError('bad_request', 'A folder needs a name')
    const saved = await this.#savedFolders(space)
    if (saved.includes(clean)) return { folder: clean }
    await this.#commit(principal, space, {
      changes: [{ path: FILES_FOLDERS_PATH, content: foldersJson([...saved, clean]) }],
      verb: 'new folder',
      title: clean,
      via,
    })
    return { folder: clean }
  }

  /** Renames a folder: every file and folder under it moves, in one commit. */
  async renameFolder(principal: Principal, space: string, from: string, to: string, via?: string) {
    this.#assertAccess(principal, space)
    const a = cleanFolder(from)
    const b = cleanFolder(to)
    if (!a || !b) throw new HotsauceError('bad_request', 'A folder needs a name')
    if (a === b) return { folder: b }
    if (isInFolder(b, a))
      throw new HotsauceError('bad_request', 'A folder can’t move inside itself')
    const moved = (p: string) => (p === a ? b : `${b}${p.slice(a.length)}`)
    const changes: Change[] = []
    const inside = this.#records(space).filter((f) => isInFolder(f.folder, a))
    for (const { view: f, content } of await this.#readAll(space, inside)) {
      // Moved out of the folder in Git since the index last looked: leave it be.
      if (!isInFolder(f.folder, a)) continue
      changes.push({
        path: f.path,
        content: patchFrontmatter(content, { folder: moved(f.folder) }),
      })
    }
    const saved = await this.#savedFolders(space)
    const next = saved.map((s) => (isInFolder(s, a) ? moved(s) : s))
    if (!next.includes(b)) next.push(b)
    changes.push({ path: FILES_FOLDERS_PATH, content: foldersJson(next) })
    await this.#commit(principal, space, {
      changes,
      verb: 'rename folder',
      title: `${a} → ${b}`,
      via,
    })
    return { folder: b }
  }

  /** Deletes a folder and everything in it (pointers go to `.trash/`), in one commit. */
  async removeFolder(principal: Principal, space: string, folder: string, via?: string) {
    this.#assertAccess(principal, space)
    const clean = cleanFolder(folder)
    if (!clean) throw new HotsauceError('bad_request', 'Choose a folder')
    const changes: Change[] = []
    const inside = this.#records(space).filter((f) => isInFolder(f.folder, clean))
    for (const { view: f, content } of await this.#readAll(space, inside)) {
      if (!isInFolder(f.folder, clean)) continue
      changes.push(...trashChanges(f.path, content, this.#now()))
    }
    const saved = await this.#savedFolders(space)
    const next = saved.filter((s) => !isInFolder(s, clean))
    if (next.length !== saved.length) {
      changes.push({ path: FILES_FOLDERS_PATH, content: foldersJson(next) })
    }
    if (changes.length === 0) return
    await this.#commit(principal, space, { changes, verb: 'delete folder', title: clean, via })
  }

  // ── internals ────────────────────────────────────────────────────────────

  #store(): AudioStore {
    if (!this.#deps.store) throw new HotsauceError('not_found', 'Files isn’t set up on this server')
    return this.#deps.store
  }

  #assertAccess(principal: Principal, space: string): void {
    if (!this.#deps.spaces.canAccess(principal, space)) {
      throw new HotsauceError('forbidden', `You don't have access to the space "${space}"`)
    }
  }

  #allSpaceNames(): string[] {
    const names = this.#deps.index.listSpaces().map((r) => r.name)
    return names.includes(TEAM_SPACE) ? names : [TEAM_SPACE, ...names]
  }

  #records(space: string): FileView[] {
    const out: FileView[] = []
    for (const row of this.#deps.index.listFiles({ space, kind: 'file' }).slice(0, MAX_LIST)) {
      const view = toView(space, row.path, row.blobOid, row.frontmatter)
      if (view) out.push(view)
    }
    return out
  }

  async #read(space: string, id: string) {
    if (!FILE_ID.test(id)) throw new HotsauceError('not_found', `No file ${id}`)
    const p = filePointerPath(id)
    let file: { content: string; blobOid: string }
    try {
      file = await this.#deps.git.readFile(space, p)
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found') {
        throw new HotsauceError('not_found', `No file ${id} in ${space}`)
      }
      throw err
    }
    return this.#pointer(space, p, file)
  }

  /**
   * The pointer text of each of `files`, in order, as `#read` gives it: read from Git at the local
   * HEAD (the commit `#read` reads), one `ls-tree` per 200 pointers and one `cat-file --batch`
   * rather than two git processes per file, and only these files' pointers. Which files are
   * listed still comes from the index; their content never does, since the index can lag Git and
   * a commit writes these contents over whatever is there. A pointer not found this way is read
   * with `#read`, so it fails the same way. Each `view` is the pointer as Git has it, so callers
   * see its folder at HEAD rather than the index's.
   */
  async #readAll(space: string, files: Pick<FileView, 'id'>[]) {
    const out: Array<{ view: FileView; content: string }> = []
    if (files.length === 0) return out
    const paths = files.flatMap((f) => (FILE_ID.test(f.id) ? [filePointerPath(f.id)] : []))
    const head = await this.#deps.git.headOid(space)
    const oids = await this.#deps.git.blobOids(space, head, paths)
    // In bounded batches: a pointer holds up to MAX_FILE_TEXT_CHARS of text, and one `cat-file`
    // answer past git's output cap would fail the whole rename or delete.
    const blobs = new Map<string, string>()
    const all = [...oids.values()]
    for (let i = 0; i < all.length; i += READ_BATCH) {
      for (const [oid, text] of await this.#deps.git.readBlobsBatch(
        space,
        all.slice(i, i + READ_BATCH),
      ))
        blobs.set(oid, text)
    }
    for (const f of files) {
      const p = filePointerPath(f.id)
      const blobOid = FILE_ID.test(f.id) ? oids.get(p) : undefined
      const content = blobOid ? blobs.get(blobOid) : undefined
      const cur =
        blobOid && content !== undefined
          ? this.#pointer(space, p, { content, blobOid })
          : await this.#read(space, f.id)
      out.push({ view: cur.view, content: cur.content })
    }
    return out
  }

  /** Checks that `file` is a Files pointer, as every read of one does. */
  #pointer(space: string, p: string, file: { content: string; blobOid: string }) {
    let parsed: ReturnType<typeof parseFrontmatter>
    try {
      parsed = parseFrontmatter(file.content)
    } catch (err) {
      if (err instanceof FrontmatterError) throw new HotsauceError('bad_request', err.message)
      throw err
    }
    const fm = FileFrontmatter.safeParse(parsed.data)
    const view = fm.success ? toView(space, p, file.blobOid, parsed.data) : null
    if (!fm.success || !view)
      throw new HotsauceError('bad_request', `${p} isn’t a file from the Files app`)
    return { content: file.content, body: parsed.body, fm: fm.data, view }
  }

  async #edit(
    principal: Principal,
    space: string,
    id: string,
    via: string | undefined,
    edit: (cur: {
      content: string
      view: FileView
    }) => { text: string; verb: string; title: string } | null,
  ): Promise<FileView> {
    for (let attempt = 1; ; attempt++) {
      const cur = await this.#read(space, id)
      const next = edit(cur)
      if (next === null) return cur.view
      try {
        await this.#commit(principal, space, {
          changes: [{ path: cur.view.path, content: next.text }],
          verb: next.verb,
          title: next.title,
          via,
          unchanged: { path: cur.view.path, blobOid: cur.view.blobOid },
        })
        return (await this.#read(space, id)).view
      } catch (err) {
        if (
          !(err instanceof HotsauceError && err.code === 'conflict') ||
          attempt >= WRITE_ATTEMPTS
        ) {
          throw err
        }
      }
    }
  }

  async #commit(
    principal: Pick<Principal, 'name' | 'email'>,
    space: string,
    args: {
      changes: Change[]
      verb: string
      title: string
      via: string | undefined
      unchanged?: { path: string; blobOid: string }
    },
  ): Promise<void> {
    let result: Awaited<ReturnType<GitStore['commit']>>
    try {
      result = await this.#deps.git.commit(space, {
        changes: args.changes,
        author: { name: principal.name, email: principal.email },
        message: withVia(
          formatCommitMessage({ app: 'files', verb: args.verb, title: args.title }),
          args.via,
        ),
        ...(args.unchanged ? { unchanged: args.unchanged } : {}),
        // Files makes its own share links, and only this service writes its pointers (§18.3).
        trusted: true,
      })
    } finally {
      // Right after any commit that may have written the saved folders, so the list reads it again.
      if (args.changes.some((c) => c.path === FILES_FOLDERS_PATH)) {
        this.#deps.cache?.clear(space, FILES_FOLDERS_PATH)
      }
    }
    if (result.status === 'conflict') {
      throw new HotsauceError('conflict', 'Someone changed this file at the same time; try again')
    }
    await this.#deps.syncer.afterHeadChanged(space).catch((err) => {
      console.warn(`files: index refresh failed after commit: ${(err as Error).message}`)
    })
  }

  /** True if `repoPath` is already present at local HEAD (e.g. commit landed before non-lease push_failed). */
  async #committedInHead(space: string, repoPath: string): Promise<boolean> {
    try {
      await this.#deps.git.readFile(space, repoPath)
      return true
    } catch {
      return false
    }
  }

  /**
   * The folders saved in folders.json, even empty ones. `cached` (the list) reads through the
   * HEAD-keyed cache; a write reads git, so what it commits starts from the file as it is now.
   * A missing, unreadable or malformed file is no folders; a read that fails is never cached.
   */
  async #savedFolders(space: string, opts: { cached?: boolean } = {}): Promise<string[]> {
    try {
      const { cache, git } = this.#deps
      const content =
        opts.cached && cache
          ? await cache.readFile(git, space, FILES_FOLDERS_PATH)
          : (await git.readFile(space, FILES_FOLDERS_PATH)).content
      if (content === null) return []
      const parsed = JSON.parse(content) as unknown
      const list = Array.isArray(parsed) ? parsed : (parsed as { folders?: unknown })?.folders
      return Array.isArray(list)
        ? [
            ...new Set(list.filter((f): f is string => typeof f === 'string').map(cleanFolder)),
          ].filter(Boolean)
        : []
    } catch {
      return []
    }
  }

  #uploadDir(id: string): string {
    if (!FILE_ID.test(id)) throw new HotsauceError('not_found', 'No such upload')
    return path.join(this.#uploadRoot, id)
  }

  async #upload(principal: Principal, id: string): Promise<UploadMeta> {
    const raw = await readFile(path.join(this.#uploadDir(id), 'meta.json'), 'utf8').catch(
      () => null,
    )
    const meta = raw ? (JSON.parse(raw) as UploadMeta) : null
    if (!meta || !isMemberEmail(principal, meta.owner)) {
      throw new HotsauceError('not_found', 'No such upload')
    }
    return meta
  }

  /** Every upload's record on the volume; unreadable ones are skipped. */
  async #uploadMetas(): Promise<UploadMeta[]> {
    const out: UploadMeta[] = []
    for (const id of await readdir(this.#uploadRoot).catch(() => [] as string[])) {
      const meta = await readMeta(path.join(this.#uploadRoot, id))
      if (meta) out.push(meta)
    }
    return out
  }

  async #openUploads(owner: string): Promise<number> {
    const who = owner.toLowerCase()
    return (await this.#uploadMetas()).filter((m) => m.owner === who).length
  }

  /** Removes uploads abandoned for a day; at most once an hour. */
  async #sweep(): Promise<void> {
    const now = this.#now().getTime()
    if (now - this.#swept < 3_600_000) return
    this.#swept = now
    for (const id of await readdir(this.#uploadRoot).catch(() => [] as string[])) {
      const dir = path.join(this.#uploadRoot, id)
      if (this.#completing.has(id)) continue
      const meta = await readMeta(dir)
      const created = meta
        ? meta.createdAt
        : await stat(dir).then(
            (st) => st.mtimeMs,
            () => 0,
          )
      if (now - created > ABANDONED_MS) await rm(dir, { recursive: true, force: true })
    }
  }

  /** `staged` is how much of `size` is already on the volume, so already out of the free space. */
  async #ensureRoom(size: number, staged = 0): Promise<void> {
    const free = this.#deps.freeBytes
      ? await this.#deps.freeBytes()
      : await statfs(this.#deps.dataDir).then(
          (s) => s.bavail * s.bsize,
          () => Number.POSITIVE_INFINITY,
        )
    // Chunks and the joined file both sit on the volume until the store has them (and the local
    // store keeps a third copy), for this upload and every other one still open.
    const copies = this.#deps.store instanceof LocalAudioStore ? 3 : 2
    const pending = (await this.#uploadMetas()).reduce((n, m) => n + m.size, 0)
    if (free + staged - copies * (size + pending) < MIN_FREE_BYTES) {
      throw new HotsauceError(
        'conflict',
        'The server’s disk is too full for this upload right now. Try a smaller file, or ask an admin to add storage.',
      )
    }
  }
}
