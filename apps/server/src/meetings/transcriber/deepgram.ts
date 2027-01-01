import WebSocket from 'ws'
import { z } from 'zod'
import { HotsauceError } from '../../errors.js'
import { SessionEvents } from './events.js'
import {
  PCM_BYTES_PER_MS,
  speakerFor,
  TRACKS,
  type Track,
  type Transcriber,
  type TranscriberSession,
  type TranscriptSegment,
} from './types.js'

const DEEPGRAM_URL = 'wss://api.deepgram.com/v1/listen'
// Deepgram closes a stream that has had no audio for about 10 s (a pause, a muted tab).
const KEEP_ALIVE_MS = 5_000
const FINISH_TIMEOUT_MS = 10_000
/**
 * A dictation's flush gives up sooner: the member is waiting at the key, and the Mac's own wait
 * for the result starts at 10 s (docs/PLAN-dictate-stalled-server.md, S4). Words still unflushed
 * then are the last fraction of a second; a stalled Deepgram mustn't cost the whole wait.
 */
export const DICTATION_FINISH_TIMEOUT_MS = 3_000
// After a dropped or refused connection, wait this long before trying again.
const RETRY_MS = 2_000
// Audio held while disconnected: 30 s. Older audio goes untranscribed (it is still on disk).
const MAX_QUEUED_BYTES = 30_000 * PCM_BYTES_PER_MS

const Results = z.object({
  type: z.literal('Results'),
  start: z.number(),
  duration: z.number(),
  is_final: z.boolean(),
  channel: z.object({
    alternatives: z.array(
      z.object({
        transcript: z.string(),
        /** With `diarize=true`, each word carries the speaker Deepgram heard it from. */
        words: z
          .array(
            z.object({
              word: z.string(),
              punctuated_word: z.string().optional(),
              start: z.number(),
              end: z.number(),
              speaker: z.number().int().nonnegative().optional(),
            }),
          )
          .optional(),
      }),
    ),
  }),
})

/** Deepgram counts speakers from 0; people read "Speaker 1" first. */
export function diarizedSpeaker(index: number): string {
  return `Speaker ${index + 1}`
}

/**
 * One Deepgram `Results` message as segments: none for anything else (Metadata, SpeechStarted,
 * UtteranceEnd) and for empty transcripts. `offsetMs` is the audio on the track before this
 * connection opened, since each connection's `start` counts from its own zero.
 *
 * When the words carry speakers (the `them` track is diarized), a final is split into one
 * segment per run of the same speaker, labelled "Speaker 1", "Speaker 2"…; a partial takes its
 * first word's speaker. Without speakers the track's own label is used ("Me" / "Them").
 */
export function segmentsFromMessage(
  message: unknown,
  track: Track,
  offsetMs: number,
): TranscriptSegment[] {
  const parsed = Results.safeParse(message)
  if (!parsed.success) return []
  const alt = parsed.data.channel.alternatives[0]
  const text = alt?.transcript.trim() ?? ''
  if (text === '') return []
  const final = parsed.data.is_final
  const whole: TranscriptSegment = {
    track,
    speaker: speakerFor(track),
    at: offsetMs + Math.round(parsed.data.start * 1000),
    durationMs: Math.round(parsed.data.duration * 1000),
    text,
    final,
  }
  const words = alt?.words ?? []
  if (words.length === 0 || words.some((w) => w.speaker === undefined)) return [whole]
  if (!final) return [{ ...whole, speaker: diarizedSpeaker(words[0]?.speaker ?? 0) }]
  const runs: Array<{ speaker: number; words: typeof words }> = []
  for (const w of words) {
    const last = runs[runs.length - 1]
    if (last && last.speaker === w.speaker) last.words.push(w)
    else runs.push({ speaker: w.speaker ?? 0, words: [w] })
  }
  if (runs.length === 1) return [{ ...whole, speaker: diarizedSpeaker(runs[0]?.speaker ?? 0) }]
  return runs.map((run) => {
    const first = run.words[0]
    const last = run.words[run.words.length - 1]
    const start = first?.start ?? parsed.data.start
    const end = last?.end ?? start
    return {
      track,
      speaker: diarizedSpeaker(run.speaker),
      at: offsetMs + Math.round(start * 1000),
      durationMs: Math.max(0, Math.round((end - start) * 1000)),
      text: run.words.map((w) => w.punctuated_word ?? w.word).join(' '),
      final: true,
    }
  })
}

/** The streaming URL for one track (ARCHITECTURE §7.1). Nova-3 takes custom words as `keyterm`. */
export function listenUrl(
  base: string,
  opts: {
    model: string
    language?: string | undefined
    vocabulary?: string[] | undefined
    /** Tell the speakers apart (the call's side of a meeting, which can be several people). */
    diarize?: boolean | undefined
  },
): string {
  const url = new URL(base)
  const params = url.searchParams
  params.set('encoding', 'linear16')
  params.set('sample_rate', '16000')
  params.set('channels', '1')
  params.set('interim_results', 'true')
  params.set('smart_format', 'true')
  params.set('model', opts.model)
  if (opts.language) params.set('language', opts.language)
  if (opts.diarize) params.set('diarize', 'true')
  for (const term of opts.vocabulary ?? []) params.append('keyterm', term)
  return url.href
}

