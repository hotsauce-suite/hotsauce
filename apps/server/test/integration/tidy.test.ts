import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { runGit } from '../../src/git/index.js'
import { fakePageFetcher, type LinkView } from '../../src/links/index.js'
import { FakeLLM, scriptedResponse } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import type { TidyResult, TidyRunView, TidySuggestion } from '../../src/tidy/index.js'
import { catFile, makeTempDir, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

// Tidy suggestions (docs/PLAN-tidy.md R3–R6) through the API, with dev auth. Things are made
// "now", then Tidy's clock moves on so they look old.

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const DAY = 86_400_000

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let now: Date

beforeEach(async () => {
  root = await makeTempDir('hotsauce-tidy-')
  now = new Date()
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    AUDIO_STORE: 'local',
  })
  services = createServices(config, {
    llm: new FakeLLM(scriptedResponse),
    linkFetch: fakePageFetcher,
    tidyNow: () => now,
  })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  await call('GET', '/api/me', { as: ALICE })
  await call('GET', '/api/me', { as: BOB })
})

afterEach(async () => {
  await services.editions.close()
  await services.links.idle()
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

interface Options {
  as?: string
  json?: unknown
  body?: Uint8Array
}

async function call(method: string, url: string, opts: Options = {}): Promise<Response> {
  const headers: Record<string, string> = { 'x-hearth-dev-user': opts.as ?? ALICE }
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  return app.request(url, {
    method,
    headers,
    ...(opts.json !== undefined ? { body: JSON.stringify(opts.json) } : {}),
    ...(opts.body !== undefined ? { body: opts.body as BodyInit } : {}),
  })
}

// biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
async function api<T = any>(
  method: string,
  url: string,
  opts: Options & { status?: number } = {},
): Promise<T> {
  const res = await call(method, url, opts)
  const text = await res.text()
  expect(res.status, `${method} ${url} → ${text}`).toBe(opts.status ?? 200)
  return (text ? JSON.parse(text) : null) as T
}

const later = (days: number) => {
  now = new Date(now.getTime() + days * DAY)
}
const suggest = (app: string, as = ALICE) => api<TidySuggestion>('GET', `/api/tidy/${app}`, { as })
const refs = (s: TidySuggestion) => s.items.map(({ space, id }) => ({ space, id }))

async function save(n: number, as = ALICE): Promise<LinkView> {
  const link = await api<LinkView>('POST', '/api/links', {
    status: 201,
    as,
    json: { url: `https://example.com/page-${n}` },
  })
  await services.links.idle()
  return link
}

async function addTask(title: string, extra: Record<string, unknown> = {}, as = ALICE) {
  return api<{ space: string; id: string }>('POST', '/api/tasks', {
    as,
    status: 201,
    json: { title, ...extra },
  })
}

async function upload(name: string, text: string, as = ALICE) {
  const bytes = new TextEncoder().encode(text)
  const started = await api<{ id: string; chunkBytes: number; chunks: number }>(
    'POST',
    '/api/files/uploads',
    { as, status: 201, json: { space: 'team', folder: '', name, size: bytes.length } },
  )
  for (let seq = 0; seq < started.chunks; seq++) {
    await api('PUT', `/api/files/uploads/${started.id}/chunks/${seq}`, {
      as,
      status: 204,
      body: bytes.slice(seq * started.chunkBytes, (seq + 1) * started.chunkBytes),
    })
  }
  return api<{ id: string; space: string }>('POST', `/api/files/uploads/${started.id}/complete`, {
    as,
  })
}

const tidyFile = async (space = 'alice') =>
  JSON.parse(await catFile(join(root, 'remotes', `${space}.git`), 'HEAD', '.hearth/tidy.json'))

describe('Tidy', () => {
  it('R3: Links suggests only my never-opened saves from 2+ months ago, line from 5', async () => {
    for (let n = 0; n < 5; n++) await save(n)
    const opened = await save(10)
    await save(11, BOB)
    const res = await call('PUT', `/api/links/${opened.space}/${opened.id}/reading`, {
      json: { percent: 10, anchor: 0 },
    })
    expect(res.status).toBeLessThan(300)
    expect((await suggest('links')).items).toEqual([])

    later(61)
    const s = await suggest('links')
    expect(s.app).toBe('links')
    expect(s.verb).toBe('Archive')
    expect(s.items).toHaveLength(5)
    expect(s.items.map((i) => i.id)).not.toContain(opened.id)
    expect(s.label).toBe('5 pages unread for 2 months')
    expect(s.show).toBe(true)
    // Bob's own save is his, not Alice's.
    expect((await suggest('links', BOB)).items).toHaveLength(1)
    expect((await suggest('links', BOB)).show).toBe(false)
  })

  it('R4–R5: archiving links marks them done; Bring back puts them back in Unread', async () => {
    for (let n = 0; n < 3; n++) await save(n)
    later(61)
    const s = await suggest('links')
    const result = await api<TidyResult>('POST', '/api/tidy/links', { json: { items: refs(s) } })
    expect(result.run).toMatchObject({ app: 'links', count: 3, label: '3 pages archived' })
    expect(result.skipped).toBe(0)
    const unread = await api<{ links: LinkView[] }>('GET', '/api/links?view=unread')
    expect(unread.links).toHaveLength(0)
    expect((await suggest('links')).items).toEqual([])
    const stored = await tidyFile()
    expect(stored.runs[0].items).toHaveLength(3)

    const back = await api<TidyResult>('POST', `/api/tidy/runs/${result.run.id}/undo`)
    expect(back.run.undone).toBe(true)
    expect((await api('GET', '/api/links?view=unread')).links).toHaveLength(3)
    // A second undo is harmless.
    await api('POST', `/api/tidy/runs/${result.run.id}/undo`)
  })

  it('R4: only items that still match go; anything else sent is ignored', async () => {
    const a = await save(1)
    await save(2)
    later(61)
    const bobs = await save(3, BOB)
    const result = await api<TidyResult>('POST', '/api/tidy/links', {
      json: {
        items: [
          { space: a.space, id: a.id },
          { space: bobs.space, id: bobs.id },
          { space: 'team', id: '01ARZ3NDEKTSV4RRFFQ69G5FAV' },
        ],
      },
    })
    expect(result.run.count).toBe(1)
    expect(result.skipped).toBe(2)
    const bobUnread = await api('GET', '/api/links?view=unread', { as: BOB })
    expect(bobUnread.links).toHaveLength(1)
  })

  it('R3–R5: Tasks trashes my old undated tasks and brings them back', async () => {
    const old = await addTask('Someday: learn the banjo')
    await addTask('Dated', { due: '2027-01-15' })
    await addTask('Weekly', { due: '2027-01-15', recur: 'every week' })
    await addTask('For Bob', { assignee: BOB })
    await addTask('Bob’s own', {}, BOB)
    later(31)
    const s = await suggest('tasks')
    expect(s.items.map((i) => i.title)).toEqual(['Someday: learn the banjo'])
    expect(s.verb).toBe('Move to Trash')
    expect(s.show).toBe(false)

    const result = await api<TidyResult>('POST', '/api/tidy/tasks', { json: { items: refs(s) } })
    expect(result.run.label).toBe('1 task moved to Trash')
    await api('GET', `/api/tasks/${old.space}/${old.id}`, { status: 404 })
    const trash = (await tidyFile()).runs[0].items[0].trash as string
    expect(trash).toMatch(/^\.trash\/.+\/tasks\/.+\.md$/)

    await api('POST', `/api/tidy/runs/${result.run.id}/undo`)
    const back = await api('GET', `/api/tasks/${old.space}/${old.id}`)
    expect(back.title).toBe('Someday: learn the banjo')
    const log = await runGit(join(root, 'remotes', `${old.space}.git`), ['log', '--format=%s'])
    expect(log).toContain('tasks: restore "Someday: learn the banjo"')
  })

  it('R3–R5: Files trashes extra copies I uploaded, keeps the oldest, and brings them back', async () => {
    const first = await upload('Plan.pdf', 'same bytes')
    const copy = await upload('Plan (1).pdf', 'same bytes')
    await upload('Other.pdf', 'other bytes')
    await upload('Bob.pdf', 'same bytes', BOB)
    const s = await suggest('files')
    expect(s.items.map((i) => i.id)).toEqual([copy.id])
    expect(s.label).toBe('1 duplicate copy of your files')

    const result = await api<TidyResult>('POST', '/api/tidy/files', { json: { items: refs(s) } })
    expect(result.run.count).toBe(1)
    await api('GET', `/api/files/item/team/${copy.id}`, { status: 404 })
    await api('GET', `/api/files/item/team/${first.id}`)
    expect((await suggest('files')).items).toEqual([])

    await api('POST', `/api/tidy/runs/${result.run.id}/undo`)
    const back = await api('GET', `/api/files/item/team/${copy.id}`)
    expect(back.name).toBe('Plan (1).pdf')
  })

  it('keeps tasks that have comments, so a tidy never loses a conversation', async () => {
    const talked = await addTask('Talked about', { space: 'team' })
    await addTask('Quiet', { space: 'team' })
    await api('POST', '/api/comments', {
      status: 201,
      json: { space: talked.space, path: `tasks/${talked.id}.md`, text: 'Still want this?' },
    })
    later(31)
    expect((await suggest('tasks')).items.map((i) => i.title)).toEqual(['Quiet'])
  })

  it('keeps subtasks and tasks with subtasks, since a delete takes the whole family', async () => {
    const parent = await addTask('Big project')
    await addTask('A step', { parent: parent.id })
    await addTask('Loose end')
    later(31)
    expect((await suggest('tasks')).items.map((i) => i.title)).toEqual(['Loose end'])
  })

  it('never brings back a pointer that a Files delete by me did not put in the trash', async () => {
    const file = await upload('Plan.pdf', 'some bytes')
    const pointer = await catFile(join(root, 'remotes', 'team.git'), 'HEAD', `files/${file.id}.md`)
    const forgedId = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
    const trashPath = `.trash/2026-01-01/files/${forgedId}.md`
    await services.git.commit('team', {
      author: { name: 'Alice', email: ALICE },
      message: 'docs: save',
      changes: [{ path: trashPath, content: pointer.replaceAll(file.id, forgedId) }],
    })
    const alice = await services.auth.principalForUser(`dev:${ALICE}`)
    if (!alice) throw new Error('no principal')
    await expect(services.files!.restoreFromTrash(alice, 'team', trashPath)).rejects.toMatchObject({
      code: 'forbidden',
    })
  })

  it('R6: Not now hides the line for 30 days; Recently tidied lists batches', async () => {
    for (let n = 0; n < 6; n++) await save(n)
    later(61)
    expect((await suggest('links')).show).toBe(true)
    await api('POST', '/api/tidy/links/not-now')
    const hidden = await suggest('links')
    expect(hidden.show).toBe(false)
    expect(hidden.items).toHaveLength(6)
    later(31)
    expect((await suggest('links')).show).toBe(true)

    const s = await suggest('links')
    await api('POST', '/api/tidy/links', { json: { items: refs(s).slice(0, 2) } })
    const { runs } = await api<{ runs: TidyRunView[] }>('GET', '/api/tidy/runs?app=links')
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ app: 'links', count: 2, undone: false })
    expect((await api('GET', '/api/tidy/runs?app=tasks')).runs).toEqual([])
    // Batches older than 30 days drop out.
    later(31)
    expect((await api('GET', '/api/tidy/runs')).runs).toEqual([])
  })

  it('refuses unknown apps and empty batches', async () => {
    await api('GET', '/api/tidy/boards', { status: 400 })
    await api('POST', '/api/tidy/links', { json: { items: [] }, status: 400 })
    await api('POST', '/api/tidy/runs/nope/undo', { status: 404 })
  })
})

