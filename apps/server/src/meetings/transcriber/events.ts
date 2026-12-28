import type { Track, TranscriberSession, TranscriptSegment } from './types.js'

/** The `on()` half of a TranscriberSession, shared by the fake and Deepgram. */
export class SessionEvents {
  readonly #segment = new Set<(seg: TranscriptSegment) => void>()
  readonly #error = new Set<(err: Error) => void>()
  readonly #gap = new Set<(track: Track) => void>()

  on: TranscriberSession['on'] = (
    event: 'segment' | 'error' | 'gap',
    cb: ((seg: TranscriptSegment) => void) | ((err: Error) => void) | ((track: Track) => void),
  ) => {
    const set = (
      event === 'segment' ? this.#segment : event === 'error' ? this.#error : this.#gap
    ) as Set<typeof cb>
    set.add(cb)
    return () => {
      set.delete(cb)
    }
  }

  segment(seg: TranscriptSegment): void {
    for (const cb of this.#segment) cb(seg)
  }

  error(err: Error): void {
    for (const cb of this.#error) cb(err)
  }

  gap(track: Track): void {
    for (const cb of this.#gap) cb(track)
  }

  clear(): void {
    this.#segment.clear()
    this.#error.clear()
    this.#gap.clear()
  }
}
