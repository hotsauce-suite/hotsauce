import { ulid } from 'ulid'
import { z } from 'zod'
import type { Authenticator, Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import type {
  Transcriber,
  TranscriberSession,
  TranscriptSegment,
} from '../meetings/transcriber/types.js'
import { MAX_AUTH_FRAME_BYTES, principalFromAuthMessage } from '../sync/handshake.js'
import { authenticateDevice } from './device-auth.js'
import {
  type Dictation,
  MAX_DICTATION_MS,
  MAX_SELECTED_TEXT,
  type Speculation,
  streamCleanupBudgetMs,
} from './service.js'
import { DEVICE_TOKEN_PREFIX, PHONE_TOKEN_PREFIX } from './store.js'

/** 16 kHz mono PCM16: 32 bytes a millisecond. */
const PCM_BYTES_PER_MS = 32
const MAX_STREAM_BYTES = MAX_DICTATION_MS * PCM_BYTES_PER_MS
/** Audio sent before the stream is ready (auth, Deepgram's handshake) is held, up to 30 s. */
const MAX_EARLY_BYTES = 30_000 * PCM_BYTES_PER_MS
/** A stream that goes quiet (a Mac asleep, a dropped network) is ended, Deepgram included. */
const IDLE_MS = 20_000
/** And none outlives the longest dictation, whatever it sends. */
const MAX_LIFETIME_MS = MAX_DICTATION_MS + 60_000
/**
 * A pause this long after Deepgram's last final words starts a cleanup of the transcript so far,
 * so a member who stops talking before letting go of the key finds it ready (the cleanup was
 * most of the wait). Speaking again just means a newer one replaces it.
 */
const SPECULATE_AFTER_MS = 300
/**
 * At most this many speculative cleanups per dictation, one at a time: a long dictation with many
 * pauses mustn't turn into a model call per pause on an ever longer transcript.
 */
const MAX_SPECULATIONS = 4

const StartBase = {
  type: z.literal('start'),
  mode: z.enum(['clean', 'literal', 'voice']).default('clean'),
  app_name: z.string().max(200).optional(),
  app_bundle: z.string().max(200).optional(),
  language: z
    .string()
    .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/)
    .optional(),
  /** When true, forward live finalized + interim transcripts as `{ type: 'partial', text, interim }`. */
  live: z.boolean().default(false),
  selected_text: z.string().max(MAX_SELECTED_TEXT).optional(),
}
const Start = z.union([
  z.object({ ...StartBase, token: z.string().min(1) }),
  z.object({ ...StartBase, devUser: z.string().min(1) }),
])
/** A paused dictation keeps the stream alive up to this long before giving up. */
const MAX_PAUSE_MS = 10 * 60_000
const Control = z.object({
  type: z.enum(['finish', 'cancel', 'pause', 'resume']),
  mode: z.enum(['clean', 'literal', 'voice']).optional(),
  selected_text: z.string().max(MAX_SELECTED_TEXT).optional(),
})

/** Close codes, so the Mac can tell "connect again" from "try the upload instead". */
export const WS_DICTATION_UNAUTHORIZED = 4401
export const WS_DICTATION_FORBIDDEN = 4403
export const WS_DICTATION_RATE_LIMITED = 4429
export const WS_DICTATION_FAILED = 4500

export interface DictationSocket {
  send(data: string): void
  close(code: number, reason: string): void
}

type Phase = 'auth' | 'starting' | 'streaming' | 'finishing' | 'done'

/**
 * `/ws/dictation` (ARCHITECTURE §9.2): the Mac or web app streams 16 kHz PCM while the member
 * speaks, so live words can appear as they talk and on stop only Deepgram's last words and the
 * cleanup remain. The first message is `{ type: 'start', token | devUser, mode, app_name?,
 * app_bundle?, language?, live? }` (a Mac `hdt_` device token, a Clerk session JWT, or a dev
 * user); then binary audio; while streaming with `live: true`, `{ type: 'partial', text, interim }`
 * carries settled and in-progress words; then `{ type: 'finish' }`, answered by
 * `{ type: 'result', ...DictateResult }`, or `{ type: 'cancel' }`. Any failure is
 * `{ type: 'error', code, message }` and a close, and the client can upload the audio instead.
 */
