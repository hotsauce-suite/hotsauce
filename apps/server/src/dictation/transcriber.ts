import { z } from 'zod'
import { HotsauceError } from '../errors.js'
import { readWav } from './wav.js'

export interface TranscribeOptions {
  mimeType: string
  /** Words to bias recognition toward (Deepgram `keyterm`). */
  keyterms: string[]
  language?: string | undefined
}

export interface TranscribeResult {
  text: string
  durationMs: number
}

export interface DirectTokenGrant {
  token: string
  expiresIn: number
}

/** Batch speech-to-text for one dictation (ARCHITECTURE §9.1). */
export interface DictationTranscriber {
  transcribe(audio: Uint8Array, opts: TranscribeOptions): Promise<TranscribeResult>
  /** Optional short-lived scoped token so the Mac app can stream directly to the ASR edge. */
  grantDirectToken?(opts: { ttlSeconds: number }): Promise<DirectTokenGrant | null>
}

/**
 * Deterministic stand-in (ASR_PROVIDER=fake). Says how long the audio was, with filler words so
 * the cleanup pass has something to remove. Records each call's options for tests.
 */
export class FakeDictationTranscriber implements DictationTranscriber {
  readonly calls: TranscribeOptions[] = []
  grantDirectToken?: (opts: { ttlSeconds: number }) => Promise<DirectTokenGrant | null>

  async transcribe(audio: Uint8Array, opts: TranscribeOptions): Promise<TranscribeResult> {
    this.calls.push(opts)
    // 16 kHz mono PCM16 is 32 bytes per millisecond, for audio that isn't WAV.
    const durationMs = readWav(audio)?.durationMs ?? Math.round(audio.length / 32)
    const seconds = (durationMs / 1000).toFixed(1)
    return { text: `um so this is a fake dictation, uh, of ${seconds} seconds`, durationMs }
  }
}

const DEEPGRAM_LISTEN_URL = 'https://api.deepgram.com/v1/listen'
const DEEPGRAM_GRANT_URL = 'https://api.deepgram.com/v1/auth/grant'
// With the cleanup's 15 s, the whole dictation stays inside the Mac app's 90 s wait.
const REQUEST_TIMEOUT_MS = 45_000
const GRANT_TIMEOUT_MS = 5_000

const DeepgramGrantResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
})

const DeepgramResponse = z.object({
  metadata: z.object({ duration: z.number() }).partial().optional(),
  results: z.object({
    channels: z.array(z.object({ alternatives: z.array(z.object({ transcript: z.string() })) })),
  }),
})

/** Deepgram's model for dictation, and its name as people say it (Dictate → Models). */
export const DEEPGRAM_DICTATION_MODEL = { id: 'nova-3', name: 'Deepgram Nova-3' } as const

/** The pre-recorded URL: nova-3 with smart formatting, each custom word as a `keyterm`. */
export function deepgramBatchUrl(
  base: string,
  opts: { keyterms: string[]; language?: string | undefined },
): string {
  const url = new URL(base)
  url.searchParams.set('model', DEEPGRAM_DICTATION_MODEL.id)
  url.searchParams.set('smart_format', 'true')
  url.searchParams.set('punctuate', 'true')
  if (opts.language) url.searchParams.set('language', opts.language)
  for (const term of opts.keyterms) url.searchParams.append('keyterm', term)
  return url.href
}

/** A Deepgram pre-recorded response as a result; asr_error when it isn't one. */
export function mapDeepgramResponse(body: unknown): TranscribeResult {
  const parsed = DeepgramResponse.safeParse(body)
  if (!parsed.success)
    throw new HotsauceError('asr_error', 'The transcription service answered oddly')
  const text = parsed.data.results.channels[0]?.alternatives[0]?.transcript.trim() ?? ''
  const seconds = parsed.data.metadata?.duration ?? 0
  return { text, durationMs: Math.round(seconds * 1000) }
}

export interface DeepgramDictationOptions {
  apiKey: string
  /** Tests point this at a local server. */
  url?: string
  grantUrl?: string
  fetch?: typeof fetch
  log?: (message: string) => void
}

/** Deepgram's pre-recorded API (ASR_PROVIDER=deepgram). Failures are asr_error; detail is logged. */
export class DeepgramDictationTranscriber implements DictationTranscriber {
  readonly #opts: DeepgramDictationOptions

  constructor(opts: DeepgramDictationOptions) {
    this.#opts = opts
  }

  async transcribe(audio: Uint8Array, opts: TranscribeOptions): Promise<TranscribeResult> {
    const log = this.#opts.log ?? console.error
    const url = deepgramBatchUrl(this.#opts.url ?? DEEPGRAM_LISTEN_URL, opts)
    let res: Response
    try {
      res = await (this.#opts.fetch ?? fetch)(url, {
        method: 'POST',
        headers: { Authorization: `Token ${this.#opts.apiKey}`, 'Content-Type': opts.mimeType },
        body: audio as Uint8Array<ArrayBuffer>,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (err) {
      log(`deepgram dictation request failed: ${err instanceof Error ? err.name : 'error'}`)
      throw new HotsauceError('asr_error', 'Couldn’t reach the transcription service')
    }
    if (!res.ok) {
      // Deepgram's error body names the problem, never the audio's content.
      log(`deepgram dictation ${res.status}: ${(await res.text()).slice(0, 300)}`)
      throw new HotsauceError('asr_error', 'The transcription service refused this audio')
    }
    return mapDeepgramResponse(await res.json())
  }

  async grantDirectToken(opts: { ttlSeconds: number }): Promise<DirectTokenGrant | null> {
    if (!this.#opts.apiKey) return null
    const log = this.#opts.log ?? console.error
    let res: Response
    try {
      res = await (this.#opts.fetch ?? fetch)(this.#opts.grantUrl ?? DEEPGRAM_GRANT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Token ${this.#opts.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl_seconds: opts.ttlSeconds }),
        signal: AbortSignal.timeout(GRANT_TIMEOUT_MS),
      })
    } catch (err) {
      log(`deepgram grant request failed: ${err instanceof Error ? err.name : 'error'}`)
      return null
    }
    if (!res.ok) {
      log(`deepgram grant ${res.status}: ${(await res.text()).slice(0, 200)}`)
      return null
    }
    let body: unknown
    try {
      body = await res.json()
    } catch {
      log('deepgram grant returned non-JSON body')
      return null
    }
    const parsed = DeepgramGrantResponse.safeParse(body)
    if (!parsed.success) return null
    return { token: parsed.data.access_token, expiresIn: parsed.data.expires_in }
  }
}
