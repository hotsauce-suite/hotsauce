import { describe, expect, it, vi } from 'vitest'
import type { Principal } from '../auth/index.js'
import { mentionFor, Waiting } from './service.js'

// Who's waiting on me (docs/PLAN-waiting.md R1 to R3) over a faked index.

const ME = 'bob@example.test'
const ALICE = 'alice@example.test'
const CAROL = 'carol@example.test'
const bob = { email: ME, name: 'Bob' } as unknown as Principal
const TASK = '01JD3Z6Q8W8Y5G2N4K7M9P0R1S'
let n = 0

const comment = (
  item: string,
  author: string,
  created: string,
  mentions: string[],
  body = 'hi',
) => ({
  path: `.hearth/comments/${item}/c${n}.md`,
  body,
  frontmatter: {
    id: `01JD3Z6Q8W8Y5G2N4K7M9P0R${String(n++).padStart(2, '0')}`,
    type: 'comment',
    item,
    author,
    created,
    mentions,
  },
})

function setup(comments: ReturnType<typeof comment>[], tasks: Record<string, unknown>[] = []) {
  const add = vi.fn(async () => ({}))
  const members = [
    { email: ME, name: 'Bob', handle: 'bob' },
    { email: ALICE, name: 'Alice Smith', handle: 'alice' },
    { email: CAROL, name: 'Carol', handle: 'carol' },
  ]
  const taskRows = tasks.map((fm) => ({
    path: `tasks/${fm.id}.md`,
    title: fm.title,
    frontmatter: fm,
  }))
  const waiting = new Waiting({
    index: {
      commentsAround: () => comments as never,
      getFile: (_s: string, path: string) =>
        (taskRows.find((r) => r.path === path) ?? null) as never,
      fileById: (_s: string, id: string) =>
        ({ path: `docs/${id}.md`, title: `Doc ${id}`, kind: 'docs' }) as never,
    },
    tasks: {
      parsedTasks: () =>
        taskRows.map((r) => ({
          space: 'team',
          path: r.path,
          id: String(r.frontmatter.id),
          blobOid: '',
          fm: r.frontmatter as never,
        })),
    },
    comments: { add: add as never, members: async () => members },
    names: async () => ({}),
  })
  return { waiting, add }
}

const DAY = { date: '2026-12-11', zone: 'UTC' }

describe('waits from mentions (R1, R2)', () => {
  it('lists both directions until the person named comments after', async () => {
    const { waiting } = setup([
      comment('d1', ME, '2026-12-07T10:00:00Z', [ALICE], '@Alice Smith budget?'),
      comment('d2', ALICE, '2026-12-08T10:00:00Z', [ME], '@Bob your turn'),
      // Carol answered Bob's earlier question on d3.
      comment('d3', ME, '2026-12-07T10:00:00Z', [CAROL]),
      comment('d3', CAROL, '2026-12-07T11:00:00Z', []),
      // Naming yourself is no wait.
      comment('d4', ME, '2026-12-07T10:00:00Z', [ME]),
    ])
    const waits = await waiting.list(bob, DAY)
    expect(waits.map((w) => [w.direction, w.item, w.who.name, w.workdays, w.readyToNudge])).toEqual(
      [
        ['on_others', 'd1', 'Alice Smith', 4, true],
        ['on_me', 'd2', 'Alice Smith', 3, true],
      ],
    )
    expect(waits[0]).toMatchObject({ text: '@Alice Smith budget?', url: '/docs/team/docs/d1.md' })
  })

  it('starts over from the newest comment naming them, and a reply before it doesn’t count', async () => {
    const { waiting } = setup([
      comment('d1', ME, '2026-12-01T10:00:00Z', [ALICE]),
      comment('d1', ALICE, '2026-12-02T10:00:00Z', []),
      comment('d1', ME, '2026-12-10T10:00:00Z', [ALICE], 'again'),
    ])
    const [w] = await waiting.list(bob, DAY)
    expect(w).toMatchObject({
      since: '2026-12-10T10:00:00Z',
      text: 'again',
      workdays: 1,
      readyToNudge: false,
    })
  })
})

