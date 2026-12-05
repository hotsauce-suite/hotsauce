import { afterEach, describe, expect, it } from 'vitest'
import { bannerHidden, hideBanner, hoursLabel, imageName, recapSeasonYear } from './season'

describe('recapSeasonYear', () => {
  it('offers this year in December and last year until January 15', () => {
    expect(recapSeasonYear(new Date(2026, 10, 30))).toBeNull()
    expect(recapSeasonYear(new Date(2026, 11, 1))).toBe(2026)
    expect(recapSeasonYear(new Date(2026, 11, 31, 23, 59))).toBe(2026)
    expect(recapSeasonYear(new Date(2027, 0, 15, 22))).toBe(2026)
    expect(recapSeasonYear(new Date(2027, 0, 16))).toBeNull()
    expect(recapSeasonYear(new Date(2027, 6, 1))).toBeNull()
  })
})

describe('banner', () => {
  afterEach(() => localStorage.clear())
  it('stays hidden for the year it was closed for', () => {
    expect(bannerHidden(2026)).toBe(false)
    hideBanner(2026)
    expect(bannerHidden(2026)).toBe(true)
    expect(bannerHidden(2027)).toBe(false)
  })
})

describe('labels', () => {
  it('says hours plainly', () => {
    expect(hoursLabel(45)).toBe('45 min')
    expect(hoursLabel(60)).toBe('1 hour')
    expect(hoursLabel(95)).toBe('1 hour 35 min')
    expect(hoursLabel(9025)).toBe('150 hours')
  })
  it('names a saved image', () => {
    expect(imageName(2026, 'Who you met most')).toBe('year-in-review-2026-who-you-met-most.png')
  })
})
