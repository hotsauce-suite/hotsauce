// People (ARCHITECTURE §17): shared profiles and permission-scoped activity. A person is an email seen in the
// attendees of a meeting note or a calendar event, or a task's assignee; a company is an email
// domain. Everything is worked out per request from the index, the calendar cache and the task
// list, and only from what the member can read, so someone who appears only in a teammate's
// personal notes doesn't exist for them. Shared details live with the About note in a
// team file `people/<email>.md`.

import {
  FrontmatterError,
  PERSONAL_MAIL_DOMAINS,
  parseFrontmatter,
  patchFrontmatter,
} from '@hotsauce/format'
import { stringify as toYaml } from 'yaml'
import { z } from 'zod'
import { homeEmail, isMemberEmail, isTeamOnly, type Principal } from '../auth/index.js'
import { RateLimiter } from '../dictation/rate-limit.js'
import { HotsauceError } from '../errors.js'
import type { HeadFileCache } from '../git/head-file-cache.js'
import { formatCommitMessage, type GitStore, withVia } from '../git/index.js'
import type { Index } from '../index/index.js'
import { openActionItems } from '../meetings/action-items.js'
import type { GoogleGrantSource } from '../meetings/calendar/google.js'
import type { CalendarEvent, CalendarSource } from '../meetings/calendar/types.js'
import { attendeeEmail, strings } from '../meetings/list.js'
import type { LLM } from '../meetings/llm/types.js'
import { meetingRows } from '../meetings/rows.js'
import type { Space, SpaceService } from '../spaces/index.js'
import { TEAM_SPACE } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'
import type { Tasks, TaskView } from '../tasks/index.js'
import { Enrichment, type Finding } from './enrichment.js'
import { bestLabel, suggestName } from './names.js'
import { factsFromAbout, filters, interpret, sentContacts } from './network.js'
import {
  decisionsOf,
  linkedInFor,
  matchPrepMeetings,
  prepLine,
  prepSummary,
  usefulPrepLine,
} from './prep.js'
import type { MeetingResearch } from './research.js'

const trackingPath = '.hearth/people-tracking.json'
const day = z.string().date()
export const Tracking = z.object({
  contacts: z
    .array(
      z.object({
        email: z.string().min(1).max(254),
        cadence: z.enum(['weekly', 'monthly', 'quarterly', 'yearly']),
        anchor: day,
        snooze: day.nullable(),
      }),
    )
    .max(1000),
  searches: z
    .array(
      z.object({
        id: z.string().uuid(),
        name: z.string().trim().min(1).max(100),
        question: z.string().max(300),
        filters: filters.extend({
          words: z
            .array(z.string().min(1).max(300))
            .max(150)
            .refine((words) => words.join(' ').length <= 650),
        }),
        repeat: z.enum(['off', 'daily', 'weekly', 'monthly']),
        reviewed: day.nullable(),
      }),
    )
    .max(50),
})
export const TrackingUpdate = Tracking.extend({ blobOid: z.string().min(1).max(64).nullable() })

const DAY_MS = 86_400_000
/** Max UTC offset ahead of UTC (+14h) so date-only YYYY-MM-DD notes from "today" aren't treated as future. */
const MAX_TZ_AHEAD_MS = 14 * 3_600_000
/** How far ahead the calendar is read for a person's next meeting. */
const NEXT_DAYS = 60
/** The longest About note, in characters. */
export const MAX_ABOUT = 20_000
/** Most people a list returns. */
export const MAX_PEOPLE = 1000
const MAX_HISTORY = 200

/** Mail providers whose domain says nothing about where someone works. */
export { PERSONAL_MAIL_DOMAINS }

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/
const CREATE_EMAIL =
  /^[a-z0-9_+.'-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

const singleLine = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((value) => !hasControlChar(value), 'must be a single line')

export interface MeetingRef {
  space: string
  path: string
  title: string
  date: string
  decisions?: string[]
}

export const Profile = z.object({
  name: singleLine(120),
  role: singleLine(120),
  organization: singleLine(120),
  owner: singleLine(120),
  tags: z
    .array(singleLine(40).pipe(z.string().min(1)))
    .max(12)
    .transform((tags) => [...new Set(tags)]),
  location: singleLine(120),
  phone: singleLine(60).optional(),
  linkedIn: z
    .string()
    .trim()
    .max(300)
    .regex(/^$|^https:\/\/(?:www\.)?linkedin\.com\/in\/[a-z0-9_%.-]+\/?$/i),
  introducedBy: singleLine(120),
})
type Details = z.infer<typeof Profile>

/** Profiles saved before the single-line rule may hold tabs or line breaks: read them as spaces. */
function flatten(value: unknown): unknown {
  if (typeof value === 'string') {
    let out = ''
    for (const ch of value) {
      const code = ch.charCodeAt(0)
      const control = code < 0x20 || code === 0x7f
      if (!control) out += ch
      else if (!out.endsWith(' ')) out += ' '
    }
    return out
  }
  if (Array.isArray(value)) return value.map(flatten)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, flatten(v)]))
  }
  return value
}

export interface PersonSummary {
  research?: Finding
  inferred?: ReturnType<typeof factsFromAbout>
  domainCompany?: string
  inferredName?: string
  profile?: Details
  email: string
  /** From calendar display names or a note's `Name <email>`; null when nobody named them. */
  name: string | null
  /** The email's domain, or null for personal mail (gmail.com and similar). */
  company: string | null
  /** One of the organization's own domains, or a member. */
  team: boolean
  /** Meeting notes they attended that the member can read. */
  meetings: number
  lastPast?: string | null
  last: MeetingRef | null
  /** Their next event on the member's calendar. */
  next: { title: string; start: string } | null
}

