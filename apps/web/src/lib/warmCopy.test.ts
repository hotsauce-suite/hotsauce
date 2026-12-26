import 'fake-indexeddb/auto'
import { HttpResponse, http } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { server } from '../test/mockServer'
import { reportUnreachable } from './connection'
import {
  copiesFor,
  keepCopy,
  keepOnly,
  pruneCopies,
  setCopiesAllowed,
  setCopyOwner,
  wipeCopies,
} from './deviceCopy'
import { startWarmingCopy, WARM_EVERY_MS, WARM_MAX_READS, warmDeviceCopy } from './warmCopy'

beforeEach(async () => {
  await wipeCopies()
})

async function signedIn(): Promise<string> {
  const me = await api.me()
  setCopyOwner(me.principal.userId)
  return me.principal.userId
}

/** A round started by the scheduler (200 ms between reads) has seen the page hidden and stopped. */
async function roundStopped(): Promise<void> {
  await new Promise((r) => setTimeout(r, 400))
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 5))
}

describe('warming the device copy (B4)', () => {
  it('keeps the Tasks views, Notes, Links, Today, the Docs tree and recent docs', async () => {
    const who = await signedIn()
    await api.addRecent('team', 'docs/welcome.md').catch(() => {})
    const made = await warmDeviceCopy({ pauseMs: 0 })
    await settle()
    expect(made).toBeGreaterThan(10)
    expect(made).toBeLessThanOrEqual(WARM_MAX_READS)
    const addresses = (await copiesFor(who)).map((r) => r.address)
    expect(addresses).toEqual(
      expect.arrayContaining([
        '/api/tasks?mine=true&project=&status=open',
        '/api/tasks?due_before=d%2B0&mine=true&status=open',
        '/api/notes?view=board',
        '/api/links?view=unread',
        '/api/today?date=*&from=*&to=*',
        '/api/spaces/team/tree?dir=docs',
      ]),
    )
  })

  it('does nothing before the server says who is signed in, offline, or when the organization said no', async () => {
    expect(await warmDeviceCopy({ pauseMs: 0 })).toBe(0)
    await signedIn()
    setCopiesAllowed(false)
    expect(await warmDeviceCopy({ pauseMs: 0 })).toBe(0)
    setCopiesAllowed(true)
    server.use(http.all('*', () => HttpResponse.error()))
    reportUnreachable()
    expect(await warmDeviceCopy({ pauseMs: 0 })).toBe(0)
  })

  it('skips while the page is hidden (a background tab, the Mac app’s hidden window)', async () => {
    await signedIn()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    expect(await warmDeviceCopy({ pauseMs: 0 })).toBe(0)
  })

  it('a warm-up due while hidden waits, and runs as soon as the page is visible', async () => {
    await signedIn()
    let state: DocumentVisibilityState = 'hidden'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
    const asked: string[] = []
    const onRequest = ({ request }: { request: Request }) => {
      asked.push(new URL(request.url).pathname)
    }
    server.events.on('request:start', onRequest)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stop = startWarmingCopy()
    try {
      vi.advanceTimersByTime(10_000 + 3 * WARM_EVERY_MS)
      vi.useRealTimers()
      await settle()
      expect(asked).toEqual([])
      state = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.waitFor(() => expect(asked).toContain('/api/me'))
    } finally {
      // Hidden again: a round in progress stops at its next read.
      state = 'hidden'
      stop()
      vi.useRealTimers()
      server.events.removeListener('request:start', onRequest)
      await roundStopped()
    }
  })
})

/** The paths (with `?path=` for file reads) one call asks the server for. */
async function requestsDuring(fn: () => Promise<unknown>): Promise<string[]> {
  const asked: string[] = []
  const onRequest = ({ request }: { request: Request }) => {
    const url = new URL(request.url)
    const path = url.searchParams.get('path')
    asked.push(path ? `${url.pathname}?path=${path}` : url.pathname)
  }
  server.events.on('request:start', onRequest)
  try {
    await fn()
    await settle()
  } finally {
    server.events.removeListener('request:start', onRequest)
  }
  return asked
}

const WELCOME = '/api/spaces/team/file?path=docs/welcome.md'
const NESTED = '/api/spaces/team/file?path=docs/eng/onboarding.md'

