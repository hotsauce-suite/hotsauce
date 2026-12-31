import { parseTranscript, transcriptPathFor } from '@hotsauce/format'
import { parse as fromYaml, stringify as toYaml } from 'yaml'
import { isMemberEmail, memberEmails, type Principal } from '../auth/index.js'
import { isClaudeLimit } from '../claude-errors.js'
import { HotsauceError } from '../errors.js'
import type { ActivityCommit, GitStore } from '../git/index.js'
import { formatCommitMessage } from '../git/index.js'
import { KeyedMutex } from '../git/mutex.js'
import type { Index } from '../index/index.js'
import { matchesAnyPerson } from '../meetings/list.js'
import type { LLM } from '../meetings/llm/types.js'
import type { SpaceService } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'
import {
  buildPersonalPrompt,
  buildTeamPrompt,
  cleanHeadline,
  parsePersonalAnswer,
  type QuoteCandidate,
} from './prompt.js'
import {
  inYear,
  type MeetingTotals,
  meetingsInYear,
  meetingTotals,
  meetingYears,
  type PersonalMeetingStats,
  personalMeetingStats,
  quoteCandidates,
  type RecapMeeting,
  yearOf,
  yearStartUtc,
} from './stats.js'

/** Numbers are counted again after this long (the AI picks are kept in Git, R5). */
export const RECAP_CACHE_MS = 10 * 60_000
/** The current year's title, quote and headline are written again after this long. */
export const RECAP_REFRESH_DAYS = 7
/** How long a failed pick waits before a view asks the model again. */
export const RECAP_RETRY_MS = 10 * 60_000
/** Below this many meetings there is too little to write a title from. */
export const MIN_MEETINGS_FOR_AI = 5
const MAX_SHOWN = 50
const MAX_TRANSCRIPTS = 150
const MAX_TITLES = 60
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/** Git history reads a team recap runs at once. */
const ACTIVITY_READS = 2
/** Cap cached space-year activity lists so old recaps do not stay pinned in RAM forever. */
const MAX_ACTIVITY_CACHE = 64

export const recapPath = (year: number) => `.hearth/recap/${year}.yaml`
export const teamRecapPath = (year: number) => `.hearth/recap/team-${year}.yaml`

export interface AppCounts {
  docs: number
  tasks: number
  clips: number
  words: number
}

export interface RecapQuote {
  text: string
  space: string
  path: string
  title: string
  date: string
}

export interface PersonalRecap {
  year: number
  /** Years with any meeting, newest first, always including `year`. */
  years: number[]
  meetings: PersonalMeetingStats
  apps: AppCounts
  title: string | null
  /** Null when hidden or none; `quoteHidden` tells the two apart. */
  quote: RecapQuote | null
  quoteHidden: boolean
  /** Whether the AI parts are available on this server. */
  ai: boolean
}

export interface TeamRecap {
  year: number
  years: number[]
  org: string
  /** `people` counts people from outside the organization only. */
  meetings: MeetingTotals
  members: number
  apps: AppCounts
  headline: string | null
  ai: boolean
}

interface PersonalFile {
  year: number
  generated: string
  model: string
  title: string | null
  quote: RecapQuote | null
  hidden: boolean
  shown: string[]
}

type RecapDeps = {
  git: Pick<GitStore, 'readFile' | 'commit' | 'activity' | 'listClones'>
  index: Pick<Index, 'listFiles' | 'bodies'>
  spaces: Pick<SpaceService, 'visibleSpaces' | 'ensureTeamSpace'>
  syncer: Pick<Syncer, 'afterHeadChanged'>
  clipsSince(from: string): Array<{ ownerEmail: string; createdAt: string; status: string }>
  wordsForYear(year: number): Array<{ email: string; words: number }>
  llm: LLM
  model: string
  /** False without an AI key: numbers only. */
  ai: boolean
  org: string
  /** The organization's own email domains; everyone else is "outside" (R7). */
  internalDomains: readonly string[]
  /** Hotsauce's own committer, left out of who was active. */
  committerEmail: string
  now?: () => Date
  log?: (message: string) => void
}

