import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { extractLinks, resolveRelative, rewriteLinksForMove } from '@hotsauce/format'
import { ulid } from 'ulid'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type CommitResult,
  formatCommitMessage,
  GitError,
  GitStore,
  type GitStoreOptions,
  runGit,
  runGitBuffer,
} from '../../src/git/index.js'
import { LocalHost } from '../../src/hosts/index.js'
import {
  ALICE,
  catFile,
  commitCount,
  HOTSAUCE,
  identities,
  makeTempDir,
  OutsideEditor,
  refOid,
  removeDir,
} from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

const MAIN = 'refs/heads/main'
const ALICE_BY_HOTSAUCE = 'Alice Example <alice@example.test> | Hotsauce <hotsauce@example.test>'

let root: string
let host: LocalHost

beforeEach(async () => {
  root = await makeTempDir()
  host = new LocalHost({ dir: join(root, 'remotes') })
})

afterEach(async () => {
  await removeDir(root)
})

function newStore(opts: Partial<GitStoreOptions> = {}, dataDir = join(root, 'data')): GitStore {
  return new GitStore({ dataDir, committer: HOTSAUCE, ...opts })
}

/** Creates the space's bare remote with `files` pushed by an outside editor, and clones it. */
async function seed(store: GitStore, space: string, files: Record<string, string>) {
  const { cloneUrl } = await host.ensureRepo(space)
  const outside = await OutsideEditor.clone(cloneUrl, join(root, `outside-${space}`))
  const seedOid = await outside.push(files, 'seed')
  await store.ensureClone(space, cloneUrl)
  return { cloneUrl, outside, seedOid, remote: host.repoPath(space) }
}

function edit(path: string, content: string | Uint8Array | null, message = `docs: edit "${path}"`) {
  return { changes: [{ path, content }], author: ALICE, message }
}

/**
 * A `beforePush` for a host that goes away after our fetch has succeeded. A save whose clone is
 * level with the host pushes before fetching, so while `broken` the first push loses a race to an
 * outside writer (rejected, so the save fetches) and every push after that finds the host gone.
 */
function breaksAfterFetch(
  get: () => { remote: string; outside: OutsideEditor | undefined; broken: boolean },
) {
  let raced = false
  return async () => {
    const { remote, outside, broken } = get()
    if (!broken) return
    if (!raced) {
      raced = true
      await outside?.push({ 'docs/race.md': 'race\n' }, 'race')
      return
    }
    await rename(remote, `${remote}.away`)
  }
}

function expectStatus<S extends CommitResult['status']>(
  result: CommitResult,
  status: S,
): Extract<CommitResult, { status: S }> {
  expect(result.status).toBe(status)
  return result as Extract<CommitResult, { status: S }>
}

describe('GitStore: reading', () => {
  it('clones, then reads files and lists one level (dirs first) and everything', async () => {
    const store = newStore()
    const { outside, remote } = await seed(store, 'team', {
      'README.md': '# Team\n',
      'docs/plan.md': 'plan\n',
      'docs/notes/a.md': 'a\n',
      'assets/.gitkeep': '',
    })

    expect(await store.headOid('team')).toBe(await refOid(remote, MAIN))
    expect(await store.readFile('team', 'docs/plan.md')).toEqual({
      content: 'plan\n',
      blobOid: await outside.blobOid('docs/plan.md'),
    })
    expect(await store.readFile('team', './docs/plan.md')).toMatchObject({ content: 'plan\n' })

    const top = await store.listTree('team')
    expect(top.map((e) => `${e.type}:${e.path}`)).toEqual([
      'dir:assets',
      'dir:docs',
      'file:README.md',
    ])
    const docs = await store.listTree('team', 'docs')
    expect(docs.map((e) => `${e.type}:${e.path}`)).toEqual(['dir:docs/notes', 'file:docs/plan.md'])
    expect(docs[1]).toMatchObject({ size: 5, oid: await outside.blobOid('docs/plan.md') })
    expect(await store.listTree('team', 'nope')).toEqual([])

    const all = await store.listAll('team')
    expect(all.map((e) => e.path).sort()).toEqual([
      'README.md',
      'assets/.gitkeep',
      'docs/notes/a.md',
      'docs/plan.md',
    ])
    expect(all.every((e) => e.type === 'file' && typeof e.oid === 'string')).toBe(true)
  })

  it('reports not_found for missing files and directories, bad_request for bad paths', async () => {
    const store = newStore()
    await seed(store, 'team', { 'docs/a.md': 'a\n' })
    await expect(store.readFile('team', 'docs/missing.md')).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(store.readFile('team', 'docs')).rejects.toMatchObject({ code: 'not_found' })
    await expect(store.readFile('team', '../secret')).rejects.toMatchObject({ code: 'bad_request' })
    await expect(store.readFile('team', '.git/config')).rejects.toMatchObject({
      code: 'bad_request',
    })
  })

  it('shows old versions and diffs between commits', async () => {
    const store = newStore()
    const { seedOid } = await seed(store, 'team', { 'docs/a.md': 'one\n' })
    const result = expectStatus(await store.commit('team', edit('docs/a.md', 'two\n')), 'committed')

    expect(await store.show('team', seedOid, 'docs/a.md')).toBe('one\n')
    const diff = await store.diff('team', seedOid, result.oid, 'docs/a.md')
    expect(diff).toContain('-one')
    expect(diff).toContain('+two')
    await expect(store.show('team', '--output=/tmp/x', 'docs/a.md')).rejects.toMatchObject({
      code: 'bad_request',
    })
    await expect(store.show('team', 'deadbeef', 'docs/a.md')).rejects.toMatchObject({
      code: 'not_found',
    })
  })
})

