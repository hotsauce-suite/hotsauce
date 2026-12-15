import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bindSeasonal,
  lightsAt,
  lookFor,
  readSeasonal,
  reloadSeasonal,
  snowingIn,
  winterAt,
  writeSeasonal,
} from './seasons'

// docs/PLAN-seasonal-touches.md

const day = fc.date({ min: new Date(2000, 0, 1), max: new Date(2099, 11, 31), noInvalidDate: true })

describe('seasons', () => {
  afterEach(() => {
    localStorage.clear()
    reloadSeasonal()
  })

  it('S2: winter is Dec to Feb in the north, Jun to Aug in the south, never both', () => {
    fc.assert(
      fc.property(day, fc.double({ min: 0.1, max: 89, noNaN: true }), (d, lat) => {
        const m = d.getMonth()
        expect(winterAt(d, lat)).toBe(m === 11 || m === 0 || m === 1)
        expect(winterAt(d, -lat)).toBe(m >= 5 && m <= 7)
        expect(winterAt(d, lat) && winterAt(d, -lat)).toBe(false)
      }),
    )
  })

  it('S2: with no place known, the north decides', () => {
    expect(winterAt(new Date(2026, 11, 10), null)).toBe(true)
    expect(winterAt(new Date(2026, 6, 10), null)).toBe(false)
    expect(winterAt(new Date(2028, 1, 29), null)).toBe(true)
    expect(winterAt(new Date(2027, 2, 1), null)).toBe(false)
  })

  it('S2: lights hang from Dec 10 to Jan 6 and not a day outside', () => {
    expect(lightsAt(new Date(2026, 11, 9, 23, 59))).toBe(false)
    expect(lightsAt(new Date(2026, 11, 10, 0, 0))).toBe(true)
    expect(lightsAt(new Date(2026, 11, 31))).toBe(true)
    expect(lightsAt(new Date(2027, 0, 6, 23))).toBe(true)
    expect(lightsAt(new Date(2027, 0, 7))).toBe(false)
    fc.assert(
      fc.property(day, (d) => {
        const m = d.getMonth()
        if (m !== 11 && m !== 0) expect(lightsAt(d)).toBe(false)
      }),
    )
  })

  it('S4: snow and sleet symbols make a snow day, others do not', () => {
    for (const s of [
      'lightsnow',
      'snow',
      'heavysnowshowers_day',
      'sleet',
      'lightssleetshowers_night',
    ])
      expect(snowingIn(s)).toBe(true)
    for (const s of ['rain', 'cloudy', 'clearsky_day', 'fog']) expect(snowingIn(s)).toBe(false)
    expect(snowingIn(null)).toBe(false)
  })

  it('S1: Off or the small touches switch off shows nothing; less motion makes Auto still', () => {
    expect(lookFor('auto', true, false)).toBe('auto')
    expect(lookFor('auto', true, true)).toBe('still')
    expect(lookFor('still', true, false)).toBe('still')
    expect(lookFor('off', true, false)).toBe('off')
    expect(lookFor('auto', false, false)).toBe('off')
    expect(lookFor('still', false, true)).toBe('off')
  })

  it('S1: imports a previous Off, restores it without browser data and respects a later Auto', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    writeSeasonal('off')
    const leave = bindSeasonal('a', null, save)
    expect(save).toHaveBeenCalledWith('off')
    await Promise.resolve()
    leave()
    localStorage.clear()
    const again = bindSeasonal('a', 'off', save)
    expect(readSeasonal()).toBe('off')
    again()
    const other = bindSeasonal('b', null, save)
    expect(readSeasonal()).toBe('auto')
    other()
    const reset = bindSeasonal('a', 'auto', save)
    expect(readSeasonal()).toBe('auto')
    expect(save).toHaveBeenCalledTimes(1)
    reset()
  })

  it('S1: retries a failed save before accepting stale server data', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
    const leave = bindSeasonal('a', 'auto', save)
    writeSeasonal('off')
    await Promise.resolve()
    leave()
    const again = bindSeasonal('a', 'auto', save)
    expect(readSeasonal()).toBe('off')
    expect(save).toHaveBeenCalledTimes(2)
    await Promise.resolve()
    again()
  })

  it('S1: the choice is cached locally and defaults to Auto', () => {
    expect(readSeasonal()).toBe('auto')
    writeSeasonal('still')
    expect(localStorage.getItem('hotsauce:seasonal')).toBe('still')
    expect(readSeasonal()).toBe('still')
    writeSeasonal('auto')
    expect(localStorage.getItem('hotsauce:seasonal')).toBeNull()
    localStorage.setItem('hotsauce:seasonal', 'sideways')
    expect(readSeasonal()).toBe('auto')
  })

  it('S1: the choice holds where storage does not', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('no storage')
    })
    try {
      writeSeasonal('off')
      expect(readSeasonal()).toBe('off')
    } finally {
      set.mockRestore()
    }
  })
})
