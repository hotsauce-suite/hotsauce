import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { type DictationSettings, dictationApi, type SendKey } from '../api/dictation'
import { useLeaveGuard } from '../hooks/useLeaveGuard'
import { memberChoices } from '../lib/dictateChoices'
import { playDictateSound } from '../lib/dictateSounds'
import { dictationMicLabel, openDictationMic } from '../lib/dictationMic'
import {
  type LiveDictationSession,
  type LiveDictationState,
  openDictationStream,
} from '../lib/dictationStream'
import { Icon } from './Icon'

/** A dictation stops itself after this long. */
export const DICTATE_MAX_MS = 5 * 60_000
const AUDIO_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/wav']

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function')
    return undefined
  return AUDIO_TYPES.find((t) => MediaRecorder.isTypeSupported(t))
}

/**
 * `starting` is the moment between the press and the microphone opening: the button and the box
 * already show listening, so the press is answered at once (docs/PLAN-dictate-web-start.md, R1).
 */
type Phase = 'idle' | 'starting' | 'recording' | 'thinking'

/** What the box being dictated into shows for each phase (R2): the same warm glow as the Mac app. */
export function glowFor(phase: Phase): 'opening' | 'listening' | 'thinking' | null {
  if (phase === 'starting') return 'opening'
  if (phase === 'recording') return 'listening'
  if (phase === 'thinking') return 'thinking'
  return null
}

const letGo = (media: MediaStream | null | undefined) => {
  for (const t of media?.getTracks() ?? []) t.stop()
}

/** How long the mic may hear nothing before the page says so (docs/PLAN-dictate-send-and-sounds.md, R7). */
export const SILENT_MIC_MS = 2500
/** How long the words may take before the page says the connection is slow (R7). */
export const SLOW_ANSWER_MS = 4000
/** How long the mic keeps listening after the send key, matching the Mac app's SendKey.tailSeconds. */
export const SEND_TAIL_MS = 500
/** A level below this, all the way through, is a mic that hears nothing. */
const SILENT_LEVEL = 0.01

const KEY_LABELS: Record<Exclude<SendKey, 'off'>, string> = {
  space: 'Space',
  return: 'Return',
  tab: 'Tab',
}

const KEY_NAMES: Record<Exclude<SendKey, 'off'>, string> = {
  space: ' ',
  return: 'Enter',
  tab: 'Tab',
}

/**
 * Whether a key press is the member's send key (R5): never with ⌘, ⌃ or ⌥, never a repeat, and
 * never while focus is in a text field, where the key types as usual.
 */
