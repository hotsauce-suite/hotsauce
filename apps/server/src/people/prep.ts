// Meeting prep (docs/PLAN-meeting-prep.md): the pure parts. What a note decided, and the one line
// a reminder or the Mac app shows. People.prep gathers the rest.

/** Lines read from one earlier note's decisions. */
export const MAX_DECISIONS = 3
const LINE_CHARS = 160

/**
 * A heading that starts what a note settled: "Decisions", "What we decided", "Agreed"… and, for
 * templates with no Decisions section (customer call, 1:1), "Next steps".
 */
const DECISIONS_HEADING =
  /^#{1,6}\s+(?:key\s+)?(?:decisions?|decided|what\s+we\s+decided|agreed|agreements|next\s+steps)\b/i
const HEADING = /^#{1,6}\s/
const NONE = /^(none|nothing)(\s+(recorded|yet|decided|agreed))?\.?$/i

/** Keep the subject intact. A shared company prefix alone is not a match. */
export function prepSubject(title: string): string {
  const words = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  return words.replace(/ (?:meeting|kickoff|follow up|check in|sync)$/, '')
}

const EMPTY_TRANSCRIPT =
  /^(?:the |this )?(?:transcript|recording) (?:only (?:captures|contains|covers)|captures only|contains only|is (?:too (?:short|brief|fragmentary)|empty|unavailable)|does not contain)|^no (?:substantive |meaningful )?(?:meeting content|decisions?|transcript|action items?) (?:was |were )?(?:recorded|available|captured|made|provided)\.?$/i

export function usefulPrepLine(line: string): boolean {
  return !!line && !NONE.test(line) && !EMPTY_TRANSCRIPT.test(line)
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
