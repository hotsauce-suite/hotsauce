import Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it, vi } from 'vitest'
import { spendingLimit } from '../../test/helpers/claude.js'
import type { AssistantStore } from '../assistant/store.js'
import { buildBrief, MeetingResearch, publicGuests } from './research.js'
import type { MeetingPrep } from './service.js'

const event = {
  id: 'abc',
  title: 'Private plans',
  description: 'Secret agenda',
  start: '2026-10-01T14:00:00Z',
  end: '2026-10-01T15:00:00Z',
  attendees: [],
}
const guest = {
  name: 'Pat Lee',
  company: 'acme.com',
  email: 'pat@acme.com',
  about: 'private note',
  last: null,
  meetings: 0,
  linkedIn: null,
}
const prep: MeetingPrep = {
  event,
  guests: [guest],
  meetings: [],
  docs: [],
  tasks: [],
  actionItems: [],
  line: '',
}
const block = (text: string, url?: string): Anthropic.Message['content'] => [
  {
    type: 'text',
    text,
    citations: url
      ? [
          {
            type: 'web_search_result_location',
            url,
            title: 'Bio',
            encrypted_index: 'x',
            cited_text: 'Bio',
          },
        ]
      : null,
  },
]

describe('Meeting research', () => {
  it('isolates the search and only shows cited https findings', async () => {
    const strategy = {
      goal: 'Agree scope',
      questions: ['Who?', 'When?', 'How?'],
      close: 'Book a review',
    }
    const calls: string[] = []
    const result = await buildBrief(event, prep, async (_, data, web) => {
      calls.push(data)
      if (web)
        return [
          ...block('Unverified'),
          ...block('Bad', 'javascript:alert(1)'),
          ...block('Pat works at Acme', 'https://acme.com/team'),
        ]
      return block(JSON.stringify(strategy))
    })
    expect(JSON.parse(calls[0] ?? '')).toEqual([{ person: 'Pat Lee', domain: 'acme.com' }])
    expect(calls[1]).toContain('Secret agenda')
    expect(calls[1]).toContain('private note')
    expect(result.facts).toEqual([
      { text: 'Pat works at Acme', sources: [{ url: 'https://acme.com/team', title: 'acme.com' }] },
    ])
    expect(result.strategy).toEqual(strategy)
  })
  it('skips email-only identities and bounds large invites', () => {
    expect(
      publicGuests({
        ...prep,
        guests: [
          { ...guest, name: 'Pat', company: null },
          { ...guest, name: guest.email, company: null },
        ],
      }),
    ).toEqual([])
    expect(publicGuests({ ...prep, guests: Array(10).fill(guest) })).toHaveLength(3)
  })
  it('tolerates unavailable web search and invalid strategy', async () => {
    const brief = await buildBrief(event, prep, async (_, __, web) => {
      if (web) throw new Error('disabled')
      return block('invalid')
    })
    expect(brief).toMatchObject({ facts: [], strategy: null })
  })
})

it('shares in-flight work only for the same member, checks the allowance and charges searches', async () => {
  const member = { userId: 'one', email: 'me@test.com', name: 'Me', handle: 'me', isAdmin: false }
  const costs: number[] = []
  const requests: string[] = []
  const client = {
    messages: {
      create: async (params: { messages: { content: string }[]; tools?: unknown }) => {
        requests.push(params.messages[0]?.content ?? '')
        return {
          content: params.tools ? block('Bio', 'https://acme.com') : block('{}'),
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            server_tool_use: { web_search_requests: params.tools ? 2 : 0 },
          },
        }
      },
    },
  }
  const store = {
    usageOf: () => ({ costUsd: costs.reduce((a, b) => a + b, 0) }),
    addUsage: (_: unknown, __: unknown, cost: number) => costs.push(cost),
  }
  const service = new MeetingResearch(
    client as unknown as Anthropic,
    () => ({ model: 'test', monthlyLimitUsd: 0.02 }),
    store as unknown as AssistantStore,
  )
  expect(await service.run(member, event, prep, false)).toBeNull()
  const [first, second] = await Promise.all([
    service.run(member, event, prep, true, { email: guest.email, name: 'Alex Green' }),
    service.run(member, event, prep),
  ])
  expect(first).toBe(second)
  expect(requests).toHaveLength(1)
  expect(requests[0]).toContain('Alex Green')
  expect(costs).toEqual([0.02])
  expect(await service.run({ ...member, userId: 'two' }, event, prep, false)).toBeNull()
})

