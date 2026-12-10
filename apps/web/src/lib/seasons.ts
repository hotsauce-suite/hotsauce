// Seasonal touches (docs/PLAN-seasonal-touches.md): which season it is where the member is, and
// how they want it shown. Per device, like Today's sky. Pure date rules sit at the top so they are
// easy to test; the stored choice and the hook follow.

import { useSyncExternalStore } from 'react'

export type SeasonalChoice = 'auto' | 'still' | 'off'
/** What is actually shown right now: moving, drawn but still, or nothing. */
export type SeasonalLook = 'auto' | 'still' | 'off'

export const SEASONAL_KEY = 'hotsauce:seasonal'
/** Sent on `window` when the choice changes. */
export const SEASONAL_CHOSEN = 'hotsauce:seasonal-chosen'

export const SEASONAL_CHOICES: { value: SeasonalChoice; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'still', label: 'Still' },
  { value: 'off', label: 'Off' },
]

/** S2: winter by the local calendar, Dec–Feb in the north and Jun–Aug in the south. */
export function winterAt(now: Date, lat: number | null): boolean {
  const month = now.getMonth()
  const south = lat !== null && lat < 0
  return south ? month >= 5 && month <= 7 : month === 11 || month <= 1
}

/** S2: the string lights hang from Dec 10 to Jan 6, in both hemispheres. */
export function lightsAt(now: Date): boolean {
  const month = now.getMonth()
  const day = now.getDate()
  return (month === 11 && day >= 10) || (month === 0 && day <= 6)
}

/** S4: whether a MET Norway weather symbol (what Today shows) is snow or sleet. */
export function snowingIn(symbol: string | null): boolean {
  return symbol !== null && /snow|sleet/.test(symbol)
}

/** S1: the look in effect from the member's choice, the small touches switch and the device. */
export function lookFor(choice: SeasonalChoice, delight: boolean, reduced: boolean): SeasonalLook {
  if (!delight || choice === 'off') return 'off'
  if (choice === 'still' || reduced) return 'still'
  return 'auto'
}

const listeners = new Set<() => void>()
/** The choice when storage can't hold it (a private window): it lasts until the page reloads. */
let unsaved: SeasonalChoice | null = null

function isChoice(value: unknown): value is SeasonalChoice {
  return value === 'auto' || value === 'still' || value === 'off'
}

export function readSeasonal(): SeasonalChoice {
  if (unsaved) return unsaved
  try {
    const stored = localStorage.getItem(SEASONAL_KEY)
    return isChoice(stored) ? stored : 'auto'
  } catch {
    return 'auto'
  }
}

export function writeSeasonal(choice: SeasonalChoice): void {
  try {
    if (choice === 'auto') localStorage.removeItem(SEASONAL_KEY)
    else localStorage.setItem(SEASONAL_KEY, choice)
    unsaved = null
  } catch {
    unsaved = choice
  }
  for (const listener of listeners) listener()
  try {
    window.dispatchEvent(new Event(SEASONAL_CHOSEN))
  } catch {
    // No window (a worker).
  }
}

/** Reads the choice again (tests, after storage was cleared). */
export function reloadSeasonal(): void {
  unsaved = null
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useSeasonalChoice(): SeasonalChoice {
  return useSyncExternalStore(subscribe, readSeasonal)
}
