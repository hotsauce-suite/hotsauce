import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { runGit } from '../../src/git/index.js'
import { indexPath } from '../../src/index/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Needs you (docs/PLAN-needs-you.md R1, R3, R5, R9) through the API with dev auth, on real
// services: mentions shared with For you, due tasks, the updates line and Clear all.

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const CAROL = 'carol@example.test'
const DOC = 'docs/pilot-plan.md'
const OTHER = 'docs/budget.md'
const HOUR = 3_600_000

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
      { key: made.item, kind: 'mention', title: 'Pilot plan', why: 'Alice mentioned you: @Bob can you check the numbers?' },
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
    const cleared = await api('POST', '/api/needs-you/updates/clear', { as: BOB, json: { date: DATE } })
    expect(cleared.updates.docs).toEqual([])
  })

  it('refuses a key that could be a path', async () => {
    await api('POST', `/api/needs-you/${encodeURIComponent('sign:../x')}`, {
      as: BOB,
      json: { action: 'done', zone: 'UTC', date: DATE },
      status: 400,
    })
  })
})
