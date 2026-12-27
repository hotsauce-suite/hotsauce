import { chmod, rm, symlink, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../../src/config.js'
import { runGit } from '../../src/git/index.js'
import { isIndexable } from '../../src/index/index.js'
import { createServices, type Services } from '../../src/services.js'
import {
  attachWebSocket,
  Broadcaster,
  type ClientSocket,
  Poller,
  type SyncEvent,
  Syncer,
  type SyncGit,
  WS_UNAUTHORIZED,
} from '../../src/sync/index.js'
import { ALICE, makeTempDir, OutsideEditor, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

const BOB = { name: 'Bob', email: 'bob@example.test' }

let root: string
let services: Services
let broadcaster: Broadcaster
let syncer: Syncer

beforeEach(async () => {
  root = await makeTempDir('hotsauce-sync-')
  services = createServices(
    loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      HOST_KIND: 'local',
      DATA_DIR: join(root, 'data'),
      LOCAL_HOST_DIR: join(root, 'remotes'),
    }),
  )
  broadcaster = new Broadcaster({
    auth: services.auth,
    spaces: services.spaces,
    publicUrl: 'http://localhost:3000',
    authTimeoutMs: 100,
    heartbeatMs: 20,
  })
  syncer = new Syncer({ ...services, broadcaster })
  await services.spaces.ensureTeamSpace()
  await syncer.afterHeadChanged('team')
})

afterEach(async () => {
  broadcaster.stop()
  services.index.close()
  await removeDir(root)
})

/** Stands in for a WebSocket; records what the broadcaster does to it. */
class FakeSocket implements ClientSocket {
  readonly messages: Array<SyncEvent | { type: 'ready' }> = []
  closed: { code: number; reason: string } | null = null
  pings = 0
  terminated = false
  send(data: string): void {
    this.messages.push(JSON.parse(data))
  }
  close(code: number, reason: string): void {
    this.closed = { code, reason }
  }
  ping(): void {
    this.pings++
  }
  terminate(): void {
    this.terminated = true
  }
}

async function connect(devUser: string) {
  const socket = new FakeSocket()
  const connection = broadcaster.connect(socket)
  connection.receive(JSON.stringify({ type: 'auth', devUser }))
  await vi.waitFor(() => expect(socket.messages).toEqual([{ type: 'ready' }]))
  return { socket, connection }
}

async function outside(space: string): Promise<OutsideEditor> {
  const { cloneUrl } = await services.host.ensureRepo(space)
  return OutsideEditor.clone(cloneUrl, join(root, `outside-${space}`))
}

