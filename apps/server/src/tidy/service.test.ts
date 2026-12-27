import { describe, expect, it } from 'vitest'
import { shortDate } from './service.js'

describe('shortDate (the date hint on a Tidy row)', () => {
  const now = new Date('2026-12-26T12:00:00Z')

  it('leaves the year off this year’s dates', () => {
    expect(shortDate('2026-10-02T09:00:00Z', now)).toBe('Oct 2')
  })

  it('shows the year for other years', () => {
    expect(shortDate('2025-10-02T09:00:00Z', now)).toBe('Oct 2, 2025')
  })

  it('says “a while ago” for a date it can’t read', () => {
    expect(shortDate('not a date', now)).toBe('a while ago')
  })
})
