// When Year in review is offered on Today and in Settings (docs/PLAN-year-in-review.md R11), and
// the member's dismissal for it: saved per account on the server and cached per member on this
// device so once dismissed it never pops up again on any device.

import { useSyncExternalStore } from 'react'

export const RECAP_BANNER_LEGACY_KEY = 'hotsauce.recap-banner-hidden'

/** The year to offer on `now`'s local day: this year in December, last year through January 31. */
export function recapSeasonYear(now: Date): number | null {
  const month = now.getMonth()
  if (month === 11) return now.getFullYear()
  if (month === 0) return now.getFullYear() - 1
  return null
}

function isYear(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 2000 && value <= 2100
}

function parseYears(raw: string | null): number[] {
  if (!raw) return []
  const asSingle = Number(raw)
  if (isYear(asSingle)) return [asSingle]
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) return [...new Set(parsed.filter(isYear))].sort((a, b) => a - b)
  } catch {
    // Ignore malformed storage values.
  }
  return []
}

function readStoredYears(storageKey: string): number[] {
  try {
    return parseYears(localStorage.getItem(storageKey))
  } catch {
    return []
  }
}

function writeStoredYears(storageKey: string, years: Iterable<number>): boolean {
  const sorted = [...new Set([...years].filter(isYear))].sort((a, b) => a - b)
  try {
    if (sorted.length === 0) localStorage.removeItem(storageKey)
    else localStorage.setItem(storageKey, JSON.stringify(sorted))
    return true
  } catch {
    // Private windows: in-memory state still hides it and the server still saves it.
    return false
  }
}

const listeners = new Set<() => void>()
let key = RECAP_BANNER_LEGACY_KEY
let pendingKey: string | null = null
let unsaved = new Set<number>()
/** Per-user dismissals still awaiting server confirmation, kept in memory if localStorage fails. */
const pendingByUser = new Map<string, Set<number>>()
let saveDismissal: ((year: number) => void) | undefined

function notify(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Bind the device cache to one member. Merges server-saved dismissals with any local or legacy
 * dismissal and flushes pending dismissals to the server (retrying on reconnect).
 */
export function bindRecapBanner(
  user: string,
  saved: readonly number[] | undefined,
  save: (year: number) => Promise<unknown>,
): () => void {
  const userKey = `${RECAP_BANNER_LEGACY_KEY}:${user}`
  const userPendingKey = `${userKey}:pending`
  key = userKey
  pendingKey = userPendingKey
  unsaved = new Set<number>()

  const pending = pendingByUser.get(user) ?? new Set<number>()
  pendingByUser.set(user, pending)
  for (const year of readStoredYears(userPendingKey)) pending.add(year)

  let legacyYears: number[] = []
  try {
    legacyYears = parseYears(localStorage.getItem(RECAP_BANNER_LEGACY_KEY))
    if (legacyYears.length > 0) localStorage.removeItem(RECAP_BANNER_LEGACY_KEY)
  } catch {
    // Account preferences still work without local storage.
  }

  const savedSet = new Set<number>((saved ?? []).filter(isYear))
  for (const year of legacyYears) {
    if (!savedSet.has(year)) pending.add(year)
  }
  // Remove any pending years the server already confirmed.
  for (const year of savedSet) pending.delete(year)
  if (pending.size === 0) pendingByUser.delete(user)

  const merged = new Set<number>([...readStoredYears(userKey), ...savedSet, ...pending])
  if (!writeStoredYears(userKey, merged)) {
    for (const year of merged) unsaved.add(year)
  }
  writeStoredYears(userPendingKey, pending)

  let active = true
  let flushing = false
  const flush = async () => {
    // Wait for a live server session before pushing queued dismissals.
    if (saved === undefined || flushing || pending.size === 0 || !active) return
    flushing = true
    try {
      while (active && pending.size > 0) {
        const next = pending.values().next().value as number
        try {
          await save(next)
          if (!active) return
          savedSet.add(next)
          pending.delete(next)
          if (pending.size === 0) pendingByUser.delete(user)
          writeStoredYears(userPendingKey, pending)
        } catch {
          // Retry on reconnect or next sign-in.
          break
        }
      }
    } finally {
      flushing = false
    }
  }

  saveDismissal = (year) => {
    if (!isYear(year)) return
    const current = new Set<number>([...readStoredYears(userKey), ...unsaved, year])
    if (!writeStoredYears(userKey, current)) unsaved.add(year)
    if (!savedSet.has(year)) {
      pending.add(year)
      pendingByUser.set(user, pending)
      writeStoredYears(userPendingKey, pending)
    }
    notify()
    void flush()
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key !== userKey) return
    notify()
  }

  notify()
  void flush()
  window.addEventListener('online', flush)
  window.addEventListener('storage', onStorage)
  return () => {
    active = false
    window.removeEventListener('online', flush)
    window.removeEventListener('storage', onStorage)
    saveDismissal = undefined
    key = RECAP_BANNER_LEGACY_KEY
    pendingKey = null
    unsaved = new Set<number>()
  }
}

export function bannerHidden(year: number): boolean {
  if (unsaved.has(year)) return true
  if (readStoredYears(key).includes(year)) return true
  if (pendingKey && readStoredYears(pendingKey).includes(year)) return true
  return false
}

export function hideBanner(year: number): void {
  if (!isYear(year)) return
  if (saveDismissal) {
    saveDismissal(year)
    return
  }
  const current = new Set<number>([...readStoredYears(key), ...unsaved, year])
  if (!writeStoredYears(key, current)) unsaved.add(year)
  notify()
}

export function useRecapBannerHidden(year: number | null): boolean {
  return useSyncExternalStore(
    subscribe,
    () => (year === null ? true : bannerHidden(year)),
    () => true,
  )
}

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
]

/** "1,234". */
export function count(n: number): string {
  return n.toLocaleString('en-US')
}

/** 95 → "1 hour 35 min"; 600 → "10 hours". */
export function hoursLabel(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = Math.round(minutes % 60)
  if (h === 0) return `${m} min`
  const hours = `${count(h)} ${h === 1 ? 'hour' : 'hours'}`
  return m === 0 || h >= 10 ? hours : `${hours} ${m} min`
}

/** "recap-2026-people.png". */
export function imageName(year: number, card: string): string {
  return `year-in-review-${year}-${card
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}.png`
}
