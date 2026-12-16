import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { settingsRowPad } from '../../components/SettingsCard'
import {
  askSpeechModel,
  formatBytes,
  type SpeechModelBridge,
  type SpeechModelState,
  speechModelBridge,
} from '../../lib/macSpeechModel'
import { secondaryButton } from '../meetings/components/common'

/** How often the page asks the Mac while it downloads. */
export const POLL_MS = 1000

/**
 * Dictate → Models' and Settings → This Mac's "Offline speech on this Mac"
 * (docs/PLAN-offline-speech-model.md R7): the Mac app's downloadable model, with Download,
 * progress, Cancel, Remove and Try again. Nothing in a browser, or in a Mac app that predates it.
 */
/** Asks the Mac about its offline model, and keeps asking every second while it downloads. */
export function useSpeechModel(bridge: SpeechModelBridge | null) {
  const [model, setModel] = useState<SpeechModelState | null>(null)

  const ask = useCallback(
    async (type: 'get' | 'download' | 'cancel' | 'remove') => {
      const next = await askSpeechModel(type, bridge)
      if (next) setModel(next)
    },
    [bridge],
  )

  useEffect(() => {
    void ask('get')
    if (!bridge) return
    const onFocus = () => void ask('get')
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [ask, bridge])

  const downloading = bridge !== null && model?.state === 'downloading'
  useEffect(() => {
    if (!downloading) return
    const timer = setInterval(() => void ask('get'), POLL_MS)
    return () => clearInterval(timer)
  }, [downloading, ask])

  return { model: bridge ? model : null, ask }
}

export function OfflineSpeechModel({
  bridge = speechModelBridge(),
  compact = false,
}: {
  bridge?: SpeechModelBridge | null
  /** Padded row inside Settings → This Mac's Dictation card. */
  compact?: boolean
}) {
  const { model, ask } = useSpeechModel(bridge)

  if (!model) return null
  const size = formatBytes(model.total)
  const percent = model.total ? Math.floor((model.received / model.total) * 100) : 0

  return (
    <section
      data-testid="offline-speech-model"
      className={compact ? settingsRowPad : 'mt-5'}
      aria-labelledby="offline-model-title"
    >
      <h3
        id="offline-model-title"
        className={
          compact ? 'font-medium text-ink' : 'font-display text-base font-semibold text-ink'
        }
      >
        Offline speech on this Mac
      </h3>
      {model.state === 'unsupported' ? (
        <p className="mt-1 text-sm text-ink-soft">
          This Mac uses Apple’s speech recognition offline. {model.name} needs a Mac with Apple
          silicon.
        </p>
      ) : (
        <>
          <p className="mt-1 text-sm text-ink-soft">
            {model.name} writes your dictations up on this Mac when there’s no connection, and every
            time if you{' '}
            {compact ? (
              <>
                choose On this Mac only in{' '}
                <Link to="/dictate/mac#models" className="text-ember underline underline-offset-2">
                  Dictate → Models
                </Link>
              </>
            ) : (
              'chose On this Mac only'
            )}
            . It is more accurate than Apple’s speech recognition and understands 14 languages. It’s
            downloaded once ({size}); your voice never leaves the Mac.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            {model.state === 'installed' ? (
              <>
                <span data-testid="offline-model-ready" className="font-medium text-ink">
                  On this Mac. Offline dictations use it.
                </span>
                <button
                  type="button"
                  onClick={() => void ask('remove')}
                  className={`${secondaryButton} h-8 px-3`}
                >
                  Remove
                </button>
              </>
            ) : model.state === 'downloading' ? (
              <>
                <progress
                  data-testid="offline-model-progress"
                  className="h-2 w-48 overflow-hidden rounded-full [&::-moz-progress-bar]:bg-ember [&::-webkit-progress-bar]:bg-ash [&::-webkit-progress-value]:bg-ember"
                  max={model.total}
                  value={model.received}
                  aria-label={`Downloading ${model.name}`}
                />
                <span aria-live="polite" className="tabular-nums text-ink-soft">
                  {percent}% of {size}
                </span>
                <button
                  type="button"
                  onClick={() => void ask('cancel')}
                  className={`${secondaryButton} h-8 px-3`}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void ask('download')}
                  className={`${secondaryButton} h-8 px-3`}
                >
                  {model.state === 'failed' ? 'Try again' : `Download (${size})`}
                </button>
                <span className="text-ink-faint">
                  Until then, this Mac uses Apple’s speech recognition offline.
                </span>
              </>
            )}
          </div>
          {model.state === 'failed' && model.error ? (
            <p role="alert" className="mt-2 text-xs text-ember-strong">
              {model.error}
            </p>
          ) : null}
        </>
      )}
    </section>
  )
}
