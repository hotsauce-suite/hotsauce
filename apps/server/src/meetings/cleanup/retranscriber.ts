import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { z } from 'zod'
import { HotsauceError } from '../../errors.js'
import { readSpans } from '../audio/silence.js'
import { pcmSeconds, WAV_HEADER_BYTES, wavStream } from '../audio/wav.js'
import { diarizedSpeaker } from '../transcriber/deepgram.js'
import { speakerFor, type Track, type TranscriptSegment } from '../transcriber/types.js'

export interface RetranscribeInput {
  track: Track
  /** The session's PCM file for the track (16 kHz mono PCM16 LE) and how much of it to send. */
  file: string
  bytes: number
  /** Send only these byte ranges of `file`, in order (silence trimmed); `bytes` is their total. */
  spans?: ReadonlyArray<{ from: number; to: number }>
  /** Deepgram keyterms: the meeting's attendees and word lists. */
  vocabulary: string[]
  signal?: AbortSignal
}

/** A segment as the speech service heard it, with its words' times (ms of the audio sent). */
export interface HeardSegment extends TranscriptSegment {
  words?: Array<{ at: number; end: number; text: string }>
}

/**
 * Pre-recorded speech-to-text for a whole meeting track after the call (ARCHITECTURE §7.11).
 * Segments come back final, with `at` in the track's audio milliseconds like the live ones.
 */
export interface MeetingRetranscriber {
  transcribe(input: RetranscribeInput): Promise<HeardSegment[]>
}

/**
 * Deterministic stand-in for tests. By default one line per `secondsPerLine` of the audio sent,
 * "my clean words n" (mic) or "their tidy sentence n" (call), the call's side alternating between
 * `speakers` labels when set. With `listen`, it hears the audio as Deepgram does: each run of
 * sound is a word ("w1", "w2"…, timed), and words closer than `UTT_SPLIT_S` make one utterance.
 */
export class FakeRetranscriber implements MeetingRetranscriber {
  readonly calls: RetranscribeInput[] = []
  readonly #secondsPerLine: number
  readonly #speakers: number
  readonly #fail: boolean
  readonly #listen: boolean

  constructor(
    opts: { secondsPerLine?: number; speakers?: number; fail?: boolean; listen?: boolean } = {},
  ) {
    this.#secondsPerLine = opts.secondsPerLine ?? 1
    this.#speakers = opts.speakers ?? 0
    this.#fail = opts.fail ?? false
    this.#listen = opts.listen ?? false
  }

