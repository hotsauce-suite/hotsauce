import { execFile } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises'
import { setPriority } from 'node:os'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { newId, parseFrontmatter } from '@hotsauce/format'
import { z } from 'zod'
import { isMemberEmail, type Principal } from '../auth/index.js'
import { type FfmpegPaths, probe } from '../clips/media.js'
import { readWav } from '../dictation/wav.js'
import { HotsauceError } from '../errors.js'
import { formatCommitMessage, type GitStore } from '../git/index.js'
import { KeyedMutex } from '../git/mutex.js'
import type { SpaceService } from '../spaces/index.js'
import type { AudioStore } from './audio/index.js'
import type { MeetingRetranscriber } from './cleanup/retranscriber.js'
import { attendeeLabel, type CaptureInput, keptAudioPath, keptAudioPointer } from './files.js'
import {
  putUploadedAudio,
  readMeetingFile,
  removeUnusedAudio,
  saveUploadedCapture,
} from './save-capture.js'
import type { SavedMeeting } from './session-store.js'
import { MAX_TITLE_LENGTH, meetingVocabulary } from './sessions.js'
import { DEFAULT_TEMPLATE, type MeetingTemplates } from './templates.js'
import { PCM_BYTES_PER_MS } from './transcriber/types.js'
import { assertTimeZone } from './zoned-time.js'

export const SUPPORTED_MEDIA_EXTENSIONS = [
  '.m4a',
  '.mp3',
  '.wav',
  '.ogg',
  '.flac',
  '.aac',
  '.webm',
  '.mp4',
  '.mov',
] as const

export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024
export const MAX_RECORDING_SECONDS = 4 * 60 * 60
export const MAX_PCM_BYTES = MAX_RECORDING_SECONDS * 32_000
export const MAX_OPEN_UPLOADS = 4
const MAX_CONCURRENT_EXTRACTS = 2
const MIN_FREE_DISK_BYTES = 128 * 1024 * 1024
const SWEEP_INTERVAL_MS = 60_000
const ABANDONED_UPLOAD_MS = 2 * 60 * 60_000
const FFMPEG_EXTRACT_TIMEOUT_MS = 10 * 60_000
const UPLOAD_ID = /^[0-9A-Z]{26}$/

const UploadMeta = z.object({
  id: z.string(),
  owner: z.string(),
  ownerName: z.string(),
  space: z.string(),
  filename: z.string(),
  ext: z.string(),
  title: z.string(),
  size: z.number().int().positive(),
  receivedBytes: z.number().int().min(0),
  nextIndex: z.number().int().min(0),
  template: z.string().optional(),
  keepAudio: z.boolean(),
  tz: z.string(),
  createdAt: z.string(),
  /** A saved note whose requested audio still needs uploading. */
  saved: z.object({ path: z.string(), transcriptPath: z.string() }).optional(),
})
type UploadMeta = z.infer<typeof UploadMeta>

export interface MeetingUploadsOptions {
  dataDir: string
  git: Pick<GitStore, 'commit' | 'readFile'>
  afterCommit: (space: string) => Promise<void>
  templates: Pick<MeetingTemplates, 'getTemplate'>
  spaces: Pick<SpaceService, 'visibleSpaces'>
  audioStore?: AudioStore | null
  retranscriber: MeetingRetranscriber | null
  ffmpeg: FfmpegPaths
  keyterms?: (principal: Principal) => string[]
  /** Tests: custom audio-to-PCM extractor instead of spawning ffmpeg. */
  extractPcm?: (inputPath: string, pcmPath: string) => Promise<{ bytes: number }>
  now?: () => Date
  log?: (message: string) => void
}

export type FileMediaOpener = (
  principal: Principal,
  space: string,
  id: string,
  opts?: { maxBytes?: number; validateFile?: (file: { name: string; size: number }) => void },
) => Promise<{
  file: { name: string; size: number }
  body: ReadableStream<Uint8Array>
  size: number
}>

