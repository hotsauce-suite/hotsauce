// Needs you (docs/PLAN-needs-you.md): the top of Today, everything waiting on the member to act,
// worked out from the index (mentions, due tasks, Sign, check-ins, form answers), plus one line of
// small updates from teammates. Only the member's marks are written, beside For you's.

import {
  dueDayStart,
  type ForYouMark,
  forYouStanding,
  NEEDS_YOU_UPDATES_KEY,
  needsYouKey,
  plainWikiLinks,
} from '@hotsauce/format'
import { isMemberEmail, type Principal } from '../auth/index.js'
import type { Checkins } from '../checkins/index.js'
import type { Clips } from '../clips/index.js'
import { HotsauceError } from '../errors.js'
import type { Forms } from '../forms/index.js'
import type { ForYou, ForYouRequest } from '../foryou/index.js'
import type { GitStore } from '../git/index.js'
import type { Index } from '../index/index.js'
import type { Links } from '../links/index.js'
import type { Sign } from '../sign/index.js'
import { TEAM_SPACE } from '../spaces/index.js'
import type { Tasks } from '../tasks/index.js'
import type { Waiting } from '../waiting/index.js'

const DAY_MS = 86_400_000
/** How far back the updates line looks, at most. */
export const UPDATES_DAYS = 7
/** The newest team commits read for the updates line: autosaves make many. */
const HISTORY_COMMITS = 2_000
/** Items per kind on the updates line. */
export const UPDATES_LISTED = 20

export type NeedsYouKind = 'sign' | 'checkin' | 'due' | 'form' | 'mention' | 'waiting'

export interface NeedsYouItem {
  /** What its marks are kept under: a mention's item id, or a Needs you key. */
  key: string
  kind: NeedsYouKind
  title: string
  /** One plain line saying why it is here. */
  why: string
  /** The page that deals with it, or null (a Sign request in a space the member can't open). */
  url: string | null
  /** When it last moved for the member. */
  at: string
  /** A repeating due task: Done moves it to its next date, so there is no Undo. */
  repeats?: boolean
  /** A wait ready to nudge (docs/PLAN-waiting.md): the name of the person waited on. */
  who?: string
}

export interface NeedsYouUpdate {
  title: string
  /** Who did it, by name. */
  by: string
  at: string
  url: string
}

export interface NeedsYouView {
  items: NeedsYouItem[]
  /** How many things need the member: the Mac app's Dock count. */
  count: number
  updates: { docs: NeedsYouUpdate[]; clips: NeedsYouUpdate[]; links: NeedsYouUpdate[] }
  /** False when the member has no personal space to keep marks in. */
  canMark: boolean
}

export interface NeedsYouDeps {
  forYou: Pick<ForYou, 'list' | 'marks' | 'markKey'>
  tasks: Pick<Tasks, 'list' | 'complete'>
  checkins: Pick<Checkins, 'due'>
  sign: Pick<Sign, 'waitingOn'>
  forms: Pick<Forms, 'list'>
  clips: Pick<Clips, 'list'>
  links: Pick<Links, 'list'>
  waiting: Pick<Waiting, 'list' | 'nudge'>
  git: Pick<GitStore, 'activity'>
  index: Pick<Index, 'listFiles' | 'getFile' | 'getSyncState'>
  /** Members' names now, by lowercase email. */
  names: () => Promise<Record<string, { name: string }>>
  now?: () => Date
}

type Commits = Awaited<ReturnType<GitStore['activity']>>
/** How long the team's history is reused even after new commits. */
const HISTORY_TTL_MS = 60_000

const ORDER: NeedsYouKind[] = ['sign', 'checkin', 'due', 'form', 'mention', 'waiting']

export class NeedsYou {
  readonly #d: NeedsYouDeps
  readonly #now: () => Date
  /**
   * The team's commits of the last days, read at most once a minute for everyone: every Mac asks
   * every 30 s and every open Today reloads on each team commit, autosaves included.
   */
  #history: { head: string; since: number; read: number; commits: Commits } | null = null
  /** The read in flight, shared by requests that arrive while it runs. */
  #reading: Promise<Commits> | null = null

