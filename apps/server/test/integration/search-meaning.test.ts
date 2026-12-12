import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { FakeEmbedder } from '../../src/embed/index.js'
import { createMcpServer } from '../../src/mcp/server.js'
import { FakeLLM } from '../../src/meetings/llm/fake.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Search by meaning end to end (docs/PLAN-search-by-meaning.md R4, R5, R8), with the stand-in
// model: "hiring" and "recruiting" mean the same to it, and share no word.
const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'

let root: string
let services: Services
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  root = await makeTempDir('hotsauce-meaning-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    WEBHOOK_SECRET: 'test-webhook-secret',
  })
  services = createServices(config, { embedder: new FakeEmbedder(), llm: new FakeLLM() })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
})

afterEach(async () => {
  await services.embedWorker?.stop()
  services.index.close()
  await removeDir(root)
})

async function api(
  method: string,
  url: string,
  opts: { as?: string; json?: unknown } = {},
): Promise<any> {
  const headers: Record<string, string> = { 'x-hearth-dev-user': opts.as ?? ALICE }
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  const res = await app.request(url, {
    method,
    headers,
    ...(opts.json !== undefined ? { body: JSON.stringify(opts.json) } : {}),
  })
  const text = await res.text()
  expect(res.status, `${method} ${url} → ${text}`).toBe(200)
  return text ? JSON.parse(text) : null
}

async function put(space: string, path: string, content: string, as = ALICE) {
  await api('PUT', `/api/spaces/${space}/file`, { as, json: { path, content } })
}

async function seed() {
  await api('GET', '/api/me') // provisions Alice's own space
  await put('team', 'docs/hiring.md', '# Hiring\n\nOpen roles for next year.\n')
  await put('team', 'docs/team.md', '# Recruiting\n\nRecruiting engineers.\n')
  await put('team', 'docs/lunch.md', '# Lunch\n\nTacos on Friday.\n')
  await put('alice', 'docs/mine.md', '# Recruiting\n\nRecruiting engineers.\n')
  await services.embedWorker?.kick()
}

describe('search by meaning', () => {
  it('⌘K lists word matches, then meaning matches, only in spaces the member can see', async () => {
    await seed()
    const hits = await api('GET', '/api/search?q=hiring')
    expect(hits.map((h: { path: string; match: string }) => [h.path, h.match])).toEqual([
      ['docs/hiring.md', 'words'],
      expect.arrayContaining(['meaning']),
      expect.arrayContaining(['meaning']),
    ])
    expect(
      hits
        .slice(1)
        .map((h: { space: string }) => h.space)
        .sort(),
    ).toEqual(['alice', 'team'])
    expect(hits[1].snippet).toMatch(/^Recruiting/)

    const asBob = await api('GET', '/api/search?q=hiring', { as: BOB })
    expect(asBob.map((h: { space: string; path: string }) => `${h.space}/${h.path}`)).toEqual([
      'team/docs/hiring.md',
      'team/docs/team.md',
    ])
  })

  it('the MCP search tool (and so Ask) finds by meaning too', async () => {
    await seed()
    const principal = await services.auth.principalForUser(`dev:${ALICE}`)
    const server = createMcpServer(services, principal!)
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1.0.0' })
    await server.connect(serverSide)
    await client.connect(clientSide)
    try {
      const result = (await client.callTool({
        name: 'search',
        arguments: { query: 'hiring', space: 'team' },
      })) as CallToolResult
      const text = (result.content[0] as { text: string }).text
      const hits = JSON.parse(text)
      expect(hits.map((h: { path: string; match: string }) => [h.path, h.match])).toEqual([
        ['docs/hiring.md', 'words'],
        ['docs/team.md', 'meaning'],
      ])
      const tool = (await client.listTools()).tools.find((t) => t.name === 'search')
      expect(tool?.description).toMatch(/same thing in other words/)
    } finally {
      await client.close()
    }
  })

  it('Ask about meetings reads meetings found by meaning', async () => {
    await api('GET', '/api/me')
    await put('alice', 'meetings/2026/12/standup.md', '# Recruiting\n\nRecruiting engineers.\n')
    await services.embedWorker?.kick()
    const answer = await api('POST', '/api/meetings/chat', {
      json: { question: 'hiring?', scope: {} },
    })
    expect(answer.citations).toEqual([
      expect.objectContaining({ space: 'alice', path: 'meetings/2026/12/standup.md' }),
    ])
  })

  it('health says how far along it is', async () => {
    const before = await api('GET', '/api/health')
    expect(before.search).toEqual({ meaning: 'loading', pending: 0 })
    await seed()
    await services.embedWorker?.kick()
    expect((await api('GET', '/api/health')).search.meaning).toBe('ready')
  })
})

describe('search by meaning, off', () => {
  it('is word search alone, and health says off', async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      HOST_KIND: 'local',
      DATA_DIR: join(root, 'data-off'),
      LOCAL_HOST_DIR: join(root, 'remotes-off'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
      WEBHOOK_SECRET: 'test-webhook-secret',
    })
    expect(config.SEMANTIC_SEARCH).toBe('off')
    const off = createServices(config)
    try {
      expect(off.embedWorker).toBeNull()
      expect(off.search.meaningOn).toBe(false)
      const offApp = createApp(off)
      const res = await offApp.request('/api/health')
      expect((await res.json()).search).toEqual({ meaning: 'off', pending: 0 })
    } finally {
      off.index.close()
    }
  })

  it('is on by default outside tests', () => {
    const base = { AUTH_MODE: 'dev', HOST_KIND: 'local', WEBHOOK_SECRET: 'x' }
    expect(loadConfig({ ...base, NODE_ENV: 'development' }).SEMANTIC_SEARCH).toBe('on')
    expect(loadConfig({ ...base, NODE_ENV: 'test', SEMANTIC_SEARCH: 'on' }).SEMANTIC_SEARCH).toBe(
      'on',
    )
  })
})
