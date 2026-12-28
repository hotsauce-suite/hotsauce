import { rm } from 'node:fs/promises'
import { randomId } from '../../crypto/index.js'
import { type SilenceOptions, silenceMap, type TrimMap, writeTrimmed } from '../audio/silence.js'
import type { TranscriptSegment } from '../transcriber/types.js'
import type { MeetingRetranscriber, RetranscribeInput } from './retranscriber.js'

/** Below this much silence to take out, the track goes as it is (no copy is written). */
const MIN_SAVED_MS = 5_000

export interface SilenceTrimmingOptions {
  silence?: SilenceOptions
  minSavedMs?: number
  log?: (message: string) => void
}

/**
 * Shortens long silences in a track before it goes to the speech service, which bills by the
 * second of audio, and maps the answer's times back to the original recording (ARCHITECTURE
 * §7.11), so transcript times, speaker turns and seeking in the kept audio still line up. The
 * trimmed copy is written beside the track and removed afterwards.
 */
export class SilenceTrimmingRetranscriber implements MeetingRetranscriber {
  readonly #inner: MeetingRetranscriber
  readonly #opts: SilenceTrimmingOptions

  constructor(inner: MeetingRetranscriber, opts: SilenceTrimmingOptions = {}) {
    this.#inner = inner
    this.#opts = opts
  }

  async transcribe(input: RetranscribeInput): Promise<TranscriptSegment[]> {
    const log = this.#opts.log ?? console.error
    const map = await silenceMap(input.file, input.bytes, this.#opts.silence, input.signal)
    const savedMs = (input.bytes - map.trimmedBytes) / 32
    if (savedMs < (this.#opts.minSavedMs ?? MIN_SAVED_MS)) return this.#inner.transcribe(input)
    const trimmed = `${input.file}.trimmed-${randomId()}.pcm`
    try {
      await writeTrimmed(input.file, map.spans, trimmed, input.signal)
      log(
        `speech-to-text: ${input.track} track trimmed of silence, ` +
          `${seconds(map.trimmedBytes)} s sent of ${seconds(input.bytes)} s`,
      )
      const segments = await this.#inner.transcribe({
        ...input,
        file: trimmed,
        bytes: map.trimmedBytes,
      })
      return segments.map((s) => toOriginal(s, map))
    } finally {
      await rm(trimmed, { force: true })
    }
  }
}

/** A segment of the trimmed audio, timed in the original recording. */
export function toOriginal(segment: TranscriptSegment, map: TrimMap): TranscriptSegment {
  const at = Math.round(map.toOriginalMs(segment.at, 'start'))
  const end = Math.round(map.toOriginalMs(segment.at + segment.durationMs, 'end'))
  return { ...segment, at, durationMs: Math.max(0, end - at) }
}

function seconds(bytes: number): number {
  return Math.round(bytes / 32_000)
}
