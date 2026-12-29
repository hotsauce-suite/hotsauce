import { join } from 'node:path'
import type { LinkResolution, LinkSuggestion } from '@hotsauce/format'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import type { MentionList } from '../../src/mentions/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Double-bracket links between everything (docs/PLAN-double-bracket-links.md): only what the
// member can open is offered, opened or listed.

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'

let root: string
let services: Services
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  root = await makeTempDir('hotsauce-wiki-')
  services = createServices(
    loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      HOST_KIND: 'local',
      DATA_DIR: join(root, 'data'),
      LOCAL_HOST_DIR: join(root, 'remotes'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
    }),
  )
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  await call('GET', '/api/me', ALICE)
  await call('GET', '/api/me', BOB)
})

afterEach(async () => {
  services.index.close()
  await removeDir(root)
})

function call(method: string, url: string, as = ALICE, json?: unknown) {
  return app.request(url, {
    method,
    headers: {
      'x-hearth-dev-user': as,
      ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  })
}

async function ok<T>(method: string, url: string, as = ALICE, json?: unknown): Promise<T> {
  const res = await call(method, url, as, json)
  const text = await res.text()
  expect(res.status, `${method} ${url} → ${text}`).toBe(200)
  return JSON.parse(text) as T
}

const write = (space: string, path: string, content: string, as = ALICE) =>
  ok('PUT', `/api/spaces/${space}/file`, as, { path, content })
const read = (space: string, path: string, as = ALICE) =>
  ok<{ content: string }>(
    'GET',
    `/api/spaces/${space}/file?path=${encodeURIComponent(path)}`,
    as,
  ).then((f) => f.content)
const resolve = (space: string, target: string, as = ALICE, text?: string) =>
  ok<LinkResolution[]>('POST', '/api/wiki-links/resolve', as, {
    space,
    links: [{ target, text }],
  }).then((r) => r[0])
const suggest = (q: string, space: string, as = ALICE) =>
  ok<LinkSuggestion[]>(
    'GET',
    `/api/wiki-links/targets?q=${encodeURIComponent(q)}&space=${space}`,
    as,
  )
const mentions = (space: string, path: string, as = ALICE) =>
  ok<MentionList>('GET', `/api/mentions?space=${space}&path=${encodeURIComponent(path)}`, as)

const meeting = (title: string, attendees: string[], body: string) =>
  `---\ntype: meeting\ntitle: ${title}\ndate: 2026-12-01T10:00:00Z\nattendees:\n${attendees
    .map((a) => `  - ${a}\n`)
    .join('')}---\n${body}`

describe('opening and offering', () => {
  it('finds docs, meetings, tasks and people, people first', async () => {
    await write('team', 'docs/ben-plan.md', '# Ben plan\n')
    await write(
      'team',
      'meetings/2026-12-01-intro.md',
      meeting('Intro', ['Ben Cogan <ben@acme.test>'], 'Hello\n'),
    )
    const offered = await suggest('ben', 'team')
    expect(offered.map((s) => [s.kind, s.target])).toEqual([
      ['person', 'Ben Cogan'],
      ['docs', 'docs/ben-plan'],
    ])
    expect(await resolve('team', 'ben cogan')).toMatchObject({
      status: 'found',
      item: { kind: 'person', path: 'people/ben@acme.test' },
    })
    expect(await resolve('team', 'Ben Plan')).toMatchObject({ status: 'found' })
    expect(await resolve('team', 'Nobody')).toEqual({ status: 'none' })
  })

  it('never names or offers what is in someone else’s space', async () => {
    await write('bob', 'docs/raise.md', '# My raise\n', BOB)
    expect(await resolve('team', 'My raise')).toEqual({ status: 'none' })
    expect(await resolve('team', 'bob/docs/raise')).toEqual({ status: 'hidden' })
    expect(await resolve('team', 'bob/docs/not-there')).toEqual({ status: 'hidden' })
    expect(await suggest('raise', 'team')).toEqual([])
    expect(await suggest('raise', 'team', BOB)).toMatchObject([{ target: 'bob/docs/raise' }])
    // Naming the space in the request opens nothing either.
    expect(await resolve('bob', 'docs/raise')).toEqual({ status: 'none' })
    expect(await mentions('bob', 'docs/raise.md')).toEqual({ linked: [], unlinked: [] })
  })
})

describe('mentions', () => {
  it('lists linked and unlinked mentions with their sentence, from pages the member can open', async () => {
    await write('team', 'docs/q4-plan.md', '# Q4 plan\n\nThe Q4 plan itself.\n')
    await write('team', 'docs/by-name.md', '# By name\n\nFirst. See [[Q4 plan]] today. Last.\n')
    await write('team', 'docs/by-path.md', '# By path\n\n- [[docs/q4-plan|the plan]]\n')
    await write('team', 'docs/ordinary.md', '# Ordinary\n\nRead [this](q4-plan.md).\n')
    await write('team', 'docs/words.md', '# Words\n\nWe agreed the q4 plan is late.\n')
    await write(
      'bob',
      'docs/secret.md',
      '# Secret\n\n[[team/docs/q4-plan|Q4 plan]] and Q4 plan\n',
      BOB,
    )

    const forAlice = await mentions('team', 'docs/q4-plan.md')
    expect(forAlice.linked.map((p) => p.title).sort()).toEqual(['By name', 'By path', 'Ordinary'])
    expect(forAlice.linked.find((p) => p.title === 'By name')?.mentions).toMatchObject([
      { before: 'See ', match: 'Q4 plan', after: ' today.' },
    ])
    expect(forAlice.unlinked).toMatchObject([
      { title: 'Words', canLink: true, mentions: [{ match: 'q4 plan' }] },
    ])
    const forBob = await mentions('team', 'docs/q4-plan.md', BOB)
    expect(forBob.linked.map((p) => p.title)).toContain('Secret')
  })

  it('lists what mentions a person', async () => {
    await write(
      'team',
      'meetings/2026-12-01-intro.md',
      meeting('Intro', ['Ben Cogan <ben@acme.test>'], 'Hello\n'),
    )
    await write('team', 'docs/a.md', '# A\n\nAsk [[Ben Cogan]].\n')
    await write('team', 'docs/b.md', '# B\n\nBen Cogan said yes.\n')
    const list = await mentions('', 'people/ben@acme.test')
    expect(list.linked.map((p) => p.title)).toEqual(['A'])
    expect(list.unlinked.map((p) => p.title)).toEqual(['B'])
  })

  it('turns an unlinked mention into a link, and nothing else', async () => {
    const before = '---\ntitle: Words\nodd:   spacing\n---\n\nThe q4 plan is late.\n| a |\n'
    await write('team', 'docs/q4-plan.md', '# Q4 plan\n')
    await write('team', 'docs/words.md', before)
    const saved = await read('team', 'docs/words.md')
    const [page] = (await mentions('team', 'docs/q4-plan.md')).unlinked
    const link = {
      item: { space: 'team', path: 'docs/q4-plan.md' },
      page: { space: 'team', path: 'docs/words.md' },
      at: page?.mentions[0]?.at,
      words: 'q4 plan',
    }
    await ok('POST', '/api/mentions/link', ALICE, link)
    expect(await read('team', 'docs/words.md')).toBe(
      saved.replace('q4 plan', '[[docs/q4-plan|q4 plan]]'),
    )
    const after = await mentions('team', 'docs/q4-plan.md')
    expect(after.unlinked).toEqual([])
    expect(after.linked).toHaveLength(1)
    // It is a link now, so the same press again changes nothing.
    expect((await call('POST', '/api/mentions/link', ALICE, link)).status).toBe(409)
  })

  it('links a name with a bar in it', async () => {
    await write('team', 'docs/k.md', '---\ntitle: Acme | Kickoff\n---\n\nHi\n')
    await write('team', 'docs/w.md', '# W\n\nAt Acme | Kickoff we met.\n')
    const [page] = (await mentions('team', 'docs/k.md')).unlinked
    await ok('POST', '/api/mentions/link', ALICE, {
      item: { space: 'team', path: 'docs/k.md' },
      page: { space: 'team', path: 'docs/w.md' },
      at: page?.mentions[0]?.at,
      words: page?.mentions[0]?.words,
    })
    expect(await read('team', 'docs/w.md')).toContain('At [[docs/k|Acme Kickoff]] we met.')
  })

  it('writes only where the member may', async () => {
    await write('team', 'docs/q4-plan.md', '# Q4 plan\n')
    await write('bob', 'docs/w.md', '# W\n\nQ4 plan\n', BOB)
    const res = await call('POST', '/api/mentions/link', ALICE, {
      item: { space: 'team', path: 'docs/q4-plan.md' },
      page: { space: 'bob', path: 'docs/w.md' },
      at: 5,
      words: 'Q4 plan',
    })
    expect(res.status).toBe(404)
  })
})

describe('titles and moves', () => {
  it('takes the words of a link in a heading for the title', async () => {
    await write('team', 'docs/t.md', '# [[alice/docs/secret-deal|Acme]] notes\n')
    expect(await resolve('team', 'Acme notes')).toMatchObject({
      status: 'found',
      item: { path: 'docs/t.md', title: 'Acme notes' },
    })
  })

  it('keeps a shared doc’s links on the personal files they meant', async () => {
    await write('alice', 'docs/notes.md', '# My notes\n')
    await write('team', 'docs/notes.md', '# Team notes\n')
    await write('alice', 'docs/a.md', '# A\n\nSee [[docs/notes|My notes]].\n')
    await ok('POST', '/api/spaces/alice/share-to-team', ALICE, {
      path: 'docs/a.md',
      toFolder: 'docs',
    })
    expect(await read('team', 'docs/a.md')).toContain('See [[alice/docs/notes|My notes]].')
    expect(await resolve('team', 'alice/docs/notes')).toMatchObject({ item: { title: 'My notes' } })
    expect(await resolve('team', 'alice/docs/notes', BOB)).toEqual({ status: 'hidden' })
  })

  it('updates links with accents, and links that name the space inside a moved folder', async () => {
    await write('team', 'docs/x/resume-plan.md', '# Old name\n')
    await write('team', 'docs/x/b.md', '# B\n\n[[team/docs/x/resume-plan|r]]\n')
    await write('team', 'docs/c.md', '# C\n\n[[Résumé plan]]\n')
    await ok('POST', '/api/spaces/team/move', ALICE, {
      from: 'docs/x/resume-plan.md',
      to: 'docs/x/cv.md',
    })
    expect((await resolve('team', linkIn(await read('team', 'docs/c.md'))))?.status).toBe('found')
    await ok('POST', '/api/spaces/team/move', ALICE, { from: 'docs/x', to: 'docs/y' })
    expect(await read('team', 'docs/y/b.md')).toContain('[[team/docs/y/cv|r]]')
  })
})

const linkIn = (text: string) => /\[\[([^\]|]+)/.exec(text)?.[1] ?? ''
