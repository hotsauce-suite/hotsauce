import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Needs you (docs/PLAN-needs-you.md R1, R3, R5, R9) through the API with dev auth, on real
// services: mentions shared with For you, due tasks, the updates line and Clear all.

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const CAROL = 'carol@example.test'
const DOC = 'docs/pilot-plan.md'
const OTHER = 'docs/budget.md'

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let shift = 0
let config: ReturnType<typeof loadConfig>

beforeEach(async () => {
  shift = 0
  root = await makeTempDir('hotsauce-needs-you-')
  config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    PUBLIC_URL: 'https://hotsauce.example.test',
  })
  await start()
  for (const who of [ALICE, BOB, CAROL]) await api('GET', '/api/me', { as: who })
  await write('team', DOC, '# Pilot plan\n\nThe budget is in section two.\n')
  await write('team', OTHER, '# Budget\n')
})

afterEach(async () => {
  await stop()
  await removeDir(root)
})

async function start(): Promise<void> {
  services = createServices(config, { forYouNow: () => new Date(Date.now() + shift) })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
}

async function stop(): Promise<void> {
  await services.comments.idle()
  await services.checkinScheduler.close()
  await services.meetings.sessions.close()
  services.meetings.calendarSync?.cache.close()
  services.index.close()
  services.dictation.store.close()
}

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

const write = (space: string, path: string, content: string, as = ALICE) =>
  api('PUT', `/api/spaces/${space}/file`, { as, json: { path, content } })

const comment = (path: string, text: string, as = ALICE) =>
  api('POST', '/api/comments', { as, json: { space: 'team', path, text }, status: 201 })

const forYou = (as = BOB) => api('GET', '/api/for-you', { as })

const mark = (item: string, json: unknown, as = BOB) =>
  api('POST', `/api/for-you/${item}`, { as, json })

const DATE = new Date().toISOString().slice(0, 10)

const needsYou = (as = BOB) => api('GET', `/api/needs-you?date=${DATE}`, { as })
const markNeed = (key: string, json: Record<string, unknown>, as = BOB) =>
  api('POST', `/api/needs-you/${encodeURIComponent(key)}`, {
    as,
    json: { zone: 'UTC', date: DATE, ...json },
  })

