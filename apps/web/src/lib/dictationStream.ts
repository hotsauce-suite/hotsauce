import { getAuthHeaders } from '../api/client'
import { authMessage } from '../api/ws'
import { PCM_PROCESSOR, TARGET_RATE } from '../apps/meetings/audio/pcm'
import workletUrl from '../apps/meetings/audio/worklet.ts?worker&url'

/** Live text heard so far during a streaming dictation. */
export interface LiveDictationState {
  /** Settled words the speech service has finalized. */
  committed: string
  /** In-progress words still being refined. */
  interim: string
}

/** Combines settled and in-progress live text into one string for inline preview. */
export function combineLiveText(live: LiveDictationState | null): string {
  if (!live) return ''
  const committed = live.committed.trim()
  const interim = live.interim.trim()
  if (committed && interim) return `${committed} ${interim}`
  return committed || interim
}

/** Max audio queued while the socket opens (~10 s of 16 kHz PCM16). */
const MAX_QUEUED_BYTES = 10 * 32_000
/** Max wait for the server's final result after `{ type: 'finish' }`. */
const FINISH_TIMEOUT_MS = 20_000

export interface LiveDictationSession {
  /** Ends the stream and resolves with the final cleaned text, or null to fall back to upload. */
  finish(): Promise<string | null>
  /** Cancels the stream without waiting for a result. */
  cancel(): void
}

