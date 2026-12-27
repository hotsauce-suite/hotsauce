import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ulid } from 'ulid'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { HotsauceError } from '../../src/errors.js'
import { MIN_FREE_BYTES } from '../../src/files/helpers.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

// Importing from Google Drive into Files downloads each file in turn, then stores every one that
// arrived as one commit: the disk checked once for them all, each object put, one commit of all
// pointers. Google is faked (the download is stubbed); the git host is real.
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

/** What the fake Drive serves: `drive-<n>` is a small text file, `broken-<n>` fails to download. */
function fakeDownload(_p: unknown, opts: { fileId: string }) {
  if (opts.fileId.startsWith('broken-')) {
    return Promise.reject(new HotsauceError('bad_request', `${opts.fileId} couldn’t be downloaded`))
  }
  const text = `Notes from ${opts.fileId}\n`
  const bytes = new TextEncoder().encode(text)
  return Promise.resolve({
    name: `${opts.fileId}.txt`,
    mime: 'text/plain',
    bytes,
    size: bytes.length,
  })
}

describe.each(hostCases)('importing from Google Drive makes one commit: $name', (host) => {
  let root: string
  let services: Services
  let app: ReturnType<typeof createApp>
  let email: string
  let space: string
  let free: number

  beforeEach(async () => {
    root = await makeTempDir('hotsauce-drive-import-')
    const config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      DATA_DIR: join(root, 'data'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
      AUDIO_STORE: 'local',
      ...host.env(root),
    })
    free = Number.POSITIVE_INFINITY
    services = createServices(config, { diskFreeBytes: async () => free })
    app = createApp(services)
    space = `d${runId}${counter++}`
    email = `${space}@example.test`
    expect((await call('GET', '/api/me')).status).toBe(200)
    // biome-ignore lint/suspicious/noExplicitAny: the stub answers the parts of a download used here
    vi.spyOn(services.googleDrive, 'download').mockImplementation(fakeDownload as any)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    if (host.name !== 'local') await services.host.deleteRepo(space).catch(() => {})
    services.index.close()
    services.dictation.store.close()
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
  const importFiles = async (fileIds: string[]): Promise<{ status: number; body: any }> => {
    const res = await call('POST', '/api/google-drive/import', { fileIds, space, folder: 'Drive' })
    return { status: res.status, body: await res.json() }
  }
  const pointers = async () =>
    (await services.git.listAll(space))
      .filter((e) => e.path.startsWith('files/'))
      .map((e) => e.path)
  const objects = async () =>
    readdir(join(root, 'data', 'kept-audio', 'files')).catch(() => [] as string[])

  it('stores 10 files with one commit and one push, listing a failed download in errors', async () => {
    const ids = [
      ...Array.from({ length: 5 }, (_, i) => `drive-${i}`),
      'broken-1',
      ...Array.from({ length: 5 }, (_, i) => `drive-${i + 5}`),
    ]
    const before = await services.git.headOid(space)
    const { result, calls } = await countGitSpawns(() => importFiles(ids))
    expect(result.status).toBe(200)
    expect(result.body.files).toHaveLength(10)
    expect(result.body.files.map((f: { name: string }) => f.name)).toEqual(
      ids.filter((id) => id.startsWith('drive-')).map((id) => `${id}.txt`),
    )
    expect(result.body.files.every((f: { folder: string }) => f.folder === 'Drive')).toBe(true)
    expect(result.body.errors).toEqual([
      { fileId: 'broken-1', message: 'broken-1 couldn’t be downloaded' },
    ])
    expect(
      calls.filter((c) => c.startsWith('commit')),
      calls.join('\n'),
    ).toHaveLength(1)
    expect(
      calls.filter((c) => c.startsWith('push')),
      calls.join('\n'),
    ).toHaveLength(1)
    expect(calls.length, calls.join('\n')).toBeLessThanOrEqual(25)
    const log = await services.git.log(space, { limit: 2 })
    expect(log[1]?.oid).toBe(before)
    expect(log[0]?.message).toContain('files: upload "10 files"')
    expect(await pointers()).toHaveLength(10)
    expect(await objects()).toHaveLength(10)
    // Each pointer carries its file's text, as an upload's does.
    const texts = await Promise.all(
      (await pointers()).map(async (p) => (await services.git.readFile(space, p)).content),
    )
    expect(texts.filter((t) => t.includes('Notes from drive-0'))).toHaveLength(1)
  })

  it('refuses the whole import when the disk has no room for all of it', async () => {
    // Room for one of the files (three copies with the local store), not for three.
    free = MIN_FREE_BYTES + 3 * 30
    const before = await services.git.headOid(space)
    const { status, body } = await importFiles(['drive-1', 'drive-2', 'drive-3'])
    expect(status).toBe(409)
    expect(JSON.stringify(body)).toContain('disk is too full')
    expect(await services.git.headOid(space)).toBe(before)
    expect(await pointers()).toEqual([])
    expect(await objects()).toEqual([])
    // The disk is checked before each file is set aside, so a full disk stops the import at the
    // file that doesn't fit rather than after every file is on the volume.
    expect(services.googleDrive.download).toHaveBeenCalledTimes(2)
  })

  it('counts the files already set aside once when checking the disk', async () => {
    // Each file is 19 bytes. Three copies of all three need 171 bytes of room; the two set aside
    // before the last check have already taken 38 of them out of the free space.
    const start = MIN_FREE_BYTES + 3 * 57
    let written = 0
    let last = 0
    free = start
    vi.mocked(services.googleDrive.download).mockImplementation((async (
      p: unknown,
      o: { fileId: string },
    ) => {
      written += last
      free = start - written
      const file = await fakeDownload(p, o)
      last = file.size
      return file
      // biome-ignore lint/suspicious/noExplicitAny: the stub answers the parts of a download used here
    }) as any)
    const { status, body } = await importFiles(['drive-1', 'drive-2', 'drive-3'])
    expect(status).toBe(200)
    expect(body.files).toHaveLength(3)
  })

  it('removes only the objects it put when the commit fails', async () => {
    const kept = await importFiles(['drive-0'])
    expect(kept.status).toBe(200)
    const objectsBefore = await objects()
    const pointersBefore = await pointers()
    const head = await services.git.headOid(space)
    expect(objectsBefore).toHaveLength(1)

    vi.spyOn(services.git, 'commit').mockRejectedValueOnce(new Error('push refused'))
    const failed = await importFiles(['drive-1', 'drive-2', 'drive-3'])
    expect(failed.status).toBe(500)
    expect(await objects()).toEqual(objectsBefore)
    expect(await pointers()).toEqual(pointersBefore)
    expect(await services.git.headOid(space)).toBe(head)
  })

  it('answers every file failing with the first error, storing nothing', async () => {
    const { status } = await importFiles(['broken-1', 'broken-2'])
    expect(status).toBe(400)
    expect(await objects()).toEqual([])
  })
})
