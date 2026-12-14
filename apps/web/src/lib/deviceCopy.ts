// A copy on the device of what the member reads (docs/PLAN-offline.md, step B).
//
// Every successful GET to a kept address is stored for the member who asked; a GET that can't
// reach the server answers from that copy instead of failing. The store is IndexedDB
// (`hotsauce-device-copy`), capped at 50 MB with the least recently used dropped first, and wiped
// at sign-out. Every access is best-effort: without IndexedDB the app behaves as in step A.

import { useSyncExternalStore } from 'react'

const DB_NAME = 'hotsauce-device-copy'
const DB_VERSION = 1
const STORE = 'copies'
export const COPY_CAP_BYTES = 50 * 1024 * 1024
export const COPY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const OFF_KEY = 'hotsauce.device-copy.off'

export interface CopyRecord {
  /** `${owner} ${address}` */
  key: string
  owner: string
  address: string
  body: unknown
  savedAt: number
  usedAt: number
  bytes: number
}

/**
 * Kept addresses (B1). Only reads that show the member's own work: never AI, chat, search,
 * shares, history, settings or anything with a secret in it.
 */
const KEPT: RegExp[] = [
  /^\/api\/me$/,
  /^\/api\/recents$/,
  /^\/api\/stars$/,
  /^\/api\/today$/,
  /^\/api\/today\/layout$/,
  /^\/api\/tasks$/,
  /^\/api\/tasks\/(projects|people|sections)$/,
  /^\/api\/tasks\/[^/]+\/[^/]+$/,
  /^\/api\/notes$/,
  /^\/api\/notes\/labels$/,
  /^\/api\/notes\/[^/]+\/[^/]+$/,
  /^\/api\/links$/,
  /^\/api\/links\/tags$/,
  /^\/api\/links\/[^/]+\/[^/]+$/,
  /^\/api\/meetings$/,
  /^\/api\/meetings\/folders$/,
  /^\/api\/spaces\/[^/]+\/(tree|file)$/,
]

/** Query values that move with the clock: kept in the address only as "*", so yesterday's copy
 * of "due today" still answers today, labelled with its time (B3). */
const VOLATILE = new Set([
  'from',
  'to',
  'date',
  'tz',
  'now',
  'due_before',
  'due_after',
  'done_since',
])

export function isKept(path: string): boolean {
  return KEPT.some((re) => re.test(path))
}

/** The address a copy is stored under: the path plus its query, sorted, with clock values as
 * "*". A file read at an older version (`ref`) is history, never kept. */
export function copyAddress(path: string, query?: Record<string, unknown>): string | null {
  if (!isKept(path)) return null
  const entries = Object.entries(query ?? {})
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]): [string, string] => [k, VOLATILE.has(k) ? '*' : String(v)])
  if (entries.some(([k]) => k === 'ref')) return null
  const sorted = [...entries].sort(([a], [b]) => a.localeCompare(b))
  const qs = new URLSearchParams(sorted).toString()
  return qs ? `${path}?${qs}` : path
}

// ---- Whose copy ----

let owner: string | null = null
let waiting: Array<(who: string | null) => void> = []

/** The member the server says is signed in (set when /api/me answers from the server). Copies
 * are stored only for them; cleared at sign-out. */
export function setCopyOwner(userId: string | null): void {
  owner = userId
  const resolve = waiting
  waiting = []
  for (const r of resolve) r(userId)
}

/**
 * The member to keep an answer for: now, or once /api/me has answered (a screen's first reads
 * race it). Null when nobody is said to be signed in within `ms`, or sign-out came first.
 */
export function copyOwnerSoon(ms = 30_000): Promise<string | null> {
  if (owner) return Promise.resolve(owner)
  return new Promise((resolve) => {
    const done = (who: string | null) => {
      clearTimeout(timer)
      resolve(who)
    }
    const timer = setTimeout(() => {
      waiting = waiting.filter((w) => w !== done)
      resolve(null)
    }, ms)
    waiting.push(done)
  })
}

export function copyOwner(): string | null {
  return owner
}

// ---- The admin switch (B10) ----

export function copiesAllowed(): boolean {
  try {
    return localStorage.getItem(OFF_KEY) !== '1'
  } catch {
    return true
  }
}

/** The organization's "Keep copies on devices" switch, as the server last said. Off wipes. */
export function setCopiesAllowed(on: boolean): void {
  try {
    if (on) localStorage.removeItem(OFF_KEY)
    else localStorage.setItem(OFF_KEY, '1')
  } catch {
    // No storage: the copy follows the server's answer on this page only.
  }
  if (!on) void wipeCopies()
}

// ---- Storage ----

let dbPromise: Promise<IDBDatabase | null> | null = null

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  dbPromise ??= new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' })
      }
      req.onsuccess = () => {
        const db = req.result
        // Another tab wiping the copy (sign-out) asks this one to let go.
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        resolve(db)
      }
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbPromise
}

function run<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (!db) return resolve(undefined)
        try {
          const tx = db.transaction(STORE, mode)
          const req = fn(tx.objectStore(STORE))
          tx.oncomplete = () => resolve(req ? req.result : undefined)
          tx.onerror = () => resolve(undefined)
          tx.onabort = () => resolve(undefined)
        } catch {
          resolve(undefined)
        }
      }),
  )
}

function sizeOf(body: unknown): number {
  try {
    return JSON.stringify(body)?.length ?? 0
  } catch {
    return 0
  }
}

