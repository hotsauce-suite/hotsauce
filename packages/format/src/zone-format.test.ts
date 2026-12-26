import { afterEach, describe, expect, it, vi } from 'vitest'
import { dueInstant, laterUntil, localNow, zonedTimeToUtc } from './index.js'

// Lists with due times read the member's zone for every timed task. Building a date formatter
// costs about 15 times as much as reusing one, so the zone readers keep them; these tests pin
// that the output is unchanged and that bad zones still fail.

afterEach(() => {
  vi.restoreAllMocks()
})

describe('zone readers', () => {
  it.each([
    // Daylight saving: fall back in New York, spring forward and fall back in London.
    ['America/New_York', '2026-11-01T01:30', '2026-11-01T05:30:00.000Z'],
    ['America/New_York', '2026-06-15T12:00', '2026-06-15T16:00:00.000Z'],
    ['Europe/London', '2026-03-29T01:30', '2026-03-29T01:30:00.000Z'],
    ['Europe/London', '2026-10-25T01:30', '2026-10-25T01:30:00.000Z'],
    // Half-hour and quarter-hour zones, some with their own daylight saving.
    ['Asia/Kolkata', '2026-06-15T12:00', '2026-06-15T06:30:00.000Z'],
    ['Asia/Kathmandu', '2026-12-31T23:59', '2026-12-31T18:14:00.000Z'],
    ['Australia/Adelaide', '2026-04-05T02:30', '2026-04-04T17:00:00.000Z'],
    ['Australia/Adelaide', '2026-10-04T02:30', '2026-10-03T17:00:00.000Z'],
    ['Australia/Lord_Howe', '2026-04-05T01:30', '2026-04-04T15:00:00.000Z'],
    ['Australia/Lord_Howe', '2026-10-04T02:00', '2026-10-03T15:30:00.000Z'],
    ['America/St_Johns', '2026-03-08T02:30', '2026-03-08T05:00:00.000Z'],
    ['Pacific/Chatham', '2026-06-15T12:00', '2026-06-14T23:15:00.000Z'],
    ['UTC', '2026-12-31T23:59', '2026-12-31T23:59:00.000Z'],
    // Zones arrive from the browser in any case.
    ['america/new_york', '2026-06-15T12:00', '2026-06-15T16:00:00.000Z'],
  ])('dueInstant in %s at %s is %s, every time', (zone, due, want) => {
    expect(dueInstant(due, zone)).toBe(want)
    expect(dueInstant(due, zone)).toBe(want)
  })

  it.each([
    [
      'America/New_York',
      '2026-03-05',
      '08:42',
      '2026-03-06T14:00:00.000Z',
      '2026-03-09T13:00:00.000Z',
    ],
    ['Asia/Kolkata', '2026-03-05', '19:12', '2026-03-06T03:30:00.000Z', '2026-03-09T03:30:00.000Z'],
    [
      'Asia/Kathmandu',
      '2026-03-05',
      '19:27',
      '2026-03-06T03:15:00.000Z',
      '2026-03-09T03:15:00.000Z',
    ],
    ['UTC', '2026-03-05', '13:42', '2026-03-06T09:00:00.000Z', '2026-03-09T09:00:00.000Z'],
    [
      'Australia/Lord_Howe',
      '2026-03-06',
      '00:42',
      '2026-03-06T22:00:00.000Z',
      '2026-03-08T22:00:00.000Z',
    ],
  ])('localNow and laterUntil in %s', (zone, date, time, tomorrow, monday) => {
    const now = new Date('2026-03-05T13:42:00.000Z')
    for (let i = 0; i < 2; i++) {
      expect(localNow(now, zone)).toEqual({ date, time })
      expect(laterUntil('tomorrow', now, zone).toISOString()).toBe(tomorrow)
      expect(laterUntil('monday', now, zone).toISOString()).toBe(monday)
    }
  })

  it('still throws a RangeError for an unknown zone, every time, and keeps working after', () => {
    const now = new Date('2026-03-05T13:42:00.000Z')
    for (let i = 0; i < 2; i++) {
      expect(() => dueInstant('2026-06-15T12:00', 'Not/A_Zone')).toThrow(RangeError)
      expect(() => localNow(now, 'Not/A_Zone')).toThrow(RangeError)
      expect(() => laterUntil('tomorrow', now, 'Not/A_Zone')).toThrow(RangeError)
      expect(() => zonedTimeToUtc('2026-06-15', '12:00', 'Not/A_Zone')).toThrow(RangeError)
    }
    expect(dueInstant('2026-06-15T12:00', 'America/New_York')).toBe('2026-06-15T16:00:00.000Z')
    expect(localNow(now, 'America/New_York')).toEqual({ date: '2026-03-05', time: '08:42' })
  })

  it('reuses a zone’s formatters on the next call', () => {
    const zone = 'Asia/Kathmandu'
    const now = new Date('2026-03-05T13:42:00.000Z')
    // Warm every reader once.
    dueInstant('2026-06-15T12:00', zone)
    localNow(now, zone)
    laterUntil('monday', now, zone)
    const built = vi.spyOn(Intl, 'DateTimeFormat')
    expect(dueInstant('2026-12-31T23:59', zone)).toBe('2026-12-31T18:14:00.000Z')
    expect(localNow(now, zone)).toEqual({ date: '2026-03-05', time: '19:27' })
    expect(laterUntil('monday', now, zone).toISOString()).toBe('2026-03-09T03:15:00.000Z')
    expect(built).not.toHaveBeenCalled()
  })

  it('keeps at most 64 formatters, so odd zone spellings can’t grow it without bound', () => {
    const zone = 'Asia/Kolkata'
    dueInstant('2026-06-15T12:00', zone)
    // 65 different spellings of the same zone (zones are case-insensitive).
    const base = 'america/chicago'
    for (let n = 0; n < 65; n++) {
      const spelled = [...base].map((ch, i) => ((n >> i) & 1 ? ch.toUpperCase() : ch)).join('')
      expect(dueInstant('2026-06-15T12:00', spelled)).toBe('2026-06-15T17:00:00.000Z')
    }
    // The first zone fell out with the rest, so it is built again.
    const built = vi.spyOn(Intl, 'DateTimeFormat')
    expect(dueInstant('2026-06-15T12:00', zone)).toBe('2026-06-15T06:30:00.000Z')
    expect(built).toHaveBeenCalled()
  })
})
