// Meeting prep (docs/PLAN-meeting-prep.md): the pure parts. What a note decided, and the one line
// a reminder or the Mac app shows. People.prep gathers the rest.

/** Lines read from one earlier note's decisions. */
export const MAX_DECISIONS = 3
const LINE_CHARS = 160
const PREP_CHARS = 200

/**
 * A heading that starts what a note settled: "Decisions", "What we decided", "Agreed"… and, for
 * templates with no Decisions section (customer call, 1:1), "Next steps".
 */
const DECISIONS_HEADING =
  /^#{1,6}\s+(?:key\s+)?(?:decisions?|decided|what\s+we\s+decided|agreed|agreements|next\s+steps)\b/i
const HEADING = /^#{1,6}\s/
const NONE = /^(none|nothing)(\s+(recorded|yet|decided|agreed))?\.?$/i
const GENERIC_SUBJECT = /^(?:meeting|kickoff|follow up|check in|sync|call|chat|catch up)$/

/** Keep the subject intact. Bare generic titles and shared company prefixes alone do not match. */
export function prepSubject(title: string): string {
  const words = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  const cleaned = words.replace(
    / (?:meeting|kickoff|follow up|check in|sync|call|chat|catch up)$/,
    '',
  )
  return GENERIC_SUBJECT.test(cleaned) ? '' : cleaned
}

const EMPTY_TRANSCRIPT =
  /^(?:the |this )?(?:transcript|recording) (?:only (?:captures|contains|covers|includes)|captures only|contains only|covers only|includes only|is (?:too (?:short|brief|fragmentary)|empty|unavailable)|does not contain)|^no (?:substantive |meaningful )?(?:meeting content|decisions?|transcript|action items?) (?:was |were )?(?:recorded|available|captured|made|provided)\.?$/i

export function usefulPrepLine(line: string): boolean {
  return !!line && !NONE.test(line) && !EMPTY_TRANSCRIPT.test(line)
}

