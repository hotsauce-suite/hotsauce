import type Anthropic from '@anthropic-ai/sdk'
import { expect, it, vi } from 'vitest'
import { spendingLimit } from '../../test/helpers/claude.js'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { Enrichment, identity } from './enrichment.js'
import {
  type MeetingResearch,
  profileFacts,
  ResearchAllowanceError,
  ResearchBusyError,
  ResearchUnavailableError,
} from './research.js'
import type { PeopleDeps, PersonSummary } from './service.js'

const p: PersonSummary = {
  email: 'ana@acme.com',
  name: 'Ana Kim',
  company: 'acme.com',
  team: false,
  meetings: 1,
  lastPast: '2026-12-01',
  last: null,
  next: null,
}
it('skips guesses, personal mail, future meetings and team members', () => {
  for (const patch of [
    { name: null, inferredName: 'Ana Kim' },
    { team: true },
    { lastPast: null },
    { company: null },
    { name: 'Ana' },
  ])
    expect(identity({ ...p, ...patch })).toBeNull()
})
it('requires the full name and value in a cited passage from the work domain', () => {
  const check = (url: string, cited_text: string) =>
    profileFacts(
      [
        {
          type: 'text',
          text: 'Role: CEO',
          citations: [
            {
              type: 'web_search_result_location',
              url,
              cited_text,
              title: 'Bio',
              encrypted_index: 'x',
            },
          ],
        },
      ] as Anthropic.Message['content'],
      'Ana Kim',
      'acme.com',
    )
  const url = 'https://www.acme.com/team'
  expect(check(url, 'Ana Kim, CEO')).toEqual({ role: { value: 'CEO', url } })
  expect(check(url, 'Diana Kim, CEO')).toEqual({})
  expect(check(url, 'Ana Kim, CFO')).toEqual({})
  expect(check('https://badacme.com', 'Ana Kim, CEO')).toEqual({})
})
it('requires opt in, caches once, respects manual edits, and clears on disable', async () => {
  let content = ''
  const deps = {
    spaces: { visibleSpaces: async () => [{ kind: 'personal', name: 'me' }] },
    git: {
      readFile: async () => {
        if (!content) throw new HotsauceError('not_found', 'none')
        return { content, blobOid: '1' }
      },
      commit: async (_: string, input: { changes: [{ content: string }] }) => {
        content = input.changes[0].content
        return { status: 'ok' }
      },
    },
    syncer: { afterHeadChanged: async () => {} },
  } as unknown as PeopleDeps
  const profile = vi.fn(async () => ({ role: { value: 'CEO', url: 'https://acme.com/team' } }))
  const service = new Enrichment(deps, () => ({ profile, hasBudget: true }))
  const me = { userId: 'id', email: 'self@sample.com', name: 'Self' } as Principal
  const run = (action: 'next' | 'enable' | 'disable') => service.run(me, action, async () => [p])
  await expect(run('next')).rejects.toThrow()
  await run('enable')
  await run('next')
  await run('next')
  expect(profile).toHaveBeenCalledTimes(1)
  expect(profile).toHaveBeenCalledWith(me, 'Ana Kim', 'acme.com')
  const copy = { ...p }
  const edited = { ...p, profile: { role: 'Manager' } } as PersonSummary
  await service.attach(me, [copy, edited])
  expect(copy.research?.facts.role?.value).toBe('CEO')
  expect(edited.research).toBeUndefined()
  await run('disable')
  expect(content).not.toContain('CEO')
  await run('enable')
  await service.run(me, 'next', async () => {
    await run('disable')
    return [p]
  })
  expect(profile).toHaveBeenCalledTimes(1)
})

type Lookup = MeetingResearch['profile']
function setup(profile: Lookup) {
  let content = JSON.stringify({ enabled: true, entries: {} })
  const deps = {
    spaces: { visibleSpaces: async () => [{ kind: 'personal', name: 'me' }] },
    git: {
      readFile: async () => ({ content, blobOid: String(content.length) }),
      commit: async (_: string, input: { changes: [{ content: string }] }) => {
        content = input.changes[0].content
        return { status: 'ok' }
      },
    },
    syncer: { afterHeadChanged: async () => {} },
  } as unknown as PeopleDeps
  const service = new Enrichment(deps, () => ({ profile, hasBudget: true }))
  const me = { userId: 'id', email: 'self@sample.com', name: 'Self' } as Principal
  return { service, run: () => service.run(me, 'next', async () => [p]) }
}
it('a check that spent allowance and failed waits a day instead of spending again on every visit', async () => {
  const profile = vi.fn<Lookup>(async () => {
    throw new Error('Web search unavailable')
  })
  const { run } = setup(profile)
  expect(await run()).toMatchObject({ failed: true, checked: 0 })
  expect(await run()).toMatchObject({ done: true, checked: 0 })
  expect(profile).toHaveBeenCalledTimes(1)
  const later = Date.now() + 86_400_000 + 1000
  vi.spyOn(Date, 'now').mockReturnValue(later)
  profile.mockResolvedValueOnce({ role: { value: 'CEO', url: 'https://acme.com/team' } })
  expect(await run()).toMatchObject({ found: true, checked: 1 })
  expect(profile).toHaveBeenCalledTimes(2)
  vi.restoreAllMocks()
})
it('says busy, not done or paused, while another check runs, and spends nothing', async () => {
  const profile = vi.fn<Lookup>(async () => {
    throw new ResearchBusyError()
  })
  const { run } = setup(profile)
  const result = await run()
  expect(result).toMatchObject({ busy: true })
  expect(result).not.toHaveProperty('paused')
  expect(result).not.toHaveProperty('done')
  await run()
  expect(profile).toHaveBeenCalledTimes(2)
  // Two checks at once for one member: the second is busy.
  let release = () => {}
  profile.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({}))))
  const first = run()
  await new Promise((r) => setTimeout(r, 0))
  expect(await run()).toMatchObject({ busy: true })
  release()
  await first
})
it('pauses without marking the person checked when the allowance is used up', async () => {
  const profile = vi.fn<Lookup>(async () => {
    throw new ResearchAllowanceError()
  })
  const { run } = setup(profile)
  expect(await run()).toMatchObject({ paused: true })
  expect(await run()).toMatchObject({ paused: true })
  expect(profile).toHaveBeenCalledTimes(2)
})
it('an outage spends nothing, so the person stays eligible and the page says so', async () => {
  const profile = vi.fn<Lookup>(async () => {
    throw new ResearchUnavailableError()
  })
  const { run } = setup(profile)
  const result = await run()
  expect(result).toMatchObject({ unavailable: true })
  expect(result).not.toHaveProperty('paused')
  await run()
  expect(profile).toHaveBeenCalledTimes(2)
})
it('a reached AI spending limit is passed on, and the person stays eligible', async () => {
  const profile = vi.fn<Lookup>(async () => {
    throw spendingLimit()
  })
  const { run } = setup(profile)
  await expect(run()).rejects.toMatchObject({ details: { reason: 'spending_limit' } })
  await expect(run()).rejects.toMatchObject({ details: { reason: 'spending_limit' } })
  expect(profile).toHaveBeenCalledTimes(2)
})