describe('not fetching again what the device already holds', () => {
  it('a doc the Docs tree lists at the version kept is not re-read, but stays fresh', async () => {
    const who = await signedIn()
    await api.addRecent('team', 'docs/welcome.md')
    await api.addRecent('team', 'docs/eng/onboarding.md')
    const first = await requestsDuring(() => warmDeviceCopy({ pauseMs: 0 }))
    expect(first).toEqual(expect.arrayContaining([WELCOME, NESTED]))
    const keptAt = (await copiesFor(who)).find((r) => r.address.includes('welcome.md'))
    expect(keptAt).toBeDefined()

    const later = Date.now() + 60 * 60 * 1000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
    try {
      const second = await requestsDuring(() => warmDeviceCopy({ pauseMs: 0 }))
      expect(second).not.toContain(WELCOME)
      // Below docs/, the tree read doesn't say the version: read as before.
      expect(second).toContain(NESTED)
      expect(second.length).toBe(first.length - 1)
      const kept = (await copiesFor(who)).find((r) => r.address === keptAt?.address)
      // Confirmed current: used and saved now, so the Offline bar's "as of" isn't stale.
      expect(kept?.usedAt).toBe(later)
      expect(kept?.savedAt).toBe(later)
    } finally {
      clock.mockRestore()
    }
  })

  it('a doc changed since it was kept is read again', async () => {
    await signedIn()
    await api.addRecent('team', 'docs/welcome.md')
    await warmDeviceCopy({ pauseMs: 0 })
    await settle()
    const file = await api.readFile('team', 'docs/welcome.md')
    await api.putFile('team', {
      path: 'docs/welcome.md',
      content: `${file.content}\nOne more line.\n`,
      baseBlobOid: file.blobOid,
    })
    const second = await requestsDuring(() => warmDeviceCopy({ pauseMs: 0 }))
    expect(second).toContain(WELCOME)
  })
})

describe('skipping the first round soon after the last (page reloads)', () => {
  /** What the scheduler asks for in its first round, 10 s after start. */
  async function firstRound(): Promise<string[]> {
    // As the session does on every page load, before the first round: keeps /api/me again.
    await api.me()
    await settle()
    let state: DocumentVisibilityState = 'visible'
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
    const asked: string[] = []
    const onRequest = ({ request }: { request: Request }) => {
      asked.push(new URL(request.url).pathname)
    }
    server.events.on('request:start', onRequest)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stop = startWarmingCopy()
    try {
      vi.advanceTimersByTime(10_000)
      vi.useRealTimers()
      for (let i = 0; i < 6; i++) await settle()
      return [...asked]
    } finally {
      vi.useRealTimers()
      state = 'hidden'
      stop()
      await roundStopped()
      server.events.removeListener('request:start', onRequest)
      visibility.mockRestore()
    }
  }

  it('skips it when the same member finished a round under 15 minutes ago', async () => {
    await signedIn()
    await api.addRecent('team', 'docs/welcome.md')
    await warmDeviceCopy({ pauseMs: 0 })
    await settle()
    expect(await firstRound()).toEqual([])
  })

  it('runs it when the last round could not list the unread links (a server error)', async () => {
    await signedIn()
    await api.addRecent('team', 'docs/welcome.md')
    server.use(http.get('*/api/links', () => HttpResponse.json({}, { status: 500 })))
    await warmDeviceCopy({ pauseMs: 0 })
    await settle()
    server.resetHandlers()
    expect(await firstRound()).toContain('/api/me')
  })

  it('runs it for a different member, who never inherits the last one’s round', async () => {
    const who = await signedIn()
    await warmDeviceCopy({ pauseMs: 0 })
    await settle()
    // Another member signs in on this device, with copies of their own already kept.
    setCopyOwner('someone-else')
    await keepCopy('someone-else', '/api/stars', '[]')
    expect(await firstRound()).toContain('/api/me')
    setCopyOwner(who)
  })

  it('runs it after sign-out and back in', async () => {
    const who = await signedIn()
    await warmDeviceCopy({ pauseMs: 0 })
    await settle()
    setCopyOwner(null)
    setCopyOwner(who)
    expect(await firstRound()).toContain('/api/me')
  })

  it('runs it for a member whose files were dropped when someone else signed in here', async () => {
    const who = await signedIn()
    await api.addRecent('team', 'docs/welcome.md')
    await warmDeviceCopy({ pauseMs: 0 })
    await settle()
    setCopyOwner('someone-else')
    await keepOnly('someone-else')
    setCopyOwner(who)
    expect(await firstRound()).toContain('/api/me')
  })

  it('after a skip, runs once the rest of the 15 minutes is up', async () => {
    await signedIn()
    await api.addRecent('team', 'docs/welcome.md')
    await warmDeviceCopy({ pauseMs: 0 })
    await settle()
    await api.me()
    await settle()
    let state: DocumentVisibilityState = 'visible'
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
    const asked: string[] = []
    const onRequest = ({ request }: { request: Request }) => {
      asked.push(new URL(request.url).pathname)
    }
    server.events.on('request:start', onRequest)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stop = startWarmingCopy()
    try {
      await vi.advanceTimersByTimeAsync(10_000)
      for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(10)
      expect(asked).toEqual([])
      await vi.advanceTimersByTimeAsync(WARM_EVERY_MS)
      for (let i = 0; i < 20 && !asked.includes('/api/me'); i++)
        await vi.advanceTimersByTimeAsync(10)
      expect(asked).toContain('/api/me')
    } finally {
      vi.useRealTimers()
      state = 'hidden'
      stop()
      await roundStopped()
      server.events.removeListener('request:start', onRequest)
      visibility.mockRestore()
    }
  })

  it('runs it when the device no longer holds the member’s copy', async () => {
    await signedIn()
    await warmDeviceCopy({ pauseMs: 0 })
    await settle()
    await pruneCopies(Date.now() + 31 * 24 * 60 * 60 * 1000)
    expect(await firstRound()).toContain('/api/me')
  })
})
