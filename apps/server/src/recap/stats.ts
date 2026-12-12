// Year in review (docs/PLAN-year-in-review.md): the counting, with no IO. Everything here takes
// plain rows the service has already read, so it is tested on its own.

import { zonedParts } from '../meetings/zoned-time.js'

/** One meeting note, as the index's frontmatter has it. */
export interface RecapMeeting {
  space: string
  path: string
  title: string
  /** ISO date with its owner's offset. */
  date: string
  durationMin: number | null
  /** "Name <email>" or a bare address. */
  attendees: string[]
  companies: string[]
  calendarEventId: string | null
}

export interface PersonCount {
  name: string
  email: string
  meetings: number
}

export interface CompanyCount {
  domain: string
  meetings: number
}

export interface MeetingRef {
  space: string
  path: string
  title: string
  date: string
  minutes: number | null
}

export interface MeetingTotals {
  meetings: number
  minutes: number
  /** Distinct attendee addresses (the member's own left out of a personal recap). */
  people: number
  companies: number
  topCompanies: CompanyCount[]
  /** 1–12, or null with no meetings. */
  busiestMonth: { month: number; meetings: number } | null
  /** 0 = Sunday … 6 = Saturday. */
  busiestWeekday: { weekday: number; meetings: number } | null
  /** Meetings in each month, January first. */
  byMonth: number[]
}

export interface PersonalMeetingStats extends MeetingTotals {
  topPeople: PersonCount[]
  longest: MeetingRef | null
  first: MeetingRef | null
}

