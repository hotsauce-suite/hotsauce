import {
  FrontmatterError,
  MeetingFrontmatter,
  parseFrontmatter,
  patchFrontmatter,
} from '@hotsauce/format'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { type CommitResult, formatCommitMessage, type GitStore } from '../git/index.js'
import { type CalendarSource, findEvent } from './calendar/types.js'
import { blobOidOf } from './enhance/note.js'
import { attendeeLabel, externalDomains } from './files.js'
import { DEFAULT_TEMPLATE, type MeetingTemplates, VOICE_NOTE_TEMPLATE } from './templates.js'

export interface AttachMeetingDeps {
  git: Pick<GitStore, 'readFile' | 'commit'>
  calendar: CalendarSource
  templates: Pick<MeetingTemplates, 'getTemplate'>
  internalDomains: readonly string[]
  afterCommit: (space: string, path: string, result: CommitResult) => Promise<void>
  /** Whether the meeting's transcript is being cleaned up after the call (§7.11). */
  transcriptBusy?: (meetingId: string) => boolean
}

export interface AttachMeetingResult {
  path: string
  title: string
  template: string
  date: string
  calendarEventId: string
  calendarSeriesId?: string
  attendees: string[]
  companies: string[]
}

/**
 * `POST /api/meetings/attach`: links a voice note (or any unattached meeting note) to a calendar
 * event so it behaves identically to a note recorded from that meeting — carrying the event's
 * id, recurring series id, title, date, attendees, companies, and a meeting template.
 *
 * Patches frontmatter in place without touching the note body or transcript. A note already linked
 * to an event moves to this one the same way; its heading, when it is still the old meeting's
 * name, follows (docs/PLAN-right-meeting.md).
 */
export async function attachMeeting(
  deps: AttachMeetingDeps,
  principal: Principal,
  args: {
    space: string
    path: string
    eventId: string
    /** The calendar event's start ISO timestamp, so `findEvent` finds events on other days too. */
    at?: string | undefined
    /** Meeting template to switch to; defaults to `general` for voice notes. */
    template?: string | undefined
  },
): Promise<AttachMeetingResult> {
  const { git } = deps
  const { space, path } = args
  const note = await git.readFile(space, path)
  const parsed = parseFrontmatter(note.content)
  const meeting = MeetingFrontmatter.safeParse(parsed.data)
  if (!meeting.success) throw new HotsauceError('bad_request', `${path} is not a meeting note`)
  const fm = meeting.data

  if (deps.transcriptBusy?.(fm.id)) {
    throw new HotsauceError('conflict', 'The transcript is being cleaned up; try again in a moment')
  }

  const lookupAt = new Date(args.at ?? fm.date)
  if (Number.isNaN(lookupAt.getTime())) {
    throw new HotsauceError('bad_request', 'Could not determine the date of that calendar event')
  }
  const event = await findEvent(deps.calendar, principal, args.eventId, lookupAt)
  if (!event) {
    throw new HotsauceError('not_found', 'Calendar event not found')
  }

  const targetTemplateId =
    args.template ??
    (!fm.template || fm.template === VOICE_NOTE_TEMPLATE ? DEFAULT_TEMPLATE : fm.template)
  const template = await deps.templates.getTemplate(principal, targetTemplateId)

  const me = { email: principal.email, name: principal.name }
  const people = event.attendees.length > 0 ? event.attendees : [me]
  const attendees = people.map(attendeeLabel)
  const companies = externalDomains(
    people.map((p) => p.email),
    deps.internalDomains,
  )
  const title = event.title.trim() || fm.title
  const eventStart = new Date(event.start)
  const date = !Number.isNaN(eventStart.getTime()) ? event.start : fm.date

  const body = fm.calendar_event_id ? retitled(parsed.body, fm.title, title) : parsed.body
  const moved = fm.calendar_event_id !== undefined && fm.calendar_event_id !== event.id
  // Our own new heading isn't an edit: Enhance must still see an untouched note as untouched.
  const untouched = body !== parsed.body && fm.models?.enhanced_blob === blobOidOf(parsed.body)

  let content: string
  try {
    const head = note.content.slice(0, note.content.length - parsed.body.length)
    content = patchFrontmatter(head + body, {
      title,
      date,
      attendees,
      companies,
      template: template.id,
      calendar_event_id: event.id,
      calendar_series_id: event.seriesId,
      // Guessed from the other meeting's attendees.
      ...(moved ? { speaker_guesses: undefined } : {}),
      ...(untouched ? { models: { ...fm.models, enhanced_blob: blobOidOf(body) } } : {}),
    })
  } catch (err) {
    if (err instanceof FrontmatterError) throw new HotsauceError('bad_request', err.message)
    throw err
  }

  const result = await git.commit(space, {
    changes: [{ path, content }],
    author: { name: principal.name, email: principal.email },
    message: formatCommitMessage({
      app: 'meetings',
      verb: 'attach',
      title,
    }),
    base: { path, blobOid: note.blobOid },
  })
  await deps.afterCommit(space, path, result)
  if (result.status === 'conflict') {
    throw new HotsauceError('conflict', 'The note changed while attaching it; try again')
  }

  return {
    path,
    title,
    template: template.id,
    date,
    calendarEventId: event.id,
    ...(event.seriesId ? { calendarSeriesId: event.seriesId } : {}),
    attendees,
    companies,
  }
}

/** The body with its first heading renamed, only when that heading is still the old title. */
function retitled(body: string, from: string, to: string): string {
  const heading = /^# (.*)$/m.exec(body)
  if (!heading || heading[1]?.trim() !== from.trim() || from.trim() === to) return body
  const line = heading[0].endsWith('\r') ? `# ${to}\r` : `# ${to}`
  return body.slice(0, heading.index) + line + body.slice(heading.index + heading[0].length)
}