/**
 * Transcribes uploaded audio/video files (chunked uploads from Meetings, or existing files from
 * Files) into standard meeting notes with diarized transcripts (docs/PLAN-meeting-upload-recording.md).
 */
export class MeetingUploads {
  readonly #root: string
  readonly #opts: MeetingUploadsOptions
  readonly #now: () => Date
  readonly #log: (message: string) => void
  #sweeper: ReturnType<typeof setInterval> | null = null
  readonly #ownerLocks = new KeyedMutex()
  readonly #uploadLocks = new KeyedMutex()
  readonly #completing = new Map<string, { owner: string; job: Promise<SavedMeeting> }>()
  readonly #activeTemps = new Set<string>()
  // Successful completion can race a dropped HTTP response. Keep only the result, never audio.
  readonly #completed = new Map<string, { owner: string; saved: SavedMeeting; expires: number }>()
  #extracting = 0
  readonly #extractQueue: Array<() => void> = []

  constructor(opts: MeetingUploadsOptions) {
    this.#opts = opts
    this.#root = path.join(opts.dataDir, 'meeting-uploads')
    this.#now = opts.now ?? (() => new Date())
    this.#log = opts.log ?? console.error
  }

  get available(): boolean {
    return this.#opts.retranscriber !== null
  }

  /** Cleans up abandoned uploads and orphaned temp dirs left behind by a previous process. */
  async recover(): Promise<number> {
    const removed = await this.#sweepAbandoned(true)
    if (!this.#sweeper) {
      this.#sweeper = setInterval(() => {
        void this.#sweepAbandoned().catch((err: unknown) => {
          this.#log(`meeting uploads: cleaning abandoned uploads failed: ${err}`)
        })
      }, SWEEP_INTERVAL_MS)
      this.#sweeper.unref()
    }
    return removed
  }

  close(): void {
    if (this.#sweeper) clearInterval(this.#sweeper)
    this.#sweeper = null
  }

  async start(
    principal: Principal,
    input: {
      filename: string
      size: number
      space?: string | undefined
      title?: string | undefined
      template?: string | undefined
      keepAudio?: boolean | undefined
      tz?: string | undefined
    },
  ): Promise<{ id: string; chunkSize: number }> {
    this.#assertAvailable()
    const ext = mediaExtension(input.filename)
    if (!ext) {
      throw new HotsauceError(
        'bad_request',
        `Unsupported file type. Upload ${SUPPORTED_MEDIA_EXTENSIONS.join(', ')}.`,
      )
    }
    if (!Number.isInteger(input.size) || input.size <= 0) {
      throw new HotsauceError('bad_request', 'That file is empty')
    }
    if (input.size > MAX_UPLOAD_BYTES) {
      throw new HotsauceError(
        'bad_request',
        `Recordings can be at most ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB`,
        { status: 413 },
      )
    }
    const tz = input.tz ?? 'UTC'
    assertTimeZone(tz)
    if (input.keepAudio && !this.#opts.audioStore) {
      throw new HotsauceError('bad_request', 'Keeping audio isn’t set up on this server')
    }
    const space = await this.#resolveSpace(principal, input.space)
    const template = await this.#opts.templates.getTemplate(
      principal,
      input.template ?? DEFAULT_TEMPLATE,
    )
    await this.#sweepAbandoned()
    await this.#ensureDiskSpace(input.size * 2)
    const owner = principal.email.toLowerCase()
    return this.#ownerLocks.run(owner, async () => {
      const open = await this.#countOpen(owner)
      if (open >= MAX_OPEN_UPLOADS) {
        throw new HotsauceError(
          'conflict',
          'You already have several uploads in progress. Wait for one to finish or cancel it.',
        )
      }
      const id = newId()
      const dir = this.#dir(id)
      const meta: UploadMeta = {
        id,
        owner,
        ownerName: principal.name,
        space,
        filename: path.basename(input.filename).slice(0, 260),
        ext,
        template: template.id,
        title: cleanTitle(input.title) || titleFromFilename(input.filename),
        size: input.size,
        receivedBytes: 0,
        nextIndex: 0,
        keepAudio: Boolean(input.keepAudio),
        tz,
        createdAt: this.#now().toISOString(),
      }
      this.#activeTemps.add(id)
      try {
        await mkdir(dir, { recursive: true })
        await this.#writeMeta(meta)
        await writeFile(this.#sourcePath(id, ext), new Uint8Array(0))
      } catch (err) {
        await rm(dir, { recursive: true, force: true }).catch(() => {})
        throw err
      } finally {
        this.#activeTemps.delete(id)
      }
      return { id, chunkSize: UPLOAD_CHUNK_BYTES }
    })
  }

  async putChunk(
    principal: Principal,
    id: string,
    index: number,
    chunk: Uint8Array,
  ): Promise<void> {
    this.#assertId(id)
    if (!Number.isInteger(index) || index < 0) {
      throw new HotsauceError('bad_request', 'Invalid chunk index')
    }
    if (chunk.byteLength === 0 || chunk.byteLength > UPLOAD_CHUNK_BYTES) {
      throw new HotsauceError(
        'bad_request',
        `Each chunk must be between 1 byte and ${Math.round(UPLOAD_CHUNK_BYTES / (1024 * 1024))} MB`,
        { status: chunk.byteLength > UPLOAD_CHUNK_BYTES ? 413 : 400 },
      )
    }
    await this.#uploadLocks.run(id, async () => {
      if (this.#completing.has(id)) {
        throw new HotsauceError('conflict', 'This upload is already being transcribed')
      }
      const meta = await this.#ownedMeta(principal, id)
      if (index !== meta.nextIndex) {
        throw new HotsauceError(
          'conflict',
          `Expected chunk ${meta.nextIndex}, received chunk ${index}`,
        )
      }
      if (meta.receivedBytes + chunk.byteLength > meta.size) {
        throw new HotsauceError('bad_request', 'Upload exceeded declared file size', {
          status: 413,
        })
      }
      await appendFile(this.#sourcePath(id, meta.ext), chunk)
      meta.receivedBytes += chunk.byteLength
      meta.nextIndex += 1
      await this.#writeMeta(meta)
    })
  }

  async complete(principal: Principal, id: string): Promise<SavedMeeting> {
    this.#assertId(id)
    const { job } = await this.#uploadLocks.run(id, async () => {
      const existing = this.#completing.get(id)
      if (existing) {
        if (!isMemberEmail(principal, existing.owner)) {
          throw new HotsauceError('forbidden', 'This upload belongs to someone else')
        }
        return { job: existing.job }
      }
      const receipt = this.#completed.get(id)
      if (receipt && receipt.expires > this.#now().getTime()) {
        if (!isMemberEmail(principal, receipt.owner)) {
          throw new HotsauceError('forbidden', 'This upload belongs to someone else')
        }
        const { space, path } = receipt.saved
        await this.#resolveSpace(principal, space)
        const note = await readMeetingFile(this.#opts.git, space, path)
        if (!note || parseFrontmatter(note.content).data.id !== id) {
          this.#completed.delete(id)
          throw new HotsauceError('not_found', 'The saved meeting moved or was deleted')
        }
        return { job: Promise.resolve(receipt.saved) }
      }
      const meta = await this.#ownedMeta(principal, id)
      await this.#resolveSpace(principal, meta.space)
      if (meta.receivedBytes !== meta.size) {
        throw new HotsauceError(
          'bad_request',
          `Upload is incomplete (${meta.receivedBytes} of ${meta.size} bytes received)`,
        )
      }
      const next = this.#finishUpload(principal, meta).finally(() => {
        this.#completing.delete(id)
      })
      this.#completing.set(id, { owner: meta.owner, job: next })
      return { job: next }
    })
    return job
  }

  async abort(principal: Principal, id: string): Promise<void> {
    this.#assertId(id)
    await this.#uploadLocks.run(id, async () => {
      const existing = this.#completing.get(id)
      if (existing) {
        if (!isMemberEmail(principal, existing.owner)) {
          throw new HotsauceError('forbidden', 'This upload belongs to someone else')
        }
        throw new HotsauceError('conflict', 'This upload is already being transcribed')
      }
      const meta = await this.#readMeta(id)
      if (!meta) return
      if (!isMemberEmail(principal, meta.owner)) {
        throw new HotsauceError('forbidden', 'This upload belongs to someone else')
      }
      await rm(this.#dir(id), { recursive: true, force: true })
    })
  }

  /** Deleting a saved note also revokes a failed upload's retry and removes its PCM. */
  async dropPendingAudio(space: string, id: string): Promise<void> {
    await this.#uploadLocks.run(id, async () => {
      await this.#completing.get(id)?.job.catch(() => {})
      if (this.#completed.get(id)?.saved.space === space) this.#completed.delete(id)
      const meta = await this.#readMeta(id)
      if (meta?.saved && meta.space === space) {
        await rm(this.#dir(id), { recursive: true, force: true })
      }
    })
  }

  /**
   * Transcribes an existing audio/video file already stored in Hotsauce Files without altering
   * the original file, saving the new meeting note in the same space.
   */
  async transcribeFile(
    principal: Principal,
    input: { space: string; id: string; tz?: string | undefined },
    openMedia: FileMediaOpener,
  ): Promise<SavedMeeting> {
    this.#assertAvailable()
    const tz = input.tz ?? 'UTC'
    assertTimeZone(tz)
    const space = await this.#resolveSpace(principal, input.space)
    let ext = ''
    const opened = await openMedia(principal, space, input.id, {
      maxBytes: MAX_UPLOAD_BYTES,
      validateFile: (file) => {
        const parsed = mediaExtension(file.name)
        if (!parsed) {
          throw new HotsauceError(
            'bad_request',
            `Unsupported file type. Transcribe ${SUPPORTED_MEDIA_EXTENSIONS.join(', ')} files.`,
          )
        }
        ext = parsed
      },
    })
    if (!ext) {
      const parsed = mediaExtension(opened.file.name)
      if (!parsed) {
        await opened.body.cancel().catch(() => {})
        throw new HotsauceError(
          'bad_request',
          `Unsupported file type. Transcribe ${SUPPORTED_MEDIA_EXTENSIONS.join(', ')} files.`,
        )
      }
      ext = parsed
    }
    await this.#ensureDiskSpace(Math.max(opened.size, opened.file.size) * 2)
    const tempId = newId()
    const dir = this.#dir(tempId)
    const sourcePath = this.#sourcePath(tempId, ext)
    this.#activeTemps.add(tempId)
    let streamConsumed = false
    try {
      await mkdir(dir, { recursive: true })
      let written = 0
      const limiter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          written += chunk.byteLength
          if (written > MAX_UPLOAD_BYTES) {
            cb(
              new HotsauceError(
                'bad_request',
                `This file is too big to transcribe (over ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB)`,
                { status: 413 },
              ),
            )
            return
          }
          cb(null, chunk)
        },
      })
      streamConsumed = true
      await pipeline(
        Readable.fromWeb(opened.body as import('node:stream/web').ReadableStream<Uint8Array>),
        limiter,
        createWriteStream(sourcePath),
      )
      if (written <= 0) {
        throw new HotsauceError('bad_request', 'That file is empty')
      }
      return await this.#transcribeSource(principal, {
        space,
        title: titleFromFilename(opened.file.name),
        sourcePath,
        pcmPath: path.join(dir, 'audio.pcm'),
        keepAudio: false,
        tz,
      })
    } finally {
      if (!streamConsumed) await opened.body.cancel().catch(() => {})
      this.#activeTemps.delete(tempId)
      await rm(dir, { recursive: true, force: true })
    }
  }

  // ── internals ────────────────────────────────────────────────────────

  async #finishUpload(principal: Principal, meta: UploadMeta): Promise<SavedMeeting> {
    const dir = this.#dir(meta.id)
    const pcmPath = path.join(dir, 'audio.pcm')
    const sourcePath = this.#sourcePath(meta.id, meta.ext)
    let pending = Boolean(meta.saved)
    try {
      const result = meta.saved
        ? await this.#retryAudio(meta, meta.saved, pcmPath)
        : await this.#transcribeSource(principal, {
            id: meta.id,
            space: meta.space,
            title: meta.title,
            template: meta.template,
            sourcePath,
            pcmPath,
            keepAudio: meta.keepAudio,
            tz: meta.tz,
          })
      if (result.audioFailed) {
        meta.saved = { path: result.path, transcriptPath: result.transcriptPath }
        await this.#writeMeta(meta)
      } else {
        this.#completed.set(meta.id, {
          owner: meta.owner,
          saved: result,
          expires: this.#now().getTime() + ABANDONED_UPLOAD_MS,
        })
      }
      pending = Boolean(result.audioFailed)
      return result
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found') pending = false
      throw err
    } finally {
      if (pending) await rm(sourcePath, { force: true })
      else await rm(dir, { recursive: true, force: true })
    }
  }

  /** A second complete() retries just the audio, never transcription or note creation. */
  async #retryAudio(
    meta: UploadMeta,
    saved: { path: string; transcriptPath: string },
    pcmPath: string,
  ): Promise<SavedMeeting> {
    const { space, id } = meta
    const { git, audioStore } = this.#opts
    const note = await readMeetingFile(git, space, saved.path)
    if (!note || parseFrontmatter(note.content).data.id !== id) {
      throw new HotsauceError('not_found', 'The saved meeting moved or was deleted')
    }
    const result = { space, ...saved }
    if (!audioStore) return { ...result, audioFailed: true }
    const path = keptAudioPath(id)
    try {
      const pointer = await readMeetingFile(git, space, path)
      const content =
        pointer?.content ??
        keptAudioPointer({
          id,
          note: saved.path,
          ...(await putUploadedAudio(space, id, {
            store: audioStore,
            pcmPath,
            pcmBytes: (await stat(pcmPath)).size,
          })),
        })
      const commit = await git.commit(space, {
        changes: [{ path, content }],
        guards: [
          { path: saved.path, blobOid: note.blobOid },
          { path, blobOid: pointer?.blobOid ?? null },
        ],
        author: { name: meta.ownerName, email: meta.owner },
        message: formatCommitMessage({ app: 'meetings', verb: 'keep audio', title: meta.title }),
      })
      if (commit.status === 'conflict') throw new HotsauceError('conflict', 'Meeting changed')
    } catch (err) {
      await removeUnusedAudio(git, space, id, audioStore, this.#log)
      this.#log(`meeting upload ${id}: retrying audio failed: ${err}`)
      return { ...result, audioFailed: true }
    }
    await this.#opts.afterCommit(space).catch((err: unknown) => {
      this.#log(`meeting upload ${id}: indexing after saving audio failed: ${err}`)
    })
    return result
  }

  async #transcribeSource(
    principal: Principal,
    args: {
      id?: string
      space: string
      title: string
      template?: string | undefined
      sourcePath: string
      pcmPath: string
      keepAudio: boolean
      tz: string
    },
  ): Promise<SavedMeeting> {
    const retranscriber = this.#opts.retranscriber
    if (!retranscriber) {
      throw new HotsauceError('not_configured', 'Speech transcription isn’t set up on this server.')
    }
    const { bytes: pcmBytes } = await this.#withExtractSlot(() =>
      this.#opts.extractPcm
        ? this.#opts.extractPcm(args.sourcePath, args.pcmPath)
        : extractPcm16kMono(this.#opts.ffmpeg, args.sourcePath, args.pcmPath, this.#log),
    )
    if (pcmBytes <= 0) {
      throw new HotsauceError('bad_request', 'That file has no audio track to transcribe.')
    }
    if (pcmBytes > MAX_PCM_BYTES) {
      throw new HotsauceError('bad_request', 'Recordings can be at most 4 hours long.')
    }
    const vocabulary = meetingVocabulary([principal.name], this.#opts.keyterms?.(principal) ?? [])
    const segments = await retranscriber.transcribe({
      track: 'them',
      file: args.pcmPath,
      bytes: pcmBytes,
      vocabulary,
    })
    const template = await this.#opts.templates.getTemplate(
      principal,
      args.template ?? DEFAULT_TEMPLATE,
    )
    const now = this.#now()
    const noteId = args.id ?? newId()
    const input: CaptureInput = {
      id: noteId,
      title: args.title,
      templateId: template.id,
      templateHeadings: template.sections.map((s) => s.heading),
      startedAt: now,
      tz: args.tz,
      // Minimum 1 minute in frontmatter for any non-empty recording (`Math.round(ms / 60_000)`).
      audioBytes: Math.max(pcmBytes, PCM_BYTES_PER_MS * 30_000),
      attendees: [attendeeLabel({ email: principal.email, name: principal.name })],
      companies: [],
      rawNotes: '',
      segments,
    }

    const { paths, audioFailed } = await saveUploadedCapture(
      this.#opts.git,
      args.space,
      input,
      { name: principal.name, email: principal.email },
      args.keepAudio && this.#opts.audioStore
        ? { store: this.#opts.audioStore, pcmPath: args.pcmPath, pcmBytes }
        : null,
      this.#log,
    )

    try {
      await this.#opts.afterCommit(args.space)
    } catch (err) {
      this.#log(`meeting upload ${noteId}: indexing after save failed: ${err}`)
    }
    return {
      space: args.space,
      path: paths.note,
      transcriptPath: paths.transcript,
      ...(audioFailed || (args.keepAudio && !this.#opts.audioStore) ? { audioFailed: true } : {}),
    }
  }

  #assertAvailable(): void {
    if (!this.#opts.retranscriber) {
      throw new HotsauceError('not_configured', 'Speech transcription isn’t set up on this server.')
    }
  }

  async #ensureDiskSpace(bytesNeeded: number): Promise<void> {
    try {
      const info = await statfs(this.#opts.dataDir)
      const available = Number(info.bavail) * Number(info.bsize)
      if (Number.isFinite(available) && available < bytesNeeded + MIN_FREE_DISK_BYTES) {
        throw new HotsauceError(
          'internal',
          'Not enough free disk space on this server to process this recording.',
          { status: 507 },
        )
      }
    } catch (err) {
      if (err instanceof HotsauceError) throw err
      // Ignore filesystems that do not support statfs.
    }
  }

  async #withExtractSlot<T>(fn: () => Promise<T>): Promise<T> {
    while (this.#extracting >= MAX_CONCURRENT_EXTRACTS) {
      await new Promise<void>((resolve) => this.#extractQueue.push(resolve))
    }
    this.#extracting++
    try {
      return await fn()
    } finally {
      this.#extracting--
      const next = this.#extractQueue.shift()
      if (next) next()
    }
  }

  #assertId(id: string): void {
    if (!UPLOAD_ID.test(id)) throw new HotsauceError('bad_request', 'Invalid upload id')
  }

  async #resolveSpace(principal: Principal, requested?: string): Promise<string> {
    const visible = await this.#opts.spaces.visibleSpaces(principal)
    const space = requested
      ? visible.find((s) => s.name === requested)
      : visible.find((s) => s.kind === 'personal')
    if (!space) {
      throw new HotsauceError(
        'forbidden',
        requested
          ? `You don't have access to the space "${requested}"`
          : "Your personal space isn't available right now, so there's nowhere to save a meeting",
      )
    }
    return space.name
  }

  #dir(id: string): string {
    return path.join(this.#root, id)
  }

  #sourcePath(id: string, ext: string): string {
    return path.join(this.#dir(id), `source${ext}`)
  }

  async #writeMeta(meta: UploadMeta): Promise<void> {
    const file = path.join(this.#dir(meta.id), 'meta.json')
    await writeFile(`${file}.tmp`, JSON.stringify(meta))
    await rename(`${file}.tmp`, file)
  }

  async #readMeta(id: string): Promise<UploadMeta | null> {
    try {
      const text = await readFile(path.join(this.#dir(id), 'meta.json'), 'utf8')
      return UploadMeta.parse(JSON.parse(text))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    }
  }

  async #ownedMeta(principal: Principal, id: string): Promise<UploadMeta> {
    const meta = await this.#readMeta(id)
    if (!meta) throw new HotsauceError('not_found', 'No such upload')
    if (!isMemberEmail(principal, meta.owner)) {
      throw new HotsauceError('forbidden', 'This upload belongs to someone else')
    }
    return meta
  }

  async #countOpen(owner: string): Promise<number> {
    let ids: string[]
    try {
      ids = await readdir(this.#root)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0
      throw err
    }
    let count = 0
    for (const id of ids) {
      const meta = await this.#readMeta(id).catch(() => null)
      if (meta && meta.owner === owner) count++
    }
    return count
  }

  async #sweepAbandoned(atStartup = false): Promise<number> {
    const now = this.#now().getTime()
    for (const [id, receipt] of this.#completed) {
      if (receipt.expires <= now) this.#completed.delete(id)
    }
    let ids: string[]
    try {
      ids = await readdir(this.#root)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0
      throw err
    }
    const cutoff = this.#now().getTime() - ABANDONED_UPLOAD_MS
    let removed = 0
    for (const id of ids) {
      await this.#uploadLocks.run(id, async () => {
        // A chunk can refresh the directory timestamp, or complete() can start a transcription,
        // while we're waiting for the lock. Check both after acquiring it.
        if (this.#completing.has(id) || this.#activeTemps.has(id)) return
        try {
          const dir = this.#dir(id)
          const info = await stat(dir)
          const orphan = atStartup && (await this.#readMeta(id)) === null
          if (orphan || info.mtimeMs < cutoff) {
            await rm(dir, { recursive: true, force: true })
            removed++
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            this.#log(`meeting upload ${id}: cleanup failed: ${err}`)
          }
        }
      })
    }
    return removed
  }
}

