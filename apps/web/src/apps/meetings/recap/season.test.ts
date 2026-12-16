import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bannerHidden,
  bindRecapBanner,
  hideBanner,
  hoursLabel,
  imageName,
  RECAP_BANNER_LEGACY_KEY,
  recapSeasonYear,
} from './season'

describe('recapSeasonYear', () => {
  it('offers this year in December and last year through January 31', () => {
    expect(recapSeasonYear(new Date(2026, 10, 30))).toBeNull()
    expect(recapSeasonYear(new Date(2026, 11, 1))).toBe(2026)
    expect(recapSeasonYear(new Date(2026, 11, 31, 23, 59))).toBe(2026)
    expect(recapSeasonYear(new Date(2027, 0, 15, 22))).toBe(2026)
    expect(recapSeasonYear(new Date(2027, 0, 31, 22))).toBe(2026)
    expect(recapSeasonYear(new Date(2027, 1, 1))).toBeNull()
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

  it('syncs dismissals to the server, isolates members, and migrates legacy local dismissal', async () => {
    const save = vi.fn().mockResolvedValue({ dismissedYears: [2026] })
    // Existing single-device dismissal from before account persistence.
    localStorage.setItem(RECAP_BANNER_LEGACY_KEY, '2026')
    const stopA = bindRecapBanner('user_a', [], save)
    expect(bannerHidden(2026)).toBe(true)
    expect(localStorage.getItem(RECAP_BANNER_LEGACY_KEY)).toBeNull()
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith(2026))
    stopA()

    // Another member on the same browser does not inherit user_a's dismissal.
    const saveB = vi.fn().mockResolvedValue({ dismissedYears: [] })
    const stopB = bindRecapBanner('user_b', [], saveB)
    expect(bannerHidden(2026)).toBe(false)
    expect(saveB).not.toHaveBeenCalled()
    stopB()

    // Server-saved dismissal hides it on a brand-new browser with empty localStorage.
    localStorage.clear()
    const stopNewDevice = bindRecapBanner('user_a', [2026], save)
    expect(bannerHidden(2026)).toBe(true)
    expect(bannerHidden(2027)).toBe(false)
    stopNewDevice()
  })

  it('retries a failed dismissal once the connection comes back', async () => {
    let fail = true
    const save = vi.fn(async () => {
      if (fail) throw new Error('offline')
      return { dismissedYears: [2026] }
    })
    const stop = bindRecapBanner('user_retry', [], save)
    hideBanner(2026)
    expect(bannerHidden(2026)).toBe(true)
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    fail = false
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    stop()
  })

  it('keeps an offline dismissal across re-bind and flushes when the live session arrives, even if storage throws', async () => {
    const save = vi.fn().mockResolvedValue({ dismissedYears: [2026] })
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    try {
      const stopOffline = bindRecapBanner('user_private', undefined, save)
      hideBanner(2026)
      expect(bannerHidden(2026)).toBe(true)
      expect(save).not.toHaveBeenCalled()
      stopOffline()

      const stopOnline = bindRecapBanner('user_private', [], save)
      expect(bannerHidden(2026)).toBe(true)
      await vi.waitFor(() => expect(save).toHaveBeenCalledWith(2026))
      stopOnline()
    } finally {
      setItemSpy.mockRestore()
    }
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
