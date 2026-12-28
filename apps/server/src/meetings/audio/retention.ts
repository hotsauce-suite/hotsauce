import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { idTime, isId, SPACE_LAYOUT } from '@hotsauce/format'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import type { GitStore } from '../../git/index.js'
import { KeptAudioSchema, keptAudioKey } from '../files.js'
import { LocalAudioStore } from './local.js'
import type { AudioStore } from './types.js'

/** Where each space keeps its kept-audio pointers, one `<meeting id>.yaml` per recording. */
export const KEPT_AUDIO_POINTER_DIR = `${SPACE_LAYOUT.meta}/meetings/audio`
/** The only store keys this job deletes: `meetings/<space>/<meeting id>/<me|them>.wav`. */
const KEPT_KEY = /^meetings\/([^/]+)\/([0-7][0-9A-HJKMNP-TV-Z]{25})\/(me|them)\.wav$/
const POINTER = /^\.hearth\/meetings\/audio\/([0-7][0-9A-HJKMNP-TV-Z]{25})\.yaml$/
const DAY_MS = 86_400_000
/** Recordings handled between pauses, so a first run with a long backlog doesn't hog the server. */
const BATCH = 100
const FIRST_RUN_MS = 5 * 60_000
/**
 * Days after the job first runs on an instance before it deletes anything, so switching it on
 * doesn't remove every old recording at once and people can download what they want first.
 */
export const RETENTION_GRACE_DAYS = 14
const EVERY_MS = DAY_MS

/**
 * The audio-store keys a kept-audio pointer lets the retention job delete: only kept meeting audio
 * of this space and this recording, exactly as Hotsauce names it. Anything else the pointer names
 * (another space's audio, Briefcast episodes, Files, Clips, backups) is never returned.
 */
export function keptAudioKeysToDelete(
  space: string,
  pointerPath: string,
  content: string,
  storeKind: AudioStore['kind'],
): string[] {
  const id = POINTER.exec(pointerPath)?.[1]
  if (!id || !isId(id)) return []
  let raw: unknown
  try {
    raw = parseYaml(content)
  } catch {
    return []
  }
  const pointer = KeptAudioSchema.safeParse(raw)
  if (!pointer.success || pointer.data.id !== id || pointer.data.store !== storeKind) return []
  const keys: string[] = []
  for (const track of ['me', 'them'] as const) {
    const key = pointer.data.tracks[track]?.key
    if (!key || key !== keptAudioKey(space, id, track)) continue
    const m = KEPT_KEY.exec(key)
    if (!m || m[1] !== space || space === '.' || space === '..' || m[2] !== id || m[3] !== track)
      continue
    keys.push(key)
  }
  return keys
}

/** Which store a pointer says its audio is in, or null when it isn't a readable pointer. */
export function pointerStore(content: string): AudioStore['kind'] | null {
  try {
    const parsed = KeptAudioSchema.safeParse(parseYaml(content))
    return parsed.success ? parsed.data.store : null
  } catch {
    return null
  }
}

/** When the recording was made: its meeting id is a ULID. Null when the file name isn't one. */
export function recordedAt(pointerPath: string): number | null {
  const id = POINTER.exec(pointerPath)?.[1]
  return id ? idTime(id) : null
}

export interface RetentionResult {
  /** Recordings whose audio was deleted this run. */
  recordings: number
  /** Audio files deleted (one or two per recording). */
  files: number
  /** Recordings that failed or were skipped; they are tried again on the next run. */
  failed: number
}

/** What happened to one recording's kept audio, for the meeting page. */
export interface KeptAudioStatus {
  /** When the job deleted it, and the retention it deleted it under; null while it's there. */
  removed: { at: string; afterDays: number } | null
  /** When it will be deleted, while the first-run grace period holds it back; null otherwise. */
  removesOn: string | null
}

const Removed = z.object({ at: z.string(), days: z.number().int() })
const State = z.object({
  /** When the job first ran on this instance: nothing is deleted for RETENTION_GRACE_DAYS. */
  firstRunAt: z.string().nullable().default(null),
  /** Recordings whose audio was actually deleted, by `<space>/<pointer path>`. */
  done: z.record(z.string(), Removed).default({}),
})
type State = z.infer<typeof State>