describe('GitStore: readFile in one git process', () => {
  const SPACED = 'docs/Q4 plan — café ☕/Résumé notes.md'
  const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x0a, 0xc3, 0x28, 0x80])

  /** A space with root, nested, spaced and unicode, binary, symlinked and submodule entries. */
  async function fixture(store: GitStore) {
    const seeded = await seed(store, 'team', {
      'README.md': '# Team\n',
      'docs/plan.md': 'plan\n',
      'docs/notes/deep/a.md': 'deep\n',
      [SPACED]: 'spaced ✓\n',
      'docs/empty.md': '',
    })
    expectStatus(await store.commit('team', edit('assets/pixel.bin', BYTES)), 'committed')
    await seeded.outside.pushSymlinks({ 'docs/link.md': '/etc/passwd', linkdir: '/etc' })
    await pushGitlink(seeded.outside, 'vendor/sub', seeded.seedOid)
    await store.sync('team')
    return seeded
  }

  it('reads root, nested, spaced and unicode, empty and binary files with one git call', async () => {
    const store = newStore()
    const { outside } = await fixture(store)
    for (const path of [
      'README.md',
      'docs/plan.md',
      'docs/notes/deep/a.md',
      SPACED,
      'docs/empty.md',
    ]) {
      const { result, calls } = await countGitSpawns(() => store.readFile('team', path))
      expect(result).toEqual({
        content: await catFile(outside.dir, 'origin/main', path),
        blobOid: await outside.blobOid(path),
      })
      expect(calls, path).toHaveLength(1)
    }
    const binary = await countGitSpawns(() => store.readFile('team', 'assets/pixel.bin'))
    expect(binary.result.content).toBe(Buffer.from(BYTES).toString('utf8'))
    expect(binary.result.blobOid).toBe(await outside.blobOid('assets/pixel.bin'))
    expect(binary.calls).toHaveLength(1)
  })

  it('answers not_found for symlinks, submodules, folders, and missing paths or parents', async () => {
    const store = newStore()
    await fixture(store)
    for (const path of [
      'docs/link.md',
      'linkdir/passwd',
      'vendor/sub',
      'vendor/sub/README.md',
      'docs',
      'docs/notes',
      'docs/missing.md',
      'nowhere/missing.md',
      'docs/plan.md/inside.md',
      'missing.md',
    ]) {
      await expect(store.readFile('team', path), path).rejects.toMatchObject({ code: 'not_found' })
    }
    await expect(store.readFile('team', 'docs/plan.md', 'no-such-branch')).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('answers not_found in a space with no commits', async () => {
    const store = newStore()
    const { cloneUrl } = await host.ensureRepo('alice')
    await store.ensureClone('alice', cloneUrl)
    await expect(store.readFile('alice', 'README.md')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('answers exactly what the two-process read did, at HEAD and at older commits', async () => {
    const store = newStore()
    const { seedOid } = await fixture(store)
    const clone = join(root, 'data', 'repos', 'team')
    const paths = [
      ...(await store.listAll('team')).map((e) => e.path),
      'docs/link.md',
      'vendor/sub',
      'docs',
      'docs/missing.md',
      'nowhere/x.md',
    ]
    expect(paths.length).toBeGreaterThan(10)
    for (const ref of ['HEAD', seedOid, 'HEAD~1']) {
      for (const path of paths) {
        const expected = await twoProcessRead(clone, ref, path)
        const actual = await store.readFile('team', path, ref).catch((err) => {
          expect(err).toMatchObject({ code: 'not_found' })
          return null
        })
        expect(actual, `${ref}:${path}`).toEqual(expected)
      }
    }
  })

  it('reads files in a SHA-256 repository', async () => {
    const remote = host.repoPath('team')
    await mkdir(remote, { recursive: true })
    await runGit(remote, [
      'init',
      '--quiet',
      '--bare',
      '--initial-branch=main',
      '--object-format=sha256',
    ])
    const store = newStore()
    const { outside } = await seed(store, 'team', { 'docs/plan.md': 'plan\n', 'top.md': 'top\n' })
    const oid = await outside.blobOid('docs/plan.md')
    expect(oid).toMatch(/^[0-9a-f]{64}$/)
    expect(await store.readFile('team', 'docs/plan.md')).toEqual({
      content: 'plan\n',
      blobOid: oid,
    })
    expect(await store.readFile('team', 'top.md')).toMatchObject({ content: 'top\n' })
    await expect(store.readFile('team', 'docs/nope.md')).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('falls back to the two-process read when the batch read fails', async () => {
    const store = newStore()
    const { outside } = await fixture(store)
    const read = await withBatchReadsFailing(() => store.readFile('team', 'docs/plan.md'))
    expect(read).toEqual({ content: 'plan\n', blobOid: await outside.blobOid('docs/plan.md') })
    await expect(
      withBatchReadsFailing(() => store.readFile('team', 'docs/link.md')),
    ).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('GitStore: readTextFiles in one git process', () => {
  it('answers what readFile does for each path, with one git call', async () => {
    const store = newStore()
    const { outside } = await seed(store, 'team', {
      'README.md': '# Team\n',
      'docs/plan.md': 'plan\n',
      'docs/notes/a.md': 'a\n',
      'docs/empty.md': '',
      'docs/with space.md': '\uFEFF# Spaced\r\nline\r\n',
      'docs/a:b.md': 'colon\n',
      'docs/a.md missing': 'tricky name\n',
    })
    await outside.pushSymlinks({ 'docs/link.md': '/etc/passwd' })
    await store.sync('team')
    const paths = [
      'README.md',
      'docs/plan.md',
      'docs/with space.md',
      'docs/a:b.md',
      'docs/a.md missing',
      'docs/b.md missing',
      './docs/plan.md',
      'docs/notes/a.md',
      'docs/empty.md',
      'docs/link.md',
      'docs',
      'docs/missing.md',
      'nowhere/missing.md',
    ]
    const { result, calls } = await countGitSpawns(() => store.readTextFiles('team', paths))
    expect(calls).toEqual(['cat-file --batch'])
    for (const path of paths) {
      const expected = await store.readFile('team', path).catch((err) => {
        expect(err).toMatchObject({ code: 'not_found' })
        return null
      })
      expect(result.get(path), path).toEqual(expected)
    }
    // A path readFile refuses is left out, for the caller to read and get that error.
    const refused = await store.readTextFiles('team', ['../outside.md', 'docs/plan.md'])
    expect([...refused.keys()]).toEqual(['docs/plan.md'])
    const failing = await withBatchReadsFailing(() =>
      store.readTextFiles('team', ['docs/plan.md', 'docs/link.md']),
    )
    expect(failing.get('docs/plan.md')).toEqual({
      content: 'plan\n',
      blobOid: await outside.blobOid('docs/plan.md'),
    })
    expect(failing.get('docs/link.md')).toBeNull()
  })
})

describe('GitStore: readBlob in one git process', () => {
  // PNG magic, a NUL, and bytes that are not valid UTF-8 (0xff 0xfe, a lone 0xc3 0x28, 0x80).
  const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x0a, 0xc3, 0x28, 0x80])

  async function fixture(store: GitStore) {
    const seeded = await seed(store, 'team', { 'README.md': '# Team\n', 'docs/plan.md': 'plan\n' })
    expectStatus(await store.commit('team', edit('pixel.png', BYTES)), 'committed')
    expectStatus(await store.commit('team', edit('assets/2026/12/pixel.png', BYTES)), 'committed')
    await seeded.outside.pushSymlinks({ 'assets/link.png': '/etc/passwd', linkdir: '/etc' })
    await pushGitlink(seeded.outside, 'vendor/sub', seeded.seedOid)
    await store.sync('team')
    return seeded
  }

  it('reads binary bytes unchanged, at the root and nested, with one cat-file --batch', async () => {
    const store = newStore()
    const { outside } = await fixture(store)
    for (const path of ['pixel.png', 'assets/2026/12/pixel.png']) {
      const { result, calls } = await countGitSpawns(() => store.readBlob('team', path))
      expect(Buffer.isBuffer(result.content), path).toBe(true)
      expect(Buffer.compare(result.content, Buffer.from(BYTES)), path).toBe(0)
      expect(result.blobOid).toBe(await outside.blobOid(path))
      expect(calls, path).toHaveLength(1)
      expect(calls[0], path).toMatch(/^cat-file --batch/)
    }
  })

  it('answers not_found for symlinks, submodules, folders, and missing paths or refs', async () => {
    const store = newStore()
    await fixture(store)
    for (const path of [
      'assets/link.png',
      'linkdir/passwd',
      'vendor/sub',
      'vendor/sub/README.md',
      'assets',
      'assets/2026',
      'assets/missing.png',
      'nowhere/missing.png',
      'pixel.png/inside.png',
    ]) {
      await expect(store.readBlob('team', path), path).rejects.toMatchObject({ code: 'not_found' })
    }
    await expect(store.readBlob('team', 'pixel.png', 'no-such-branch')).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('answers the same bytes as the two-process read, at HEAD and at older commits', async () => {
    const store = newStore()
    const { seedOid } = await fixture(store)
    const clone = join(root, 'data', 'repos', 'team')
    const paths = [
      ...(await store.listAll('team')).map((e) => e.path),
      'assets/link.png',
      'vendor/sub',
      'assets',
      'nowhere/x.png',
    ]
    for (const ref of ['HEAD', seedOid, 'HEAD~2']) {
      for (const path of paths) {
        const expected = await twoProcessBlobRead(clone, ref, path)
        const actual = await store.readBlob('team', path, ref).catch((err) => {
          expect(err).toMatchObject({ code: 'not_found' })
          return null
        })
        expect(actual, `${ref}:${path}`).toEqual(expected)
      }
    }
  })

  it('keeps bytes that look like batch headers, and names that end in " missing"', async () => {
    const store = newStore()
    const { outside } = await fixture(store)
    // Content that mimics cat-file's own output: a missing line, a header, and a trailing LF.
    const tricky = Buffer.from(
      `HEAD:x missing\n${'a'.repeat(40)} blob 3\nabc\n\n\u0000 missing\n`,
      'utf8',
    )
    expectStatus(await store.commit('team', edit('assets/a missing', tricky)), 'committed')
    expectStatus(await store.commit('team', edit('b ambiguous/c.bin', tricky)), 'committed')
    expectStatus(await store.commit('team', edit('empty.bin', new Uint8Array())), 'committed')
    for (const [path, bytes] of [
      ['assets/a missing', tricky],
      ['b ambiguous/c.bin', tricky],
      ['empty.bin', Buffer.alloc(0)],
    ] as const) {
      const { result, calls } = await countGitSpawns(() => store.readBlob('team', path))
      expect(Buffer.compare(result.content, bytes), path).toBe(0)
      expect(result.blobOid, path).toBe(await outside.blobOid(path))
      expect(calls, path).toHaveLength(1)
    }
    for (const path of ['assets/b missing', 'b ambiguous/d.bin', 'c ambiguous/c.bin']) {
      await expect(store.readBlob('team', path), path).rejects.toMatchObject({ code: 'not_found' })
    }
  })

  it('falls back to the two-process read when the batch read fails', async () => {
    const store = newStore()
    const { outside } = await fixture(store)
    const read = await withBatchReadsFailing(() =>
      store.readBlob('team', 'assets/2026/12/pixel.png'),
    )
    expect(Buffer.compare(read.content, Buffer.from(BYTES))).toBe(0)
    expect(read.blobOid).toBe(await outside.blobOid('assets/2026/12/pixel.png'))
    await expect(
      withBatchReadsFailing(() => store.readBlob('team', 'assets/link.png')),
    ).rejects.toMatchObject({ code: 'not_found' })
  })
})

/** readBlob as it was before it used one `cat-file --batch`: `ls-tree`, then `cat-file blob`. */
async function twoProcessBlobRead(
  repo: string,
  ref: string,
  path: string,
): Promise<{ content: Buffer; blobOid: string } | null> {
  const text = await twoProcessRead(repo, ref, path)
  if (text === null) return null
  return {
    content: await runGitBuffer(repo, ['cat-file', 'blob', text.blobOid]),
    blobOid: text.blobOid,
  }
}

/** Commits a submodule entry (mode 160000) at `path` pointing at `commit`, and pushes. */
async function pushGitlink(outside: OutsideEditor, path: string, commit: string): Promise<void> {
  await runGit(outside.dir, ['fetch', '--quiet', 'origin'])
  await runGit(outside.dir, ['reset', '--quiet', '--hard', 'origin/main'])
  await runGit(outside.dir, ['update-index', '--add', '--cacheinfo', `160000,${commit},${path}`])
  await runGit(outside.dir, ['commit', '--quiet', '-m', 'add submodule'], {
    GIT_AUTHOR_NAME: 'Outside',
    GIT_AUTHOR_EMAIL: 'outside@example.test',
    GIT_COMMITTER_NAME: 'Outside',
    GIT_COMMITTER_EMAIL: 'outside@example.test',
  })
  await runGit(outside.dir, ['push', '--quiet', 'origin', 'HEAD:refs/heads/main'])
}

/** readFile as it was before it used one `cat-file --batch`: `ls-tree`, then `cat-file blob`. */
async function twoProcessRead(
  repo: string,
  ref: string,
  path: string,
): Promise<{ content: string; blobOid: string } | null> {
  let out: string
  try {
    out = await runGit(repo, ['ls-tree', '-z', '--long', ref, '--', path])
  } catch (err) {
    if (err instanceof GitError && err.exitCode === 128) return null
    throw err
  }
  const line = out.split('\0').find((l) => l.endsWith(`\t${path}`))
  const match = line && /^(\d+) (\w+) ([0-9a-f]+) +\S+\t/.exec(line)
  if (!match || match[2] !== 'blob' || match[1] === '120000') return null
  const blobOid = match[3] ?? ''
  return { content: await runGit(repo, ['cat-file', 'blob', blobOid]), blobOid }
}

/** Runs `fn` with a `git` first on PATH that fails every `cat-file --batch`. */
async function withBatchReadsFailing<T>(fn: () => Promise<T>): Promise<T> {
  const realGit = (await runGit(root, ['--exec-path'])).trim()
  const dir = await makeTempDir('hotsauce-git-broken-')
  const shim = join(dir, 'git')
  await writeFile(
    shim,
    `#!/bin/sh\nif [ "$1" = cat-file ] && [ "$2" = --batch ]; then echo broken >&2; exit 2; fi\nexec '${realGit}/git' "$@"\n`,
  )
  await chmod(shim, 0o755)
  const path = process.env.PATH
  process.env.PATH = `${dir}:${path ?? ''}`
  try {
    return await fn()
  } finally {
    process.env.PATH = path
    await removeDir(dir)
  }
}

describe('GitStore: binary files, changed paths, clones', () => {
  it('commits bytes and reads them back unchanged with readBlob', async () => {
    const store = newStore()
    const { remote } = await seed(store, 'team', { 'README.md': 'team\n' })
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0a, 0x0d, 0x80])

    const result = expectStatus(
      await store.commit('team', edit('assets/2026/10/pixel-ABCD1234.png', bytes)),
      'committed',
    )

    const blob = await store.readBlob('team', 'assets/2026/10/pixel-ABCD1234.png')
    expect(blob.blobOid).toBe(result.blobOid)
    expect(Buffer.compare(blob.content, Buffer.from(bytes))).toBe(0)
    const raw = await runGit(remote, [
      'cat-file',
      '-s',
      `${MAIN}:assets/2026/10/pixel-ABCD1234.png`,
    ])
    expect(Number(raw.trim())).toBe(bytes.length)
    await expect(store.readBlob('team', 'assets/missing.png')).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('lists the paths changed between two commits, and not_found for an unknown one', async () => {
    const store = newStore()
    const { seedOid } = await seed(store, 'team', { 'docs/a.md': 'a\n', 'docs/b.md': 'b\n' })
    await store.commit('team', edit('docs/a.md', 'a2\n'))
    await store.move('team', 'docs/b.md', 'docs/c.md', ALICE)
    const head = await store.headOid('team')

    expect((await store.changedPaths('team', seedOid, head)).sort()).toEqual([
      'docs/a.md',
      'docs/b.md',
      'docs/c.md',
    ])
    expect(await store.changedPaths('team', head, head)).toEqual([])
    await expect(store.changedPaths('team', '0'.repeat(40), head)).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('lists changed files with their kinds in one git process', async () => {
    const store = newStore()
    const { seedOid } = await seed(store, 'team', { 'docs/a.md': 'a\n', 'docs/b.md': 'b\n' })
    await store.commit('team', edit('docs/a.md', 'a2\n'))
    await store.commit('team', edit('docs/b.md', null))
    await store.commit('team', edit('docs/new.md', 'new\n'))
    const head = await store.headOid('team')

    const { result, calls } = await countGitSpawns(() => store.changedFiles('team', seedOid, head))
    const blob = async (path: string) => (await store.readFile('team', path)).blobOid
    expect(result.sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: 'docs/a.md', kind: 'M', mode: '100644', oid: await blob('docs/a.md') },
      { path: 'docs/b.md', kind: 'D', mode: '000000', oid: '0'.repeat(40) },
      { path: 'docs/new.md', kind: 'A', mode: '100644', oid: await blob('docs/new.md') },
    ])
    expect(calls, calls.join('\n')).toHaveLength(1)
    expect(calls[0]).toMatch(/^diff /)
  })

  it('changed files: a raw line in an unexpected shape still lists its path, with no mode or oid', async () => {
    const store = newStore()
    const { seedOid } = await seed(store, 'team', { 'docs/a.md': 'a\n' })
    await store.commit('team', edit('docs/a.md', 'a2\n'))
    const head = await store.headOid('team')
    const oid = 'a'.repeat(40)
    const run = vi
      .spyOn(store as unknown as { git: () => Promise<string> }, 'git')
      .mockResolvedValueOnce(
        `:100644 100644 ${oid} ${oid} M\0docs/a: colon.md\0:odd line X\0docs/odd.md\0`,
      )

    expect(await store.changedFiles('team', seedOid, head)).toEqual([
      { path: 'docs/a: colon.md', kind: 'M', mode: '100644', oid },
      { path: 'docs/odd.md', kind: 'X', mode: '', oid: '' },
    ])
    run.mockRestore()
  })

  it("changed files: not_found for an unknown commit, either side, or a root commit's parent", async () => {
    const store = newStore()
    const { remote } = await seed(store, 'team', { 'docs/a.md': 'a\n' })
    await store.commit('team', edit('docs/a.md', 'a2\n'))
    const head = await store.headOid('team')
    const rootOid = (await runGit(remote, ['rev-list', '--max-parents=0', MAIN])).trim()
    const tree = (await runGit(remote, ['rev-parse', `${MAIN}^{tree}`])).trim()

    for (const [from, to] of [
      ['0'.repeat(40), head],
      [head, '0'.repeat(40)],
      ['deadbeef', head],
      // What the assistant's undo asks for when the commit is the space's first.
      [`${rootOid}^`, rootOid],
      // A tree is not a commit, as before.
      [tree, head],
    ] as const) {
      await expect(store.changedFiles('team', from, to), `${from}..${to}`).rejects.toMatchObject({
        code: 'not_found',
      })
    }
  })

  it('changed files: any other git failure still throws, never not_found', async () => {
    const store = newStore()
    const { seedOid } = await seed(store, 'team', { 'docs/a.md': 'a\n' })
    const result = expectStatus(await store.commit('team', edit('docs/a.md', 'a2\n')), 'committed')
    // Damage the clone: the new commit is there, its tree (a loose object) is not.
    const clone = join(root, 'data', 'repos', 'team')
    const tree = (await runGit(clone, ['rev-parse', `${result.oid}^{tree}`])).trim()
    await rm(join(clone, '.git', 'objects', tree.slice(0, 2), tree.slice(2)))

    const failure = await store.changedFiles('team', seedOid, result.oid).catch((err) => err)
    expect(failure).toBeInstanceOf(GitError)
    expect((failure as GitError).exitCode).toBe(128)
  })

  it('lists the spaces that have a clone', async () => {
    const store = newStore()
    expect(await store.listClones()).toEqual([])
    await seed(store, 'team', { 'README.md': 'team\n' })
    await seed(store, 'alice', { 'README.md': 'alice\n' })
    expect(await store.listClones()).toEqual(['alice', 'team'])
  })
})

describe('GitStore: an empty remote', () => {
  it('lists nothing, then the first commit creates and pushes main', async () => {
    const store = newStore()
    const { cloneUrl } = await host.ensureRepo('alice')
    await store.ensureClone('alice', cloneUrl)

    expect(await store.listAll('alice')).toEqual([])
    expect(await store.listTree('alice')).toEqual([])
    expect(await store.log('alice')).toEqual([])
    await expect(store.headOid('alice')).rejects.toMatchObject({ code: 'not_found' })
    expect(await store.sync('alice')).toEqual({ changed: false, headOid: '', paths: [] })

    const result = await store.commit('alice', {
      changes: [
        { path: 'README.md', content: '# Alice\n' },
        { path: 'docs/.gitkeep', content: '' },
      ],
      author: ALICE,
      message: 'hotsauce: create space',
    })
    const committed = expectStatus(result, 'committed')
    expect(await refOid(host.repoPath('alice'), MAIN)).toBe(committed.oid)
    expect((await store.listAll('alice')).map((e) => e.path)).toEqual([
      'README.md',
      'docs/.gitkeep',
    ])
  })

  it('catches up when someone else pushes the first commit after we cloned', async () => {
    const store = newStore()
    const { cloneUrl } = await host.ensureRepo('alice')
    await store.ensureClone('alice', cloneUrl)
    const outside = await OutsideEditor.clone(cloneUrl, join(root, 'outside-alice'))
    const outsideOid = await outside.push({ 'README.md': '# From outside\n' })

    const result = expectStatus(await store.commit('alice', edit('docs/a.md', 'a\n')), 'committed')

    expect((await runGit(host.repoPath('alice'), ['rev-parse', `${result.oid}^`])).trim()).toBe(
      outsideOid,
    )
    expect((await store.readFile('alice', 'README.md')).content).toBe('# From outside\n')
  })

  it('syncs the first outside commit into a clone that has none, then idles', async () => {
    const store = newStore()
    const { cloneUrl } = await host.ensureRepo('alice')
    await store.ensureClone('alice', cloneUrl)
    const outside = await OutsideEditor.clone(cloneUrl, join(root, 'outside-alice'))
    const outsideOid = await outside.push({ 'README.md': '# From outside\n' })

    expect(await store.sync('alice')).toEqual({
      changed: true,
      headOid: outsideOid,
      paths: ['README.md'],
    })
    expect(await store.sync('alice')).toEqual({ changed: false, headOid: outsideOid, paths: [] })
  })
})

describe('GitStore: listing and history run one git process', () => {
  it('lists a folder, everything, and history with one git call each', async () => {
    const store = newStore()
    await seed(store, 'team', { 'README.md': '# Team\n', 'docs/a.md': 'a\n' })

    const top = await countGitSpawns(() => store.listTree('team'))
    expect(top.result.map((e) => e.path)).toEqual(['docs', 'README.md'])
    expect(top.calls).toHaveLength(1)
    const docs = await countGitSpawns(() => store.listTree('team', 'docs'))
    expect(docs.result.map((e) => e.path)).toEqual(['docs/a.md'])
    expect(docs.calls).toHaveLength(1)
    const all = await countGitSpawns(() => store.listAll('team'))
    expect(all.result.map((e) => e.path)).toEqual(['README.md', 'docs/a.md'])
    expect(all.calls).toHaveLength(1)
    const history = await countGitSpawns(() => store.log('team', { path: 'docs/a.md' }))
    expect(history.result.map((c) => c.message)).toEqual(['seed'])
    expect(history.calls).toHaveLength(1)
  })

  it('answers empty for a space with no commits, with or without a path or folder', async () => {
    const store = newStore()
    const { cloneUrl } = await host.ensureRepo('alice')
    await store.ensureClone('alice', cloneUrl)

    expect(await store.listTree('alice', 'docs')).toEqual([])
    expect(await store.listAll('alice')).toEqual([])
    expect(await store.log('alice', { path: 'docs/a.md', limit: 5 })).toEqual([])
  })

  it('still fails, rather than answering empty, when the repository is damaged', async () => {
    const store = newStore()
    await seed(store, 'team', { 'docs/a.md': 'a\n' })
    // Commits Hotsauce made itself are loose objects in its clone (the seed arrived packed).
    expectStatus(await store.commit('team', edit('docs/a.md', 'a2\n')), 'committed')
    expectStatus(await store.commit('team', edit('docs/a.md', 'a3\n')), 'committed')
    const clone = join(root, 'data', 'repos', 'team')
    const [head = '', parent = ''] = (await runGit(clone, ['rev-list', '--max-count=2', 'HEAD']))
      .trim()
      .split('\n')
    const tree = (await runGit(clone, ['rev-parse', 'HEAD^{tree}'])).trim()
    expect(head).not.toBe('')
    // HEAD's own commit stays, so the space still has commits; its tree and its parent go.
    await removeLooseObject(clone, tree)
    await removeLooseObject(clone, parent)

    await expect(store.listAll('team')).rejects.toBeInstanceOf(GitError)
    await expect(store.log('team')).rejects.toBeInstanceOf(GitError)
    await expect(store.log('team', { path: 'docs/a.md' })).rejects.toBeInstanceOf(GitError)

    // Even HEAD's own commit gone: still damaged, not a space with no commits.
    await removeLooseObject(clone, head)
    await expect(store.listAll('team')).rejects.toBeInstanceOf(GitError)
    await expect(store.log('team')).rejects.toBeInstanceOf(GitError)
  })
})

/** Deletes one object from a clone's loose object store, failing if it was packed instead. */
async function removeLooseObject(repo: string, oid: string): Promise<void> {
  const file = join(repo, '.git', 'objects', oid.slice(0, 2), oid.slice(2))
  expect(existsSync(file), `${oid} is a loose object`).toBe(true)
  await chmod(file, 0o644)
  await rm(file)
}

describe('GitStore: commit', () => {
  it('records the human as author and Hotsauce as committer, and pushes', async () => {
    const store = newStore()
    const { remote } = await seed(store, 'team', { 'docs/a.md': 'one\n' })
    const message = formatCommitMessage({ app: 'docs', verb: 'edit', title: 'A' })

    const result = expectStatus(
      await store.commit('team', edit('docs/a.md', 'two\n', message)),
      'committed',
    )

    expect(await refOid(remote, MAIN)).toBe(result.oid)
    expect(await identities(remote, result.oid)).toBe(ALICE_BY_HOTSAUCE)
    expect(await catFile(remote, MAIN, 'docs/a.md')).toBe('two\n')
    expect(result.blobOid).toBe((await store.readFile('team', 'docs/a.md')).blobOid)
    expect((await store.log('team', { limit: 1 }))[0]).toMatchObject({
      oid: result.oid,
      author: ALICE,
      message: 'docs: edit "A"',
    })
  })

  it('commits nothing for an empty diff and returns the current HEAD', async () => {
    const store = newStore()
    const { remote, seedOid } = await seed(store, 'team', { 'docs/a.md': 'one\n' })
    const result = await store.commit('team', edit('docs/a.md', 'one\n'))
    expect(result).toEqual({
      status: 'committed',
      oid: seedOid,
      blobOid: (await store.readFile('team', 'docs/a.md')).blobOid,
    })
    expect(await commitCount(remote)).toBe(1)
  })

  it('deletes files, and treats deleting a missing file as a no-op', async () => {
    const store = newStore()
    const { remote } = await seed(store, 'team', { 'docs/a.md': 'a\n', 'docs/b.md': 'b\n' })
    const result = expectStatus(await store.commit('team', edit('docs/a.md', null)), 'committed')
    expect(result.blobOid).toBe('')
    await expect(store.readFile('team', 'docs/a.md')).rejects.toMatchObject({ code: 'not_found' })
    expect(await commitCount(remote)).toBe(2)

    await store.commit('team', edit('docs/never.md', null))
    expect(await commitCount(remote)).toBe(2)
  })

  it('refuses an unchanged-guarded write to a file deleted since it was read', async () => {
    const store = newStore()
    const path = 'tasks/a.md'
    const { outside, remote } = await seed(store, 'team', { [path]: 'a\n' })
    const read = await store.readFile('team', path)
    await outside.push({ [path]: null })

    await expect(
      store.commit('team', {
        ...edit(path, 'a (stale)\n'),
        unchanged: { path, blobOid: read.blobOid },
      }),
    ).rejects.toMatchObject({ code: 'conflict' })
    await expect(catFile(remote, MAIN, path)).rejects.toThrow()
    await expect(store.readFile('team', path)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('merges a stale edit with a concurrent outside change to another line', async () => {
    const store = newStore()
    const path = 'docs/a.md'
    const { outside, remote } = await seed(store, 'team', { [path]: 'l1\nl2\nl3\nl4\nl5\n' })
    const base = await store.readFile('team', path)
    await outside.push({ [path]: 'l1 outside\nl2\nl3\nl4\nl5\n' })

    const result = await store.commit('team', {
      ...edit(path, 'l1\nl2\nl3\nl4\nl5 alice\n'),
      base: { path, blobOid: base.blobOid },
    })

    const expected = 'l1 outside\nl2\nl3\nl4\nl5 alice\n'
    const merged = expectStatus(result, 'merged')
    expect(merged.content).toBe(expected)
    expect(await catFile(remote, MAIN, path)).toBe(expected)
    expect(merged.blobOid).toBe(await outside.blobOid(path))
    expect(merged.oid).toBe(await refOid(remote, MAIN))
  })

  it('parks a true conflict on a conflict branch, leaving main alone, until resolved', async () => {
    const store = newStore()
    const path = 'docs/a.md'
    const { outside, remote } = await seed(store, 'team', {
      [path]: 'title\nshared\nl3\nl4\nend\n',
    })
    const base = await store.readFile('team', path)
    const theirs = 'title\nshared (outside)\nl3\nl4\nend\n'
    const outsideOid = await outside.push({ [path]: theirs })
    const ours = 'title\nshared (alice)\nl3\nl4\nend\n'

    const conflict = expectStatus(
      await store.commit('team', { ...edit(path, ours), base: { path, blobOid: base.blobOid } }),
      'conflict',
    )

    expect(conflict.ours).toEqual({ content: ours })
    expect(conflict.theirs).toEqual({ content: theirs, blobOid: await outside.blobOid(path) })
    expect(await refOid(remote, MAIN)).toBe(outsideOid)
    expect(conflict.conflictRef).toMatch(/^refs\/heads\/conflicts\/[0-9A-Z]{26}$/)
    expect(await catFile(remote, conflict.conflictRef, path)).toBe(ours)
    expect(await identities(remote, conflict.conflictRef)).toBe(ALICE_BY_HOTSAUCE)
    expect(await store.listConflicts('team')).toEqual([
      { ref: conflict.conflictRef, path, createdAt: expect.any(String) },
    ])

    // A fresh clone (say, after losing the volume) brings the conflict back from the remote.
    const fresh = newStore({}, join(root, 'data-fresh'))
    await fresh.ensureClone('team', (await host.ensureRepo('team')).cloneUrl)
    expect((await fresh.listConflicts('team')).map((c) => c.ref)).toEqual([conflict.conflictRef])

    // Someone edits another line before Alice resolves; the resolution must not undo it.
    await outside.push({ [path]: 'title\nshared (outside)\nl3\nl4\nend (later)\n' })
    const resolved = await store.resolveConflict(
      'team',
      conflict.conflictRef,
      { content: 'title\nshared (both)\nl3\nl4\nend\n' },
      ALICE,
    )

    const merged = expectStatus(resolved, 'merged')
    expect(merged.content).toBe('title\nshared (both)\nl3\nl4\nend (later)\n')
    expect(await catFile(remote, MAIN, path)).toBe(merged.content)
    expect(await identities(remote, MAIN)).toBe(ALICE_BY_HOTSAUCE)
    expect(await refOid(remote, conflict.conflictRef)).toBeNull()
    expect(await store.listConflicts('team')).toEqual([])
    await expect(
      store.resolveConflict('team', conflict.conflictRef, { content: 'x' }, ALICE),
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('fast-forwards over an outside push, then commits on top of it', async () => {
    const store = newStore()
    const { outside, remote } = await seed(store, 'team', { 'docs/a.md': 'a\n' })
    const outsideOid = await outside.push({ 'docs/b.md': 'b\n' })

    const result = expectStatus(await store.commit('team', edit('docs/a.md', 'a2\n')), 'committed')

    expect((await runGit(remote, ['rev-parse', `${result.oid}^`])).trim()).toBe(outsideOid)
    expect(await catFile(remote, MAIN, 'docs/b.md')).toBe('b\n')
    expect(await catFile(remote, MAIN, 'docs/a.md')).toBe('a2\n')
  })

  it('retries when another push lands between our fetch and our push', async () => {
    let outside: OutsideEditor | undefined
    let pushes = 0
    const store = newStore({
      beforePush: async () => {
        pushes++
        if (pushes === 1) await outside?.push({ 'docs/b.md': 'raced\n' }, 'racing push')
      },
    })
    const seeded = await seed(store, 'team', { 'docs/a.md': 'a\n' })
    outside = seeded.outside

    const result = expectStatus(await store.commit('team', edit('docs/a.md', 'a2\n')), 'committed')

    expect(pushes).toBe(2)
    expect(await refOid(seeded.remote, MAIN)).toBe(result.oid)
    expect((await store.log('team')).map((c) => c.message)).toEqual([
      'docs: edit "docs/a.md"',
      'racing push',
      'seed',
    ])
    expect(await catFile(seeded.remote, MAIN, 'docs/b.md')).toBe('raced\n')
    expect(await catFile(seeded.remote, MAIN, 'docs/a.md')).toBe('a2\n')
  })

  it('gives up with push_failed after three lost races, leaving the clone usable', async () => {
    let outside: OutsideEditor | undefined
    let racing = true
    let pushes = 0
    const store = newStore({
      beforePush: async () => {
        pushes++
        if (racing) await outside?.push({ 'docs/b.md': `race ${pushes}\n` }, `race ${pushes}`)
      },
    })
    const seeded = await seed(store, 'team', { 'docs/a.md': 'a\n' })
    outside = seeded.outside

    await expect(store.commit('team', edit('docs/a.md', 'a2\n'))).rejects.toMatchObject({
      code: 'push_failed',
    })
    expect(pushes).toBe(3)
    expect(await catFile(seeded.remote, MAIN, 'docs/a.md')).toBe('a\n')

    racing = false
    expectStatus(await store.commit('team', edit('docs/a.md', 'a3\n')), 'committed')
    expect(await catFile(seeded.remote, MAIN, 'docs/a.md')).toBe('a3\n')
    expect(await catFile(seeded.remote, MAIN, 'docs/b.md')).toBe('race 3\n')
  })

  it('serializes concurrent commits to one space', async () => {
    const store = newStore()
    const { remote } = await seed(store, 'team', { 'docs/a.md': 'a\n' })
    const results = await Promise.all([
      store.commit('team', edit('docs/a.md', 'a2\n')),
      store.commit('team', edit('docs/b.md', 'b\n')),
      store.commit('team', edit('docs/c.md', 'c\n')),
    ])
    expect(results.map((r) => r.status)).toEqual(['committed', 'committed', 'committed'])
    expect(await commitCount(remote)).toBe(4)
  })
})

describe('GitStore: sync', () => {
  it('returns the paths an outside push changed, then nothing when up to date', async () => {
    const store = newStore()
    const { outside, remote } = await seed(store, 'team', {
      'docs/a.md': 'a\n',
      'docs/b.md': 'b\n',
      'docs/c.md': 'c\n',
    })
    await outside.push({ 'docs/a.md': 'a2\n', 'docs/b.md': null, 'docs/new.md': 'n\n' })

    const headOid = await refOid(remote, MAIN)
    expect(await store.sync('team')).toEqual({
      changed: true,
      headOid,
      paths: ['docs/a.md', 'docs/b.md', 'docs/new.md'],
    })
    expect(await store.sync('team')).toEqual({ changed: false, headOid, paths: [] })
    expect((await store.readFile('team', 'docs/a.md')).content).toBe('a2\n')
  })

  it('rebases a commit whose push failed onto outside pushes, and pushes it', async () => {
    let remote = ''
    let outside: OutsideEditor | undefined
    let pushBroken = true
    const store = newStore({
      // Simulates the host being unreachable at push time (after a successful fetch).
      beforePush: breaksAfterFetch(() => ({ remote, outside, broken: pushBroken })),
    })
    const seeded = await seed(store, 'team', { 'docs/a.md': 'a\n', 'docs/b.md': 'b\n' })
    remote = seeded.remote
    outside = seeded.outside

    await expect(store.commit('team', edit('docs/a.md', 'a (alice)\n'))).rejects.toMatchObject({
      code: 'push_failed',
    })
    await rename(`${remote}.away`, remote)
    pushBroken = false
    await seeded.outside.push({ 'docs/b.md': 'b (outside)\n' })

    const result = await store.sync('team')

    expect(result).toEqual({
      changed: true,
      headOid: await refOid(remote, MAIN),
      paths: ['docs/b.md'],
    })
    expect(await catFile(remote, MAIN, 'docs/a.md')).toBe('a (alice)\n')
    expect(await catFile(remote, MAIN, 'docs/b.md')).toBe('b (outside)\n')
    expect(await identities(remote, MAIN)).toBe(ALICE_BY_HOTSAUCE)
  })

  it('on a rebase conflict, keeps our version on a conflict branch and takes theirs', async () => {
    let remote = ''
    let outside: OutsideEditor | undefined
    let pushBroken = true
    const store = newStore({
      beforePush: breaksAfterFetch(() => ({ remote, outside, broken: pushBroken })),
    })
    const seeded = await seed(store, 'team', { 'docs/a.md': 'a\n' })
    remote = seeded.remote
    outside = seeded.outside

    await expect(store.commit('team', edit('docs/a.md', 'a (alice)\n'))).rejects.toMatchObject({
      code: 'push_failed',
    })
    await rename(`${remote}.away`, remote)
    pushBroken = false
    const outsideOid = await seeded.outside.push({ 'docs/a.md': 'a (outside)\n' })

    const result = await store.sync('team')

    expect(result).toEqual({ changed: true, headOid: outsideOid, paths: ['docs/a.md'] })
    expect(await refOid(remote, MAIN)).toBe(outsideOid)
    const conflicts = await store.listConflicts('team')
    expect(conflicts.map((c) => c.path)).toEqual(['docs/a.md'])
    const ref = conflicts[0]?.ref ?? ''
    expect(await catFile(remote, ref, 'docs/a.md')).toBe('a (alice)\n')
    expect(await identities(remote, ref)).toBe(ALICE_BY_HOTSAUCE)
  })

  it('adopts history rewritten on the host instead of pushing the old commits back', async () => {
    const store = newStore()
    const { remote, seedOid } = await seed(store, 'team', { 'docs/a.md': 'a\n' })
    await store.commit('team', edit('docs/a.md', 'a2\n'))
    // Someone force-pushes main back one commit (to drop a bad commit, say).
    await runGit(remote, ['update-ref', MAIN, seedOid])

    const result = await store.sync('team')

    expect(result).toEqual({ changed: true, headOid: seedOid, paths: ['docs/a.md'] })
    expect(await store.headOid('team')).toBe(seedOid)
    expect(await refOid(remote, MAIN)).toBe(seedOid)
    expect((await store.readFile('team', 'docs/a.md')).content).toBe('a\n')
  })

  it('replays only unpushed commits onto history rewritten on the host', async () => {
    let remote = ''
    let outside: OutsideEditor | undefined
    let pushBroken = false
    const store = newStore({
      beforePush: breaksAfterFetch(() => ({ remote, outside, broken: pushBroken })),
    })
    const seeded = await seed(store, 'team', { 'docs/a.md': 'a\n', 'docs/b.md': 'b\n' })
    remote = seeded.remote
    outside = seeded.outside
    await store.commit('team', edit('docs/a.md', 'a2\n'))
    pushBroken = true
    await expect(store.commit('team', edit('docs/b.md', 'b (alice)\n'))).rejects.toMatchObject({
      code: 'push_failed',
    })
    await rename(`${remote}.away`, remote)
    pushBroken = false
    // The pushed commit is dropped on the host; the unpushed one must survive, and only it.
    await runGit(remote, ['update-ref', MAIN, seeded.seedOid])

    const result = await store.sync('team')

    const head = await refOid(remote, MAIN)
    expect(result.headOid).toBe(head)
    expect((await runGit(remote, ['rev-parse', `${head}^`])).trim()).toBe(seeded.seedOid)
    expect(await catFile(remote, MAIN, 'docs/a.md')).toBe('a\n')
    expect(await catFile(remote, MAIN, 'docs/b.md')).toBe('b (alice)\n')
    expect(await identities(remote, MAIN)).toBe(ALICE_BY_HOTSAUCE)
  })
})

describe('GitStore: move', () => {
  it('moves a file, rewriting its own links through rewriteLinks', async () => {
    const rewriteLinks = vi.fn(
      (markdown: string, oldPath: string, newPath: string) =>
        `${markdown}<!-- ${oldPath} -> ${newPath} -->\n`,
    )
    const store = newStore({ rewriteLinks })
    const { remote } = await seed(store, 'team', { 'docs/a.md': '[b](b.md)\n', 'docs/b.md': 'b\n' })

    const { oid } = await store.move('team', 'docs/a.md', 'notes/a.md', ALICE)

    expect(rewriteLinks).toHaveBeenCalledTimes(1)
    expect(rewriteLinks).toHaveBeenCalledWith(
      '[b](b.md)\n',
      'docs/a.md',
      'notes/a.md',
      undefined,
      'team',
    )
    expect(oid).toBe(await refOid(remote, MAIN))
    expect(await catFile(remote, MAIN, 'notes/a.md')).toBe(
      '[b](b.md)\n<!-- docs/a.md -> notes/a.md -->\n',
    )
    await expect(store.readFile('team', 'docs/a.md')).rejects.toMatchObject({ code: 'not_found' })
    expect(await identities(remote, oid)).toBe(ALICE_BY_HOTSAUCE)
  })

  it('moves a folder, rewriting every markdown file in it', async () => {
    const rewriteLinks = vi.fn((markdown: string) => markdown)
    const store = newStore({ rewriteLinks })
    await seed(store, 'team', {
      'docs/a.md': 'a\n',
      'docs/sub/b.md': 'b\n',
      'docs/img.png': 'png',
    })

    await store.move('team', 'docs', 'archive/docs', ALICE)

    const folder = { from: 'docs', to: 'archive/docs' }
    expect(rewriteLinks.mock.calls.map((c) => c.slice(1))).toEqual([
      ['docs/a.md', 'archive/docs/a.md', folder, 'team'],
      ['docs/sub/b.md', 'archive/docs/sub/b.md', folder, 'team'],
    ])
    expect((await store.listAll('team')).map((e) => e.path)).toEqual([
      'archive/docs/a.md',
      'archive/docs/img.png',
      'archive/docs/sub/b.md',
    ])
  })

  it('keeps links between files of a moved folder, and fixes links out of it', async () => {
    const store = newStore({ rewriteLinks: rewriteLinksForMove })
    const plan =
      '# Plan\n\nSee [spec](spec.md), ![diagram](img/diagram.png) and [the readme](../../README.md).\n'
    const { remote } = await seed(store, 'team', {
      'README.md': '# Team\n',
      'docs/projects/plan.md': plan,
      'docs/projects/spec.md': '# Spec\n\nBack to [plan](plan.md).\n',
      'docs/projects/img/diagram.png': 'png',
    })

    await store.move('team', 'docs/projects', 'docs/archive/projects', ALICE)

    const moved = await catFile(remote, MAIN, 'docs/archive/projects/plan.md')
    expect(moved).toBe(plan.replace('../../README.md', '../../../README.md'))
    expect(await catFile(remote, MAIN, 'docs/archive/projects/spec.md')).toBe(
      '# Spec\n\nBack to [plan](plan.md).\n',
    )
    const files = new Set((await store.listAll('team')).map((e) => e.path))
    for (const link of extractLinks(moved)) {
      expect(files, link.href).toContain(
        resolveRelative('docs/archive/projects/plan.md', link.href),
      )
    }
  })

  it("commits extra changes computed at the move's base in the same commit", async () => {
    const store = newStore()
    const { remote, outside } = await seed(store, 'team', {
      'docs/a.md': '[b](b.md)\n',
      'docs/b.md': 'b\n',
    })
    // Lands after our clone, so the extra changes must be computed after catching up.
    await outside.push({ 'docs/a.md': 'See [b](b.md)\n' })
    const seen: string[] = []

    const { oid } = await store.move(
      'team',
      'docs/b.md',
      'docs/archive/b.md',
      ALICE,
      async (head) => {
        const a = await store.readFile('team', 'docs/a.md', head)
        seen.push(a.content)
        return [{ path: 'docs/a.md', content: a.content.replace('b.md', 'archive/b.md') }]
      },
    )

    expect(seen).toEqual(['See [b](b.md)\n'])
    expect(await catFile(remote, MAIN, 'docs/a.md')).toBe('See [b](archive/b.md)\n')
    expect(await catFile(remote, MAIN, 'docs/archive/b.md')).toBe('b\n')
    expect(oid).toBe(await refOid(remote, MAIN))
    // seed, the outside push, and one commit for the move with its extra change
    expect(await commitCount(remote)).toBe(3)
  })

  it('refuses extra changes to the moved paths', async () => {
    const store = newStore()
    await seed(store, 'team', { 'docs/a.md': 'a\n' })
    await expect(
      store.move('team', 'docs/a.md', 'docs/b.md', ALICE, async () => [
        { path: 'docs/b.md', content: 'sneaky\n' },
      ]),
    ).rejects.toMatchObject({ code: 'bad_request' })
    expect((await store.readFile('team', 'docs/a.md')).content).toBe('a\n')
  })

  it('refuses a missing source, an existing target, and moving a folder into itself', async () => {
    const store = newStore()
    await seed(store, 'team', { 'docs/a.md': 'a\n', 'docs/b.md': 'b\n' })
    await expect(store.move('team', 'docs/x.md', 'docs/y.md', ALICE)).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(store.move('team', 'docs/a.md', 'docs/b.md', ALICE)).rejects.toMatchObject({
      code: 'conflict',
    })
    await expect(store.move('team', 'docs', 'docs/inner', ALICE)).rejects.toMatchObject({
      code: 'bad_request',
    })
  })

  it('log --follow tracks a file across a move and reads the Hotsauce-Label trailer', async () => {
    const store = newStore()
    await seed(store, 'team', { 'docs/draft.md': 'v1\nsome more text\n' })
    await store.commit('team', {
      ...edit('docs/draft.md', 'v2\nsome more text\n'),
      message: formatCommitMessage({
        app: 'docs',
        verb: 'edit',
        title: 'Draft',
        label: 'First cut',
      }),
    })
    await store.move('team', 'docs/draft.md', 'docs/final.md', ALICE)
    await store.commit('team', edit('docs/final.md', 'v3\nsome more text\n', 'docs: edit "Final"'))
    await store.commit('team', edit('docs/other.md', 'unrelated\n'))

    const history = await store.log('team', { path: 'docs/final.md' })

    expect(history.map((c) => c.message)).toEqual([
      'docs: edit "Final"',
      'hotsauce: move "docs/draft.md" to "docs/final.md"',
      'docs: edit "Draft"',
      'seed',
    ])
    expect(history[2]?.label).toBe('First cut')
    expect(history[0]).not.toHaveProperty('label')
    expect(history[0]?.author).toEqual(ALICE)
    expect(await store.log('team', { path: 'docs/final.md', limit: 2 })).toHaveLength(2)
  })

  it('moves across spaces: adds to the target, then removes from the source', async () => {
    const store = newStore()
    const personal = await seed(store, 'alice', { 'docs/idea.md': 'idea\n', 'docs/keep.md': 'k\n' })
    const team = await seed(store, 'team', { 'README.md': 'team\n' })

    const result = await store.moveAcrossSpaces(
      { space: 'alice', path: 'docs/idea.md' },
      { space: 'team', path: 'docs/shared/idea.md' },
      ALICE,
    )

    expect(result.addedOid).toBe(await refOid(team.remote, MAIN))
    expect(result.removedOid).toBe(await refOid(personal.remote, MAIN))
    expect(await catFile(team.remote, MAIN, 'docs/shared/idea.md')).toBe('idea\n')
    await expect(store.readFile('alice', 'docs/idea.md')).rejects.toMatchObject({
      code: 'not_found',
    })
    expect(await identities(team.remote, MAIN)).toBe(ALICE_BY_HOTSAUCE)
    expect(await identities(personal.remote, MAIN)).toBe(ALICE_BY_HOTSAUCE)

    await expect(
      store.moveAcrossSpaces(
        { space: 'alice', path: 'docs/keep.md' },
        { space: 'team', path: 'README.md' },
        ALICE,
      ),
    ).rejects.toMatchObject({ code: 'conflict' })
    expect((await store.readFile('alice', 'docs/keep.md')).content).toBe('k\n')
  })

  it('moves a binary file across spaces byte for byte', async () => {
    const store = newStore()
    await seed(store, 'alice', { 'README.md': 'alice\n' })
    await seed(store, 'team', { 'README.md': 'team\n' })
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0a, 0x0d, 0x80])
    await store.commit('alice', edit('assets/pixel.png', bytes))

    await store.moveAcrossSpaces(
      { space: 'alice', path: 'assets/pixel.png' },
      { space: 'team', path: 'assets/pixel.png' },
      ALICE,
    )

    const shared = await store.readBlob('team', 'assets/pixel.png')
    expect(Buffer.compare(shared.content, Buffer.from(bytes))).toBe(0)
  })

  it('keeps the source when a save lands while it is being moved across spaces', async () => {
    let armed = false
    const store: GitStore = newStore({
      // The save lands after the file was read and added to team, before it is removed.
      beforePush: async (space) => {
        if (space !== 'team' || !armed) return
        armed = false
        await store.commit('alice', edit('docs/idea.md', 'idea, edited\n'))
      },
    })
    const personal = await seed(store, 'alice', { 'docs/idea.md': 'idea\n' })
    const team = await seed(store, 'team', { 'README.md': 'team\n' })
    armed = true

    await expect(
      store.moveAcrossSpaces(
        { space: 'alice', path: 'docs/idea.md' },
        { space: 'team', path: 'docs/shared/idea.md' },
        ALICE,
      ),
    ).rejects.toMatchObject({ code: 'conflict' })

    expect(await catFile(team.remote, MAIN, 'docs/shared/idea.md')).toBe('idea\n')
    expect(await catFile(personal.remote, MAIN, 'docs/idea.md')).toBe('idea, edited\n')
    expect((await store.readFile('alice', 'docs/idea.md')).content).toBe('idea, edited\n')
  })
})

describe('GitStore: saves to a path that has gone', () => {
  it('refuses a save based on a version whose file was moved or deleted, and recreates nothing', async () => {
    const store = newStore()
    await seed(store, 'team', { 'docs/a.md': 'a\n', 'docs/b.md': 'b\n' })
    const a = await store.readFile('team', 'docs/a.md')
    const b = await store.readFile('team', 'docs/b.md')
    await store.move('team', 'docs/a.md', 'docs/moved.md', ALICE)
    await store.commit('team', edit('docs/b.md', null))

    for (const [path, blobOid] of [
      ['docs/a.md', a.blobOid],
      ['docs/b.md', b.blobOid],
    ] as const) {
      await expect(
        store.commit('team', { ...edit(path, 'late edit\n'), base: { path, blobOid } }),
      ).rejects.toMatchObject({ code: 'not_found' })
    }
    expect((await store.listAll('team')).map((e) => e.path).sort()).toEqual(['docs/moved.md'])
  })

  it('still lets a conflict be resolved after main deleted its file, bringing it back', async () => {
    const store = newStore()
    const path = 'docs/a.md'
    const { outside } = await seed(store, 'team', { [path]: 'one\ntwo\n' })
    const base = await store.readFile('team', path)
    await outside.push({ [path]: 'one (outside)\ntwo\n' })
    const conflict = expectStatus(
      await store.commit('team', {
        ...edit(path, 'one (alice)\ntwo\n'),
        base: { path, blobOid: base.blobOid },
      }),
      'conflict',
    )
    await store.commit('team', edit(path, null))

    expectStatus(
      await store.resolveConflict('team', conflict.conflictRef, { content: 'kept\n' }, ALICE),
      'committed',
    )
    expect((await store.readFile('team', path)).content).toBe('kept\n')
    expect(await store.listConflicts('team')).toEqual([])
  })
})

describe('GitStore: crash recovery', () => {
  it('clears lock files a killed git left behind, so the clone takes saves again', async () => {
    const store = newStore()
    await seed(store, 'team', { 'docs/a.md': 'a\n' })
    const gitDir = join(root, 'data', 'repos', 'team', '.git')
    await writeFile(join(gitDir, 'index.lock'), '')
    await writeFile(join(gitDir, 'refs', 'heads', 'main.lock'), '')
    await expect(store.commit('team', edit('docs/a.md', 'stuck\n'))).rejects.toThrow()

    await store.recoverClones()
    expect(existsSync(join(gitDir, 'index.lock'))).toBe(false)
    expect(existsSync(join(gitDir, 'refs', 'heads', 'main.lock'))).toBe(false)
    expectStatus(await store.commit('team', edit('docs/a.md', 'saved\n')), 'committed')
    expect((await store.readFile('team', 'docs/a.md')).content).toBe('saved\n')
  })

  it('drain waits for queued writes', async () => {
    const store = newStore()
    await seed(store, 'team', { 'docs/a.md': 'a\n' })
    let done = false
    const write = store.commit('team', edit('docs/a.md', 'b\n')).then(() => {
      done = true
    })
    await store.drain()
    expect(done).toBe(true)
    await write
  })
})

describe('GitStore: safety', () => {
  it('in a clone missing a folder’s tree, refuses a save before writing anything', async () => {
    const store = newStore()
    await seed(store, 'team', { 'docs/a.md': 'a\n' })
    await store.commit('team', edit('docs/b.md', 'b\n'))
    // The clone's own commit wrote HEAD's docs/ tree as a loose object: lose it.
    const clone = join(root, 'data', 'repos', 'team')
    const tree = (await runGit(clone, ['rev-parse', 'HEAD:docs'])).trim()
    await rm(join(clone, '.git', 'objects', tree.slice(0, 2), tree.slice(2)))
    const head = await store.headOid('team')
    const index = await runGit(clone, ['ls-files', '--stage'])

    // A folder git can't read is not a folder that isn't there: neither save reads docs/ as empty.
    await expect(store.commit('team', edit('docs/a.md', 'a2\n'))).rejects.toThrow()
    await expect(
      store.commit('team', { ...edit('docs/c.md', 'c\n'), createOnly: 'rename' }),
    ).rejects.toThrow()
    expect(await store.headOid('team')).toBe(head)
    expect(await runGit(clone, ['ls-files', '--stage'])).toBe(index)
    expect(await readFile(join(clone, 'docs', 'a.md'), 'utf8')).toBe('a\n')
    expect(existsSync(join(clone, 'docs', 'c.md'))).toBe(false)
  })

  it('never follows symlinks pushed from outside: hidden, unreadable, unwritable', async () => {
    const secretDir = await makeTempDir('hotsauce-secret-')
    try {
      const secretFile = join(secretDir, 'secret.txt')
      await writeFile(secretFile, 'top secret\n')
      const store = newStore()
      const { outside } = await seed(store, 'team', { 'docs/a.md': 'a\n' })
      await outside.pushSymlinks({ 'docs/link.md': secretFile, escape: secretDir })
      await store.sync('team')

      expect((await store.listAll('team')).map((e) => e.path)).toEqual(['docs/a.md'])
      expect((await store.listTree('team')).map((e) => e.path)).toEqual(['docs'])
      expect((await store.listTree('team', 'docs')).map((e) => e.path)).toEqual(['docs/a.md'])
      await expect(store.readFile('team', 'docs/link.md')).rejects.toMatchObject({
        code: 'not_found',
      })
      await expect(store.readFile('team', 'escape/secret.txt')).rejects.toMatchObject({
        code: 'not_found',
      })

      const refused = [
        store.commit('team', edit('docs/link.md', 'pwned\n')),
        store.commit('team', edit('docs/link.md', null)),
        store.commit('team', edit('escape/secret.txt', 'pwned\n')),
        store.commit('team', edit('escape/new.txt', 'pwned\n')),
        store.commit('team', edit('escape/secret.txt', null)),
        store.move('team', 'docs/a.md', 'escape/a.md', ALICE),
        store.move('team', 'docs/link.md', 'docs/moved.md', ALICE),
      ]
      for (const attempt of refused) {
        await expect(attempt).rejects.toMatchObject({ code: 'bad_request' })
      }
      expect(await readFile(secretFile, 'utf8')).toBe('top secret\n')
      expect(existsSync(join(secretDir, 'new.txt'))).toBe(false)
      expect(existsSync(join(secretDir, 'a.md'))).toBe(false)

      // The space keeps working.
      expectStatus(await store.commit('team', edit('docs/a.md', 'a2\n')), 'committed')
    } finally {
      await removeDir(secretDir)
    }
  })

  it('validates conflict paths read back from the repo', async () => {
    const store = newStore()
    const { outside, cloneUrl } = await seed(store, 'team', { 'docs/a.md': 'a\n' })
    const forged = `refs/heads/conflicts/${ulid()}`
    await outside.pushEmptyCommit(forged, 'forged\n\nHotsauce-Conflict-Path: ../../etc/passwd')

    const fresh = newStore({}, join(root, 'data-fresh'))
    await fresh.ensureClone('team', cloneUrl)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await fresh.listConflicts('team')).toEqual([])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(forged))
    } finally {
      warn.mockRestore()
    }
    await expect(
      fresh.resolveConflict('team', forged, { content: 'x' }, ALICE),
    ).rejects.toMatchObject({
      code: 'bad_request',
    })
  })

  it('logs git’s output in full but keeps it out of error messages', async () => {
    let remote = ''
    let outside: OutsideEditor | undefined
    let pushBroken = false
    const store = newStore({
      beforePush: breaksAfterFetch(() => ({ remote, outside, broken: pushBroken })),
    })
    ;({ remote, outside } = await seed(store, 'team', { 'docs/a.md': 'a\n' }))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      pushBroken = true
      await expect(store.commit('team', edit('docs/a.md', 'a2\n'))).rejects.toMatchObject({
        code: 'push_failed',
        message: 'Could not push team to the Git host',
      })
      pushBroken = false
      await expect(store.sync('team')).rejects.toMatchObject({
        code: 'host_error',
        message: 'Could not fetch team from the Git host',
      })
      expect(logged).toHaveBeenCalledTimes(2)
      for (const [, err] of logged.mock.calls) expect(err).toBeInstanceOf(GitError)
    } finally {
      logged.mockRestore()
      await rename(`${remote}.away`, remote)
    }
  })

  it('ensureClone on an existing clone re-points origin and discards half-finished work', async () => {
    const store = newStore()
    const { cloneUrl } = await seed(store, 'team', { 'docs/a.md': 'a\n' })
    const clone = join(root, 'data', 'repos', 'team')
    await writeFile(join(clone, 'docs', 'a.md'), 'half-written')
    await writeFile(join(clone, 'stray.md'), 'stray')

    await store.ensureClone('team', cloneUrl)

    expect(await runGit(clone, ['status', '--porcelain'])).toBe('')
    expect(await readFile(join(clone, 'docs', 'a.md'), 'utf8')).toBe('a\n')
  })
})
