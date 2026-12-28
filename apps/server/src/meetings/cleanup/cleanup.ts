import { fixTranscriptWords, parseTranscript } from '@hotsauce/format'
import { HotsauceError } from '../../errors.js'
import { formatCommitMessage, type GitStore } from '../../git/index.js'
import { transcriptText } from '../files.js'
import type { LLM } from '../llm/types.js'
import { TRACKS, type Track, type TranscriptSegment } from '../transcriber/types.js'
import type { MeetingRetranscriber } from './retranscriber.js'
import { spellingFixes } from './spelling.js'

/** How long Enhance waits for a meeting's cleanup before going ahead without it. */
export const CLEANUP_WAIT_MS = 120_000
/**
 * A re-transcription with fewer words than this share of the live transcript's is taken as a
 * failure (a truncated upload, a silent track) and the live transcript stays.
 */
const MIN_WORD_SHARE = 0.5

export interface CleanupJob {
  /** The meeting's id. */
  id: string
  space: string
  title: string
  transcriptPath: string
  author: { name: string; email: string }
  /** Attendees' names and the word lists the meeting was transcribed with. */
  vocabulary: string[]
  /** The kept audio's PCM per track, still on disk: re-transcribe it. Absent: spelling pass. */
  audio?: Partial<Record<Track, { file: string; bytes: number }>>
  /**
   * Tracks whose live transcription may have a hole (a dropped connection, audio dropped while
   * reconnecting, a server restart mid-meeting): those are always re-transcribed.
   */
  liveGaps?: Track[]
  /**
   * The microphone's live final segments as saved (ms times, echo filter applied). Kept as they
   * are when only the call is re-transcribed; absent: read from the saved transcript.
   */
  liveMine?: TranscriptSegment[]
}

export interface TranscriptCleanupOptions {
  git: Pick<GitStore, 'readFile' | 'commit'>
  afterCommit: (space: string) => Promise<void>
  /** Null: kept audio isn't re-transcribed (fake ASR), and gets the spelling pass instead. */
  retranscriber: MeetingRetranscriber | null
  /** Null: no spelling pass. */
  llm: LLM | null
  model: string
  log?: (message: string) => void
}

export type CleanupOutcome = 'retranscribed' | 'spelling' | 'unchanged' | 'skipped'

interface Job {
  done: Promise<CleanupOutcome>
  abort: AbortController
  /** Past its last abort check and committing: an abort can no longer stop it, so wait. */
  committing: boolean
}

/**
 * After-call transcript cleanup (ARCHITECTURE §7.11). Once a meeting is saved, the call's side of
 * its transcript is transcribed again from the kept audio in one pass (the mic's too when its live
 * transcript is missing or may have a hole), or, without kept audio, Claude fixes names
 * and terms from the word list. The result is one commit as the owner, made only if the
 * transcript is still exactly what was saved; Git keeps the live version. Best effort: any
 * failure leaves the live transcript, and Enhance waits for a running cleanup (`settled`).
 */
export class TranscriptCleanup {
  readonly #opts: TranscriptCleanupOptions
  readonly #log: (message: string) => void
  readonly #jobs = new Map<string, Job>()

  constructor(opts: TranscriptCleanupOptions) {
    this.#opts = opts
    this.#log = opts.log ?? console.error
  }

  /**
   * Recover a kept continuation with no live speech, before appending it. The ordinary
   * cleanup replaces a whole transcript and would erase the previous takes.
   */
  async recoverTake(
    audio: NonNullable<CleanupJob['audio']>,
    vocabulary: string[],
  ): Promise<TranscriptSegment[]> {
    const { retranscriber } = this.#opts
    if (!retranscriber) return []
    // Stop is awaiting this recovery, so leave time to save and return the kept audio.
    const signal = AbortSignal.timeout(30_000)
    const segments: TranscriptSegment[] = []
    for (const track of TRACKS) {
      const source = audio[track]
      if (!source?.bytes) continue
      try {
        const recovered = await retranscriber.transcribe({ track, ...source, vocabulary, signal })
        segments.push(...recovered)
      } catch (err) {
        this.#log(`meeting: recovering a continued recording failed: ${err}`)
      }
    }
    return segments
  }

