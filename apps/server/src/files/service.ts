import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { finished } from 'node:stream/promises'
import {
  cleanFileName,
  cleanFolder,
  DELETE_AFTER,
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
  newId,
  type PreviewKind,
  parseFrontmatter,
  patchFrontmatter,
  previewKind,
  SPACE_LAYOUT,
  untrashedPath,
} from '@hotsauce/format'
import { ulid } from 'ulid'
import { isMemberEmail, type Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { type Change, formatCommitMessage, type GitStore, withVia } from '../git/index.js'
import type { Index } from '../index/index.js'
import { type AudioStore, LocalAudioStore, R2AudioStore } from '../meetings/audio/index.js'
import { type SpaceService, TEAM_SPACE } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'
import { type Extracted, extractText } from './extract.js'

export const MAX_FILE_BYTES = 2 * 1024 ** 3
/** Each upload chunk; under the API's 12 MB body limit. */
export const CHUNK_BYTES = 8 * 1024 * 1024
/** The biggest PDF that PDF tools open: the browser holds a few copies of it while it works. */
export const MAX_PDF_TOOL_BYTES = 300 * 1024 * 1024
export const MAX_CHUNKS = Math.ceil(MAX_FILE_BYTES / CHUNK_BYTES)
const MAX_LIST = 5000
/** An upload nobody finished in this long was abandoned; its chunks are removed. */
const ABANDONED_MS = 24 * 3_600_000
/** Free space the data volume keeps for git and SQLite: uploads stop below it. */
const MIN_FREE_BYTES = 1024 ** 3
const MAX_OPEN_UPLOADS = 20
const URL_WINDOW_SECONDS = 3600
const WRITE_ATTEMPTS = 3
const FILE_ID = /^[0-9A-Z]{26}$/
/** The longest a file may ask to live before it deletes itself. */
export const MAX_DELETE_AFTER_DAYS = 365
const EXPIRE_EVERY_MS = 3_600_000
/** The first pass waits a moment, so a server that starts with a wrong clock isn't trusted at once. */
const FIRST_EXPIRE_MS = 60_000

export interface FileView {
  id: string
  space: string
  path: string
  name: string
  folder: string
  size: number
  mime: string
  sha256: string
  preview: PreviewKind
  createdAt: string
  createdBy: string
  updatedAt: string
  textStatus: FileFrontmatter['text']
  /** The share link's token while sharing is on. */
  shareToken: string | null
  /** When the server deletes the file by itself (ISO), or null for a file that stays. */
  deleteAfter: string | null
  blobOid: string
  /** Where the bytes are in the object store. */
  key: string
}

export interface FolderListing {
  space: string
  folder: string
  /** Direct subfolders of `folder`, as full paths. */
  folders: string[]
  files: FileView[]
}

interface UploadMeta {
  id: string
  owner: string
  space: string
  folder: string
  name: string
  mime: string
  size: number
  createdAt: number
  deleteAfterDays?: number
}

export interface FilesDeps {
  git: GitStore
  index: Pick<Index, 'listFiles' | 'search' | 'listSpaces'>
  spaces: Pick<SpaceService, 'visibleSpaces' | 'canAccess'>
  syncer: Pick<Syncer, 'afterHeadChanged'>
  /** Where the bytes go; null means Files isn't available on this server. */
  store: AudioStore | null
  dataDir: string
  now?: () => Date
  freeBytes?: () => Promise<number>
  /** Told about each file the server deleted because its time was up (its link goes too). */
  onExpired?: (file: FileView) => void
}

/** Hotsauce Files' locally stored bytes: the path every signed request to them starts with. */
export const FILE_MEDIA_PREFIX = '/api/files/media/'

export interface LocalMedia {
  path: string
  size: number
  mime: string
  name: string
  inline: boolean
}

/**
 * Hotsauce Files on the server (ARCHITECTURE §18): bytes in the object store, one pointer file
 * per file in Git, listed from the index. Every write is a commit authored by the member, but
 * for a file deleting itself (§18.6): that one is "Hotsauce" with the uploader's address.
 */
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
    const known = new Set<string>(await this.#savedFolders(space))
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
    return createHmac('sha256', this.#mediaKey)
      .update(`${space}\n${id}\n${exp}\n${download ? 1 : 0}`)
      .digest('base64url')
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
    const expected = Buffer.from(this.#sign(req.space, req.id, req.exp, req.download))
    const given = Buffer.from(req.sig)
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw refused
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
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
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
    const hash = createHash('sha256')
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
      const sha256 = hash.digest('hex')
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
        await this.#store()
          .delete(key)
          .catch(() => {})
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
      const sha256 = createHash('sha256').update(input.bytes).digest('hex')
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
        await this.#store()
          .delete(key)
          .catch(() => {})
        throw err
      }
      return (await this.#read(input.space, pointer.id)).view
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
      const share = on ? randomBytes(18).toString('base64url') : undefined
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
    if (!got || got.size > max) return null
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
    for (const f of this.#records(space).filter((f) => isInFolder(f.folder, a))) {
      const cur = await this.#read(space, f.id)
      changes.push({
        path: f.path,
        content: patchFrontmatter(cur.content, { folder: moved(f.folder) }),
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
    for (const f of this.#records(space).filter((f) => isInFolder(f.folder, clean))) {
      const cur = await this.#read(space, f.id)
      changes.push(...trashChanges(f.path, cur.content, this.#now()))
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
    const result = await this.#deps.git.commit(space, {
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
    if (result.status === 'conflict') {
      throw new HotsauceError('conflict', 'Someone changed this file at the same time; try again')
    }
    await this.#deps.syncer.afterHeadChanged(space)
  }

  async #savedFolders(space: string): Promise<string[]> {
    try {
      const { content } = await this.#deps.git.readFile(space, FILES_FOLDERS_PATH)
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

  async #ensureRoom(size: number): Promise<void> {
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
    if (free - copies * (size + pending) < MIN_FREE_BYTES) {
      throw new HotsauceError(
        'conflict',
        'The server’s disk is too full for this upload right now. Try a smaller file, or ask an admin to add storage.',
      )
    }
  }
}

async function readMeta(dir: string): Promise<UploadMeta | null> {
  try {
    return JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8')) as UploadMeta
  } catch {
    return null
  }
}

function chunkCount(size: number): number {
  return Math.max(1, Math.ceil(size / CHUNK_BYTES))
}

function notShared(): HotsauceError {
  return new HotsauceError('not_found', 'This link has been turned off, or the file was deleted')
}

function isoNow(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function isDue(deleteAfter: string | null, now: number): boolean {
  if (deleteAfter === null || !DELETE_AFTER.test(deleteAfter)) return false
  const at = Date.parse(deleteAfter)
  return Number.isFinite(at) && at <= now
}

function foldersJson(folders: string[]): string {
  const unique = [...new Set(folders.map(cleanFolder).filter(Boolean))].sort()
  return `${JSON.stringify({ folders: unique }, null, 2)}\n`
}

function nameIn(content: string): string | null {
  try {
    const fm = FileFrontmatter.safeParse(parseFrontmatter(content).data)
    return fm.success ? fm.data.title : null
  } catch {
    return null
  }
}

function trashChanges(p: string, content: string, now: Date): Change[] {
  const day = now.toISOString().slice(0, 10)
  return [
    { path: p, content: null },
    { path: `${SPACE_LAYOUT.trash}/${day}-${newId().slice(-8)}/${p}`, content },
  ]
}

function toView(
  space: string,
  p: string,
  blobOid: string,
  frontmatter: Record<string, unknown> | null,
): FileView | null {
  const parsed = FileFrontmatter.safeParse(frontmatter ?? {})
  if (!parsed.success) return null
  const fm = parsed.data
  const id = p.slice('files/'.length, -'.md'.length)
  if (fm.id !== id) return null
  return {
    id,
    space,
    path: p,
    name: fm.title,
    folder: fm.folder,
    size: fm.size,
    mime: fm.mime,
    sha256: fm.sha256,
    preview: previewKind(fm.mime),
    createdAt: fm.created,
    createdBy: fm.created_by,
    updatedAt: fm.updated ?? fm.created,
    textStatus: fm.text,
    shareToken: fm.share ?? null,
    deleteAfter: fm.delete_after ?? null,
    blobOid,
    // Always from the id: a pointer's own `key` is never trusted to name what it reads.
    key: fileStoreKey(fm.id),
  }
}