export interface DeepgramOptions {
  apiKey: string
  /** Tests point this at a local fake server. */
  url?: string
  model?: string
  keepAliveMs?: number
  retryMs?: number
  log?: (message: string) => void
}

/** Streams each track to Deepgram over its own WebSocket. Never called in tests. */
export class DeepgramTranscriber implements Transcriber {
  readonly #opts: Required<Omit<DeepgramOptions, 'log'>> & { log: (message: string) => void }

  constructor(opts: DeepgramOptions) {
    this.#opts = {
      apiKey: opts.apiKey,
      url: opts.url ?? DEEPGRAM_URL,
      model: opts.model ?? 'nova-3',
      keepAliveMs: opts.keepAliveMs ?? KEEP_ALIVE_MS,
      retryMs: opts.retryMs ?? RETRY_MS,
      log: opts.log ?? console.error,
    }
  }

  async start(opts: {
    sessionId: string
    language?: string
    vocabulary?: string[]
    failOnDrop?: boolean
  }): Promise<TranscriberSession> {
    const urlFor = (track: Track) =>
      listenUrl(this.#opts.url, {
        model: this.#opts.model,
        language: opts.language,
        vocabulary: opts.vocabulary,
        // Only the call's side is diarized: the microphone is the member (or, in a room, the
        // member's "Me" stays one label so their own lines and action items stay theirs).
        diarize: track === 'them' && !opts.failOnDrop,
      })
    const { apiKey, keepAliveMs, retryMs, log } = this.#opts
    return new DeepgramSession({
      apiKey,
      urls: { me: urlFor('me'), them: urlFor('them') },
      keepAliveMs,
      retryMs,
      log,
      sessionId: opts.sessionId,
      failOnDrop: opts.failOnDrop ?? false,
      finishTimeoutMs: opts.failOnDrop ? DICTATION_FINISH_TIMEOUT_MS : FINISH_TIMEOUT_MS,
    })
  }
}

interface SessionConfig {
  apiKey: string
  urls: Record<Track, string>
  keepAliveMs: number
  retryMs: number
  sessionId: string
  log: (message: string) => void
  /** A connection Deepgram drops before finish() is an error, not a reconnect (dictation). */
  failOnDrop: boolean
  /** How long finish() waits for Deepgram to close after CloseStream. */
  finishTimeoutMs: number
}

class DeepgramSession implements TranscriberSession {
  readonly #events = new SessionEvents()
  readonly #tracks: Record<Track, TrackStream>
  #finished = false
  readonly on: TranscriberSession['on']