  /** Starts cleaning one meeting's transcript; the promise never rejects. */
  start(job: CleanupJob): Promise<CleanupOutcome> {
    const abort = new AbortController()
    const state: Job = { done: Promise.resolve('skipped'), abort, committing: false }
    const done = this.#run(job, state)
      .catch((err: unknown) => {
        this.#log(`meeting ${job.id}: transcript cleanup failed, the live one stays: ${err}`)
        return 'skipped' as const
      })
      .finally(() => {
        if (this.#jobs.get(job.id)?.done === done) this.#jobs.delete(job.id)
      })
    state.done = done
    this.#jobs.set(job.id, state)
    return done
  }

  /** Whether a cleanup of this meeting is under way. */
  running(id: string): boolean {
    return this.#jobs.has(id)
  }

  /**
   * Waits for this meeting's cleanup, if one is running, at most `timeoutMs`; past that it is
   * stopped, so it can't change the transcript under a note enhanced without it.
   */
  async settled(id: string, timeoutMs = CLEANUP_WAIT_MS): Promise<void> {
    const job = this.#jobs.get(id)
    if (!job) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = await Promise.race([
      job.done.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs)
      }),
    ])
    clearTimeout(timer)
    if (!late) return
    if (job.committing) {
      // Its commit is under way and can't be called back: wait for it, so Enhance reads it.
      await job.done
      return
    }
    this.#log(`meeting ${id}: transcript cleanup took too long; Enhance goes ahead without it`)
    job.abort.abort()
  }

  /** Stops one meeting's cleanup (it was deleted) unless it is already committing. */
  abort(id: string): void {
    this.#jobs.get(id)?.abort.abort()
  }

  /** Every cleanup started so far has finished (tests and shutdown). */
  async idle(): Promise<void> {
    while (this.#jobs.size > 0)
      await Promise.allSettled([...this.#jobs.values()].map((j) => j.done))
  }

  /** Stops every running cleanup (shutdown); the live transcripts stay. */
  abortAll(): void {
    for (const job of this.#jobs.values()) job.abort.abort()
  }

  async #run(job: CleanupJob, state: Job): Promise<CleanupOutcome> {
    const signal = state.abort.signal
    const { git } = this.#opts
    const saved = await git.readFile(job.space, job.transcriptPath)
    let next: string | null = null
    let outcome: CleanupOutcome = 'unchanged'
    if (job.audio && this.#opts.retranscriber) {
      next = await this.#retranscribe(job, saved.content, signal)
      if (next !== null) outcome = 'retranscribed'
    }
    if (signal.aborted) return 'skipped'
    if (next === null && this.#opts.llm) {
      const fixes = await spellingFixes(
        this.#opts.llm,
        this.#opts.model,
        saved.content,
        job.vocabulary,
      )
      if (fixes.length > 0) {
        next = fixTranscriptWords(saved.content, fixes)
        outcome = 'spelling'
      }
    }
    if (signal.aborted) return 'skipped'
    if (next === null || next === saved.content) return 'unchanged'
    // Synchronously after the last check: from here `settled` waits instead of aborting.
    state.committing = true
    try {
      await git.commit(job.space, {
        changes: [{ path: job.transcriptPath, content: next }],
        author: job.author,
        message: formatCommitMessage({
          app: 'meetings',
          verb: 'clean up transcript of',
          title: job.title,
        }),
        // Renamed speakers, an edit or a delete since the save win: the cleanup is dropped.
        unchanged: { path: job.transcriptPath, blobOid: saved.blobOid },
      })
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'conflict') {
        this.#log(`meeting ${job.id}: the transcript changed since it was saved; cleanup dropped`)
        return 'skipped'
      }
      throw err
    }
    try {
      await this.#opts.afterCommit(job.space)
    } catch (err) {
      // Committed; the poller will index it.
      this.#log(`meeting ${job.id}: indexing after transcript cleanup failed: ${err}`)
    }
    return outcome
  }

  /** The whole transcript again from the kept audio, or null to keep the live one. */
  async #retranscribe(job: CleanupJob, live: string, signal: AbortSignal): Promise<string | null> {
    const retranscriber = this.#opts.retranscriber
    const audio = job.audio
    if (!retranscriber || !audio) return null
    const liveLines = parseTranscript(live)
    const liveWords = (track: Track) =>
      words(liveLines.filter((l) => onTrack(l.speaker, track)).map((l) => l.text))
    const liveMine =
      job.liveMine ?? liveLines.filter((l) => onTrack(l.speaker, 'me')).map(lineSegment)
    const has = (track: Track) => (audio[track]?.bytes ?? 0) > 0
    if (!has('me') && !has('them')) return null
    // After a call, the member's own words stay as the live transcript heard them and only the
    // call's side is sent again (it gains speaker labels). The mic is sent too when its live
    // transcript is missing or may have a hole, or when the call side has no speech (an
    // in-person meeting, where the mic is the whole room, or a call track that stayed silent).
    let sendMine =
      has('me') &&
      (!has('them') ||
        (job.liveGaps ?? []).includes('me') ||
        words(liveMine.map((s) => s.text)) === 0)
    const transcribe = (track: Track) => {
      const a = audio[track]
      if (!a || a.bytes <= 0) return Promise.resolve([] as TranscriptSegment[])
      return retranscriber.transcribe({
        track,
        file: a.file,
        bytes: a.bytes,
        vocabulary: job.vocabulary,
        signal,
      })
    }
    const results: Partial<Record<Track, TranscriptSegment[]>> = {}
    try {
      if (!sendMine && liveWords('them') === 0) {
        // Whether the call side said anything is known only once it is heard again.
        results.them = await transcribe('them')
        if (words(results.them.map((s) => s.text)) === 0) sendMine = has('me')
        if (sendMine) results.me = await transcribe('me')
      } else {
        const sent = TRACKS.filter((t) => has(t) && (t === 'them' || sendMine))
        if (sent.length === 0) return null
        const heard = await Promise.all(sent.map(transcribe))
        for (const [i, t] of sent.entries()) results[t] = heard[i] ?? []
      }
      // Each side on its own: a track Deepgram heard little of keeps the whole live transcript,
      // rather than silently losing that side.
      for (const t of TRACKS) {
        const got = results[t]
        if (!got) continue
        const heard = words(got.map((s) => s.text))
        const before = liveWords(t)
        if (before > 0 && heard < before * MIN_WORD_SHARE) {
          this.#log(`meeting ${job.id}: the re-transcription heard much less on ${t}; kept live`)
          return null
        }
      }
    } catch (err) {
      if (signal.aborted) return null
      const why = err instanceof HotsauceError ? err.message : String(err)
      this.#log(
        `meeting ${job.id}: re-transcribing kept audio failed (${why}); spelling pass instead`,
      )
      return null
    }
    if (!results.them && !results.me) return null
    const segments = [...(results.them ?? []), ...(results.me ?? (sendMine ? [] : liveMine))]
    const text = transcriptText(job.title, segments)
    return parseTranscript(text).length > 0 ? text : null
  }
}

/** A saved mic line as a final segment (whole seconds, as the line shows; jobs carry ms). */
function lineSegment(line: { at: number; speaker: string; text: string }): TranscriptSegment {
  return {
    track: 'me',
    speaker: line.speaker,
    at: line.at * 1000,
    durationMs: 0,
    text: line.text,
    final: true,
  }
}

function words(texts: string[]): number {
  return texts.reduce((n, t) => n + t.split(/\s+/).filter(Boolean).length, 0)
}

/** Whether a live transcript line came from this track: "Me" is the mic, every other label the call. */
function onTrack(speaker: string, track: Track): boolean {
  return (speaker === 'Me') === (track === 'me')
}