describe('Syncer', () => {
  it('indexes an outside push and broadcasts changed to a connected client', async () => {
    const { socket } = await connect(ALICE.email)
    const editor = await outside('team')
    const pushed = await editor.push({ 'docs/from-outside.md': '# From outside\n\nHello.\n' })

    await syncer.syncSpace('team')

    expect(services.index.getFile('team', 'docs/from-outside.md')?.title).toBe('From outside')
    expect(services.index.getSyncState('team')?.headOid).toBe(pushed)
    expect(socket.messages.slice(1)).toEqual([
      {
        type: 'changed',
        space: 'team',
        headOid: pushed,
        paths: ['docs/from-outside.md'],
        kinds: { 'docs/from-outside.md': 'A' },
      },
    ])

    // Nothing new: no event.
    await syncer.syncSpace('team')
    expect(socket.messages).toHaveLength(2)
  })

  it('says which changed paths were added, modified or deleted, so clients skip folder reloads for edits', async () => {
    const editor = await outside('team')
    await editor.push({ 'docs/keep.md': '# Keep\n', 'docs/old.md': '# Old\n' })
    await syncer.syncSpace('team')
    const { socket } = await connect(ALICE.email)

    const pushed = await editor.push({
      'docs/keep.md': '# Keep\n\nEdited.\n',
      'docs/old.md': null,
      'docs/new/fresh.md': '# Fresh\n',
    })
    await syncer.syncSpace('team')

    const event = socket.messages[1] as Extract<SyncEvent, { type: 'changed' }>
    expect(event.headOid).toBe(pushed)
    expect([...event.paths].sort()).toEqual(['docs/keep.md', 'docs/new/fresh.md', 'docs/old.md'])
    expect(event.kinds).toEqual({
      'docs/keep.md': 'M',
      'docs/old.md': 'D',
      'docs/new/fresh.md': 'A',
    })
  })

  it('removes deleted files from the index', async () => {
    const editor = await outside('team')
    await editor.push({ 'docs/brief.md': '# Brief\n' })
    await syncer.syncSpace('team')
    await editor.push({ 'docs/brief.md': null })
    await syncer.syncSpace('team')
    expect(services.index.getFile('team', 'docs/brief.md')).toBeNull()
  })

  it('indexes a big outside push: adds, changes and removes every file, skipping the rest', async () => {
    const editor = await outside('team')
    const first: Record<string, string> = {}
    for (let i = 0; i < 40; i++) first[`docs/bulk/doc-${i}.md`] = `# Bulk ${i}\n\nFirst.\n`
    await editor.push(first)
    await syncer.syncSpace('team')
    expect(services.index.listFiles({ space: 'team', prefix: 'docs/bulk/' })).toHaveLength(40)

    // Every kind of change at once, read together in batches.
    const second: Record<string, string | null> = {}
    for (let i = 0; i < 40; i++) {
      if (i % 4 === 0) second[`docs/bulk/doc-${i}.md`] = null
      else if (i % 4 === 1) second[`docs/bulk/doc-${i}.md`] = `# Bulk ${i} — revised ✓\n`
    }
    for (let i = 0; i < 10; i++) second[`docs/bulk/new-${i}.md`] = `# New ${i}\n`
    second['assets/picture.png'] = 'not markdown'
    await editor.push(second)
    await editor.pushSymlinks({ 'docs/bulk/link.md': '/etc/hostname' })

    await syncer.syncSpace('team')

    const rows = services.index.listFiles({ space: 'team', prefix: 'docs/bulk/' })
    expect(rows).toHaveLength(40 - 10 + 10)
    expect(services.index.getFile('team', 'docs/bulk/doc-0.md')).toBeNull()
    expect(services.index.getFile('team', 'docs/bulk/doc-37.md')?.title).toBe('Bulk 37 — revised ✓')
    expect(services.index.getFile('team', 'docs/bulk/doc-38.md')?.title).toBe('Bulk 38')
    expect(services.index.getFile('team', 'docs/bulk/new-9.md')?.title).toBe('New 9')
    expect(services.index.getFile('team', 'docs/bulk/link.md')).toBeNull()
    expect(services.index.getFile('team', 'assets/picture.png')).toBeNull()
    const oids = new Map((await services.git.listAll('team')).map((e) => [e.path, e.oid]))
    for (const row of rows) expect(row.blobOid).toBe(oids.get(row.path))
    expect(services.index.getSyncState('team')?.headOid).toBe(await services.git.headOid('team'))
  })

  it('indexes outside pushes that a Hotsauce commit fast-forwarded over', async () => {
    const editor = await outside('team')
    await editor.push({ 'docs/outside.md': '# Outside\n' })
    // commit() catches up with origin first, so a later sync sees nothing new.
    await services.git.commit('team', {
      changes: [{ path: 'docs/mine.md', content: '# Mine\n' }],
      author: ALICE,
      message: 'docs: create "Mine"',
    })

    await syncer.afterHeadChanged('team')

    expect(services.index.getFile('team', 'docs/outside.md')?.title).toBe('Outside')
    expect(services.index.getFile('team', 'docs/mine.md')?.title).toBe('Mine')
  })

  it('announces conflicts that appear during a sync, once', async () => {
    const { socket } = await connect(ALICE.email)
    const ref = await services.git.branchConflict('team', 'docs/a.md', 'ours\n', ALICE)

    await syncer.syncSpace('team')
    await syncer.syncSpace('team')

    expect(socket.messages.slice(1)).toEqual([
      { type: 'conflict', space: 'team', path: 'docs/a.md', ref },
    ])
    expect(services.index.listConflicts('team').map((c) => c.ref)).toEqual([ref])
  })

  it('an idle poll spawns at most 4 git processes and still announces an earlier conflict', async () => {
    const { socket } = await connect(ALICE.email)
    await syncer.syncSpace('team')
    // A conflict branch made outside a poll (as a save's catch-up does) waits for the next poll.
    const ref = await services.git.branchConflict('team', 'docs/a.md', 'ours\n', ALICE)

    const run = vi.spyOn(services.git as unknown as { git: () => Promise<string> }, 'git')
    await syncer.syncSpace('team')
    const spawned = run.mock.calls.map((call) => (call as unknown[])[1] as string[])
    run.mockRestore()

    expect(spawned.length, JSON.stringify(spawned)).toBeLessThanOrEqual(4)
    expect(spawned.filter((args) => args[0] === 'fetch')).toHaveLength(1)
    expect(socket.messages.slice(1)).toEqual([
      { type: 'conflict', space: 'team', path: 'docs/a.md', ref },
    ])
  })

  it("a save's sync reads HEAD once and diffs without checking each commit first", async () => {
    await services.git.commit('team', {
      changes: [{ path: 'docs/saved.md', content: '# Saved\n' }],
      author: ALICE,
      message: 'docs: create "Saved"',
    })
    const head = await services.git.headOid('team')

    const { calls } = await countGitSpawns(() => syncer.afterHeadChanged('team'))

    // HEAD, the diff from the sync point, and reading the one changed file.
    expect(calls, calls.join('\n')).toHaveLength(3)
    expect(calls.filter((c) => c.startsWith('rev-parse'))).toEqual([
      'rev-parse --verify --quiet HEAD^{commit}',
    ])
    expect(calls.filter((c) => c.startsWith('diff '))).toHaveLength(1)
    expect(services.index.getSyncState('team')?.headOid).toBe(head)
    expect(services.index.getFile('team', 'docs/saved.md')?.title).toBe('Saved')
  })

  it('never moves the sync point back to the head a poll read before a save landed', async () => {
    const { socket } = await connect(ALICE.email)
    const editor = await outside('team')
    const polled = await editor.push({ 'docs/outside.md': '# Outside\n' })
    let saved = ''
    // The save lands, and its afterHeadChanged runs, between the poll's sync and its own.
    const git: SyncGit = {
      sync: async (space) => {
        const result = await services.git.sync(space)
        expect(result.headOid).toBe(polled)
        const commit = await services.git.commit(space, {
          changes: [{ path: 'docs/mine.md', content: '# Mine\n' }],
          author: ALICE,
          message: 'docs: create "Mine"',
        })
        saved = commit.status === 'committed' ? commit.oid : ''
        await racing.afterHeadChanged(space)
        return result
      },
      headOid: (space) => services.git.headOid(space),
      changedFiles: (space, from, to) => services.git.changedFiles(space, from, to),
      listAll: (space) => services.git.listAll(space),
      listConflicts: (space) => services.git.listConflicts(space),
      conflictRefsVersion: (space) => services.git.conflictRefsVersion(space),
    }
    const racing = new Syncer({ ...services, git, broadcaster })

    await racing.syncSpace('team')

    expect(saved).not.toBe('')
    expect(services.index.getSyncState('team')?.headOid).toBe(saved)
    const heads = socket.messages.flatMap((m) => (m.type === 'changed' ? [m.headOid] : []))
    expect(heads).toEqual([saved])
    expect(services.index.getFile('team', 'docs/outside.md')?.title).toBe('Outside')
  })
})

