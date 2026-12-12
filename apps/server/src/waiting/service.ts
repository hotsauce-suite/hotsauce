// Who's waiting on me (docs/PLAN-waiting.md): both directions of "waiting", worked out from the
// team space's comments and tasks in the index. Nothing is stored here; a nudge is a comment.

import {
  CommentFrontmatter,
  mentionedEmails,
  nudgeText,
  readyToNudge,
  TaskFrontmatter,
  taskIdOf,
  workdaysSince,
} from '@hotsauce/format'
import {
  homeEmail,
  isMemberEmail,
  memberEmails,
  type Principal,
  sameMemberEmail,
} from '../auth/index.js'
import { type Comments, itemUrl } from '../comments/index.js'
import { HotsauceError } from '../errors.js'
import type { FileRow, Index } from '../index/index.js'
import { TEAM_SPACE } from '../spaces/index.js'

export type WaitDirection = 'on_me' | 'on_others'

export interface Wait {
  direction: WaitDirection
  /** The `id` of the item: what its comments are kept under. */
  item: string
  title: string
  /** The page that opens it. */
  url: string
  /** A mention with no reply, or a task assigned and still open. */
  why: 'mention' | 'task'
  /** The other person: who is waited on (on_others), or who is waiting (on_me). */
  who: { email: string; name: string }
  /** When the wait began: the newest comment naming them, or when the task was assigned. */
  since: string
  /** The waiter's words in that comment, on one line, for a mention. */
  text: string | null
  /** A task's due date, when it has one. */
  due: string | null
  workdays: number
  /** No reply for 3 workdays (or past the due date): Needs you offers Nudge. */
  readyToNudge: boolean
}

export interface WaitingDeps {
  index: Pick<Index, 'commentsAround' | 'listFiles' | 'getFile' | 'fileById'>
  comments: Pick<Comments, 'add' | 'members'>
  /** Members' names now, by lowercase email. */
  names: () => Promise<Record<string, { name: string }>>
}

interface Said {
  author: string
  created: string
  /** Lowercase emails the comment names, with when it first named each. */
  named: Map<string, string>
  body: string
}

/** One wait between two people on one item, before it is dated and checked for a reply. */
interface Open {
  direction: WaitDirection
  item: string
  waiter: string
  waitedOn: string
  since: string
  text: string | null
  task: TaskFrontmatter | null
  why: 'mention' | 'task'
}

export class Waiting {
  readonly #d: WaitingDeps

  constructor(deps: WaitingDeps) {
    this.#d = deps
  }

