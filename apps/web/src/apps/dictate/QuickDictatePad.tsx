// Quick Dictate pad for phones and desktop browsers (docs/PLAN-hotsauce-voice.md R7):
// tap to talk, watch live words appear, pick Clean / Fast / Write it out, auto-copy to clipboard
// or share via the phone's native share sheet, with your last 50 dictations synced across devices.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { HotsauceApiError } from '../../api/client'
import { dictationApi, type QuickDictationItem, type QuickDictationMode } from '../../api/dictation'
import { Icon } from '../../components/Icon'
import { listCardClass } from '../../components/ListCard'
import { dictationMicLabel, openDictationMic } from '../../lib/dictationMic'
import {
  combineLiveText,
  type LiveDictationSession,
  type LiveDictationState,
  openDictationStream,
} from '../../lib/dictationStream'
import { dayLabel, timeLabel } from '../meetings/format'

const MODES: Array<{ value: QuickDictationMode; label: string; hint: string }> = [
  {
    value: 'clean',
    label: 'Clean',
    hint: 'Removes ums, fixes self-corrections, and adds punctuation.',
  },
  {
    value: 'literal',
    label: 'Fast',
    hint: 'Lightest cleanup for the quickest result.',
  },
  {
    value: 'voice',
    label: 'Write it out',
    hint: 'Turns rough spoken bullets into a finished message in your tone.',
  },
]

const MODE_LABEL: Record<QuickDictationMode, string> = {
  clean: 'Clean',
  literal: 'Fast',
  voice: 'Write it out',
}

function preferredMime(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm'
  for (const type of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported(type)) return type
  }
  return ''
}

function stopTracks(stream: MediaStream | null) {
  if (!stream) return
  for (const track of stream.getTracks()) track.stop()
}

