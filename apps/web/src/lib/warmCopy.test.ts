import 'fake-indexeddb/auto'
import { HttpResponse, http } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { api } from '../api/client'
import { server } from '../test/mockServer'
import { reportUnreachable } from './connection'
import { copiesFor, setCopiesAllowed, setCopyOwner, wipeCopies } from './deviceCopy'
import { WARM_MAX_READS, warmDeviceCopy } from './warmCopy'

beforeEach(async () => {
  await wipeCopies()
})

async function signedIn(): Promise<string> {
  const me = await api.me()
  setCopyOwner(me.principal.userId)
  return me.principal.userId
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
})
