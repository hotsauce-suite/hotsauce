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

// Keep a monologue readable without making every short speech fragment its own row.
const MAX_ROW_CHARS = 320
const MAX_ROW_SPAN_MS = 20_000

/**
 * Show the mic source or the speaker label we actually received. The raw remote track
 * fallback ("Them") means we don't know which person spoke; never give it a person's name.
 */
export function speakerLabel(
  segment: Pick<TranscriptSegment, 'track' | 'speaker'>,
  myName?: string | null,
): string {
  if (segment.track === 'me') {
    const name = myName?.trim()
    return name ? `${name}’s mic` : 'Your mic'
  }
  const speaker = segment.speaker.trim()
  return !speaker || speaker.toLowerCase() === 'them' ? 'Call audio' : speaker
}

/**
 * Group consecutive fragments from the same speaker into short rows, without changing their
 * order or cutting a segment in two. A partial can occupy a row's live tail.
 */
export function groupSegments(
  segments: readonly TranscriptSegment[],
  myName?: string | null,
): TranscriptGroup[] {
  const groups: TranscriptGroup[] = []
  const keyCounts = new Map<string, number>()
  for (const segment of segments) {
    const label = speakerLabel(segment, myName)
    const text = segment.text.trim()
    const last = groups.at(-1)
    if (
      last &&
      last.track === segment.track &&
      last.label === label &&
      !last.pending &&
      last.text.length < MAX_ROW_CHARS &&
      segment.at - last.at < MAX_ROW_SPAN_MS &&
      (!segment.final || join(last.text, text).length <= MAX_ROW_CHARS)
    ) {
      if (segment.final) last.text = join(last.text, text)
      else last.pending = text
      continue
    }
    const startKey = `${segment.track}:${label}:${segment.at}`
    const count = keyCounts.get(startKey) ?? 0
    keyCounts.set(startKey, count + 1)
    groups.push({
      key: `${startKey}:${count}`,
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
