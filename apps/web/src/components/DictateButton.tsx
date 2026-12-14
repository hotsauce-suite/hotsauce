import { type RefObject, useEffect, useRef, useState } from 'react'
import { type DictationSettings, dictationApi, type SendKey } from '../api/dictation'
import { useLeaveGuard } from '../hooks/useLeaveGuard'
import { memberChoices } from '../lib/dictateChoices'
import { playDictateSound } from '../lib/dictateSounds'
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

/** How long a microphone opened ahead of a press stays open after the pointer or focus leaves (R3). */
export const WARM_MIC_MS = 1500
/** Hard cap on how long a warm microphone stays open if pointer/focus never leaves (e.g. Mac app blur/hover). */
export const WARM_MIC_MAX_MS = 12_000

/** What the box being dictated into shows for each phase (R2): the same warm glow as the Mac app. */
export function glowFor(phase: Phase): 'opening' | 'listening' | 'thinking' | null {
  if (phase === 'starting') return 'opening'
  if (phase === 'recording') return 'listening'
  if (phase === 'thinking') return 'thinking'
  return null
}

/**
 * Whether the microphone may be opened before the press (R3): only in the Mac app, where opening
 * it is slow and the app grants its own pages the mic, so no prompt can appear. Browsers open it
 * quickly on the press, and never light their mic for a pointer passing by.
 */
function mayWarmMic(): boolean {
  const w = window as unknown as { webkit?: { messageHandlers?: Record<string, unknown> } }
  return Boolean(w.webkit?.messageHandlers?.hotsauceMacSettings)
}

/** Lets go of a microphone opened ahead of a press that never came. */
function releaseWarm(
  warm: { current: Promise<MediaStream | null> | null },
  timer: { current: ReturnType<typeof setTimeout> | null },
  maxTimer: { current: ReturnType<typeof setTimeout> | null },
) {
  if (timer.current) clearTimeout(timer.current)
  timer.current = null
  if (maxTimer.current) clearTimeout(maxTimer.current)
  maxTimer.current = null
  const opened = warm.current
  warm.current = null
  void opened?.then((media) => {
    for (const t of media?.getTracks() ?? []) t.stop()
  })
}

