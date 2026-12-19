import 'fake-indexeddb/auto'
import { HttpResponse, http } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { api } from '../api/client'
import { dictationApi } from '../api/dictation'
import { notesApi } from '../api/notes'
import { tasksApi } from '../api/tasks'
import { server } from '../test/mockServer'
import {
  COPY_CAP_BYTES,
  COPY_MAX_AGE_MS,
  clearServed,
  copiesAllowed,
  copyAddress,
  copyEpoch,
  copySize,
  isFromDevice,
  isKept,
  keepCopy,
  keepOnly,
  pruneCopies,
  pruneSpaces,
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
    // A date is kept as days from today: today's view matches tomorrow, other ranges stay apart.
    const mon = new Date(2026, 11, 14)
    const tue = new Date(2026, 11, 15)
    expect(copyAddress('/api/tasks', { due_before: '2026-12-14', mine: 'true' }, mon)).toBe(
      copyAddress('/api/tasks', { due_before: '2026-12-15', mine: 'true' }, tue),
    )
    expect(copyAddress('/api/tasks', { due_before: '2026-12-14' }, mon)).not.toBe(
      copyAddress('/api/tasks', { due_before: '2026-12-21' }, mon),
    )
    // Meetings' own from/to stay as they are; only Today's day window is collapsed.
    expect(copyAddress('/api/meetings', { from: 'a' })).not.toBe(
      copyAddress('/api/meetings', { from: 'b' }),
    )
    // A typed search is never kept.
    expect(copyAddress('/api/tasks', { q: 'milk' })).toBeNull()
    // Different views stay apart: due before, due after, no project, everything open.
    const views = [
      { mine: 'true', status: 'open', due_before: '2026-12-14' },
      { mine: 'true', status: 'open', due_after: '2026-12-14' },
      { mine: 'true', status: 'open', project: '' },
      { mine: 'true', status: 'open' },
    ].map((q) => copyAddress('/api/tasks', q))
    expect(new Set(views).size).toBe(4)
    expect(copyAddress('/api/spaces/team/file', { path: 'a.md', ref: 'abc' })).toBeNull()
    expect(copyAddress('/api/search', { q: 'x' })).toBeNull()
  })
})

