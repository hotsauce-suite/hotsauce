// Seasonal touches (docs/PLAN-seasonal-touches.md): which season it is where the member is, and
// how they want it shown. Saved per member, cached on this device. Pure date rules sit at the top so they are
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

let key = SEASONAL_KEY
let saveChoice: ((choice: SeasonalChoice) => void) | undefined

/** Bind the device cache to one member. Only explicit picks are sent to the server. */
export function bindSeasonal(
  user: string,
  saved: SeasonalChoice | null | undefined,
  save: (choice: SeasonalChoice) => Promise<unknown>,
) {
  key = `${SEASONAL_KEY}:${user}`
  const pendingKey = `${key}:pending`
  let pending: SeasonalChoice | null = null
  let legacy: string | null = null
  try {
    const queued = localStorage.getItem(pendingKey)
    if (isChoice(queued)) pending = queued
    legacy = localStorage.getItem(SEASONAL_KEY)
    localStorage.removeItem(SEASONAL_KEY)
  } catch {
    // Account preferences still work without local storage.
  }
  let saving = false
  let active = true
  const flush = async () => {
    // An offline shell only knows who last used the device. Wait for a live session.
    if (saved === undefined || saving || !pending || !active) return
    saving = true
    const choice = pending
    try {
      await save(choice)
      if (pending === choice) {
        pending = null
        if (localStorage.getItem(pendingKey) === choice) localStorage.removeItem(pendingKey)
      }
    } catch {
      // Retry on reconnect or next sign-in.
    } finally {
      saving = false
      if (pending && pending !== choice) void flush()
    }
  }
  saveChoice = (choice) => {
    pending = choice
    try {
      localStorage.setItem(pendingKey, choice)
    } catch {
      // Still send the choice when storage is blocked.
    }
    void flush()
  }
  unsaved = null
  const migrate = saved == null && !pending && isChoice(legacy) ? legacy : null
  cacheSeasonal(pending ?? saved ?? migrate ?? readSeasonal())
  if (migrate) saveChoice(migrate)
  else void flush()
  window.addEventListener('online', flush)
  return () => {
    active = false
    window.removeEventListener('online', flush)
    saveChoice = undefined
    key = SEASONAL_KEY
    unsaved = null
  }
}

export function readSeasonal(): SeasonalChoice {
  if (unsaved) return unsaved
  try {
    const stored = localStorage.getItem(key)
    return isChoice(stored) ? stored : 'auto'
  } catch {
    return 'auto'
  }
}

export function writeSeasonal(choice: SeasonalChoice): void {
  cacheSeasonal(choice)
  saveChoice?.(choice)
}

function cacheSeasonal(choice: SeasonalChoice) {
  try {
    if (choice === 'auto') localStorage.removeItem(key)
    else localStorage.setItem(key, choice)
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