/** "Dana Lee <dana@acme.com>" → { name, email }; a bare address is its own name. */
export function parseAttendee(value: string): { name: string; email: string } | null {
  const angled = /^\s*(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(value)
  if (angled) {
    const email = (angled[2] ?? '').toLowerCase()
    const name = (angled[1] ?? '').replace(/^"|"$/g, '').trim()
    return { name: name || email, email }
  }
  const bare = value.trim()
  if (/^[^\s@]+@[^\s@]+$/.test(bare)) {
    const email = bare.toLowerCase()
    return { name: email, email }
  }
  return null
}

/** The calendar year of `date` in `tz`, or null for a date that doesn't parse. */
export function yearOf(date: string, tz: string): number | null {
  const parts = zonedLocal(date, tz)
  return parts ? parts.year : null
}

function zonedLocal(
  date: string,
  tz: string,
): { year: number; month: number; day: number; weekday: number } | null {
  const instant = new Date(date)
  if (Number.isNaN(instant.getTime())) return null
  const p = zonedParts(instant, tz)
  const year = Number(p.year)
  const month = Number(p.month)
  const day = Number(p.day)
  // The local calendar day's weekday; noon UTC keeps it clear of any offset.
  const weekday = new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay()
  return { year, month, day, weekday }
}

/**
 * The meetings of `year` in `tz`, each calendar event once per day (R2). Of two notes of one
 * event, the one in `prefer` (the member's own space, whose transcript is theirs) is kept.
 */
export function meetingsInYear(
  meetings: RecapMeeting[],
  year: number,
  tz: string,
  prefer?: string,
): RecapMeeting[] {
  const byEvent = new Map<string, number>()
  const out: RecapMeeting[] = []
  // Oldest first, so "first meeting" and duplicate choice are stable.
  const sorted = [...meetings].sort(
    (a, b) =>
      (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0) ||
      a.space.localeCompare(b.space) ||
      a.path.localeCompare(b.path),
  )
  for (const m of sorted) {
    const local = zonedLocal(m.date, tz)
    if (!local || local.year !== year) continue
    if (m.calendarEventId) {
      const key = `${m.calendarEventId}|${local.month}-${local.day}`
      const at = byEvent.get(key)
      if (at !== undefined) {
        if (prefer && m.space === prefer && out[at]?.space !== prefer) out[at] = m
        continue
      }
      byEvent.set(key, out.length)
    }
    out.push(m)
  }
  return out
}

/** Years that have at least one meeting, newest first. */
export function meetingYears(meetings: RecapMeeting[], tz: string): number[] {
  const years = new Set<number>()
  for (const m of meetings) {
    const y = yearOf(m.date, tz)
    if (y !== null) years.add(y)
  }
  return [...years].sort((a, b) => b - a)
}

/** Totals over meetings already narrowed to one year. `exclude` leaves addresses out of people. */
export function meetingTotals(
  meetings: RecapMeeting[],
  tz: string,
  opts: { exclude?: (email: string) => boolean } = {},
): MeetingTotals {
  const people = new Set<string>()
  const companies = new Map<string, number>()
  const byMonth = Array.from({ length: 12 }, () => 0)
  const byWeekday = Array.from({ length: 7 }, () => 0)
  let minutes = 0
  for (const m of meetings) {
    if (m.durationMin !== null && Number.isFinite(m.durationMin) && m.durationMin > 0) {
      minutes += m.durationMin
    }
    for (const a of m.attendees) {
      const parsed = parseAttendee(a)
      if (parsed && !opts.exclude?.(parsed.email)) people.add(parsed.email)
    }
    for (const c of new Set(m.companies.map((d) => d.toLowerCase()))) {
      companies.set(c, (companies.get(c) ?? 0) + 1)
    }
    const local = zonedLocal(m.date, tz)
    if (local) {
      byMonth[local.month - 1] = (byMonth[local.month - 1] ?? 0) + 1
      byWeekday[local.weekday] = (byWeekday[local.weekday] ?? 0) + 1
    }
  }
  return {
    meetings: meetings.length,
    minutes: Math.round(minutes),
    people: people.size,
    companies: companies.size,
    topCompanies: [...companies.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([domain, n]) => ({ domain, meetings: n })),
    busiestMonth: busiest(byMonth, (i) => ({ month: i + 1 })),
    busiestWeekday: busiest(byWeekday, (i) => ({ weekday: i })),
    byMonth,
  }
}

function busiest<T>(counts: number[], label: (i: number) => T): (T & { meetings: number }) | null {
  let best = -1
  counts.forEach((n, i) => {
    if (n > 0 && (best < 0 || n > (counts[best] ?? 0))) best = i
  })
  return best < 0 ? null : { ...label(best), meetings: counts[best] ?? 0 }
}

/** A member's year: totals plus who they met most, the longest meeting and the first one. */
export function personalMeetingStats(
  meetings: RecapMeeting[],
  tz: string,
  /** The member's addresses (all of them: docs/PLAN-member-addresses.md). */
  me: string | readonly string[],
): PersonalMeetingStats {
  const mine = new Set((typeof me === 'string' ? [me] : me).map((e) => e.trim().toLowerCase()))
  const totals = meetingTotals(meetings, tz, { exclude: (e) => mine.has(e) })
  const people = new Map<string, PersonCount>()
  for (const m of meetings) {
    const once = new Map<string, string>()
    for (const a of m.attendees) {
      const parsed = parseAttendee(a)
      if (!parsed || mine.has(parsed.email)) continue
      // A real name beats a bare address for the same person.
      if (!once.has(parsed.email) || once.get(parsed.email) === parsed.email) {
        once.set(parsed.email, parsed.name)
      }
    }
    for (const [email, name] of once) {
      const was = people.get(email)
      people.set(email, {
        email,
        name: was && was.name !== email ? was.name : name,
        meetings: (was?.meetings ?? 0) + 1,
      })
    }
  }
  let longest: RecapMeeting | null = null
  for (const m of meetings) {
    if (m.durationMin === null || !(m.durationMin > 0)) continue
    if (!longest || m.durationMin > (longest.durationMin ?? 0)) longest = m
  }
  return {
    ...totals,
    topPeople: [...people.values()]
      .sort((a, b) => b.meetings - a.meetings || a.name.localeCompare(b.name))
      .slice(0, 3)
      // A card may be shared: a bare address shows as the part before "@".
      .map((p) => (p.name === p.email ? { ...p, name: p.email.split('@')[0] ?? p.email } : p)),
    longest: longest ? ref(longest) : null,
    first: meetings[0] ? ref(meetings[0]) : null,
  }
}

function ref(m: RecapMeeting): MeetingRef {
  return { space: m.space, path: m.path, title: m.title, date: m.date, minutes: m.durationMin }
}

/** Whether an ISO instant falls in `year` in `tz`. */
export function inYear(iso: string | null | undefined, year: number, tz: string): boolean {
  return typeof iso === 'string' && yearOf(iso, tz) === year
}

/** The UTC instant to read history from so nothing of `year` in any zone is missed. */
export function yearStartUtc(year: number): string {
  return new Date(Date.UTC(year - 1, 11, 31)).toISOString()
}

/** Quote candidates (R4): the member's own lines of 6–40 words, at most `max`, spread evenly. */
export function quoteCandidates<T extends { text: string }>(lines: T[], max = 300): T[] {
  const ok = lines.filter((l) => {
    const words = l.text.trim().split(/\s+/).filter(Boolean).length
    return words >= 6 && words <= 40
  })
  if (ok.length <= max) return ok
  const step = ok.length / max
  return Array.from({ length: max }, (_, i) => ok[Math.floor(i * step)] as T)
}