describe('Tidy’s own file, read on every Tasks, Links and Files page', () => {
  const personal = async (email: string) =>
    (await services.spaces.visibleSpaces({ email } as never)).find((s) => s.kind === 'personal')
      ?.name ?? ''

  it('reads it from git once, then answers without a git process', async () => {
    await api('POST', '/api/tidy/tasks/not-now')
    const first = await suggest('tasks')
    const { result, calls } = await countGitSpawns(async () => ({
      suggestion: await suggest('tasks'),
      runs: await api('GET', '/api/tidy/runs?app=tasks'),
    }))
    expect(result.suggestion).toEqual(first)
    expect(result.runs).toEqual({ runs: [] })
    expect(calls).toEqual([])
  })

  it('shows a missing file as nothing snoozed, then its own write at once', async () => {
    for (let n = 0; n < 6; n++) await save(n)
    later(61)
    expect((await suggest('links')).show).toBe(true)
    expect((await countGitSpawns(() => suggest('links'))).calls).toEqual([])
    await api('POST', '/api/tidy/links/not-now')
    expect((await suggest('links')).show).toBe(false)
  })

  it('shows a change committed straight into git once it is indexed', async () => {
    for (let n = 0; n < 6; n++) await save(n)
    later(61)
    expect((await suggest('links')).show).toBe(true)
    const space = await personal(ALICE)
    const until = new Date(now.getTime() + 10 * DAY).toISOString()
    await services.git.commit(space, {
      author: { name: 'Alice', email: ALICE },
      message: 'test: snoozed on another server',
      changes: [
        {
          path: '.hearth/tidy.json',
          content: JSON.stringify({ schema: 1, snoozed: { links: until }, runs: [] }),
        },
      ],
    })
    await services.syncer.afterHeadChanged(space)
    expect((await suggest('links')).show).toBe(false)
  })

  it('keeps each member’s file to themselves', async () => {
    for (let n = 0; n < 6; n++) await save(n, ALICE)
    for (let n = 0; n < 6; n++) await save(n + 10, BOB)
    later(61)
    expect((await suggest('links', ALICE)).show).toBe(true)
    expect((await suggest('links', BOB)).show).toBe(true)
    await api('POST', '/api/tidy/links/not-now', { as: ALICE })
    expect((await suggest('links', ALICE)).show).toBe(false)
    expect((await suggest('links', BOB)).show).toBe(true)
  })
})
