// The sky in 3D, as plain numbers (docs/PLAN-today-sky.md R11 to R14), kept apart from three.js so
// it can be tested without a graphics chip.

import type { SkyPhase } from './sunMoon'
import type { SkyWeatherKind } from './TodaySky'

export interface Wind {
  /** Metres a second. */
  speed: number
  /** Compass degrees the wind blows from (270 = from the west). */
  from: number
}

/** R13: how fast clouds cross the band, in pixels a second; positive is to the right (east). */
export const WIND_MIN_PX = 2
export const WIND_MAX_PX = 18
const CALM_PX = 5

export function cloudDrift(wind: Wind | null): number {
  if (!wind || !Number.isFinite(wind.speed) || !Number.isFinite(wind.from)) return CALM_PX
  // Blowing from the west pushes east: the east-west part of where it's heading.
  const east = -Math.sin((wind.from * Math.PI) / 180)
  const px = Math.min(WIND_MAX_PX, Math.max(WIND_MIN_PX, Math.abs(wind.speed) * 1.6))
  // A wind straight from the north or south still moves the clouds a little, to the east.
  if (Math.abs(east) < 0.15) return WIND_MIN_PX
  return Math.sign(east) * Math.max(WIND_MIN_PX, px * Math.abs(east))
}

/**
 * R11: where the sunlight comes from, seen from in front of the moon (z toward the viewer), for
 * the moon's age in its cycle (0 new, 0.5 full). Waxing moons are lit on the right.
 */
export function moonLight(age: number): [number, number, number] {
  const a = 2 * Math.PI * age
  return [Math.sin(a), 0, -Math.cos(a)]
}

/** The share of the moon's disc a light from `dir` lights, as the viewer sees it. */
export function litShare(dir: [number, number, number]): number {
  return (1 + dir[2]) / 2
}

/** R12: how bright the stars are at each time of day. */
export function starBrightness(phase: SkyPhase): number {
  return phase === 'night' ? 1 : phase === 'dusk' ? 0.45 : phase === 'dawn' ? 0.15 : 0
}

/** R12: degrees a second the stars turn about their pole: slow enough to notice only over time. */
export const STAR_TURN_DEG_S = 0.25

export interface CloudPlan {
  count: number
  /** 0 to 1: how far toward rain-grey the clouds are. */
  grey: number
  /** How big, relative to the band's height. */
  scale: number
}

/** R13: how many clouds, how big and how grey, from the weather the header shows. */
export function cloudPlan(w: SkyWeatherKind): CloudPlan {
  if (w.clouds === 0) return { count: 0, grey: 0, scale: 1 }
  const wet = w.rain || w.snow
  if (w.clouds === 1) return { count: 3, grey: 0, scale: 0.9 }
  return { count: wet ? 7 : 6, grey: wet ? 0.55 : 0.2, scale: 1.15 }
}

/** R13: cloud colour for the time of day, mixed toward grey on wet days. RGB 0 to 1. */
export function cloudTint(phase: SkyPhase, grey: number): [number, number, number] {
  const base: Record<SkyPhase, [number, number, number]> = {
    day: [1, 1, 1],
    dawn: [1, 0.88, 0.84],
    dusk: [0.98, 0.8, 0.78],
    night: [0.42, 0.46, 0.58],
  }
  const g: [number, number, number] = phase === 'night' ? [0.3, 0.32, 0.38] : [0.62, 0.65, 0.7]
  const b = base[phase]
  return [0, 1, 2].map((i) => (b[i] ?? 1) + ((g[i] ?? 0.6) - (b[i] ?? 1)) * grey) as [
    number,
    number,
    number,
  ]
}

/** R14: rain streaks and snowflakes inside the band, scaled to its area and capped. */
export function precipitationCount(w: SkyWeatherKind, width: number, height: number) {
  const area = Math.max(0, width) * Math.max(0, height)
  const n = Math.min(90, Math.round(area / 900))
  const both = w.rain && w.snow
  return {
    rain: w.rain ? (both ? Math.round(n / 2) : n) : 0,
    snow: w.snow ? (both ? Math.round(n / 2) : Math.round(n * 0.7)) : 0,
  }
}

/** R14: a rain streak's slant, as pixels across per pixel down, from the clouds' drift. */
export function rainSlant(drift: number): number {
  return Math.max(-0.35, Math.min(0.35, drift / 40))
}