/** The first line of a note's text worth reading: not a heading, comment, quote or empty to-do. */
export function prepLine(body: string): string {
  let comment = false
  for (const raw of body.split(/\r?\n/)) {
    const trimmed = raw.trim()
    if (comment || trimmed.startsWith('<!--')) {
      comment = !trimmed.includes('-->')
      continue
    }
    const line = trimmed
      .replace(/^([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/, '')
      .replace(/[*_`]/g, '')
      .trim()
    if (!line || trimmed.startsWith('#') || line.startsWith('>') || NONE.test(line)) continue
    return line.length > PREP_CHARS ? `${line.slice(0, PREP_CHARS - 1)}…` : line
  }
  return ''
}

export interface PrepMeetingCandidate {
  space: string
  path: string
  title: string
  date: string
  time: number
  /** Lowercased attendee emails from the note's frontmatter. */
  attendees: readonly string[]
  eventId: string | null
  seriesId: string | null
  personal?: boolean
  /** Pre-computed normalized subject when scanning many events against one file list. */
  subject?: string
}

export interface PrepEventInput {
  id: string
  title: string
  start: string
  seriesId?: string | null | undefined
  /** Lowercased attendee emails excluding the member's own addresses. */
  others: readonly string[]
}

export interface PrepMatchResult<T extends PrepMeetingCandidate> {
  /** Matching earlier notes: same series first, then newest first (own space first on ties). */
  candidates: Array<T & { series: boolean }>
  /**
   * Whether the member has met the relevant attendee(s) before: any outside guest when the event
   * includes outside guests, else any other attendee (or any earlier note in the same series).
   */
  metBefore: boolean
}

/**
 * Selects earlier meeting notes that belong to `event`:
 * 1. Same calendar series (`seriesId`) always matches first (covers recurring 1:1s and syncs).
 * 2. Otherwise, skip conflicting series and require a matching non-generic subject plus shared
 *    attendees:
 *    - When the event has outside guests (`!isTeam`), at least one outside guest must overlap so
 *      internal teammates who attend many calls together never cross-match unrelated guest calls.
 *    - When the event is internal-only, the earlier note must also be internal-only and share at
 *      least one other teammate.
 */
export function matchPrepMeetings<T extends PrepMeetingCandidate>(
  event: PrepEventInput,
  notes: readonly T[],
  isTeam: (email: string) => boolean,
): PrepMatchResult<T> {
  const start = Date.parse(event.start)
  if (Number.isNaN(start)) return { candidates: [], metBefore: false }
  const allOthers = new Set(event.others.filter(Boolean))
  const externalOthers = new Set([...allOthers].filter((email) => !isTeam(email)))
  const hasExternal = externalOthers.size > 0
  const subject = prepSubject(event.title)

  let metBefore = false
  const candidates: Array<T & { series: boolean }> = []
  for (const note of notes) {
    if (Number.isNaN(note.time) || note.time >= start || note.eventId === event.id) continue
    const series = Boolean(event.seriesId && note.seriesId === event.seriesId)
    const sharedExternal =
      hasExternal && note.attendees.some((email) => Boolean(email) && externalOthers.has(email))
    const sharedAny =
      !hasExternal && note.attendees.some((email) => Boolean(email) && allOthers.has(email))
    if (series || sharedExternal || sharedAny) metBefore = true

    if (!series) {
      if (event.seriesId && note.seriesId) continue
      if (!subject) continue
      const noteSubject = note.subject ?? prepSubject(note.title)
      if (noteSubject !== subject) continue
      if (hasExternal) {
        if (!sharedExternal) continue
      } else {
        if (!sharedAny) continue
        if (note.attendees.some((email) => Boolean(email) && !isTeam(email))) continue
      }
    }
    candidates.push({ ...note, series })
  }

  candidates.sort(
    (a, b) =>
      Number(b.series) - Number(a.series) ||
      b.time - a.time ||
      Number(Boolean(b.personal)) - Number(Boolean(a.personal)),
  )
  return { candidates, metBefore }
}

function clip(text: string, max = LINE_CHARS): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/**
 * The lines under a note's Decisions heading, as plain text: list markers, checkboxes and emphasis
 * stripped, comments and "None recorded." left out. Up to MAX_DECISIONS.
 */
export function decisionsOf(body: string): string[] {
  const out: string[] = []
  let inside = false
  let comment = false
  for (const raw of body.split(/\r?\n/)) {
    const trimmed = raw.trim()
    if (HEADING.test(trimmed)) {
      if (inside) break
      inside = DECISIONS_HEADING.test(trimmed)
      continue
    }
    if (!inside) continue
    if (comment || trimmed.startsWith('<!--')) {
      comment = !trimmed.includes('-->')
      continue
    }
    const line = trimmed
      .replace(/^([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/, '')
      .replace(/[*_`]/g, '')
      .trim()
    if (!usefulPrepLine(line)) continue
    out.push(clip(line))
    if (out.length === MAX_DECISIONS) break
  }
  return out
}

/**
 * The prep in one line, for a reminder or the Mac's call card: what was decided last time (else
 * the first thing the last note says), then how many things are open with these people.
 * Empty when there's nothing to say.
 */
export function prepSummary(input: {
  last: { decisions: string[]; line: string } | null
  open: number
  firstMeeting: boolean
}): string {
  const parts: string[] = []
  if (input.last) {
    const said = input.last.decisions[0] ?? input.last.line
    if (said) parts.push(`Last time: ${clip(said, 100)}`)
  } else if (input.firstMeeting) {
    parts.push('First meeting with them')
  }
  if (input.open > 0) parts.push(`${input.open} open ${input.open === 1 ? 'task' : 'tasks'}`)
  return parts.join(' · ')
}

/** Only trust a single profile saved on this person's About note. Never search by email. */
export function linkedInFor(name: string | null, about: string) {
  const profiles = new Set<string>()
  for (const match of about.matchAll(
    /(?:^|[\s(<])https:\/\/(?:www\.)?linkedin\.com\/in\/([\p{L}\p{N}_-]+)(?=[/?#\s)>.,]|$)/giu,
  )) {
    profiles.add(`https://www.linkedin.com/in/${encodeURIComponent(match[1] ?? '')}`)
  }
  if (profiles.size === 1) return { profile: [...profiles][0] }
  const query = name?.trim().replace(/\s+/g, ' ')
  if (!query || query.includes('@') || !/\p{L}/u.test(query)) return null
  return {
    search: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(query)}`,
  }
}