const live = (media: MediaStream) => {
  const tracks = media.getTracks()
  return tracks.length > 0 && tracks.every((t) => t.readyState !== 'ended')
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

/**
 * Dictate into a text box: press to speak, press again to stop. The recording goes to Dictate's
 * transcribe route (cleaned up, with the member's word lists) and the words come back through
 * `onText`. Nothing is kept on the server.
 */
export function DictateButton({
  onText,
  onError,
  testId = 'dictate',
  glow,
}: {
  onText: (text: string) => void
  onError: (message: string) => void
  testId?: string
  /** The box the words go into: it glows while Dictate listens and pulses while it writes up. */
  glow?: RefObject<HTMLElement | null>
}) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [notice, setNotice] = useState<string | null>(null)
  const prefs = useRef<Pick<DictationSettings, 'sendKey' | 'sounds'>>({
    sendKey: 'space',
    sounds: 'soft',
  })
  // Redraws the label once the member's choices arrive (the send key's name is on it).
  const [, choicesArrived] = useState(0)
  const sent = useRef(false)
  const meter = useRef<{ close: () => void } | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sendTail = useRef<ReturnType<typeof setTimeout> | null>(null)
  const gone = useRef(false)
  // A microphone opened ahead of the press, and when it's let go if no press comes (R3).
  const warm = useRef<Promise<MediaStream | null> | null>(null)
  const warmTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const warmMaxTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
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
      recorder.current?.state === 'recording' && recorder.current.stop()
      for (const t of stream.current?.getTracks() ?? []) t.stop()
      releaseWarm(warm, warmTimer, warmMaxTimer)
    }
  }, [])

  // A hidden or blurred window lets a warm microphone go at once (so macOS doesn't keep the mic
  // active when switching apps while the Hotsauce window remains visible behind another window).
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') releaseWarm(warm, warmTimer, warmMaxTimer)
    }
    const onBlur = () => releaseWarm(warm, warmTimer, warmMaxTimer)
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  /** Opens the microphone as the pointer or focus reaches the button, so the press starts at once (R3). */
  const warmUp = (e?: { pointerType?: string }) => {
    if (e?.pointerType === 'touch') return
    if (phase !== 'idle' || !navigator.mediaDevices?.getUserMedia || !mayWarmMic()) return
    // Back on the button before it was let go: keep it.
    if (warmTimer.current) clearTimeout(warmTimer.current)
    warmTimer.current = null
    if (!warm.current) {
      warm.current = navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null)
      if (warmMaxTimer.current) clearTimeout(warmMaxTimer.current)
      warmMaxTimer.current = setTimeout(
        () => releaseWarm(warm, warmTimer, warmMaxTimer),
        WARM_MIC_MAX_MS,
      )
    }
  }

  /** The pointer or focus left without a press: let the warm microphone go shortly. */
  const coolDown = () => {
    if (!warm.current) return
    if (warmTimer.current) clearTimeout(warmTimer.current)
    warmTimer.current = setTimeout(() => releaseWarm(warm, warmTimer, warmMaxTimer), WARM_MIC_MS)
  }

  /**
   * The microphone for a press: the warm one if it is live, otherwise opened now, inside the
   * press, so a browser ties it to the click.
   */
  function openMic(isCurrent: () => boolean): Promise<MediaStream | null> {
    const opened = warm.current
    if (warmTimer.current) clearTimeout(warmTimer.current)
    warmTimer.current = null
    if (warmMaxTimer.current) clearTimeout(warmMaxTimer.current)
    warmMaxTimer.current = null
    warm.current = null
    if (!opened) return navigator.mediaDevices.getUserMedia({ audio: true })
    return opened.then((media) => {
      if (!isCurrent()) {
        letGo(media)
        return null
      }
      if (media && live(media)) return media
      letGo(media)
      return navigator.mediaDevices.getUserMedia({ audio: true })
    })
  }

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
    setPhase('starting')
    setNotice(null)
    sent.current = false
    let media: MediaStream | null = null
    try {
      media = await openMic(current)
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
      rec.onerror = () => {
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
        playDictateSound(prefs.current.sounds, sent.current ? 'send' : 'stop')
        setPhase('thinking')
        setNotice(null)
        const slow = setTimeout(() => {
          if (!gone.current) setNotice('Slow connection, still writing it up…')
        }, SLOW_ANSWER_MS)
        try {
          const blob = new Blob(chunks, { type: rec.mimeType || mimeType || 'audio/webm' })
          const { text } = await dictationApi.transcribe(blob)
          if (!gone.current && text.trim()) onText(text.trim())
          else if (!gone.current) onError('Didn’t catch any words. Try again a little closer.')
        } catch (e) {
          if (!gone.current) onError(e instanceof Error ? e.message : 'Dictation failed')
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
      onError('Couldn’t use the microphone. Allow it in the browser and try again.')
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

  const press = () => {
    if (phase === 'recording') stop()
    else if (phase === 'starting') {
      attempt.current++
      setPhase('idle')
    } else if (phase === 'idle') void start()
  }

  // The send key ends the dictation and adds the words, never submitting anything (R5).
  // While the mic opens the key does nothing, rather than pressing the focused button (a cancel).
  useEffect(() => {
    if (phase !== 'recording' && phase !== 'starting') return
    const onKey = (e: KeyboardEvent) => {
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
  }, [phase])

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
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={press}
        onPointerEnter={warmUp}
        onPointerLeave={coolDown}
        onFocus={() => warmUp()}
        onBlur={coolDown}
        disabled={phase === 'thinking'}
        aria-pressed={phase === 'starting' || phase === 'recording'}
        data-testid={testId}
        data-phase={phase}
        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors ${
          phase === 'starting' || phase === 'recording'
            ? 'border-ember bg-ember-wash text-ink'
            : 'border-ash text-ink-soft hover:bg-paper-sunk hover:text-ink'
        }`}
      >
        <Icon
          name={phase === 'starting' || phase === 'recording' ? 'stop' : 'mic'}
          className="size-3.5"
        />
        {label}
      </button>
      {notice ? (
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
