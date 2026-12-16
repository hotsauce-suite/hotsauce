import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  brushOff,
  columns,
  cornerBase,
  DEPTH_MAX,
  deposit,
  FILL_SECONDS,
  freshPile,
  landingAmount,
  newPile,
  relax,
  resized,
  STEP,
  settledPile,
  surface,
} from './snowPhysics'

// docs/PLAN-seasonal-touches.md S10 to S13

const total = (h: Float32Array) => h.reduce((a, b) => a + b, 0)
const seeded = (seed: number) => {
  let s = seed || 1
  return () => {
    s = (s * 16807) % 2147483647
    return s / 2147483647
  }
}
const pileArb = fc
  .record({
    width: fc.integer({ min: 40, max: 900 }),
    radius: fc.integer({ min: 0, max: 30 }),
    seed: fc.integer({ min: 1, max: 1_000_000 }),
    depths: fc.array(fc.float({ min: 0, max: DEPTH_MAX, noNaN: true }), {
      minLength: 1,
      maxLength: 40,
    }),
  })
  .map(({ width, radius, seed, depths }) => {
    const p = newPile(width, radius, seeded(seed))
    for (let i = 0; i < p.h.length; i++) p.h[i] = depths[i % depths.length] ?? 0
    return { p, seed }
  })

describe('snow physics', () => {
  it('S10: the edge follows the rounded corners and is flat between them', () => {
    fc.assert(
      fc.property(fc.integer({ min: 40, max: 900 }), fc.integer({ min: 0, max: 30 }), (w, r) => {
        const b = cornerBase(w, r)
        const n = b.length
        expect(n).toBe(columns(w))
        expect(b[Math.floor(n / 2)]).toBeCloseTo(0, 1)
        expect(b[0]).toBeCloseTo(Math.min(r, w / 2), 0)
        for (let i = 0; i < n; i++) {
          expect(b[i]).toBeGreaterThanOrEqual(0)
          expect(b[i]).toBeCloseTo(b[n - 1 - i] ?? -1, 3)
        }
        // Down toward each end, never back up.
        for (let i = 1; i < n / 2; i++)
          expect(b[i] ?? 0).toBeLessThanOrEqual((b[i - 1] ?? 0) + 1e-6)
      }),
    )
  })

  it('S11: landing snow never piles past the deepest it gets', () => {
    fc.assert(
      fc.property(
        pileArb,
        fc.array(
          fc.tuple(
            fc.float({ min: 0, max: 1, noNaN: true }),
            fc.float({ min: 0, max: 30, noNaN: true }),
          ),
        ),
        ({ p }, drops) => {
          for (const [at, amount] of drops) deposit(p, at * (p.h.length - 1), amount)
          for (const h of p.h) expect(h).toBeLessThanOrEqual(DEPTH_MAX + 1e-4)
        },
      ),
    )
  })

  it('S12: settling keeps every flake: what stays plus what breaks off is what was there', () => {
    fc.assert(
      fc.property(pileArb, ({ p, seed }) => {
        const before = total(p.h)
        const rand = seeded(seed)
        let off = 0
        for (let k = 0; k < 20; k++) for (const c of relax(p, rand)) off += c.mass
        expect(total(p.h) + off).toBeCloseTo(before, 1)
        for (const h of p.h) expect(h).toBeGreaterThanOrEqual(0)
      }),
    )
  })

  it('S12: snow slides off a steep corner and the end lets a clump go once it holds too much', () => {
    const p = newPile(200, 18, () => 0.5)
    p.h.fill(DEPTH_MAX)
    const clumps = Array.from({ length: 30 }, () => relax(p, () => 0.5)).flat()
    expect(clumps.some((c) => c.side === -1)).toBe(true)
    expect(clumps.some((c) => c.side === 1)).toBe(true)
    // The flat middle keeps a deep drift; the steep ends hold far less.
    const mid = Math.floor(p.h.length / 2)
    expect(p.h[mid] ?? 0).toBeGreaterThan(DEPTH_MAX * 0.6)
    expect(surface(p, 0)).toBeGreaterThan(surface(p, mid))
  })

  it('S13: the pointer pushes snow off, and says how much', () => {
    fc.assert(
      fc.property(pileArb, fc.float({ min: 0, max: 1, noNaN: true }), ({ p }, at) => {
        const before = total(p.h)
        const c = Math.round(at * (p.h.length - 1))
        const off = brushOff(p, c)
        expect(total(p.h) + off).toBeCloseTo(before, 2)
        expect(p.h[c] ?? 0).toBeLessThanOrEqual(before)
      }),
    )
  })

  it('S11: a panel starts with a light layer: some snow everywhere along it, far from full', () => {
    const p = freshPile(400, 18)
    const mean = total(p.h) / p.h.length
    expect(mean).toBeGreaterThan(DEPTH_MAX * 0.1)
    expect(mean).toBeLessThan(DEPTH_MAX * 0.3)
    const mid = Math.floor(p.h.length / 2)
    expect(p.h[mid] ?? 0).toBeGreaterThan(1)
  })

  it('S11: steady snow fills a panel in about ten minutes, not in two', () => {
    const width = 400
    const flux = 0.01 // landing flakes per pixel of width per second
    const amount = landingAmount(flux)
    const p = newPile(width, 18, seeded(7))
    const rand = seeded(11)
    const landingsPerSecond = flux * width
    const depthAt = (seconds: number) => {
      for (let t = 0; t < seconds; t++) {
        for (let k = 0; k < landingsPerSecond; k++) deposit(p, rand() * (p.h.length - 1), amount)
        relax(p, rand)
      }
      return total(p.h) / p.h.length
    }
    expect(FILL_SECONDS).toBe(10 * 60)
    expect(depthAt(2 * 60)).toBeLessThan(DEPTH_MAX * 0.3)
    expect(depthAt(FILL_SECONDS - 2 * 60)).toBeGreaterThan(DEPTH_MAX * 0.5)
  })

  it('S5: a settled drift is deep in the middle, within bounds, and keeps its snow when resized', () => {
    const p = settledPile(300, 18)
    const mid = Math.floor(p.h.length / 2)
    expect(p.h[mid] ?? 0).toBeGreaterThan(DEPTH_MAX * 0.5)
    for (const h of p.h) expect(h).toBeLessThanOrEqual(DEPTH_MAX)
    const q = resized(p, 600, 18)
    expect(q.h.length).toBe(columns(600))
    expect(total(q.h) / q.h.length).toBeCloseTo(total(p.h) / p.h.length, 0)
    expect(STEP).toBe(2)
  })
})