describe('Needs you through the API', () => {
  it('starts empty and lists a mention, sharing Done with For you', async () => {
    const empty = await needsYou()
    expect(empty).toMatchObject({ items: [], count: 0, canMark: true })
    const made = await comment(DOC, '@Bob can you check the numbers?')
    const view = await needsYou()
    expect(view.items).toMatchObject([
      {
        key: made.item,
        kind: 'mention',
        title: 'Pilot plan',
        why: 'Alice mentioned you: @Bob can you check the numbers?',
      },
    ])
    expect(view.count).toBe(1)
    const after = await markNeed(made.item, { action: 'done' })
    expect(after.items).toEqual([])
    // For you keeps the same mark.
    expect((await forYou()).items).toEqual([])
    await mark(made.item, { action: 'undone' })
    expect((await needsYou()).count).toBe(1)
  })

  it('lists my tasks due today and overdue; Done completes one, Later hides one', async () => {
    const due = await api('POST', '/api/tasks', {
      as: BOB,
      json: { title: 'Send the budget', space: 'team', due: DATE, assignee: BOB },
      status: 201,
    })
    const old = await api('POST', '/api/tasks', {
      as: BOB,
      json: { title: 'Book the room', space: 'team', due: '2020-01-02', assignee: BOB },
      status: 201,
    })
    // Someone else's task is not mine.
    await api('POST', '/api/tasks', {
      json: { title: 'Alice’s', space: 'team', due: DATE, assignee: ALICE },
      status: 201,
    })
    const view = await needsYou()
    expect(view.items.map((i: { key: string; why: string }) => [i.key, i.why])).toEqual([
      [`due:${old.id}`, 'Overdue, was due Jan 2'],
      [`due:${due.id}`, 'Due today'],
    ])
    await markNeed(`due:${due.id}`, { action: 'done' })
    const task = await api('GET', `/api/tasks/team/${due.id}`, { as: BOB })
    expect(task.status).toBe('done')
    const later = await markNeed(`due:${old.id}`, { action: 'later', when: 'tomorrow' })
    expect(later.items).toEqual([])
  })

  it('shows a teammate’s doc change on the updates line until Clear all', async () => {
    await write('team', 'docs/notes.md', '# Notes\n', ALICE)
    const view = await needsYou()
    expect(view.updates.docs.map((d: { title: string; by: string }) => [d.title, d.by])).toEqual(
      expect.arrayContaining([['Notes', 'Alice']]),
    )
    // Alice's own changes aren't news to her.
    expect((await needsYou(ALICE)).updates.docs).toEqual([])
    const cleared = await api('POST', '/api/needs-you/updates/clear', {
      as: BOB,
      json: { date: DATE },
    })
    expect(cleared.updates.docs).toEqual([])
  })

  it('brings back a mention with no reply after 3 workdays, with a nudge (docs/PLAN-waiting.md)', async () => {
    // Ten days on, the wait is well past 3 workdays.
    const later = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10)
    const waits = (as = ALICE, date = later) =>
      api('GET', `/api/needs-you?date=${date}&zone=UTC`, { as }).then((v) =>
        v.items.filter((i: { kind: string }) => i.kind === 'waiting'),
      )
    const made = await comment(DOC, '@Bob can you check the numbers?')
    // Not today: no workdays have passed.
    expect(await waits(ALICE, DATE)).toEqual([])
    const [wait] = await waits()
    expect(wait).toMatchObject({
      key: `wait:${made.item}:${BOB}`,
      title: 'Pilot plan',
      who: 'Bob',
      url: `/docs/team/${DOC}`,
    })
    expect(wait.why).toMatch(/^Waiting on Bob for \d+ workdays: @Bob can you check the numbers\?$/)
    // Bob sees nothing to nudge: he is the one waited on.
    expect(await waits(BOB)).toEqual([])

    // Nudge adds the reminder as Alice, naming Bob, so it reaches his For you.
    await api('POST', `/api/needs-you/${encodeURIComponent(wait.key)}/nudge`, {
      as: ALICE,
      json: { date: later, zone: 'UTC' },
    })
    const thread = await api('GET', `/api/comments?space=team&path=${encodeURIComponent(DOC)}`, {
      as: ALICE,
    })
    expect(thread.comments.at(-1)).toMatchObject({
      author: ALICE,
      text: '@Bob, a gentle nudge on this one when you get a moment.',
      mentions: [{ email: BOB, name: 'Bob' }],
    })
    expect((await forYou()).items[0].comment.text).toBe(
      '@Bob, a gentle nudge on this one when you get a moment.',
    )

    // Bob's reply ends the wait; nudging it now is not found.
    await comment(DOC, 'Checked, all fine.', BOB)
    expect(await waits()).toEqual([])
    await api('POST', `/api/needs-you/${encodeURIComponent(wait.key)}/nudge`, {
      as: ALICE,
      json: { date: later, zone: 'UTC' },
      status: 404,
    })
  })

  it('brings back a task assigned to a teammate, after its due date when it has one', async () => {
    const later = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10)
    const farther = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10)
    const plain = await api('POST', '/api/tasks', {
      json: { title: 'Read the contract', space: 'team', assignee: BOB },
      status: 201,
    })
    await api('POST', '/api/tasks', {
      json: { title: 'Due later', space: 'team', assignee: BOB, due: farther },
      status: 201,
    })
    const view = await api('GET', `/api/needs-you?date=${later}&zone=UTC`, { as: ALICE })
    const waits = view.items.filter((i: { kind: string }) => i.kind === 'waiting')
    expect(waits.map((w: { key: string; title: string }) => [w.key, w.title])).toEqual([
      [`wait:${plain.id}:${BOB}`, 'Read the contract'],
    ])
    // Both directions, for Ask and AI tools.
    const all = await services.waiting.list({ email: BOB, name: 'Bob' } as never, {
      date: later,
    })
    expect(all.map((w) => [w.direction, w.title, w.who.email, w.why])).toEqual([
      ['on_me', 'Read the contract', ALICE, 'task'],
      ['on_me', 'Due later', ALICE, 'task'],
    ])
  })

  it('MCP list_waiting gives both directions, or one', async () => {
    const later = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10)
    await comment(DOC, '@Bob can you check the numbers?')
    await comment(OTHER, '@Alice what about travel?', BOB)
    const transport = new StreamableHTTPClientTransport(new URL('http://hotsauce.test/mcp'), {
      requestInit: { headers: { 'x-hearth-dev-user': ALICE } },
      fetch: async (input, init) => app.request(new Request(input, init)),
    })
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(transport)
    const call = async (args: Record<string, unknown>) => {
      const result = (await client.callTool({
        name: 'list_waiting',
        arguments: args,
      })) as CallToolResult
      const first = result.content[0]
      return JSON.parse(first?.type === 'text' ? first.text : 'null')
    }
    const both = await call({ today: later, zone: 'UTC' })
    expect(both.map((w: { direction: string; title: string }) => [w.direction, w.title])).toEqual([
      ['on_others', 'Pilot plan'],
      ['on_me', 'Budget'],
    ])
    expect(both[0]).toMatchObject({
      who: { email: BOB, name: 'Bob' },
      readyToNudge: true,
      appUrl: `https://hotsauce.example.test/docs/team/${DOC}`,
    })
    expect((await call({ direction: 'on_me' })).map((w: { title: string }) => w.title)).toEqual([
      'Budget',
    ])
    await client.close()
  })

  it('refuses a key that could be a path', async () => {
    await api('POST', `/api/needs-you/${encodeURIComponent('sign:../x')}`, {
      as: BOB,
      json: { action: 'done', zone: 'UTC', date: DATE },
      status: 400,
    })
  })
})