  constructor(config: SessionConfig) {
    this.on = this.#events.on
    const deliver = (seg: TranscriptSegment) => {
      if (!this.#finished) this.#events.segment(seg)
    }
    const fail = (err: Error) => {
      if (!this.#finished) this.#events.error(err)
    }
    const gap = (track: Track) => {
      if (!this.#finished) this.#events.gap(track)
    }
    this.#tracks = {
      me: new TrackStream('me', config, deliver, fail, gap),
      them: new TrackStream('them', config, deliver, fail, gap),
    }
  }

  #finishPromise: Promise<void> | null = null

  sendAudio(track: Track, pcm16: Uint8Array): void {
    if (!this.#finished && !this.#finishPromise) this.#tracks[track].send(pcm16)
  }

  async finish(): Promise<void> {
    if (this.#finishPromise) return this.#finishPromise
    this.#finishPromise = Promise.all(TRACKS.map((track) => this.#tracks[track].finish())).then(
      () => {
        this.#finished = true
        this.#events.clear()
      },
    )
    return this.#finishPromise
  }
}

/**
 * One track's stream. The connection opens on the first audio and, if Deepgram drops it, reopens
 * on later audio after `retryMs`; audio sent meanwhile is queued, up to MAX_QUEUED_BYTES.
 */
class TrackStream {
  readonly #track: Track
  readonly #config: SessionConfig
  readonly #deliver: (seg: TranscriptSegment) => void
  readonly #fail: (err: Error) => void
  readonly #gap: (track: Track) => void
  #ws: WebSocket | null = null
  #queue: Uint8Array[] = []
  #queuedBytes = 0
  #retryAt = 0
  #bytesSent = 0
  /** Audio on this track before the current connection opened. */
  #offsetMs = 0
  #lastSentAt = 0
  #keepAlive: ReturnType<typeof setInterval> | null = null
  #finishing = false
  #finishPromise: Promise<void> | null = null

  constructor(
    track: Track,
    config: SessionConfig,
    deliver: (seg: TranscriptSegment) => void,
    fail: (err: Error) => void,
    gap: (track: Track) => void,
  ) {
    this.#track = track
    this.#config = config
    this.#deliver = deliver
    this.#fail = fail
    this.#gap = gap
  }

  send(pcm16: Uint8Array): void {
    if (this.#finishing) return
    if (this.#ws === null && Date.now() >= this.#retryAt) this.#connect()
    if (this.#ws?.readyState === WebSocket.OPEN) {
      this.#write(pcm16)
      return
    }
    this.#queue.push(pcm16)
    this.#queuedBytes += pcm16.length
    if (this.#queuedBytes > MAX_QUEUED_BYTES) this.#gap(this.#track)
    while (this.#queuedBytes > MAX_QUEUED_BYTES) {
      const dropped = this.#queue.shift()
      this.#queuedBytes -= dropped?.length ?? 0
      // Skipped audio still counts towards the track's timeline.
      this.#bytesSent += dropped?.length ?? 0
    }
  }

  /** Asks Deepgram to flush (CloseStream) and waits for it to close the connection. */
  finish(): Promise<void> {
    if (this.#finishPromise) return this.#finishPromise
    this.#finishing = true
    // Audio queued while waiting to reconnect would otherwise never be heard; the open handler
    // sends it before CloseStream goes.
    if (this.#ws === null && this.#queue.length > 0) this.#connect()
    const ws = this.#ws
    if (ws === null) {
      this.#finishPromise = Promise.resolve()
      return this.#finishPromise
    }
    // Only a normal close after CloseStream means Deepgram flushed every word; a flush that
    // times out, ends abnormally or never starts (the socket was already closing) left a hole.
    let gapped = false
    const flushFailed = () => {
      if (gapped) return
      gapped = true
      this.#gap(this.#track)
    }
    this.#finishPromise = new Promise((resolve) => {
      let done = false
      const settle = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        this.#config.log(`deepgram ${this.#config.sessionId}/${this.#track}: no close after flush`)
        flushFailed()
        ws.terminate()
        settle()
      }, this.#config.finishTimeoutMs)
      timer.unref?.()
      ws.once('close', (code: number) => {
        if (code !== 1000) flushFailed()
        settle()
      })
      const closeStream = () => {
        try {
          ws.send(JSON.stringify({ type: 'CloseStream' }))
        } catch {
          flushFailed()
          ws.terminate()
          settle()
        }
      }
      if (ws.readyState === WebSocket.OPEN) closeStream()
      else if (ws.readyState === WebSocket.CONNECTING) ws.once('open', closeStream)
      else {
        flushFailed()
        ws.terminate()
        settle()
      }
    })
    return this.#finishPromise
  }

  #connect(): void {
    const ws = new WebSocket(this.#config.urls[this.#track], {
      headers: { Authorization: `Token ${this.#config.apiKey}` },
    })
    this.#ws = ws
    this.#offsetMs = Math.floor(this.#bytesSent / PCM_BYTES_PER_MS)
    const offsetMs = this.#offsetMs
    ws.on('open', () => {
      const queued = this.#queue
      this.#queue = []
      this.#queuedBytes = 0
      for (const pcm of queued) this.#write(pcm)
      this.#keepAlive = setInterval(() => this.#keepAliveTick(ws), this.#config.keepAliveMs)
      this.#keepAlive.unref?.()
    })
    ws.on('message', (data, isBinary) => {
      if (isBinary) return
      let message: unknown
      try {
        message = JSON.parse(data.toString())
      } catch {
        return
      }
      for (const segment of segmentsFromMessage(message, this.#track, offsetMs)) {
        this.#deliver(segment)
      }
    })
    ws.on('error', (err) => {
      // The detail (status, network cause) can name the account; it stays in the server log.
      this.#config.log(`deepgram ${this.#config.sessionId}/${this.#track}: ${err.message}`)
      this.#fail(new HotsauceError('asr_error', 'Live transcription failed; audio is still saved'))
    })
    ws.on('close', (code) => {
      if (this.#keepAlive) clearInterval(this.#keepAlive)
      this.#keepAlive = null
      if (this.#ws === ws) this.#ws = null
      this.#retryAt = Date.now() + this.#config.retryMs
      // Words in flight on a connection that closed before its flush were never delivered.
      if (!this.#finishing) this.#gap(this.#track)
      // Words in flight on the dropped connection are gone: for a dictation, say so, so the
      // whole recording is sent again rather than a transcript with a hole in it.
      if (this.#config.failOnDrop && !this.#finishing) {
        this.#config.log(`deepgram ${this.#config.sessionId}/${this.#track}: dropped (${code})`)
        this.#fail(new HotsauceError('asr_error', 'Live transcription dropped'))
      }
    })
  }

  #write(pcm16: Uint8Array): void {
    this.#ws?.send(pcm16)
    this.#bytesSent += pcm16.length
    this.#lastSentAt = Date.now()
  }

  #keepAliveTick(ws: WebSocket): void {
    if (ws.readyState !== WebSocket.OPEN) return
    if (Date.now() - this.#lastSentAt >= Math.floor(this.#config.keepAliveMs * 0.9)) {
      ws.send(JSON.stringify({ type: 'KeepAlive' }))
    }
  }
}
