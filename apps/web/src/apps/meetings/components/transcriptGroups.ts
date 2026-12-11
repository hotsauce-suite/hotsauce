import type { TranscriptSegment } from '../../../api/types'
import { formatClock } from '../format'

/** One speaker's run of lines in the live transcript (docs/PLAN-live-transcript.md R1). */
export interface TranscriptGroup {
  /** Stable across re-renders: the label and the first segment's time. */
  key: string
  label: string
  track: TranscriptSegment['track']
  /** Milliseconds from the session start of the group's first line. */
  at: number
  /** The finished lines' text, joined by spaces. */
  text: string
  /** Words still arriving (a partial), shown after `text`; empty when none. */
  pending: string
}

const DIARIZED = /^Speaker \d+$/

/**
 * What a segment's speaker reads as (R2): the member's own track is "<name>'s mic"; the call's
 * side keeps "Speaker N" when the voices were told apart, and is "Call audio" otherwise.
 */
export function speakerLabel(
  segment: Pick<TranscriptSegment, 'track' | 'speaker'>,
  myName?: string | null,
): string {
  if (segment.track === 'me') {
    const name = myName?.trim()
    return name ? `${name}’s mic` : 'Your mic'
  }
  return DIARIZED.test(segment.speaker) ? segment.speaker : 'Call audio'
}

/**
 * Consecutive segments with the same label become one group, in order. A partial joins the
 * group it continues as its `pending` tail, or starts its own group.
 */
export function groupSegments(
  segments: readonly TranscriptSegment[],
  myName?: string | null,
): TranscriptGroup[] {
  const groups: TranscriptGroup[] = []
  for (const segment of segments) {
    const label = speakerLabel(segment, myName)
    const text = segment.text.trim()
    const last = groups.at(-1)
    if (last && last.label === label && !last.pending) {
      if (segment.final) last.text = join(last.text, text)
      else last.pending = text
      continue
    }
    groups.push({
      key: `${label}:${segment.at}`,
      label,
      track: segment.track,
      at: segment.at,
      text: segment.final ? text : '',
      pending: segment.final ? '' : text,
    })
  }
  return groups
}

function join(a: string, b: string): string {
  return a && b ? `${a} ${b}` : a || b
}

/** The transcript so far as plain text, one "label (m:ss): text" line per group (R6). */
export function transcriptText(groups: readonly TranscriptGroup[]): string {
  return groups
    .map((g) => ({ g, words: join(g.text, g.pending) }))
    .filter(({ words }) => words)
    .map(({ g, words }) => `${g.label} (${formatClock(g.at)}): ${words}`)
    .join('\n')
}
