import type Anthropic from '@anthropic-ai/sdk'
import { expect, it, vi } from 'vitest'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { Enrichment, identity } from './enrichment.js'
import { profileFacts } from './research.js'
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
