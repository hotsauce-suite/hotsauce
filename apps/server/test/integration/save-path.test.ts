import { join } from 'node:path'
import { ulid } from 'ulid'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { runGit } from '../../src/git/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, OutsideEditor, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

// The core save path: how many git processes one save runs, and that pushing before fetching
// (when main was level with origin/main) changes nothing a save does. A push that loses to
// another writer still falls back to fetch, rebase and retry, and a refusal or a merge is still
// decided against the host's main.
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
  {
    name: 'local',
    env: (root) => ({
      HOST_KIND: 'local',
      LOCAL_HOST_DIR: join(root, 'remotes'),
    }),
  },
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
    env: () => ({
      HOST_KIND: 'github',
      GITHUB_TOKEN,
      GITHUB_ORG: GITHUB_TEST_ORG,
    }),
  })
}

const runId = ulid().toLowerCase().slice(-10)

// Saves give every markdown file an `id`; the tests write one per path so texts compare whole.
const md = (path: string, body: string | null) =>
  body === null || !path.endsWith('.md')
    ? body
    : `---\nid: doc-${path.replace(/\W/g, '-')}\n---\n${body}`
const strip = (text: string | null) => text?.replace(/^---\nid: doc-[^\n]*\n---\n/, '') ?? null
let counter = 0

/** Git processes one GitStore.commit of one existing doc runs (13 before this change). */
const COMMIT_PROCESSES = 6
/** Git processes one save through `PUT /file` runs, indexing included (17 before). */
const SAVE_PROCESSES = 10

