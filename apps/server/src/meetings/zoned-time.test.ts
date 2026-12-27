import { afterEach, describe, expect, it, vi } from 'vitest'
import { isoInZone, zonedParts } from './zoned-time.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('zonedParts', () => {
  it.each([
    ['America/New_York', '2026-03-08T06:59:59Z', '2026-03-08T01:59:59-05:00'],
    ['America/New_York', '2026-03-08T07:00:00Z', '2026-03-08T03:00:00-04:00'],
    ['america/new_york', '2026-11-01T06:30:00Z', '2026-11-01T01:30:00-05:00'],
    ['Asia/Kolkata', '2026-03-05T13:42:00Z', '2026-03-05T19:12:00+05:30'],
    ['Asia/Kathmandu', '2026-03-05T13:42:00Z', '2026-03-05T19:27:00+05:45'],
    ['Australia/Lord_Howe', '2026-03-05T13:42:00Z', '2026-03-06T00:42:00+11:00'],
    ['UTC', '2026-12-31T23:59:59Z', '2026-12-31T23:59:59+00:00'],
  ])('%s at %s is %s, every time', (zone, at, want) => {
    expect(isoInZone(new Date(at), zone)).toBe(want)
    expect(isoInZone(new Date(at), zone)).toBe(want)
  })

  it('still throws a RangeError for an unknown zone, and keeps working after', () => {
    const at = new Date('2026-03-05T13:42:00Z')
    expect(() => zonedParts(at, 'Not/A_Zone')).toThrow(RangeError)
    expect(() => zonedParts(at, 'Not/A_Zone')).toThrow(RangeError)
    expect(zonedParts(at, 'UTC').hour).toBe(13)
  })

  it('reuses the zone’s formatter on the next call', () => {
    const at = new Date('2026-03-05T13:42:00Z')
    zonedParts(at, 'Pacific/Chatham')
    const built = vi.spyOn(Intl, 'DateTimeFormat')
    expect(isoInZone(at, 'Pacific/Chatham')).toBe('2026-03-06T03:27:00+13:45')
    expect(built).not.toHaveBeenCalled()
  })
})
