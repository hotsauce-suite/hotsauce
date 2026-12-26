import { describe, expect, it } from 'vitest'
import { HotsauceError } from '../errors.js'
import { FakeLLM } from '../meetings/llm/fake.js'
import { Recaps } from './service.js'

// The team's year reads every space's history (R7). A server with many spaces must not read them
// one after another: that took the Team tab past its wait on a busy machine.
describe('team recap reads', () => {
  it('reads every space’s history once, several at a time but never more than eight', async () => {
    const spaces = Array.from({ length: 30 }, (_, i) => `member-${i}`)
    const read = new Map<string, number>()
    let open = 0
    let most = 0
    const recaps = new Recaps({
      git: {
        listClones: async () => spaces,
        activity: async (space: string) => {
          read.set(space, (read.get(space) ?? 0) + 1)
          open++
          most = Math.max(most, open)
          await new Promise((r) => setTimeout(r, 5))
          open--
          return []
        },
        readFile: async () => {
          throw new HotsauceError('not_found', 'missing')
        },
        commit: async () => {
          throw new Error('nothing to write')
        },
      } as never,
      index: { listFiles: () => [], bodies: () => new Map() },
      spaces: {
        visibleSpaces: async () => [],
        ensureTeamSpace: async () => ({ name: 'team' }),
      } as never,
      syncer: { afterHeadChanged: () => undefined } as never,
      clipsSince: () => [],
      wordsForYear: () => [],
      llm: new FakeLLM(),
      model: 'fake',
      ai: false,
      org: 'Acme',
      internalDomains: ['acme.example'],
      committerEmail: 'bot@hotsauce.local',
      now: () => new Date('2026-12-12T12:00:00Z'),
    })
    const recap = await recaps.team({ email: 'me@acme.example' } as never, {
      year: 2026,
      tz: 'UTC',
    })
    expect(recap.members).toBe(0)
    expect([...read.keys()].sort()).toEqual([...spaces].sort())
    expect([...read.values()].every((n) => n === 1)).toBe(true)
    expect(most).toBeGreaterThan(1)
    expect(most).toBeLessThanOrEqual(8)
  })
})