export function mediaExtension(filename: string): string | null {
  const ext = path.extname(filename).toLowerCase()
  return (SUPPORTED_MEDIA_EXTENSIONS as readonly string[]).includes(ext) ? ext : null
}

export function cleanTitle(raw: string | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH)
}

export function titleFromFilename(filename: string): string {
  const base = path.basename(filename)
  const ext = path.extname(base)
  const stem = (ext ? base.slice(0, -ext.length) : base).replace(/[_]+/g, ' ')
  return cleanTitle(stem) || 'Uploaded recording'
}

/**
 * Probes an audio/video file with ffprobe (refusing files without an audio stream or exceeding
 * MAX_RECORDING_SECONDS) and extracts 16 kHz mono PCM16 LE with ffmpeg. When ffmpeg/ffprobe isn't
 * installed in a minimal dev/test environment, standard 16 kHz mono PCM16 WAV files fall back to
 * direct RIFF parsing.
 */
export async function extractPcm16kMono(
  ffmpeg: FfmpegPaths,
  inputPath: string,
  pcmPath: string,
  log: (message: string) => void = console.error,
): Promise<{ bytes: number }> {
  let probed: Awaited<ReturnType<typeof probe>> | null = null
  try {
    probed = await probe(ffmpeg, inputPath)
  } catch (err) {
    if (isBinaryMissing(err)) {
      if (inputPath.toLowerCase().endsWith('.wav')) {
        return extractPcmFromWavDirect(inputPath, pcmPath)
      }
      log(`meeting upload: ffprobe binary unavailable: ${err}`)
      throw new HotsauceError('internal', 'Audio conversion isn’t available on this server.')
    }
    log(`meeting upload: ffprobe failed: ${err}`)
    throw new HotsauceError(
      'bad_request',
      'Could not read that audio or video file. Check that it is a valid recording.',
    )
  }
  if (!probed.hasAudio) {
    throw new HotsauceError('bad_request', 'That file has no audio track to transcribe.')
  }
  if (probed.durationMs > MAX_RECORDING_SECONDS * 1000) {
    throw new HotsauceError('bad_request', 'Recordings can be at most 4 hours long.')
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        ffmpeg.ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostdin',
          '-threads',
          '1',
          '-y',
          '-i',
          inputPath,
          '-t',
          String(MAX_RECORDING_SECONDS + 1),
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-f',
          's16le',
          '-acodec',
          'pcm_s16le',
          pcmPath,
        ],
        { timeout: FFMPEG_EXTRACT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
        (err, _stdout, stderr) => {
          if (err) {
            reject(Object.assign(err, { stderr }))
            return
          }
          resolve()
        },
      )
      if (child.pid !== undefined) {
        try {
          setPriority(child.pid, 19)
        } catch {
          // Ignore if OS or sandbox disallows renicing child processes.
        }
      }
    })
  } catch (err) {
    if (isBinaryMissing(err)) {
      if (inputPath.toLowerCase().endsWith('.wav')) {
        return extractPcmFromWavDirect(inputPath, pcmPath)
      }
      log(`meeting upload: ffmpeg binary unavailable: ${err}`)
      throw new HotsauceError('internal', 'Audio conversion isn’t available on this server.')
    }
    const stderr = (err as { stderr?: string }).stderr ?? ''
    log(
      `meeting upload: ffmpeg failed: ${stderr.trim().split('\n').slice(-3).join(' | ') || String(err)}`,
    )
    throw new HotsauceError(
      'bad_request',
      'Could not extract audio from that file. Check that it is a valid recording.',
    )
  }
  const info = await stat(pcmPath)
  if (info.size > MAX_PCM_BYTES) {
    throw new HotsauceError('bad_request', 'Recordings can be at most 4 hours long.')
  }
  return { bytes: info.size }
}

