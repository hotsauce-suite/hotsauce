import type { SaveOptions } from '../live/liveState'
import { secondaryButton } from './common'

/** The old recording has stopped. Apply the choice directly on a retry of the same save. */
export function TranscriptRecovery({
  message,
  busy,
  save,
}: {
  message: string
  busy: boolean
  save: (opts: SaveOptions) => Promise<void>
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {message.includes('Keep audio') ? (
        <button
          type="button"
          className={secondaryButton}
          disabled={busy}
          onClick={() => void save({ keepAudio: true })}
        >
          Save with audio
        </button>
      ) : null}
      <button
        type="button"
        className={secondaryButton}
        disabled={busy}
        onClick={() => void save({ keepAudio: false, allowMissingTranscript: true })}
      >
        Save notes only
      </button>
    </div>
  )
}
