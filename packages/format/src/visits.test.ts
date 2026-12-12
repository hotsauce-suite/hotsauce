import { describe, expect, it } from 'vitest'
import {
  catchUpSince,
  type DocCommit,
  MAX_VISITS,
  parseVisits,
  recordVisit,
  serializeVisits,
  visitKey,
} from './visits.js'

const oid = (n: number) => n.toString(16).padStart(40, '0')
const at = (h: number) => new Date(Date.UTC(2026, 11, 1, h)).toISOString()
const commit = (n: number, email: string, via = false): DocCommit => ({
  oid: oid(n),
  email,
  date: at(n),
  via,
})
const ME = 'me@example.test'

describe('visits file (R1)', () => {
  it('reads what it wrote', () => {
    const state = recordVisit(parseVisits(''), visitKey('team', 'doc1'), oid(1), new Date(at(1)))
    expect(parseVisits(serializeVisits(state))).toEqual(state)
  })

  it('reads anything it does not understand as empty, entry by entry', () => {
    expect(parseVisits('not json').docs).toEqual({})
    expect(parseVisits({ schema: 2, docs: {} }).docs).toEqual({})
    const state = parseVisits({
      schema: 1,
      docs: {
        'team:a': { commit: oid(1), at: at(1) },
        'team:b': { commit: 'nope', at: at(1) },
        'team:c': { commit: oid(1), at: 'yesterday' },
        nocolon: { commit: oid(1), at: at(1) },
      },
    })
    expect(Object.keys(state.docs)).toEqual(['team:a'])
  })

  it('keeps the most recent visits', () => {
    let state = parseVisits('')
    for (let i = 0; i < MAX_VISITS + 5; i++) {
      state = recordVisit(state, `team:${i}`, oid(i + 1), new Date(Date.UTC(2026, 0, 1, 0, i)))
    }
    const kept = parseVisits(serializeVisits(state))
    expect(Object.keys(kept.docs)).toHaveLength(MAX_VISITS)
    expect(kept.docs['team:0']).toBeUndefined()
    expect(kept.docs[`team:${MAX_VISITS + 4}`]).toBeDefined()
  })
})

describe('catchUpSince (R2)', () => {
  const history = [
    commit(5, 'ana@example.test'),
    commit(4, 'raj@example.test'),
    commit(3, 'raj@example.test'),
    commit(2, ME),
    commit(1, 'ana@example.test'),
  ]

  it('shows nothing before the first visit or when nothing is new', () => {
    expect(catchUpSince(history, undefined, ME)).toBeNull()
    expect(catchUpSince(history, { commit: oid(5), at: at(5) }, ME)).toBeNull()
    expect(catchUpSince([], { commit: oid(5), at: at(5) }, ME)).toBeNull()
  })

  it('lists the commits after the visit, with the visit as the base', () => {
    const range = catchUpSince(history, { commit: oid(3), at: at(3) }, ME)
    expect(range?.commits.map((c) => c.oid)).toEqual([oid(5), oid(4)])
    expect(range?.base).toBe(oid(3))
    expect(range?.head).toBe(oid(5))
  })

  it('starts after the member’s own newest edit', () => {
    const range = catchUpSince(history, { commit: oid(1), at: at(1) }, ME.toUpperCase())
    expect(range?.commits.map((c) => c.oid)).toEqual([oid(5), oid(4), oid(3)])
    expect(range?.base).toBe(oid(2))
  })

  it('counts an AI tool’s edit made under the member’s name', () => {
    const withAgent = [commit(6, ME, true), ...history]
    const range = catchUpSince(withAgent, { commit: oid(5), at: at(5) }, ME)
    expect(range?.commits.map((c) => c.oid)).toEqual([oid(6)])
  })

  it('shows nothing when only the member changed it', () => {
    const mine = [commit(7, ME), ...history]
    expect(catchUpSince(mine, { commit: oid(5), at: at(5) }, ME)).toBeNull()
  })

  it('goes by date when the visit’s commit has left the history', () => {
    const range = catchUpSince(history, { commit: oid(99), at: at(3) }, ME)
    expect(range?.commits.map((c) => c.oid)).toEqual([oid(5), oid(4)])
    expect(range?.base).toBe(oid(3))
    const all = catchUpSince(history, { commit: oid(99), at: at(0) }, 'x@example.test')
    expect(all?.commits).toHaveLength(5)
    expect(all?.base).toBeNull()
  })

  it('always returns commits by others, newest first, ending at the head (property)', () => {
    const people = [ME, 'ana@example.test', 'raj@example.test']
    let seed = 7
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed % n
    }
    for (let run = 0; run < 500; run++) {
      const length = 1 + rand(12)
      const commits: DocCommit[] = []
      for (let i = length; i >= 1; i--) {
        commits.push(commit(i, people[rand(3)] ?? ME, rand(5) === 0))
      }
      const visited = 1 + rand(length + 2)
      const range = catchUpSince(commits, { commit: oid(visited), at: at(visited) }, ME)
      if (range === null) continue
      expect(range.head).toBe(commits[0]?.oid)
      expect(range.commits[0]?.oid).toBe(commits[0]?.oid)
      expect(range.commits.length).toBeGreaterThan(0)
      for (const c of range.commits) {
        expect(c.email !== ME || c.via).toBe(true)
        expect(Date.parse(c.date)).toBeGreaterThan(Date.parse(at(visited)))
      }
      if (range.base) {
        const baseAt = commits.findIndex((c) => c.oid === range.base)
        expect(baseAt).toBe(range.commits.length)
      }
    }
  })
})
