import { type SilenceOptions, silenceMap, type TrimMap } from '../audio/silence.js'
import type { TranscriptSegment } from '../transcriber/types.js'
import type { HeardSegment, MeetingRetranscriber, RetranscribeInput } from './retranscriber.js'

/** Below this much silence to take out, the track goes as it is. */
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
 * kept spans are streamed from the track itself: no copy is written.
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
    if (savedMs < (this.#opts.minSavedMs ?? MIN_SAVED_MS)) {
      return (await this.#inner.transcribe(input)).map(withoutWords)
    }
    log(
      `speech-to-text: ${input.track} track trimmed of silence, ` +
        `${seconds(map.trimmedBytes)} s sent of ${seconds(input.bytes)} s`,
    )
    const segments = await this.#inner.transcribe({
      ...input,
      bytes: map.trimmedBytes,
      spans: map.spans,
    })
    return segments.flatMap((s) => toOriginal(s, map))
  }
}

/**
 * A segment of the trimmed audio, timed in the original recording. One that runs across a cut
 * (the service joined speech from both sides of a removed silence into one utterance) is split
 * there by its words' times, so each part lands where it was said. Without word times it is
 * mapped whole: a start on a cut belongs to the speech after it, an end to the speech before it.
 */
export function toOriginal(segment: HeardSegment, map: TrimMap): TranscriptSegment[] {
  const words = segment.words ?? []
  const { words: _words, ...base } = segment
  if (words.length === 0) {
    const at = Math.round(map.toOriginalMs(segment.at, 'start'))
    const end = Math.round(map.toOriginalMs(segment.at + segment.durationMs, 'end'))
    return [{ ...base, at, durationMs: Math.max(0, end - at) }]
  }
  const parts: Array<{ span: number; words: typeof words }> = []
  for (const w of words) {
    const span = map.spanIndex(w.at)
    const last = parts.at(-1)
    if (last && last.span === span) last.words.push(w)
    else parts.push({ span, words: [w] })
  }
  // A part ends no later than its kept span: a word the service timed across a cut would
  // otherwise stretch over the whole removed silence.
  const endOf = (part: (typeof parts)[number], endTrimmed: number) =>
    Math.round(map.toOriginalMs(Math.min(endTrimmed, map.spanEndMs(part.span)), 'end'))
  const [only] = parts
  if (parts.length === 1 && only) {
    const first = words[0]
    const last = words.at(-1)
    const at = Math.round(map.toOriginalMs(Math.min(segment.at, first?.at ?? segment.at), 'start'))
    const end = endOf(only, Math.max(segment.at + segment.durationMs, last?.end ?? 0))
    return [{ ...base, at, durationMs: Math.max(0, end - at) }]
  }
  return parts.map((part) => {
    const first = part.words[0]
    const last = part.words.at(-1)
    const at = Math.round(map.toOriginalMs(first?.at ?? 0, 'start'))
    const end = endOf(part, last?.end ?? 0)
    return {
      ...base,
      at,
      durationMs: Math.max(0, end - at),
      text: part.words.map((w) => w.text).join(' '),
    }
  })
}

function withoutWords(segment: HeardSegment): TranscriptSegment {
  const { words: _words, ...rest } = segment
  return rest
}

function seconds(bytes: number): number {
  return Math.round(bytes / 32_000)
}