describe.each(hostCases)('the save path: $name', (host) => {
  let root: string
  let services: Services
  let app: ReturnType<typeof createApp>
  let email: string
  let space: string
  let editor: OutsideEditor
  const extraRepos: string[] = []

  beforeEach(async () => {
    root = await makeTempDir('hotsauce-save-path-')
    const config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      DATA_DIR: join(root, 'data'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
      ...host.env(root),
    })
    services = createServices(config)
    app = createApp(services)
    space = `p${runId}${counter++}`
    email = `${space}@example.test`
    expect((await call('GET', '/api/me')).status).toBe(200)
  })

  afterEach(async () => {
    if (host.name !== 'local') {
      for (const repo of [space, ...extraRepos.splice(0)]) {
        await services.host.deleteRepo(repo).catch(() => {})
      }
    }
    await services.git.drain()
    services.index.close()
    await removeDir(root)
  })

  async function call(method: string, url: string, json?: unknown): Promise<Response> {
    const headers: Record<string, string> = { 'x-hearth-dev-user': email }
    if (json !== undefined) headers['content-type'] = 'application/json'
    return app.request(url, {
      method,
      headers,
      ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
    })
  }

  async function save(body: { path: string; content: string } & Record<string, unknown>) {
    const res = await call('PUT', `/api/spaces/${space}/file`, {
      ...body,
      content: md(body.path, body.content),
    })
    const json = (await res.json()) as Record<string, unknown>
    if (typeof json.content === 'string') json.content = strip(json.content)
    return { status: res.status, body: json }
  }

  /** Writes `files` (null deletes) on the host's main as the outside editor. */
  function push(files: Record<string, string | null>, message?: string) {
    const withIds = Object.fromEntries(Object.entries(files).map(([p, t]) => [p, md(p, t)]))
    return editor.push(withIds, message)
  }

  const text = async (path: string) => strip((await services.git.readFile(space, path)).content)

  /** Puts `files` on the remote's main as an outside editor and lets the server catch up. */
  async function seed(files: Record<string, string>) {
    const { cloneUrl } = await services.host.ensureRepo(space)
    editor = await OutsideEditor.clone(cloneUrl, join(root, `outside-${counter++}`))
    await push(files)
    await services.syncer.syncSpace(space)
  }

  /** The host's main, read through a fresh fetch in the outside editor's clone. */
  async function remoteFile(path: string): Promise<string | null> {
    await runGit(editor.dir, ['fetch', '--quiet', 'origin'])
    return strip(
      await runGit(editor.dir, ['cat-file', 'blob', `origin/main:${path}`]).catch(() => null),
    )
  }

  async function remoteLog(): Promise<string[]> {
    await runGit(editor.dir, ['fetch', '--quiet', 'origin'])
    const out = await runGit(editor.dir, ['log', '--format=%s', 'origin/main'])
    return out.split('\n').filter(Boolean)
  }

  const blobOf = async (path: string) => (await services.git.readFile(space, path)).blobOid
  const author = () => ({ name: 'Save Path', email })

  it(`commits one doc edit with at most ${COMMIT_PROCESSES} git processes`, async () => {
    await seed({ 'docs/one.md': '# One\n\nfirst\n' })
    const blobOid = await blobOf('docs/one.md')
    const { result, calls } = await countGitSpawns(() =>
      services.git.commit(space, {
        changes: [
          {
            path: 'docs/one.md',
            content: md('docs/one.md', '# One\n\nsecond\n'),
          },
        ],
        base: { path: 'docs/one.md', blobOid },
        author: author(),
        message: 'save one',
      }),
    )
    expect(result.status).toBe('committed')
    expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(COMMIT_PROCESSES)
    // Nothing was behind: the save pushes without fetching first.
    expect(
      calls.some((c) => c.startsWith('fetch')),
      calls.join('\n'),
    ).toBe(false)
    expect(await remoteFile('docs/one.md')).toBe('# One\n\nsecond\n')
  })

  it(`saves a doc through the app with at most ${SAVE_PROCESSES} git processes`, async () => {
    await seed({ 'docs/one.md': '# One\n\nfirst\n' })
    const baseBlobOid = await blobOf('docs/one.md')
    const { result, calls } = await countGitSpawns(() =>
      save({ path: 'docs/one.md', content: '# One\n\nsecond\n', baseBlobOid }),
    )
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    expect(result.body.status).toBe('committed')
    expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(SAVE_PROCESSES)
    expect(result.body.blobOid).toBe(await blobOf('docs/one.md'))
    expect(result.body.oid).toBe(await services.git.headOid(space))
    // The save is indexed up to its commit.
    expect(services.index.getSyncState(space)?.headOid).toBe(result.body.oid)
  })

  it('falls back to fetch, rebase and retry when another writer pushed first', async () => {
    await seed({ 'docs/one.md': '# One\n\nfirst\n', 'docs/two.md': 'two\n' })
    const baseBlobOid = await blobOf('docs/one.md')
    // Another writer lands a commit the server has not fetched.
    await push({ 'docs/two.md': 'two, from outside\n' }, 'outside push')
    const { result, calls } = await countGitSpawns(() =>
      save({ path: 'docs/one.md', content: '# One\n\nsecond\n', baseBlobOid }),
    )
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    expect(result.body.status).toBe('committed')
    // The first push lost, then a fetch, then a push that won.
    const firstPush = calls.findIndex((c) => c.startsWith('push'))
    const fetch = calls.findIndex((c) => c.startsWith('fetch'))
    expect(firstPush, calls.join('\n')).toBeGreaterThanOrEqual(0)
    expect(fetch, calls.join('\n')).toBeGreaterThan(firstPush)
    expect(calls.filter((c) => c.startsWith('push')).length, calls.join('\n')).toBe(2)
    // Both writes are on the host, ours on top of theirs, and nothing else.
    expect(await remoteFile('docs/two.md')).toBe('two, from outside\n')
    expect(await remoteFile('docs/one.md')).toBe('# One\n\nsecond\n')
    expect((await remoteLog()).slice(0, 2)).toEqual(['docs: edit "One"', 'outside push'])
    expect(result.body.oid).toBe(await services.git.headOid(space))
    // The outside change is in the clone and indexed with the save.
    expect(await text('docs/two.md')).toBe('two, from outside\n')
    expect(services.index.getSyncState(space)?.headOid).toBe(result.body.oid)
  })

  it('merges a change another writer pushed to the same doc first', async () => {
    await seed({ 'docs/one.md': '# One\n\nfirst\n\nmiddle\n\nlast\n' })
    const baseBlobOid = await blobOf('docs/one.md')
    await push({
      'docs/one.md': '# One\n\nfirst\n\nmiddle\n\nlast, from outside\n',
    })
    const result = await save({
      path: 'docs/one.md',
      content: '# One\n\nfirst, edited\n\nmiddle\n\nlast\n',
      baseBlobOid,
    })
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    expect(result.body.status).toBe('merged')
    const merged = '# One\n\nfirst, edited\n\nmiddle\n\nlast, from outside\n'
    expect(result.body.content).toBe(merged)
    expect(await remoteFile('docs/one.md')).toBe(merged)
  })

  it('parks a true conflict on a branch and leaves main as the other writer left it', async () => {
    await seed({ 'docs/one.md': '# One\n\nfirst\n' })
    const baseBlobOid = await blobOf('docs/one.md')
    await push({ 'docs/one.md': '# One\n\nfirst, from outside\n' })
    const result = await save({
      path: 'docs/one.md',
      content: '# One\n\nfirst, ours\n',
      baseBlobOid,
    })
    expect(result.status).toBe(409)
    expect(result.body.status).toBe('conflict')
    expect(strip((result.body.theirs as { content: string }).content)).toBe(
      '# One\n\nfirst, from outside\n',
    )
    expect(await remoteFile('docs/one.md')).toBe('# One\n\nfirst, from outside\n')
    const ref = String(result.body.conflictRef)
    await runGit(editor.dir, ['fetch', '--quiet', 'origin', `+${ref}:${ref}`])
    expect(strip(await runGit(editor.dir, ['cat-file', 'blob', `${ref}:docs/one.md`]))).toBe(
      '# One\n\nfirst, ours\n',
    )
  })

  it('a conflict decided against a stale main is decided again against the host', async () => {
    // Main here has a change the host has since reverted: against it the save would conflict;
    // against the host's main it merges cleanly, as it did when every save fetched first.
    await seed({ 'docs/one.md': '# One\n\nfirst\n' })
    const original = await blobOf('docs/one.md')
    await push({ 'docs/one.md': '# One\n\nfirst, changed\n' })
    await services.syncer.syncSpace(space)
    await push({ 'docs/one.md': '# One\n\nfirst\n' }, 'revert')
    const result = await save({
      path: 'docs/one.md',
      content: '# One\n\nfirst, ours\n',
      baseBlobOid: original,
    })
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    expect(result.body.status).toBe('committed')
    expect(await remoteFile('docs/one.md')).toBe('# One\n\nfirst, ours\n')
    expect((await services.syncer.listConflicts(space)).length).toBe(0)
  })

  it('serializes concurrent saves with an outside writer racing them', async () => {
    await seed({ 'docs/a.md': 'a\n', 'docs/b.md': 'b\n', 'docs/c.md': 'c\n' })
    const [a, b, c] = await Promise.all([
      blobOf('docs/a.md'),
      blobOf('docs/b.md'),
      blobOf('docs/c.md'),
    ])
    const results = await Promise.all([
      save({ path: 'docs/a.md', content: 'a2\n', baseBlobOid: a }),
      // The outside writer retries too when a save wins the race to the host.
      (async () => {
        for (let tries = 1; ; tries++) {
          try {
            return await push({ 'docs/outside.md': 'outside\n' })
          } catch (err) {
            if (tries >= 5) throw err
          }
        }
      })(),
      save({ path: 'docs/b.md', content: 'b2\n', baseBlobOid: b }),
      save({ path: 'docs/c.md', content: 'c2\n', baseBlobOid: c }),
    ])
    for (const r of [results[0], results[2], results[3]]) {
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect(r.body.status).toBe('committed')
    }
    for (const [path, text] of [
      ['docs/a.md', 'a2\n'],
      ['docs/b.md', 'b2\n'],
      ['docs/c.md', 'c2\n'],
      ['docs/outside.md', 'outside\n'],
    ] as const) {
      expect(await remoteFile(path), path).toBe(text)
    }
  })

  it('does not push back a commit the host dropped with a force-push', async () => {
    await seed({ 'docs/one.md': 'one\n' })
    const kept = (await runGit(editor.dir, ['rev-parse', 'HEAD'])).trim()
    // A commit the server has fetched, then removed on the host on purpose.
    await push({ 'docs/bad.md': 'bad\n' }, 'bad commit')
    await services.syncer.syncSpace(space)
    expect(await text('docs/bad.md')).toBe('bad\n')
    await runGit(editor.dir, ['push', '--quiet', '--force', 'origin', `${kept}:refs/heads/main`])

    const result = await save({ path: 'docs/new.md', content: 'new\n' })
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    expect(await remoteFile('docs/new.md')).toBe('new\n')
    expect(await remoteFile('docs/bad.md')).toBeNull()
    expect((await remoteLog()).includes('bad commit')).toBe(false)
  })

  it('refuses a create-only save of a name another writer just took', async () => {
    await seed({ 'docs/one.md': 'one\n' })
    await push({ 'docs/taken.md': 'theirs\n' })
    const result = await save({
      path: 'docs/taken.md',
      content: 'ours\n',
      createOnly: true,
    })
    expect(result.status).toBe(409)
    expect(await remoteFile('docs/taken.md')).toBe('theirs\n')
  })

  it('creates a name another writer just freed, as a fetch first would have', async () => {
    await seed({ 'docs/one.md': 'one\n', 'docs/freed.md': 'old\n' })
    await push({ 'docs/freed.md': null })
    const result = await save({
      path: 'docs/freed.md',
      content: 'new\n',
      createOnly: true,
    })
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    expect(await remoteFile('docs/freed.md')).toBe('new\n')
  })

  it('an unchanged save still reports a change another writer pushed', async () => {
    await seed({ 'docs/one.md': 'first\n\nmiddle\n\nlast\n' })
    const baseBlobOid = await blobOf('docs/one.md')
    await push({ 'docs/one.md': 'first\n\nmiddle\n\nlast, from outside\n' })
    // The client sends back exactly what it read: nothing to commit against main here.
    const result = await save({
      path: 'docs/one.md',
      content: 'first\n\nmiddle\n\nlast\n',
      baseBlobOid,
    })
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    // As when every save fetched first: the outside change comes back as a merge.
    expect(result.body).toMatchObject({
      status: 'merged',
      content: 'first\n\nmiddle\n\nlast, from outside\n',
    })
    expect(result.body.oid).toBe(await services.git.headOid(space))
    expect(result.body.blobOid).toBe(await blobOf('docs/one.md'))
    expect(await text('docs/one.md')).toBe('first\n\nmiddle\n\nlast, from outside\n')
  })

  it('makes the first commit of a space with no commits yet', async () => {
    const empty = `e${space}`
    extraRepos.push(empty)
    const { cloneUrl } = await services.host.ensureRepo(empty)
    await services.git.ensureClone(empty, cloneUrl)
    const { result, calls } = await countGitSpawns(() =>
      services.git.commit(empty, {
        changes: [{ path: 'README.md', content: '# Empty\n' }],
        author: author(),
        message: 'first',
      }),
    )
    expect(result.status, calls.join('\n')).toBe('committed')
    if (result.status !== 'committed') return
    expect(result.blobOid).toMatch(/^[0-9a-f]{40,64}$/)
    expect(await services.git.headOid(empty)).toBe(result.oid)
    expect((await services.git.readFile(empty, 'README.md')).content).toBe('# Empty\n')
    // A second commit, now that main exists on the host.
    const second = await services.git.commit(empty, {
      changes: [{ path: 'docs/a.md', content: 'a\n' }],
      author: author(),
      message: 'second',
    })
    expect(second.status).toBe('committed')
    expect(await services.git.headOid(empty)).toBe((second as { oid: string }).oid)
  })

  it('deletes a file, with and without another writer ahead', async () => {
    await seed({ 'docs/a.md': 'a\n', 'docs/b.md': 'b\n', 'docs/c.md': 'c\n' })
    const del = (path: string) =>
      services.git.commit(space, {
        changes: [{ path, content: null }],
        author: author(),
        message: `delete ${path}`,
      })
    const first = await countGitSpawns(() => del('docs/a.md'))
    expect(first.result).toMatchObject({ status: 'committed', blobOid: '' })
    expect(first.calls.length, first.calls.join('\n')).toBeLessThanOrEqual(COMMIT_PROCESSES)
    expect(await remoteFile('docs/a.md')).toBeNull()

    await push({ 'docs/c.md': 'c, from outside\n' })
    expect(await del('docs/b.md')).toMatchObject({
      status: 'committed',
      blobOid: '',
    })
    expect(await remoteFile('docs/b.md')).toBeNull()
    expect(await remoteFile('docs/c.md')).toBe('c, from outside\n')

    // Deleting what is already gone commits nothing and reports HEAD.
    const head = await services.git.headOid(space)
    expect(await del('docs/missing.md')).toMatchObject({
      status: 'committed',
      oid: head,
      blobOid: '',
    })
    expect(await services.git.headOid(space)).toBe(head)
  })
})