export interface PersonView extends PersonSummary {
  aboutLinkedIn: string | null
  inferred: ReturnType<typeof factsFromAbout>
  suggestions: MeetingPrep['actionItems']
  /** Readable meeting notes they attended, newest first. */
  history: MeetingRef[]
  /** Open tasks assigned to them. */
  tasks: TaskView[]
  /** The team's About note; blobOid is null until someone writes one. */
  about: { text: string; blobOid: string | null }
  /**
   * Whether the member may write About: only for someone the whole team can already see (a team
   * meeting, a team task, a member), since the note is a team file.
   */
  canEditAbout: boolean
}

export interface CompanyView {
  domain: string
  team: boolean
  people: PersonSummary[]
  meetings: MeetingRef[]
}

/** Earlier meetings a prep card shows, open tasks, action items and docs (PLAN-meeting-prep). */
export const PREP_MEETINGS = 3
export const PREP_TASKS = 8
export const PREP_ACTION_ITEMS = 6
export const PREP_DOCS = 3
/** Attendees whose names are looked for in docs and task titles: a big all-hands stops here. */
export const PREP_PEOPLE = 25

/** Meeting prep for one calendar event (docs/PLAN-meeting-prep.md R1–R6). */
export interface MeetingPrep {
  event: { id: string; title: string; start: string }
  /** Earlier notes with these people, newest first: the same series first, then shared people. */
  meetings: Array<
    MeetingRef & {
      /** From the note's Decisions section; empty when it has none. */
      decisions: string[]
      /** The first line worth reading, for a note with no decisions. */
      line: string
      sameSeries: boolean
    }
  >
  /** Open tasks assigned to someone in the meeting, and the member's own from those notes. */
  tasks: Array<Pick<TaskView, 'space' | 'id' | 'title' | 'assignee' | 'due' | 'mine'>>
  /** Unticked `- [ ]` items still in those notes. */
  actionItems: Array<{ space: string; path: string; title: string; text: string }>
  /** Docs that name someone in the meeting. */
  docs: Array<{ space: string; path: string; title: string }>
  /** Attendees from outside the organization. */
  guests: Array<{
    email: string
    name: string | null
    company: string | null
    linkedIn: ReturnType<typeof linkedInFor>
    meetings: number
    last: MeetingRef | null
    /** The first line of their About note in People. */
    about: string
  }>
  /** The prep in one line, for reminders and the Mac app; empty when there's nothing to say. */
  line: string
}

export interface PeopleDeps {
  profileResearch?: () => MeetingResearch | null
  memberNames?: () => { email: string; name: string }[]
  googleGrant?: GoogleGrantSource | null
  networkAI?: { llm: LLM; model: string } | null
  index: Pick<Index, 'listFiles' | 'listPaths' | 'bodyAt' | 'search' | 'changeCount'> &
    Partial<Pick<Index, 'bodies'>>
  spaces: Pick<SpaceService, 'visibleSpaces' | 'canAccess'>
  tasks: Pick<Tasks, 'list' | 'people'>
  calendar: CalendarSource
  git: Pick<GitStore, 'commit' | 'readFile'> & Partial<Pick<GitStore, 'readTextFiles'>>
  /** Keeps the member's research file between changes, so lists and pages read no git for it. */
  cache?: HeadFileCache
  syncer: Pick<Syncer, 'afterHeadChanged'>
  /** The organization's email domains (`ALLOWED_EMAIL_DOMAINS`). */
  internalDomains: readonly string[]
  now?: () => Date
}

interface Acc {
  profile?: Details
  inferred?: ReturnType<typeof factsFromAbout>
  email: string
  calendarName: string | null
  noteName: string | null
  memberName: string | null
  /** Seen somewhere the whole team can read: a team meeting note, a team task, or a member. */
  teamVisible: boolean
  history: MeetingRef[]
  next: { title: string; start: string } | null
}

interface Gathered {
  spaces: Space[]
  byEmail: Map<string, Acc>
  members: Set<string>
  domainCompanies: Map<string, string | null>
  openTasks: TaskView[]
}

/** A person's About file in the team space. */
export function aboutPath(email: string): string {
  return `people/${email}.md`
}

/** The email lowercased, or bad_request when it isn't one. */
export function normalizeEmail(email: string): string {
  const e = email.trim().toLowerCase()
  if (!EMAIL.test(e) || e.length > 254 || e.includes('/') || hasControlChar(e)) {
    throw new HotsauceError('bad_request', `"${email}" isn't an email address`)
  }
  return e
}

function domainOf(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1)
}

/** Today's date (`YYYY-MM-DD`) in `zone`, or undefined when the runtime doesn't know the zone. */
function dayIn(now: number, zone: string): string | undefined {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(now))
  } catch {
    return undefined
  }
}

function isPastOrToday(date: string, now: number, today?: string): boolean {
  const parsed = Date.parse(date)
  if (Number.isNaN(parsed)) return false
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return parsed <= now
  // Date-only notes (`YYYY-MM-DD`) have no time zone: compare with the member's own day when we know
  // it, else allow up to UTC+14 so "today" counts everywhere.
  return today ? date <= today : parsed <= now + MAX_TZ_AHEAD_MS
}

/** `Name <email>` → Name; a bare email has none. */
function labelName(attendee: string): string | null {
  const m = /^\s*(.*?)\s*<[^<>]*>\s*$/.exec(attendee)
  const name = m?.[1]?.replace(/^"|"$/g, '').trim()
  return name ? name : null
}

function byNewest(a: MeetingRef, b: MeetingRef): number {
  return (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0) || a.path.localeCompare(b.path)
}

