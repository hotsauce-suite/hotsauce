// The maths of settled snow (docs/PLAN-seasonal-touches.md S3, S6): a drift on top of a panel is a
// row of heights, one per DRIFT_STEP pixels. Pure, so it is easy to test.

export const DRIFT_STEP = 2
/** The tallest a drift grows, in pixels. */
export const DRIFT_MAX = 8
/** How many columns a drift takes to round off at each end. */
const ROUNDING = 6

export function driftColumns(width: number): number {
  return Math.max(1, Math.ceil(width / DRIFT_STEP))
}

/** The most snow column `i` of `n` can hold: full in the middle, rounding off at both ends. */
export function capAt(i: number, n: number): number {
  if (n <= 1) return 0
  return DRIFT_MAX * Math.max(0, Math.min(1, i / ROUNDING, (n - 1 - i) / ROUNDING))
}

/** A flake lands on column `i`: most of it there, some on its neighbours, none past the cap. */
export function settle(h: Float32Array, i: number, amount: number): void {
  for (let k = -2; k <= 2; k++) {
    const j = i + k
    if (j < 0 || j >= h.length) continue
    h[j] = Math.min(capAt(j, h.length), (h[j] ?? 0) + amount / (1 + Math.abs(k)))
  }
}

/** The pointer passes: snow within `radius` columns of `i` is swept away. */
export function brush(h: Float32Array, i: number, radius: number): void {
  for (let j = Math.max(0, i - radius); j <= Math.min(h.length - 1, i + radius); j++) {
    h[j] = Math.max(0, (h[j] ?? 0) - 2.5)
  }
}

/** The drift Still shows, and what Auto starts from: a full, gently uneven cap. */
export function fullDrift(n: number, share = 1): Float32Array {
  const h = new Float32Array(n)
  for (let i = 0; i < n; i++) h[i] = capAt(i, n) * share * (0.82 + 0.12 * Math.sin(i * 0.37))
  return h
}

/** The same drift for a panel that changed width. */
export function resample(h: Float32Array, n: number): Float32Array {
  const out = new Float32Array(n)
  if (h.length === 0) return out
  for (let i = 0; i < n; i++) {
    const from = h[Math.min(h.length - 1, Math.floor((i / n) * h.length))]
    out[i] = Math.min(capAt(i, n), from ?? 0)
  }
  return out
}

/** S6: how many flakes a window this size gets: a light fall, at most 60 (120 on a snow day). */
export function flakeBudget(width: number, height: number, heavy: boolean): number {
  const per = heavy ? 9000 : 18000
  return Math.max(0, Math.min(heavy ? 120 : 60, Math.round((width * height) / per)))
}