describe('Syncer: indexing a commit reads every changed file in one git process', () => {
  const clone = () => join(root, 'data', 'repos', 'team')

  /** `git ls-tree -r` at HEAD in the server's clone: indexable regular files and their blob ids. */
  async function lsTree(): Promise<Map<string, string>> {
    const head = await services.git.headOid('team')
    const out = await runGit(clone(), ['ls-tree', '-r', '-z', head])
    const files = new Map<string, string>()
    for (const line of out.split('\0')) {
      const match = /^(\d+) blob ([0-9a-f]+)\t(.*)$/s.exec(line)
      if (match?.[1] === '100644' || match?.[1] === '100755') {
        const path = match[3] ?? ''
        if (isIndexable(path)) files.set(path, match[2] ?? '')
      }
    }
    return files
  }

  /** Every index row in the team space, by path, with its blob id. */
  function indexed(): Map<string, string> {
    return new Map(
      services.index.listFiles({ space: 'team' }).map((row) => [row.path, row.blobOid ?? '']),
    )
  }

  /** Fetches the outside push into the clone, then counts the processes afterHeadChanged spawns. */
  async function indexPushed() {
    const { socket } = await connect(ALICE.email)
    await services.git.sync('team')
    const { calls } = await countGitSpawns(() => syncer.afterHeadChanged('team'))
    const events = socket.messages.filter((m) => m.type === 'changed')
    expect(events).toHaveLength(1)
    return { calls, event: events[0] as Extract<SyncEvent, { type: 'changed' }> }
  }

  it('a 5-file commit with a symlink and a delete costs 3 processes: HEAD, the diff, one batch read', async () => {
    const editor = await outside('team')
    await editor.push({ 'docs/gone.md': '# Gone\n', 'docs/edit-1.md': '# Edit one\n' })
    await syncer.syncSpace('team')
    expect(services.index.getFile('team', 'docs/gone.md')?.title).toBe('Gone')

    const pushed = await editor.pushWith(async (dir, git) => {
      await writeFile(join(dir, 'docs/edit-1.md'), '# Edit one, again\n')
      for (let i = 2; i <= 5; i++) await writeFile(join(dir, `docs/new-${i}.md`), `# New ${i}\n`)
      await symlink('/etc/hostname', join(dir, 'docs/link.md'))
      await git(['add', '--', 'docs'])
      await git(['rm', '--quiet', '--', 'docs/gone.md'])
    })

    const { calls, event } = await indexPushed()

    expect(calls, calls.join('\n')).toHaveLength(3)
    expect(calls[0]).toBe('rev-parse --verify --quiet HEAD^{commit}')
    expect(calls[1]).toMatch(/^diff /)
    expect(calls[2]).toBe('cat-file --batch')
    expect(event.headOid).toBe(pushed)
    expect([...event.paths].sort()).toEqual([
      'docs/edit-1.md',
      'docs/gone.md',
      'docs/link.md',
      'docs/new-2.md',
      'docs/new-3.md',
      'docs/new-4.md',
      'docs/new-5.md',
    ])
    expect(event.kinds).toEqual({
      'docs/edit-1.md': 'M',
      'docs/gone.md': 'D',
      'docs/link.md': 'A',
      'docs/new-2.md': 'A',
      'docs/new-3.md': 'A',
      'docs/new-4.md': 'A',
      'docs/new-5.md': 'A',
    })
    expect(services.index.getFile('team', 'docs/edit-1.md')?.title).toBe('Edit one, again')
    expect(services.index.getFile('team', 'docs/new-5.md')?.title).toBe('New 5')
    expect(services.index.getFile('team', 'docs/gone.md')).toBeNull()
    expect(services.index.getFile('team', 'docs/link.md')).toBeNull()
    expect(indexed()).toEqual(await lsTree())
    expect(services.index.getSyncState('team')?.headOid).toBe(pushed)
  })

  it('a 25-file commit reads them in one batch, without listing the whole space', async () => {
    const editor = await outside('team')
    const files: Record<string, string> = {}
    for (let i = 0; i < 25; i++) files[`docs/many/doc-${i}.md`] = `# Many ${i}\n`
    await editor.push(files)

    const { calls } = await indexPushed()

    expect(calls, calls.join('\n')).toHaveLength(3)
    expect(calls.filter((c) => c.startsWith('ls-tree'))).toEqual([])
    expect(calls.filter((c) => c === 'cat-file --batch')).toHaveLength(1)
    expect(services.index.getFile('team', 'docs/many/doc-24.md')?.title).toBe('Many 24')
    expect(indexed()).toEqual(await lsTree())
  })

  it('a rename, a chmod +x and a file replaced by a symlink', async () => {
    const editor = await outside('team')
    await editor.push({
      'docs/before.md': '# Moving\n',
      'docs/script.md': '# Script\n',
      'docs/becomes-link.md': '# Soon a link\n',
    })
    await syncer.syncSpace('team')

    await editor.pushWith(async (dir, git) => {
      await git(['mv', 'docs/before.md', 'docs/after.md'])
      await chmod(join(dir, 'docs/script.md'), 0o755)
      await git(['add', '--', 'docs/script.md'])
      await rm(join(dir, 'docs/becomes-link.md'))
      await symlink('/etc/hostname', join(dir, 'docs/becomes-link.md'))
      await git(['add', '--', 'docs/becomes-link.md'])
    })

    const { calls, event } = await indexPushed()

    expect(calls, calls.join('\n')).toHaveLength(3)
    // --no-renames: a rename is a delete and an add; a symlink in a file's place is a type change.
    expect(event.kinds).toEqual({
      'docs/before.md': 'D',
      'docs/after.md': 'A',
      'docs/script.md': 'M',
      'docs/becomes-link.md': 'T',
    })
    expect(services.index.getFile('team', 'docs/before.md')).toBeNull()
    expect(services.index.getFile('team', 'docs/after.md')?.title).toBe('Moving')
    expect(services.index.getFile('team', 'docs/script.md')?.title).toBe('Script')
    expect(services.index.getFile('team', 'docs/becomes-link.md')).toBeNull()
    expect(indexed()).toEqual(await lsTree())
  })

  it('paths with spaces, accents, CJK and quotes arrive whole', async () => {
    const names = [
      'docs/with space.md',
      'docs/naïve résumé.md',
      'docs/über/日本語 メモ.md',
      'docs/"quoted".md',
    ]
    const editor = await outside('team')
    await editor.push(Object.fromEntries(names.map((n, i) => [n, `# Odd ${i}\n`])))

    const { calls, event } = await indexPushed()

    expect(calls, calls.join('\n')).toHaveLength(3)
    expect([...event.paths].sort()).toEqual([...names].sort())
    for (const [i, n] of names.entries()) {
      expect(services.index.getFile('team', n)?.title).toBe(`Odd ${i}`)
    }
    expect(indexed()).toEqual(await lsTree())

    await editor.push({ [names[2] as string]: null })
    const second = await indexPushed()
    expect(second.event.kinds).toEqual({ [names[2] as string]: 'D' })
    expect(services.index.getFile('team', names[2] as string)).toBeNull()
  })

  it('a force-push that rewrites history still leaves the index exactly matching HEAD', async () => {
    const editor = await outside('team')
    const base = await editor.push({ 'docs/kept.md': '# Kept\n', 'docs/doomed.md': '# Doomed\n' })
    await syncer.syncSpace('team')
    await editor.push({ 'docs/kept.md': '# Kept, edited\n', 'docs/later.md': '# Later\n' })
    await syncer.syncSpace('team')
    expect(services.index.getFile('team', 'docs/later.md')?.title).toBe('Later')

    // Rewrite main from `base`: the recorded sync point is no longer an ancestor of the new HEAD.
    const git = (args: string[]) => runGit(editor.dir, args)
    await git(['reset', '--quiet', '--hard', base])
    await git(['rm', '--quiet', '--', 'docs/doomed.md'])
    await writeFile(join(editor.dir, 'docs/rewritten.md'), '# Rewritten\n')
    await git(['add', '--', 'docs/rewritten.md'])
    await git(['-c', 'user.name=O', '-c', 'user.email=o@x.test', 'commit', '-qm', 'rewrite'])
    await git(['push', '--quiet', '--force', 'origin', 'HEAD:refs/heads/main'])

    const { calls, event } = await indexPushed()

    // Still the diff from the old sync point, not a full reindex: git diff compares trees.
    expect(calls, calls.join('\n')).toHaveLength(3)
    expect(calls[1]).toMatch(/^diff /)
    expect(event.kinds).toEqual({
      'docs/kept.md': 'M',
      'docs/later.md': 'D',
      'docs/doomed.md': 'D',
      'docs/rewritten.md': 'A',
    })
    expect(services.index.getFile('team', 'docs/later.md')).toBeNull()
    expect(services.index.getFile('team', 'docs/doomed.md')).toBeNull()
    expect(services.index.getFile('team', 'docs/kept.md')?.title).toBe('Kept')
    expect(services.index.getFile('team', 'docs/rewritten.md')?.title).toBe('Rewritten')
    expect(indexed()).toEqual(await lsTree())
  })

  it('a folder replaced by a symlink to another folder drops the files it held', async () => {
    const editor = await outside('team')
    await editor.push({
      'docs/folder/a.md': '# A\n',
      'docs/folder/deep/b.md': '# B\n',
      'docs/elsewhere/c.md': '# C\n',
    })
    await syncer.syncSpace('team')
    expect(services.index.getFile('team', 'docs/folder/deep/b.md')?.title).toBe('B')

    await editor.pushWith(async (dir, git) => {
      await git(['rm', '-r', '--quiet', '--', 'docs/folder'])
      await symlink('elsewhere', join(dir, 'docs/folder'))
      await git(['add', '--', 'docs/folder'])
    })

    const { event } = await indexPushed()

    expect(event.kinds).toEqual({
      'docs/folder': 'A',
      'docs/folder/a.md': 'D',
      'docs/folder/deep/b.md': 'D',
    })
    expect(services.index.getFile('team', 'docs/folder/a.md')).toBeNull()
    expect(services.index.getFile('team', 'docs/folder/deep/b.md')).toBeNull()
    expect(services.index.getFile('team', 'docs/folder/c.md')).toBeNull()
    expect(indexed()).toEqual(await lsTree())
  })

  it('reads on its own a file the batch read answers without', async () => {
    const editor = await outside('team')
    await editor.push({ 'docs/one.md': '# One\n', 'docs/two.md': '# Two\n' })
    await services.git.sync('team')
    const batch = vi.spyOn(services.git, 'readBlobsBatch').mockResolvedValueOnce(new Map())
    const single = vi.spyOn(services.git, 'readFile')

    await syncer.afterHeadChanged('team')

    expect(batch).toHaveBeenCalledTimes(1)
    expect(single.mock.calls.map((c) => c[1]).sort()).toEqual(['docs/one.md', 'docs/two.md'])
    expect(indexed()).toEqual(await lsTree())
    batch.mockRestore()
    single.mockRestore()
  })

  it('reads on its own anything the batch read misses or that makes it throw', async () => {
    const editor = await outside('team')
    await editor.push({ 'docs/one.md': '# One\n', 'docs/two.md': '# Two\n' })
    await services.git.sync('team')
    const batch = vi
      .spyOn(services.git, 'readBlobsBatch')
      .mockRejectedValueOnce(new Error('batch exploded'))
    const single = vi.spyOn(services.git, 'readFile')

    await syncer.afterHeadChanged('team')

    expect(batch).toHaveBeenCalledTimes(1)
    expect(single.mock.calls.map((c) => c[1]).sort()).toEqual(['docs/one.md', 'docs/two.md'])
    expect(services.index.getFile('team', 'docs/two.md')?.title).toBe('Two')
    expect(indexed()).toEqual(await lsTree())
    batch.mockRestore()
    single.mockRestore()
  })
})

