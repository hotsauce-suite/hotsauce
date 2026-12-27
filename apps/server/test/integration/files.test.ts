import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FILES_FOLDERS_PATH, patchFrontmatter } from '@hotsauce/format'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { CHUNK_BYTES } from '../../src/files/index.js'
import { runGit } from '../../src/git/index.js'
import { FakeLLM, LocalAudioStore, scriptedResponse } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { catFile, makeTempDir, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let config: ReturnType<typeof loadConfig>

beforeEach(async () => {
  root = await makeTempDir('hotsauce-files-')
  config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    AUDIO_STORE: 'local',
  })
  services = createServices(config, { llm: new FakeLLM(scriptedResponse) })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  await call('GET', '/api/me', { as: ALICE })
  await call('GET', '/api/me', { as: BOB })
})

afterEach(async () => {
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

interface Options {
  as?: string
  token?: string
  json?: unknown
  body?: Uint8Array
  headers?: Record<string, string>
}

async function call(method: string, url: string, opts: Options = {}): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.as) headers['x-hearth-dev-user'] = opts.as
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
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
  const res = await call(method, url, { as: ALICE, ...opts })
  const text = await res.text()
  expect(res.status, `${method} ${url} → ${text}`).toBe(opts.status ?? 200)
  return (text ? JSON.parse(text) : null) as T
}

const bare = (space: string) => join(root, 'remotes', `${space}.git`)
const lastCommit = async (space: string) =>
  (await runGit(bare(space), ['log', '-1', '--format=%an <%ae>|%s', 'main'])).trim()

/** Uploads `bytes` in chunks the way the web app does. */
async function upload(
  name: string,
  bytes: Uint8Array,
  opts: { space?: string; folder?: string; as?: string } = {},
) {
  const as = opts.as ?? ALICE
  const started = await api<{ id: string; chunkBytes: number; chunks: number }>(
    'POST',
    '/api/files/uploads',
    {
      as,
      status: 201,
      json: { space: opts.space ?? 'team', folder: opts.folder ?? '', name, size: bytes.length },
    },
  )
  for (let seq = 0; seq < started.chunks; seq++) {
    const part = bytes.slice(seq * started.chunkBytes, (seq + 1) * started.chunkBytes)
    await api('PUT', `/api/files/uploads/${started.id}/chunks/${seq}`, {
      as,
      status: 204,
      body: part,
    })
  }
  return api('POST', `/api/files/uploads/${started.id}/complete`, { as })
}

