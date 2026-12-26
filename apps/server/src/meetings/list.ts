import { folderOf, SPACE_LAYOUT, transcriptPathFor } from '@hotsauce/format'
import { sameMemberEmail } from '../auth/index.js'
import type { Index } from '../index/index.js'
import { meetingRows } from './rows.js'

export interface MeetingListItem {
  space: string
  path: string
  title: string
  date: string
  duration_min: number | null
  attendees: string[]
  companies: string[]
  template: string | null
  hasTranscript: boolean
  /** The folder it's filed in (docs/PLAN-meeting-folders.md), or null. */
  folder: string | null
  /** The note's blob id as indexed, so a client can tell whether its copy is current. */
  blobOid: string
}

export interface MeetingFilters {
  /** ISO timestamps; a bare date is midnight UTC. `to` is exclusive. */
  from?: string | undefined
  to?: string | undefined
  /** An attendee's email, matched whole and case-insensitively. */
  person?: string | undefined
  /** A company domain, matched whole and case-insensitively. */
  company?: string | undefined
  /** A folder under `meetings/`. */
  folder?: string | undefined
}

/**
 * `GET /api/meetings`: meeting notes in `spaces`, newest first, read from the index's copy of
 * each note's frontmatter (no Git reads), kept per space until it changes (meetingRows). A note
 * counts when its frontmatter says `type: meeting`.
 */
export function listMeetings(
  index: Pick<Index, 'listFiles' | 'listPaths' | 'changeCount'>,
  spaces: string[],
  filters: MeetingFilters,
): MeetingListItem[] {
  const prefix = folderPrefix(filters.folder)
  const from = filters.from ? Date.parse(filters.from) : null
  const to = filters.to ? Date.parse(filters.to) : null
  const items: MeetingListItem[] = []
  for (const space of spaces) {
    const { meetings, transcripts } = meetingRows(index, space, prefix)
    for (const file of meetings) {
      const fm = file.frontmatter
      if (fm?.type !== 'meeting') continue
      if (!matchesPerson(fm, filters.person) || !matchesCompany(fm, filters.company)) continue
      const date = typeof fm.date === 'string' ? fm.date : ''
      const time = Date.parse(date)
      if (from !== null && !(time >= from)) continue
      if (to !== null && !(time < to)) continue
      items.push({
        space,
        path: file.path,
        title: file.title,
        date,
        duration_min: typeof fm.duration_min === 'number' ? fm.duration_min : null,
        attendees: strings(fm.attendees),
        companies: strings(fm.companies),
        template: typeof fm.template === 'string' ? fm.template : null,
        folder: folderOf(file.path),
        blobOid: file.blobOid,
        hasTranscript: (() => {
          const transcriptPath = transcriptPathFor(file.path, fm)
          return transcriptPath !== null && transcripts.has(transcriptPath)
        })(),
      })
    }
  }
  // Newest first by instant (dates carry their owner's offset), then by path.
  return items.sort(
    (a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0) || a.path.localeCompare(b.path),
  )
}

/** `person` is an email: an attendee matches when theirs belongs to the same person. */
export function matchesPerson(
  fm: Record<string, unknown> | null,
  person: string | undefined,
): boolean {
  if (!person?.trim()) return true
  const needle = person.trim().toLowerCase()
  return strings(fm?.attendees).some((a) => {
    const email = attendeeEmail(a)
    return email === needle || sameMemberEmail(email, needle)
  })
}

/** Whether any of these addresses (one person's, docs/PLAN-member-addresses.md) attended. */
export function matchesAnyPerson(
  fm: Record<string, unknown> | null,
  emails: readonly string[],
): boolean {
  const needles = new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))
  return strings(fm?.attendees).some((a) => needles.has(attendeeEmail(a)))
}

/** `company` is a domain: a note matches when one of its companies is that domain, ignoring case. */
export function matchesCompany(
  fm: Record<string, unknown> | null,
  company: string | undefined,
): boolean {
  if (!company?.trim()) return true
  const needle = company.trim().toLowerCase()
  return strings(fm?.companies).some((c) => c.trim().toLowerCase() === needle)
}

/** The email of an attendee written `Name <email>` or as a bare email, lowercased. */
export function attendeeEmail(attendee: string): string {
  const bracketed = /<([^<>]*)>\s*$/.exec(attendee)
  return (bracketed?.[1] ?? attendee).trim().toLowerCase()
}

export function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/** A folder under `meetings/`, with its trailing slash, as an index prefix. */
export function folderPrefix(folder: string | undefined): string | undefined {
  const clean = folder?.replace(/^\/+|\/+$/g, '')
  if (!clean) return undefined
  const root = SPACE_LAYOUT.meetings
  return clean === root || clean.startsWith(`${root}/`) ? `${clean}/` : `${root}/${clean}/`
}
