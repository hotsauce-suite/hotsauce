import { describe, expect, it } from 'vitest'
import {
  duplicateFiles,
  isSnoozed,
  MAX_TIDY_RUNS,
  parseTidyFile,
  pruneTidyFile,
  serializeTidyFile,
  snoozeUntil,
  staleLinks,
  staleTasks,
  type TidyFile,
  type TidyFileCandidate,
  type TidyLinkCandidate,
  type TidyTaskCandidate,
  tidyLabel,
  untrashedPath,
} from './tidy.js'

const ME = 'Me@Example.test'
const NOW = new Date('2026-12-12T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()

/** A small seeded random source, so the property checks are repeatable. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T

describe('the tidy file (R1)', () => {
  it('reads anything it does not understand as empty', () => {
    for (const bad of ['', 'nope', '[]', '{"schema":2}', 'null', '{"schema":1,"runs":"x"}']) {
      expect(parseTidyFile(bad)).toEqual({ schema: 1, snoozed: {}, runs: [] })
    }
  })

  it('drops broken runs, items and snoozes but keeps the good ones', () => {
    const file = parseTidyFile({
      schema: 1,
      snoozed: { links: '2027-01-01T00:00:00.000Z', boards: '2027-01-01T00:00:00Z', tasks: 'x' },
      runs: [
        {
          id: 'r1',
          app: 'tasks',
          at: '2026-12-01T00:00:00Z',
          items: [
            { space: 'team', id: 'T1', title: 'Old', trash: '.trash/2026-12-01/tasks/T1.md' },
            { space: '', id: 'T2' },
            'junk',
          ],
        },
        { id: 'r2', app: 'boards', at: '2026-12-01T00:00:00Z', items: [] },
        { id: 'r3', app: 'links', at: 'never', items: [] },
      ],
    })
    expect(file.snoozed).toEqual({ links: '2027-01-01T00:00:00.000Z' })
    expect(file.runs).toEqual([
      {
        id: 'r1',
        app: 'tasks',
        at: '2026-12-01T00:00:00Z',
        items: [{ space: 'team', id: 'T1', title: 'Old', trash: '.trash/2026-12-01/tasks/T1.md' }],
      },
    ])
  })

  it('round-trips and serializes stably (property)', () => {
    const r = rng(7)
    for (let n = 0; n < 200; n++) {
      const runs = Array.from({ length: Math.floor(r() * 5) }, (_, i) => ({
        id: `run${n}-${i}`,
        app: pick(r, ['links', 'tasks', 'files'] as const),
        at: daysAgo(Math.floor(r() * 40)),
        items: Array.from({ length: Math.floor(r() * 4) }, (_, j) => ({
          space: pick(r, ['team', 'personal-me']),
          id: `I${j}`,
          title: `Item ${j}`,
          ...(r() < 0.5 ? { trash: `.trash/2026-12-0${j}/tasks/I${j}.md` } : {}),
        })),
        ...(r() < 0.3 ? { undone: daysAgo(0) } : {}),
      }))
      const file: TidyFile = {
        schema: 1,
        snoozed: r() < 0.5 ? { files: daysAgo(-3) } : {},
        runs,
      }
      const text = serializeTidyFile(file)
      expect(text.endsWith('\n')).toBe(true)
      const back = parseTidyFile(text)
      expect(serializeTidyFile(back)).toBe(text)
      expect(back.runs).toHaveLength(runs.length)
    }
  })

  it('prunes batches past 30 days, passed snoozes, and keeps at most MAX_TIDY_RUNS', () => {
    const runs = Array.from({ length: MAX_TIDY_RUNS + 10 }, (_, i) => ({
      id: `r${i}`,
      app: 'links' as const,
      at: daysAgo(i % 2 ? 31 : 1),
      items: [],
    }))
    const many = Array.from({ length: MAX_TIDY_RUNS + 5 }, (_, i) => ({
      id: `n${i}`,
      app: 'links' as const,
      at: daysAgo(1),
      items: [],
    }))
    const pruned = pruneTidyFile(
      { schema: 1, snoozed: { links: daysAgo(1), tasks: daysAgo(-1) }, runs: [...runs, ...many] },
      NOW,
    )
    expect(pruned.snoozed).toEqual({ tasks: daysAgo(-1) })
    expect(pruned.runs).toHaveLength(MAX_TIDY_RUNS)
    expect(pruned.runs.every((x) => x.at === daysAgo(1))).toBe(true)
  })

  it('snoozes for 30 days', () => {
    const file: TidyFile = { schema: 1, snoozed: { links: snoozeUntil(NOW) }, runs: [] }
    expect(isSnoozed(file, 'links', new Date(NOW.getTime() + 29 * 86_400_000))).toBe(true)
    expect(isSnoozed(file, 'links', new Date(NOW.getTime() + 31 * 86_400_000))).toBe(false)
    expect(isSnoozed(file, 'tasks', NOW)).toBe(false)
  })
})

describe('the rules (R2)', () => {
  const link = (n: number, over: Partial<TidyLinkCandidate> = {}): TidyLinkCandidate => ({
    space: 'team',
    id: `L${String(n).padStart(3, '0')}`,
    savedBy: 'me@example.test',
    saved: daysAgo(90),
    archived: false,
    opened: false,
    ...over,
  })

  it('links: only my own, never-opened, not-done saves from 60+ days ago, oldest first', () => {
    const picked = staleLinks(
      [
        link(1, { saved: daysAgo(61) }),
        link(2, { saved: daysAgo(59) }),
        link(3, { savedBy: 'you@example.test' }),
        link(4, { archived: true }),
        link(5, { opened: true }),
        link(6, { saved: daysAgo(200) }),
        link(7, { saved: 'garbage' }),
      ],
      ME,
      NOW,
    )
    expect(picked.map((l) => l.id)).toEqual(['L006', 'L001'])
  })

  it('links: every pick passes the rule and every rule-passer is picked (property)', () => {
    const r = rng(11)
    for (let n = 0; n < 100; n++) {
      const all = Array.from({ length: 30 }, (_, i) =>
        link(i, {
          savedBy: pick(r, ['me@example.test', 'you@example.test']),
          saved: daysAgo(Math.floor(r() * 120)),
          archived: r() < 0.2,
          opened: r() < 0.2,
        }),
      )
      const picked = new Set(staleLinks(all, ME, NOW).map((l) => l.id))
      for (const l of all) {
        const ok =
          l.savedBy === 'me@example.test' &&
          !l.archived &&
          !l.opened &&
          Date.parse(l.saved) <= NOW.getTime() - 60 * 86_400_000
        expect(picked.has(l.id)).toBe(ok)
      }
    }
  })

  const task = (n: number, over: Partial<TidyTaskCandidate> = {}): TidyTaskCandidate => ({
    space: 'team',
    id: `T${String(n).padStart(3, '0')}`,
    status: 'open',
    due: null,
    recur: null,
    createdBy: 'me@example.test',
    assignee: null,
    created: daysAgo(45),
    ...over,
  })

  it('tasks: my open, undated, non-repeating tasks from 30+ days ago, not given to others', () => {
    const picked = staleTasks(
      [
        task(1),
        task(2, { status: 'done' }),
        task(3, { due: '2026-12-30' }),
        task(4, { recur: 'every week' }),
        task(5, { createdBy: 'you@example.test' }),
        task(6, { assignee: 'you@example.test' }),
        task(7, { assignee: 'ME@example.test', created: daysAgo(100) }),
        task(8, { created: daysAgo(29) }),
      ],
      ME,
      NOW,
    )
    expect(picked.map((t) => t.id)).toEqual(['T007', 'T001'])
  })

  const file = (n: number, over: Partial<TidyFileCandidate> = {}): TidyFileCandidate => ({
    space: 'team',
    id: `F${String(n).padStart(3, '0')}`,
    folder: '',
    sha256: 'a'.repeat(64),
    createdBy: 'me@example.test',
    createdAt: daysAgo(10 - n),
    deleteAfter: null,
    ...over,
  })

  it('files: every extra copy in the same space, keeping the oldest', () => {
    const picked = duplicateFiles(
      [
        file(3),
        file(1),
        file(2),
        file(4, { space: 'personal-me' }),
        file(5, { sha256: 'b'.repeat(64) }),
        file(6, { createdBy: 'you@example.test' }),
        file(7, { deleteAfter: daysAgo(-1) }),
        file(8, { folder: 'Links' }),
        file(9, { folder: 'Forms/Intake' }),
      ],
      ME,
    )
    expect(picked.map((f) => f.id)).toEqual(['F002', 'F003'])
  })

  it('files: exactly one copy of each group stays (property)', () => {
    const r = rng(5)
    for (let n = 0; n < 100; n++) {
      const all = Array.from({ length: 25 }, (_, i) =>
        file(i, {
          space: pick(r, ['team', 'personal-me']),
          sha256: pick(r, ['a', 'b', 'c']).repeat(64),
          createdAt: daysAgo(Math.floor(r() * 50)),
        }),
      )
      const extra = new Set(duplicateFiles(all, ME).map((f) => f.id))
      const groups = new Map<string, number>()
      for (const f of all) {
        const k = `${f.space}/${f.sha256}`
        groups.set(k, (groups.get(k) ?? 0) + (extra.has(f.id) ? 0 : 1))
      }
      for (const kept of groups.values()) expect(kept).toBe(1)
    }
  })

  it('names each suggestion in plain words', () => {
    expect(tidyLabel('links', 14)).toBe('14 pages unread for 2 months')
    expect(tidyLabel('tasks', 1)).toBe('1 task with no date for 30 days')
    expect(tidyLabel('files', 3)).toBe('3 duplicate copies of your files')
  })

  it('finds where a trashed file came from', () => {
    expect(untrashedPath('.trash/2026-12-12/tasks/T1.md')).toBe('tasks/T1.md')
    expect(untrashedPath('.trash/2026-12-12-ABCDEFGH/files/F1.md')).toBe('files/F1.md')
    expect(untrashedPath('tasks/T1.md')).toBeNull()
    expect(untrashedPath('.trash/x/../secrets.md')).toBeNull()
  })
})
