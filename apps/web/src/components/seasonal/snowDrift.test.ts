import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  brush,
  capAt,
  DRIFT_MAX,
  driftColumns,
  flakeBudget,
  fullDrift,
  resample,
  settle,
} from './snowDrift'

// docs/PLAN-seasonal-touches.md S3, S6

const width = fc.integer({ min: 1, max: 2400 })

describe('snow drifts', () => {
  it('S3: no amount of snow piles past the cap, and the ends stay rounded', () => {
    fc.assert(
      fc.property(
        width,
        fc.array(fc.tuple(fc.nat(), fc.double({ min: 0, max: 5, noNaN: true }))),
        (w, falls) => {
          const n = driftColumns(w)
          const h = new Float32Array(n)
          for (const [at, amount] of falls) settle(h, at % n, amount)
          for (let i = 0; i < n; i++) {
            expect(h[i]).toBeGreaterThanOrEqual(0)
            expect(h[i]).toBeLessThanOrEqual(capAt(i, n) + 1e-6)
            expect(h[i]).toBeLessThanOrEqual(DRIFT_MAX)
          }
          expect(h[0]).toBe(0)
          expect(h[n - 1]).toBe(0)
        },
      ),
    )
  })

  it('S3: snow lands where the flake falls and spreads to its neighbours', () => {
    const h = new Float32Array(40)
    settle(h, 20, 2)
    expect(h[20]).toBe(2)
    expect(h[19]).toBe(1)
    expect(h[22]).toBeCloseTo(2 / 3)
    expect(h[23]).toBe(0)
  })

  it('S3: the pointer sweeps snow away, never below zero', () => {
    fc.assert(
      fc.property(width, fc.nat(), fc.integer({ min: 0, max: 20 }), (w, at, r) => {
        const n = driftColumns(w)
        const h = fullDrift(n)
        const before = Float32Array.from(h)
        brush(h, at % n, r)
        for (let i = 0; i < n; i++) {
          expect(h[i]).toBeGreaterThanOrEqual(0)
          expect(h[i]).toBeLessThanOrEqual(before[i] ?? 0)
        }
      }),
    )
  })

  it('S5: the still drift is full but within the cap; a resized panel keeps its snow', () => {
    fc.assert(
      fc.property(width, width, (a, b) => {
        const h = fullDrift(driftColumns(a))
        const r = resample(h, driftColumns(b))
        expect(r.length).toBe(driftColumns(b))
        r.forEach((v, i) => {
          expect(v).toBeLessThanOrEqual(capAt(i, r.length) + 1e-6)
        })
      }),
    )
    const mid = fullDrift(200)[100]
    expect(mid).toBeGreaterThan(DRIFT_MAX * 0.6)
  })

  it('S6: a light fall is at most 60 flakes, a snow day at most 120', () => {
    fc.assert(
      fc.property(fc.nat(8000), fc.nat(5000), (w, h) => {
        expect(flakeBudget(w, h, false)).toBeLessThanOrEqual(60)
        expect(flakeBudget(w, h, true)).toBeLessThanOrEqual(120)
        expect(flakeBudget(w, h, true)).toBeGreaterThanOrEqual(flakeBudget(w, h, false))
      }),
    )
    expect(flakeBudget(1440, 900, false)).toBe(60)
    expect(flakeBudget(390, 844, false)).toBe(18)
  })
})
