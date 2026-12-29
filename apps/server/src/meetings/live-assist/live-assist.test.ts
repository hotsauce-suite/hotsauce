import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Anthropic from '@anthropic-ai/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../app.js'
import { openToolbox } from '../../assistant/toolbox.js'
import { DEV_USER_HEADER } from '../../auth/index.js'
import { loadConfig } from '../../config.js'
import { createServices } from '../../services.js'
import {
  buildMeetingContext,
  detectLiveAssistOpportunity,
  extractSources,
  fakeDetectOpportunity,
  type LiveAssistStreamEvent,
  streamLiveAssist,
} from './index.js'

const dirs: string[] = []
const cleanups: Array<() => Promise<void> | void> = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hotsauce-live-assist-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.()
  while (dirs.length) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

const ALICE = {
  userId: 'dev:alice@example.test',
  email: 'alice@example.test',
  name: 'Alice',
  handle: 'alice',
  isAdmin: false,
}

async function makeTestEnv(overrides: Record<string, string> = {}) {
  const dir = tempDir()
  const config = loadConfig({
    NODE_ENV: 'test',
    DATA_DIR: dir,
    HOST_KIND: 'local',
    AUTH_MODE: 'dev',
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    LLM_PROVIDER: 'fake',
    ASR_PROVIDER: 'fake',
    ...overrides,
  })
  const deps = createServices(config)
  await deps.spaces.ensureTeamSpace()
  cleanups.push(async () => {
    await deps.meetings.sessions.close()
    deps.index.close()
    deps.assistant.store.close()
  })
  const app = createApp(deps)
  return { config, deps, app }
}

const ALICE_HEADERS = {
  [DEV_USER_HEADER]: 'alice@example.test',
  'content-type': 'application/json',
}
const BOB_HEADERS = { [DEV_USER_HEADER]: 'bob@example.test', 'content-type': 'application/json' }