let writes = 0

/** Keeps a server answer for `who` at `address`. Never throws. */
export async function keepCopy(
  who: string,
  address: string,
  body: unknown,
  now = Date.now(),
): Promise<void> {
  if (!copiesAllowed()) return
  const bytes = sizeOf(body)
  if (bytes === 0 || bytes > COPY_CAP_BYTES / 4) return
  const record: CopyRecord = {
    key: `${who} ${address}`,
    owner: who,
    address,
    body,
    savedAt: now,
    usedAt: now,
    bytes,
  }
  await run('readwrite', (store) => store.put(record))
  writes += 1
  if (writes % 20 === 1) void pruneCopies(now)
}

/** The kept answer for `who` at `address`, or null. Marks it used. */
export async function readCopy(
  who: string,
  address: string,
  now = Date.now(),
): Promise<CopyRecord | null> {
  if (!copiesAllowed()) return null
  const record = await run<CopyRecord>('readonly', (store) => store.get(`${who} ${address}`))
  if (!record || record.owner !== who) return null
  void run('readwrite', (store) => store.put({ ...record, usedAt: now }))
  return record
}

/** Every copy kept for `who` (offline search, B9). */
export async function copiesFor(who: string): Promise<CopyRecord[]> {
  if (!copiesAllowed()) return []
  const all = (await run<CopyRecord[]>('readonly', (store) => store.getAll())) ?? []
  return all.filter((r) => r.owner === who)
}

/** Drops copies unused for 30 days, then the least recently used until under the cap (B5). */
export async function pruneCopies(now = Date.now(), cap = COPY_CAP_BYTES): Promise<void> {
  const all = (await run<CopyRecord[]>('readonly', (store) => store.getAll())) ?? []
  const drop = new Set<string>()
  let total = 0
  for (const r of all) {
    if (now - r.usedAt > COPY_MAX_AGE_MS) drop.add(r.key)
    else total += r.bytes
  }
  const byUse = all.filter((r) => !drop.has(r.key)).sort((a, b) => a.usedAt - b.usedAt)
  for (const r of byUse) {
    if (total <= cap) break
    drop.add(r.key)
    total -= r.bytes
  }
  if (drop.size === 0) return
  await run('readwrite', (store) => {
    for (const key of drop) store.delete(key)
  })
}

/** How much the copy holds (Kept on this device). */
export async function copySize(): Promise<{ items: number; bytes: number }> {
  const all = (await run<CopyRecord[]>('readonly', (store) => store.getAll())) ?? []
  return { items: all.length, bytes: all.reduce((n, r) => n + r.bytes, 0) }
}

/** Removes every copy on this device (sign-out, B6; the admin switch, B10). */
export async function wipeCopies(): Promise<void> {
  clearServed()
  await run('readwrite', (store) => store.clear())
}

/** Removes copies kept for anyone but `who`: another member signed in on this device. */
export async function keepOnly(who: string): Promise<void> {
  const all = (await run<CopyRecord[]>('readonly', (store) => store.getAll())) ?? []
  const others = all.filter((r) => r.owner !== who)
  if (others.length === 0) return
  await run('readwrite', (store) => {
    for (const r of others) store.delete(r.key)
  })
}

/** Asks the browser not to clear the copy under storage pressure (B5). */
export function askToKeepStorage(): void {
  try {
    void navigator.storage?.persist?.().catch(() => {})
  } catch {
    // Not offered: the browser may clear it, and the app fetches again online.
  }
}

// ---- What this screen shows from the device (B3) ----

const fromDevice = new WeakSet<object>()
const served = new Map<string, number>()
let missed = 0
const listeners = new Set<() => void>()

/** What this screen read from the device: the oldest copy's time, and how many kept reads had
 * no copy at all. */
export interface ScreenCopies {
  since: number | null
  missed: number
}

let snapshot: ScreenCopies = { since: null, missed: 0 }

function emit(): void {
  snapshot = { since: served.size ? Math.min(...served.values()) : null, missed }
  for (const l of listeners) l()
}

/** Called by the API client when it answers from the copy. */
export function noteServed(record: CopyRecord): void {
  if (record.body && typeof record.body === 'object') fromDevice.add(record.body)
  served.set(record.address, record.savedAt)
  emit()
}

/** Called by the API client when a kept read couldn't reach the server and had no copy. */
export function noteMissed(): void {
  missed += 1
  emit()
}

/** Whether an API answer came from the device copy rather than the server. */
export function isFromDevice(body: unknown): boolean {
  return typeof body === 'object' && body !== null && fromDevice.has(body)
}

/** Forget what was shown from the device: on a new screen and when the connection is back. */
export function clearServed(): void {
  if (served.size === 0 && missed === 0) return
  served.clear()
  missed = 0
  emit()
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** What this screen has shown from the device since it opened. */
export function useScreenCopies(): ScreenCopies {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  )
}

/** Tests: close and forget the database handle and the screen's state. */
export async function resetDeviceCopyForTests(): Promise<void> {
  const db = await dbPromise
  db?.close()
  dbPromise = null
  owner = null
  waiting = []
  writes = 0
  served.clear()
  missed = 0
  snapshot = { since: null, missed: 0 }
  try {
    localStorage.removeItem(OFF_KEY)
  } catch {
    // ignore
  }
}

export const DEVICE_COPY_DB = DB_NAME