describe('the store', () => {
  it('keeps Dictate words offline for the signed-in member only', async () => {
    setCopyOwner(ADA)
    await dictationApi.setWords('mine', ['Exampleword'])
    await dictationApi.words()
    await settle()
    cutNetwork()
    expect((await dictationApi.words()).mine).toContain('Exampleword')
    setCopyOwner('user_bob')
    await expect(dictationApi.words()).rejects.toThrow()
    expect(isKept('/api/dictation/settings')).toBe(false)
    expect(isKept('/api/dictation/devices')).toBe(false)
  })

  it('answers only the member it was kept for (B2)', async () => {
    await keepCopy(ADA, '/api/notes', JSON.stringify({ notes: [1] }))
    expect((await readCopy(ADA, '/api/notes'))?.body).toEqual({ notes: [1] })
    expect(await readCopy('user_bob', '/api/notes')).toBeNull()
  })

  it('drops the least recently used past the cap, and anything unused for 30 days (B5)', async () => {
    const t0 = 1_000_000
    await keepCopy(ADA, '/api/notes', JSON.stringify({ a: 'x'.repeat(100) }), undefined, t0)
    await keepCopy(ADA, '/api/tasks', JSON.stringify({ a: 'x'.repeat(100) }), undefined, t0 + 1)
    await keepCopy(ADA, '/api/links', JSON.stringify({ a: 'x'.repeat(100) }), undefined, t0 + 2)
    await readCopy(ADA, '/api/notes', t0 + 3)
    await pruneCopies(t0 + 4, 250)
    expect(await readCopy(ADA, '/api/tasks', t0 + 5)).toBeNull()
    expect(await readCopy(ADA, '/api/notes', t0 + 5)).not.toBeNull()
    await pruneCopies(t0 + 10 + COPY_MAX_AGE_MS + 1_000_000, COPY_CAP_BYTES)
    expect((await copySize()).items).toBe(0)
  })

  it('wipes everything, and keeps only the member who signed in (B6)', async () => {
    await keepCopy(ADA, '/api/notes', JSON.stringify({ n: 1 }))
    await keepCopy('user_bob', '/api/notes', JSON.stringify({ n: 2 }))
    await keepOnly(ADA)
    expect(await readCopy('user_bob', '/api/notes')).toBeNull()
    expect(await readCopy(ADA, '/api/notes')).not.toBeNull()
    await wipeCopies()
    expect((await copySize()).items).toBe(0)
  })

  it('the organization switch stops keeping and wipes (B10)', async () => {
    await keepCopy(ADA, '/api/notes', JSON.stringify({ n: 1 }))
    setCopiesAllowed(false)
    expect(copiesAllowed()).toBe(false)
    await settle()
    expect((await copySize()).items).toBe(0)
    await keepCopy(ADA, '/api/notes', JSON.stringify({ n: 1 }))
    expect((await copySize()).items).toBe(0)
    setCopiesAllowed(true)
    await keepCopy(ADA, '/api/notes', JSON.stringify({ n: 1 }))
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

  it('never keeps an answer that arrives after a sign-out, even for the next member (B6)', async () => {
    setCopyOwner(ADA)
    const answer: { send?: () => void } = {}
    server.use(
      http.get(
        '/api/notes',
        () =>
          new Promise<Response>((resolve) => {
            answer.send = () => resolve(HttpResponse.json({ notes: [{ title: 'Ada’s' }] }))
          }),
      ),
    )
    const pending = notesApi.list({ view: 'board' })
    await settle()
    setCopyOwner(null)
    setCopyOwner('user_bob')
    answer.send?.()
    await pending
    await settle()
    expect((await copySize()).items).toBe(0)
  })

  it('a wipe while a keep is on its way isn’t undone by it', async () => {
    const since = copyEpoch()
    await wipeCopies()
    await keepCopy(ADA, '/api/notes', JSON.stringify({ n: 1 }), since)
    expect((await copySize()).items).toBe(0)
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
    // A 403 evicts the kept copy so it cannot be read offline afterwards.
    await settle()
    cutNetwork()
    await expect(tasksApi.list({ status: 'open' })).rejects.toMatchObject({ code: 'network' })
    clearServed()
  })

  it('prunes kept copies belonging to revoked spaces while keeping allowed spaces', async () => {
    await keepCopy(ADA, '/api/spaces/exec/file?path=secret.md', JSON.stringify({ content: 's' }))
    await keepCopy(ADA, '/api/spaces/team/file?path=public.md', JSON.stringify({ content: 'p' }))
    await keepCopy(ADA, '/api/notes/exec/note1', JSON.stringify({ title: 'exec note' }))
    await pruneSpaces(ADA, ['team', 'personal-ada'])
    expect(await readCopy(ADA, '/api/spaces/exec/file?path=secret.md')).toBeNull()
    expect(await readCopy(ADA, '/api/notes/exec/note1')).toBeNull()
    expect(await readCopy(ADA, '/api/spaces/team/file?path=public.md')).not.toBeNull()
  })

  it('bumps epoch on direct account switch so in-flight writes from the prior user are dropped', async () => {
    setCopyOwner(ADA)
    const since = copyEpoch()
    setCopyOwner('user_bob')
    await keepCopy('user_bob', '/api/notes', JSON.stringify({ n: 1 }), since)
    expect((await copySize()).items).toBe(0)
  })

  it('wipes stale copies on setCopiesAllowed(false) even if OFF_KEY was already stored', async () => {
    await keepCopy(ADA, '/api/notes', JSON.stringify({ n: 1 }))
    localStorage.setItem('hotsauce.device-copy.off', '1')
    setCopiesAllowed(false)
    await settle()
    expect((await copySize()).items).toBe(0)
  })
})
