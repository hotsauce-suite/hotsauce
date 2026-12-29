import { join } from 'node:path'
import { isCommentPath } from '@hotsauce/format'
import fc from 'fast-check'
import { ulid } from 'ulid'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { linksInto } from '../../src/api/files.js'
import { rewriteLinksToMoved } from '../../src/api/links.js'
import { isAtOrUnder } from '../../src/api/save.js'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { isIndexable } from '../../src/index/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, OutsideEditor, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

// A move rewrites the links into what moved in every other markdown file. It reads only the files
// one `git grep` says could hold such a link; each test checks that it rewrites exactly what
// reading every file does (the full scan, below).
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
const skips: string[] = []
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
} else skips.push('forgejo: set FORGEJO_URL and FORGEJO_TOKEN (see scripts/forgejo-init.sh)')
if (GITHUB_TOKEN && GITHUB_TEST_ORG) {
  hostCases.push({
    name: 'github',
    env: () => ({ HOST_KIND: 'github', GITHUB_TOKEN, GITHUB_ORG: GITHUB_TEST_ORG }),
  })
} else skips.push('github: set GITHUB_TOKEN and GITHUB_TEST_ORG')

const runId = ulid().toLowerCase().slice(-10)
let counter = 0

describe.each(hostCases)('move rewrites links into what moved: $name', (host) => {
  let root: string
  let services: Services
  let app: ReturnType<typeof createApp>
  let email: string
  let space: string

  beforeEach(async () => {
    root = await makeTempDir('hotsauce-move-links-')
    const config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      DATA_DIR: join(root, 'data'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
      ...host.env(root),
    })
    services = createServices(config)
    app = createApp(services)
    space = `m${runId}${counter++}`
    email = `${space}@example.test`
    expect((await call('GET', '/api/me')).status).toBe(200)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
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

  // biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
  async function api(method: string, url: string, json?: unknown): Promise<any> {
    const res = await call(method, url, json)
    const text = await res.text()
    expect(res.status, `${method} ${url} → ${text}`).toBe(200)
    return text ? JSON.parse(text) : null
  }

  /** Puts `files` on the remote's main (null deletes), as an outside editor, and syncs it in. */
  async function seed(files: Record<string, string | null>): Promise<string> {
    const { cloneUrl } = await services.host.ensureRepo(space)
    const editor = await OutsideEditor.clone(cloneUrl, join(root, `outside-${counter++}`))
    await editor.push(files)
    await services.syncer.syncSpace(space)
    return services.git.headOid(space)
  }

  /** What the move did before the grep: read every markdown file and rewrite what links in. */
  async function fullScan(from: string, to: string): Promise<Map<string, string>> {
    const entries = (await services.git.listAll(space)).filter(
      (e) => isIndexable(e.path) && !isCommentPath(e.path) && !isAtOrUnder(e.path, from),
    )
    const blobs = await services.git.readBlobsBatch(
      space,
      entries.flatMap((e) => (e.oid ? [e.oid] : [])),
    )
    const out = new Map<string, string>()
    for (const { path, oid } of entries) {
      const content = blobs.get(oid ?? '') ?? (await services.git.readFile(space, path)).content
      const rewritten = rewriteLinksToMoved(content, path, from, to)
      if (rewritten !== content) out.set(path, rewritten)
    }
    return out
  }

  /** The files a commit changed besides what moved, with their new text. */
  async function rewrittenBy(
    before: string,
    oid: string,
    moved: string[],
  ): Promise<Map<string, string>> {
    const changed = (await services.git.changedPaths(space, before, oid)).filter(
      (p) => !moved.some((m) => isAtOrUnder(p, m)),
    )
    const out = new Map<string, string>()
    for (const path of changed.sort()) {
      out.set(path, (await services.git.readFile(space, path)).content)
    }
    return out
  }

  /** Moves through the files API and checks it rewrote exactly what the full scan would. */
  async function moveAndCompare(from: string, to: string) {
    const before = await services.git.headOid(space)
    const expected = await fullScan(from, to)
    const grep = vi.spyOn(services.git, 'grepPaths')
    const batched = vi.spyOn(services.git, 'readBlobsBatch')
    const { oid } = await api('POST', `/api/spaces/${space}/move`, { from, to })
    // Blobs read in batches by the move: its links pass, then reindexing what it changed.
    const read = batched.mock.calls.flatMap(([, oids]) => [...oids])
    const grepped = grep.mock.results[0]?.value as Promise<Set<string>> | undefined
    grep.mockRestore()
    batched.mockRestore()
    const actual = await rewrittenBy(before, oid, [from, to])
    expect(Object.fromEntries(actual)).toEqual(Object.fromEntries(expected))
    return { expected, grepped: grepped === undefined ? null : await grepped, read }
  }

  const oidOf = async (path: string) => (await services.git.readFile(space, path)).blobOid

  it('finds a link in a file with a NUL byte, which git calls binary', async () => {
    await seed({
      'docs/alpha.md': '# Alpha\n',
      'docs/nul.md': 'before\0after\n\n[a](alpha.md)\n',
      'docs/other.md': '# Nothing to see\n',
    })
    const { expected, grepped } = await moveAndCompare('docs/alpha.md', 'docs/old/alpha.md')
    expect([...expected.keys()]).toEqual(['docs/nul.md'])
    expect(grepped).toEqual(new Set(['docs/nul.md']))
  })

  it('finds a link in a file a .gitattributes rule marks binary', async () => {
    await seed({
      '.gitattributes': '*.md binary\n',
      'docs/alpha.md': '# Alpha\n',
      'docs/linking.md': '# Linking\n\n[a](alpha.md)\n',
      'docs/other.md': '# Nothing to see\n',
    })
    const { expected } = await moveAndCompare('docs/alpha.md', 'docs/old/alpha.md')
    expect([...expected.keys()]).toEqual(['docs/linking.md'])
  })

  it('finds links in and to files with non-ASCII names', async () => {
    await seed({
      'docs/café.md': '# Café\n',
      'docs/naïve notes.md': '# Naïve\n\n[c](café.md) [c2](caf%C3%A9.md)\n',
      'docs/other.md': '# Nothing to see\n',
    })
    const { expected, grepped } = await moveAndCompare('docs/café.md', 'docs/old/café.md')
    expect([...expected.keys()]).toEqual(['docs/naïve notes.md'])
    expect(grepped?.has('docs/naïve notes.md')).toBe(true)
  })

  it('finds a link in an upper-case .MD file, which a *.md pathspec would miss', async () => {
    await seed({
      'docs/alpha.md': '# Alpha\n',
      'docs/X.MD': '# X\n\n[a](alpha.md)\n',
      'docs/other.md': '# Nothing to see\n',
    })
    const { expected } = await moveAndCompare('docs/alpha.md', 'docs/old/alpha.md')
    expect([...expected.keys()]).toEqual(['docs/X.MD'])
  })

  it('finds a link that spells the name with percent-escapes', async () => {
    await seed({
      'docs/alpha.md': '# Alpha\n',
      'docs/escaped.md': '# Escaped\n\n[a](alph%61.md) and [b](%61lpha.md)\n',
      'docs/other.md': '# Nothing to see\n',
    })
    const { expected } = await moveAndCompare('docs/alpha.md', 'docs/old/alpha.md')
    expect(expected.get('docs/escaped.md')).toBe(
      '# Escaped\n\n[a](old/alpha.md) and [b](old/alpha.md)\n',
    )
  })

  it('rewrites a reference-style definition', async () => {
    await seed({
      'docs/alpha.md': '# Alpha\n',
      'docs/refs.md': '# Refs\n\nSee [the doc][a] and [again][a].\n\n[a]: alpha.md#top\n',
      'docs/other.md': '# Nothing to see\n',
    })
    const { expected } = await moveAndCompare('docs/alpha.md', 'docs/old/alpha.md')
    expect(expected.get('docs/refs.md')).toContain('[a]: old/alpha.md#top')
  })

  it('moves a folder: links from outside it are rewritten, links inside it stay', async () => {
    await seed({
      'docs/projects/plan.md': '# Plan\n\n[spec](spec.md) [up](../index.md)\n',
      'docs/projects/spec.md': '# Spec\n\n[plan](../projects/plan.md)\n',
      'docs/index.md': '# Index\n\n[plan](projects/plan.md) [folder](projects/)\n',
      'docs/other.md': '# Nothing to see\n',
    })
    const { expected, grepped } = await moveAndCompare('docs/projects', 'docs/archive/projects')
    expect([...expected.keys()]).toEqual(['docs/index.md'])
    expect(grepped?.has('docs/other.md')).toBe(false)
  })

  it('reads every file when the name is too short to search for', async () => {
    await seed({
      'docs/ab.md': '# AB\n',
      'docs/linking.md': '[x](ab.md)\n',
      'docs/other.md': '# Nothing to see\n',
    })
    const other = await oidOf('docs/other.md')
    const { expected, grepped, read } = await moveAndCompare('docs/ab.md', 'docs/old/ab.md')
    expect([...expected.keys()]).toEqual(['docs/linking.md'])
    expect(grepped).toBeNull()
    // No grep, so the move read the file that can't link to it too.
    expect(read).toContain(other)
  })

  it('reads nothing when no file could link to what moved', async () => {
    await seed({
      'docs/alpha.md': '# Alpha\n',
      'docs/one.md': '# One\n',
      'docs/two.md': '# Two\n',
    })
    const unread = [await oidOf('docs/one.md'), await oidOf('docs/two.md')]
    const { expected, grepped, read } = await moveAndCompare('docs/alpha.md', 'docs/old/alpha.md')
    expect(expected.size).toBe(0)
    expect(grepped).toEqual(new Set())
    expect(read.filter((oid) => unread.includes(oid))).toEqual([])
  })

  it('reads every file when git grep fails', async () => {
    await seed({ 'docs/alpha.md': '# Alpha\n', 'docs/linking.md': '[a](alpha.md)\n' })
    vi.spyOn(services.git, 'grepPaths').mockRejectedValue(new Error('grep broke'))
    const { oid } = await api('POST', `/api/spaces/${space}/move`, {
      from: 'docs/alpha.md',
      to: 'docs/old/alpha.md',
    })
    expect((await services.git.readFile(space, 'docs/linking.md')).content).toBe(
      '[a](old/alpha.md)\n',
    )
    expect(oid).toBe(await services.git.headOid(space))
  })

  it('points double-bracket path links at the new place, whatever their case', async () => {
    await seed({
      'docs/alpha.md': '# Alpha\n',
      'docs/linking.md': '# L\n\n[[docs/alpha|Alpha]] [[Docs/ALPHA#Part]]\n',
      'docs/upper.md': '# U\n\n[[docs/ALPHA]]\n',
      'docs/other.md': '# Nothing to see\n',
    })
    const { expected } = await moveAndCompare('docs/alpha.md', 'docs/old/alpha.md')
    expect(Object.fromEntries(expected)).toEqual({
      'docs/linking.md': '# L\n\n[[docs/old/alpha|Alpha]] [[docs/old/alpha#Part]]\n',
      'docs/upper.md': '# U\n\n[[docs/old/alpha]]\n',
    })
  })

  it('a moved folder’s own pages keep linking to each other', async () => {
    await seed({
      'docs/projects/plan.md': '# Plan\n\n[[docs/projects/spec|Spec]] [[docs/home|Home]]\n',
      'docs/projects/spec.md': '# Spec\n',
      'docs/home.md': '# Home\n',
    })
    await api('POST', `/api/spaces/${space}/move`, { from: 'docs/projects', to: 'docs/done' })
    expect((await services.git.readFile(space, 'docs/done/plan.md')).content).toBe(
      '# Plan\n\n[[docs/done/spec|Spec]] [[docs/home|Home]]\n',
    )
  })

  it('a renamed doc keeps the links that used its old name, and only those', async () => {
    const dana = '---\ntype: meeting\ntitle: Hi\nattendees:\n  - Dana Lee <dana@acme.test>\n---\n'
    await seed({
      'docs/q4-plan.md': '# Q5 plan\n',
      'docs/dana-lee.md': '# Notes on Dana\n',
      'meetings/hi.md': dana,
      'docs/links.md':
        '# L\n\n[[Q4 plan]] [[q4-plan|it]] [[Q4 plans]] [[Dana Lee]]\n\n| [[Q4 Plan]] |\n',
    })
    const text = async () => (await services.git.readFile(space, 'docs/links.md')).content
    await api('POST', `/api/spaces/${space}/move`, {
      from: 'docs/q4-plan.md',
      to: 'docs/q5-plan.md',
    })
    const after =
      '# L\n\n[[docs/q5-plan|Q4 plan]] [[docs/q5-plan|it]] [[Q4 plans]] [[Dana Lee]]\n\n| [[docs/q5-plan\\|Q4 Plan]] |\n'
    expect(await text()).toBe(after)
    // The link names a person, not the doc that happens to share their file name.
    await api('POST', `/api/spaces/${space}/move`, {
      from: 'docs/dana-lee.md',
      to: 'docs/dana.md',
    })
    expect(await text()).toBe(after)
  })

  it('files a meeting into a folder and rewrites the links to it', async () => {
    const note = [
      '---',
      'type: meeting',
      'title: Acme sync',
      'date: 2026-11-03T10:00:00Z',
      '---',
      '# Acme sync',
      '',
    ].join('\n')
    await seed({
      'meetings/2026/11/acme-sync.md': note,
      'docs/accounts.md': '# Accounts\n\n[last sync](../meetings/2026/11/acme-sync.md)\n',
      'docs/other.md': '# Nothing to see\n',
    })
    await api('POST', '/api/meetings/folders', { space, name: 'Acme' })
    const before = await services.git.headOid(space)
    const from = 'meetings/2026/11/acme-sync.md'
    const to = 'meetings/Acme/2026/11/acme-sync.md'
    const expected = await fullScan(from, to)
    const moved = await api('POST', '/api/meetings/move', { space, path: from, folder: 'Acme' })
    expect(moved.path).toBe(to)
    const actual = await rewrittenBy(before, await services.git.headOid(space), [from, to])
    expect(Object.fromEntries(actual)).toEqual(Object.fromEntries(expected))
    expect(actual.get('docs/accounts.md')).toContain('../meetings/Acme/2026/11/acme-sync.md')
  })

  it('a rename spawns as many git processes in a big space as in a small one', async () => {
    const spaceOf = (n: number) => {
      const files: Record<string, string> = { 'docs/target.md': '# Target\n' }
      for (let i = 0; i < n; i++) files[`docs/many/doc-${i}.md`] = `# Doc ${i}\n\nUnrelated.\n`
      files['docs/linking.md'] = '[t](target.md)\n'
      return files
    }
    await seed(spaceOf(20))
    const small = await countGitSpawns(() =>
      api('POST', `/api/spaces/${space}/move`, { from: 'docs/target.md', to: 'docs/a/target.md' }),
    )
    const removeAll = Object.fromEntries(Object.keys(spaceOf(20)).map((p) => [p, null]))
    await seed({ ...removeAll, 'docs/a/target.md': null, ...spaceOf(1200) })
    const big = await countGitSpawns(() =>
      api('POST', `/api/spaces/${space}/move`, { from: 'docs/target.md', to: 'docs/b/target.md' }),
    )
    const kinds = (calls: string[]) => calls.map((c) => c.split(' ')[0]).sort()
    expect(kinds(big.calls)).toEqual(kinds(small.calls))
    expect(big.calls.filter((c) => c.startsWith('grep '))).toHaveLength(1)
    expect(await services.git.readFile(space, 'docs/linking.md')).toMatchObject({
      content: '[t](b/target.md)\n',
    })
  })

  it('on random small spaces, reads fewer files but rewrites exactly what the full scan does', async () => {
    const names = ['alpha.md', 'Alpha.md', 'ab.md', 'café.md', 'X.MD', 'alphabet.md', 'zz top.md']
    const folders = ['docs', 'docs/alpha', 'docs/sub', 'notes']
    const pool = folders.flatMap((f) => names.map((n) => `${f}/${n}`))
    const encode = (s: string, mask: number) =>
      [...s]
        .map((ch, i) =>
          (mask >> (i % 16)) & 1
            ? [...new TextEncoder().encode(ch)]
                .map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`)
                .join('')
            : ch === ' '
              ? '%20'
              : ch,
        )
        .join('')
    const relative = (fromFile: string, target: string) => {
      const fromDir = fromFile.split('/').slice(0, -1)
      const parts = target.split('/')
      let common = 0
      while (common < fromDir.length && fromDir[common] === parts[common]) common++
      return [...Array(fromDir.length - common).fill('..'), ...parts.slice(common)].join('/')
    }
    const link = fc.record({
      target: fc.constantFrom(...pool, 'docs/alpha', 'docs/sub'),
      mask: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 0xffff })),
      style: fc.constantFrom('inline', 'reference', 'detour', 'fragment'),
    })
    const file = fc.record({
      path: fc.constantFrom(...pool),
      links: fc.array(link, { maxLength: 3 }),
    })
    const scenario = fc.record({
      files: fc.uniqueArray(file, { minLength: 1, maxLength: 8, selector: (f) => f.path }),
      move: fc.constantFrom(...pool, 'docs/alpha', 'docs/sub'),
    })

    let seeded: string[] = []
    await fc.assert(
      fc.asyncProperty(scenario, async ({ files, move }) => {
        const contents: Record<string, string | null> = Object.fromEntries(
          seeded.map((p) => [p, null]),
        )
        for (const f of files) {
          const body = f.links.map((l, i) => {
            const href = encode(relative(f.path, l.target), l.mask)
            if (l.style === 'reference') return `See [it][r${i}].\n\n[r${i}]: ${href}\n`
            if (l.style === 'detour') return `[d](../sub/../${href})\n`
            if (l.style === 'fragment') return `[f](${href}#part)\n`
            return `[i](${href})\n`
          })
          contents[f.path] = `# ${f.path}\n\n${body.join('\n')}`
        }
        // Make sure what moves exists, as a file or a folder.
        const existing = files.map((f) => f.path)
        if (!existing.some((p) => isAtOrUnder(p, move))) {
          contents[move.endsWith('.md') || move.endsWith('.MD') ? move : `${move}/x.md`] = '# x\n'
        }
        seeded = Object.keys(contents).filter((p) => contents[p] !== null)
        const head = await seed(contents)
        const to = `moved/${move.slice(move.lastIndexOf('/') + 1)}`
        const expected = await fullScan(move, to)
        const actual = await linksInto(services.git, space, move, to, head)
        expect(Object.fromEntries(actual.map((c) => [c.path, c.content]))).toEqual(
          Object.fromEntries(expected),
        )
      }),
      { numRuns: 40 },
    )
  })
})

describe('move rewrites links into what moved: other hosts', () => {
  for (const reason of skips) it.skip(reason, () => {})
})