export function QuickDictatePad() {
  const [mode, setMode] = useState<QuickDictationMode>('clean')
  const [phase, setPhase] = useState<'idle' | 'starting' | 'listening' | 'finishing'>('idle')
  const [input, setInput] = useState<string | null>(null)
  const capture = useRef<AbortController | null>(null)
  const [live, setLive] = useState<LiveDictationState | null>(null)
  const [text, setText] = useState('')
  const [copied, setCopied] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [history, setHistory] = useState<QuickDictationItem[] | null>(null)

  const mediaRef = useRef<MediaStream | null>(null)
  const streamRef = useRef<LiveDictationSession | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const mimeRef = useRef<string>('audio/webm')
  const activeModeRef = useRef<QuickDictationMode>('clean')

  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  useEffect(() => {
    let alive = true
    dictationApi.history().then(
      ({ items }) => alive && setHistory(items),
      () => alive && setHistory([]),
    )
    return () => {
      alive = false
      capture.current?.abort()
      capture.current = null
      streamRef.current?.cancel()
      streamRef.current = null
      try {
        if (recorderRef.current && recorderRef.current.state !== 'inactive') {
          recorderRef.current.stop()
        }
      } catch {
        // Ignore teardown stop error.
      }
      stopTracks(mediaRef.current)
      mediaRef.current = null
    }
  }, [])

  const copyText = useCallback(async (value: string, id?: string) => {
    if (!value.trim()) return false
    try {
      await navigator.clipboard.writeText(value)
      if (id) {
        setCopiedId(id)
        window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800)
      } else {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 2000)
      }
      return true
    } catch {
      return false
    }
  }, [])

  const shareText = useCallback(
    async (value: string) => {
      if (!value.trim()) return
      if (canShare) {
        try {
          await navigator.share({ text: value })
          return
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return
        }
      }
      await copyText(value)
    },
    [canShare, copyText],
  )

  const start = async () => {
    if (phase !== 'idle' || capture.current) return
    setError(null)
    setCopied(false)
    setLive(null)
    activeModeRef.current = mode
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('This browser cannot access the microphone.')
      return
    }
    const request = new AbortController()
    capture.current = request
    setPhase('starting')
    let media: MediaStream
    try {
      media = await openDictationMic()
    } catch {
      if (request.signal.aborted) return
      capture.current = null
      setPhase('idle')
      setError('Allow microphone access in your browser to dictate.')
      return
    }
    if (request.signal.aborted) {
      stopTracks(media)
      return
    }
    setInput(dictationMicLabel(media))
    mediaRef.current = media
    let backupHasOpening = false
    let starting = true
    chunksRef.current = []
    if (typeof MediaRecorder !== 'undefined') {
      const mime = preferredMime()
      mimeRef.current = mime || 'audio/webm'
      try {
        const recorder = mime
          ? new MediaRecorder(media, { mimeType: mime })
          : new MediaRecorder(media)
        recorder.ondataavailable = (e) => {
          if (request.signal.aborted || !e.data.size) return
          if (starting) backupHasOpening = true
          chunksRef.current.push(e.data)
        }
        recorder.start(250)
        recorderRef.current = recorder
      } catch {
        recorderRef.current = null
      }
    }
    // Do not invite speech until the worklet is capturing. If the recorder already
    // has audio from a slow startup, keep the complete recording as the source of truth.
    const session = await openDictationStream(media, {
      mode,
      signal: request.signal,
      onPartial: (next) => {
        if (!request.signal.aborted) setLive(next)
      },
    }).catch(() => null)
    starting = false
    if (request.signal.aborted) {
      session?.cancel()
      return
    }
    if (!session && !recorderRef.current) {
      stopTracks(media)
      mediaRef.current = null
      capture.current = null
      setPhase('idle')
      setError('This browser could not start audio recording.')
      return
    }
    if (backupHasOpening) session?.cancel()
    streamRef.current = backupHasOpening ? null : session
    setPhase('listening')
  }

  const stop = async () => {
    const request = capture.current
    if (phase !== 'listening' || !request || !mediaRef.current) return
    setPhase('finishing')
    const usedMode = activeModeRef.current
    const session = streamRef.current
    const recorder = recorderRef.current
    recorderRef.current = null

    const blobPromise = new Promise<Blob | null>((resolve) => {
      if (!recorder || recorder.state === 'inactive') {
        resolve(
          chunksRef.current.length > 0
            ? new Blob(chunksRef.current, { type: mimeRef.current })
            : null,
        )
        return
      }
      recorder.onstop = () => {
        resolve(
          chunksRef.current.length > 0
            ? new Blob(chunksRef.current, { type: recorder.mimeType || mimeRef.current })
            : null,
        )
      }
      try {
        recorder.stop()
      } catch {
        resolve(null)
      }
    })

    stopTracks(mediaRef.current)
    mediaRef.current = null

    try {
      let result: string | null = session ? await session.finish().catch(() => null) : null
      if (request.signal.aborted) return
      if (result === null) {
        const blob = await blobPromise
        if (request.signal.aborted) return
        if (blob && blob.size > 0) {
          const reply = await dictationApi.transcribe(blob, usedMode)
          result = reply.text
        }
      }
      if (request.signal.aborted) return
      const finalText = (result ?? '').trim()
      setLive(null)
      if (!finalText) {
        setError('Didn’t catch any words. Try again closer to the mic.')
        setPhase('idle')
        return
      }
      setText(finalText)
      setPhase('idle')
      void copyText(finalText)
      dictationApi.addHistory(finalText, usedMode).then(
        ({ item }) => setHistory((prev) => [item, ...(prev ?? [])].slice(0, 50)),
        () => {},
      )
    } catch (err) {
      if (request.signal.aborted) return
      setLive(null)
      setPhase('idle')
      setError(
        err instanceof HotsauceApiError
          ? err.message
          : 'Couldn’t transcribe that recording. Try again.',
      )
    } finally {
      if (capture.current === request) {
        request.abort()
        capture.current = null
        streamRef.current = null
        chunksRef.current = []
      }
    }
  }

  const cancel = () => {
    capture.current?.abort()
    capture.current = null
    streamRef.current?.cancel()
    streamRef.current = null
    const recorder = recorderRef.current
    recorderRef.current = null
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop()
    } catch {
      // Ignore cancel stop error.
    }
    stopTracks(mediaRef.current)
    mediaRef.current = null
    chunksRef.current = []
    setLive(null)
    setPhase('idle')
  }

  const removeHistory = async (id: string) => {
    setHistory((prev) => prev?.filter((item) => item.id !== id) ?? null)
    try {
      await dictationApi.deleteHistory(id)
    } catch {
      dictationApi.history().then(
        ({ items }) => setHistory(items),
        () => {},
      )
    }
  }

  const clearAllHistory = async () => {
    setHistory([])
    try {
      await dictationApi.clearHistory()
    } catch {
      dictationApi.history().then(
        ({ items }) => setHistory(items),
        () => {},
      )
    }
  }

  const activeMode = MODES.find((m) => m.value === mode) ?? MODES[0]!
  const livePreview = combineLiveText(live)

  return (
    <section
      id="quick-dictate"
      aria-labelledby="quick-dictate-title"
      data-testid="quick-dictate-pad"
      className="mb-10"
    >
      <div className="rounded-2xl border border-ash bg-paper-raised p-4 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2
              id="quick-dictate-title"
              className="font-display text-xl font-semibold tracking-tight text-ink"
            >
              Quick dictate
            </h2>
            <p className="mt-0.5 text-sm text-ink-soft">{activeMode.hint}</p>
          </div>
          <fieldset
            aria-label="Dictation mode"
            className="inline-flex rounded-lg border border-ash bg-paper p-0.5"
          >
            {MODES.map((m) => {
              const selected = m.value === mode
              return (
                <button
                  key={m.value}
                  type="button"
                  aria-pressed={selected}
                  data-testid={`dictate-mode-${m.value}`}
                  disabled={phase !== 'idle'}
                  onClick={() => setMode(m.value)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60 ${
                    selected
                      ? 'bg-ember text-paper-raised shadow-xs'
                      : 'text-ink-soft hover:text-ink'
                  }`}
                >
                  {m.label}
                </button>
              )
            })}
          </fieldset>
        </div>

        {mode === 'voice' ? (
          <p className="mt-2 text-xs text-ink-faint">
            Uses your optional{' '}
            <Link to="/settings/dictate#dictate-style" className="underline hover:text-ink">
              How I write
            </Link>{' '}
            note in Settings to match your tone.
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-3">
          {phase === 'listening' || phase === 'starting' ? (
            <>
              <button
                type="button"
                disabled={phase === 'starting'}
                data-testid={phase === 'starting' ? 'quick-dictate-starting' : 'quick-dictate-stop'}
                onClick={() => void stop()}
                className="inline-flex h-12 flex-1 items-center justify-center gap-2.5 rounded-xl bg-ember px-5 text-base font-medium text-paper-raised shadow-sm hover:bg-ember-strong sm:flex-none"
              >
                <span className="size-2.5 animate-pulse rounded-full bg-paper-raised" />
                {phase === 'starting' ? 'Starting microphone…' : 'Stop & finish'}
              </button>
              <button
                type="button"
                data-testid="quick-dictate-cancel"
                onClick={cancel}
                className="inline-flex h-12 items-center justify-center rounded-xl border border-ash-strong px-4 text-sm font-medium text-ink hover:border-ember"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="quick-dictate-start"
              disabled={phase === 'finishing'}
              onClick={() => void start()}
              className="inline-flex h-12 flex-1 items-center justify-center gap-2.5 rounded-xl bg-ember px-5 text-base font-medium text-paper-raised shadow-sm hover:bg-ember-strong disabled:opacity-60 sm:flex-none"
            >
              <Icon name="mic" className="size-5" />
              {phase === 'finishing' ? 'Cleaning up…' : 'Tap to dictate'}
            </button>
          )}
        </div>

        {error ? (
          <p role="alert" className="mt-3 text-sm text-ember-strong">
            {error}
          </p>
        ) : null}

        <div className="mt-4">
          {phase === 'listening' ? (
            <div
              data-testid="quick-dictate-live"
              className="min-h-28 rounded-xl border border-ember/40 bg-paper p-3.5 text-base leading-relaxed text-ink"
            >
              {input ? <p className="mb-2 text-xs text-ink-soft">Microphone · {input}</p> : null}
              {livePreview ? (
                <>
                  <span>{live?.committed}</span>
                  {live?.committed && live?.interim ? ' ' : null}
                  {live?.interim ? <span className="text-ink-faint">{live.interim}</span> : null}
                </>
              ) : (
                <span className="text-ink-faint">Listening… start speaking.</span>
              )}
            </div>
          ) : (
            <textarea
              data-testid="quick-dictate-output"
              aria-label="Dictated text"
              rows={4}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Your cleaned text will appear here and copy automatically."
              className="w-full resize-y rounded-xl border border-ash bg-paper p-3.5 text-base leading-relaxed text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none"
            />
          )}

          {text.trim() && phase === 'idle' ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="quick-dictate-copy"
                onClick={() => void copyText(text)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink px-3.5 text-sm font-medium text-paper-raised hover:opacity-90"
              >
                <Icon name="copy" className="size-4" />
                {copied ? 'Copied' : 'Copy'}
              </button>
              {canShare ? (
                <button
                  type="button"
                  data-testid="quick-dictate-share"
                  onClick={() => void shareText(text)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ash-strong px-3.5 text-sm font-medium text-ink hover:border-ember"
                >
                  <Icon name="share" className="size-4" />
                  Share
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setText('')
                  setCopied(false)
                }}
                className="ml-auto text-sm text-ink-faint hover:text-ink"
              >
                Clear
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {history && history.length > 0 ? (
        <div className="mt-6" data-testid="quick-dictate-history">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold tracking-wide text-ink-faint uppercase">
              Recent dictations (synced)
            </h3>
            <button
              type="button"
              onClick={() => void clearAllHistory()}
              className="text-xs text-ink-faint hover:text-ember-strong"
            >
              Clear all
            </button>
          </div>
          <ul className="space-y-2">
            {history.map((item) => {
              const at = new Date(item.createdAt)
              return (
                <li
                  key={item.id}
                  data-testid="quick-dictate-history-item"
                  className={`${listCardClass} p-3.5`}
                >
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">
                    {item.text}
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs text-ink-faint">
                    <span>
                      {dayLabel(at, new Date())} · {timeLabel(at)}
                    </span>
                    <span className="rounded bg-paper-sunk px-1.5 py-0.5 text-ink-soft">
                      {MODE_LABEL[item.mode]}
                    </span>
                    <div className="ml-auto flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void copyText(item.text, item.id)}
                        className="font-medium text-ink-soft hover:text-ink"
                      >
                        {copiedId === item.id ? 'Copied' : 'Copy'}
                      </button>
                      {canShare ? (
                        <button
                          type="button"
                          onClick={() => void shareText(item.text)}
                          className="font-medium text-ink-soft hover:text-ink"
                        >
                          Share
                        </button>
                      ) : null}
                      <button
                        type="button"
                        aria-label="Delete dictation"
                        onClick={() => void removeHistory(item.id)}
                        className="text-ink-faint hover:text-ember-strong"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
