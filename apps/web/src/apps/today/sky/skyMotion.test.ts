import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  cloudDrift,
  cloudPlan,
  cloudTint,
  litShare,
  moonLight,
  precipitationCount,
  rainSlant,
  starBrightness,
  WIND_MAX_PX,
  WIND_MIN_PX,
} from './skyMotion'
import type { SkyWeatherKind } from './TodaySky'

const CLEAR: SkyWeatherKind = { clouds: 0, rain: false, snow: false, fog: false }

describe('the moon in 3D (R11)', () => {
  it('lights the same share of the disc as the moon is lit, for any age', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 1, noNaN: true }), (age) => {
        const illumination = (1 - Math.cos(2 * Math.PI * age)) / 2
        expect(litShare(moonLight(age))).toBeCloseTo(illumination, 9)
      }),
    )
  })

  it('is dark when new, full when full, and lit on the right while waxing', () => {
    expect(litShare(moonLight(0))).toBeCloseTo(0)
    expect(litShare(moonLight(0.5))).toBeCloseTo(1)
    expect(moonLight(0.25)[0]).toBeGreaterThan(0.99)
    expect(moonLight(0.75)[0]).toBeLessThan(-0.99)
  })
})

describe('stars (R12)', () => {
  it('shine at night, fade at dusk and are gone by day', () => {
    expect(starBrightness('night')).toBe(1)
    expect(starBrightness('dusk')).toBeGreaterThan(starBrightness('dawn'))
    expect(starBrightness('day')).toBe(0)
  })
})

describe('clouds (R13)', () => {
  it('drift with the wind, east on a west wind and west on an east wind', () => {
    expect(cloudDrift({ speed: 5, from: 270 })).toBeGreaterThan(0)
    expect(cloudDrift({ speed: 5, from: 90 })).toBeLessThan(0)
  })

  it('stay calm whatever the wind', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 80, noNaN: true }),
        fc.double({ min: 0, max: 360, noNaN: true }),
        (speed, from) => {
          const px = Math.abs(cloudDrift({ speed, from }))
          expect(px).toBeGreaterThanOrEqual(WIND_MIN_PX)
          expect(px).toBeLessThanOrEqual(WIND_MAX_PX)
        },
      ),
    )
  })

  it('drift slowly east without a wind', () => {
    expect(cloudDrift(null)).toBeGreaterThan(0)
    expect(cloudDrift({ speed: Number.NaN, from: 0 })).toBeGreaterThan(0)
  })

  it('follow the weather: none when clear, a few when fair, many and grey when wet', () => {
    expect(cloudPlan(CLEAR).count).toBe(0)
    expect(cloudPlan({ ...CLEAR, clouds: 1 }).count).toBeGreaterThan(0)
    const wet = cloudPlan({ ...CLEAR, clouds: 2, rain: true })
    expect(wet.count).toBeGreaterThan(cloudPlan({ ...CLEAR, clouds: 1 }).count)
    expect(wet.grey).toBeGreaterThan(cloudPlan({ ...CLEAR, clouds: 2 }).grey)
  })

  it('are tinted by the time of day and darker at night', () => {
    const sum = (c: number[]) => c.reduce((a, b) => a + b, 0)
    expect(sum(cloudTint('night', 0))).toBeLessThan(sum(cloudTint('day', 0)))
    expect(sum(cloudTint('day', 1))).toBeLessThan(sum(cloudTint('day', 0)))
    for (const c of cloudTint('dusk', 0.5)) expect(c).toBeGreaterThanOrEqual(0)
  })
})

describe('rain and snow (R14)', () => {
  it('fall only on wet days, scaled to the band and capped', () => {
    expect(precipitationCount(CLEAR, 800, 160)).toEqual({ rain: 0, snow: 0 })
    const rain = precipitationCount({ ...CLEAR, clouds: 2, rain: true }, 800, 160)
    expect(rain.rain).toBeGreaterThan(0)
    expect(rain.snow).toBe(0)
    const big = precipitationCount({ ...CLEAR, rain: true, snow: true }, 5000, 5000)
    expect(big.rain + big.snow).toBeLessThanOrEqual(90)
  })

  it('slant with the wind, but never far', () => {
    expect(rainSlant(18)).toBeGreaterThan(0)
    expect(Math.abs(rainSlant(1000))).toBeLessThanOrEqual(0.35)
  })
})
