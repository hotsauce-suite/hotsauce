import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { Index, type IndexFile } from '../index/index.js'
import type { Space } from '../spaces/index.js'
import { Tasks } from '../tasks/service.js'
import { Waiting } from './service.js'

// Who's waiting on me reads the team's tasks through Tasks' parsed records, kept until the index
// says the team space changed, over a real index.

const ME = 'bob@example.test'
const ALICE = 'alice@example.test'
const CAROL = 'carol@example.test'
const bob = { userId: 'u-bob', email: ME, name: 'Bob', handle: 'bob', isAdmin: false } as Principal
const MEMBERS = [
  { email: ME, name: 'Bob', handle: 'bob' },
  { email: ALICE, name: 'Alice Smith', handle: 'alice' },
  { email: CAROL, name: 'Carol', handle: 'carol' },
]
const SPACES: Space[] = [{ name: 'team', kind: 'team', label: 'Team' }]
const DAY = { date: '2026-12-11', zone: 'UTC' }

/** Ids are 26 capitals and digits. */
const idOf = (n: number) => String(n).padStart(26, '0')
const oid = (s: string) => createHash('sha1').update(s).digest('hex')

function file(path: string, fm: Record<string, unknown>, body = ''): IndexFile {
  const yaml = Object.entries(fm)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join('\n')
  const content = `---\n${yaml}\n---\n${body}\n`
  return { path, content, blobOid: oid(content) }
}

function task(n: number, over: Record<string, unknown> = {}): IndexFile {
  return file(`tasks/${idOf(n)}.md`, {
    id: idOf(n),
    type: 'task',
    title: `Task ${n}`,
    status: 'open',
    created: `2026-12-0${(n % 9) + 1}T09:00:00Z`,
    created_by: ME,
    assignee: ALICE,
    ...over,
  })
}

let c = 0
function comment(item: string, author: string, created: string, mentions: string[], body = 'hi') {
  const id = `7${String(c++).padStart(25, '0')}`
  return file(
    `.hearth/comments/${item}/${id}.md`,
    {
      id,
      type: 'comment',
      item,
      author,
      created,
      mentions,
    },
    body,
  )
}

let index: Index

function services() {
  const tasks = new Tasks({
    git: {
      readFile: async () => {
        throw new HotsauceError('not_found', 'Waiting never reads git')
      },
    } as never,
    index,
    spaces: { visibleSpaces: async () => SPACES, canAccess: () => true },
    syncer: { afterHeadChanged: async () => {} },
    log: () => {},
  })
  const waiting = new Waiting({
    index,
    tasks,
    comments: { add: vi.fn(async () => ({})) as never, members: async () => MEMBERS },
    names: async () => ({}),
  })
  return { tasks, waiting }
}

const summary = async (waiting: Waiting) =>
  (await waiting.list(bob, DAY)).map((w) => [w.direction, w.item, w.why, w.who.email, w.since])

beforeEach(() => {
  index = new Index(':memory:')
  index.upsertSpace({ name: 'team', kind: 'team', ownerEmail: null })
  index.upsertFiles('team', [
    // I assigned these to Alice: waits on others.
    task(1),
    task(2, { due: '2026-12-20' }),
    task(3, { status: 'done' }),
    // Alice assigned these to me: waits on me.
    task(4, { created_by: ALICE, assignee: ME }),
    task(5, { created_by: ALICE, assignee: ME.toUpperCase() }),
    // Not between me and anyone, or not assigned.
    task(6, { created_by: ALICE, assignee: CAROL }),
    task(7, { assignee: undefined }),
    task(8, { assignee: ME }),
    // Alice replied on task 9 after I asked, so it no longer waits.
    task(9),
    // Assigned to someone who has left.
    task(10, { assignee: 'dana@example.test' }),
    // Malformed: no status, a bad status, no created_by.
    task(11, { status: undefined }),
    task(12, { status: 'later' }),
    task(13, { created_by: undefined }),
    // No id: none in the frontmatter, or a file name that isn't one.
    task(14, { id: undefined }),
    file('tasks/not-an-id.md', {
      id: 'not-an-id',
      type: 'task',
      title: 'Odd',
      status: 'open',
      created: '2026-12-01T09:00:00Z',
      created_by: ME,
      assignee: ALICE,
    }),
    // Not a task at all.
    file('tasks/notes.md', { title: 'Notes' }),
    // A doc, mentioned below.
    file(`docs/${idOf(500)}.md`, { id: idOf(500), title: 'Budget' }, '# Budget'),
    comment(idOf(9), ME, '2026-12-09T08:00:00Z', [ALICE], 'ready?'),
    comment(idOf(9), ALICE, '2026-12-10T09:00:00Z', []),
    comment(idOf(500), ME, '2026-12-08T10:00:00Z', [ALICE], '@Alice Smith budget?'),
    comment(idOf(500), CAROL, '2026-12-09T10:00:00Z', [ME], '@Bob your turn'),
    // A mention on a finished task ends with it; one on an open task is that task's wait.
    comment(idOf(3), ME, '2026-12-09T10:00:00Z', [ALICE], 'any news?'),
    comment(idOf(2), ME, '2026-12-09T11:00:00Z', [ALICE], 'still on?'),
  ])
})

