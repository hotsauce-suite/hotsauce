import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { idTime, isId, SPACE_LAYOUT } from '@hotsauce/format'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import type { GitStore } from '../../git/index.js'
import { KeptAudioSchema, keptAudioKey } from '../files.js'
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
  /** Recordings that failed and are tried again on the next run. */
  failed: number
}

const State = z.object({ done: z.record(z.string(), z.string()).default({}) })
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
 * pointer in Git stay, and the note shows the audio was removed. Which recordings are done is
 * volume state (`DATA_DIR/kept-audio-retention.json`), so each is read and deleted once; losing it
 * only means the next run looks at them again.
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

  async #run(): Promise<RetentionResult> {
    const result: RetentionResult = { recordings: 0, files: 0, failed: 0 }
    const store = this.#d.store
    if (!store || this.#d.days <= 0) return result
    const cutoff = this.#now().getTime() - this.#d.days * DAY_MS
    const state = await this.#load()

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
        try {
          const file = await this.#d.git.readFile(item.space, item.path).catch((err: unknown) => {
            if (isNotFound(err)) return null
            throw err
          })
          const keys = file
            ? keptAudioKeysToDelete(item.space, item.path, file.content, store.kind)
            : []
          // A missing object is fine: delete of nothing isn't an error.
          for (const key of keys) await store.delete(key)
          if (keys.length > 0) {
            result.recordings++
            result.files += keys.length
          }
          state.done[doneKey(item.space, item.path)] = this.#now().toISOString()
        } catch (err) {
          result.failed++
          this.#log(`kept audio: couldn't remove ${item.space}/${item.path}: ${errorText(err)}`)
        }
      }
      await this.#save(state)
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    if (result.recordings > 0 || result.failed > 0) {
      this.#log(
        `kept audio: removed audio of ${result.recordings} recording(s) (${result.files} file(s)) older than ${this.#d.days} days; ${result.failed} failed`,
      )
    }
    return result
  }

  async #load(): Promise<State> {
    try {
      return State.parse(JSON.parse(await readFile(this.#file, 'utf8')))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.#log(`kept audio: ${this.#file} is unreadable, starting over: ${errorText(err)}`)
      }
      return { done: {} }
    }
  }

  async #save(state: State): Promise<void> {
    await mkdir(path.dirname(this.#file), { recursive: true })
    await writeFile(`${this.#file}.tmp`, JSON.stringify(state))
    await rename(`${this.#file}.tmp`, this.#file)
  }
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