export function isSendKey(
  sendKey: SendKey,
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'repeat' | 'target'>,
): boolean {
  if (sendKey === 'off' || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return false
  if (e.key !== KEY_NAMES[sendKey]) return false
  const el = e.target as HTMLElement | null
  if (el && typeof el.closest === 'function') {
    if (el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]'))
      return false
  }
  return true
}

/** Animated 3-bar active indicator shown inside the red dictation button while listening. */
function LiveWaveIcon({ className = 'size-4' }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center gap-[2px] ${className}`}
    >
      <span className="dictate-live-bar h-2 w-[2px] rounded-full bg-current" />
      <span
        className="dictate-live-bar h-3.5 w-[2px] rounded-full bg-current"
        style={{ animationDelay: '140ms' }}
      />
      <span
        className="dictate-live-bar h-2.5 w-[2px] rounded-full bg-current"
        style={{ animationDelay: '280ms' }}
      />
    </span>
  )
}

/**
 * Dictate into a text box: press to speak, press again to stop. Streams live audio over
 * `/ws/dictation` so partial words appear in real time via `onLive`, with automatic fallback to
 * uploading the recording if streaming is unavailable. Nothing is kept on the server.
 */
export function DictateButton({
  onText,
  onError,
  onLive,
  onStart,
  onNotice,
  testId = 'dictate',
  glow,
  variant = 'button',
  disabled = false,
  active: isActive = true,
}: {
  onText: (text: string) => void
  onError: (message: string) => void
  /** Live settled + in-progress words while speaking; called with null when dictation ends. */
  onLive?: (state: LiveDictationState | null) => void
  /** Called right when dictation starts (e.g. to snapshot the textarea cursor). */
  onStart?: () => void
  /** Optional external notice handler so compact toolbars can display warnings without overflowing. */
  onNotice?: (message: string | null) => void
  testId?: string
  /** The box the words go into: it glows while Dictate listens and pulses while it writes up. */
  glow?: RefObject<HTMLElement | null>
  /** `button` shows a text label (Check-ins); `icon` is a compact circular mic/waveform button (Ask, Comments). */
  variant?: 'button' | 'icon'
  disabled?: boolean
  /** When false (e.g. a hidden drawer), any in-progress dictation is cancelled and the mic released. */
  active?: boolean
}) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [notice, setNoticeState] = useState<string | null>(null)
  const prefs = useRef<Pick<DictationSettings, 'sendKey' | 'sounds'>>({
    sendKey: 'space',
    sounds: 'soft',
  })
  // Redraws the label once the member's choices arrive (the send key's name is on it).
  const [, choicesArrived] = useState(0)
  const sent = useRef(false)
  const cancelled = useRef(false)
  const meter = useRef<{ close: () => void } | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const liveSession = useRef<LiveDictationSession | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sendTail = useRef<ReturnType<typeof setTimeout> | null>(null)
  const gone = useRef(false)
  const onTextRef = useRef(onText)
  onTextRef.current = onText
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  const onLiveRef = useRef(onLive)
  onLiveRef.current = onLive
  const onStartRef = useRef(onStart)
  onStartRef.current = onStart
  const onNoticeRef = useRef(onNotice)
  onNoticeRef.current = onNotice
  const setNotice = useCallback((value: string | null) => {
    setNoticeState(value)
    onNoticeRef.current?.(value)
  }, [])
  // Each press that starts a dictation gets a number; a cancel or a newer press moves it on, and a
  // microphone that opens for an older number is let go untouched.
  const attempt = useRef(0)
  // A reload or closing the tab would cut the recording, or the upload of it.
  useLeaveGuard(phase !== 'idle')

  useEffect(() => {
    const el = glow?.current
    if (!el) return
    const state = glowFor(phase)
    if (state) el.dataset.dictateGlow = state
    return () => {
      delete el.dataset.dictateGlow
    }
  }, [glow, phase])

  // Asked for when the button appears, so the press never waits on them (R4).
  useEffect(() => {
    void memberChoices().then((p) => {
      prefs.current = p
      if (!gone.current) choicesArrived((n) => n + 1)
    })
  }, [])

  useEffect(() => {
    // Set again on every mount: React's development double mount unmounts once first.
    gone.current = false
    return () => {
      gone.current = true
      if (timer.current) clearTimeout(timer.current)
      if (sendTail.current) clearTimeout(sendTail.current)
      meter.current?.close()
      liveSession.current?.cancel()
      liveSession.current = null
      cancelled.current = true
      recorder.current?.state === 'recording' && recorder.current.stop()
      for (const t of stream.current?.getTracks() ?? []) t.stop()
    }
  }, [])

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onError('This browser can’t record. Type your answer instead.')
      return
    }
    if (sendTail.current) {
      clearTimeout(sendTail.current)
      sendTail.current = null
    }
    // Answered at once: the button and the box show the mic opening (R1).
    const id = ++attempt.current
    const current = () => !gone.current && id === attempt.current
    onStartRef.current?.()
    onLiveRef.current?.(null)
    setPhase('starting')
    setNotice(null)
    sent.current = false
    cancelled.current = false
    let media: MediaStream | null = null
    try {
      media = await openDictationMic()
      if (!media || !current()) {
        // Cancelled, or the button went away, while it opened.
        letGo(media)
        return
      }
      stream.current = media
      const mimeType = pickMimeType()
      const rec = new MediaRecorder(media, mimeType ? { mimeType } : undefined)
      const chunks: Blob[] = []
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data)
      }
      const opened = media
      let livePromise: Promise<LiveDictationSession | null> | null = null
      rec.onerror = () => {
        letGo(opened)
        meter.current?.close()
        meter.current = null
        liveSession.current?.cancel()
        liveSession.current = null
        onLiveRef.current?.(null)
        if (timer.current) {
          clearTimeout(timer.current)
          timer.current = null
        }
        if (sendTail.current) {
          clearTimeout(sendTail.current)
          sendTail.current = null
        }
        if (recorder.current === rec) recorder.current = null
        if (stream.current === opened) stream.current = null
        if (!gone.current) {
          setPhase('idle')
          setNotice(null)
          onError('Recording stopped unexpectedly. Check your microphone and try again.')
        }
      }
      rec.onstop = async () => {
        letGo(opened)
        meter.current?.close()
        meter.current = null
        if (timer.current) {
          clearTimeout(timer.current)
          timer.current = null
        }
        if (sendTail.current) {
          clearTimeout(sendTail.current)
          sendTail.current = null
        }
        if (gone.current) return
        if (cancelled.current) {
          const session = liveSession.current ?? (await livePromise?.catch(() => null))
          session?.cancel()
          liveSession.current = null
          onLiveRef.current?.(null)
          setPhase('idle')
          setNotice(null)
          return
        }
        playDictateSound(prefs.current.sounds, sent.current ? 'send' : 'stop')
        setPhase('thinking')
        setNotice(null)
        const slow = setTimeout(() => {
          if (!gone.current) setNotice('Slow connection, still writing it up…')
        }, SLOW_ANSWER_MS)
        try {
          const session = liveSession.current ?? (await livePromise?.catch(() => null))
          liveSession.current = null
          let text: string | null = null
          if (session) text = await session.finish()
          if ((!text || !text.trim()) && chunks.length > 0) {
            const blob = new Blob(chunks, { type: rec.mimeType || mimeType || 'audio/webm' })
            const res = await dictationApi.transcribe(blob)
            text = res.text
          }
          onLiveRef.current?.(null)
          if (!gone.current && text?.trim()) onTextRef.current(text.trim())
          else if (!gone.current)
            onErrorRef.current('Didn’t catch any words. Try again a little closer.')
        } catch (e) {
          onLiveRef.current?.(null)
          if (!gone.current) onErrorRef.current(e instanceof Error ? e.message : 'Dictation failed')
        } finally {
          clearTimeout(slow)
          if (!gone.current) {
            setPhase('idle')
            setNotice(null)
          }
        }
      }
      recorder.current = rec
      rec.start()
      playDictateSound(prefs.current.sounds, 'start')
      setPhase('recording')
      // Start live streaming in parallel; if unavailable, the MediaRecorder upload handles it.
      if (onLiveRef.current) {
        livePromise = openDictationStream(media, {
          onPartial: (state) => {
            if (current() && !cancelled.current) onLiveRef.current?.(state)
          },
        }).then((session) => {
          if (!current() || cancelled.current || recorder.current !== rec) {
            session?.cancel()
            return null
          }
          liveSession.current = session
          return session
        })
      }
      meter.current = watchForSilence(media, () => {
        if (!gone.current && recorder.current?.state === 'recording')
          setNotice('No sound from your microphone. Check it’s on and allowed for this site.')
      })
      timer.current = setTimeout(() => rec.state === 'recording' && rec.stop(), DICTATE_MAX_MS)
    } catch {
      // A microphone that opened before the recorder failed is let go, so nothing (the background
      // music, the browser's mic light) thinks it's still recording.
      if (recorder.current?.state !== 'recording' || stream.current !== media) letGo(media)
      if (!current()) return
      onLiveRef.current?.(null)
      onErrorRef.current('Couldn’t use the microphone. Allow it in the browser and try again.')
      setPhase('idle')
    }
  }

  const stop = () => {
    if (sendTail.current) {
      clearTimeout(sendTail.current)
      sendTail.current = null
    }
    if (recorder.current?.state === 'recording') recorder.current.stop()
  }

  const cancel = useCallback(() => {
    if (sendTail.current) {
      clearTimeout(sendTail.current)
      sendTail.current = null
    }
    attempt.current++
    cancelled.current = true
    liveSession.current?.cancel()
    liveSession.current = null
    onLiveRef.current?.(null)
    if (recorder.current?.state === 'recording') {
      playDictateSound(prefs.current.sounds, 'cancel')
      recorder.current.stop()
    } else {
      setPhase('idle')
      setNotice(null)
    }
  }, [setNotice])

  // If the containing drawer/panel hides while dictating, release the mic and keyboard capture immediately.
  useEffect(() => {
    if (!isActive && (phase === 'starting' || phase === 'recording')) {
      cancel()
    }
  }, [isActive, phase, cancel])

  const press = () => {
    if (phase === 'recording') stop()
    else if (phase === 'starting') cancel()
    else if (phase === 'idle' && !disabled) void start()
  }

  // The send key ends the dictation and adds the words, never submitting anything (R5).
  // Escape cancels an active dictation without inserting text.
  useEffect(() => {
    if (phase !== 'recording' && phase !== 'starting') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        cancel()
        return
      }
      if (!isSendKey(prefs.current.sendKey, e)) return
      e.preventDefault()
      e.stopPropagation()
      if (phase === 'starting' || sent.current) return
      sent.current = true
      // Keep listening a moment: the key is usually pressed on the last word.
      sendTail.current = setTimeout(() => {
        sendTail.current = null
        if (recorder.current?.state === 'recording') recorder.current.stop()
      }, SEND_TAIL_MS)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [phase, cancel])

  const mic = phase === 'recording' ? dictationMicLabel(stream.current) : null
  const active = phase === 'starting' || phase === 'recording'
  const label =
    phase === 'starting'
      ? 'Opening the mic…'
      : phase === 'recording'
        ? prefs.current.sendKey === 'off'
          ? 'Stop and add the words'
          : `Stop and add the words (${KEY_LABELS[prefs.current.sendKey]})`
        : phase === 'thinking'
          ? 'Writing it down…'
          : 'Dictate'

  const title = mic ? `${label} · Microphone — ${mic}` : label
  if (variant === 'icon') {
    return (
      <span className="inline-flex items-center gap-1.5">
        <button
          type="button"
          onClick={press}
          disabled={phase === 'thinking' || (phase === 'idle' && disabled)}
          aria-pressed={active}
          aria-label={title}
          title={title}
          data-testid={testId}
          data-phase={phase}
          className={`inline-flex size-9 shrink-0 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
            active
              ? 'bg-ember text-paper shadow-sm hover:bg-ember-strong'
              : phase === 'thinking'
                ? 'bg-ember-wash text-ember-strong'
                : 'border border-ash bg-paper text-ink-soft hover:bg-paper-sunk hover:text-ink'
          }`}
        >
          {active ? <LiveWaveIcon className="size-4" /> : <Icon name="mic" className="size-4" />}
        </button>
        {notice && !onNotice ? (
          <span role="status" data-testid={`${testId}-notice`} className="text-xs text-ink-soft">
            {notice}
          </span>
        ) : null}
      </span>
    )
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={press}
        disabled={phase === 'thinking' || (phase === 'idle' && disabled)}
        aria-pressed={active}
        title={title}
        data-testid={testId}
        data-phase={phase}
        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
          active
            ? 'border-ember bg-ember text-paper hover:bg-ember-strong'
            : 'border-ash text-ink-soft hover:bg-paper-sunk hover:text-ink'
        }`}
      >
        {active ? <LiveWaveIcon className="size-3.5" /> : <Icon name="mic" className="size-3.5" />}
        {label}
      </button>
      {mic ? (
        <span className="max-w-44 truncate text-xs text-ink-soft" title={mic}>
          {mic}
        </span>
      ) : null}
      {notice && !onNotice ? (
        <span role="status" data-testid={`${testId}-notice`} className="text-xs text-ink-soft">
          {notice}
        </span>
      ) : null}
    </span>
  )
}