it('filters non-public citation URLs, deduplicates sources, and allows immediate retry after failure', async () => {
  const result = await buildBrief(event, prep, async (_, __, web) => {
    if (!web) return block('{}')
    return [
      {
        type: 'text',
        text: 'Pat leads engineering at Acme.',
        citations: [
          {
            type: 'web_search_result_location',
            url: 'https://localhost/admin',
            title: 'Local',
            encrypted_index: 'a',
            cited_text: 'x',
          },
          {
            type: 'web_search_result_location',
            url: 'https://169.254.169.254/latest/meta-data',
            title: 'Meta',
            encrypted_index: 'b',
            cited_text: 'x',
          },
          {
            type: 'web_search_result_location',
            url: 'https://app.internal/secret',
            title: 'Internal',
            encrypted_index: 'c',
            cited_text: 'x',
          },
          {
            type: 'web_search_result_location',
            url: 'https://acme.com:8443/team',
            title: 'Port',
            encrypted_index: 'd',
            cited_text: 'x',
          },
          {
            type: 'web_search_result_location',
            url: 'https://www.acme.com/team',
            title: 'Team',
            encrypted_index: 'e',
            cited_text: 'x',
          },
          {
            type: 'web_search_result_location',
            url: 'https://www.acme.com/team',
            title: 'Team duplicate',
            encrypted_index: 'f',
            cited_text: 'x',
          },
        ],
      },
    ]
  })
  expect(result.facts).toEqual([
    {
      text: 'Pat leads engineering at Acme.',
      sources: [{ title: 'acme.com', url: 'https://www.acme.com/team' }],
    },
  ])

  const member = {
    userId: 'retry-user',
    email: 'me@test.com',
    name: 'Me',
    handle: 'me',
    isAdmin: false,
  }
  let attempt = 0
  const client = {
    messages: {
      create: async (params: { tools?: unknown }) => {
        if (attempt === 1) throw new Error('temporary upstream 503')
        return {
          content: params.tools
            ? block('Pat leads Acme', 'https://acme.com/team')
            : block(
                JSON.stringify({
                  goal: 'Align on pilot',
                  questions: ['Q1?', 'Q2?', 'Q3?'],
                  close: 'Pick start date',
                }),
              ),
          usage: { input_tokens: 1, output_tokens: 1 },
        }
      },
    },
  }
  const store = {
    usageOf: () => ({ costUsd: 0 }),
    addUsage: () => {},
  }
  const service = new MeetingResearch(
    client as unknown as Anthropic,
    () => ({ model: 'test', monthlyLimitUsd: 10 }),
    store as unknown as AssistantStore,
  )
  attempt = 1
  const failed = await service.run(member, event, prep, true)
  expect(failed).toMatchObject({ facts: [], strategy: null })

  // Explicit retry immediately after a transient failure must not be trapped in a negative cache.
  attempt = 2
  const recovered = await service.run(member, event, prep, true)
  expect(recovered?.facts).toHaveLength(1)
  expect(recovered?.strategy?.goal).toBe('Align on pilot')
})

// docs/PLAN-ai-limit-message.md
it('L5: says the AI spending limit is reached, and asks again once it may have reset', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const member = { userId: 'one', email: 'me@test.com', name: 'Me', handle: 'me', isAdmin: false }
  const create = vi
    .fn()
    .mockRejectedValue(
      Anthropic.APIError.generate(
        400,
        { error: { message: 'You have reached your specified API usage limits.' } },
        undefined,
        new Headers(),
      ),
    )
  const service = new MeetingResearch(
    { messages: { create } } as unknown as Anthropic,
    () => ({ model: 'test', monthlyLimitUsd: 10 }),
    { usageOf: () => ({ costUsd: 0 }), addUsage: vi.fn() } as unknown as AssistantStore,
  )
  const limit = { code: 'llm_error', details: { reason: 'spending_limit' } }
  await expect(service.run(member, event, prep)).rejects.toMatchObject(limit)
  await expect(service.run(member, event, prep)).rejects.toMatchObject(limit)
  expect(create).toHaveBeenCalledTimes(2)
  await expect(service.profile(member, 'Pat Lee', 'acme.com')).rejects.toMatchObject(limit)
  await expect(
    buildBrief(event, prep, async () => {
      throw spendingLimit()
    }),
  ).rejects.toMatchObject(limit)
  error.mockRestore()
})