describe('Broadcaster', () => {
  it('closes a client that never authenticates with 4401, and sends it nothing', async () => {
    const socket = new FakeSocket()
    broadcaster.connect(socket)
    broadcaster.broadcast({ type: 'changed', space: 'team', headOid: 'x', paths: [] })
    await vi.waitFor(() => expect(socket.closed?.code).toBe(WS_UNAUTHORIZED))
    expect(socket.messages).toEqual([])
  })

  it('closes a client whose credential is bad, or outside the domain, with 4401', async () => {
    for (const message of [
      'not json',
      JSON.stringify({ type: 'auth', devUser: 'visitor@example.com' }),
      JSON.stringify({ type: 'auth', token: 'a-clerk-token-in-dev-mode' }),
      JSON.stringify({ type: 'hello' }),
    ]) {
      const socket = new FakeSocket()
      broadcaster.connect(socket).receive(message)
      await vi.waitFor(() =>
        expect(socket.closed).toEqual({ code: WS_UNAUTHORIZED, reason: 'unauthorized' }),
      )
      expect(socket.messages).toEqual([])
    }
  })

  it('sends each event only to clients that can access its space', async () => {
    await services.spaces.ensurePersonalSpace({
      userId: 'dev:alice',
      email: ALICE.email,
      name: ALICE.name,
      handle: 'alice',
      isAdmin: false,
    })
    const alice = await connect(ALICE.email)
    const bob = await connect(BOB.email)

    const personal: SyncEvent = { type: 'changed', space: 'alice', headOid: 'a', paths: ['x.md'] }
    const team: SyncEvent = { type: 'conflict', space: 'team', path: 'docs/y.md', ref: 'r' }
    broadcaster.broadcast(personal)
    broadcaster.broadcast(team)

    expect(alice.socket.messages.slice(1)).toEqual([personal, team])
    expect(bob.socket.messages.slice(1)).toEqual([team])
  })

  it('announces a new Mac app build to every signed-in client, and to no one unsigned', async () => {
    const alice = await connect(ALICE.email)
    const bob = await connect(BOB.email)
    const stranger = new FakeSocket()
    broadcaster.connect(stranger)
    broadcaster.announce({ type: 'mac-app', version: '0.80.0', build: '187' })
    const event = { type: 'mac-app', version: '0.80.0', build: '187' }
    expect(alice.socket.messages.slice(1)).toEqual([event])
    expect(bob.socket.messages.slice(1)).toEqual([event])
    expect(stranger.messages).toEqual([])
  })

  it('pings on a heartbeat and drops clients that stop answering', async () => {
    const answers = await connect(ALICE.email)
    const silent = await connect(BOB.email)
    const pong = setInterval(() => answers.connection.pong(), 5)
    try {
      broadcaster.start()
      await vi.waitFor(() => expect(silent.socket.terminated).toBe(true))
      expect(answers.socket.pings).toBeGreaterThan(0)
      expect(answers.socket.terminated).toBe(false)
      broadcaster.broadcast({ type: 'changed', space: 'team', headOid: 'h', paths: [] })
      expect(answers.socket.messages).toHaveLength(2)
      expect(silent.socket.messages).toHaveLength(1)
    } finally {
      clearInterval(pong)
    }
  })
})