afterEach(() => index.close())

describe("Who's waiting on me, from the team's parsed tasks", () => {
  it('lists the same waits, in the same order, with the same fields', async () => {
    const { waiting } = services()
    const waits = await waiting.list(bob, DAY)
    expect(
      waits.map((w) => [w.direction, w.item, w.why, w.who.email, w.since, w.text, w.due]),
    ).toEqual([
      ['on_others', idOf(1), 'task', ALICE, '2026-12-02T09:00:00Z', null, null],
      ['on_me', idOf(4), 'task', ALICE, '2026-12-05T09:00:00Z', null, null],
      ['on_me', idOf(5), 'task', ALICE, '2026-12-06T09:00:00Z', null, null],
      [
        'on_others',
        idOf(500),
        'mention',
        ALICE,
        '2026-12-08T10:00:00Z',
        '@Alice Smith budget?',
        null,
      ],
      ['on_me', idOf(500), 'mention', CAROL, '2026-12-09T10:00:00Z', '@Bob your turn', null],
      ['on_others', idOf(2), 'task', ALICE, '2026-12-09T11:00:00Z', 'still on?', '2026-12-20'],
    ])
    expect(waits[0]).toEqual({
      direction: 'on_others',
      item: idOf(1),
      title: 'Task 1',
      url: `/tasks/item/team/${idOf(1)}`,
      why: 'task',
      who: { email: ALICE, name: 'Alice Smith' },
      since: '2026-12-02T09:00:00Z',
      text: null,
      due: null,
      workdays: 7,
      readyToNudge: true,
    })
    expect(waits[5]).toMatchObject({
      title: 'Task 2',
      text: 'still on?',
      due: '2026-12-20',
      workdays: 2,
      readyToNudge: false,
    })
    expect(waits[3]).toMatchObject({ title: 'Budget', text: '@Alice Smith budget?' })
    // A second call, from the kept tasks, lists the same.
    expect(await waiting.list(bob, DAY)).toEqual(waits)
  })

  it('reads the team’s task rows once until the team space changes', async () => {
    const { waiting } = services()
    const listFiles = vi.spyOn(index, 'listFiles')
    const taskReads = () => listFiles.mock.calls.filter(([o]) => o.kind === 'task').length
    await waiting.list(bob, DAY)
    expect(taskReads()).toBe(1)
    await waiting.list(bob, DAY)
    await waiting.list(bob, { date: '2026-12-21' })
    expect(taskReads()).toBe(1)
    index.upsertFiles('team', [task(20)])
    await waiting.list(bob, DAY)
    expect(taskReads()).toBe(2)
  })

  it('shows a new, an edited and a completed task on the next call', async () => {
    const { waiting } = services()
    await summary(waiting)
    index.upsertFiles('team', [task(30, { created: '2026-12-10T08:00:00Z' })])
    expect(await summary(waiting)).toContainEqual([
      'on_others',
      idOf(30),
      'task',
      ALICE,
      '2026-12-10T08:00:00Z',
    ])
    // Handed to Carol instead: the wait is on her now, under the new title.
    index.upsertFiles('team', [task(1, { assignee: CAROL, title: 'Renamed' })])
    const edited = await waiting.list(bob, DAY)
    expect(edited.find((w) => w.item === idOf(1))).toMatchObject({
      title: 'Renamed',
      who: { email: CAROL, name: 'Carol' },
    })
    index.upsertFiles('team', [task(4, { created_by: ALICE, assignee: ME, status: 'done' })])
    expect((await summary(waiting)).map(([, item]) => item)).not.toContain(idOf(4))
  })
})