export class DictationSocketServer {
  readonly #dictation: Dictation
  readonly #auth: Pick<Authenticator, 'principalForUser'> &
    Partial<Pick<Authenticator, 'authenticate'>>
  readonly #authUrl: string
  readonly #transcriber: Transcriber
  readonly #authTimeoutMs: number
  readonly #idleMs: number
  readonly #pauseMs: number
  readonly #speculateAfterMs: number
  readonly #cleanupBudgetMs: number | undefined
  readonly #active = new Set<() => void>()

  constructor(opts: {
    dictation: Dictation
    auth: Pick<Authenticator, 'principalForUser'> & Partial<Pick<Authenticator, 'authenticate'>>
    authUrl?: string
    transcriber: Transcriber
    authTimeoutMs?: number
    idleMs?: number
    pauseMs?: number
    speculateAfterMs?: number
    /** Tests: the cleanup's budget after key-up, instead of `streamCleanupBudgetMs`. */
    cleanupBudgetMs?: number
  }) {
    this.#dictation = opts.dictation
    this.#auth = opts.auth
    this.#authUrl = opts.authUrl ?? 'http://localhost/ws/dictation'
    this.#transcriber = opts.transcriber
    this.#authTimeoutMs = opts.authTimeoutMs ?? 5_000
    this.#idleMs = opts.idleMs ?? IDLE_MS
    this.#pauseMs = opts.pauseMs ?? MAX_PAUSE_MS
    this.#speculateAfterMs = opts.speculateAfterMs ?? SPECULATE_AFTER_MS
    this.#cleanupBudgetMs = opts.cleanupBudgetMs
  }