describe('Poller', () => {
  it('never overlaps passes, keeps going after a failing space, and stops cleanly', async () => {
    const running = new Set<string>()
    let overlapped = false
    const synced: string[] = []
    const log: string[] = []
    const poller = new Poller({
      syncer: {
        async syncSpace(space) {
          // The same space twice at once would mean two passes overlapping.
          if (running.has(space)) overlapped = true
          running.add(space)
          await new Promise((resolve) => setTimeout(resolve, 15))
          running.delete(space)
          if (space === 'broken') throw new Error('host down')
          synced.push(space)
        },
      },
      spaces: () => ['broken', 'team'],
      intervalMs: 1,
      log: (m) => log.push(m),
    })

    poller.start()
    await vi.waitFor(() => expect(synced.length).toBeGreaterThanOrEqual(3))
    await poller.stop()
    const after = synced.length
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(synced.length).toBe(after)
    expect(overlapped).toBe(false)
    expect(log[0]).toBe('sync of broken failed: host down')
  })

  it('syncs a pass’s spaces a few at a time, so many members don’t slow every space', async () => {
    let running = 0
    let maxRunning = 0
    const synced: string[] = []
    const spaces = Array.from({ length: 20 }, (_, i) => `space-${i}`)
    const poller = new Poller({
      syncer: {
        async syncSpace(space) {
          running++
          maxRunning = Math.max(maxRunning, running)
          await new Promise((resolve) => setTimeout(resolve, 20))
          running--
          synced.push(space)
        },
      },
      spaces: () => spaces,
      intervalMs: 60_000,
      concurrency: 4,
    })
    const started = Date.now()
    await poller.pollOnce()
    expect(synced.sort()).toEqual([...spaces].sort())
    expect(maxRunning).toBe(4)
    // Five rounds of 20 ms, not twenty.
    expect(Date.now() - started).toBeLessThan(300)
  })
})