export function dictationSocketUrl(origin = window.location.origin): string {
  const url = new URL('/ws/dictation', origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

/** Parses one server JSON frame from `/ws/dictation`. */
export function parseDictationFrame(
  raw: string,
):
  | { type: 'ready' }
  | { type: 'partial'; text: string; interim: string }
  | { type: 'result'; text: string }
  | { type: 'error'; code: string; message: string }
  | null {
  try {
    const data = JSON.parse(raw) as Record<string, unknown>
    if (data.type === 'ready') return { type: 'ready' }
    if (
      data.type === 'partial' &&
      typeof data.text === 'string' &&
      typeof data.interim === 'string'
    ) {
      return { type: 'partial', text: data.text, interim: data.interim }
    }
    if (data.type === 'result' && typeof data.text === 'string') {
      return { type: 'result', text: data.text }
    }
    if (
      data.type === 'error' &&
      typeof data.code === 'string' &&
      typeof data.message === 'string'
    ) {
      return { type: 'error', code: data.code, message: data.message }
    }
  } catch {
    // Ignore malformed frames.
  }
  return null
}

async function openAudioContext(
  media: MediaStream,
): Promise<{ context: AudioContext; source: MediaStreamAudioSourceNode }> {
  try {
    const context = new AudioContext({ sampleRate: TARGET_RATE })
    try {
      return { context, source: context.createMediaStreamSource(media) }
    } catch {
      await context.close().catch(() => undefined)
    }
  } catch {
    // Browser does not support a 16 kHz AudioContext; fall back to device sample rate.
  }
  const context = new AudioContext()
  return { context, source: context.createMediaStreamSource(media) }
}

/**
 * Streams a browser microphone over `/ws/dictation` with `live: true`, delivering real-time
 * partial words via `onPartial`. Returns null if the browser lacks AudioWorklet/WebSocket or if
 * setup fails, so the caller can fall back to uploading the recording cleanly.
 */
export async function openDictationStream(
  media: MediaStream,
  opts: {
    onPartial: (state: LiveDictationState) => void
    mode?: 'clean' | 'literal' | 'voice'
    signal?: AbortSignal
    createSocket?: (url: string) => WebSocket
    getHeaders?: () => Promise<Record<string, string>>
  },
): Promise<LiveDictationSession | null> {
  if (
    typeof WebSocket === 'undefined' ||
    typeof AudioContext === 'undefined' ||
    typeof AudioWorkletNode === 'undefined'
  ) {
    return null
  }
  const headers = await (opts.getHeaders ?? getAuthHeaders)()
  const auth = authMessage(headers)
  if (!auth || opts.signal?.aborted) return null

  let context: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let node: AudioWorkletNode | null = null
  let sink: GainNode | null = null
  let socket: WebSocket
  try {
    const opened = await openAudioContext(media)
    context = opened.context
    source = opened.source
    opts.signal?.throwIfAborted()
    await context.audioWorklet.addModule(workletUrl)
    opts.signal?.throwIfAborted()
    await context.resume()
    opts.signal?.throwIfAborted()
    sink = context.createGain()
    sink.gain.value = 0
    sink.connect(context.destination)
    node = new AudioWorkletNode(context, PCM_PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    })
    source.connect(node)
    node.connect(sink)
    socket = (opts.createSocket ?? ((url) => new WebSocket(url)))(dictationSocketUrl())
  } catch {
    node?.disconnect()
    source?.disconnect()
    sink?.disconnect()
    await context?.close().catch(() => undefined)
    return null
  }

  let failed = false
  let finished = false
  let open = false
  let capturedBytes = 0
  let queuedBytes = 0
  const queued: ArrayBuffer[] = []
  let resultText: string | null = null
  let waiter: ((value: string | null) => void) | null = null
  let finishTimer: ReturnType<typeof setTimeout> | null = null

  const stopAudio = () => {
    if (node) {
      node.port.onmessage = null
      node.disconnect()
      node = null
    }
    if (source) {
      source.disconnect()
      source = null
    }
    if (sink) {
      sink.disconnect()
      sink = null
    }
    if (context) {
      const ctx = context
      context = null
      void ctx.close().catch(() => undefined)
    }
  }

  const resolve = (value: string | null) => {
    if (finishTimer) {
      clearTimeout(finishTimer)
      finishTimer = null
    }
    const done = waiter
    waiter = null
    done?.(value)
  }

  const fail = () => {
    if (failed) return
    failed = true
    stopAudio()
    queued.length = 0
    // Clear any frozen live grey preview if the stream drops mid-dictation.
    if (!finished) opts.onPartial({ committed: '', interim: '' })
    try {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close()
      }
    } catch {
      // Ignore close failures on an errored socket.
    }
    resolve(null)
  }

  node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
    if (failed || finished) return
    capturedBytes += event.data.byteLength
    if (open && socket.readyState === WebSocket.OPEN) {
      socket.send(event.data)
      return
    }
    if (queuedBytes + event.data.byteLength <= MAX_QUEUED_BYTES) {
      queuedBytes += event.data.byteLength
      queued.push(event.data)
    } else {
      // A partial stream must never replace the complete backup.
      fail()
    }
  }

  const startPayload =
    'token' in auth
      ? { type: 'start', token: auth.token, mode: opts.mode ?? 'clean', live: true }
      : { type: 'start', devUser: auth.devUser, mode: opts.mode ?? 'clean', live: true }

  socket.addEventListener('open', () => {
    if (failed) {
      socket.close()
      return
    }
    open = true
    socket.send(JSON.stringify(startPayload))
    for (const frame of queued) socket.send(frame)
    queued.length = 0
    queuedBytes = 0
    if (finished) socket.send(JSON.stringify({ type: 'finish' }))
  })

  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string' || failed) return
    const parsed = parseDictationFrame(event.data)
    if (!parsed) return
    if (parsed.type === 'partial') {
      if (!finished) opts.onPartial({ committed: parsed.text, interim: parsed.interim })
    } else if (parsed.type === 'result') {
      resultText = parsed.text
      stopAudio()
      resolve(parsed.text)
    } else if (parsed.type === 'error') {
      fail()
    }
  })

  socket.addEventListener('error', fail)
  socket.addEventListener('close', () => {
    if (resultText === null) fail()
  })

  return {
    finish: () =>
      new Promise<string | null>((res) => {
        if (resultText !== null) {
          stopAudio()
          res(resultText)
          return
        }
        // If Stop was pressed before the worklet emitted any PCM frames, fall back to uploading
        // the MediaRecorder clip instead of returning an empty streamed transcript.
        if (failed || capturedBytes === 0) {
          finished = true
          fail()
          res(null)
          return
        }
        finished = true
        stopAudio()
        waiter = res
        if (open && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'finish' }))
        }
        finishTimer = setTimeout(fail, FINISH_TIMEOUT_MS)
      }),
    cancel: () => {
      if (failed) return
      failed = true
      finished = true
      stopAudio()
      queued.length = 0
      try {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'cancel' }))
        }
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close()
        }
      } catch {
        // Ignore close errors.
      }
      resolve(null)
    },
  }
}