  /**
   * Both directions for the member, oldest wait first. `today` is their calendar date and `zone`
   * their time zone, for workdays.
   */
  async list(
    principal: Principal,
    day: { date: string; zone?: string | undefined },
  ): Promise<Wait[]> {
    const me = principal.email.toLowerCase()
    // Every address as the member it belongs to, by their home (docs/PLAN-member-addresses.md).
    const canon = (email: string) => (isMemberEmail(principal, email) ? me : homeEmail(email))
    // Members by name now; someone who has left keeps the name their browser last gave.
    const [names, members] = await Promise.all([
      this.#d.names(),
      this.#d.comments.members(principal),
    ])
    const known = new Map(members.map((m) => [m.email.toLowerCase(), m.name]))
    // A wait on (or from) someone who is no longer a member can't be answered or nudged.
    const isMember = (email: string) => email === me || known.has(email)
    const nameOf = (email: string) => known.get(email) || names[email]?.name || email
    const zone = day.zone || 'UTC'

    // Every comment on an item the member wrote in or was named in, grouped by item.
    const byItem = new Map<string, Said[]>()
    const seen = new Set<string>()
    const around = memberEmails(principal).flatMap((e) =>
      this.#d.index.commentsAround(TEAM_SPACE, e),
    )
    for (const row of around) {
      const fm = CommentFrontmatter.safeParse(row.frontmatter ?? {})
      if (!fm.success || seen.has(fm.data.id)) continue
      seen.add(fm.data.id)
      const named = new Map<string, string>()
      for (const e of fm.data.mentions) {
        const when = fm.data.named?.[e.toLowerCase()] ?? fm.data.created
        const email = canon(e)
        const had = named.get(email)
        if (had === undefined || when < had) named.set(email, when)
      }
      const list = byItem.get(fm.data.item) ?? []
      list.push({
        author: canon(fm.data.author),
        created: fm.data.created,
        named,
        body: row.body.trim(),
      })
      byItem.set(fm.data.item, list)
    }

    const open = new Map<string, Open>()
    const keep = (o: Open) => {
      const k = `${o.direction} ${o.item} ${o.direction === 'on_others' ? o.waitedOn : o.waiter}`
      const had = open.get(k)
      if (!had || o.since > had.since) open.set(k, had ? { ...o, task: o.task ?? had.task } : o)
    }

    // Mentions: the newest comment by one person naming another, unless the other has commented since.
    for (const [item, said] of byItem) {
      const task = this.#task(item)
      if (task && task.status !== 'open') continue
      const newest = new Map<string, { since: string; text: string }>()
      for (const s of said) {
        for (const [email, when] of s.named) {
          if (email === s.author) continue
          if (s.author !== me && email !== me) continue
          const k = `${s.author} ${email}`
          const had = newest.get(k)
          if (!had || when > had.since) newest.set(k, { since: when, text: oneLine(s.body, 200) })
        }
      }
      for (const [k, { since, text }] of newest) {
        const [waiter = '', waitedOn = ''] = k.split(' ')
        if (said.some((s) => s.author === waitedOn && s.created > since)) continue
        keep({
          direction: waiter === me ? 'on_others' : 'on_me',
          item,
          waiter,
          waitedOn,
          since,
          text,
          task,
          why: 'mention',
        })
      }
    }

    // Tasks: open team tasks one member assigned another. A comment by the assignee is a reply.
    for (const row of this.#d.index.listFiles({ space: TEAM_SPACE, kind: 'task' })) {
      const fm = TaskFrontmatter.safeParse(row.frontmatter ?? {})
      if (!fm.success || fm.data.status !== 'open' || !fm.data.assignee) continue
      const assignee = canon(fm.data.assignee)
      const by = canon(fm.data.created_by)
      if (assignee === by || (assignee !== me && by !== me)) continue
      const item = taskIdOf(row.path)
      if (!item) continue
      const since = fm.data.created
      if ((byItem.get(item) ?? []).some((s) => s.author === assignee && s.created > since)) continue
      keep({
        direction: by === me ? 'on_others' : 'on_me',
        item,
        waiter: by,
        waitedOn: assignee,
        since,
        text: null,
        task: fm.data,
        why: 'task',
      })
    }

    const out: Wait[] = []
    for (const o of open.values()) {
      const row = this.#row(o.item)
      if (!row) continue
      // A task assigned to them is about the task, whichever came last; its due date decides.
      const assigned =
        !!o.task?.assignee &&
        canon(o.task.assignee) === o.waitedOn &&
        canon(o.task?.created_by ?? '') === o.waiter
      const due = assigned ? (o.task?.due ?? null) : null
      const workdays = workdaysSince(o.since, day.date, zone)
      const other = o.direction === 'on_others' ? o.waitedOn : o.waiter
      if (!isMember(other)) continue
      out.push({
        direction: o.direction,
        item: o.item,
        title: row.title,
        url: itemUrl(row.path),
        why: assigned ? 'task' : 'mention',
        who: { email: other, name: nameOf(other) },
        since: o.since,
        text: o.text,
        due,
        workdays,
        readyToNudge: readyToNudge(workdays, day.date, due, o.since),
      })
    }
    return out.sort((a, b) => a.since.localeCompare(b.since) || a.item.localeCompare(b.item))
  }

  /**
   * Adds the polite reminder comment on `item`, as the member, naming `email`: the usual push and
   * For you follow, and the wait starts over. A wait that has ended is not found.
   */
  async nudge(
    principal: Principal,
    item: string,
    email: string,
    day: { date: string; zone?: string | undefined },
  ): Promise<Wait> {
    const wait = (await this.list(principal, day)).find(
      (w) =>
        w.direction === 'on_others' &&
        w.readyToNudge &&
        w.item === item &&
        sameMemberEmail(w.who.email, email),
    )
    const row = wait ? this.#row(item) : null
    if (!wait || !row) throw new HotsauceError('not_found', 'You’re not waiting on that any more')
    const members = await this.#d.comments.members(principal)
    const text = nudgeText(mentionFor(wait.who.email, members))
    await this.#d.comments.add(principal, { space: TEAM_SPACE, path: row.path, text })
    return wait
  }

  #row(item: string): FileRow | null {
    const task = /^[0-9A-Z]{26}$/.test(item)
      ? this.#d.index.getFile(TEAM_SPACE, `tasks/${item}.md`)
      : null
    return task ?? this.#d.index.fileById(TEAM_SPACE, item)
  }

  #task(item: string): TaskFrontmatter | null {
    if (!/^[0-9A-Z]{26}$/.test(item)) return null
    const row = this.#d.index.getFile(TEAM_SPACE, `tasks/${item}.md`)
    const fm = TaskFrontmatter.safeParse(row?.frontmatter ?? {})
    return fm.success ? fm.data : null
  }
}

/**
 * How to @mention `email` so it reaches them and no one else: their full name, else their handle,
 * else their email's local part.
 */
export function mentionFor(
  email: string,
  members: ReadonlyArray<{ email: string; name: string; handle: string }>,
): string {
  const target = email.toLowerCase()
  const m = members.find((p) => p.email.toLowerCase() === target)
  for (const key of [m?.name, m?.handle, target.split('@')[0]]) {
    if (!key?.trim()) continue
    const text = `@${key.trim()}`
    if (mentionedEmails(text, members).join() === target) return text
  }
  return `@${target}`
}

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