describe('/ws over a real socket', () => {
  /** An HTTP server with only /ws on it, as main.ts wires it; closed after `use`. */
  async function withServer(
    use: (wsUrl: string) => Promise<void>,
    opts: { meetings?: boolean } = {},
  ): Promise<void> {
    const app = new Hono()
    const inject = attachWebSocket(
      app,
      broadcaster,
      opts.meetings ? services.meetings.sockets : undefined,
    )
    const server = serve({ fetch: app.fetch, port: 0 })
    inject(server)
    if (!server.listening) await new Promise((resolve) => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo
    try {
      await use(`ws://127.0.0.1:${port}/ws`)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  }

  it('handshakes with a dev user, then delivers events', async () => {
    await withServer(async (wsUrl) => {
      const ws = new WebSocket(wsUrl)
      const received: unknown[] = []
      ws.addEventListener('message', (e) => received.push(JSON.parse(String(e.data))))
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve)
        ws.addEventListener('error', reject)
      })
      ws.send(JSON.stringify({ type: 'auth', devUser: ALICE.email }))
      await vi.waitFor(() => expect(received).toEqual([{ type: 'ready' }]))

      const event: SyncEvent = { type: 'changed', space: 'team', headOid: 'h', paths: ['a.md'] }
      broadcaster.broadcast(event)
      await vi.waitFor(() => expect(received).toEqual([{ type: 'ready' }, event]))
      ws.close()
    })
  })

  it('closes with 4401 when the first message is not a valid auth', async () => {
    await withServer(async (wsUrl) => {
      const ws = new WebSocket(wsUrl)
      const closed = new Promise<number>((resolve) =>
        ws.addEventListener('close', (e) => resolve(e.code)),
      )
      ws.addEventListener('open', () =>
        ws.send(JSON.stringify({ type: 'auth', devUser: 'x@example.com' })),
      )
      expect(await closed).toBe(WS_UNAUTHORIZED)
    })
  })

  it('closes with 1009 on a frame over 16 KiB, before it reaches authentication', async () => {
    const authenticate = vi.spyOn(services.auth, 'authenticate')
    await withServer(async (wsUrl) => {
      const ws = new WebSocket(wsUrl)
      const received: unknown[] = []
      ws.addEventListener('message', (e) => {
        received.push(e.data)
        ws.close()
      })
      const closed = new Promise<number>((resolve) =>
        ws.addEventListener('close', (e) => resolve(e.code)),
      )
      // A valid auth message padded to 20 KiB: it would authenticate if it were let through.
      const auth = JSON.stringify({ type: 'auth', devUser: ALICE.email, pad: 'x'.repeat(20_480) })
      ws.addEventListener('open', () => ws.send(auth))
      expect(await closed).toBe(1009)
      expect(received).toEqual([])
      expect(authenticate).not.toHaveBeenCalled()
    })
  })

  it('keeps the 16 KiB cap on /ws when meeting audio raises the server-wide frame limit', async () => {
    const authenticate = vi.spyOn(services.auth, 'authenticate')
    await withServer(
      async (wsUrl) => {
        const ws = new WebSocket(wsUrl)
        const closed = new Promise<number>((resolve) =>
          ws.addEventListener('close', (e) => resolve(e.code)),
        )
        const auth = JSON.stringify({ type: 'auth', devUser: ALICE.email, pad: 'x'.repeat(20_480) })
        ws.addEventListener('open', () => ws.send(auth))
        expect(await closed).toBe(1009)
        expect(authenticate).not.toHaveBeenCalled()
      },
      { meetings: true },
    )
  })
})
