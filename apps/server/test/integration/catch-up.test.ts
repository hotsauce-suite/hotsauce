import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { FakeLLM } from '../../src/meetings/llm/fake.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Catch me up (docs/PLAN-catch-up.md R3 to R6) through the API with dev auth and the fake AI.

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const CAROL = 'carol@example.test'
const DOC = 'docs/pilot-plan.md'

let root: string
let services: Services
let app: ReturnType<typeof createApp>

async function boot(env: Record<string, string> = {}, llm?: FakeLLM): Promise<void> {
  root = await makeTempDir('hotsauce-catch-up-')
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
  services = createServices(config, llm ? { llm } : {})
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  for (const who of [ALICE, BOB, CAROL]) await api('GET', '/api/me', { as: who })
  await write(DOC, '# Pilot plan\n\nThe budget is in section two.\n', ALICE)
}

async function shutdown(): Promise<void> {
  await services.comments.idle()
  await services.checkinScheduler.close()
  await services.meetings.sessions.close()
  services.meetings.calendarSync?.cache.close()
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
}

beforeEach(() => boot())
afterEach(() => shutdown())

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

async function write(path: string, content: string, as: string): Promise<void> {
  const current = await api('GET', `/api/spaces/team/file?path=${encodeURIComponent(path)}`, {
    as,
  }).catch(() => null)
  await api('PUT', '/api/spaces/team/file', {
    as,
    json: {
      path,
      content,
      ...(current?.blobOid ? { baseBlobOid: current.blobOid } : {}),
    },
  })
}

const q = (path: string) => `space=team&path=${encodeURIComponent(path)}`
const catchUp = (as: string, path = DOC) => api('GET', `/api/catch-up?${q(path)}`, { as })
const seen = (as: string, head: string, path = DOC) =>
  api('POST', '/api/catch-up/seen', { as, json: { space: 'team', path, head } })

describe('changes since the last visit (R3, R4)', () => {
  it('shows nothing on a first visit, then what others changed since', async () => {
    const first = await catchUp(BOB)
    expect(first).toMatchObject({ visitedAt: null, changes: null })
    expect(first.head).toMatch(/^[0-9a-f]{40}$/)
    expect(await seen(BOB, first.head)).toEqual({ recorded: true })
    // Opening it again at the same commit writes nothing.
    expect(await seen(BOB, first.head)).toEqual({ recorded: false })
    expect((await catchUp(BOB)).changes).toBeNull()

    await write(DOC, '# Pilot plan\n\nThe budget is in section three.\n', ALICE)
    await write(DOC, '# Pilot plan\n\nThe budget is in section three.\n\nNew risks.\n', CAROL)
    const view = await catchUp(BOB)
    expect(view.visitedAt).toEqual(expect.any(String))
    expect(view.changes).toMatchObject({
      base: first.head,
      head: view.head,
      edits: 2,
      added: 3,
      removed: 1,
      people: [
        { email: CAROL, name: 'Carol' },
        { email: ALICE, name: 'Alice' },
      ],
    })

    const gist = await api(
      'GET',
      `/api/catch-up/gist?${q(DOC)}&base=${view.changes.base}&head=${view.changes.head}`,
      { as: BOB },
    )
    expect(gist).toEqual({ gist: 'Fake gist: 3 lines added.\nThe rest reads as before.' })

    expect(await seen(BOB, view.head)).toEqual({ recorded: true })
    expect((await catchUp(BOB)).changes).toBeNull()
  })

  it('counts nothing the member wrote themselves', async () => {
    const { head } = await catchUp(ALICE)
    await seen(ALICE, head)
    await write(DOC, '# Pilot plan\n\nMine.\n', ALICE)
    expect((await catchUp(ALICE)).changes).toBeNull()
  })

  it('records only the doc’s newest commit', async () => {
    expect(await seen(BOB, 'a'.repeat(40))).toEqual({ recorded: false })
  })

  it('keeps visits per member in their personal space', async () => {
    const { head } = await catchUp(BOB)
    await seen(BOB, head)
    await write(DOC, '# Pilot plan\n\nChanged.\n', ALICE)
    expect((await catchUp(BOB)).changes?.edits).toBe(1)
    // Carol never opened it: nothing to compare.
    expect((await catchUp(CAROL)).changes).toBeNull()
  })

  it('refuses a space the member can’t open', async () => {
    await api('GET', `/api/catch-up?space=someone-else&path=${encodeURIComponent(DOC)}`, {
      as: BOB,
      status: 404,
    })
  })
})