  constructor(deps: NeedsYouDeps) {
    this.#d = deps
    this.#now = deps.now ?? (() => new Date())
  }

  /**
   * `date` is the member's calendar date (from their device), for what is due; `zone` their time
   * zone, for how many workdays a wait has run (UTC when the device doesn't say).
   */
  async list(
    principal: Principal,
    day: { date: string; zone?: string | undefined },
  ): Promise<NeedsYouView> {
    const now = this.#now()
    const [{ state, canMark }, mentions, due, checkins, names, waits] = await Promise.all([
      this.#d.forYou.marks(principal),
      this.#d.forYou.list(principal),
      this.#d.tasks.list(principal, { status: 'open', mine: true, dueBefore: day.date }),
      this.#d.checkins.due(principal),
      this.#d.names(),
      this.#d.waiting.list(principal, day),
    ])
    const nameOf = (email: string) => names[email.toLowerCase()]?.name || email
    const items: NeedsYouItem[] = []
    const add = (item: NeedsYouItem, mark: ForYouMark | undefined) => {
      const standing = forYouStanding(mark, item.at, now)
      if (standing.shown) items.push({ ...item, at: standing.at })
    }
    /** A key, or null for an odd name or id: that one item is left out, never the whole list. */
    const keyOf = (kind: 'sign' | 'checkin' | 'due' | 'form' | 'wait', ...parts: string[]) => {
      try {
        return needsYouKey(kind, ...parts)
      } catch {
        return null
      }
    }

    for (const env of this.#d.sign.waitingOn(principal)) {
      const key = keyOf('sign', env.space, env.id)
      if (!key) continue
      add(
        {
          key,
          kind: 'sign',
          title: env.title,
          why: env.canOpen
            ? `${nameOf(env.from)} asked you to sign`
            : `${nameOf(env.from)} asked you to sign: open the link in your email`,
          url: env.canOpen ? `/sign/${enc(env.space)}/${enc(env.id)}` : null,
          at: env.sentAt,
        },
        state.items[key],
      )
    }

    for (const c of checkins) {
      const key = keyOf('checkin', c.id, c.date)
      if (!key) continue
      add(
        {
          key,
          kind: 'checkin',
          title: c.title,
          why: 'Check-in to answer',
          url: `/checkins/${enc(c.id)}`,
          at: c.opensAt,
        },
        state.items[key],
      )
    }

    const overdue = [...due].sort((a, b) => (a.due ?? '').localeCompare(b.due ?? ''))
    for (const t of overdue) {
      if (!t.due) continue
      const key = keyOf('due', t.id)
      if (!key) continue
      // A due date may carry a time; Needs you goes by the day.
      const dueDay = t.due.slice(0, 10)
      add(
        {
          key,
          kind: 'due',
          title: plainWikiLinks(t.title),
          why: dueDay >= day.date ? 'Due today' : `Overdue, was due ${shortDate(dueDay)}`,
          url: `/tasks/item/${enc(t.space)}/${enc(t.id)}`,
          // A due date is a day: it "moved" at its start, so Later and Done hold until it changes.
          at: dueDayStart(dueDay),
          ...(t.recur ? { repeats: true } : {}),
        },
        state.items[key],
      )
    }

    for (const f of this.#d.forms.list(principal)) {
      if (!f.lastAnswer || !isMemberEmail(principal, f.createdBy)) continue
      const key = keyOf('form', f.space, f.id)
      if (!key) continue
      const mark = state.items[key]
      // Before the member has ever dealt with a form, only answers from the last days count, so
      // old forms don't flood the list. Opening the answers marks it Done (the web app does it).
      if (!mark && Date.parse(f.lastAnswer) < now.getTime() - UPDATES_DAYS * DAY_MS) continue
      add(
        {
          key,
          kind: 'form',
          title: f.title,
          why: `New answers, ${f.answerCount} in all`,
          url: `/forms/${enc(f.space)}/${enc(f.id)}/answers`,
          at: f.lastAnswer,
        },
        mark,
      )
    }

    for (const m of mentions.items) {
      items.push({
        key: m.item,
        kind: 'mention',
        title: m.title,
        why: `${m.comment.name} mentioned you: ${m.comment.text}`,
        url: m.url,
        at: m.at,
      })
    }

    // Waits with no reply for 3 workdays (docs/PLAN-waiting.md R4): Nudge brings them back to life.
    for (const w of waits) {
      if (w.direction !== 'on_others' || !w.readyToNudge) continue
      const key = keyOf('wait', w.item, w.who.email)
      if (!key) continue
      const long = w.due
        ? `it was due ${shortDate(w.due.slice(0, 10))}`
        : `for ${w.workdays} workdays`
      add(
        {
          key,
          kind: 'waiting',
          title: w.title,
          why: `Waiting on ${w.who.name}${w.due ? ',' : ''} ${long}${w.text ? `: ${w.text}` : ''}`,
          url: w.url,
          at: w.since,
          who: w.who.name,
        },
        state.items[key],
      )
    }

    items.sort((a, b) => {
      const k = ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)
      if (k !== 0) return k
      // Due tasks keep the oldest first (already sorted); the rest are newest first.
      if (a.kind === 'due' || a.kind === 'sign' || a.kind === 'checkin') return 0
      // The longest wait first.
      if (a.kind === 'waiting') return a.at.localeCompare(b.at)
      return b.at.localeCompare(a.at)
    })

