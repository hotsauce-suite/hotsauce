import { describe, expect, it } from 'vitest'
import { nudgeText, readyToNudge, workdaysSince } from './waiting.js'

describe('workdaysSince', () => {
  // 2026-12-07 is a Monday.
  it('counts weekdays after the day the wait began, through today', () => {
    expect(workdaysSince('2026-12-07T15:00:00Z', '2026-12-07', 'UTC')).toBe(0)
    expect(workdaysSince('2026-12-07T15:00:00Z', '2026-12-08', 'UTC')).toBe(1)
    expect(workdaysSince('2026-12-07T15:00:00Z', '2026-12-10', 'UTC')).toBe(3)
  })

  it('skips the weekend', () => {
    // Friday Dec 11 → Monday, Tuesday, Wednesday.
    expect(workdaysSince('2026-12-11T10:00:00Z', '2026-12-14', 'UTC')).toBe(1)
    expect(workdaysSince('2026-12-11T10:00:00Z', '2026-12-16', 'UTC')).toBe(3)
    // A wait begun on Saturday counts from Monday.
    expect(workdaysSince('2026-12-12T10:00:00Z', '2026-12-14', 'UTC')).toBe(1)
  })

  it('reads the start day in the member’s zone', () => {
    // 03:00Z on Tuesday is still Monday evening in New York.
    expect(workdaysSince('2026-12-08T03:00:00Z', '2026-12-10', 'America/New_York')).toBe(3)
    expect(workdaysSince('2026-12-08T03:00:00Z', '2026-12-10', 'UTC')).toBe(2)
  })

  it('is 0 for a bad instant or a date before the start, and UTC for a bad zone', () => {
    expect(workdaysSince('nope', '2026-12-10', 'UTC')).toBe(0)
    expect(workdaysSince('2026-12-10T10:00:00Z', '2026-12-07', 'UTC')).toBe(0)
    expect(workdaysSince('2026-12-07T15:00:00Z', '2026-12-10', 'Not/AZone')).toBe(3)
  })
})

describe('readyToNudge', () => {
  it('is ready after 3 workdays', () => {
    expect(readyToNudge(2, '2026-12-10')).toBe(false)
    expect(readyToNudge(3, '2026-12-10')).toBe(true)
  })

  it('waits for a due date to pass instead', () => {
    expect(readyToNudge(10, '2026-12-10', '2026-12-10')).toBe(false)
    expect(readyToNudge(0, '2026-12-10', '2026-12-09T17:00')).toBe(true)
  })

  it('starts the 3 workdays again after a nudge made once the due date passed', () => {
    expect(readyToNudge(0, '2026-12-11', '2026-12-05', '2026-12-11T10:00:00Z')).toBe(false)
    expect(readyToNudge(3, '2026-12-16', '2026-12-05', '2026-12-11T10:00:00Z')).toBe(true)
    // A wait that began before the due date is ready once it passes.
    expect(readyToNudge(0, '2026-12-06', '2026-12-05', '2026-12-01T10:00:00Z')).toBe(true)
  })
})

it('writes a polite nudge naming the person', () => {
  expect(nudgeText('@Rajiv Shah')).toBe(
    '@Rajiv Shah, a gentle nudge on this one when you get a moment.',
  )
})
