import { createHash } from 'node:crypto'
import { newTaskFile, patchFrontmatter } from '@hotsauce/format'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { Index, type IndexFile } from '../index/index.js'
import type { Space } from '../spaces/index.js'
import { type TaskFilter, Tasks } from './service.js'

// Task lists read every task in each visible space from the index. They keep each space's parsed
// tasks until the index says that space changed.

const ALICE: Principal = {
  userId: 'u-alice',
  email: 'alice@example.test',
  name: 'Alice',
  handle: 'alice',
  isAdmin: false,
}
const BOB = 'bob@example.test'
const SPACES: Space[] = [
  { name: 'team', kind: 'team', label: 'Team' },
  { name: 'alice', kind: 'personal', label: 'Personal' },
]

const oid = (s: string) => createHash('sha1').update(s).digest('hex')
/** Task ids are 26 capitals and digits. */
const idOf = (n: number) => String(n).padStart(26, '0')

let index: Index
let now: Date

function service(): Tasks {
  const git = {
    readFile: async () => {
      throw new HotsauceError('not_found', 'Lists never read git')
    },
  }
  return new Tasks({
    git: git as never,
    index,
    spaces: {
      visibleSpaces: async () => SPACES,
      canAccess: (_p, space) => space === 'team' || space === 'alice',
    },
    syncer: { afterHeadChanged: async () => {} },
    now: () => now,
    log: () => {},
  })
}

function task(n: number, extra: Record<string, unknown> = {}): IndexFile {
  const file = newTaskFile({
    id: idOf(n),
    title: `Task ${n}`,
    createdBy: n % 3 === 0 ? ALICE.email : BOB,
    ...(n % 2 === 0 ? { assignee: ALICE.email } : n % 5 === 0 ? { assignee: BOB } : {}),
    ...(n % 4 === 0 ? { due: `2026-11-${String((n % 28) + 1).padStart(2, '0')}` } : {}),
    ...(n % 7 === 0 ? { project: `Project ${n % 3}` } : {}),
    ...(n % 6 === 0 ? { labels: ['seed', `l${n % 3}`] } : {}),
    ...(n % 9 === 0
      ? { source: { kind: 'meeting', space: 'team', path: 'meetings/m.md', text: `Item ${n}` } }
      : {}),
    created: '2026-11-01T00:00:00Z',
  })
  let content = file.text
  if (n % 5 === 0) content = patchFrontmatter(content, { status: 'done' })
  if (Object.keys(extra).length > 0) content = patchFrontmatter(content, extra)
  return { path: file.path, content, blobOid: oid(content) }
}

const FILTERS: TaskFilter[] = [
  {},
  { status: 'all' },
  { status: 'done' },
  { mine: true },
  { status: 'open', mine: true },
  { status: 'open', mine: true, dueBefore: '2026-11-15' },
  { dueBefore: '2026-11-20', status: 'all' },
  { project: 'Project 1' },
  { project: '' },
  { project: 'Project 0', status: 'all', mine: true },
  { space: 'alice' },
]

beforeEach(() => {
  index = new Index(':memory:')
  index.upsertSpace({ name: 'team', kind: 'team', ownerEmail: null })
  index.upsertSpace({ name: 'alice', kind: 'personal', ownerEmail: ALICE.email })
  now = new Date('2026-11-11T12:00:00Z')
  index.upsertFiles(
    'team',
    Array.from({ length: 60 }, (_, n) => task(n)),
  )
  index.upsertFiles(
    'alice',
    Array.from({ length: 30 }, (_, n) => task(n + 100)),
  )
})

afterEach(() => index.close())

const ids = async (tasks: Tasks, filter: TaskFilter = {}) =>
  (await tasks.list(ALICE, filter)).map((t) => t.id)

describe('Task lists, from parsed tasks kept per space', () => {
  it('list exactly what a fresh read of the index lists, for every filter', async () => {
    const warm = service()
    for (const filter of FILTERS) await warm.list(ALICE, filter)
    for (const filter of FILTERS) {
      expect(await warm.list(ALICE, filter), JSON.stringify(filter)).toEqual(
        await service().list(ALICE, filter),
      )
    }
    expect(await warm.projects(ALICE)).toEqual(await service().projects(ALICE))
    expect([...(await warm.importedRefs(ALICE, 'todoist'))]).toEqual([
      ...(await service().importedRefs(ALICE, 'todoist')),
    ])
  })

  it('read the index once per space until that space changes', async () => {
    const tasks = service()
    const listFiles = vi.spyOn(index, 'listFiles')
    const taskReads = () => listFiles.mock.calls.filter(([o]) => o.kind === 'task').length
    await tasks.list(ALICE, { status: 'open', mine: true })
    expect(taskReads()).toBe(2)
    await tasks.list(ALICE, { status: 'all' })
    await tasks.projects(ALICE)
    expect(taskReads()).toBe(2)
    // A change in one space reads only that space again.
    index.upsertFiles('alice', [task(500)])
    await tasks.list(ALICE)
    expect(listFiles.mock.calls.filter(([o]) => o.kind === 'task').map(([o]) => o.space)).toEqual([
      'team',
      'alice',
      'alice',
    ])
  })

  it('show a new, an edited and a deleted task on the next list', async () => {
    const tasks = service()
    const before = await ids(tasks, { status: 'all' })
    index.upsertFiles('team', [task(900)])
    expect(await ids(tasks, { status: 'all' })).toContain(idOf(900))

    const edited = task(2, { title: 'Renamed', status: 'done' })
    index.upsertFiles('team', [edited])
    const all = await tasks.list(ALICE, { status: 'all' })
    expect(all.find((t) => t.id === idOf(2))).toMatchObject({
      title: 'Renamed',
      status: 'done',
      blobOid: edited.blobOid,
    })
    expect(await ids(tasks, { status: 'open' })).not.toContain(idOf(2))

    index.removeFiles('team', [task(4).path])
    const after = await ids(tasks, { status: 'all' })
    expect(after).not.toContain(idOf(4))
    expect(after).toHaveLength(before.length)
  })

  it('show a reindexed space as it now is', async () => {
    const tasks = service()
    expect(await ids(tasks, { space: 'alice', status: 'all' })).toHaveLength(30)
    index.reindexSpace('alice', [task(100, { title: 'Kept' }), task(700)])
    const listed = await tasks.list(ALICE, { space: 'alice', status: 'all' })
    expect(listed.map((t) => [t.id, t.title])).toEqual(
      expect.arrayContaining([
        [idOf(100), 'Kept'],
        [idOf(700), 'Task 700'],
      ]),
    )
    expect(listed).toHaveLength(2)
  })

  it('hand out tasks a caller can change without changing the next list', async () => {
    const tasks = service()
    const first = await tasks.list(ALICE, { status: 'all' })
    const labelled = first.find((t) => t.labels.length > 0)
    const sourced = first.find((t) => t.source !== null)
    expect(labelled && sourced).toBeTruthy()
    labelled?.labels.push('changed')
    if (labelled) labelled.title = 'Changed'
    const again = await tasks.list(ALICE, { status: 'all' })
    const same = again.find((t) => t.id === labelled?.id)
    expect(same?.labels).not.toContain('changed')
    expect(same?.title).not.toBe('Changed')
    expect(again.find((t) => t.id === sourced?.id)?.source).toEqual(sourced?.source)
  })
})