describe('waits from tasks (R1 to R3)', () => {
  const task = (over: Record<string, unknown>) => ({
    id: TASK,
    type: 'task',
    title: 'Read the contract',
    status: 'open',
    assignee: ALICE,
    created: '2026-12-07T09:00:00Z',
    created_by: ME,
    ...over,
  })

  it('a task I assigned waits until it is done; the assignee’s comment is a reply', async () => {
    expect((await setup([], [task({})]).waiting.list(bob, DAY)).map((w) => w.why)).toEqual(['task'])
    expect(await setup([], [task({ status: 'done' })]).waiting.list(bob, DAY)).toEqual([])
    const replied = setup([comment(TASK, ALICE, '2026-12-08T09:00:00Z', [])], [task({})])
    expect(await replied.waiting.list(bob, DAY)).toEqual([])
  })

  it('a due date decides when it is ready, and a mention on it makes one wait', async () => {
    const { waiting } = setup(
      [comment(TASK, ME, '2026-12-09T09:00:00Z', [ALICE], 'any news?')],
      [task({ due: '2026-12-20' })],
    )
    const waits = await waiting.list(bob, DAY)
    expect(waits).toHaveLength(1)
    expect(waits[0]).toMatchObject({
      why: 'task',
      due: '2026-12-20',
      readyToNudge: false,
      text: 'any news?',
    })
    const late = await waiting.list(bob, { date: '2026-12-21' })
    expect(late[0]?.readyToNudge).toBe(true)
  })

  it('a finished task ends its mentions too', async () => {
    const { waiting } = setup(
      [comment(TASK, ME, '2026-12-01T09:00:00Z', [CAROL])],
      [task({ status: 'done' })],
    )
    expect(await waiting.list(bob, DAY)).toEqual([])
  })
})

describe('nudge (R5)', () => {
  it('adds the reminder naming them so the mention reaches only them', async () => {
    const { waiting, add } = setup([comment('d1', ME, '2026-12-01T10:00:00Z', [ALICE])])
    await waiting.nudge(bob, 'd1', ALICE, DAY)
    expect(add).toHaveBeenCalledWith(bob, {
      space: 'team',
      path: 'docs/d1.md',
      text: '@Alice Smith, a gentle nudge on this one when you get a moment.',
    })
    await expect(waiting.nudge(bob, 'd1', CAROL, DAY)).rejects.toThrow(/not waiting/)
  })

  it('refuses a wait not ready yet, and one on someone who has left', async () => {
    const early = setup([comment('d1', ME, '2026-12-10T10:00:00Z', [ALICE])])
    await expect(early.waiting.nudge(bob, 'd1', ALICE, DAY)).rejects.toThrow(/not waiting/)
    const gone = setup([comment('d2', ME, '2026-12-01T10:00:00Z', ['dana@example.test'])])
    expect(await gone.waiting.list(bob, DAY)).toEqual([])
  })

  it('a nudge on a late task takes it off until 3 more workdays pass', async () => {
    const late = {
      id: TASK,
      type: 'task',
      title: 'Late',
      status: 'open',
      assignee: ALICE,
      due: '2026-12-05',
      created: '2026-12-01T09:00:00Z',
      created_by: ME,
    }
    const before = setup([], [late])
    expect((await before.waiting.list(bob, DAY))[0]?.readyToNudge).toBe(true)
    const after = setup([comment(TASK, ME, '2026-12-11T10:00:00Z', [ALICE], 'nudge')], [late])
    expect((await after.waiting.list(bob, DAY))[0]?.readyToNudge).toBe(false)
    expect((await after.waiting.list(bob, { date: '2026-12-16' }))[0]?.readyToNudge).toBe(true)
  })

  it('falls back to a handle when a name is shared', () => {
    const twins = [
      { email: 'a@x.test', name: 'Sam', handle: 'sam-a' },
      { email: 'b@x.test', name: 'Sam', handle: 'sam-b' },
    ]
    expect(mentionFor('a@x.test', twins)).toBe('@sam-a')
  })
})
