import 'fake-indexeddb/auto'
import { HttpResponse, http } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { api } from '../api/client'
import { tasksApi } from '../api/tasks'
import { server } from '../test/mockServer'
import {
  COPY_CAP_BYTES,
  COPY_MAX_AGE_MS,
  clearServed,
  copiesAllowed,
  copyAddress,
  copySize,
  isFromDevice,
  isKept,
  keepCopy,
  keepOnly,
  pruneCopies,
  readCopy,
  setCopiesAllowed,
  setCopyOwner,
  wipeCopies,
} from './deviceCopy'
import { rememberMember } from './offlineStart'

const ADA = 'user_ada'

async function settle(): Promise<void> {
  // keepCopy runs after the answer is returned; give IndexedDB a moment.
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5))
}

function cutNetwork(): void {
  server.use(http.all('*', () => HttpResponse.error()))
}

beforeEach(async () => {
  await wipeCopies()
})

describe('what is kept (B1)', () => {
  it('keeps reads of the member’s own work and nothing else', () => {
    for (const path of [
      '/api/me',
      '/api/tasks',
      '/api/tasks/projects',
      '/api/tasks/team/t-1',
      '/api/notes',
      '/api/notes/ada/n-1',
      '/api/links',
      '/api/links/team/l-1',
      '/api/meetings',
      '/api/today',
      '/api/recents',
      '/api/stars',
      '/api/spaces/team/tree',
      '/api/spaces/ada/file',
    ])
      expect(isKept(path), path).toBe(true)
    for (const path of [
      '/api/search',
      '/api/chat/search',
      '/api/assistant',
      '/api/shares',
      '/api/tokens',
      '/api/spaces/team/history',
      '/api/spaces/team/conflicts',
      '/api/meetings/settings',
      '/api/org/settings',
      '/api/links/edition',
    ])
      expect(isKept(path), path).toBe(false)
  })

  it('drops clock values from the address and never keeps an old version', () => {
    expect(copyAddress('/api/today', { date: '2026-12-14', from: 'a', to: 'b' })).toBe(
      copyAddress('/api/today', { date: '2026-12-15', from: 'c', to: 'd' }),
    )
    expect(copyAddress('/api/tasks', { status: 'open', due_before: 'x', mine: 'true' })).toBe(
      copyAddress('/api/tasks', { status: 'open', due_before: 'y', mine: 'true' }),
    )
    // Different views stay apart: due before, due after, no project, everything open.
    const views = [
      { mine: 'true', status: 'open', due_before: 'x' },
      { mine: 'true', status: 'open', due_after: 'x' },
      { mine: 'true', status: 'open', project: '' },
      { mine: 'true', status: 'open' },
    ].map((q) => copyAddress('/api/tasks', q))
    expect(new Set(views).size).toBe(4)
    expect(copyAddress('/api/spaces/team/file', { path: 'a.md', ref: 'abc' })).toBeNull()
    expect(copyAddress('/api/search', { q: 'x' })).toBeNull()
  })
})

describe('the store', () => {
  it('answers only the member it was kept for (B2)', async () => {
    await keepCopy(ADA, '/api/notes', { notes: [1] })
    expect((await readCopy(ADA, '/api/notes'))?.body).toEqual({ notes: [1] })
    expect(await readCopy('user_bob', '/api/notes')).toBeNull()
  })

  it('drops the least recently used past the cap, and anything unused for 30 days (B5)', async () => {
    const t0 = 1_000_000
    await keepCopy(ADA, '/api/notes', { a: 'x'.repeat(100) }, t0)
    await keepCopy(ADA, '/api/tasks', { a: 'x'.repeat(100) }, t0 + 1)
    await keepCopy(ADA, '/api/links', { a: 'x'.repeat(100) }, t0 + 2)
    await readCopy(ADA, '/api/notes', t0 + 3)
    await pruneCopies(t0 + 4, 250)
    expect(await readCopy(ADA, '/api/tasks', t0 + 5)).toBeNull()
    expect(await readCopy(ADA, '/api/notes', t0 + 5)).not.toBeNull()
    await pruneCopies(t0 + 10 + COPY_MAX_AGE_MS + 1_000_000, COPY_CAP_BYTES)
    expect((await copySize()).items).toBe(0)
  })

  it('wipes everything, and keeps only the member who signed in (B6)', async () => {
    await keepCopy(ADA, '/api/notes', { n: 1 })
    await keepCopy('user_bob', '/api/notes', { n: 2 })
    await keepOnly(ADA)
    expect(await readCopy('user_bob', '/api/notes')).toBeNull()
    expect(await readCopy(ADA, '/api/notes')).not.toBeNull()
    await wipeCopies()
    expect((await copySize()).items).toBe(0)
  })

  it('the organization switch stops keeping and wipes (B10)', async () => {
    await keepCopy(ADA, '/api/notes', { n: 1 })
    setCopiesAllowed(false)
    expect(copiesAllowed()).toBe(false)
    await settle()
    expect((await copySize()).items).toBe(0)
    await keepCopy(ADA, '/api/notes', { n: 1 })
    expect((await copySize()).items).toBe(0)
    setCopiesAllowed(true)
    await keepCopy(ADA, '/api/notes', { n: 1 })
    expect((await copySize()).items).toBe(1)
  })
})

describe('the API client answers offline from the copy (B2)', () => {
  it('serves a kept read when the server can’t be reached', async () => {
    setCopyOwner(ADA)
    const online = await tasksApi.list({ status: 'open' })
    await settle()
    cutNetwork()
    const offline = await tasksApi.list({ status: 'open' })
    expect(offline).toEqual(online)
  })

  it('still fails with “network” when nothing was kept', async () => {
    setCopyOwner(ADA)
    cutNetwork()
    await expect(tasksApi.list({ status: 'open' })).rejects.toMatchObject({ code: 'network' })
  })

  it('keeps a read that came before the server said who is signed in, for that member', async () => {
    await tasksApi.list({ status: 'open' })
    await settle()
    expect((await copySize()).items).toBe(0)
    setCopyOwner(ADA)
    await settle()
    expect(await readCopy(ADA, '/api/tasks?status=open')).not.toBeNull()
  })

  it('keeps nothing when sign-out comes first', async () => {
    await tasksApi.list({ status: 'open' })
    setCopyOwner(null)
    await settle()
    expect((await copySize()).items).toBe(0)
  })

  it('keeps /api/me for the member it names, and marks the offline answer as from the device', async () => {
    const me = await api.me()
    await settle()
    rememberMember(me.principal, null)
    cutNetwork()
    const offline = await api.me()
    expect(offline.principal.userId).toBe(me.principal.userId)
    expect(offline.spaces).toEqual(me.spaces)
    expect(isFromDevice(offline)).toBe(true)
    expect(isFromDevice(me)).toBe(false)
  })

  it('never answers another member’s copy', async () => {
    setCopyOwner(ADA)
    await tasksApi.list({ status: 'open' })
    await settle()
    setCopyOwner('user_bob')
    cutNetwork()
    await expect(tasksApi.list({ status: 'open' })).rejects.toMatchObject({ code: 'network' })
  })

  it('uses the server’s answer, not the copy, whenever the server answers', async () => {
    setCopyOwner(ADA)
    await tasksApi.list({ status: 'open' })
    await settle()
    server.use(
      http.get('/api/tasks', () =>
        HttpResponse.json({ error: { code: 'forbidden', message: 'no' } }, { status: 403 }),
      ),
    )
    await expect(tasksApi.list({ status: 'open' })).rejects.toMatchObject({ code: 'forbidden' })
    clearServed()
  })
})
