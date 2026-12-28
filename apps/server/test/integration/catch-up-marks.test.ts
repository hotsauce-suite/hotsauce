import { join } from 'node:path'
import { parseVisits, VISITS_PATH } from '@hotsauce/format'
import { ulid } from 'ulid'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, OutsideEditor, removeDir } from '../helpers/git.js'

// Catch me up's "last visited" marks (docs/PLAN-catch-up.md R4, docs/PLAN-speed-cost-hunt.md):
// opening a doc keeps the mark in memory, and every pending mark is written to
// `.hearth/visits.json` in one commit about once a minute and when the server shuts down. Reads
// see a mark the moment it is made.
//
// The same suite runs against every host adapter this environment can reach, as hosts.test.ts
// does: LocalHost always; Forgejo with FORGEJO_URL + FORGEJO_TOKEN (scripts/forgejo-init.sh);
// GitHub only with GITHUB_TOKEN + GITHUB_TEST_ORG, since it creates and deletes real repositories.
// Each test works in a personal space of its own, so runs against a real host never share a repo.

interface HostCase {
  name: string
  env: (root: string) => Record<string, string>
}

const hostCases: HostCase[] = [
  { name: 'local', env: (root) => ({ HOST_KIND: 'local', LOCAL_HOST_DIR: join(root, 'remotes') }) },
]
const { FORGEJO_URL, FORGEJO_TOKEN, GITHUB_TOKEN, GITHUB_TEST_ORG } = process.env
if (FORGEJO_URL && FORGEJO_TOKEN) {
  hostCases.push({
    name: 'forgejo',
    env: () => ({
      HOST_KIND: 'forgejo',
      FORGEJO_URL,
      FORGEJO_TOKEN,
      FORGEJO_ORG: process.env.FORGEJO_ORG ?? 'hotsauce-test',
    }),
  })
}
if (GITHUB_TOKEN && GITHUB_TEST_ORG) {
  hostCases.push({
    name: 'github',
    env: () => ({ HOST_KIND: 'github', GITHUB_TOKEN, GITHUB_ORG: GITHUB_TEST_ORG }),
  })
}

const MINUTE = 60_000
const runId = ulid().toLowerCase().slice(-10)
let counter = 0