  /** Closes every open dictation socket and stops its timers (server shutdown). */
  stop(): void {
    for (const close of [...this.#active]) close()
  }

  connect(socket: DictationSocket): {
    text(data: string): void
    binary(data: Uint8Array): void
    closed(): void
  } {
    let phase: Phase = 'auth'
    let principal: Principal | null = null
    let start: z.infer<typeof Start> | null = null
    let session: TranscriberSession | null = null
    let bytes = 0
    const early: Uint8Array[] = []
    let earlyBytes = 0
    let finishRequested = false
    let paused = false
    const finals: TranscriptSegment[] = []
    let interim = ''
    let lastPartial = ''
    let speculation: Speculation | null = null
    let speculateTimer: ReturnType<typeof setTimeout> | undefined
    const transcriptSoFar = () =>
      [...finals]
        .sort((a, b) => a.at - b.at)
        .map((s) => s.text)
        .join(' ')
    let speculations = 0
    let speculating = false
    let speculateAgain = false
    const scheduleSpeculation = () => {
      clearTimeout(speculateTimer)
      speculateTimer = setTimeout(() => {
        if (phase !== 'streaming' || !principal || !start) return
        if (speculations >= MAX_SPECULATIONS) return
        if (speculating) {
          // Try again with the newer transcript once this one is back.
          speculateAgain = true
          return
        }
        const transcript = transcriptSoFar().trim()
        if (speculation?.transcript === transcript) return
        const next = this.#dictation.speculate(principal, transcript, {
          mode: start.mode,
          appName: start.app_name,
          appBundle: start.app_bundle,
          language: start.language,
          selectedText: start.selected_text,
        })
        if (!next) return
        speculation = next
        speculations += 1
        speculating = true
        const settled = () => {
          speculating = false
          if (speculateAgain) {
            speculateAgain = false
            scheduleSpeculation()
          }
        }
        // A failure is the cleanup's own fallback; nothing may go unhandled while no one waits.
        next.result.then(settled, settled)
      }, this.#speculateAfterMs)
    }

    let idleTimer: ReturnType<typeof setTimeout> | undefined
    let pauseTimer: ReturnType<typeof setTimeout> | undefined
    const teardown = () => {
      if (phase === 'done') return
      phase = 'done'
      stopTimers()
      void session?.finish().catch(() => {})
      socket.close(1001, 'server shutting down')
    }
    this.#active.add(teardown)
    const stopTimers = () => {
      this.#active.delete(teardown)
      clearTimeout(speculateTimer)
      clearTimeout(timer)
      clearTimeout(idleTimer)
      clearTimeout(pauseTimer)
      clearTimeout(lifetimeTimer)
    }
    const fail = (err: unknown) => {
      if (phase === 'done') return
      phase = 'done'
      stopTimers()
      const error =
        err instanceof HotsauceError
          ? err
          : new HotsauceError('asr_error', 'The dictation stream failed')
      if (!(err instanceof HotsauceError)) {
        console.error(`dictation stream failed: ${err instanceof Error ? err.name : 'error'}`)
      }
      socket.send(JSON.stringify({ type: 'error', code: error.code, message: error.message }))
      socket.close(closeCodeFor(error), error.code)
      void session?.finish().catch(() => {})
    }

    const timer = setTimeout(() => {
      if (phase === 'auth') fail(new HotsauceError('unauthorized', 'No start message'))
    }, this.#authTimeoutMs)
    const lifetimeTimer = setTimeout(
      () => fail(new HotsauceError('bad_request', 'A dictation can be at most 10 minutes')),
      MAX_LIFETIME_MS + this.#pauseMs,
    )
    const stillHearing = () => {
      if (paused) return
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        if (!paused && (phase === 'starting' || phase === 'streaming')) {
          fail(new HotsauceError('asr_error', 'No audio for 20 seconds'))
        }
      }, this.#idleMs)
    }
    const armPauseTimer = () => {
      clearTimeout(pauseTimer)
      pauseTimer = setTimeout(() => {
        if (paused && (phase === 'starting' || phase === 'streaming')) {
          fail(new HotsauceError('asr_error', 'Dictation paused too long'))
        }
      }, this.#pauseMs)
    }

    const finish = async () => {
      if (phase !== 'streaming' || !session || !principal || !start) return
      phase = 'finishing'
      paused = false
      clearTimeout(idleTimer)
      clearTimeout(pauseTimer)
      const finishedAt = performance.now()
      await session.finish()
      // Closed, cancelled or failed while Deepgram flushed: don't pay for a cleanup no one gets.
      if (phase !== 'finishing') return
      clearTimeout(speculateTimer)
      const transcript = transcriptSoFar()
      const result = await this.#dictation.finish(
        principal,
        {
          transcript,
          durationMs: Math.round(bytes / PCM_BYTES_PER_MS),
          // What the member waits for after key-up: Deepgram's last words, not the whole audio.
          asrMs: Math.round(performance.now() - finishedAt),
          bytes,
          mode: start.mode,
          appName: start.app_name,
          appBundle: start.app_bundle,
          language: start.language,
          selectedText: start.selected_text,
          via: 'stream',
        },
        speculation,
        // What is left of the Mac's wait once Deepgram has flushed (S5).
        this.#cleanupBudgetMs ??
          streamCleanupBudgetMs(
            Math.round(bytes / PCM_BYTES_PER_MS),
            start.mode,
            Boolean(start.selected_text),
          ) - Math.round(performance.now() - finishedAt),
      )
      if (phase !== 'finishing') return
      phase = 'done'
      stopTimers()
      socket.send(JSON.stringify({ type: 'result', ...result }))
      socket.close(1000, 'done')
    }

    const begin = async (message: z.infer<typeof Start>) => {
      phase = 'starting'
      start = message
      if ('token' in message && message.token.startsWith(DEVICE_TOKEN_PREFIX)) {
        const device = await authenticateDevice(this.#auth, this.#dictation.store, message.token)
        if (phase !== 'starting') return // closed while we checked the token
        principal = device.principal
        this.#dictation.refuseMacAudio(principal)
      } else {
        if ('token' in message && message.token.startsWith(PHONE_TOKEN_PREFIX)) {
          throw new HotsauceError('unauthorized', 'Sign in to dictate')
        }
        if (!this.#auth.authenticate) {
          throw new HotsauceError('unauthorized', 'Sign in to dictate')
        }
        const authPayload =
          'token' in message
            ? JSON.stringify({ type: 'auth', token: message.token })
            : JSON.stringify({ type: 'auth', devUser: message.devUser })
        const resolved = await principalFromAuthMessage(
          this.#auth as Authenticator,
          this.#authUrl,
          authPayload,
        )
        if (phase !== 'starting') return
        if (!resolved) throw new HotsauceError('unauthorized', 'Sign in to dictate')
        principal = resolved
      }
      this.#dictation.takeSlot(principal)
      if (paused) armPauseTimer()
      else stillHearing()
      session = await this.#transcriber.start({
        sessionId: `dictation-${ulid()}`,
        vocabulary: this.#dictation.keyterms(principal),
        ...(message.language ? { language: message.language } : {}),
        failOnDrop: true,
      })
      const sendPartial = () => {
        if (!start?.live || phase !== 'streaming') return
        const text = transcriptSoFar().trim()
        const nextInterim = interim.trim()
        const payload = JSON.stringify({ type: 'partial', text, interim: nextInterim })
        if (payload === lastPartial) return
        lastPartial = payload
        socket.send(payload)
      }
      session.on('segment', (segment) => {
        if (segment.track !== 'me') return
        if (segment.final) {
          finals.push(segment)
          interim = ''
          scheduleSpeculation()
        } else {
          interim = segment.text
        }
        sendPartial()
      })
      session.on('error', fail)
      if (phase !== 'starting') {
        // Closed or failed while we were connecting.
        void session.finish().catch(() => {})
        return
      }
      phase = 'streaming'
      socket.send(JSON.stringify({ type: 'ready' }))
      for (const chunk of early) session.sendAudio('me', chunk)
      early.length = 0
      if (finishRequested) await finish()
    }

    return {
      text: (data) => {
        if (phase === 'done') return
        if (phase === 'auth' && Buffer.byteLength(data) > MAX_AUTH_FRAME_BYTES) {
          return fail(new HotsauceError('unauthorized', 'Start message too large'))
        }
        let json: unknown
        try {
          json = JSON.parse(data)
        } catch {
          return fail(new HotsauceError('bad_request', 'Not JSON'))
        }
        if (phase === 'auth') {
          const message = Start.safeParse(json)
          if (!message.success)
            return fail(new HotsauceError('unauthorized', 'Start with a device token'))
          clearTimeout(timer)
          begin(message.data).catch(fail)
          return
        }
        const control = Control.safeParse(json)
        if (!control.success) return fail(new HotsauceError('bad_request', 'Unknown message'))
        if (control.data.type === 'cancel') {
          phase = 'done'
          stopTimers()
          void session?.finish().catch(() => {})
          socket.close(1000, 'cancelled')
          return
        }
        if (control.data.type === 'pause') {
          if ((phase === 'starting' || phase === 'streaming') && !paused) {
            paused = true
            clearTimeout(idleTimer)
            armPauseTimer()
          }
          return
        }
        if (control.data.type === 'resume') {
          if ((phase === 'starting' || phase === 'streaming') && paused) {
            paused = false
            clearTimeout(pauseTimer)
            stillHearing()
          }
          return
        }
        if (phase === 'starting' || phase === 'streaming') {
          if (start) {
            const nextMode = control.data.mode ?? start.mode
            const nextSelected =
              control.data.selected_text !== undefined
                ? control.data.selected_text
                : start.selected_text
            if (nextMode !== start.mode || nextSelected !== start.selected_text) {
              start = { ...start, mode: nextMode, selected_text: nextSelected }
              speculation = null
            }
          }
        }
        if (phase === 'starting') {
          finishRequested = true
          return
        }
        if (phase === 'streaming') finish().catch(fail)
      },

      binary: (data) => {
        if (phase === 'done' || phase === 'finishing' || phase === 'auth' || paused) return
        stillHearing()
        bytes += data.length
        if (bytes > MAX_STREAM_BYTES) {
          return fail(new HotsauceError('bad_request', 'A dictation can be at most 10 minutes'))
        }
        if (phase === 'streaming' && session) {
          session.sendAudio('me', data)
          return
        }
        earlyBytes += data.length
        if (earlyBytes > MAX_EARLY_BYTES) {
          return fail(
            new HotsauceError('asr_error', 'The transcription service took too long to start'),
          )
        }
        early.push(data)
      },

      closed: () => {
        stopTimers()
        if (phase === 'done') return
        phase = 'done'
        void session?.finish().catch(() => {})
      },
    }
  }
}

function closeCodeFor(error: HotsauceError): number {
  switch (error.code) {
    case 'unauthorized':
      return WS_DICTATION_UNAUTHORIZED
    case 'domain_not_allowed':
    case 'forbidden':
      return WS_DICTATION_FORBIDDEN
    case 'rate_limited':
      return WS_DICTATION_RATE_LIMITED
    default:
      return WS_DICTATION_FAILED
  }
}