/** Year in review (docs/PLAN-year-in-review.md). */
export class Recaps {
  readonly #d: RecapDeps
  readonly #now: () => Date
  readonly #log: (message: string) => void
  readonly #lock = new KeyedMutex()
  readonly #failed = new Map<string, number>()
  readonly #activity = new Map<string, { at: number; commits: Promise<ActivityCommit[]> }>()

  constructor(deps: RecapDeps) {
    this.#d = deps
    this.#now = deps.now ?? (() => new Date())
    this.#log = deps.log ?? console.error
  }

  /** The member's own recap (R1–R6). */
  async personal(
    principal: Principal,
    opts: { year?: number; tz: string },
  ): Promise<PersonalRecap> {
    const tz = validZone(opts.tz)
    const year = opts.year ?? this.#currentYear(tz)
    const { personal, visible } = await this.#spaces(principal)
    const all = this.#meetingsFor(principal, personal, visible)
    const meetings = meetingsInYear(all, year, tz, personal)
    const stats = personalMeetingStats(meetings, tz, memberEmails(principal))
    const apps = await this.#appCounts(year, tz, visible, (email) =>
      isMemberEmail(principal, email),
    )
    const years = withYear(meetingYears(all, tz), year)

    return this.#lock.run(principal.email, async () => {
      let file = await this.#readPersonal(personal, year)
      const key = `${principal.email}|${year}`
      if (
        this.#d.ai &&
        this.#stale(file, year, tz) &&
        meetings.length >= MIN_MEETINGS_FOR_AI &&
        !this.#backingOff(key)
      ) {
        // The numbers always load: a failed pick is logged and tried again later.
        try {
          file =
            (await this.#writePicks(principal, personal, year, meetings, stats, file, 'refresh')) ??
            file
        } catch (err) {
          this.#failed.set(key, this.#now().getTime())
          this.#log(`recap: couldn't write the year's picks: ${message(err)}`)
        }
      }
      return {
        year,
        years,
        meetings: stats,
        apps,
        title: file?.title ?? null,
        quote: file && !file.hidden ? file.quote : null,
        quoteHidden: file?.hidden ?? false,
        ai: this.#d.ai,
      }
    })
  }

  /** Shuffle, hide or show the member's quote (R6). */
  async quote(
    principal: Principal,
    opts: { year: number; tz: string; action: 'shuffle' | 'hide' | 'show' },
  ): Promise<PersonalRecap> {
    const tz = validZone(opts.tz)
    const { personal, visible } = await this.#spaces(principal)
    await this.#lock.run(principal.email, async () => {
      const file = await this.#readPersonal(personal, opts.year)
      if (opts.action === 'shuffle') {
        if (!this.#d.ai) throw new HotsauceError('bad_request', 'AI isn’t set up on this server')
        const meetings = meetingsInYear(
          this.#meetingsFor(principal, personal, visible),
          opts.year,
          tz,
          personal,
        )
        const stats = personalMeetingStats(meetings, tz, memberEmails(principal))
        const fresh = await this.#writePicks(
          principal,
          personal,
          opts.year,
          meetings,
          stats,
          file,
          'shuffle',
        )
        if (!fresh) throw new HotsauceError('not_found', 'There isn’t another line to show')
        return
      }
      if (!file) throw new HotsauceError('not_found', 'There’s no quote for that year yet')
      const hidden = opts.action === 'hide'
      if (file.hidden === hidden) return
      await this.#commit(
        principal,
        personal,
        recapPath(opts.year),
        { ...file, hidden },
        opts.action,
      )
    })
    return this.personal(principal, { year: opts.year, tz })
  }

  /** The whole team's year, from counts only (R7, R8). */
  async team(principal: Principal, opts: { year?: number; tz: string }): Promise<TeamRecap> {
    const tz = validZone(opts.tz)
    const year = opts.year ?? this.#currentYear(tz)
    const team = (await this.#d.spaces.ensureTeamSpace()).name
    // Every space on the server: personal notes count, but only as numbers (R7).
    const spaces = await this.#d.git.listClones()
    // Every space's history, read a few at a time: one by one is slow with many spaces.
    await this.#readActivity(spaces, year)
    const all: RecapMeeting[] = []
    for (const space of spaces) all.push(...this.#meetingRows(space))
    const meetings = meetingsInYear(all, year, tz)
    const internal = new Set(this.#d.internalDomains.map((d) => d.toLowerCase()))
    const totals = meetingTotals(meetings, tz, {
      exclude: (email) => internal.has(email.slice(email.lastIndexOf('@') + 1)),
    })
    const apps = await this.#appCounts(year, tz, spaces, () => true)
    const active = new Set<string>()
    for (const space of spaces) {
      for (const c of await this.#activityFor(space, year)) {
        if (inYear(c.date, year, tz) && !same(c.email, this.#d.committerEmail)) {
          active.add(c.email.toLowerCase())
        }
      }
    }
    const recap: TeamRecap = {
      year,
      years: withYear(meetingYears(all, tz), year),
      org: this.#d.org,
      meetings: totals,
      members: active.size,
      apps,
      headline: null,
      ai: this.#d.ai,
    }
    recap.headline = await this.#lock.run(`team:${year}`, async () => {
      const file = await this.#readTeam(team, year)
      const key = `team|${year}`
      if (
        !this.#d.ai ||
        !this.#stale(file, year, tz) ||
        totals.meetings === 0 ||
        this.#backingOff(key)
      ) {
        return file?.headline ?? null
      }
      try {
        const headline = await this.#writeHeadline(principal, team, year, tz, recap)
        if (!headline) this.#failed.set(key, this.#now().getTime())
        return headline ?? file?.headline ?? null
      } catch (err) {
        this.#failed.set(key, this.#now().getTime())
        this.#log(`recap: couldn't write the team headline: ${message(err)}`)
        return file?.headline ?? null
      }
    })
    return recap
  }

  // ── reading ──────────────────────────────────────────────────────────────

  async #spaces(principal: Principal): Promise<{ personal: string; visible: string[] }> {
    const visible = await this.#d.spaces.visibleSpaces(principal)
    const personal = visible.find((s) => s.kind === 'personal')
    if (!personal) throw new HotsauceError('forbidden', 'Your personal space isn’t available')
    return { personal: personal.name, visible: visible.map((s) => s.name) }
  }

  /** Their own notes, and shared ones that list them (R2, R3). */
  #meetingsFor(principal: Principal, personal: string, visible: string[]): RecapMeeting[] {
    const out: RecapMeeting[] = []
    for (const space of visible) {
      for (const m of this.#meetingRows(space)) {
        if (
          space === personal ||
          matchesAnyPerson({ attendees: m.attendees }, memberEmails(principal))
        ) {
          out.push(m)
        }
      }
    }
    return out
  }

  #meetingRows(space: string): RecapMeeting[] {
    return this.#d.index
      .listFiles({ space, kind: 'meeting' })
      .filter((f) => f.frontmatter?.type === 'meeting')
      .map((f) => {
        const fm = f.frontmatter ?? {}
        return {
          space,
          path: f.path,
          title: typeof fm.title === 'string' && fm.title ? fm.title : f.title,
          date: typeof fm.date === 'string' ? fm.date : '',
          durationMin: typeof fm.duration_min === 'number' ? fm.duration_min : null,
          attendees: strings(fm.attendees),
          companies: strings(fm.companies),
          calendarEventId: typeof fm.calendar_event_id === 'string' ? fm.calendar_event_id : null,
        }
      })
  }

  async #appCounts(
    year: number,
    tz: string,
    spaces: string[],
    who: (email: string) => boolean,
  ): Promise<AppCounts> {
    let docs = 0
    for (const space of spaces) {
      for (const c of await this.#activityFor(space, year)) {
        if (!inYear(c.date, year, tz) || !who(c.email) || same(c.email, this.#d.committerEmail)) {
          continue
        }
        docs += c.files.filter(
          (f) => f.change === 'added' && f.path.startsWith('docs/') && f.path.endsWith('.md'),
        ).length
      }
    }
    let tasks = 0
    for (const space of spaces) {
      for (const f of this.#d.index.listFiles({ space, kind: 'task' })) {
        const fm = f.frontmatter ?? {}
        const by = typeof fm.completed_by === 'string' ? fm.completed_by : ''
        if (
          by &&
          who(by) &&
          inYear(typeof fm.completed === 'string' ? fm.completed : null, year, tz)
        ) {
          tasks++
        }
      }
    }
    const clips = this.#d
      .clipsSince(yearStartUtc(year))
      .filter(
        (c) => c.status === 'ready' && who(c.ownerEmail) && inYear(c.createdAt, year, tz),
      ).length
    const words = this.#d
      .wordsForYear(year)
      .filter((w) => who(w.email))
      .reduce((n, w) => n + w.words, 0)
    return { docs, tasks, clips, words }
  }

  /** Warms the history cache for these spaces, at most `ACTIVITY_READS` git reads at once. */
  async #readActivity(spaces: string[], year: number): Promise<void> {
    let next = 0
    const worker = async () => {
      while (next < spaces.length) await this.#activityFor(spaces[next++] as string, year)
    }
    await Promise.all(Array.from({ length: Math.min(ACTIVITY_READS, spaces.length) }, worker))
  }

  /** A space's history for the year, kept ten minutes and shared by every recap. */
  async #activityFor(space: string, year: number): Promise<ActivityCommit[]> {
    const key = `${space}|${year}`
    const now = this.#now().getTime()
    const hit = this.#activity.get(key)
    if (hit && now - hit.at < RECAP_CACHE_MS) return hit.commits
    if (this.#activity.size >= MAX_ACTIVITY_CACHE) {
      for (const [k, v] of this.#activity) {
        if (now - v.at >= RECAP_CACHE_MS) this.#activity.delete(k)
      }
      while (this.#activity.size >= MAX_ACTIVITY_CACHE) {
        const oldest = this.#activity.keys().next().value
        if (oldest === undefined) break
        this.#activity.delete(oldest)
      }
    }
    const commits = this.#d.git.activity(space, yearStartUtc(year)).catch((err: unknown) => {
      this.#log(`recap: couldn't read a space's history: ${message(err)}`)
      return [] as ActivityCommit[]
    })
    this.#activity.set(key, { at: now, commits })
    return commits
  }

  async #readText(space: string, path: string): Promise<string | null> {
    try {
      return (await this.#d.git.readFile(space, path)).content
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found') return null
      throw err
    }
  }

  async #readPersonal(space: string, year: number): Promise<PersonalFile | null> {
    const text = await this.#readText(space, recapPath(year))
    if (text === null) return null
    const data = safeYaml(text)
    const q = data.quote as Record<string, unknown> | null | undefined
    const quote =
      q && typeof q === 'object' && typeof q.text === 'string'
        ? {
            text: q.text,
            space: String(q.space ?? ''),
            path: String(q.path ?? ''),
            title: String(q.title ?? ''),
            date: String(q.date ?? ''),
          }
        : null
    return {
      year,
      generated: typeof data.generated === 'string' ? data.generated : '',
      model: typeof data.model === 'string' ? data.model : '',
      title: typeof data.title === 'string' ? data.title : null,
      quote,
      hidden: data.hidden === true,
      shown: strings(data.shown).slice(-MAX_SHOWN),
    }
  }

  async #readTeam(
    space: string,
    year: number,
  ): Promise<{ generated: string; headline: string | null } | null> {
    const text = await this.#readText(space, teamRecapPath(year))
    if (text === null) return null
    const data = safeYaml(text)
    return {
      generated: typeof data.generated === 'string' ? data.generated : '',
      headline: typeof data.headline === 'string' ? data.headline : null,
    }
  }

  /** Never written, or the current year's picks are over a week old (R5). */
  #stale(file: { generated: string } | null, year: number, tz: string): boolean {
    if (!file) return true
    if (year !== this.#currentYear(tz)) return false
    const at = Date.parse(file.generated)
    return !Number.isFinite(at) || this.#now().getTime() - at > RECAP_REFRESH_DAYS * 86_400_000
  }

  /** After a failed pick, views wait this long before asking the model again. */
  #backingOff(key: string): boolean {
    const at = this.#failed.get(key)
    return at !== undefined && this.#now().getTime() - at < RECAP_RETRY_MS
  }

  #currentYear(tz: string): number {
    return yearOf(this.#now().toISOString(), tz) ?? this.#now().getUTCFullYear()
  }

  // ── writing ──────────────────────────────────────────────────────────────

  /**
   * Asks the model for a title and a quote and keeps them. `refresh` keeps a quote the member
   * already has (only the title is new); `shuffle` keeps the title and wants a new line, and
   * returns null, writing nothing, when there isn't one. A model failure throws.
   */
  async #writePicks(
    principal: Principal,
    personal: string,
    year: number,
    meetings: RecapMeeting[],
    stats: PersonalMeetingStats,
    previous: PersonalFile | null,
    mode: 'refresh' | 'shuffle',
  ): Promise<PersonalFile | null> {
    const shown = new Set(previous?.shown ?? [])
    if (previous?.quote) shown.add(previous.quote.text)
    const keepQuote = mode === 'refresh' && previous?.quote ? previous.quote : null
    const lines = keepQuote ? [] : await this.#ownLines(personal, meetings)
    const candidates = quoteCandidates(lines.filter((l) => !shown.has(l.text)))
    if (mode === 'shuffle' && candidates.length === 0) return null
    const numbered: QuoteCandidate[] = candidates.map((c, i) => ({ n: i + 1, text: c.text }))
    const { system, user } = buildPersonalPrompt({
      year,
      meetings: stats.meetings,
      hours: Math.round(stats.minutes / 60),
      people: stats.people,
      topPeople: stats.topPeople.map((p) => p.name),
      busiestMonth: stats.busiestMonth ? (MONTHS[stats.busiestMonth.month - 1] ?? null) : null,
      meetingTitles: meetings.slice(-MAX_TITLES).map((m) => m.title),
      candidates: numbered,
      avoid: [...shown].slice(-MAX_SHOWN),
    })
    let answer: string
    try {
      answer = (
        await this.#d.llm.complete({
          model: this.#d.model,
          system,
          messages: [{ role: 'user', content: user }],
          maxTokens: 400,
          effort: 'low',
        })
      ).text
    } catch (err) {
      this.#log(`recap: the model didn't answer: ${message(err)}`)
      if (isClaudeLimit(err)) throw err
      throw new HotsauceError('llm_error', 'The AI didn’t answer. Try again in a minute.')
    }
    const picked = parsePersonalAnswer(answer, candidates.length)
    const line = picked.quote > 0 ? candidates[picked.quote - 1] : undefined
    const quote: RecapQuote | null = line
      ? { text: line.text, space: line.space, path: line.path, title: line.title, date: line.date }
      : null
    if (mode === 'shuffle' && !quote) return null
    if (quote) shown.add(quote.text)
    const file: PersonalFile = {
      year,
      generated: mode === 'shuffle' && previous ? previous.generated : this.#now().toISOString(),
      model: this.#d.model,
      title:
        mode === 'shuffle' && previous?.title
          ? previous.title
          : (picked.title ?? previous?.title ?? null),
      quote: keepQuote ?? quote ?? previous?.quote ?? null,
      hidden: previous?.hidden ?? false,
      shown: [...shown].slice(-MAX_SHOWN),
    }
    await this.#commit(principal, personal, recapPath(year), file, previous ? 'update' : 'write')
    return file
  }

  /** The member's own lines ("Me", in their own space only), newest meetings first. */
  async #ownLines(
    personal: string,
    meetings: RecapMeeting[],
  ): Promise<Array<RecapQuote & { text: string }>> {
    const own = meetings.filter((m) => m.space === personal).slice(-MAX_TRANSCRIPTS)
    const notes = new Map(
      this.#d.index.listFiles({ space: personal, kind: 'meeting' }).map((f) => [f.path, f]),
    )
    const paths = own.map((m) => transcriptPathFor(m.path, notes.get(m.path)?.frontmatter ?? {}))
    // One index read for every transcript: the indexed body is the file without its frontmatter,
    // which holds no transcript lines. Git is read only for one the index doesn't hold (a
    // transcript that isn't Markdown, or one not indexed yet).
    const indexed = this.#d.index.bodies(
      personal,
      paths.filter((p): p is string => p !== null),
    )
    const out: Array<RecapQuote & { text: string }> = []
    for (const [i, m] of own.entries()) {
      const transcriptPath = paths[i]
      if (!transcriptPath) continue
      const text = indexed.get(transcriptPath) ?? (await this.#readText(personal, transcriptPath))
      if (!text) continue
      for (const line of parseTranscript(text)) {
        if (line.speaker !== 'Me') continue
        const said = line.text.replace(/\s+/g, ' ').trim()
        if (said)
          out.push({ text: said, space: m.space, path: m.path, title: m.title, date: m.date })
      }
    }
    return out
  }

  async #writeHeadline(
    principal: Principal,
    team: string,
    year: number,
    tz: string,
    recap: TeamRecap,
  ): Promise<string | null> {
    const docTitles: string[] = []
    for (const c of await this.#activityFor(team, year)) {
      if (!inYear(c.date, year, tz)) continue
      for (const f of c.files) {
        if (f.change !== 'added' || !f.path.startsWith('docs/') || !f.path.endsWith('.md')) continue
        const row = this.#d.index
          .listFiles({ space: team, prefix: f.path })
          .find((r) => r.path === f.path)
        if (row?.title) docTitles.push(row.title)
      }
    }
    const m = recap.meetings
    const { system, user } = buildTeamPrompt({
      org: this.#d.org,
      year,
      counts: [
        `${m.meetings} meetings`,
        `${Math.round(m.minutes / 60)} hours in meetings`,
        `${m.people} people from outside met`,
        `${m.companies} companies met`,
        `${recap.members} members active`,
        `${recap.apps.docs} docs written`,
        `${recap.apps.tasks} tasks done`,
        m.busiestMonth ? `busiest month ${MONTHS[m.busiestMonth.month - 1]}` : '',
      ].filter(Boolean),
      topCompanies: m.topCompanies.map((c) => c.domain),
      docTitles: [...new Set(docTitles)].slice(-MAX_TITLES),
    })
    let headline: string | null
    try {
      headline = cleanHeadline(
        (
          await this.#d.llm.complete({
            model: this.#d.model,
            system,
            messages: [{ role: 'user', content: user }],
            maxTokens: 200,
            effort: 'low',
          })
        ).text,
      )
    } catch (err) {
      this.#log(`recap: the model didn't answer: ${message(err)}`)
      return null
    }
    if (!headline) return null
    const content = toYaml({
      year,
      generated: this.#now().toISOString(),
      model: this.#d.model,
      headline,
    })
    const result = await this.#d.git.commit(team, {
      changes: [{ path: teamRecapPath(year), content }],
      author: { name: principal.name, email: principal.email },
      message: formatCommitMessage({ app: 'recap', verb: 'write', title: `Team ${year}` }),
    })
    if (result.status !== 'conflict') await this.#d.syncer.afterHeadChanged(team)
    return headline
  }

  async #commit(
    principal: Principal,
    space: string,
    path: string,
    file: PersonalFile,
    verb: string,
  ): Promise<void> {
    const result = await this.#d.git.commit(space, {
      changes: [{ path, content: toYaml(file) }],
      author: { name: principal.name, email: principal.email },
      message: formatCommitMessage({ app: 'recap', verb, title: `Year in review ${file.year}` }),
    })
    if (result.status === 'conflict') {
      throw new HotsauceError('conflict', 'Your year in review changed while it was being saved')
    }
    await this.#d.syncer.afterHeadChanged(space)
  }
}

function safeYaml(text: string): Record<string, unknown> {
  try {
    const data = fromYaml(text) as unknown
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

function same(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

function withYear(years: number[], year: number): number[] {
  return years.includes(year) ? years : [...years, year].sort((a, b) => b - a)
}

function validZone(tz: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return 'UTC'
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