type GmailSyncResult = Omit<Awaited<ReturnType<typeof sentContacts>>, 'contacts'> & {
  contacts: Array<Awaited<ReturnType<typeof sentContacts>>['contacts'][number] & { team: boolean }>
}

export class People {
  readonly #deps: PeopleDeps
  readonly #now: () => Date
  readonly #ours: Set<string>
  readonly #gmailLimiter = new RateLimiter(6, 60_000)
  readonly #interpretLimiter = new RateLimiter(20, 60_000)
  readonly #gmailInFlight = new Map<string, Promise<GmailSyncResult>>()

  readonly enrichment: Enrichment
  constructor(deps: PeopleDeps) {
    this.enrichment = new Enrichment(deps, deps.profileResearch ?? (() => null))
    this.#deps = deps
    this.#now = deps.now ?? (() => new Date())
    this.#ours = new Set(deps.internalDomains.map((d) => d.toLowerCase()))
  }

  async tracking(principal: Principal, update?: z.infer<typeof TrackingUpdate>) {
    const space = (await this.#deps.spaces.visibleSpaces(principal)).find(
      (s) => s.kind === 'personal',
    )?.name
    if (!space) throw new HotsauceError('forbidden', 'Tracking needs a personal space')
    const path = trackingPath
    if (update) {
      const value = Tracking.parse(update)
      const result = await this.#deps.git.commit(space, {
        author: { name: principal.name, email: principal.email },
        message: formatCommitMessage({
          app: 'people',
          verb: 'edit',
          title: 'Private reminders and searches',
        }),
        changes: [{ path, content: JSON.stringify(value, null, 2) + '\n' }],
        unchanged: { path, blobOid: update.blobOid },
      })
      await this.#deps.syncer.afterHeadChanged(space)
      if (result.status === 'conflict')
        throw new HotsauceError('conflict', 'Reminders changed. Reload before editing.')
      return { ...value, blobOid: result.blobOid }
    }
    try {
      const file = await this.#deps.git.readFile(space, path)
      return { ...Tracking.parse(JSON.parse(file.content)), blobOid: file.blobOid }
    } catch (error) {
      if (error instanceof HotsauceError && error.code === 'not_found')
        return { contacts: [], searches: [], blobOid: null }
      throw error
    }
  }

  gmail(principal: Principal): Promise<GmailSyncResult> {
    const running = this.#gmailInFlight.get(principal.userId)
    if (running) return running
    if (!this.#gmailLimiter.take(principal.userId)) {
      throw new HotsauceError('rate_limited', 'Too many Gmail syncs. Try again in a minute.')
    }
    const work = sentContacts(principal, this.#deps.googleGrant ?? null)
      .then((res) => ({
        ...res,
        contacts: res.contacts.map((c) => ({
          ...c,
          team: this.#ours.has(domainOf(c.email)),
        })),
      }))
      .finally(() => {
        this.#gmailInFlight.delete(principal.userId)
      })
    this.#gmailInFlight.set(principal.userId, work)
    return work
  }

  interpret(question: string, principal?: Principal) {
    if (principal && !this.#interpretLimiter.take(principal.userId)) {
      throw new HotsauceError('rate_limited', 'Too many searches. Try again in a minute.')
    }
    return interpret(question, this.#deps.networkAI ?? undefined)
  }

  /** `zone` is the member's IANA time zone, which their browser reports; it decides date-only days. */
  async network(principal: Principal, zone?: string) {
    const g = await this.#gather(principal)
    const now = this.#now().getTime()
    // A zone this server doesn't know (a browser saying "Etc/Unknown") falls back to the old rule.
    const today = zone === undefined ? undefined : dayIn(now, zone)
    const isTeam = (email: string) => this.#ours.has(domainOf(email)) || g.members.has(email)
    const membersByMeeting = new Map<MeetingRef, string[]>()
    for (const a of g.byEmail.values()) {
      if (!isTeam(a.email)) continue
      for (const ref of a.history) {
        if (!isPastOrToday(ref.date, now, today)) continue
        const participants = membersByMeeting.get(ref) ?? []
        const label = a.memberName || a.calendarName || a.noteName || a.email
        if (participants.length < 3) participants.push(label)
        membersByMeeting.set(ref, participants)
      }
    }
    const ranked = [...g.byEmail.values()]
      .map((a) => ({ a, history: a.history.filter((m) => isPastOrToday(m.date, now, today)) }))
      .sort(
        (x, y) =>
          (Date.parse(y.history[0]?.date ?? '') || 0) -
            (Date.parse(x.history[0]?.date ?? '') || 0) || x.a.email.localeCompare(y.a.email),
      )
    const contacts = ranked.slice(0, MAX_PEOPLE).map(({ a, history }) => {
      const intro = !isTeam(a.email) && history.find((m) => membersByMeeting.has(m))
      return {
        ...this.#summary(a, g, today),
        meetings: history.length,
        recent: history.filter((m) => Date.parse(m.date) >= now - 90 * DAY_MS).length,
        latest: history[0] ?? null,
        shared: intro ? { meeting: intro, names: membersByMeeting.get(intro) ?? [] } : null,
        topics: history.slice(0, 5).map((m) => m.title.slice(0, 120)),
      }
    })
    await this.enrichment.attach(principal, contacts)
    return { contacts, limited: ranked.length > MAX_PEOPLE }
  }

  /** Everyone the member can see, most recent meeting first; `q` matches name, email or company. */
  async list(
    principal: Principal,
    opts: { q?: string | undefined } = {},
  ): Promise<PersonSummary[]> {
    const g = await this.#gather(principal)
    const q = opts.q?.trim().toLowerCase()
    const summaries = [...g.byEmail.values()].map((a) => this.#summary(a, g))
    await this.enrichment.attach(principal, summaries)
    return summaries
      .filter(
        (p) =>
          !q ||
          p.domainCompany?.toLowerCase().includes(q) ||
          p.email.includes(q) ||
          Object.values(p.inferred ?? {}).some((v) => v?.toLowerCase().includes(q)) ||
          Object.values(p.research?.facts ?? {}).some((v) => v?.value.toLowerCase().includes(q)) ||
          p.inferredName?.toLowerCase().includes(q) ||
          (p.name?.toLowerCase().includes(q) ?? false) ||
          (p.company?.includes(q) ?? false) ||
          (p.profile &&
            [
              p.profile.role,
              p.profile.organization,
              p.profile.owner,
              p.profile.location,
              ...p.profile.tags,
            ].some((value) => value.toLowerCase().includes(q))),
      )
      .sort(
        (a, b) =>
          (b.last ? Date.parse(b.last.date) || 0 : -1) -
            (a.last ? Date.parse(a.last.date) || 0 : -1) ||
          b.meetings - a.meetings ||
          a.email.localeCompare(b.email),
      )
      .slice(0, MAX_PEOPLE)
  }

  /** Everyone the member can see who has a name, for links to them (docs/PLAN-double-bracket-links.md). */
  async names(
    principal: Principal,
  ): Promise<Array<{ email: string; name: string; last: string | null }>> {
    const g = await this.#gather(principal)
    return [...g.byEmail.values()].flatMap((a) => {
      const { name, last } = this.#summary(a, g)
      return name ? [{ email: a.email, name, last: last?.date ?? null }] : []
    })
  }

  async get(principal: Principal, email: string): Promise<PersonView> {
    const e = normalizeEmail(email)
    const g = await this.#gather(principal)
    const acc = g.byEmail.get(e)
    if (!acc) throw new HotsauceError('not_found', `No one called ${e} in what you can read`)
    const history = acc.history.slice(0, MAX_HISTORY)
    const suggestions: MeetingPrep['actionItems'] = []
    for (const meeting of history.slice(0, PREP_MEETINGS)) {
      const { space, path, title } = meeting
      const body = this.#deps.index.bodyAt(space, path)?.body ?? ''
      const decisions = decisionsOf(body)
      if (decisions.length) meeting.decisions = decisions
      for (const item of openActionItems(body)) {
        if (suggestions.length >= PREP_ACTION_ITEMS) break
        if (!suggestions.some((i) => i.path === path && i.space === space && i.text === item.text))
          suggestions.push({ space, path, title, text: item.text })
      }
    }
    const about = this.#about(e, g.spaces)
    const linked = linkedInFor(null, about.text)
    const summary = this.#summary(acc, g)
    await this.enrichment.attach(principal, [summary])
    return {
      ...summary,
      aboutLinkedIn: linked?.profile ?? null,
      inferred: factsFromAbout(about.text),
      suggestions,
      history,
      tasks: g.openTasks.filter((t) => t.assignee === e),
      about,
      canEditAbout: acc.teamVisible,
    }
  }

  async company(principal: Principal, domain: string): Promise<CompanyView> {
    const d = domain.trim().toLowerCase()
    const g = await this.#gather(principal)
    const accs = [...g.byEmail.values()].filter((a) => domainOf(a.email) === d)
    const people = accs.map((a) => this.#summary(a, g)).filter((p) => p.company === d)
    if (people.length === 0)
      throw new HotsauceError('not_found', `No company ${d} in what you can read`)
    const seen = new Set<string>()
    const meetings: MeetingRef[] = []
    for (const a of accs) {
      for (const m of a.history) {
        const key = `${m.space}\n${m.path}`
        if (!seen.has(key)) {
          seen.add(key)
          meetings.push(m)
        }
      }
    }
    return {
      domain: d,
      team: this.#ours.has(d),
      people: people.sort((a, b) => b.meetings - a.meetings || a.email.localeCompare(b.email)),
      meetings: meetings.sort(byNewest).slice(0, MAX_HISTORY),
    }
  }

  /**
   * Prep for one event (PLAN-meeting-prep R1–R6), only from what the member can read: earlier
   * notes with these people and what they decided, open tasks and action items with them, docs
   * that name them, and a line on each outside guest. No model call.
   */
  async prep(principal: Principal, event: CalendarEvent): Promise<MeetingPrep> {
    const { index } = this.#deps
    const g = await this.#gather(principal)
    const others = [
      ...new Set(
        event.attendees
          .map((a) => a.email.trim().toLowerCase())
          .filter((e) => e && !isMemberEmail(principal, e)),
      ),
    ]
    const canonicalOthers = [...new Set(others.map(homeEmail).filter(Boolean))]
    const people = new Set(others)
    const canonicalMembers = new Set([...g.members].map(homeEmail))
    const isTeam = (email: string) => {
      const canonical = homeEmail(email)
      return (
        isMemberEmail(principal, email) ||
        isMemberEmail(principal, canonical) ||
        this.#ours.has(domainOf(email)) ||
        this.#ours.has(domainOf(canonical)) ||
        canonicalMembers.has(canonical)
      )
    }
    const notes: Array<
      MeetingRef & {
        time: number
        attendees: string[]
        eventId: string | null
        seriesId: string | null
        personal: boolean
      }
    > = []
    for (const s of g.spaces) {
      for (const file of meetingRows(index, s.name).meetings) {
        const fm = file.frontmatter
        if (fm?.type !== 'meeting') continue
        const date = typeof fm.date === 'string' ? fm.date : ''
        const time = Date.parse(date)
        if (Number.isNaN(time)) continue
        notes.push({
          space: s.name,
          path: file.path,
          title: file.title,
          date,
          time,
          attendees: strings(fm.attendees)
            .map((a) => homeEmail(attendeeEmail(a)))
            .filter(Boolean),
          eventId: typeof fm.calendar_event_id === 'string' ? fm.calendar_event_id : null,
          seriesId: typeof fm.calendar_series_id === 'string' ? fm.calendar_series_id : null,
          personal: s.kind === 'personal',
        })
      }
    }
    const { candidates, metBefore } = matchPrepMeetings(
      {
        id: event.id,
        title: event.title,
        start: event.start,
        seriesId: event.seriesId,
        others: canonicalOthers,
      },
      notes,
      isTeam,
    )
    // Keep series matches first. Only useful notes consume a slot or hide another copy.
    const seen = new Set<string>()
    const meetings: MeetingPrep['meetings'] = []
    const actionItems: MeetingPrep['actionItems'] = []
    for (const m of candidates) {
      if (meetings.length === PREP_MEETINGS) break
      const key = m.eventId ? `event\n${m.eventId}` : `${m.date}\n${m.title}`
      if (seen.has(key)) continue
      const body = index.bodyAt(m.space, m.path)?.body ?? ''
      const decisions = decisionsOf(body)
      const summary = prepLine(body)
      const line = usefulPrepLine(summary) ? summary : ''
      const items = openActionItems(body)
      if (!decisions.length && !line && !items.length) continue
      seen.add(key)
      meetings.push({
        space: m.space,
        path: m.path,
        title: m.title,
        date: m.date,
        decisions,
        line,
        sameSeries: m.series,
      })
      for (const item of items) {
        if (actionItems.length < PREP_ACTION_ITEMS)
          actionItems.push({ space: m.space, path: m.path, title: m.title, text: item.text })
      }
    }

    const fromNotes = new Set(meetings.map((m) => `${m.space}\n${m.path}`))
    // Tasks go only to members, so a guest's show as the member's own tasks that name them.
    const firstNames = others
      .slice(0, PREP_PEOPLE)
      .map((e) => {
        const a = g.byEmail.get(e)
        const name =
          (a ? this.#summary(a, g).name : null) ??
          event.attendees.find((x) => x.email.toLowerCase() === e)?.name
        return name?.trim().split(/\s+/)[0] ?? ''
      })
      .filter((n) => n.length >= 3)
      .map(
        (n) =>
          new RegExp(`(^|[^\\p{L}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'iu'),
      )
    const tasks = g.openTasks
      .filter(
        (t) =>
          (t.assignee !== null && people.has(t.assignee.toLowerCase())) ||
          (t.mine &&
            t.source?.kind === 'meeting' &&
            fromNotes.has(`${t.source.space ?? ''}\n${t.source.path ?? ''}`)) ||
          (t.mine && firstNames.some((re) => re.test(t.title))),
      )
      .slice(0, PREP_TASKS)
      .map(({ space, id, title, assignee, due, mine }) => ({
        space,
        id,
        title,
        assignee,
        due,
        mine,
      }))

    // Docs naming someone by their full name; a bare first name would match too much.
    const names = others
      .slice(0, PREP_PEOPLE)
      .map((e) => g.byEmail.get(e))
      .map((a) => (a ? this.#summary(a, g).name : null))
      .filter((n): n is string => !!n && /\S\s+\S/.test(n))
    const docs: MeetingPrep['docs'] = []
    const spaceNames = g.spaces.map((s) => s.name)
    for (const name of names) {
      if (docs.length >= PREP_DOCS) break
      for (const hit of index.search(`"${name.replace(/"/g, '')}"`, {
        spaces: spaceNames,
        kinds: ['docs'],
        limit: PREP_DOCS,
      })) {
        if (
          docs.length < PREP_DOCS &&
          !docs.some((d) => d.space === hit.space && d.path === hit.path)
        )
          docs.push({ space: hit.space, path: hit.path, title: hit.title })
      }
    }

    const guests: MeetingPrep['guests'] = []
    for (const email of others) {
      const a = g.byEmail.get(email)
      const summary = a ? this.#summary(a, g) : null
      const domain = domainOf(email)
      if (summary?.team || this.#ours.has(domain) || g.members.has(email)) continue
      const named = event.attendees.find((x) => x.email.toLowerCase() === email)?.name?.trim()
      const name = summary?.name ?? named ?? null
      const about = this.#about(email, g.spaces).text
      guests.push({
        email,
        name,
        linkedIn: summary?.profile?.linkedIn
          ? { profile: summary.profile.linkedIn }
          : linkedInFor(name, about),
        company: PERSONAL_MAIL_DOMAINS.has(domain) ? null : domain,
        meetings: summary?.meetings ?? 0,
        last: summary?.last ?? null,
        about: prepLine(about),
      })
    }

    const last = meetings[0] ?? null
    return {
      event: { id: event.id, title: event.title, start: event.start },
      meetings,
      tasks,
      actionItems,
      docs,
      guests,
      line: prepSummary({
        last,
        open: tasks.length + actionItems.length,
        firstMeeting: others.length > 0 && !metBefore,
      }),
    }
  }

  /**
   * Writes the About note, `blobOid` being the version the member edited (null: there was none).
   * Refuses (conflict) if it changed meanwhile, and (not_found) for anyone they can't see.
   */
  async saveAbout(
    principal: Principal,
    email: string,
    input:
      | { text: string; blobOid: string | null }
      | { profile: Details; blobOid: string | null; create: boolean },
    via?: string,
  ): Promise<{ blobOid: string }> {
    const e = normalizeEmail(email)
    if (!this.#deps.spaces.canAccess(principal, TEAM_SPACE)) {
      throw new HotsauceError('forbidden', `You don't have access to the space "${TEAM_SPACE}"`)
    }
    const g = await this.#gather(principal)
    const acc = g.byEmail.get(e)
    const creating = 'profile' in input && input.create
    if (creating && (!CREATE_EMAIL.test(e) || e.length > 240))
      throw new HotsauceError('bad_request', 'Enter a valid contact email.')
    if (creating && (input.blobOid !== null || isMemberEmail(principal, e)))
      throw new HotsauceError('bad_request', 'Choose another contact.')
    if (!acc && !creating)
      throw new HotsauceError('not_found', `No one called ${e} in what you can read`)
    // A team file about someone only you can see would tell the team they exist.
    if (!creating && !acc?.teamVisible) {
      throw new HotsauceError(
        'forbidden',
        `${e} is only in your own meetings, so they can't have a team note yet`,
      )
    }
    const path = aboutPath(e)
    const profile = 'profile' in input ? input.profile : acc?.profile
    const existing = this.#about(e, g.spaces)
    if (existing.blobOid !== input.blobOid)
      throw new HotsauceError('conflict', 'Contact changed. Open the latest profile and try again.')
    let existingRaw: string | null = null
    if (input.blobOid !== null) {
      try {
        const raw = await this.#deps.git.readFile(TEAM_SPACE, path)
        if (raw.blobOid !== input.blobOid) {
          throw new HotsauceError(
            'conflict',
            'Contact changed. Open the latest profile and try again.',
          )
        }
        existingRaw = raw.content
      } catch (err) {
        if (err instanceof HotsauceError && err.code === 'not_found') {
          throw new HotsauceError(
            'conflict',
            'Contact changed. Open the latest profile and try again.',
          )
        }
        throw err
      }
    }
    const text = ('text' in input ? input.text : existing.text)
      .replace(/\r\n?/g, '\n')
      .replace(/\s+$/, '')
    const owned = {
      ...(profile ? { profile } : {}),
      email: e,
      updated: this.#now()
        .toISOString()
        .replace(/\.\d{3}Z$/, 'Z'),
      updated_by: principal.email.toLowerCase(),
    }
    let content: string
    if (existingRaw !== null && parseFrontmatter(existingRaw).yamlText !== null) {
      // Only the keys Hotsauce owns change; every other line keeps its exact text (CLAUDE.md:
      // never reformat what Hotsauce didn't write). Frontmatter that can't be patched is refused.
      let patched: string
      try {
        patched = patchFrontmatter(existingRaw, owned)
      } catch (err) {
        if (err instanceof FrontmatterError) {
          throw new HotsauceError(
            'bad_request',
            `The file about ${e} has frontmatter Hotsauce can't change safely (${err.message}). Fix it in Docs and try again.`,
          )
        }
        throw err
      }
      if ('text' in input) {
        const body = parseFrontmatter(patched).body
        content = `${patched.slice(0, patched.length - body.length)}\n${text}\n`
      } else {
        // Profile-only save: the body is left exactly as written.
        content = patched
      }
    } else {
      content = `---\n${toYaml(owned)}---\n\n${text}\n`
    }
    const name =
      profile?.name || (!('profile' in input) && acc ? (acc.noteName ?? acc.memberName) : null) || e
    const message = withVia(
      formatCommitMessage({
        app: 'people',
        verb: 'edit',
        title: name.replace(/"/g, "'"),
      }),
      via,
    )
    const result = await this.#deps.git.commit(TEAM_SPACE, {
      changes: [{ path, content }],
      author: { name: principal.name, email: principal.email },
      message,
      // Null: create only, checked under the space lock, so two first saves can't both land.
      unchanged: { path, blobOid: input.blobOid },
    })
    await this.#deps.syncer.afterHeadChanged(TEAM_SPACE)
    if (result.status === 'conflict') {
      throw new HotsauceError('conflict', `Someone changed the About for ${e} meanwhile`)
    }
    return { blobOid: result.blobOid }
  }

  /**
   * Batch-imports contacts (e.g. from Google Contacts) into Team People (`people/<email>.md`).
   * Creates new contacts and fills ONLY missing fields on existing ones (saved fields always win).
   */
  async importContacts(
    principal: Principal,
    contacts: ReadonlyArray<{
      email: string
      name?: string | undefined
      role?: string | undefined
      organization?: string | undefined
      location?: string | undefined
      phone?: string | undefined
      linkedIn?: string | undefined
      notes?: string | undefined
      labels?: string[] | undefined
    }>,
    via?: string,
  ): Promise<{ created: number; updated: number; skipped: number }> {
    if (!this.#deps.spaces.canAccess(principal, TEAM_SPACE)) {
      throw new HotsauceError('forbidden', `You don't have access to the space "${TEAM_SPACE}"`)
    }
    const changes: Array<{ path: string; content: string }> = []
    let created = 0
    let updated = 0
    let skipped = 0
    const seen = new Set<string>()
    const nowIso = this.#now()
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z')
    const updatedBy = principal.email.toLowerCase()

    const candidates: Array<{ email: string; path: string; incoming: (typeof contacts)[number] }> =
      []
    for (const incoming of contacts) {
      let e: string
      try {
        e = normalizeEmail(incoming.email)
      } catch {
        skipped++
        continue
      }
      if (!CREATE_EMAIL.test(e) || e.length > 240 || isMemberEmail(principal, e) || seen.has(e)) {
        skipped++
        continue
      }
      seen.add(e)
      candidates.push({ email: e, path: aboutPath(e), incoming })
    }

    const existingMap =
      typeof this.#deps.git.readTextFiles === 'function' && candidates.length > 0
        ? await this.#deps.git.readTextFiles(
            TEAM_SPACE,
            candidates.map((c) => c.path),
          )
        : null

    for (const { email: e, path, incoming } of candidates) {
      let existingRaw: string | null = null
      if (existingMap) {
        existingRaw = existingMap.get(path)?.content ?? null
      } else {
        try {
          existingRaw = (await this.#deps.git.readFile(TEAM_SPACE, path)).content
        } catch (err) {
          if (!(err instanceof HotsauceError && err.code === 'not_found')) throw err
        }
      }

      const incomingLabels = [
        ...new Set((incoming.labels ?? []).map((t) => t.trim()).filter(Boolean)),
      ]
        .map((t) => t.slice(0, 40))
        .slice(0, 12)
      const incomingNotes = (incoming.notes ?? '')
        .replace(/\r\n?/g, '\n')
        .trim()
        .slice(0, MAX_ABOUT)

      if (existingRaw === null) {
        const parsed = Profile.safeParse(
          flatten({
            name: incoming.name ?? '',
            role: incoming.role ?? '',
            organization: incoming.organization ?? '',
            location: incoming.location ?? '',
            ...(incoming.phone ? { phone: incoming.phone } : {}),
            owner: '',
            introducedBy: '',
            linkedIn: incoming.linkedIn ?? '',
            tags: incomingLabels,
          }),
        )
        if (!parsed.success) {
          skipped++
          continue
        }
        const owned = {
          profile: parsed.data,
          email: e,
          updated: nowIso,
          updated_by: updatedBy,
        }
        const content = `---\n${toYaml(owned)}---\n\n${incomingNotes ? `${incomingNotes}\n` : ''}`
        changes.push({ path, content })
        created++
        continue
      }

      // Existing team contact: fill ONLY blank fields, merge new tags, never overwrite saved details.
      const fm = parseFrontmatter(existingRaw)
      const existingProfileRaw = fm.data?.profile
      const existingParsed =
        existingProfileRaw !== undefined ? Profile.safeParse(flatten(existingProfileRaw)) : null
      if (existingProfileRaw !== undefined && !existingParsed?.success) {
        skipped++
        continue
      }
      const base: Details = existingParsed?.success
        ? existingParsed.data
        : {
            name: '',
            role: '',
            organization: '',
            owner: '',
            tags: [],
            location: '',
            linkedIn: '',
            introducedBy: '',
          }

      const mergedTags = [...new Set([...base.tags, ...incomingLabels])].slice(0, 12)
      const mergedPhone = base.phone || (incoming.phone ?? '')
      const mergedCandidate = Profile.safeParse(
        flatten({
          name: base.name || (incoming.name ?? ''),
          role: base.role || (incoming.role ?? ''),
          organization: base.organization || (incoming.organization ?? ''),
          owner: base.owner,
          location: base.location || (incoming.location ?? ''),
          ...(mergedPhone ? { phone: mergedPhone } : {}),
          linkedIn: base.linkedIn || (incoming.linkedIn ?? ''),
          introducedBy: base.introducedBy,
          tags: mergedTags,
        }),
      )
      if (!mergedCandidate.success) {
        skipped++
        continue
      }
      const next = mergedCandidate.data
      const profileChanged =
        next.name !== base.name ||
        next.role !== base.role ||
        next.organization !== base.organization ||
        next.location !== base.location ||
        (next.phone ?? '') !== (base.phone ?? '') ||
        next.linkedIn !== base.linkedIn ||
        next.tags.length !== base.tags.length ||
        next.tags.some((t, i) => t !== base.tags[i])

      const existingBody = fm.body.trim()
      const addNotes = !existingBody && incomingNotes.length > 0
      if (!profileChanged && !addNotes) {
        skipped++
        continue
      }

      const owned = {
        profile: next,
        email: e,
        updated: nowIso,
        updated_by: updatedBy,
      }
      let content: string
      if (fm.yamlText !== null) {
        try {
          const patched = patchFrontmatter(existingRaw, owned)
          if (addNotes) {
            const body = parseFrontmatter(patched).body
            content = `${patched.slice(0, patched.length - body.length)}\n${incomingNotes}\n`
          } else {
            content = patched
          }
        } catch {
          skipped++
          continue
        }
      } else {
        const bodyText = existingBody || incomingNotes
        content = `---\n${toYaml(owned)}---\n\n${bodyText ? `${bodyText}\n` : ''}`
      }
      changes.push({ path, content })
      updated++
    }

    if (changes.length > 0) {
      const label =
        changes.length === 1
          ? '1 contact from Google Contacts'
          : `${changes.length} contacts from Google Contacts`
      const message = withVia(
        formatCommitMessage({ app: 'people', verb: 'import', title: label }),
        via,
      )
      await this.#deps.git.commit(TEAM_SPACE, {
        changes,
        author: { name: principal.name, email: principal.email },
        message,
      })
      await this.#deps.syncer.afterHeadChanged(TEAM_SPACE)
    }

    return { created, updated, skipped }
  }

  #about(email: string, spaces: Space[]): PersonView['about'] {
    if (!spaces.some((s) => s.name === TEAM_SPACE)) return { text: '', blobOid: null }
    const path = aboutPath(email)
    const row = this.#deps.index
      .listFiles({ space: TEAM_SPACE, kind: 'person', prefix: path })
      .find((f) => f.path === path)
    if (!row) return { text: '', blobOid: null }
    const body = this.#deps.index.bodyAt(TEAM_SPACE, path)?.body ?? ''
    return { text: body.replace(/^\s*\n/, '').replace(/\s+$/, ''), blobOid: row.blobOid }
  }

  #summary(a: Acc, g: Gathered, today?: string): PersonSummary {
    const domain = domainOf(a.email)
    const team = this.#ours.has(domain) || g.members.has(a.email)
    const name = bestLabel(a.profile?.name) ?? bestLabel(a.calendarName, a.noteName, a.memberName)
    const domainCompany =
      !team &&
      !PERSONAL_MAIL_DOMAINS.has(domain) &&
      !a.profile?.organization &&
      !a.inferred?.organization
        ? g.domainCompanies.get(domain)
        : null
    const inferredName = name ? undefined : suggestName(a.email)
    return {
      email: a.email,
      ...(domainCompany ? { domainCompany } : {}),
      ...(a.inferred ? { inferred: a.inferred } : {}),
      ...(a.profile ? { profile: a.profile } : {}),
      name,
      ...(inferredName ? { inferredName } : {}),
      company: PERSONAL_MAIL_DOMAINS.has(domain) ? null : domain,
      team,
      meetings: a.history.length,
      last: a.history[0] ?? null,
      lastPast:
        a.history.find((m) => isPastOrToday(m.date, this.#now().getTime(), today))?.date ?? null,
      next: a.next,
    }
  }

  async #gather(principal: Principal): Promise<Gathered> {
    const { index, tasks, calendar } = this.#deps
    const spaces = await this.#deps.spaces.visibleSpaces(principal)
    const byEmail = new Map<string, Acc>()
    const acc = (email: string): Acc | null => {
      const e = email.trim().toLowerCase()
      if (isMemberEmail(principal, e) || !EMAIL.test(e)) return null
      let a = byEmail.get(e)
      if (!a) {
        a = {
          email: e,
          calendarName: null,
          noteName: null,
          memberName: null,
          teamVisible: false,
          history: [],
          next: null,
        }
        byEmail.set(e, a)
      }
      return a
    }

    const aboutFiles = new Map<string, string>()
    for (const s of spaces) {
      if (s.name === TEAM_SPACE) {
        for (const file of index.listFiles({ space: s.name, kind: 'person' })) {
          const email = file.frontmatter?.email
          if (typeof email !== 'string' || file.path !== aboutPath(email.trim().toLowerCase()))
            continue
          aboutFiles.set(email.trim().toLowerCase(), file.path)
          const details = Profile.safeParse(flatten(file.frontmatter?.profile))
          if (!details.success) continue

          const person = acc(email)
          if (person) {
            person.profile = details.data
            person.teamVisible = true
          }
        }
      }
      for (const file of meetingRows(index, s.name).meetings) {
        const fm = file.frontmatter
        if (fm?.type !== 'meeting') continue
        const ref: MeetingRef = {
          space: s.name,
          path: file.path,
          title: file.title,
          date: typeof fm.date === 'string' ? fm.date : '',
        }
        const seen = new Set<string>()
        for (const attendee of strings(fm.attendees)) {
          const a = acc(attendeeEmail(attendee))
          if (!a || seen.has(a.email)) continue
          seen.add(a.email)
          a.history.push(ref)
          if (s.kind === 'team') a.teamVisible = true
          a.noteName = bestLabel(a.noteName, labelName(attendee))
        }
      }
    }
    for (const a of byEmail.values()) a.history.sort(byNewest)

    const now = this.#now().getTime()
    // A team-only connection never reads the member's own calendar (ARCHITECTURE §8.5).
    try {
      const events = isTeamOnly(principal)
        ? []
        : await calendar.upcoming(principal, {
            from: new Date(now).toISOString(),
            to: new Date(now + NEXT_DAYS * DAY_MS).toISOString(),
          })
      for (const ev of [...events].sort((x, y) => x.start.localeCompare(y.start))) {
        for (const att of ev.attendees) {
          const a = acc(att.email)
          if (!a) continue
          if (att.name?.trim()) a.calendarName = bestLabel(a.calendarName, att.name)
          if (!a.next && Date.parse(ev.start) >= now) a.next = { title: ev.title, start: ev.start }
        }
      }
    } catch {
      // No calendar (no grant, Google down): people still come from notes and tasks.
    }

    const openTasks = await tasks.list(principal, { status: 'open' }, { spaces })
    for (const t of openTasks) {
      if (
        t.space !== TEAM_SPACE &&
        t.source?.kind === 'manual' &&
        t.source.from === 'people' &&
        t.source.ref
      )
        acc(t.source.ref)
      const a = t.assignee ? acc(t.assignee) : null
      if (a && t.space === TEAM_SPACE) a.teamVisible = true
    }

    const names = new Map(this.#deps.memberNames?.().map((m) => [m.email.toLowerCase(), m.name]))
    const members = new Set<string>()
    for (const m of tasks.people(principal)) {
      members.add(m.email)
      const a = byEmail.get(m.email)
      if (a) {
        a.memberName = names.get(m.email) || m.name
        a.teamVisible = true
      }
    }
    const aboutBodies =
      typeof index.bodies === 'function' && aboutFiles.size > 0
        ? index.bodies(TEAM_SPACE, [...aboutFiles.values()])
        : null
    for (const [email, path] of aboutFiles) {
      const person = byEmail.get(email)
      if (person) {
        const body = aboutBodies
          ? (aboutBodies.get(path) ?? '')
          : (index.bodyAt(TEAM_SPACE, path)?.body ?? '')
        person.inferred = factsFromAbout(body)
      }
    }
    const domainCompanies = new Map<string, string | null>()
    for (const a of byEmail.values()) {
      const org = a.profile?.organization || a.inferred?.organization
      if (!org) continue
      const domain = domainOf(a.email)
      const current = domainCompanies.get(domain)
      if (current === undefined) domainCompanies.set(domain, org)
      else if (current?.toLowerCase() !== org.toLowerCase()) domainCompanies.set(domain, null)
    }
    return { spaces, byEmail, members, openTasks, domainCompanies }
  }
}