type Deps = {
  git: Pick<GitStore, 'listTree' | 'readFile'>
  /** Every space's name. */
  spaces: () => string[]
  store: AudioStore | null
  /** MEETING_AUDIO_RETENTION_DAYS: kept audio older than this many days goes; 0 keeps it all. */
  days: number
  dataDir: string
  now?: () => Date
  log?: (message: string) => void
}

/**
 * Deletes kept meeting audio older than MEETING_AUDIO_RETENTION_DAYS (by recording date, from the
 * meeting id), once a day, in batches. Only the audio goes: the note, the transcript and the
 * pointer in Git stay. Nothing is deleted until RETENTION_GRACE_DAYS after the job first ran on
 * this instance. Which recordings were removed is volume state
 * (`DATA_DIR/kept-audio-retention.json`); the meeting page asks it (`status`), so it says
 * "removed" only once the audio really is gone.
 */
export class KeptAudioRetention {
  readonly #d: Deps
  readonly #now: () => Date
  readonly #log: (message: string) => void
  readonly #file: string
  #first: ReturnType<typeof setTimeout> | null = null
  #timer: ReturnType<typeof setInterval> | null = null
  #running: Promise<RetentionResult> | null = null
  #stopping = false

  constructor(deps: Deps) {
    this.#d = deps
    this.#now = deps.now ?? (() => new Date())
    this.#log = deps.log ?? console.log
    this.#file = path.join(deps.dataDir, 'kept-audio-retention.json')
  }

  get enabled(): boolean {
    return this.#d.store !== null && this.#d.days > 0
  }