describe('long conversations (R6)', () => {
  it('summarises a conversation longer than 8 comments', async () => {
    for (let i = 1; i <= 8; i++) {
      await api('POST', '/api/comments', {
        as: i % 2 ? ALICE : BOB,
        json: { space: 'team', path: DOC, text: `Point ${i}` },
        status: 201,
      })
    }
    expect(await api('GET', `/api/catch-up/thread?${q(DOC)}`, { as: CAROL })).toEqual({
      summary: null,
      count: 8,
    })
    await api('POST', '/api/comments', {
      as: CAROL,
      json: { space: 'team', path: DOC, text: 'Point 9' },
      status: 201,
    })
    expect(await api('GET', `/api/catch-up/thread?${q(DOC)}`, { as: CAROL })).toEqual({
      summary: 'Fake summary of 9 comments.\nNothing is decided yet.',
      count: 9,
    })
  })
})

describe('renamed docs, AI off and caching', () => {
  it('diffs a doc that was moved since the last visit', async () => {
    const { head } = await catchUp(BOB)
    await seen(BOB, head)
    const moved = 'docs/pilot-plan-v2.md'
    await api('POST', '/api/spaces/team/move', { as: ALICE, json: { from: DOC, to: moved } })
    await write(moved, '# Pilot plan\n\nThe budget is in section two.\n\nOne more line.\n', ALICE)
    const view = await catchUp(BOB, moved)
    expect(view.changes).toMatchObject({ added: 2, removed: 0 })
    const { diff } = await api(
      'GET',
      `/api/catch-up/diff?${q(moved)}&base=${view.changes.base}&head=${view.changes.head}`,
      { as: BOB },
    )
    expect(diff).toContain('+One more line.')
    expect(diff).not.toContain('-The budget')
  })

  it('asks the AI once per change and caches the answer', async () => {
    await shutdown()
    const llm = new FakeLLM()
    await boot({}, llm)
    const { head } = await catchUp(BOB)
    await seen(BOB, head)
    await write(DOC, '# Pilot plan\n\nThe budget is in section three.\n', ALICE)
    const { changes } = await catchUp(BOB)
    const url = `/api/catch-up/gist?${q(DOC)}&base=${changes.base}&head=${changes.head}`
    const before = llm.calls.length
    const a = await api('GET', url, { as: BOB })
    const b = await api('GET', url, { as: CAROL })
    expect(b).toEqual(a)
    expect(llm.calls.length - before).toBe(1)

    for (let i = 1; i <= 9; i++) {
      await api('POST', '/api/comments', {
        as: ALICE,
        json: { space: 'team', path: DOC, text: `Point ${i}` },
        status: 201,
      })
    }
    const mark = llm.calls.length
    await api('GET', `/api/catch-up/thread?${q(DOC)}`, { as: BOB })
    await api('GET', `/api/catch-up/thread?${q(DOC)}`, { as: CAROL })
    expect(llm.calls.length - mark).toBe(1)
  })

  it('returns no gist or summary when AI is off', async () => {
    await shutdown()
    await boot({ LLM_PROVIDER: 'none' })
    const { head } = await catchUp(BOB)
    await seen(BOB, head)
    await write(DOC, '# Pilot plan\n\nChanged.\n', ALICE)
    const { changes } = await catchUp(BOB)
    expect(changes.edits).toBe(1)
    expect(
      await api('GET', `/api/catch-up/gist?${q(DOC)}&base=${changes.base}&head=${changes.head}`, {
        as: BOB,
      }),
    ).toEqual({ gist: null })
    for (let i = 1; i <= 9; i++) {
      await api('POST', '/api/comments', {
        as: ALICE,
        json: { space: 'team', path: DOC, text: `Point ${i}` },
        status: 201,
      })
    }
    expect(await api('GET', `/api/catch-up/thread?${q(DOC)}`, { as: BOB })).toEqual({
      summary: null,
      count: 9,
    })
  })

  it('moves the visit forward when teammates commented since, even with no edits', async () => {
    const { head } = await catchUp(BOB)
    await seen(BOB, head)
    expect(await seen(BOB, head)).toEqual({ recorded: false })
    await api('POST', '/api/comments', {
      as: ALICE,
      json: { space: 'team', path: DOC, text: 'A new thought' },
      status: 201,
    })
    expect(await seen(BOB, head)).toEqual({ recorded: true })
    expect(await seen(BOB, head)).toEqual({ recorded: false })
  })
})
