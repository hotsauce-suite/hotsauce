// MSW routes for `/api/comments` (ARCHITECTURE §27.3): conversations under team docs, meeting
// notes and tasks, kept in memory, with a few sample comments so the demo shows a lived-in one.

import {
  COMMENTS_FOLDER,
  catchUpSince,
  dueDayStart,
  emptyForYouState,
  extractTitle,
  type ForYouState,
  forYouStanding,
  laterUntil,
  MAX_COMMENT,
  MAX_COMMENT_QUOTE,
  markForYou,
  mentionedEmails,
  NEEDS_YOU_UPDATES_KEY,
  type Visit,
} from '@hotsauce/format'
import { type AnyHandler, delay, HttpResponse, http } from 'msw'
import type { CatchUpChanges, CatchUpView } from '../api/catchUp'
import type { Comment, CommentMember } from '../api/comments'
import type { ForYouItem, ForYouView } from '../api/forYou'
import type { NeedsYouItem, NeedsYouView } from '../api/needsYou'
import type { ServerEvent } from '../api/types'
import type { FakeRepo, FakeUser } from './fakeRepo'
import { ADA, PRIYA, SAM, seedId } from './seed'

const error = (status: number, code: string, message: string) =>
  HttpResponse.json({ error: { code, message } }, { status })

const handleOf = (email: string) => (email.split('@')[0] ?? email).toLowerCase()
const BASE: CommentMember[] = [ADA, PRIYA, SAM].map((a) => ({
  email: a.email,
  name: a.name,
  handle: handleOf(a.email),
}))

type Stored = Omit<Comment, 'mine' | 'canEdit' | 'canDelete' | 'mentions'> & { mentions: string[] }

interface Sample {
  author: CommentMember
  text: string
  hoursAgo: number
  quote?: string
}

/** Sample conversations, by the doc's path or the task's title. */
const DOC_SAMPLES: Record<string, Sample[]> = {
  'docs/plans/q4-plan.md': [
    {
      author: BASE[1] as CommentMember,
      text: 'Two of the three pilots have verbally agreed. I’d keep the third as a stretch, not a commitment.',
      hoursAgo: 50,
    },
    {
      author: BASE[2] as CommentMember,
      text: '@Ada Lovelace can we move this to Dec 1? The supplier quote lands the week of Nov 24.',
      hoursAgo: 26,
      quote: 'revisit on Nov 15',
    },
  ],
  // A long conversation, so the demo shows its summary and "New since your last visit".
  'docs/eng/architecture-notes.md': [
    {
      author: BASE[1] as CommentMember,
      text: 'Should the index live next to the repos or in its own folder?',
      hoursAgo: 140,
    },
    {
      author: BASE[2] as CommentMember,
      text: 'Next to the repos. One volume to back up.',
      hoursAgo: 138,
    },
    {
      author: BASE[1] as CommentMember,
      text: 'Fair. What about rebuild time on a big space?',
      hoursAgo: 130,
    },
    {
      author: BASE[2] as CommentMember,
      text: 'About forty seconds for ten thousand files. Fine for now.',
      hoursAgo: 120,
    },
    {
      author: BASE[1] as CommentMember,
      text: 'Then we keep SQLite as a cache and never as the truth.',
      hoursAgo: 110,
    },
    {
      author: BASE[2] as CommentMember,
      text: 'Agreed. I’ll add a line about backups.',
      hoursAgo: 100,
    },
    {
      author: BASE[1] as CommentMember,
      text: 'Added the deploy section. Backups still need an owner.',
      hoursAgo: 3,
    },
    {
      author: BASE[2] as CommentMember,
      text: 'I can own backups if nobody else wants them.',
      hoursAgo: 2,
    },
    {
      author: BASE[1] as CommentMember,
      text: 'Yes please. Nightly to R2 like the other spaces?',
      hoursAgo: 1,
    },
  ],
}
/** The sample doc that shows Catch me up (docs/PLAN-catch-up.md R9). */
export const SAMPLE_CATCH_UP = 'docs/eng/architecture-notes.md'

const TASK_SAMPLES: Record<string, Sample[]> = {
  'Ship the pilot report': [
    {
      author: BASE[1] as CommentMember,
      text: 'Charts are in the shared folder. @Ada Lovelace the stability numbers still need your eyes.',
      hoursAgo: 20,
    },
  ],
}