function isBinaryMissing(err: unknown): boolean {
  if (
    err &&
    typeof err === 'object' &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  ) {
    return true
  }
  const msg = err instanceof Error ? err.message : String(err)
  return /spawn .* ENOENT/i.test(msg)
}

async function extractPcmFromWavDirect(
  inputPath: string,
  pcmPath: string,
): Promise<{ bytes: number }> {
  const buf = await readFile(inputPath)
  const wav = readWav(buf)
  if (!wav) {
    throw new HotsauceError('bad_request', 'That isn’t a valid WAV recording.')
  }
  // Verify uncompressed PCM (audioFormat === 1) in addition to 16 kHz / mono / 16-bit.
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let audioFormat = 0
  let dataBody = -1
  let dataSize = 0
  let offset = 12
  while (offset + 8 <= buf.length) {
    const id = String.fromCharCode(...buf.subarray(offset, offset + 4))
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ' && size >= 2 && body + 2 <= buf.length) {
      audioFormat = view.getUint16(body, true)
    } else if (id === 'data') {
      dataBody = body
      dataSize = Math.min(size, buf.length - body)
      break
    }
    offset = body + size + (size % 2)
  }
  if (
    audioFormat !== 1 ||
    wav.sampleRate !== 16_000 ||
    wav.channels !== 1 ||
    wav.bitsPerSample !== 16
  ) {
    throw new HotsauceError(
      'internal',
      'Audio conversion isn’t available on this server for this format.',
    )
  }
  if (dataBody < 0 || dataSize <= 0) {
    throw new HotsauceError('bad_request', 'That file has no audio track to transcribe.')
  }
  if (dataSize > MAX_PCM_BYTES) {
    throw new HotsauceError('bad_request', 'Recordings can be at most 4 hours long.')
  }
  const pcm = buf.subarray(dataBody, dataBody + dataSize)
  await writeFile(pcmPath, pcm)
  return { bytes: pcm.byteLength }
}
