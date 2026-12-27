import { join } from 'node:path'
import { ulid } from 'ulid'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, OutsideEditor, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

// Importing docs (Docs → Import) creates them all in one request and one commit, never over a
// file that is already there: a name taken at HEAD, or by another file in the same import, gets
// the next free `name-N.md` beside it, decided under the space lock. A new doc saved on its own
// (`PUT /file` with createOnly) is refused under the same lock, so two people creating the same
// name at once never overwrite each other.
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

type Created = { path: string } | { error: string }

describe.each(hostCases)('importing docs and creating new ones: $name', (host) => {
  let root: string
  let services: Services
  let app: ReturnType<typeof createApp>
  let email: string
  let space: string

  beforeEach(async () => {
    root = await makeTempDir('hotsauce-docs-import-')
    const config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      DATA_DIR: join(root, 'data'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
      ...host.env(root),
    })
    services = createServices(config)
    app = createApp(services)
    space = `i${runId}${counter++}`
    email = `${space}@example.test`
    const me = await call('GET', '/api/me')
    expect(me.status).toBe(200)
  })

  afterEach(async () => {
    if (host.name !== 'local') await services.host.deleteRepo(space).catch(() => {})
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

  const importDocs = (files: Array<{ path: string; content: string }>) =>
    call('POST', `/api/spaces/${space}/import`, { files })
  const putNew = (path: string, content: string) =>
    call('PUT', `/api/spaces/${space}/file`, { path, content, createOnly: true })
  const read = async (path: string) => (await services.git.readFile(space, path)).content

  /** Puts `files` on the remote's main as an outside editor, without the server syncing. */
  async function pushFromOutside(files: Record<string, string>) {
    const { cloneUrl } = await services.host.ensureRepo(space)
    const editor = await OutsideEditor.clone(cloneUrl, join(root, `outside-${counter++}`))
    await editor.push(files)
  }

  const commitsSince = async (before: string) =>
    (await services.git.log(space)).filter((c) => c.oid !== before).length

  it('creates 100 imported docs in one commit, with a fixed number of git processes', async () => {
    const files = Array.from({ length: 100 }, (_, i) => ({
      path: `docs/imported/doc-${i}.md`,
      content: `# Doc ${i}\n\nBody ${i}\n`,
    }))
    const head = (await services.git.log(space))[0]?.oid ?? ''
    const { result: res, calls } = await countGitSpawns(() => importDocs(files))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { oid: string; files: Created[] }
    expect(body.files).toEqual(files.map((f) => ({ path: f.path })))
    expect(
      calls.filter((c) => c.startsWith('commit ')),
      calls.join('\n'),
    ).toHaveLength(1)
    // One catch-up, one read of every path, one commit and push, and indexing: not one per doc.
    expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(18)
    expect(await commitsSince(head)).toBe(1)
    const text = await read('docs/imported/doc-99.md')
    // Every doc gets its `id`, as a doc saved on its own does.
    expect(text).toMatch(/^---\nid: [0-9A-Z]{26}\n---\n# Doc 99\n\nBody 99\n$/)
  })

  it('gives a name already taken, or taken earlier in the same import, the next free one', async () => {
    await putNew('docs/notes.md', '# Theirs\n')
    await putNew('docs/notes-2.md', '# Theirs too\n')
    const res = await importDocs([
      { path: 'docs/notes.md', content: '# Mine A\n' },
      { path: 'docs/plan.md', content: '# Plan\n' },
      { path: 'docs/notes.md', content: '# Mine B\n' },
      { path: 'docs/plan.md', content: '# Plan again\n' },
    ])
    expect(res.status).toBe(200)
    const body = (await res.json()) as { files: Created[] }
    expect(body.files).toEqual([
      { path: 'docs/notes-3.md' },
      { path: 'docs/plan.md' },
      { path: 'docs/notes-4.md' },
      { path: 'docs/plan-2.md' },
    ])
    expect(await read('docs/notes.md')).toContain('# Theirs\n')
    expect(await read('docs/notes-2.md')).toContain('# Theirs too\n')
    expect(await read('docs/notes-3.md')).toContain('# Mine A\n')
    expect(await read('docs/notes-4.md')).toContain('# Mine B\n')
    expect(await read('docs/plan-2.md')).toContain('# Plan again\n')
  })

  it('never overwrites a doc someone else created after the import picked its name', async () => {
    // The server hasn't seen this yet: only the check under the lock, after catching up, can.
    await pushFromOutside({ 'docs/race.md': '# Created elsewhere\n' })
    const res = await importDocs([{ path: 'docs/race.md', content: '# Imported\n' }])
    expect(res.status).toBe(200)
    expect(((await res.json()) as { files: Created[] }).files).toEqual([{ path: 'docs/race-2.md' }])
    expect(await read('docs/race.md')).toBe('# Created elsewhere\n')
    expect(await read('docs/race-2.md')).toContain('# Imported\n')
  })

  it('reports a file it can’t save and still creates the rest', async () => {
    const res = await importDocs([
      { path: 'docs/good.md', content: '# Good\n' },
      { path: 'docs/broken.md', content: '---\ntitle: [unclosed\n---\n# Broken\n' },
      { path: 'docs/also-good.md', content: '# Also good\n' },
    ])
    expect(res.status).toBe(200)
    const body = (await res.json()) as { files: Created[] }
    expect(body.files[0]).toEqual({ path: 'docs/good.md' })
    expect(body.files[1]).toEqual({ error: expect.any(String) })
    expect(body.files[2]).toEqual({ path: 'docs/also-good.md' })
    await expect(services.git.readFile(space, 'docs/broken.md')).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('refuses more files than one import request takes', async () => {
    const files = Array.from({ length: 201 }, (_, i) => ({ path: `docs/x-${i}.md`, content: 'x' }))
    expect((await importDocs(files)).status).toBe(400)
  })

  it('refuses a new doc whose name someone else just took, rather than overwriting it', async () => {
    await pushFromOutside({ 'docs/fresh.md': '# Created elsewhere\n' })
    const res = await putNew('docs/fresh.md', '# Mine\n')
    expect(res.status).toBe(409)
    expect(await read('docs/fresh.md')).toBe('# Created elsewhere\n')
  })

  it('lets one of two people creating the same doc at once win, and refuses the other', async () => {
    const results = await Promise.all([
      putNew('docs/same.md', '# From A\n'),
      putNew('docs/same.md', '# From B\n'),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    const winner = results[0]?.status === 200 ? '# From A\n' : '# From B\n'
    expect(await read('docs/same.md')).toContain(winner)
    expect(await services.git.log(space, { path: 'docs/same.md' })).toHaveLength(1)
  })
})
