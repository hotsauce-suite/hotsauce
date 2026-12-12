import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { runGit } from '../../src/git/index.js'
import { type EditionView, fakePageFetcher, type LinkView } from '../../src/links/index.js'
import { FakeLLM, type LLMRequest, scriptedResponse } from '../../src/meetings/index.js'
import { FakePushSender } from '../../src/meetings/reminders/sender.js'
import { createServices, type Services } from '../../src/services.js'
import { catFile, makeTempDir, removeDir } from '../helpers/git.js'

// The Daily Edition (docs/PLAN-daily-edition.md R4–R7) through the API, with dev auth.

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const NY = 'America/New_York'

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let llm: FakeLLM
let push: FakePushSender
let now: Date
let respond: (req: LLMRequest) => string

const editionCalls = () => llm.calls.filter((c) => c.messages[0]?.content.includes('<saved_pages>'))

beforeEach(async () => {
  root = await makeTempDir('hotsauce-edition-')
  // Saturday, December 12, 9:00 AM in New York.
  now = new Date('2026-12-12T14:00:00Z')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    PUBLIC_URL: 'https://hearth.example.test',
  })
  respond = scriptedResponse
  llm = new FakeLLM((req) => respond(req))
  push = new FakePushSender()
  services = createServices(config, {
    llm,
    pushSender: push,
    linkFetch: fakePageFetcher,
    editionNow: () => now,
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
}

async function call(method: string, url: string, opts: Options = {}): Promise<Response> {
  const headers: Record<string, string> = { 'x-hearth-dev-user': opts.as ?? ALICE }
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  return app.request(url, {
    method,
    headers,
    ...(opts.json !== undefined ? { body: JSON.stringify(opts.json) } : {}),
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

async function save(url: string, opts: Options & { space?: string } = {}): Promise<LinkView> {
  const link = await api<LinkView>('POST', '/api/links', {
    status: 201,
    as: opts.as ?? ALICE,
    json: { url, ...(opts.space ? { space: opts.space } : {}) },
  })
  await services.links.idle()
  return link
}

const edition = (as = ALICE) => api<EditionView>('GET', `/api/links/edition?tz=${NY}`, { as })
const titles = (e: EditionView) => e.topics.flatMap((t) => t.links.map((l) => l.title))
const storedDate = async () =>
  JSON.parse(await catFile(join(root, 'remotes', 'alice.git'), 'HEAD', '.hearth/edition.json'))
    .edition.date as string
const subscribe = () =>
  api('POST', '/api/meetings/reminders', {
    json: {
      subscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/alice',
        keys: { p256dh: 'p', auth: 'a' },
      },
    },
    status: 204,
  })
const commits = async (space: string) =>
  (await runGit(join(root, 'remotes', `${space}.git`), ['log', '--format=%s'])).trim().split('\n')

describe('Daily Edition', () => {
  it('R4: an empty edition when nothing is waiting, with default settings', async () => {
    const e = await edition()
    expect(e).toMatchObject({
      date: '2026-12-12',
      label: 'Saturday, December 12',
      topics: [],
      settings: { hour: 7, notify: true },
    })
    expect(editionCalls()).toHaveLength(0)
    const file = JSON.parse(
      await catFile(join(root, 'remotes', 'alice.git'), 'HEAD', '.hearth/edition.json'),
    )
    expect(file.edition.date).toBe('2026-12-12')
  })

  it('R4 Q1: only the member’s own unread, unfinished saves, grouped by the AI once', async () => {
    await save('https://a.test/first-read')
    await save('https://a.test/second-read')
    await save('https://a.test/team-read', { space: 'team' })
    const done = await save('https://a.test/done-read')
    const finished = await save('https://a.test/finished-read')
    await save('https://a.test/bobs-read', { as: BOB, space: 'team' })
    await api('PATCH', `/api/links/alice/${done.id}`, { json: { archived: true } })
    await api('PUT', `/api/links/alice/${finished.id}/reading`, {
      status: 204,
      json: { anchor: 9, percent: 99 },
    })
    const e = await edition()
    expect(titles(e).sort()).toEqual(['First read', 'Second read', 'Team read'].sort())
    expect(e.topics.map((t) => t.name)).toEqual(['Reading'])
    expect(editionCalls()).toHaveLength(0) // three pages: by tag, no AI (Q2)
    expect(e.topics[0]?.links[0]?.summary).toContain('in a sentence')
  })

  it('R4 Q2: four or more pages go to the AI once; asking again doesn’t make it again', async () => {
    for (const n of ['one', 'two', 'three', 'four', 'five']) await save(`https://a.test/${n}`)
    const e = await edition()
    expect(editionCalls()).toHaveLength(1)
    expect(e.topics.map((t) => [t.name, t.links.length])).toEqual([
      ['Worth your morning', 3],
      ['When you have time', 2],
    ])
    expect(editionCalls()[0]?.system).toContain('information only')
    await edition()
    expect(editionCalls()).toHaveLength(1)
    // The pages stay in the edition, marked, once read or done.
    const first = e.topics[0]?.links[0] as LinkView
    await api('PATCH', `/api/links/${first.space}/${first.id}`, { json: { archived: true } })
    const again = await edition()
    expect(again.topics[0]?.links[0]).toMatchObject({ id: first.id, archived: true })
    // Refresh makes it again now, without the done one.
    const fresh = await api<EditionView>('POST', '/api/links/edition/refresh')
    expect(titles(fresh)).not.toContain(first.title)
    expect(editionCalls()).toHaveLength(2)
  })

  it('R4: the AI failing falls back to tags', async () => {
    respond = (req) => {
      if (req.messages[0]?.content.includes('<saved_pages>')) throw new Error('down')
      return scriptedResponse(req)
    }
    for (const n of ['one', 'two', 'three', 'four']) await save(`https://a.test/${n}`)
    const e = await edition()
    expect(e.topics.map((t) => t.name)).toEqual(['Reading'])
  })

  it('R5: Archive the rest marks done only pages not opened, and Undo brings them back', async () => {
    const opened = await save('https://a.test/opened')
    const left = await save('https://a.test/left')
    const also = await save('https://a.test/also-left')
    const { generated } = await edition()
    await api('PUT', `/api/links/alice/${opened.id}/reading`, {
      status: 204,
      json: { anchor: 1, percent: 20 },
    })
    const { archived } = await api('POST', '/api/links/edition/archive-rest', {
      json: { generated },
    })
    expect(archived.map((r: { id: string }) => r.id).sort()).toEqual([left.id, also.id].sort())
    const unread = (await api('GET', '/api/links')).links as LinkView[]
    expect(unread.map((l) => l.id)).toEqual([opened.id])
    for (const r of archived)
      await api('PATCH', `/api/links/${r.space}/${r.id}`, { json: { archived: false } })
    expect(((await api('GET', '/api/links')).links as LinkView[]).length).toBe(3)
  })

  it('R5: an edition made after the one on screen isn’t archived', async () => {
    await save('https://a.test/yesterdays-read')
    const first = await edition()
    now = new Date('2026-12-13T14:00:00Z') // the next morning, made by another tab
    await save('https://a.test/todays-read')
    const next = await edition()
    expect(next.date).toBe('2026-12-13')
    const stale = { generated: first.generated }
    await api('POST', '/api/links/edition/archive-rest', { json: stale, status: 409 })
    // Make it again the same day, in another tab: the first tab's edition is stale too.
    now = new Date('2026-12-13T14:30:00Z')
    await save('https://a.test/newer-read')
    await api('POST', '/api/links/edition/refresh')
    await api('POST', '/api/links/edition/archive-rest', {
      json: { generated: next.generated },
      status: 409,
    })
    expect(((await api('GET', '/api/links')).links as LinkView[]).length).toBe(3)
    await api('POST', '/api/links/edition/archive-rest', { json: {}, status: 400 })
  })

  it('R2: a long history of done pages doesn’t crowd out an older unread one', async () => {
    const old = await save('https://a.test/old-unread')
    for (let n = 0; n < 3; n++) {
      const l = await save(`https://a.test/done-${n}`)
      await api('PATCH', `/api/links/alice/${l.id}`, { json: { archived: true } })
    }
    const listed = services.links.list.bind(services.links)
    // Only two links fit the read: the newest done ones, unless the read asks for unread first.
    services.links.list = (p, f) => listed(p, { ...f, limit: Math.min(f?.limit ?? 2, 2) })
    expect(titles(await edition()).length).toBe(1)
    expect((await edition()).topics[0]?.links[0]?.id).toBe(old.id)
  })

  it('R6: saves the hour and the switch; a bad hour is refused', async () => {
    expect(await api('PUT', '/api/links/edition/settings', { json: { hour: 6 } })).toEqual({
      hour: 6,
      notify: true,
    })
    expect(await api('PUT', '/api/links/edition/settings', { json: { notify: false } })).toEqual({
      hour: 6,
      notify: false,
    })
    await api('PUT', '/api/links/edition/settings', { json: { hour: 24 }, status: 400 })
    expect((await edition()).settings).toEqual({ hour: 6, notify: false })
    expect((await commits('alice')).some((m) => m === 'links: edition "settings"')).toBe(true)
  })

  it('R4: before the member’s hour the current edition is still yesterday’s', async () => {
    now = new Date('2026-12-12T10:00:00Z') // 5 AM New York
    expect((await edition()).date).toBe('2026-12-11')
  })

  it('R7: each morning at the hour, made once, with one notification when there are pages', async () => {
    await api('POST', '/api/meetings/reminders', {
      json: {
        subscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/alice',
          keys: { p256dh: 'p', auth: 'a' },
        },
      },
      status: 204,
    })
    // Enrols Alice in New York, at 5 AM: before her hour, so it shows yesterday's (empty) one.
    now = new Date('2026-12-12T10:00:00Z')
    await edition()
    await save('https://a.test/morning-read')
    await services.editions.tick()
    expect(push.sent).toEqual([])
    now = new Date('2026-12-12T12:05:00Z') // 7:05 AM
    await services.editions.tick()
    expect(push.sent.map((s) => s.payload)).toEqual([
      {
        title: 'Your Daily Edition',
        body: '1 page: Reading',
        url: '/links?view=edition',
        tag: 'edition-2026-12-12',
      },
    ])
    now = new Date('2026-12-12T12:20:00Z')
    await services.editions.tick()
    expect(push.sent).toHaveLength(1)
    // The next morning, with the switch off: made by the pass, but no notification.
    await api('PUT', '/api/links/edition/settings', { json: { notify: false } })
    now = new Date('2026-12-13T12:05:00Z')
    await services.editions.tick()
    expect(push.sent).toHaveLength(1)
    expect(await storedDate()).toBe('2026-12-13')
  })

  it('R7: moving the hour later that morning keeps today’s edition and sends nothing more', async () => {
    await subscribe()
    now = new Date('2026-12-12T10:00:00Z')
    await edition()
    await save('https://a.test/morning-read')
    now = new Date('2026-12-12T12:05:00Z') // 7:05 AM: made and sent
    await services.editions.tick()
    expect(push.sent).toHaveLength(1)
    const made = editionCalls().length
    now = new Date('2026-12-12T13:00:00Z') // 8 AM: the hour moves to 9
    await api('PUT', '/api/links/edition/settings', { json: { hour: 9 } })
    expect((await edition()).date).toBe('2026-12-12')
    now = new Date('2026-12-12T14:05:00Z') // 9:05 AM
    await services.editions.tick()
    expect(push.sent).toHaveLength(1)
    expect(await storedDate()).toBe('2026-12-12')
    expect(editionCalls().length).toBe(made)
  })

  it('R7: the morning closes five hours after the hour, and an evening hour runs past midnight', async () => {
    await subscribe()
    now = new Date('2026-12-12T10:00:00Z')
    await edition()
    await save('https://a.test/late-read')
    now = new Date('2026-12-12T17:05:00Z') // 12:05 PM: past 7 AM + 5 hours
    await services.editions.tick()
    expect(push.sent).toEqual([])
    expect(await storedDate()).toBe('2026-12-11')
    await api('PUT', '/api/links/edition/settings', { json: { hour: 22 } })
    now = new Date('2026-12-13T05:30:00Z') // 12:30 AM on the 13th: still the 22:00 morning
    await services.editions.tick()
    expect(push.sent.map((s) => s.payload.tag)).toEqual(['edition-2026-12-12'])
  })

  it('R7: no notification for an empty edition, or one already opened that morning', async () => {
    await subscribe()
    now = new Date('2026-12-12T12:05:00Z')
    await edition() // opened at 7:05, before the pass
    await save('https://a.test/later-read')
    await services.editions.tick()
    expect(push.sent).toEqual([])
    now = new Date('2026-12-13T12:05:00Z')
    await api('PATCH', `/api/links/alice/${(await api('GET', '/api/links')).links[0].id}`, {
      json: { archived: true },
    })
    await services.editions.tick()
    expect(push.sent).toEqual([])
  })
})
