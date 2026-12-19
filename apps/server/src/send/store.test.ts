import { afterEach, describe, expect, it } from 'vitest'
import { SendStore, VIEWER_SESSION_MS } from './store.js'

describe('SendStore (apps/server/src/send/store.ts)', () => {
  let store: SendStore | null = null
  afterEach(() => {
    store?.close()
    store = null
  })

  it('tracks sessions, page dwell times, completion, downloads, and revocation', () => {
    let nowMs = Date.parse('2026-12-18T10:00:00.000Z')
    store = new SendStore(':memory:', { now: () => new Date(nowMs) })

    const s1 = store.startSession({
      token: 'tok1234567890123456',
      deckSpace: 'morgan',
      deckId: '01JDECK0000000000000000001',
      linkId: '01JLINK0000000000000000001',
      linkName: 'Sequoia',
      version: 1,
      totalPages: 4,
      viewerEmail: 'sarah@sequoia.example',
      userAgent: 'TestBrowser',
    })
    expect(store.getSession(s1.id)?.visitId).toBe(s1.visitId)

    expect(store.recordPage(s1.visitId, 1, 12_000)).toBe(true)
    expect(store.recordPage(s1.visitId, 2, 35_000)).toBe(true)
    expect(store.recordPage(s1.visitId, 2, 5_000)).toBe(true)
    // Out-of-range page is refused.
    expect(store.recordPage(s1.visitId, 5, 10_000)).toBe(false)
    store.markDownloaded(s1.visitId)

    const s2 = store.startSession({
      token: 'tok1234567890123456',
      deckSpace: 'morgan',
      deckId: '01JDECK0000000000000000001',
      linkId: '01JLINK0000000000000000001',
      linkName: 'Sequoia',
      version: 1,
      totalPages: 4,
      viewerEmail: 'sarah@sequoia.example',
      userAgent: 'TestBrowser',
    })
    store.recordPage(s2.visitId, 1, 8_000)

    const stats = store.analytics('morgan', '01JDECK0000000000000000001', 4)
    expect(stats.totalVisits).toBe(2)
    expect(stats.uniqueViewers).toBe(1)
    expect(stats.downloads).toBe(1)
    expect(stats.pages[0]).toEqual({ page: 1, views: 2, totalMs: 20_000, avgMs: 10_000 })
    expect(stats.pages[1]).toEqual({ page: 2, views: 1, totalMs: 40_000, avgMs: 40_000 })
    expect(stats.pages[2]).toEqual({ page: 3, views: 0, totalMs: 0, avgMs: 0 })

    // Moving deck between spaces keeps all analytics intact.
    store.moveDeck('morgan', 'team', '01JDECK0000000000000000001')
    expect(store.quickStats('morgan', '01JDECK0000000000000000001').visits).toBe(0)
    expect(store.quickStats('team', '01JDECK0000000000000000001').visits).toBe(2)

    // Revoking kills sessions immediately.
    store.revokeLinkSessions('team', '01JDECK0000000000000000001', '01JLINK0000000000000000001')
    expect(store.getSession(s1.id)).toBeNull()

    // Expired sessions return null.
    const s3 = store.startSession({
      token: 'tok1234567890123456',
      deckSpace: 'team',
      deckId: '01JDECK0000000000000000001',
      linkId: '01JLINK0000000000000000001',
      linkName: 'Sequoia',
      version: 1,
      totalPages: 4,
      viewerEmail: null,
      userAgent: null,
    })
    nowMs += VIEWER_SESSION_MS + 1
    expect(store.getSession(s3.id)).toBeNull()
  })
})