/** A one-page PDF with `text` on it. */
function pdf(text: string): Uint8Array {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((o, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(out)
}

function docx(paragraphs: string[]): Uint8Array {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('')
  return zipSync({
    'word/document.xml': strToU8(
      `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body}</w:body></w:document>`,
    ),
  })
}

describe('uploads and pointers', () => {
  it('stores the bytes, commits a pointer as the member, and reads it back', async () => {
    const bytes = new Uint8Array(CHUNK_BYTES + 1234).map((_, i) => i % 251)
    const f = await upload('big data.bin', bytes, { folder: 'Raw/2026' })
    expect(f).toMatchObject({
      name: 'big data.bin',
      folder: 'Raw/2026',
      size: bytes.length,
      mime: 'application/octet-stream',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      createdBy: ALICE,
      preview: 'none',
      url: `/files/team/${f.id}`,
    })
    expect(await lastCommit('team')).toBe(`Alice <${ALICE}>|files: upload "big data.bin"`)
    const pointer = await catFile(bare('team'), 'main', `files/${f.id}.md`)
    expect(pointer).toContain(`key: files/${f.id}\n`)
    // The bytes are in the store, never in Git.
    const stored = await readFile(new LocalAudioStore(config.DATA_DIR).pathOf(`files/${f.id}`))
    expect(Buffer.compare(stored, Buffer.from(bytes))).toBe(0)

    const seen = await api('GET', `/api/files/item/team/${f.id}`, { as: BOB })
    const res = await call('GET', seen.downloadUrl)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('attachment')
    expect(Buffer.compare(Buffer.from(await res.arrayBuffer()), Buffer.from(bytes))).toBe(0)
    const ranged = await call('GET', seen.contentUrl, { headers: { range: 'bytes=10-19' } })
    // A tampered signature is refused.
    expect((await call('GET', seen.contentUrl.replace(/sig=[^&]+/, 'sig=nope'))).status).toBe(404)
    expect(ranged.status).toBe(206)
    expect([...new Uint8Array(await ranged.arrayBuffer())]).toEqual([...bytes.slice(10, 20)])
  })

  it('refuses a chunk of the wrong size, missing chunks and someone else’s upload', async () => {
    const started = await api('POST', '/api/files/uploads', {
      status: 201,
      json: { space: 'team', name: 'a.txt', size: 10 },
    })
    await api('PUT', `/api/files/uploads/${started.id}/chunks/0`, {
      status: 400,
      body: new Uint8Array(3),
    })
    await api('POST', `/api/files/uploads/${started.id}/complete`, { status: 409 })
    await api('PUT', `/api/files/uploads/${started.id}/chunks/0`, {
      as: BOB,
      status: 404,
      body: new Uint8Array(10),
    })
    await api('POST', '/api/files/uploads', {
      status: 413,
      json: { space: 'team', name: 'huge', size: 3 * 1024 ** 3 },
    })
  })

  it('finishes once when complete is called twice at the same time, and keeps chunks on failure', async () => {
    const bytes = new TextEncoder().encode('hello twice')
    const started = await api('POST', '/api/files/uploads', {
      status: 201,
      json: { space: 'team', folder: '', name: 'twice.txt', size: bytes.length },
    })
    // Completing before the chunk arrives fails, and the upload can still be finished after.
    await api('POST', `/api/files/uploads/${started.id}/complete`, { status: 409 })
    await api('PUT', `/api/files/uploads/${started.id}/chunks/0`, { status: 204, body: bytes })
    const [a, b] = await Promise.all([
      api('POST', `/api/files/uploads/${started.id}/complete`),
      api('POST', `/api/files/uploads/${started.id}/complete`),
    ])
    expect(a.id).toBe(b.id)
    const again = await api('POST', `/api/files/uploads/${started.id}/complete`)
    expect(again.id).toBe(a.id)
    const listed = await api('GET', '/api/files?space=team')
    expect(listed.files.filter((x: { name: string }) => x.name === 'twice.txt')).toHaveLength(1)
  })

  it('handles an empty file', async () => {
    const f = await upload('empty.txt', new Uint8Array())
    expect(f.size).toBe(0)
    const res = await call('GET', f.contentUrl)
    expect(res.status).toBe(200)
    expect((await res.arrayBuffer()).byteLength).toBe(0)
  })

  it('rebuilds the same listing after the index is deleted', async () => {
    const a = await upload('one.txt', strToU8('hello one'), { folder: 'A' })
    await upload('two.txt', strToU8('hello two'))
    const before = await api('GET', '/api/files?space=team&folder=A')
    services.index.reindexSpace('team', [])
    expect((await api('GET', '/api/files?space=team&folder=A')).files).toHaveLength(0)
    await services.indexer.full('team')
    const after = await api('GET', '/api/files?space=team&folder=A')
    expect(after.files.map((f: { id: string }) => f.id)).toEqual([a.id])
    expect(after).toEqual(before)
  })
})

describe('browsing and editing', () => {
  it('lists folders first and files by name, and keeps empty folders', async () => {
    await upload('b.txt', strToU8('b'))
    await upload('a.txt', strToU8('a'))
    await upload('deep.txt', strToU8('d'), { folder: 'Contracts/2026' })
    await api('POST', '/api/files/folders', {
      status: 201,
      json: { space: 'team', folder: 'Empty' },
    })
    const top = await api('GET', '/api/files?space=team')
    expect(top.folders).toEqual(['Contracts', 'Empty'])
    expect(top.files.map((f: { name: string }) => f.name)).toEqual(['a.txt', 'b.txt'])
    const contracts = await api('GET', '/api/files?space=team&folder=Contracts')
    expect(contracts.folders).toEqual(['Contracts/2026'])
  })

  it('renames, moves, renames a folder, deletes, and shares', async () => {
    const f = await upload('draft.txt', strToU8('text'), { folder: 'Old' })
    const renamed = await api('PATCH', `/api/files/item/team/${f.id}`, {
      json: { name: 'final.md' },
    })
    expect(renamed).toMatchObject({ name: 'final.md', mime: 'text/markdown', preview: 'text' })
    expect(await lastCommit('team')).toBe(`Alice <${ALICE}>|files: rename "final.md"`)

    await api('PATCH', '/api/files/folders', {
      json: { space: 'team', from: 'Old', to: 'New/Sub' },
    })
    expect((await api('GET', `/api/files/item/team/${f.id}`)).folder).toBe('New/Sub')
    expect((await api('GET', '/api/files?space=team')).folders).toEqual(['New'])

    const shared = await api('POST', `/api/files/item/team/${f.id}/share`, { json: { on: true } })
    expect(shared.shareUrl).toMatch(/^\/files\/s\/[A-Za-z0-9_-]{16,}$/)
    const off = await api('POST', `/api/files/item/team/${f.id}/share`, { json: { on: false } })
    expect(off.shareUrl).toBeNull()

    await api('DELETE', `/api/files/item/team/${f.id}`, { status: 204 })
    await api('GET', `/api/files/item/team/${f.id}`, { status: 404 })
    const tree = await runGit(bare('team'), ['ls-tree', '-r', '--name-only', 'main'])
    expect(tree).toMatch(new RegExp(`\\.trash/.+/files/${f.id}\\.md`))
  })

  it('moves a file to a personal space only for its uploader', async () => {
    const mine = await upload('mine.txt', strToU8('x'))
    const theirs = await upload('theirs.txt', strToU8('y'), { as: BOB })
    const moved = await api('POST', `/api/files/item/team/${mine.id}/move`, {
      json: { to: 'alice' },
    })
    expect(moved.space).toBe('alice')
    await api('GET', `/api/files/item/team/${mine.id}`, { status: 404 })
    await api('POST', `/api/files/item/team/${theirs.id}/move`, {
      json: { to: 'alice' },
      status: 403,
    })
    // The bytes go with it: Alice can still open it.
    expect((await call('GET', moved.contentUrl)).status).toBe(200)
  })
})

describe('the saved folders file', () => {
  const list = () => api('GET', '/api/files?space=team')

  it('is read from git once per HEAD, and every folder change shows at once', async () => {
    await upload('a.txt', strToU8('a'), { folder: 'Kept' })
    // Missing: the first list reads git once, the next reads none.
    const first = await countGitSpawns(list)
    expect(first.result.folders).toEqual(['Kept'])
    expect(first.calls.length).toBeGreaterThan(0)
    const second = await countGitSpawns(list)
    expect(second.result).toEqual(first.result)
    expect(second.calls).toEqual([])

    await api('POST', '/api/files/folders', { status: 201, json: { space: 'team', folder: 'New' } })
    expect((await list()).folders).toEqual(['Kept', 'New'])
    expect((await countGitSpawns(list)).calls).toEqual([])

    await api('PATCH', '/api/files/folders', {
      json: { space: 'team', from: 'New', to: 'Renamed' },
    })
    expect((await list()).folders).toEqual(['Kept', 'Renamed'])

    await api('DELETE', '/api/files/folders', {
      status: 204,
      json: { space: 'team', folder: 'Renamed' },
    })
    expect((await list()).folders).toEqual(['Kept'])
    expect((await countGitSpawns(list)).calls).toEqual([])
  })

  it('shows a new folder even before the index has caught up with the commit', async () => {
    // Indexed, as the first poll leaves a new space: nothing is cached before that.
    await services.syncer.afterHeadChanged('team')
    expect((await list()).folders).toEqual([])
    expect((await countGitSpawns(list)).calls).toEqual([])
    // The index stays at the old HEAD, so only the write clearing the cache can show the folder.
    const spy = vi.spyOn(services.syncer, 'afterHeadChanged').mockResolvedValue()
    try {
      await api('POST', '/api/files/folders', {
        status: 201,
        json: { space: 'team', folder: 'Fresh' },
      })
      expect((await list()).folders).toEqual(['Fresh'])
    } finally {
      spy.mockRestore()
    }
  })

  it('that fails to read is no folders for that call only, never kept', async () => {
    await api('POST', '/api/files/folders', {
      status: 201,
      json: { space: 'team', folder: 'Empty' },
    })
    const readFile = services.git.readFile.bind(services.git)
    let failed = 0
    const spy = vi.spyOn(services.git, 'readFile').mockImplementation((space, path, ref) => {
      if (space === 'team' && path === FILES_FOLDERS_PATH && failed++ === 0) {
        return Promise.reject(new Error('git died'))
      }
      return readFile(space, path, ref)
    })
    try {
      // Unreadable is no saved folders, as it always was…
      expect((await list()).folders).toEqual([])
      // …but only for that call: the next one reads git again.
      expect((await list()).folders).toEqual(['Empty'])
      expect(failed).toBe(2)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('renaming and deleting a folder (one read for every pointer)', () => {
  /** Three files in `folder`, then the first one edited in Git directly, with no reindex. */
  async function folderWithOutsideEdit(folder: string) {
    const files = []
    for (const name of ['one.txt', 'two.txt', 'three.txt']) {
      files.push(await upload(name, strToU8(name), { folder }))
    }
    const [edited] = files
    const p = `files/${edited.id}.md`
    const before = await services.git.readFile('team', p)
    const result = await services.git.commit('team', {
      changes: [{ path: p, content: patchFrontmatter(before.content, { title: 'edited.txt' }) }],
      author: { name: 'Bob', email: BOB },
      message: 'files: rename "edited.txt"',
      trusted: true,
    })
    expect(result.status).not.toBe('conflict')
    // The index still has the old pointer: it lags Git.
    const row = services.index.listFiles({ space: 'team', kind: 'file' }).find((r) => r.path === p)
    expect(row?.blobOid).toBe(before.blobOid)
    return { files, edited }
  }

  /**
   * Spies on the git store and counts the pointer files read one by one before the folder's
   * commit (indexing after the commit reads changed files on its own).
   */
  function spyOnReads() {
    const read = vi.spyOn(services.git, 'readFile')
    const commit = vi.spyOn(services.git, 'commit')
    return {
      pointerReadsBeforeCommit() {
        const committedAt = commit.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
        const n = read.mock.calls.filter(
          ([, p], i) =>
            p.startsWith('files/') && (read.mock.invocationCallOrder[i] ?? 0) < committedAt,
        ).length
        read.mockRestore()
        commit.mockRestore()
        return n
      },
    }
  }

  it('renames a folder from Git at HEAD, keeping an edit the index hasn’t seen', async () => {
    const { files, edited } = await folderWithOutsideEdit('Batch')
    const spy = spyOnReads()
    await api('PATCH', '/api/files/folders', {
      json: { space: 'team', from: 'Batch', to: 'Moved/Here' },
    })
    expect(spy.pointerReadsBeforeCommit()).toBe(0)
    expect(await lastCommit('team')).toBe(
      `Alice <${ALICE}>|files: rename folder "Batch → Moved/Here"`,
    )
    const pointer = await catFile(bare('team'), 'main', `files/${edited.id}.md`)
    expect(pointer).toContain('title: edited.txt\n')
    expect(pointer).toContain('folder: Moved/Here\n')
    for (const f of files.slice(1)) {
      const other = await catFile(bare('team'), 'main', `files/${f.id}.md`)
      expect(other).toContain(`title: ${f.name}\n`)
      expect(other).toContain('folder: Moved/Here\n')
    }
  })

  it('deletes a folder to the trash from Git at HEAD, keeping an edit the index hasn’t seen', async () => {
    const { files, edited } = await folderWithOutsideEdit('Batch')
    const spy = spyOnReads()
    await api('DELETE', '/api/files/folders', {
      json: { space: 'team', folder: 'Batch' },
      status: 204,
    })
    expect(spy.pointerReadsBeforeCommit()).toBe(0)
    expect(await lastCommit('team')).toBe(`Alice <${ALICE}>|files: delete folder "Batch"`)
    const tree = await runGit(bare('team'), ['ls-tree', '-r', '--name-only', 'main'])
    for (const f of files) {
      expect(tree).not.toMatch(new RegExp(`^files/${f.id}\\.md$`, 'm'))
      expect(tree).toMatch(new RegExp(`^\\.trash/.+/files/${f.id}\\.md$`, 'm'))
    }
    const trashed = tree.split('\n').find((l) => l.endsWith(`/files/${edited.id}.md`)) ?? ''
    expect(await catFile(bare('team'), 'main', trashed)).toContain('title: edited.txt\n')
  })

  it('still refuses a folder holding a pointer that isn’t a Files pointer', async () => {
    const unreadable = await upload('a.txt', strToU8('a'), { folder: 'Unreadable' })
    const notFiles = await upload('b.txt', strToU8('b'), { folder: 'NotFiles' })
    await services.git.commit('team', {
      changes: [
        { path: `files/${unreadable.id}.md`, content: '---\nname: [unclosed\n---\n' },
        { path: `files/${notFiles.id}.md`, content: '---\ntitle: Just a doc\n---\n' },
      ],
      author: { name: 'Bob', email: BOB },
      message: 'break pointers',
      trusted: true,
    })
    const head = async () => (await runGit(bare('team'), ['rev-parse', 'main'])).trim()
    const before = await head()
    for (const folder of ['Unreadable', 'NotFiles']) {
      const res = await api('PATCH', '/api/files/folders', {
        json: { space: 'team', from: folder, to: 'Elsewhere' },
        status: 400,
      })
      expect(res.error.code).toBe('bad_request')
      await api('DELETE', '/api/files/folders', { json: { space: 'team', folder }, status: 400 })
    }
    expect(await head()).toBe(before)
  })

  it('reads a pointer Git at HEAD doesn’t list the old way (gone from Git: not found)', async () => {
    const kept = await upload('kept.txt', strToU8('k'), { folder: 'Gone' })
    const gone = await upload('gone.txt', strToU8('g'), { folder: 'Gone' })
    await services.git.commit('team', {
      changes: [{ path: `files/${gone.id}.md`, content: null }],
      author: { name: 'Bob', email: BOB },
      message: 'remove a pointer outside Files',
      trusted: true,
    })
    const spy = vi.spyOn(services.git, 'readFile')
    await api('PATCH', '/api/files/folders', {
      json: { space: 'team', from: 'Gone', to: 'Still' },
      status: 404,
    })
    expect(spy.mock.calls.map(([, p]) => p)).toContain(`files/${gone.id}.md`)
    spy.mockRestore()
    expect(await catFile(bare('team'), 'main', `files/${kept.id}.md`)).toContain('folder: Gone\n')
  })

  it('reads only the folder’s own pointers, never one outside it', async () => {
    const inside = [
      await upload('in1.txt', strToU8('1'), { folder: 'Mine' }),
      await upload('in2.txt', strToU8('2'), { folder: 'Mine/Sub' }),
    ]
    const outside = await upload('out.txt', strToU8('o'), { folder: 'Other' })
    const outsideOid = (await services.git.readFile('team', `files/${outside.id}.md`)).blobOid
    const head = (await runGit(bare('team'), ['rev-parse', 'main'])).trim()
    const oids = vi.spyOn(services.git, 'blobOids')
    const blobs = vi.spyOn(services.git, 'readBlobsBatch')
    const commit = vi.spyOn(services.git, 'commit')
    await api('PATCH', '/api/files/folders', { json: { space: 'team', from: 'Mine', to: 'Ours' } })
    const committedAt = commit.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    const before = <T extends { mock: { calls: unknown[][]; invocationCallOrder: number[] } }>(
      spy: T,
    ) => spy.mock.calls.filter((_, i) => (spy.mock.invocationCallOrder[i] ?? 0) < committedAt)
    const oidCalls = before(oids)
    expect(oidCalls).toHaveLength(1)
    // Pinned to the HEAD the old one-by-one reads used: the local clone's, before the commit.
    expect(oidCalls[0]?.[1]).toBe(head)
    expect([...((oidCalls[0]?.[2] ?? []) as string[])].sort()).toEqual(
      inside.map((f) => `files/${f.id}.md`).sort(),
    )
    const blobCalls = before(blobs)
    expect(blobCalls).toHaveLength(1)
    expect(blobCalls[0]?.[1] as string[]).toHaveLength(2)
    expect(blobCalls[0]?.[1] as string[]).not.toContain(outsideOid)
    oids.mockRestore()
    blobs.mockRestore()
    commit.mockRestore()
    expect(await catFile(bare('team'), 'main', `files/${outside.id}.md`)).toContain(
      'folder: Other\n',
    )
  })

  it('leaves alone a file moved out of the folder in Git that the index hasn’t seen', async () => {
    const stays = await upload('stays.txt', strToU8('s'), { folder: 'Box' })
    const left = await upload('left.txt', strToU8('l'), { folder: 'Box' })
    const p = `files/${left.id}.md`
    const { content } = await services.git.readFile('team', p)
    await services.git.commit('team', {
      changes: [{ path: p, content: patchFrontmatter(content, { folder: 'Elsewhere' }) }],
      author: { name: 'Bob', email: BOB },
      message: 'files: move "left.txt"',
      trusted: true,
    })
    // The index still has it in Box.
    const row = services.index.listFiles({ space: 'team', kind: 'file' }).find((r) => r.path === p)
    expect(row?.frontmatter?.folder).toBe('Box')
    const moved = (await services.git.readFile('team', p)).content

    await api('PATCH', '/api/files/folders', { json: { space: 'team', from: 'Box', to: 'Crate' } })
    expect(await catFile(bare('team'), 'main', p)).toBe(moved)
    expect(await catFile(bare('team'), 'main', `files/${stays.id}.md`)).toContain('folder: Crate\n')

    await api('DELETE', '/api/files/folders', {
      json: { space: 'team', folder: 'Crate' },
      status: 204,
    })
    expect(await catFile(bare('team'), 'main', p)).toBe(moved)
    const tree = await runGit(bare('team'), ['ls-tree', '-r', '--name-only', 'main'])
    expect(tree).toMatch(new RegExp(`^\\.trash/.+/files/${stays.id}\\.md$`, 'm'))
    expect(tree).not.toMatch(new RegExp(`^\\.trash/.+/files/${left.id}\\.md$`, 'm'))
  })
})

describe('personal files and share links', () => {
  it('keeps personal files private unless shared, and a link is revocable', async () => {
    const f = await upload('salary.pdf', pdf('Secret plan'), { space: 'alice' })
    await api('GET', `/api/files/item/alice/${f.id}`, { as: BOB, status: 403 })
    await api('GET', '/api/files?space=alice', { as: BOB, status: 403 })

    const shared = await api('POST', `/api/files/item/alice/${f.id}/share`, { json: { on: true } })
    const token = shared.shareToken as string
    const seen = await api('GET', `/api/files/shared/${token}`, { as: BOB })
    expect(seen).toMatchObject({ id: f.id, name: 'salary.pdf', preview: 'pdf' })
    expect(seen.space).toBeUndefined()
    const bytes = await call('GET', seen.contentUrl)
    expect(bytes.status).toBe(200)
    expect(bytes.headers.get('content-type')).toBe('application/pdf')
    expect(bytes.headers.get('x-frame-options')).toBe('SAMEORIGIN')

    // Signed out: refused.
    expect((await call('GET', `/api/files/shared/${token}`)).status).toBe(401)

    await api('POST', `/api/files/item/alice/${f.id}/share`, { json: { on: false } })
    await api('GET', `/api/files/shared/${token}`, { as: BOB, status: 404 })
  })

  it('refuses pointers written outside Files, so a revoked link can’t be rebuilt', async () => {
    const f = await upload('salary.pdf', pdf('Secret plan'), { space: 'alice' })
    const pointer = (await api('GET', `/api/spaces/alice/file?path=files/${f.id}.md`)).content
    // Bob copies the pointer into the team space through Docs; Hotsauce refuses it.
    await api('PUT', '/api/spaces/team/file', {
      as: BOB,
      status: 403,
      json: { path: `files/${f.id}.md`, content: pointer },
    })
    await api('PUT', '/api/spaces/team/file', {
      as: BOB,
      status: 403,
      json: { path: '.hearth/files/folders.json', content: '{"folders":[]}' },
    })
    await api('POST', '/api/spaces/team/move', {
      status: 403,
      json: { from: 'files', to: 'docs/files' },
    })
    await api('GET', `/api/files/item/team/${f.id}`, { as: BOB, status: 404 })
  })

  it('never renders SVG or HTML inline', async () => {
    const f = await upload('x.svg', strToU8('<svg onload="alert(1)"/>'))
    const res = await call('GET', f.contentUrl)
    expect(res.headers.get('content-type')).toBe('application/octet-stream')
    expect(res.headers.get('content-disposition')).toContain('attachment')
  })
})

describe('text, search, Ask and MCP', () => {
  it('pulls text from a PDF and a Word file and finds it in search', async () => {
    const p = await upload('NDA.pdf', pdf('Mutual nondisclosure with Zebrafish Labs'))
    const d = await upload('Plan.docx', docx(['Quarterly okapi roadmap', 'Second line']))
    expect(p.textStatus).toBe('extracted')
    expect(d.textStatus).toBe('extracted')
    expect((await api('GET', `/api/files/item/team/${d.id}?text=1`)).text).toBe(
      'Quarterly okapi roadmap\nSecond line',
    )
    const hits = await api('GET', '/api/search?q=zebrafish')
    expect(JSON.stringify(hits)).toContain(`files/${p.id}.md`)
    const listed = await api('GET', '/api/files?space=team&q=okapi')
    expect(listed.files.map((f: { id: string }) => f.id)).toEqual([d.id])
  })

  it('marks a broken PDF failed but still stores it', async () => {
    const f = await upload('broken.pdf', strToU8('%PDF-1.4 not really'))
    expect(f.textStatus).toBe('failed')
  })

  it('exposes files over MCP', async () => {
    const f = await upload('Deck.docx', docx(['Narwhal pricing']), { folder: 'Sales' })
    const transport = new StreamableHTTPClientTransport(new URL('http://hearth.test/mcp'), {
      requestInit: { headers: { 'x-hearth-dev-user': ALICE } },
      fetch: async (input, init) => app.request(new Request(input, init)),
    })
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(transport)
    const tool = async (name: string, args: Record<string, unknown>) => {
      const r = (await client.callTool({ name, arguments: args })) as CallToolResult
      const first = r.content[0]
      return { isError: r.isError === true, text: first?.type === 'text' ? first.text : '' }
    }
    const listed = JSON.parse((await tool('list_drive_files', { folder: 'Sales' })).text)
    expect(listed.files[0]).toMatchObject({ id: f.id, name: 'Deck.docx', hasText: true })
    const got = JSON.parse((await tool('get_drive_file', { space: 'team', id: f.id })).text)
    expect(got.text).toBe('Narwhal pricing')
    const search = JSON.parse((await tool('search', { query: 'narwhal', kind: 'file' })).text)
    expect(search[0].path).toBe(`files/${f.id}.md`)
    // Bob's personal space stays closed to Alice's agent.
    const bobs = await upload('b.txt', strToU8('b'), { space: 'bob', as: BOB })
    expect((await tool('get_drive_file', { space: 'bob', id: bobs.id })).isError).toBe(true)
  })
})

describe('PDF tools (docs/PLAN-pdf-tools.md)', () => {
  it('hands a PDF’s bytes to someone who can see it, and nothing else', async () => {
    const bytes = pdf('Scan me')
    const f = await upload('scan.pdf', bytes, { space: 'alice' })
    const res = await call('GET', `/api/files/item/alice/${f.id}/pdf`, { as: ALICE })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes)

    await api('GET', `/api/files/item/alice/${f.id}/pdf`, { as: BOB, status: 403 })
    const text = await upload('notes.txt', new TextEncoder().encode('hello'))
    await api('GET', `/api/files/item/team/${text.id}/pdf`, { status: 400 })
    await api('GET', '/api/files/item/team/01JC4BRD000000000000000099/pdf', { status: 404 })
  })
})