    const cleared = state.items[NEEDS_YOU_UPDATES_KEY]?.done
    const since = new Date(
      Math.max(now.getTime() - UPDATES_DAYS * DAY_MS, cleared ? Date.parse(cleared) + 1 : 0),
    )
    const updates = await this.#updates(principal, since, names)
    return { items, count: items.length, updates, canMark }
  }

  /**
   * Done, Later or seen on one item. Done on a due task completes it. `zone` is the member's, for
   * Later's 9 AM and a repeating task's next date.
   */
  async mark(
    principal: Principal,
    key: string,
    req: ForYouRequest,
    opts: { zone: string; date: string },
  ): Promise<NeedsYouView> {
    if (req.action === 'done' && key.startsWith('due:')) {
      const id = key.slice(4)
      const task = (
        await this.#d.tasks.list(principal, { status: 'open', mine: true, dueBefore: opts.date })
      ).find((t) => t.id === id)
      if (!task) throw new HotsauceError('not_found', 'That task isn’t due any more')
      await this.#d.tasks.complete(principal, task.space, task.id, { tz: opts.zone })
    } else {
      await this.#d.forYou.markKey(principal, key, req, titleOfKey(key))
    }
    return this.list(principal, { date: opts.date, zone: opts.zone })
  }

  /**
   * Nudge on a wait (docs/PLAN-waiting.md R5): adds the polite reminder comment, so the wait starts
   * over and leaves the list.
   */
  async nudge(
    principal: Principal,
    key: string,
    day: { date: string; zone?: string | undefined },
  ): Promise<NeedsYouView> {
    const [kind, item, email, ...rest] = key.split(':')
    if (kind !== 'wait' || !item || !email || rest.length > 0) {
      throw new HotsauceError('bad_request', 'Only a wait can be nudged')
    }
    await this.#d.waiting.nudge(principal, item, email, day)
    return this.list(principal, day)
  }

  /** Clear all: the updates line starts again from now. */
  async clearUpdates(principal: Principal, date: string): Promise<NeedsYouView> {
    await this.#d.forYou.markKey(principal, NEEDS_YOU_UPDATES_KEY, { action: 'done' }, 'updates')
    return this.list(principal, { date })
  }

  async #updates(
    principal: Principal,
    since: Date,
    names: Record<string, { name: string }>,
  ): Promise<NeedsYouView['updates']> {
    const nameOf = (email: string) => names[email.toLowerCase()]?.name || email
    const after = since.toISOString()
    const [docs, clips, links] = await Promise.all([
      this.#docs(principal, since, names),
      this.#d.clips
        .list(principal, { scope: 'team', from: after, limit: UPDATES_LISTED * 2 })
        .catch(() => []),
      this.#d.links
        .list(principal, { space: TEAM_SPACE, savedSince: after, limit: UPDATES_LISTED * 2 })
        .catch(() => []),
    ])
    return {
      docs,
      clips: clips
        .filter((c) => !c.isOwner && c.status === 'ready' && c.createdAt >= after)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, UPDATES_LISTED)
        .map((c) => ({
          title: c.title,
          by: c.owner.name,
          at: c.createdAt,
          url: `/clips/${enc(c.id)}`,
        })),
      links: links
        .filter((l) => !isMemberEmail(principal, l.savedBy) && l.saved >= after)
        .sort((a, b) => b.saved.localeCompare(a.saved))
        .slice(0, UPDATES_LISTED)
        .map((l) => ({
          title: l.title || l.url,
          by: nameOf(l.savedBy),
          at: l.saved,
          url: `/links/${enc(l.space)}/${enc(l.id)}`,
        })),
    }
  }

  /** Team docs someone else changed since `since`: the newest change of each, from history. */
  async #docs(
    principal: Principal,
    since: Date,
    names: Record<string, { name: string }>,
  ): Promise<NeedsYouUpdate[]> {
    const head = this.#d.index.getSyncState(TEAM_SPACE)?.headOid ?? ''
    if (!head) return []
    const commits = await this.#teamHistory(head, since.getTime())
    const seen = new Set<string>()
    const out: NeedsYouUpdate[] = []
    for (const commit of commits) {
      if (Date.parse(commit.date) < since.getTime()) continue
      for (const file of commit.files) {
        if (seen.has(file.path)) continue
        seen.add(file.path)
        // The newest change to each doc decides: a doc the member changed last isn't news.
        if (isMemberEmail(principal, commit.email)) continue
        const row = this.#d.index.getFile(TEAM_SPACE, file.path)
        if (row?.kind !== 'docs') continue
        out.push({
          title: row.title,
          by: names[commit.email.toLowerCase()]?.name || commit.name || commit.email,
          at: commit.date,
          url: `/docs/${TEAM_SPACE}/${file.path.split('/').map(enc).join('/')}`,
        })
        if (out.length >= UPDATES_LISTED) return out
      }
    }
    return out
  }

  /** The team's commits back to `since`, newest first, from the cache when it is fresh enough. */
  async #teamHistory(head: string, since: number): Promise<Commits> {
    const now = this.#now().getTime()
    const h = this.#history
    const covers = h !== null && h.since <= since
    if (covers && (h.head === head || now - h.read < HISTORY_TTL_MS)) return h.commits
    if (this.#reading) return this.#reading
    const from = Math.min(now - (UPDATES_DAYS + 1) * DAY_MS, since)
    this.#reading = this.#d.git
      .activity(TEAM_SPACE, new Date(from).toISOString(), { limit: HISTORY_COMMITS })
      .then((commits) => {
        const sorted = [...commits].sort((a, b) => b.date.localeCompare(a.date))
        this.#history = { head, since: from, read: now, commits: sorted }
        return sorted
      })
      // A failed read isn't kept: the next request tries again.
      .catch(() => h?.commits ?? [])
      .finally(() => {
        this.#reading = null
      })
    return this.#reading
  }
}

function enc(part: string): string {
  return encodeURIComponent(part)
}

const SHORT_DATE = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

/** "Dec 9" for 2026-12-09. */
function shortDate(date: string): string {
  const d = new Date(`${date}T12:00:00Z`)
  if (Number.isNaN(d.getTime())) return date
  return SHORT_DATE.format(d)
}

function titleOfKey(key: string): string {
  const kind = key.split(':')[0]
  switch (kind) {
    case 'sign':
      return 'a signing request'
    case 'checkin':
      return 'a check-in'
    case 'form':
      return 'form answers'
    case 'due':
      return 'a due task'
    case 'wait':
      return 'a wait'
    default:
      return 'an item'
  }
}