describe('Live assist server engine', () => {
  it('R1: openToolbox({ readOnly: true }) exposes and allows only read-only MCP tools', async () => {
    const { deps } = await makeTestEnv()
    const readOnlyBox = await openToolbox(deps, ALICE, { readOnly: true })
    try {
      const names = readOnlyBox.tools.map((t) => t.name)
      expect(names).toContain('search')
      expect(names).toContain('read_file')
      for (const name of names) {
        expect(readOnlyBox.kind(name)).toBe('read')
      }
      // Write tools are absent and refused if called directly.
      expect(names).not.toContain('write_file')
      expect(names).not.toContain('delete_file')
      const refused = await readOnlyBox.call('write_file', {
        space: 'alice',
        path: 'docs/nope.md',
        content: 'blocked',
      })
      expect(refused.isError).toBe(true)
    } finally {
      await readOnlyBox.close()
    }
  })

  it('R2: buildMeetingContext includes title, attendees, calendar prep, and live notes without LLM calls', async () => {
    const { deps } = await makeTestEnv()
    const ctx = await buildMeetingContext(
      { calendar: deps.meetings.calendar, people: deps.people },
      ALICE,
      {
        id: '01JTEST',
        owner: ALICE.email,
        ownerName: ALICE.name,
        space: 'alice',
        title: 'Acme renewal sync',
        template: 'general',
        templateHeadings: [],
        calendarEventId: 'fake-acme-sync',
        startedAt: new Date().toISOString(),
        tz: 'America/Los_Angeles',
        state: 'recording',
        rawNotes: 'Confirm Q2 rollout date and annual pricing.',
        attendees: ['Dana <dana@acme.test>'],
        companies: ['acme.test'],
      },
    )
    expect(ctx).toContain('Meeting title: Acme renewal sync')
    expect(ctx).toContain('Dana <dana@acme.test>')
    expect(ctx).toContain('Confirm Q2 rollout date')
  })

  it('R3: fakeDetectOpportunity enforces speaker rules and skips covered topics', () => {
    // Dual-track: "me" asking a question does NOT trigger a drafted answer.
    const ownQuestion = fakeDetectOpportunity({
      recentTranscript: [{ track: 'me', speaker: "Alice's mic", text: 'What is our Q3 budget?' }],
      coveredTopics: [],
      singleMic: false,
    })
    expect(ownQuestion.kind).not.toBe('answer')

    // Dual-track: "them" asking a question DOES trigger a drafted answer.
    const otherQuestion = fakeDetectOpportunity({
      recentTranscript: [
        { track: 'them', speaker: 'Speaker 1', text: 'When does the Acme contract renew?' },
      ],
      coveredTopics: [],
      singleMic: false,
    })
    expect(otherQuestion.trigger).toBe(true)
    expect(otherQuestion.kind).toBe('answer')

    // Deduplication skips already-covered topics.
    const repeated = fakeDetectOpportunity({
      recentTranscript: [
        { track: 'them', speaker: 'Speaker 1', text: 'When does the Acme contract renew?' },
      ],
      coveredTopics: [otherQuestion.topic ?? ''],
      singleMic: false,
    })
    expect(repeated.trigger).toBe(false)

    // Single-mic recording watches any speaker for questions.
    const singleMicQuestion = fakeDetectOpportunity({
      recentTranscript: [
        { track: 'me', speaker: "Alice's mic", text: 'Can we ship the mobile update by Friday?' },
      ],
      coveredTopics: [],
      singleMic: true,
    })
    expect(singleMicQuestion.trigger).toBe(true)
    expect(singleMicQuestion.kind).toBe('answer')
  })

  it('R3: detectLiveAssistOpportunity charges Haiku usage to AssistantStore', async () => {
    const addUsage = vi.fn()
    const fakeClient = {
      messages: {
        create: vi.fn().mockResolvedValue({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                trigger: true,
                kind: 'answer',
                topic: 'Pricing tiers',
                prompt: 'What are our enterprise pricing tiers?',
                turn: 1,
                quote: 'Can you remind us of your enterprise pricing?',
              }),
            },
          ],
          usage: { input_tokens: 400, output_tokens: 60 },
        }),
      },
    } as unknown as Pick<Anthropic, 'messages'>

    const result = await detectLiveAssistOpportunity(
      {
        provider: 'anthropic',
        model: 'claude-haiku-5-5',
        store: { addUsage },
        client: fakeClient,
      },
      ALICE,
      'Meeting title: Pricing review',
      {
        recentTranscript: [
          {
            track: 'them',
            speaker: 'Speaker 1',
            text: 'Can you remind us of your enterprise pricing?',
          },
        ],
        coveredTopics: [],
        singleMic: false,
      },
    )
    expect(result.trigger).toBe(true)
    expect(result.kind).toBe('answer')
    expect(result.topic).toBe('Pricing tiers')
    expect(addUsage).toHaveBeenCalledTimes(1)
  })

  it('R3: the detector asks for low effort where the model takes it and room to think first', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const requests: Array<Record<string, unknown>> = []
    const detect = (model: string, reply: Record<string, unknown>) =>
      detectLiveAssistOpportunity(
        {
          provider: 'anthropic',
          model,
          store: { addUsage: vi.fn() },
          client: {
            messages: {
              create: vi.fn((params: Record<string, unknown>) => {
                requests.push(params)
                return Promise.resolve({ usage: { input_tokens: 20, output_tokens: 10 }, ...reply })
              }),
            },
          } as unknown as Pick<Anthropic, 'messages'>,
        },
        ALICE,
        '',
        {
          recentTranscript: [{ track: 'them', speaker: 'Bob', text: 'When is the launch?' }],
          coveredTopics: [],
          singleMic: false,
        },
      )
    const none = { content: [{ type: 'text', text: '{"trigger":false}' }], stop_reason: 'end_turn' }
    await detect('claude-haiku-5-5', none)
    await detect('claude-haiku-4-5', none)
    expect(requests[0]).toMatchObject({ max_tokens: 1024, output_config: { effort: 'low' } })
    expect(requests[1]).toMatchObject({ max_tokens: 1024 })
    expect(requests[1]).not.toHaveProperty('output_config')
    expect(requests.some((r) => 'thinking' in r)).toBe(false)
    expect(warn).not.toHaveBeenCalled()

    const cut = { content: [{ type: 'thinking', thinking: '' }], stop_reason: 'max_tokens' }
    expect((await detect('claude-haiku-5-5', cut)).trigger).toBe(false)
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/stopped at max_tokens \(1024\) before any text/),
    )
    warn.mockRestore()
  })

  it('a check the browser cancels is not logged as a Claude failure', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const abort = new AbortController()
    const create = vi.fn(async () => {
      abort.abort()
      throw new Anthropic.APIUserAbortError()
    })
    await expect(
      detectLiveAssistOpportunity(
        {
          provider: 'anthropic',
          store: { addUsage: vi.fn() },
          model: 'claude-haiku-5-5',
          client: { messages: { create } } as unknown as Pick<Anthropic, 'messages'>,
        },
        ALICE,
        '',
        {
          recentTranscript: [{ track: 'them', speaker: 'Bob', text: 'When is the launch?' }],
          coveredTopics: [],
          singleMic: false,
        },
        abort.signal,
      ),
    ).rejects.toBeInstanceOf(Anthropic.APIUserAbortError)
    expect(error).not.toHaveBeenCalled()
    error.mockRestore()
  })

  it('L5: says when the AI spending limit is reached, on detection and in a card', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const limit = Anthropic.APIError.generate(
      400,
      {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message:
            'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.',
        },
      },
      undefined,
      new Headers(),
    )
    const refused = {
      code: 'llm_error',
      details: { reason: 'spending_limit', resetsAt: '2027-01-01T00:00:00.000Z' },
    }
    const turns = [{ track: 'them' as const, speaker: 'Bob', text: 'When is the launch?' }]
    const { deps } = await makeTestEnv()
    const shared = { provider: 'anthropic' as const, store: { addUsage: vi.fn() } }
    await expect(
      detectLiveAssistOpportunity(
        {
          ...shared,
          model: 'claude-haiku-5-5',
          client: { messages: { create: vi.fn().mockRejectedValue(limit) } } as unknown as Pick<
            Anthropic,
            'messages'
          >,
        },
        ALICE,
        '',
        { recentTranscript: turns, coveredTopics: [], singleMic: false },
      ),
    ).rejects.toMatchObject(refused)
    await expect(
      streamLiveAssist(
        {
          ...shared,
          model: 'claude-sonnet-5-5',
          toolboxDeps: deps,
          client: {
            messages: {
              stream: () => ({ on: () => {}, finalMessage: () => Promise.reject(limit) }),
            },
          } as unknown as Pick<Anthropic, 'messages'>,
        },
        ALICE,
        '',
        { mode: 'custom', prompt: 'When is the launch?', recentTranscript: turns },
        () => {},
      ),
    ).rejects.toMatchObject(refused)
    expect(error).toHaveBeenCalledTimes(2)
    error.mockRestore()
  })

  it('checks the triggering question against its actual turn on separated tracks', async () => {
    const question = 'When is the launch?'
    const detect = (turn: number, singleMic = false) =>
      detectLiveAssistOpportunity(
        {
          provider: 'anthropic',
          model: 'test',
          store: { addUsage: vi.fn() },
          client: {
            messages: {
              create: vi.fn().mockResolvedValue({
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      trigger: true,
                      kind: 'answer',
                      prompt: question,
                      quote: question,
                      turn,
                    }),
                  },
                ],
                usage: { input_tokens: 20, output_tokens: 10 },
              }),
            },
          } as unknown as Pick<Anthropic, 'messages'>,
        },
        ALICE,
        '',
        {
          recentTranscript: [
            { track: 'them', speaker: 'Bob', text: 'Hello' },
            { track: 'me', speaker: 'Alice', text: question },
          ],
          coveredTopics: [],
          singleMic,
        },
      )
    expect((await detect(2)).trigger).toBe(false)
    expect((await detect(1)).trigger).toBe(false)
    expect((await detect(3)).trigger).toBe(false)
    expect((await detect(2, true)).trigger).toBe(true)
  })

  it('R4: extractSources deduplicates workspace and web links cleanly', () => {
    const sources = extractSources(
      'See [Launch Plan](<hearth:team/docs/Launch Plan.md>) and [Docs](https://example.com/pricing).',
      [{ label: 'Pricing', href: 'https://example.com/pricing', kind: 'web' }],
    )
    expect(sources).toEqual([
      { label: 'Pricing', href: 'https://example.com/pricing', kind: 'web' },
      { label: 'Launch Plan', href: 'hearth:team/docs/Launch Plan.md', kind: 'workspace' },
    ])
  })

  it('R4: streamLiveAssist runs in fake mode and emits meta, text, and done events', async () => {
    const { deps } = await makeTestEnv()
    const events: LiveAssistStreamEvent[] = []
    await streamLiveAssist(
      {
        provider: 'fake',
        model: 'claude-sonnet-5-5',
        toolboxDeps: deps,
        store: deps.assistant.store,
      },
      ALICE,
      'Meeting title: Product sync',
      {
        mode: 'answer_last',
        recentTranscript: [
          { track: 'them', speaker: 'Speaker 1', text: 'When is the next milestone?' },
        ],
      },
      (e) => events.push(e),
    )
    expect(events[0]?.type).toBe('meta')
    expect(events.some((e) => e.type === 'text')).toBe(true)
    expect(events[events.length - 1]?.type).toBe('done')
  })

  it('R4: streamLiveAssist caches the tool block across cards and the prompt within a card', async () => {
    const { deps } = await makeTestEnv()
    const requests: Anthropic.MessageStreamParams[] = []
    const replies: Array<Pick<Anthropic.Message, 'content' | 'stop_reason' | 'usage'>> = []
    const usage = (input: number, cacheRead: number, cacheWrite: number) =>
      ({
        input_tokens: input,
        output_tokens: 50,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheWrite,
      }) as Anthropic.Usage
    const client = {
      messages: {
        stream: vi.fn((params: Anthropic.MessageStreamParams) => {
          requests.push(structuredClone(params))
          const reply = replies.shift()
          return {
            on: () => undefined,
            finalMessage: async () => reply,
          }
        }),
      },
    } as unknown as Pick<Anthropic, 'messages'>
    const addUsage = vi.fn()
    const card = (sessionContext: string) =>
      streamLiveAssist(
        {
          provider: 'anthropic',
          model: 'claude-sonnet-5-5',
          toolboxDeps: deps,
          store: { addUsage },
          client,
        },
        ALICE,
        sessionContext,
        { mode: 'custom', prompt: 'What did we decide about pricing?', recentTranscript: [] },
        () => undefined,
      )

    // Card 1: one workspace search, then the answer.
    replies.push(
      {
        content: [
          { type: 'tool_use', id: 'toolu_1', name: 'search', input: { query: 'pricing' } },
        ] as Anthropic.ContentBlock[],
        stop_reason: 'tool_use',
        usage: usage(300, 0, 6000),
      },
      {
        content: [{ type: 'text', text: '**No decision yet.**', citations: null }],
        stop_reason: 'end_turn',
        usage: usage(200, 6000, 400),
      },
    )
    await card('Meeting title: Pricing review')
    // Card 2, later in the same meeting: the session context has changed.
    replies.push({
      content: [{ type: 'text', text: '**Still open.**', citations: null }],
      stop_reason: 'end_turn',
      usage: usage(300, 5000, 900),
    })
    await card('Meeting title: Pricing review\nNew: Bob joined')

    expect(requests).toHaveLength(3)
    for (const req of requests) {
      // Every turn caches its prompt so the next turn of the same card reads it back.
      expect(req.cache_control).toEqual({ type: 'ephemeral' })
      const tools = req.tools ?? []
      const marked = tools.filter((t) => 'cache_control' in t && t.cache_control)
      // One breakpoint, on the last workspace tool, just before the built-in web search.
      expect(marked).toHaveLength(1)
      expect(tools.at(-1)).toMatchObject({ name: 'web_search' })
      expect(tools.at(-1)).not.toHaveProperty('cache_control')
      expect(tools.at(-2)).toBe(marked[0])
      expect(tools.at(-2)).toMatchObject({ cache_control: { type: 'ephemeral' } })
    }
    // The tool block is byte-identical across cards even though the system prompt differs.
    expect(requests[0]?.system).not.toEqual(requests[2]?.system)
    expect(JSON.stringify(requests[2]?.tools)).toBe(JSON.stringify(requests[0]?.tools))
    // Cache reads and writes are charged to the member's allowance.
    expect(addUsage).toHaveBeenNthCalledWith(
      1,
      ALICE,
      { input: 500, output: 100, cacheRead: 6000, cacheWrite: 6400 },
      expect.any(Number),
      expect.any(Date),
    )
  })

  it('R5: HTTP endpoints enforce ownership, AI configuration, and stream SSE', async () => {
    const { app } = await makeTestEnv()
    expect((await app.request('/api/me', { headers: ALICE_HEADERS })).status).toBe(200)

    const settingsRes = await app.request('/api/meetings/settings', { headers: ALICE_HEADERS })
    expect(settingsRes.status).toBe(200)
    const settings = (await settingsRes.json()) as { liveAssist?: { available: boolean } }
    expect(settings.liveAssist?.available).toBe(true)

    const createRes = await app.request('/api/meetings/sessions', {
      method: 'POST',
      headers: ALICE_HEADERS,
      body: JSON.stringify({ title: 'Live assist test' }),
    })
    expect(createRes.status).toBe(200)
    const created = (await createRes.json()) as { id: string }

    // Another member cannot access Alice's session.
    const forbidden = await app.request(`/api/meetings/sessions/${created.id}/assist/detect`, {
      method: 'POST',
      headers: BOB_HEADERS,
      body: JSON.stringify({
        recentTranscript: [{ track: 'them', speaker: 'Speaker 1', text: 'What is the plan?' }],
      }),
    })
    expect(forbidden.status).toBe(403)

    // Owner can detect opportunities.
    const detectRes = await app.request(`/api/meetings/sessions/${created.id}/assist/detect`, {
      method: 'POST',
      headers: ALICE_HEADERS,
      body: JSON.stringify({
        recentTranscript: [
          { track: 'them', speaker: 'Speaker 1', text: 'What is our Q2 launch timeline?' },
        ],
        coveredTopics: [],
        singleMic: false,
      }),
    })
    expect(detectRes.status).toBe(200)
    const detected = (await detectRes.json()) as { trigger: boolean; kind?: string }
    expect(detected.trigger).toBe(true)
    expect(detected.kind).toBe('answer')

    // Owner can stream an answer over SSE.
    const streamRes = await app.request(`/api/meetings/sessions/${created.id}/assist/stream`, {
      method: 'POST',
      headers: ALICE_HEADERS,
      body: JSON.stringify({
        mode: 'custom',
        prompt: 'What should I say about the Q2 launch?',
        recentTranscript: [],
      }),
    })
    expect(streamRes.status).toBe(200)
    expect(streamRes.headers.get('content-type')).toContain('text/event-stream')
    const sseText = await streamRes.text()
    expect(sseText).toContain('event: meta')
    expect(sseText).toContain('event: text')
    expect(sseText).toContain('event: done')
  })

  it('R5: refuses Live assist with 503 when LLM_PROVIDER is none', async () => {
    const { app } = await makeTestEnv({ LLM_PROVIDER: 'none' })
    expect((await app.request('/api/me', { headers: ALICE_HEADERS })).status).toBe(200)
    const createRes = await app.request('/api/meetings/sessions', {
      method: 'POST',
      headers: ALICE_HEADERS,
      body: JSON.stringify({ title: 'No AI test' }),
    })
    const created = (await createRes.json()) as { id: string }

    const res = await app.request(`/api/meetings/sessions/${created.id}/assist/detect`, {
      method: 'POST',
      headers: ALICE_HEADERS,
      body: JSON.stringify({
        recentTranscript: [{ track: 'them', speaker: 'Speaker 1', text: 'Any update?' }],
      }),
    })
    expect(res.status).toBe(503)
  })
})
