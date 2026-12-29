import { plainWikiLinks } from '@hotsauce/format'
import type { Principal } from '../../auth/index.js'
import type { People } from '../../people/index.js'
import { type CalendarSource, findEvent } from '../calendar/types.js'
import type { SessionMeta } from '../session-store.js'
import type { LiveAssistTurn } from './types.js'

export interface MeetingContextDeps {
  calendar: CalendarSource
  people: Pick<People, 'prep'>
}

const MAX_NOTES_CHARS = 1800
const MAX_DESCRIPTION_CHARS = 900

/**
 * Gathers the meeting's title, attendees, calendar description, Meeting Prep summary and the
 * member's live notes with zero LLM calls (docs/PLAN-live-assist.md R2).
 */
export async function buildMeetingContext(
  deps: MeetingContextDeps,
  principal: Principal,
  meta: SessionMeta,
): Promise<string> {
  const lines: string[] = [
    `Meeting title: ${meta.title}`,
    `Started at: ${meta.startedAt}${meta.tz ? ` (${meta.tz})` : ''}`,
    `Member: ${principal.name || principal.email}`,
  ]
  if (meta.attendees.length > 0) {
    lines.push(`Attendees: ${meta.attendees.join(', ')}`)
  }
  if (meta.companies.length > 0) {
    lines.push(`External companies: ${meta.companies.join(', ')}`)
  }

  if (meta.calendarEventId) {
    try {
      const event = await findEvent(
        deps.calendar,
        principal,
        meta.calendarEventId,
        new Date(meta.startedAt),
      )
      if (event) {
        if (event.description?.trim()) {
          lines.push(
            `Calendar description:\n${event.description.trim().slice(0, MAX_DESCRIPTION_CHARS)}`,
          )
        }
        const prep = await deps.people.prep(principal, event)
        if (prep.guests.length > 0) {
          lines.push(
            `External guests:\n${prep.guests
              .map((g) => `- ${g.name || g.email}${g.about ? `: ${g.about}` : ''}`)
              .join('\n')}`,
          )
        }
        if (prep.meetings.length > 0) {
          lines.push(
            `Recent related meetings:\n${prep.meetings
              .slice(0, 4)
              .map((m) => {
                const bits = [m.title, m.date, m.line].filter(Boolean).join(' — ')
                const dec = m.decisions.length > 0 ? ` (Decisions: ${m.decisions.join('; ')})` : ''
                return `- ${bits}${dec}`
              })
              .join('\n')}`,
          )
        }
        if (prep.actionItems.length > 0) {
          lines.push(
            `Open commitments from prior notes:\n${prep.actionItems
              .slice(0, 6)
              .map((a) => `- ${a.text} (from ${a.title})`)
              .join('\n')}`,
          )
        }
        if (prep.tasks.length > 0) {
          lines.push(
            `Open related tasks:\n${prep.tasks
              .slice(0, 6)
              .map((t) => `- ${plainWikiLinks(t.title)}${t.due ? ` (due ${t.due})` : ''}`)
              .join('\n')}`,
          )
        }
        if (prep.docs.length > 0) {
          lines.push(
            `Related workspace docs:\n${prep.docs
              .slice(0, 5)
              .map((d) => `- ${d.title} (hearth:${d.space}/${d.path})`)
              .join('\n')}`,
          )
        }
      }
    } catch {
      // Calendar or prep lookup is best-effort; never block Live assist on it.
    }
  }

  const rawNotes = meta.rawNotes.trim()
  if (rawNotes) {
    lines.push(`Member's live notes so far:\n${rawNotes.slice(-MAX_NOTES_CHARS)}`)
  }

  return lines.join('\n\n')
}

export function formatTranscript(
  turns: readonly LiveAssistTurn[],
  maxChars = 6000,
  numbered = false,
): string {
  const formatted = turns
    .map((t, index) => {
      const role = t.track === 'me' ? `${t.speaker} (you)` : `${t.speaker} (other)`
      return `${numbered ? `[${index + 1}] ` : ''}${role}: ${t.text.trim()}`
    })
    .filter((line) => line.length > 0)
  const joined = formatted.join('\n')
  return joined.length > maxChars ? joined.slice(-maxChars) : joined
}
