import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { FakeLLM, type LLMRequest } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Write it out in my voice (docs/PLAN-write-it-out.md R5, R6, R8) through the API, MCP and Dictate.

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const DOC = 'docs/plan.md'

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let llm: FakeLLM

async function boot(env: Record<string, string> = {}, respond?: (r: LLMRequest) => string) {
  root = await makeTempDir('hotsauce-write-out-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    PUBLIC_URL: 'https://hotsauce.example.test',
    ...env,
  })
  llm = respond ? new FakeLLM(respond) : new FakeLLM()
  services = createServices(config, env.LLM_PROVIDER === 'none' ? {} : { llm })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  for (const who of [ALICE, BOB]) await api('GET', '/api/me', { as: who })
}

beforeEach(() => boot())
afterEach(async () => {
  await services.comments.idle()
  await services.checkinScheduler.close()
  await services.meetings.sessions.close()
  services.meetings.calendarSync?.cache.close()
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

// biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
async function api<T = any>(
  method: string,
  path: string,
  opts: { as?: string; json?: unknown; status?: number } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'x-hearth-dev-user': opts.as ?? ALICE }
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  const res = await app.request(path, {
    method,
    headers,
    ...(opts.json !== undefined ? { body: JSON.stringify(opts.json) } : {}),
  })
  const text = await res.text()
  expect(res.status, `${method} ${path} → ${text}`).toBe(opts.status ?? 200)
  return (text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text) as T
}

const lastPrompt = () => llm.calls.at(-1)?.messages.at(-1)?.content ?? ''

describe('POST /api/write-out (R5)', () => {
  it('writes the points out, with the member’s own comments as samples and nobody else’s', async () => {
    await api('PUT', '/api/spaces/team/file', { json: { path: DOC, content: '# Plan\n' } })
    await api('POST', '/api/comments', {
      json: { space: 'team', path: DOC, text: 'alice says: sounds good, ship it' },
      status: 201,
    })
    await api('POST', '/api/comments', {
      as: BOB,
      json: { space: 'team', path: DOC, text: 'bob says something else' },
      status: 201,
    })
    const out = await api('POST', '/api/write-out', {
      json: {
        points: 'thurs works\nbring the deck',
        place: 'comment',
        context: 'When can we meet?',
      },
    })
    expect(out).toEqual({ text: 'Written out: Thurs works. Bring the deck.' })
    expect(lastPrompt()).toContain('alice says: sounds good, ship it')
    expect(lastPrompt()).not.toContain('bob says something else')
    expect(lastPrompt()).toContain('<replying_to>When can we meet?</replying_to>')
    // Nothing was written: the comment count is what it was.
    const list = await api('GET', `/api/comments?space=team&path=${encodeURIComponent(DOC)}`)
    expect(list.comments).toHaveLength(2)
  })

  it('refuses empty points and an unknown place', async () => {
    await api('POST', '/api/write-out', { json: { points: '', place: 'comment' }, status: 400 })
    await api('POST', '/api/write-out', { json: { points: 'x', place: 'tweet' }, status: 400 })
  })
})

describe('Dictate “Write it out” (R8)', () => {
  it('writes a voice dictation out, shaped for the app, and falls back to cleanup on failure', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const voiced = await api('POST', '/api/dictation/clean', {
      json: { text: 'thursday works. bring the deck', mode: 'voice', app_name: 'Slack' },
    })
    expect(voiced.text).toMatch(/^Written out: /)
    expect(lastPrompt()).toContain('chat message')
    // Literal still means literal.
    const literal = await api('POST', '/api/dictation/clean', {
      json: { text: 'thursday works', mode: 'literal' },
    })
    expect(literal.text).toBe('thursday works')
  })

  it('cleans instead when the write-out answer is broken', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await services.comments.idle()
    services.index.close()
    services.dictation.store.close()
    await removeDir(root)
    await boot({}, (req) => {
      const prompt = req.messages.at(-1)?.content ?? ''
      if (prompt.includes('<points>')) return 'no tags here'
      return '<cleaned>Thursday works, um, cleaned.</cleaned>'
    })
    const out = await api('POST', '/api/dictation/clean', {
      json: {
        text: 'so um thursday works and then I mean we should bring the deck along with us okay',
        mode: 'voice',
      },
    })
    expect(out.text).toBe('Thursday works, um, cleaned.')
  })
})

describe('MCP write_in_my_voice (R6)', () => {
  async function connect(): Promise<Client> {
    const res = await app.request('/api/tokens', {
      method: 'POST',
      headers: { 'x-hearth-dev-user': ALICE, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Claude Code' }),
    })
    const { token } = (await res.json()) as { token: string }
    const transport = new StreamableHTTPClientTransport(new URL('http://hotsauce.test/mcp'), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: async (input, init) => app.request(new Request(input, init)),
    })
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(transport)
    return client
  }

  it('writes points out for an AI tool', async () => {
    const client = await connect()
    const result = (await client.callTool({
      name: 'write_in_my_voice',
      arguments: { points: 'running late, 10 min', place: 'chat' },
    })) as CallToolResult
    const first = result.content[0]
    expect(result.isError).not.toBe(true)
    expect(JSON.parse(first?.type === 'text' ? first.text : '{}')).toEqual({
      text: 'Written out: Running late, 10 min.',
    })
    await client.close()
  })
})