/**
 * Calls `onSilent` once when the first `SILENT_MIC_MS` of the mic stay below a whisper (R7). A
 * browser without Web Audio says nothing.
 */
function watchForSilence(media: MediaStream, onSilent: () => void): { close: () => void } | null {
  if (typeof AudioContext === 'undefined') return null
  let context: AudioContext
  try {
    context = new AudioContext()
  } catch {
    return null
  }
  // Outside the click (after the mic's prompt) a browser may start it suspended; a suspended one
  // hears nothing, so it only warns when it was really listening.
  if (context.state === 'suspended') void context.resume().catch(() => undefined)
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  context.createMediaStreamSource(media).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  let loudest = 0
  let closed = false
  const closeContext = () => {
    if (closed) return
    closed = true
    void context.close().catch(() => undefined)
  }
  const poll = setInterval(() => {
    analyser.getFloatTimeDomainData(samples)
    for (const v of samples) loudest = Math.max(loudest, Math.abs(v))
  }, 100)
  const check = setTimeout(() => {
    clearInterval(poll)
    const silent = context.state === 'running' && loudest < SILENT_LEVEL
    closeContext()
    if (silent) onSilent()
  }, SILENT_MIC_MS)
  return {
    close: () => {
      clearInterval(poll)
      clearTimeout(check)
      closeContext()
    },
  }
}