  async transcribe(input: RetranscribeInput): Promise<HeardSegment[]> {
    this.calls.push(input)
    // Like the real one, it reads the PCM: a file deleted under it fails the same way.
    const needed = input.spans ? Math.max(0, ...input.spans.map((s) => s.to)) : input.bytes
    if ((await stat(input.file)).size < needed) throw new Error('PCM shorter than said')
    if (this.#fail)
      throw new HotsauceError('asr_error', 'The transcription service refused this audio')
    if (this.#listen) return this.#hear(input)
    const seconds = Math.max(1, pcmSeconds(input.bytes))
    const out: HeardSegment[] = []
    for (let s = 0, n = 1; s < seconds; s += this.#secondsPerLine, n++) {
      out.push({
        track: input.track,
        speaker: this.#speaker(input.track, n - 1),
        at: s * 1000,
        durationMs: this.#secondsPerLine * 1000,
        // Unlike the other track's words, so the echo filter keeps both.
        text: input.track === 'me' ? `my clean words ${n}` : `their tidy sentence ${n}`,
        final: true,
      })
    }
    return out
  }

  #speaker(track: Track, index: number): string {
    return track === 'them' && this.#speakers > 0
      ? diarizedSpeaker(index % this.#speakers)
      : speakerFor(track)
  }

  /** Words are runs of 20 ms frames louder than -45 dBFS; utterances split at 0.8 s of quiet. */
  async #hear(input: RetranscribeInput): Promise<HeardSegment[]> {
    const chunks: Buffer[] = []
    const source = input.spans
      ? readSpans(input.file, input.spans)
      : input.bytes > 0
        ? createReadStream(input.file, { start: 0, end: input.bytes - 1 })
        : []
    for await (const chunk of source) chunks.push(chunk as Buffer)
    const pcm = Buffer.concat(chunks)
    const frame = 640
    const words: Array<{ at: number; end: number; text: string }> = []
    let start = -1
    const loud = (i: number) => {
      let sum = 0
      for (let j = i; j < i + frame; j += 2) sum += pcm.readInt16LE(j) ** 2
      return Math.sqrt(sum / (frame / 2)) > 32_768 * 10 ** (-45 / 20)
    }
    let i = 0
    for (; i + frame <= pcm.length; i += frame) {
      if (loud(i)) {
        if (start < 0) start = i
      } else if (start >= 0) {
        words.push({ at: start / 32, end: i / 32, text: `w${words.length + 1}` })
        start = -1
      }
    }
    if (start >= 0) words.push({ at: start / 32, end: i / 32, text: `w${words.length + 1}` })
    const out: HeardSegment[] = []
    let current: typeof words = []
    const flush = () => {
      const first = current[0]
      const last = current.at(-1)
      if (!first || !last) return
      out.push({
        track: input.track,
        speaker: this.#speaker(input.track, out.length),
        at: first.at,
        durationMs: last.end - first.at,
        text: current.map((w) => w.text).join(' '),
        final: true,
        words: current,
      })
      current = []
    }
    for (const w of words) {
      const last = current.at(-1)
      if (last && w.at - last.end >= UTT_SPLIT_S * 1000) flush()
      current.push(w)
    }
    flush()
    return out
  }
}

const DEEPGRAM_LISTEN_URL = 'https://api.deepgram.com/v1/listen'
/**
 * Silence (seconds) that ends an utterance. Set explicitly, as Deepgram's default: trimmed
 * silences keep longer gaps than this (audio/silence.ts), so separate turns stay separate.
 */
export const UTT_SPLIT_S = 0.8
// Deepgram does an hour in well under a minute; this is the "something is wrong" line. Enhance
// stops waiting long before it (TranscriptCleanup's wait).
const REQUEST_TIMEOUT_MS = 10 * 60_000

const Utterance = z.object({
  transcript: z.string(),
  start: z.number(),
  end: z.number(),
  speaker: z.number().int().nonnegative().optional(),
  words: z
    .array(
      z.object({
        word: z.string(),
        punctuated_word: z.string().optional(),
        start: z.number(),
        end: z.number(),
      }),
    )
    .optional(),
})
const DeepgramResponse = z.object({
  results: z.object({ utterances: z.array(Utterance).optional() }),
})

/** The pre-recorded URL for one track: nova-3, smart formatting, utterances, keyterms. */
export function retranscribeUrl(
  base: string,
  opts: { model: string; vocabulary: string[]; diarize: boolean },
): string {
  const url = new URL(base)
  const params = url.searchParams
  params.set('model', opts.model)
  params.set('smart_format', 'true')
  params.set('punctuate', 'true')
  params.set('utterances', 'true')
  params.set('utt_split', String(UTT_SPLIT_S))
  if (opts.diarize) params.set('diarize', 'true')
  for (const term of opts.vocabulary) params.append('keyterm', term)
  return url.href
}

/**
 * Deepgram's utterances as final segments. Diarized utterances are labelled "Speaker n" like the
 * live call side; otherwise the track's speaker. asr_error when the body isn't a Deepgram answer.
 */
export function segmentsFromUtterances(
  body: unknown,
  track: Track,
  diarize: boolean,
): HeardSegment[] {
  const parsed = DeepgramResponse.safeParse(body)
  if (!parsed.success) {
    throw new HotsauceError('asr_error', 'The transcription service answered oddly')
  }
  return (parsed.data.results.utterances ?? [])
    .map((u) => ({
      track,
      speaker: diarize && u.speaker !== undefined ? diarizedSpeaker(u.speaker) : speakerFor(track),
      at: Math.round(u.start * 1000),
      durationMs: Math.max(0, Math.round((u.end - u.start) * 1000)),
      text: u.transcript.trim(),
      final: true as const,
      ...(u.words?.length
        ? {
            words: u.words.map((w) => ({
              at: Math.round(w.start * 1000),
              end: Math.round(w.end * 1000),
              text: w.punctuated_word ?? w.word,
            })),
          }
        : {}),
    }))
    .filter((s) => s.text !== '')
}

export interface DeepgramRetranscriberOptions {
  apiKey: string
  model?: string
  /** Tests point this at a local server. */
  url?: string
  fetch?: typeof fetch
  log?: (message: string) => void
}

/** Deepgram's pre-recorded API, streaming the track's WAV from disk. Failures are asr_error. */
export class DeepgramRetranscriber implements MeetingRetranscriber {
  readonly #opts: DeepgramRetranscriberOptions

  constructor(opts: DeepgramRetranscriberOptions) {
    this.#opts = opts
  }

  async transcribe(input: RetranscribeInput): Promise<HeardSegment[]> {
    const log = this.#opts.log ?? console.error
    // Only the call's side can be several people; the mic is the member (as live).
    const diarize = input.track === 'them'
    const url = retranscribeUrl(this.#opts.url ?? DEEPGRAM_LISTEN_URL, {
      model: this.#opts.model ?? 'nova-3',
      vocabulary: input.vocabulary,
      diarize,
    })
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
    let res: Response
    try {
      res = await (this.#opts.fetch ?? fetch)(url, {
        method: 'POST',
        headers: {
          Authorization: `Token ${this.#opts.apiKey}`,
          'Content-Type': 'audio/wav',
          // Known up front, so the body goes as one sized upload, not chunked.
          'Content-Length': String(input.bytes + WAV_HEADER_BYTES),
        },
        body: Readable.toWeb(
          wavStream(input.file, input.bytes, input.spans),
        ) as ReadableStream<Uint8Array>,
        // Streamed from disk (Node's fetch needs this to send a stream), never held in memory.
        duplex: 'half',
        signal,
      } as RequestInit & { duplex: 'half' })
    } catch (err) {
      log(`deepgram retranscribe request failed: ${err instanceof Error ? err.name : 'error'}`)
      throw new HotsauceError('asr_error', 'Couldn’t reach the transcription service')
    }
    if (!res.ok) {
      // Deepgram's error body names the problem, never the audio's content.
      log(`deepgram retranscribe ${res.status}: ${(await res.text()).slice(0, 300)}`)
      throw new HotsauceError('asr_error', 'The transcription service refused this audio')
    }
    let body: unknown
    try {
      body = await res.json()
    } catch {
      // A JSON error quotes the body, which is the transcript: log nothing of it.
      log('deepgram retranscribe: the answer was not JSON')
      throw new HotsauceError('asr_error', 'The transcription service answered oddly')
    }
    return segmentsFromUtterances(body, input.track, diarize)
  }
}
