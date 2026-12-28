import { join } from 'node:path'
import { ulid } from 'ulid'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, OutsideEditor, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

// A save checks each markdown file against the path's text at HEAD (the read-only link rule,
// `assertOwnShare`). It reads every path at HEAD in one `ls-tree` and the files already there in
// one `cat-file --batch`, however many files the save writes; these tests pin that count and that
// the rule still sees each file's text at HEAD.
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

const runId = ulid().toLowerCase().slice(-10)
let counter = 0

const SHARE = 'abcdefghijklmnopqrstuv'
const OTHER_SHARE = 'zyxwvutsrqponmlkjihgfe'
const withShare = (token: string, body: string) => `---\nshare: ${token}\n---\n${body}`

describe.each(hostCases)('saving many files checks them in one git call: $name', (host) => {
  let root: string
  let services: Services
  let app: ReturnType<typeof createApp>
  let email: string
  let space: string
  const extraRepos: string[] = []

  beforeEach(async () => {
    root = await makeTempDir('hotsauce-save-many-')
    const config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      DATA_DIR: join(root, 'data'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
      ...host.env(root),
    })
    services = createServices(config)
    app = createApp(services)
    space = `s${runId}${counter++}`
    email = `${space}@example.test`
    const me = await call('GET', '/api/me')
    expect(me.status).toBe(200)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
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

  /** Puts `files` on the remote's main as an outside editor (symlinks: path → target). */
  async function seed(files: Record<string, string>, symlinks?: Record<string, string>) {
    const { cloneUrl } = await services.host.ensureRepo(space)
    const editor = await OutsideEditor.clone(cloneUrl, join(root, `outside-${counter++}`))
    if (Object.keys(files).length > 0) await editor.push(files)
    if (symlinks) await editor.pushSymlinks(symlinks)
    await services.syncer.syncSpace(space)
  }

  const author = () => ({ name: 'Save Many', email })
  const commit = (changes: Array<{ path: string; content: string | null }>, message = 'save') =>
    services.git.commit(space, { changes, author: author(), message })
  // Reads of named paths at HEAD (not listings of the whole tree, which indexing makes).
  const pathReads = (calls: string[]) =>
    calls.filter((c) => c.startsWith('ls-tree') && !c.includes(' -r ')).length
  // A commit reads every path at HEAD in one `cat-file --batch` before it commits, and the new
  // HEAD and the committed file's blob in one `cat-file --batch-check` after the push.
  const batchReads = (calls: string[]) => ({
    before: calls.filter((c) => c === 'cat-file --batch').length,
    after: calls.filter((c) => c === 'cat-file --batch-check').length,
  })

  it('commits 200 new docs with one path read and at most 15 git processes', async () => {
    const changes = Array.from({ length: 200 }, (_, i) => ({
      path: `docs/batch/doc-${String(i).padStart(3, '0')}.md`,
      content: `# Doc ${i}\n`,
    }))
    const { result, calls } = await countGitSpawns(() => commit(changes))
    expect(result.status).toBe('committed')
    // One read of every path before the commit, and the committed file's blob after it.
    expect(pathReads(calls), calls.join('\n')).toBe(0)
    expect(batchReads(calls), calls.join('\n')).toEqual({ before: 1, after: 1 })
    expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(15)
    expect((await services.git.readFile(space, 'docs/batch/doc-199.md')).content).toBe(
      '# Doc 199\n',
    )
  })

  it('saves one existing doc with 6 git processes (13 before the save path was trimmed)', async () => {
    await seed({ 'docs/one.md': '# One\n' })
    const { blobOid } = await services.git.readFile(space, 'docs/one.md')
    const { result, calls } = await countGitSpawns(() =>
      services.git.commit(space, {
        changes: [{ path: 'docs/one.md', content: '# One, edited\n' }],
        base: { path: 'docs/one.md', blobOid },
        author: author(),
        message: 'save one',
      }),
    )
    expect(result.status).toBe('committed')
    expect(calls.length, calls.join('\n')).toBe(6)
  })

  it('reads 200 existing docs with one path read and one cat-file', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 200; i++) files[`docs/old/doc-${i}.md`] = withShare(SHARE, `# Doc ${i}\n`)
    await seed(files)
    // Every doc keeps its own link, which the rule allows only against the text at HEAD.
    const changes = Object.keys(files).map((path, i) => ({
      path,
      content: withShare(SHARE, `# Doc ${i}, edited\n`),
    }))
    const { result, calls } = await countGitSpawns(() => commit(changes))
    expect(result.status).toBe('committed')
    // One read of every path (and every doc's text) before the commit, and the committed file's
    // blob after it.
    expect(pathReads(calls), calls.join('\n')).toBe(0)
    expect(batchReads(calls), calls.join('\n')).toEqual({ before: 1, after: 1 })
    expect(calls.filter((c) => c.startsWith('cat-file')).length, calls.join('\n')).toBe(2)
    expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(15)
  })

  it('still refuses a share line the doc did not have, and keeps the one it had', async () => {
    await seed({
      'docs/shared.md': withShare(SHARE, 'shared\n'),
      'docs/plain.md': 'plain\n',
    })
    // Keeping the doc's own link passes, alongside a new doc.
    expect(
      (
        await commit([
          { path: 'docs/shared.md', content: withShare(SHARE, 'shared, edited\n') },
          { path: 'docs/new.md', content: 'new\n' },
        ])
      ).status,
    ).toBe('committed')
    // A link the doc didn't have, a different one, or one on a new doc: refused, nothing written.
    const head = await services.git.headOid(space)
    for (const changes of [
      [
        { path: 'docs/new2.md', content: 'fine\n' },
        { path: 'docs/plain.md', content: withShare(SHARE, 'plain\n') },
      ],
      [{ path: 'docs/shared.md', content: withShare(OTHER_SHARE, 'shared\n') }],
      [{ path: 'docs/brand-new.md', content: withShare(SHARE, 'new\n') }],
    ]) {
      await expect(commit(changes)).rejects.toMatchObject({ code: 'bad_request' })
      expect(await services.git.headOid(space)).toBe(head)
    }
  })

  it('reads paths with a space at HEAD, next to one with a newline', async () => {
    const spaced = 'docs/Q4 plan — café/a b.md'
    const newline = 'docs/line\nbreak.md'
    await seed({ [spaced]: withShare(SHARE, 'a\n'), [newline]: withShare(SHARE, 'b\n') })
    const kept = await commit([
      { path: spaced, content: withShare(SHARE, 'a, edited\n') },
      { path: 'docs/line.md', content: 'not the newline one\n' },
    ])
    expect(kept.status).toBe('committed')
    expect((await services.git.readFile(space, spaced)).content).toBe(
      withShare(SHARE, 'a, edited\n'),
    )
    await expect(
      commit([{ path: spaced, content: withShare(OTHER_SHARE, 'a\n') }]),
    ).rejects.toMatchObject({ code: 'bad_request' })
    // A path with a newline is never written, before any git runs.
    const refused = await countGitSpawns(() =>
      commit([{ path: newline, content: 'b\n' }]).catch((err: unknown) => err),
    )
    expect(refused.result).toMatchObject({ code: 'bad_request' })
    expect(refused.calls).toEqual([])
  })

  it('refuses to write through a symlink, with or without a share line', async () => {
    await seed({ 'docs/target.md': withShare(SHARE, 'target\n') }, { 'docs/link.md': 'target.md' })
    const head = await services.git.headOid(space)
    // The rule sees no text at a symlink (previous is null), so a share line is refused...
    await expect(
      commit([{ path: 'docs/link.md', content: withShare(SHARE, 'x\n') }]),
    ).rejects.toMatchObject({ code: 'bad_request', message: expect.stringContaining('share') })
    // ...and plain text is refused as not a regular file.
    await expect(
      commit([
        { path: 'docs/ok.md', content: 'ok\n' },
        { path: 'docs/link.md', content: 'x\n' },
      ]),
    ).rejects.toMatchObject({
      code: 'bad_request',
      message: expect.stringContaining('not a regular file'),
    })
    expect(await services.git.headOid(space)).toBe(head)
  })

  it('refuses to write over a folder, even next to a file inside it', async () => {
    await seed({ 'docs/folder.md/inner.md': 'inner\n' })
    const head = await services.git.headOid(space)
    await expect(
      commit([
        { path: 'docs/folder.md', content: 'x\n' },
        { path: 'docs/folder.md/inner.md', content: 'y\n' },
      ]),
    ).rejects.toMatchObject({
      code: 'bad_request',
      message: expect.stringContaining('not a regular file'),
    })
    expect(await services.git.headOid(space)).toBe(head)
  })

  it('makes the first commit of a space with no commits yet', async () => {
    const empty = `e${space}`
    extraRepos.push(empty)
    const { cloneUrl } = await services.host.ensureRepo(empty)
    await services.git.ensureClone(empty, cloneUrl)
    const result = await services.git.commit(empty, {
      changes: [
        { path: 'README.md', content: '# Empty\n' },
        { path: 'docs/a.md', content: 'a\n' },
      ],
      author: author(),
      message: 'first',
    })
    expect(result.status).toBe('committed')
    expect((await services.git.readFile(empty, 'docs/a.md')).content).toBe('a\n')
    await expect(
      services.git.commit(empty, {
        changes: [{ path: 'docs/b.md', content: withShare(SHARE, 'b\n') }],
        author: author(),
        message: 'second',
      }),
    ).rejects.toMatchObject({ code: 'bad_request' })
  })

  it('imports 200 Google Keep notes with at most 3 path reads and 20 git processes', async () => {
    const notes = Array.from({ length: 200 }, (_, i) => ({
      ref: `Note ${i}.json`,
      note: { title: `Note ${i}`, textContent: `Body ${i}` },
    }))
    const { result, calls } = await countGitSpawns(async () => {
      const res = await call('POST', '/api/notes/import/keep', { notes })
      return { status: res.status, body: await res.json() }
    })
    expect(result).toEqual({ status: 200, body: { imported: 200, skipped: 0 } })
    expect(pathReads(calls), calls.join('\n')).toBeLessThanOrEqual(3)
    expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(20)
  })
})
