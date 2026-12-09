import { useState } from 'react'
import { Icon } from '../../components/Icon'
import { formatBytes, type SpeechModelBridge, speechModelBridge } from '../../lib/macSpeechModel'
import { useSpeechModel } from '../dictate/OfflineSpeechModel'
import { secondaryButton } from '../meetings/components/common'
import { Card } from './tiles/Card'

/** This Mac remembers that the member closed the offline speech card. */
export const OFFLINE_MODEL_CARD_DISMISSED = 'hotsauce.today.offlineModelCard.dismissed'

function cardDismissed(): boolean {
  try {
    return localStorage.getItem(OFFLINE_MODEL_CARD_DISMISSED) === '1'
  } catch {
    return false
  }
}

/**
 * Today's offer of the Mac app's offline speech model (docs/PLAN-offline-speech-model.md R12):
 * only inside the Mac app, only on Apple silicon, only until the model is on the Mac or the
 * member closes the card. A download started here shows its progress, then "Ready".
 */
export function OfflineModelCard({
  bridge = speechModelBridge(),
}: {
  bridge?: SpeechModelBridge | null
}) {
  const [dismissed, setDismissed] = useState(cardDismissed)
  const { model, ask } = useSpeechModel(dismissed ? null : bridge)
  const [started, setStarted] = useState(false)

  if (dismissed || !model) return null
  if (model.state === 'unsupported') return null
  if (model.state === 'installed' && !started) return null

  const dismiss = () => {
    try {
      localStorage.setItem(OFFLINE_MODEL_CARD_DISMISSED, '1')
    } catch {
      // Hidden for this visit only.
    }
    setDismissed(true)
  }
  const size = formatBytes(model.total)
  const percent = model.total ? Math.floor((model.received / model.total) * 100) : 0

  return (
    <div className="mt-5 lg:ml-auto lg:w-2/5">
      <Card
        title="Better offline dictation"
        icon="download"
        testId="today-offline-model"
        action={
          <button
            type="button"
            onClick={dismiss}
            aria-label="Hide the offline dictation card"
            data-testid="today-offline-model-dismiss"
            className="rounded-md p-1 text-ink-faint hover:bg-paper-sunk hover:text-ink"
          >
            <Icon name="close" className="size-3.5" />
          </button>
        }
      >
        <p className="text-sm text-ink-soft">
          {model.state === 'installed'
            ? `${model.name} is on this Mac. Dictations write up accurately even with no connection.`
            : `Download ${model.name} once (${size}) and dictations write up accurately on this Mac even with no connection. Your voice never leaves the Mac.`}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          {model.state === 'installed' ? (
            <span data-testid="today-offline-model-ready" className="font-medium text-ink">
              Ready. Offline dictations use it.
            </span>
          ) : model.state === 'downloading' ? (
            <>
              <progress
                className="h-2 w-40 overflow-hidden rounded-full [&::-moz-progress-bar]:bg-ember [&::-webkit-progress-bar]:bg-ash [&::-webkit-progress-value]:bg-ember"
                max={model.total}
                value={model.received}
                aria-label={`Downloading ${model.name}`}
              />
              <span className="tabular-nums text-ink-soft">{percent}%</span>
              <button
                type="button"
                onClick={() => void ask('cancel')}
                className={`${secondaryButton} h-8 px-3`}
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="today-offline-model-download"
              onClick={() => {
                setStarted(true)
                void ask('download')
              }}
              className={`${secondaryButton} h-8 px-3`}
            >
              {model.state === 'failed' ? 'Try again' : `Download (${size})`}
            </button>
          )}
        </div>
        {model.state === 'failed' && model.error ? (
          <p role="alert" className="mt-2 text-xs text-ember-strong">
            {model.error}
          </p>
        ) : null}
      </Card>
    </div>
  )
}
