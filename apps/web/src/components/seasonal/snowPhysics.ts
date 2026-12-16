// S10 to S13 (docs/PLAN-seasonal-touches.md): snow that behaves like snow on a panel's rounded
// top. Each panel's top edge is a row of columns, `STEP` pixels apart, each holding a depth of
// snow over the edge's own curve. Flakes add to it, snow steeper than it can hold slides down the
// curve, and what gathers at either end leans out until a clump breaks off. Pure, so it's tested
// without a screen; the 3D layer (Snow3D) only draws it.

/** Pixels between columns. */
export const STEP = 2
/** The deepest snow gets, in pixels: it never covers a panel's title. */
export const DEPTH_MAX = 14
/** S11: about ten minutes of steady snow to fill a panel. */
export const FILL_SECONDS = 10 * 60
/** S11: how full a panel starts when the snow first reaches it: a light dusting, not bare. */
export const START_SHARE = 0.25
/** How much steeper than flat a step between columns can be before snow slides (about 48°). */
const REPOSE = STEP * 1.1
/** Settling: small bumps even out, gentle slopes hold. */
const SETTLE_FREE = STEP * 0.3
const SETTLE_RATE = 0.3
/** Width of one flake's landing, in columns. */
export const SPREAD = 6

export interface Pile {
  /** How far each column's edge sits below the panel's top, following the rounded corners. */
  base: Float32Array
  /** Snow depth on each column. */
  h: Float32Array
  /** How much snow each end holds before a clump breaks off: left, right. */
  hold: [number, number]
}

export interface Clump {
  /** -1 off the left end, 1 off the right. */
  side: -1 | 1
  mass: number
}

export function columns(width: number): number {
  return Math.max(2, Math.round(width / STEP) + 1)
}

/** The panel's top edge below its top, at each column: 0 along the flat, down to `radius` at the ends. */
export function cornerBase(width: number, radius: number, n = columns(width)): Float32Array {
  const r = Math.max(0, Math.min(radius, width / 2))
  const base = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const x = (width * i) / (n - 1)
    const from = x < r ? r - x : x > width - r ? x - (width - r) : 0
    base[i] = r - Math.sqrt(Math.max(0, r * r - from * from))
  }
  return base
}

function newHold(rand: () => number): number {
  return 4 + rand() * 6
}

export function newPile(width: number, radius: number, rand: () => number = Math.random): Pile {
  const base = cornerBase(width, radius)
  return { base, h: new Float32Array(base.length), hold: [newHold(rand), newHold(rand)] }
}

/** The snow's surface at column i, as pixels below the panel's top (negative is above it). */
export function surface(p: Pile, i: number): number {
  return (p.base[i] ?? 0) - (p.h[i] ?? 0)
}

/** A flake (or clump) adds `amount` around column `c`, less as the snow nears its deepest. */
export function deposit(p: Pile, c: number, amount: number, spread = SPREAD): void {
  const n = p.h.length
  const from = Math.max(0, Math.floor(c - spread * 2))
  const to = Math.min(n - 1, Math.ceil(c + spread * 2))
  for (let i = from; i <= to; i++) {
    const h = p.h[i] ?? 0
    const w = Math.exp(-(((i - c) / spread) ** 2))
    p.h[i] = Math.min(DEPTH_MAX, h + amount * w * Math.max(0, 1 - h / DEPTH_MAX))
  }
}

function move(p: Pile, from: number, to: number, amount: number): void {
  const q = Math.min(p.h[from] ?? 0, amount)
  if (q <= 0) return
  p.h[from] = (p.h[from] ?? 0) - q
  p.h[to] = (p.h[to] ?? 0) + q
}

/**
 * One step of settling. Snow slides where it's too steep and evens out small bumps; at each end,
 * once more gathers than the end can hold, a clump breaks off and is returned (S12). Snow is
 * conserved: what's on the pile plus the clumps' mass is what was there before.
 */
export function relax(p: Pile, rand: () => number = Math.random): Clump[] {
  const n = p.h.length
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n - 1; i++) {
      const d = surface(p, i + 1) - surface(p, i)
      if (d > REPOSE) move(p, i, i + 1, (d - REPOSE) * 0.35)
      else if (-d > REPOSE) move(p, i + 1, i, (-d - REPOSE) * 0.35)
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const d = surface(p, i + 1) - surface(p, i)
    const q = Math.max(0, Math.abs(d) - SETTLE_FREE) * SETTLE_RATE
    if (d > 0) move(p, i, i + 1, q)
    else move(p, i + 1, i, q)
  }
  const clumps: Clump[] = []
  const ends: [number, -1 | 1][] = [
    [0, -1],
    [n - 1, 1],
  ]
  ends.forEach(([end, side], k) => {
    if ((p.h[end] ?? 0) <= (p.hold[k] ?? 0)) return
    let mass = 0
    for (let j = 0; j < 4 && j < n; j++) {
      const i = end - side * j
      const take = (p.h[i] ?? 0) * (j ? 0.5 : 0.8)
      p.h[i] = (p.h[i] ?? 0) - take
      mass += take
    }
    clumps.push({ side, mass })
    p.hold[k] = newHold(rand)
  })
  return clumps
}

/** S13: the pointer pushes snow off around column `c`. Returns how much it pushed off. */
export function brushOff(p: Pile, c: number, radius = 6): number {
  let mass = 0
  for (let i = Math.max(0, c - radius); i <= Math.min(p.h.length - 1, c + radius); i++) {
    const take = (p.h[i] ?? 0) * 0.7
    p.h[i] = (p.h[i] ?? 0) - take
    mass += take
  }
  return mass
}

/** S5: a full, settled drift, for Still and for panels that appear while the snow rests. */
export function settledPile(width: number, radius: number, share = 1): Pile {
  const p = newPile(width, radius, () => 0.5)
  const n = p.h.length
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1)
    p.h[i] =
      DEPTH_MAX * share * 0.8 * Math.sin(Math.PI * t) ** 0.3 * (0.9 + 0.1 * Math.sin(i * 0.7))
  }
  for (let k = 0; k < 40; k++) relax(p, () => 0.5)
  return p
}

/** S11: a panel the falling snow reaches for the first time starts with a light, settled layer. */
export function freshPile(width: number, radius: number): Pile {
  return settledPile(width, radius, START_SHARE)
}

/** A panel changed width: keep its snow, stretched to the new columns. */
export function resized(p: Pile, width: number, radius: number): Pile {
  const next = newPile(width, radius)
  const n = next.h.length
  const m = p.h.length
  for (let i = 0; i < n; i++)
    next.h[i] = p.h[Math.min(m - 1, Math.round((i * (m - 1)) / (n - 1)))] ?? 0
  next.hold = p.hold
  return next
}

/**
 * S11: how much one landing flake adds, so that a panel fills in about `FILL_SECONDS` of steady
 * snow. `flux` is landing flakes per pixel of panel width per second.
 */
export function landingAmount(flux: number): number {
  const perColumn = Math.max(1e-6, flux * STEP)
  return DEPTH_MAX / FILL_SECONDS / (perColumn * Math.sqrt(Math.PI) * SPREAD)
}