  start(): void {
    if (this.#timer || !this.enabled) return
    const pass = () =>
      void this.run().catch((err: unknown) =>
        this.#log(`kept audio: retention pass failed: ${errorText(err)}`),
      )
    this.#first = setTimeout(pass, FIRST_RUN_MS)
    this.#first.unref()
    this.#timer = setInterval(pass, EVERY_MS)
    this.#timer.unref()
  }

  /** Stops between batches, so a deploy waits for one batch at most. */
  async close(): Promise<void> {
    this.#stopping = true
    if (this.#first) clearTimeout(this.#first)
    if (this.#timer) clearInterval(this.#timer)
    this.#first = null
    this.#timer = null
    await this.#running?.catch(() => {})
  }

  /** One pass; a pass still running is joined rather than doubled. */
  run(): Promise<RetentionResult> {
    this.#running ??= this.#run().finally(() => {
      this.#running = null
    })
    return this.#running
  }

  /**
   * Whether recording `id`'s kept audio in `space` was removed (from the job's own record, so it
   * stays true if the setting is raised or set to 0 later), or when it will be.
   */
  async status(space: string, id: string): Promise<KeptAudioStatus> {
    const state = await this.#load()
    const pointerPath = `${KEPT_AUDIO_POINTER_DIR}/${id}.yaml`
    const done = state.done[doneKey(space, pointerPath)]
    if (done) return { removed: { at: done.at, afterDays: done.days }, removesOn: null }
    if (!this.enabled) return { removed: null, removesOn: null }
    const at = recordedAt(pointerPath)
    if (at === null) return { removed: null, removesOn: null }
    const now = this.#now().getTime()
    const due = at + this.#d.days * DAY_MS
    // Only while the grace period holds back audio that is already past its date.
    if (due > now) return { removed: null, removesOn: null }
    const graceEnds = graceEnd(state, now)
    return { removed: null, removesOn: graceEnds > now ? new Date(graceEnds).toISOString() : null }
  }

  async #run(): Promise<RetentionResult> {
    const result: RetentionResult = { recordings: 0, files: 0, failed: 0 }
    const store = this.#d.store
    if (!store || this.#d.days <= 0) return result
    const now = this.#now().getTime()
    const state = await this.#load()
    if (!state.firstRunAt) {
      state.firstRunAt = new Date(now).toISOString()
      await this.#save(state)
      this.#log(
        `kept audio: retention switched on; nothing is deleted for ${RETENTION_GRACE_DAYS} days`,
      )
    }
    if (now < graceEnd(state, now)) return result
    const cutoff = now - this.#d.days * DAY_MS

    const due: Array<{ space: string; path: string }> = []
    for (const space of this.#d.spaces()) {
      let entries: Awaited<ReturnType<GitStore['listTree']>>
      try {
        entries = await this.#d.git.listTree(space, KEPT_AUDIO_POINTER_DIR)
      } catch (err) {
        this.#log(`kept audio: couldn't list ${space}: ${errorText(err)}`)
        continue
      }
      for (const e of entries) {
        if (e.type !== 'file') continue
        const at = recordedAt(e.path)
        if (at === null || at >= cutoff) continue
        if (state.done[doneKey(space, e.path)]) continue
        due.push({ space, path: e.path })
      }
    }

    for (let i = 0; i < due.length; i += BATCH) {
      if (this.#stopping) break
      for (const item of due.slice(i, i + BATCH)) {
        const where = `${item.space}/${item.path}`
        try {
          const file = await this.#d.git.readFile(item.space, item.path).catch((err: unknown) => {
            if (isNotFound(err)) return null
            throw err
          })
          if (!file) continue // the pointer went (the meeting was deleted with its audio)
          const target = this.#storeFor(pointerStore(file.content))
          if (!target) {
            result.failed++
            this.#log(
              `kept audio: skipped ${where}: not a readable pointer, or its audio is in a store this server can't reach`,
            )
            continue
          }
          const keys = keptAudioKeysToDelete(item.space, item.path, file.content, target.kind)
          if (keys.length === 0) {
            result.failed++
            this.#log(`kept audio: skipped ${where}: it names no kept meeting audio of its own`)
            continue
          }
          // A missing object is fine: delete of nothing isn't an error.
          for (const key of keys) await target.delete(key)
          result.recordings++
          result.files += keys.length
          state.done[doneKey(item.space, item.path)] = {
            at: this.#now().toISOString(),
            days: this.#d.days,
          }
        } catch (err) {
          result.failed++
          this.#log(`kept audio: couldn't remove ${where}: ${errorText(err)}`)
        }
      }
      await this.#save(state)
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    if (result.recordings > 0 || result.failed > 0) {
      this.#log(
        `kept audio: removed audio of ${result.recordings} recording(s) (${result.files} file(s)) older than ${this.#d.days} days; ${result.failed} skipped or failed`,
      )
    }
    return result
  }

  /**
   * The store a pointer's audio is in: the server's own, or the volume's kept-audio folder for a
   * pointer written while the server kept audio locally (it has since moved to R2). Null when the
   * audio is somewhere this server can't reach.
   */
  #storeFor(kind: AudioStore['kind'] | null): AudioStore | null {
    const store = this.#d.store
    if (!kind || !store) return null
    if (store.kind === kind) return store
    if (kind === 'local' && existsSync(path.join(this.#d.dataDir, 'kept-audio'))) {
      return new LocalAudioStore(this.#d.dataDir)
    }
    return null
  }

  async #load(): Promise<State> {
    try {
      return State.parse(JSON.parse(await readFile(this.#file, 'utf8')))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.#log(`kept audio: ${this.#file} is unreadable, starting over: ${errorText(err)}`)
      }
      return { firstRunAt: null, done: {} }
    }
  }

  async #save(state: State): Promise<void> {
    await mkdir(path.dirname(this.#file), { recursive: true })
    await writeFile(`${this.#file}.tmp`, JSON.stringify(state))
    await rename(`${this.#file}.tmp`, this.#file)
  }
}

/** When the first-run grace period ends; before the first run, it would end 14 days from now. */
function graceEnd(state: State, now: number): number {
  const first = state.firstRunAt ? Date.parse(state.firstRunAt) : now
  return first + RETENTION_GRACE_DAYS * DAY_MS
}

function doneKey(space: string, pointerPath: string): string {
  return `${space}/${pointerPath}`
}

function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'not_found'
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