describe.each(hostCases)('last-visited marks are saved once a minute: $name', (host) => {
  let root: string
  let services: Services
  let app: ReturnType<typeof createApp>
  let email: string
  let space: string

  beforeEach(async () => {
    root = await makeTempDir('hotsauce-catch-up-marks-')
    const config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      DATA_DIR: join(root, 'data'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
      ...host.env(root),
    })
    services = createServices(config)
    app = createApp(services)
    space = `v${runId}${counter++}`
    email = `${space}@example.test`
    await api('GET', '/api/me')
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await services.catchUp.close()
    await services.comments.idle()
    if (host.name !== 'local') await services.host.deleteRepo(space).catch(() => {})
    services.index.close()
    await removeDir(root)
  })

  // biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
  async function api(method: string, url: string, json?: unknown): Promise<any> {
    const headers: Record<string, string> = { 'x-hearth-dev-user': email }
    if (json !== undefined) headers['content-type'] = 'application/json'
    const res = await app.request(url, {
      method,
      headers,
      ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
    })
    const text = await res.text()
    expect(res.status, `${method} ${url} → ${text}`).toBe(200)
    return text ? JSON.parse(text) : null
  }

  const docs = Array.from({ length: 10 }, (_, i) => `docs/doc-${i}.md`)

  /** Ten docs in the member's own space, in one commit. */
  async function seedDocs(): Promise<void> {
    await services.git.commit(space, {
      changes: docs.map((path, i) => ({ path, content: `# Doc ${i}\n\nText ${i}.\n` })),
      author: { name: 'Seed', email: 'seed@example.test' },
      message: 'seed',
    })
    await services.syncer.afterHeadChanged(space)
  }

  const q = (path: string) => `space=${space}&path=${encodeURIComponent(path)}`
  const view = (path: string) => api('GET', `/api/catch-up?${q(path)}`)
  /** Opens a doc as the web app does: reads what changed, then marks it seen. */
  async function open(path: string): Promise<{ head: string; recorded: boolean }> {
    const { head } = await view(path)
    const { recorded } = await api('POST', '/api/catch-up/seen', { space, path, head })
    return { head, recorded }
  }

  /** Commits that touched the marks file, newest first. */
  const markCommits = () => services.git.log(space, { path: VISITS_PATH, limit: 50 })
  const savedMarks = async () => {
    const file = await services.git.readFile(space, VISITS_PATH).catch(() => null)
    return parseVisits(file?.content ?? '').docs
  }
  const key = (path: string) => `${space}:${services.index.getFile(space, path)?.id ?? path}`

  it('ten first opens make no commit until the minute is up, then exactly one with all ten', async () => {
    await seedDocs()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(new Date('2026-12-28T09:00:00Z'))
    const heads = new Map<string, string>()
    for (const path of docs) {
      const { head, recorded } = await open(path)
      expect(recorded).toBe(true)
      heads.set(path, head)
    }
    expect(await markCommits()).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(MINUTE - 1_000)
    expect(await markCommits()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1_000)
    vi.useRealTimers()
    await vi.waitFor(async () => expect(await markCommits()).toHaveLength(1), {
      timeout: 20_000,
      interval: 50,
    })
    await services.catchUp.flush()
    expect(await markCommits()).toHaveLength(1)
    const marks = await savedMarks()
    for (const path of docs) expect(marks[key(path)]?.commit).toBe(heads.get(path))
    expect(Object.keys(marks)).toHaveLength(10)
  })

  it('reads see a mark before it is saved, and an open at the same commit marks nothing new', async () => {
    await seedDocs()
    const [path] = docs as [string]
    expect((await view(path)).visitedAt).toBeNull()
    const { head } = await open(path)
    expect(await markCommits()).toHaveLength(0)
    const after = await view(path)
    expect(after.visitedAt).toEqual(expect.any(String))
    expect(after.changes).toBeNull()
    // The unsaved mark counts: opening again at the same commit records nothing.
    expect(await api('POST', '/api/catch-up/seen', { space, path, head })).toEqual({
      recorded: false,
    })

    // A teammate's change since the unsaved mark shows as new.
    await services.git.commit(space, {
      changes: [{ path, content: '# Doc 0\n\nRewritten.\n' }],
      author: { name: 'Mate', email: 'mate@example.test' },
      message: 'edit',
    })
    await services.syncer.afterHeadChanged(space)
    const later = await view(path)
    expect(later.changes).toMatchObject({ base: head, edits: 1 })
    expect(await markCommits()).toHaveLength(0)
  })

  it('shutting down saves every pending mark in one commit', async () => {
    await seedDocs()
    for (const path of docs.slice(0, 3)) await open(path)
    expect(await markCommits()).toHaveLength(0)
    await services.catchUp.close()
    expect(await markCommits()).toHaveLength(1)
    const marks = await savedMarks()
    for (const path of docs.slice(0, 3)) expect(marks[key(path)]).toBeDefined()
    // A mark made after shutdown began is saved straight away, ahead of the last git drain.
    await open(docs[3] as string)
    await vi.waitFor(async () => expect(await markCommits()).toHaveLength(2), {
      timeout: 10_000,
      interval: 50,
    })
    await services.catchUp.settled()
    expect((await savedMarks())[key(docs[3] as string)]).toBeDefined()
  })

  it('a mark made while a save is running is kept, and saved the next time', async () => {
    await seedDocs()
    const [first, during] = docs as [string, string]
    await open(first)
    const commit = services.git.commit.bind(services.git)
    let opened = false
    vi.spyOn(services.git, 'commit').mockImplementation(async (s, args) => {
      if (!opened && args.changes[0]?.path === VISITS_PATH) {
        opened = true
        expect((await open(during)).recorded).toBe(true)
      }
      return commit(s, args)
    })
    await services.catchUp.flush()
    expect(await markCommits()).toHaveLength(1)
    expect((await savedMarks())[key(first)]).toBeDefined()
    expect((await savedMarks())[key(during)]).toBeUndefined()
    // Not saved yet, but it counts: reads see it.
    expect((await view(during)).visitedAt).toEqual(expect.any(String))
    await services.catchUp.flush()
    expect(await markCommits()).toHaveLength(2)
    expect((await savedMarks())[key(during)]).toBeDefined()
  })

  it('a save that fails keeps its marks and the next one writes them', async () => {
    await seedDocs()
    const [path] = docs as [string]
    const { head } = await open(path)
    const spy = vi
      .spyOn(services.git, 'commit')
      .mockRejectedValueOnce(new Error('push failed: host unreachable'))
    await expect(services.catchUp.flush()).rejects.toThrow('host unreachable')
    expect(await markCommits()).toHaveLength(0)
    expect((await view(path)).visitedAt).toEqual(expect.any(String))
    spy.mockRestore()
    await services.catchUp.flush()
    expect(await markCommits()).toHaveLength(1)
    expect((await savedMarks())[key(path)]?.commit).toBe(head)
  })

  it('a save racing an outside edit of the marks file keeps both', async () => {
    await seedDocs()
    const [mine, theirs] = docs as [string, string]
    const { head } = await open(mine)
    // Another device (or a person) pushes its own marks straight to the host, unseen here.
    const { cloneUrl } = await services.host.ensureRepo(space)
    const editor = await OutsideEditor.clone(cloneUrl, join(root, 'outside'))
    const other = `${space}:outside-doc`
    await editor.push({
      [VISITS_PATH]: `${JSON.stringify(
        {
          schema: 1,
          docs: { [other]: { commit: 'b'.repeat(40), at: '2026-12-01T00:00:00.000Z' } },
        },
        null,
        2,
      )}\n`,
    })
    await services.catchUp.flush()
    const marks = await savedMarks()
    expect(marks[other]?.commit).toBe('b'.repeat(40))
    expect(marks[key(mine)]?.commit).toBe(head)
    expect(marks[key(theirs)]).toBeUndefined()
    // Once saved, a mark is not written again.
    await services.catchUp.flush()
    expect(await markCommits()).toHaveLength(2)
  })
})