export interface CommentHandlerDeps {
  repo: FakeRepo
  latencyMs: number
  seeded: boolean
  principal: (request: Request) => FakeUser | Response
  broadcast: (event: ServerEvent) => void
  /** The title of the team task at `path`, or null when there is none. */
  taskTitle: (path: string) => string | null
  /** Every team task's path, so For you can find the sample conversations before they're opened. */
  teamTaskPaths?: (user: FakeUser) => string[]
  /** The member's open tasks due on or before `date`, for Needs you. */
  dueTasks?: (
    user: FakeUser,
    date: string,
  ) => Array<{ space: string; id: string; title: string; due: string; repeats?: boolean }>
  /** Ticks a task off (Done on a due task in Needs you). */
  completeTask?: (space: string, id: string, user: FakeUser) => void
}

export function commentHandlers(deps: CommentHandlerDeps): AnyHandler[] {
  const wait = () => (deps.latencyMs > 0 ? delay(deps.latencyMs) : Promise.resolve())
  let seq = 0
  const nextId = () => `01JCMT${String(++seq).padStart(20, '0')}`
  /** Item ids by path, and each item's comments, oldest first. */
  const items = new Map<string, string>()
  const threads = new Map<string, Stored[]>()

  const members = (user: FakeUser): CommentMember[] =>
    BASE.some((m) => m.email === user.email)
      ? BASE
      : [...BASE, { email: user.email, name: user.name, handle: user.handle }]

  const isTask = (path: string) => /^tasks\/[^/]+\.md$/.test(path)
  const exists = (path: string) =>
    isTask(path) ? deps.taskTitle(path) !== null : deps.repo.space('team').files.has(path)

  const make = (item: string, sample: Sample): Stored => ({
    id: nextId(),
    item,
    author: sample.author.email,
    name: sample.author.name,
    created: new Date(Date.now() - sample.hoursAgo * 3_600_000).toISOString(),
    edited: null,
    text: sample.text,
    quote: sample.quote ?? null,
    mentions: mentionedEmails(sample.text, BASE),
    via: null,
  })

  const threadOf = (path: string): { item: string; list: Stored[] } => {
    let item = items.get(path)
    if (!item) {
      item = `01JITEM${String(items.size + 1).padStart(19, '0')}`
      items.set(path, item)
      const samples = deps.seeded
        ? isTask(path)
          ? TASK_SAMPLES[deps.taskTitle(path) ?? '']
          : DOC_SAMPLES[path]
        : undefined
      const id = item
      threads.set(
        item,
        (samples ?? []).map((s) => make(id, s)),
      )
    }
    return { item, list: threads.get(item) ?? [] }
  }

  const view = (c: Stored, user: FakeUser): Comment => {
    const all = members(user)
    const mine = c.author === user.email
    return {
      ...c,
      mentions: c.mentions.map((email) => ({
        email,
        name: all.find((m) => m.email === email)?.name ?? email,
      })),
      mine,
      canEdit: mine,
      canDelete: mine,
    }
  }

  const changed = (c: Stored) =>
    deps.broadcast({
      type: 'changed',
      space: 'team',
      headOid: `comments-${seq}-${Date.now()}`,
      paths: [`${COMMENTS_FOLDER}/${c.item}/${c.id}.md`],
    })

  // For you (ARCHITECTURE §27.5), worked out from these conversations; marks per member in memory.
  const marks = new Map<string, ForYouState>()
  const pathOf = (item: string) => [...items].find(([, id]) => id === item)?.[0] ?? null
  const titleOf = (path: string) =>
    isTask(path)
      ? (deps.taskTitle(path) ?? 'A task')
      : extractTitle(deps.repo.space('team').files.get(path) ?? '') ||
        (path.split('/').pop() ?? path).replace(/\.md$/, '')
  const forYou = (user: FakeUser): ForYouView => {
    // The samples exist from the start, as they would on a server.
    if (deps.seeded) {
      for (const path of Object.keys(DOC_SAMPLES)) if (exists(path)) threadOf(path)
      for (const path of deps.teamTaskPaths?.(user) ?? []) threadOf(path)
    }
    const state = marks.get(user.email) ?? emptyForYouState()
    const now = new Date()
    const out: ForYouItem[] = []
    for (const [item, list] of threads) {
      const path = pathOf(item)
      if (!path || !exists(path)) continue
      const named = list.filter((c) => c.mentions.includes(user.email) && c.author !== user.email)
      const latest = named.at(-1)
      if (!latest) continue
      const standing = forYouStanding(state.items[item], latest.created, now)
      if (!standing.shown) continue
      out.push({
        item,
        space: 'team',
        path,
        title: titleOf(path),
        kind: isTask(path) ? 'task' : path.startsWith('meetings/') ? 'meeting' : 'docs',
        url: `${
          isTask(path)
            ? `/tasks/item/team/${path.slice('tasks/'.length, -'.md'.length)}`
            : `/${path.startsWith('meetings/') ? 'meetings' : 'docs'}/team/${path}`
        }#comment-${latest.id}`,
        comment: {
          id: latest.id,
          author: latest.author,
          name: latest.name,
          text: latest.text.replace(/\s+/g, ' ').slice(0, 200),
          created: latest.created,
        },
        mentions: named.length,
        at: standing.at,
        unseen: standing.unseen,
      })
    }
    out.sort((a, b) => b.at.localeCompare(a.at) || b.item.localeCompare(a.item))
    return { items: out, unseen: out.filter((i) => i.unseen).length, canMark: true }
  }

  // Needs you (docs/PLAN-needs-you.md): For you's mentions plus due tasks, and in the demo a few
  // samples of the rest (something to sign, a check-in, form answers, teammates' updates).
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
  const samples = (): NeedsYouItem[] =>
    deps.seeded
      ? [
          {
            key: 'sign:team:sample-nda',
            kind: 'sign',
            title: 'Mutual NDA with Northwind Labs',
            why: 'Priya Natarajan asked you to sign',
            url: '/sign',
            at: hoursAgo(20),
          },
          {
            key: 'checkin:sample-week:today',
            kind: 'checkin',
            title: 'What are you working on this week?',
            why: 'Check-in to answer',
            url: '/checkins',
            at: hoursAgo(3),
          },
          {
            // The seeded "Launch day lunch" form (formHandlers.ts), which the demo member made.
            key: `form:team:${seedId('FRM', 2)}`,
            kind: 'form',
            title: 'Launch day lunch',
            why: 'New answers, 2 in all',
            url: `/forms/team/${seedId('FRM', 2)}/answers`,
            at: hoursAgo(24),
          },
          {
            // Who's waiting on me (docs/PLAN-waiting.md): a mention of Sam's, unanswered.
            key: `wait:sample-hiring:${SAM.email}`,
            kind: 'waiting',
            title: 'Pilot plan',
            why: `Waiting on ${SAM.name} for 4 workdays: @${SAM.name} can you check the budget numbers?`,
            url: '/docs/team/docs/pilot-plan.md',
            at: hoursAgo(24 * 6),
            who: SAM.name,
          },
        ]
      : []
  const sampleUpdates = (): NeedsYouView['updates'] =>
    deps.seeded
      ? {
          docs: [
            {
              title: 'Pilot plan',
              by: PRIYA.name,
              at: hoursAgo(2),
              url: '/docs/team/docs/pilot-plan.md',
            },
            { title: 'Hiring plan', by: SAM.name, at: hoursAgo(26), url: '/docs' },
          ],
          clips: [
            {
              title: 'New sample intake walkthrough',
              by: SAM.name,
              at: hoursAgo(5),
              url: '/clips',
            },
          ],
          links: [
            {
              title: 'A field guide to biosafety cabinets',
              by: ADA.name,
              at: hoursAgo(9),
              url: '/links',
            },
          ],
        }
      : { docs: [], clips: [], links: [] }
  const needsYou = (user: FakeUser, date: string): NeedsYouView => {
    const state = marks.get(user.email) ?? emptyForYouState()
    const now = new Date()
    const items: NeedsYouItem[] = []
    const add = (item: NeedsYouItem) => {
      const standing = forYouStanding(state.items[item.key], item.at, now)
      if (standing.shown) items.push({ ...item, at: standing.at })
    }
    const [sign, checkin, form, waiting] = samples()
    if (sign) add(sign)
    if (checkin) add(checkin)
    const due = [...(deps.dueTasks?.(user, date) ?? [])].sort((a, b) => a.due.localeCompare(b.due))
    for (const t of due) {
      const day = t.due.slice(0, 10)
      add({
        key: `due:${t.id}`,
        kind: 'due',
        title: t.title,
        why:
          day >= date
            ? 'Due today'
            : `Overdue, was due ${new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`,
        url: `/tasks/item/${t.space}/${t.id}`,
        at: dueDayStart(day),
        ...(t.repeats ? { repeats: true } : {}),
      })
    }
    if (form) add(form)
    for (const m of forYou(user).items) {
      items.push({
        key: m.item,
        kind: 'mention',
        title: m.title,
        why: `${m.comment.name} mentioned you: ${m.comment.text}`,
        url: m.url,
        at: m.at,
      })
    }
    if (waiting) add(waiting)
    const cleared = state.items[NEEDS_YOU_UPDATES_KEY]?.done
    const fresh = (u: { at: string }) => !cleared || u.at > cleared
    const all = sampleUpdates()
    return {
      items,
      count: items.length,
      updates: {
        docs: all.docs.filter(fresh),
        clips: all.clips.filter(fresh),
        links: all.links.filter(fresh),
      },
      canMark: true,
    }
  }

  const find = (item: string, id: string) => threads.get(item)?.find((c) => c.id === id)

  const authed =
    (
      fn: (ctx: {
        request: Request
        user: FakeUser
        params: Record<string, unknown>
        url: URL
      }) => Response | Promise<Response>,
    ) =>
    async ({ request, params }: { request: Request; params: Record<string, unknown> }) => {
      await wait()
      const user = deps.principal(request)
      if (user instanceof Response) return user
      return fn({ request, user, params, url: new URL(request.url) })
    }

  // Catch me up (docs/PLAN-catch-up.md): visits per member in memory. In the sample data Ada last
  // opened the architecture notes four days ago, so the strip and the "New" line show there.
  const visits = new Map<string, Map<string, Visit>>()
  const visitsOf = (user: FakeUser) => {
    let mine = visits.get(user.email)
    if (!mine) {
      mine = new Map()
      visits.set(user.email, mine)
      const history = deps.repo.history('team', SAMPLE_CATCH_UP, 200)
      const seenAt = history.at(-1)
      if (deps.seeded && seenAt && user.email === ADA.email) {
        mine.set(`team:${SAMPLE_CATCH_UP}`, {
          commit: seenAt.oid,
          at: new Date(Date.now() - 96 * 3_600_000).toISOString(),
        })
      }
    }
    return mine
  }
  const catchUpOf = (user: FakeUser, space: string, path: string): CatchUpView => {
    const history = deps.repo.history(space, path, 200)
    const head = history[0]?.oid ?? null
    const visit = visitsOf(user).get(`${space}:${path}`)
    const range = catchUpSince(
      history.map((c) => ({ oid: c.oid, email: c.author.email, date: c.date, via: !!c.via })),
      visit,
      user.email,
    )
    if (!head || !visit || !range) return { head, visitedAt: visit?.at ?? null, changes: null }
    const diff = range.base ? deps.repo.diff(space, range.base, range.head, path) : ''
    const lines = diff.split('\n')
    const people: CatchUpChanges['people'] = []
    for (const c of range.commits) {
      const full = history.find((h) => h.oid === c.oid)
      if (!full || people.some((p) => p.email === full.author.email && p.via === full.via)) continue
      people.push(full.via ? { ...full.author, via: full.via } : { ...full.author })
    }
    return {
      head,
      visitedAt: visit.at,
      changes: {
        since: visit.at,
        base: range.base,
        head: range.head,
        edits: range.commits.length,
        added: lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length,
        removed: lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length,
        people,
      },
    }
  }

  return [
    http.get(
      '/api/catch-up',
      authed(({ user, url }) =>
        HttpResponse.json(
          catchUpOf(user, url.searchParams.get('space') ?? '', url.searchParams.get('path') ?? ''),
        ),
      ),
    ),
    http.get(
      '/api/catch-up/gist',
      authed(({ url }) => {
        const q = (k: string) => url.searchParams.get(k) ?? ''
        const diff = deps.repo.diff(q('space'), q('base'), q('head'), q('path'))
        // The demo has no AI: a plain stand-in that names the first added line.
        const added = diff
          .split('\n')
          .filter((l) => l.startsWith('+') && !l.startsWith('+++') && l.slice(1).trim())
          .map((l) =>
            l
              .slice(1)
              .replace(/^#+\s*/, '')
              .trim(),
          )
        if (added.length === 0) return HttpResponse.json({ gist: null })
        const first = added[0] ?? ''
        return HttpResponse.json({
          gist: `Added “${first.length > 60 ? `${first.slice(0, 59)}…` : first}”${added.length > 2 ? ` and ${added.length - 1} more lines` : added.length === 2 ? ' and 1 more line' : ''}.\nThe rest reads as before.`,
        })
      }),
    ),
    http.get(
      '/api/catch-up/diff',
      authed(({ url }) => {
        const q = (k: string) => url.searchParams.get(k) ?? ''
        return HttpResponse.json({
          diff: deps.repo.diff(q('space'), q('base'), q('head'), q('path')),
        })
      }),
    ),
    http.post(
      '/api/catch-up/seen',
      authed(async ({ request, user }) => {
        const body = (await request.json()) as { space: string; path: string; head: string }
        const head = deps.repo.history(body.space, body.path, 1)[0]?.oid
        const key = `${body.space}:${body.path}`
        const mine = visitsOf(user)
        if (!head || head !== body.head || mine.get(key)?.commit === head) {
          return HttpResponse.json({ recorded: false })
        }
        mine.set(key, { commit: head, at: new Date().toISOString() })
        return HttpResponse.json({ recorded: true })
      }),
    ),
    http.get(
      '/api/catch-up/thread',
      authed(({ url }) => {
        const path = url.searchParams.get('path') ?? ''
        if (url.searchParams.get('space') !== 'team' || !exists(path)) {
          return HttpResponse.json({ summary: null, count: 0 })
        }
        const { list } = threadOf(path)
        if (list.length <= 8) return HttpResponse.json({ summary: null, count: list.length })
        const names = [...new Set(list.map((c) => c.name.split(' ')[0]))].join(' and ')
        const last = list.at(-1)?.text ?? ''
        return HttpResponse.json({
          summary:
            path === SAMPLE_CATCH_UP
              ? 'Priya and Sam agreed the index stays next to the repos, as a cache only.\nStill open: Sam offered to own backups; Priya asked about nightly copies to R2.'
              : `${list.length} comments from ${names}.\nThe newest: “${last.slice(0, 80)}”`,
          count: list.length,
        })
      }),
    ),
    http.get(
      '/api/for-you',
      authed(({ user }) => HttpResponse.json(forYou(user))),
    ),
    http.post(
      '/api/for-you/:item',
      authed(async ({ request, user, params }) => {
        const body = (await request.json()) as {
          action?: string
          when?: 'tomorrow' | 'monday'
          zone?: string
        }
        const item = String(params.item)
        const now = new Date()
        const before = marks.get(user.email) ?? emptyForYouState()
        let next: ForYouState
        if (body.action === 'later') {
          let until: Date
          try {
            until = laterUntil(
              body.when === 'monday' ? 'monday' : 'tomorrow',
              now,
              body.zone ?? 'UTC',
            )
          } catch {
            return error(400, 'bad_request', `Unknown time zone: ${body.zone}`)
          }
          next = markForYou(before, item, { action: 'later', until: until.toISOString() }, now)
        } else if (body.action === 'seen' || body.action === 'done' || body.action === 'undone') {
          next = markForYou(before, item, { action: body.action }, now)
        } else {
          return error(400, 'bad_request', 'Unknown action')
        }
        marks.set(user.email, next)
        return HttpResponse.json(forYou(user))
      }),
    ),
    http.get(
      '/api/needs-you',
      authed(({ user, url }) =>
        HttpResponse.json(
          needsYou(user, url.searchParams.get('date') ?? new Date().toISOString().slice(0, 10)),
        ),
      ),
    ),
    http.post(
      '/api/needs-you/updates/clear',
      authed(async ({ request, user }) => {
        const body = (await request.json()) as { date?: string }
        const before = marks.get(user.email) ?? emptyForYouState()
        marks.set(
          user.email,
          markForYou(before, NEEDS_YOU_UPDATES_KEY, { action: 'done' }, new Date()),
        )
        return HttpResponse.json(needsYou(user, body.date ?? new Date().toISOString().slice(0, 10)))
      }),
    ),
    // Nudge (docs/PLAN-waiting.md R5): the demo keeps no comment, but the wait leaves the list.
    http.post(
      '/api/needs-you/:key/nudge',
      authed(async ({ request, user, params }) => {
        const body = (await request.json()) as { date?: string }
        const key = String(params.key)
        if (!key.startsWith('wait:')) return error(400, 'bad_request', 'Only a wait can be nudged')
        const before = marks.get(user.email) ?? emptyForYouState()
        marks.set(user.email, markForYou(before, key, { action: 'done' }, new Date()))
        return HttpResponse.json(needsYou(user, body.date ?? new Date().toISOString().slice(0, 10)))
      }),
    ),
    http.post(
      '/api/needs-you/:key',
      authed(async ({ request, user, params }) => {
        const body = (await request.json()) as {
          action?: string
          when?: 'tomorrow' | 'monday'
          zone?: string
          date?: string
        }
        const key = String(params.key)
        const date = body.date ?? new Date().toISOString().slice(0, 10)
        const now = new Date()
        const before = marks.get(user.email) ?? emptyForYouState()
        if (body.action === 'done' && key.startsWith('due:')) {
          const task = deps.dueTasks?.(user, date).find((t) => t.id === key.slice(4))
          if (!task) return error(404, 'not_found', 'That task isn’t due any more')
          deps.completeTask?.(task.space, task.id, user)
          return HttpResponse.json(needsYou(user, date))
        }
        let next: ForYouState
        if (body.action === 'later') {
          const until = laterUntil(
            body.when === 'monday' ? 'monday' : 'tomorrow',
            now,
            body.zone ?? 'UTC',
          )
          next = markForYou(before, key, { action: 'later', until: until.toISOString() }, now)
        } else if (body.action === 'seen' || body.action === 'done' || body.action === 'undone') {
          next = markForYou(before, key, { action: body.action }, now)
        } else {
          return error(400, 'bad_request', 'Unknown action')
        }
        marks.set(user.email, next)
        return HttpResponse.json(needsYou(user, date))
      }),
    ),
    http.get(
      '/api/comments/members',
      authed(({ user }) => HttpResponse.json({ members: members(user) })),
    ),
    http.get(
      '/api/comments',
      authed(({ user, url }) => {
        const space = url.searchParams.get('space') ?? ''
        const path = url.searchParams.get('path') ?? ''
        if (space !== 'team' || !path.endsWith('.md') || !exists(path)) {
          return HttpResponse.json({ canComment: false, comments: [] })
        }
        const { list } = threadOf(path)
        return HttpResponse.json({ canComment: true, comments: list.map((c) => view(c, user)) })
      }),
    ),
    http.post(
      '/api/comments',
      authed(async ({ request, user }) => {
        const body = (await request.json()) as {
          space?: string
          path?: string
          text?: string
          quote?: string
        }
        const text = (body.text ?? '').trim()
        if (body.space !== 'team') {
          return error(403, 'forbidden', 'Comments are for the team space')
        }
        if (!body.path || !exists(body.path)) {
          return error(404, 'not_found', 'Save this before commenting on it')
        }
        if (!text || text.length > MAX_COMMENT) {
          return error(400, 'bad_request', 'Write a comment first')
        }
        const { item, list } = threadOf(body.path)
        const all = members(user)
        const comment: Stored = {
          id: nextId(),
          item,
          author: user.email,
          name: all.find((m) => m.email === user.email)?.name ?? user.name,
          created: new Date().toISOString(),
          edited: null,
          text,
          quote: body.quote?.trim().slice(0, MAX_COMMENT_QUOTE) || null,
          mentions: mentionedEmails(text, all),
          via: null,
        }
        list.push(comment)
        changed(comment)
        return HttpResponse.json(view(comment, user), { status: 201 })
      }),
    ),
    http.patch(
      '/api/comments/:item/:id',
      authed(async ({ request, user, params }) => {
        const comment = find(String(params.item), String(params.id))
        if (!comment) return error(404, 'not_found', 'That comment is gone')
        if (comment.author !== user.email) {
          return error(403, 'forbidden', 'Only its author can edit a comment')
        }
        const text = ((await request.json()) as { text?: string }).text?.trim() ?? ''
        if (!text) return error(400, 'bad_request', 'Write a comment first')
        comment.text = text
        comment.edited = new Date().toISOString()
        comment.mentions = mentionedEmails(text, members(user))
        changed(comment)
        return HttpResponse.json(view(comment, user))
      }),
    ),
    http.delete(
      '/api/comments/:item/:id',
      authed(({ user, params }) => {
        const list = threads.get(String(params.item))
        const comment = list?.find((c) => c.id === String(params.id))
        if (!list || !comment) return error(404, 'not_found', 'That comment is gone')
        if (comment.author !== user.email) {
          return error(403, 'forbidden', 'Only its author can delete a comment')
        }
        list.splice(list.indexOf(comment), 1)
        changed(comment)
        return new HttpResponse(null, { status: 204 })
      }),
    ),
  ]
}
