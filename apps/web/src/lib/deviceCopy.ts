// A copy on the device of what the member reads (docs/PLAN-offline.md, step B).
//
// Every successful GET to a kept address is stored for the member who asked; a GET that can't
// reach the server answers from that copy instead of failing. The store is IndexedDB
// (`hotsauce-device-copy`): small `meta` rows (owner, size, last use) that pruning and sizing read,
// and the answers' text in `bodies`, read only to answer or search. Capped at 50 MB with the least
// recently used dropped first, and wiped at sign-out. Every access is best-effort: without
// IndexedDB the app behaves as in step A.

import { useSyncExternalStore } from 'react'

const DB_NAME = 'hotsauce-device-copy'
const DB_VERSION = 2
const META = 'meta'
const BODIES = 'bodies'
export const COPY_CAP_BYTES = 50 * 1024 * 1024
export const COPY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const OFF_KEY = 'hotsauce.device-copy.off'
const PRUNE_EVERY = 50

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

interface MetaRow {
  key: string
  owner: string
  address: string
  savedAt: number
  usedAt: number
  bytes: number
}

interface BodyRow {
  key: string
  text: string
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

/** Reads the shell makes on every screen: they say nothing about whether this screen opened. */
const SHELL = new Set(['/api/me', '/api/recents', '/api/stars'])

export function isKept(path: string): boolean {
  return KEPT.some((re) => re.test(path))
}

const DAY_MS = 86_400_000
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

function localDay(d: Date): number {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
}

/** A date-only value as days from today ("d+0" is today, "d-1" yesterday), so today's view
 * still matches tomorrow while different ranges stay apart. */
function relativeDate(value: string, now: Date): string {
  const [y, m, d] = value.split('-').map(Number)
  const days = Math.round((Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1) - localDay(now)) / DAY_MS)
  return `d${days >= 0 ? '+' : ''}${days}`
}

/**
 * The address a copy is stored under: the path plus its query, sorted. Today's day window and
 * the rolling "done since" are kept as "*"; other dates as days from today. Never kept: a file
 * read at an older version (`ref`, history) or a typed search (`q`).
 */
export function copyAddress(
  path: string,
  query?: Record<string, unknown>,
  now = new Date(),
): string | null {
  if (!isKept(path)) return null
  const entries = Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== null)
  if (entries.some(([k, v]) => k === 'ref' || (k === 'q' && String(v).trim() !== ''))) return null
  const today = path === '/api/today'
  const mapped = entries.map(([k, v]): [string, string] => {
    const value = String(v)
    if ((today && (k === 'from' || k === 'to' || k === 'date')) || k === 'tz' || k === 'now')
      return [k, '*']
    if (k === 'done_since') return [k, '*']
    if (DATE_ONLY.test(value)) return [k, relativeDate(value, now)]
    return [k, value]
  })
  const sorted = mapped.sort(([a], [b]) => a.localeCompare(b))
  const qs = new URLSearchParams(sorted).toString()
  return qs ? `${path}?${qs}` : path
}

// ---- Whose copy ----

let owner: string | null = null
/** Moves on at every sign-out and wipe: an answer asked for before it is never kept after. */
let epoch = 0
let waiting: Array<(who: string | null) => void> = []

/** The member the server says is signed in (set when /api/me answers from the server). Copies
 * are stored only for them; cleared at sign-out. */
export function setCopyOwner(userId: string | null): void {
  if (userId === null) epoch += 1
  owner = userId
  const resolve = waiting
  waiting = []
  for (const r of resolve) r(userId)
}

export function copyOwner(): string | null {
  return owner
}

/** Taken when a request starts; a keep with an older one is dropped. */
export function copyEpoch(): number {
  return epoch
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
  const was = copiesAllowed()
  try {
    if (on) localStorage.removeItem(OFF_KEY)
    else localStorage.setItem(OFF_KEY, '1')
  } catch {
    // No storage: the copy follows the server's answer on this page only.
  }
  if (!on && was) void wipeCopies()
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
        if (db.objectStoreNames.contains('copies')) db.deleteObjectStore('copies')
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'key' })
        if (!db.objectStoreNames.contains(BODIES)) db.createObjectStore(BODIES, { keyPath: 'key' })
      }
      req.onsuccess = () => {
        const db = req.result
        // Another tab wiping the copy (sign-out) asks this one to let go; Safari and WKWebView
        // also close connections after the app sits in the background.
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        db.onclose = () => {
          dbPromise = null
        }
        resolve(db)
      }
      req.onerror = () => {
        dbPromise = null
        resolve(null)
      }
      req.onblocked = () => {
        dbPromise = null
        resolve(null)
      }
    } catch {
      dbPromise = null
      resolve(null)
    }
  })
  return dbPromise
}

type Stores = { meta: IDBObjectStore; bodies: IDBObjectStore }

function run<T>(
  mode: IDBTransactionMode,
  fn: (stores: Stores) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (!db) return resolve(undefined)
        try {
          const tx = db.transaction([META, BODIES], mode)
          const req = fn({ meta: tx.objectStore(META), bodies: tx.objectStore(BODIES) })
          tx.oncomplete = () => resolve(req ? req.result : undefined)
          tx.onerror = () => resolve(undefined)
          tx.onabort = () => resolve(undefined)
        } catch {
          // A closed connection: open a fresh one next time.
          dbPromise = null
          resolve(undefined)
        }
      }),
  )
}

function ownerRange(who: string): IDBKeyRange {
  return IDBKeyRange.bound(`${who} `, `${who} ￿`)
}

let writes = 0

/**
 * Keeps a server answer (its JSON text) for `who` at `address`. `since` is copyEpoch() from when
 * the request started: a sign-out or wipe since then drops it. Never throws.
 */
export async function keepCopy(
  who: string,
  address: string,
  text: string,
  since = epoch,
  now = Date.now(),
): Promise<void> {
  if (!copiesAllowed() || since !== epoch) return
  const bytes = text.length
  if (bytes === 0 || bytes > COPY_CAP_BYTES / 4) return
  const key = `${who} ${address}`
  // Checked again where the write happens: a wipe meanwhile must not be undone.
  const db = await openDb()
  if (!db || since !== epoch) return
  const old = await run<BodyRow>('readonly', (s) => s.bodies.get(key))
  if (since !== epoch) return
  const meta: MetaRow = { key, owner: who, address, savedAt: now, usedAt: now, bytes }
  await run('readwrite', (s) => {
    s.meta.put(meta)
    // An unchanged answer (a list refetched after every change) only moves its time.
    return old?.text === text ? undefined : s.bodies.put({ key, text } satisfies BodyRow)
  })
  writes += 1
  if (writes % PRUNE_EVERY === 0) void pruneCopies(now)
}

/** The kept answer for `who` at `address`, or null. Marks it used. */
export async function readCopy(
  who: string,
  address: string,
  now = Date.now(),
): Promise<CopyRecord | null> {
  if (!copiesAllowed()) return null
  const key = `${who} ${address}`
  const meta = await run<MetaRow>('readonly', (s) => s.meta.get(key))
  if (!meta || meta.owner !== who) return null
  const row = await run<BodyRow>('readonly', (s) => s.bodies.get(key))
  if (!row) return null
  let body: unknown
  try {
    body = JSON.parse(row.text)
  } catch {
    return null
  }
  void run('readwrite', (s) => s.meta.put({ ...meta, usedAt: now }))
  return { ...meta, body }
}

let corpus: { who: string; at: number; records: CopyRecord[] } | null = null

/** Every copy kept for `who` (offline search, B9). Read once and reused for half a minute, so
 * typing in the search box doesn't load the whole copy on each key. */
export async function copiesFor(who: string, now = Date.now()): Promise<CopyRecord[]> {
  if (!copiesAllowed()) return []
  if (corpus && corpus.who === who && now - corpus.at < 30_000) return corpus.records
  const metas = (await run<MetaRow[]>('readonly', (s) => s.meta.getAll(ownerRange(who)))) ?? []
  const bodies = (await run<BodyRow[]>('readonly', (s) => s.bodies.getAll(ownerRange(who)))) ?? []
  const text = new Map(bodies.map((b) => [b.key, b.text]))
  const records: CopyRecord[] = []
  for (const m of metas) {
    const t = text.get(m.key)
    if (t === undefined || m.owner !== who) continue
    try {
      records.push({ ...m, body: JSON.parse(t) })
    } catch {
      // Not JSON: skipped.
    }
  }
  corpus = { who, at: now, records }
  return records
}

function drop(keys: Iterable<string>): Promise<unknown> {
  const list = [...keys]
  if (list.length === 0) return Promise.resolve()
  corpus = null
  return run('readwrite', (s) => {
    for (const key of list) {
      s.meta.delete(key)
      s.bodies.delete(key)
    }
    return undefined
  })
}

/** Drops copies unused for 30 days, then the least recently used until under the cap (B5). */
export async function pruneCopies(now = Date.now(), cap = COPY_CAP_BYTES): Promise<void> {
  const all = (await run<MetaRow[]>('readonly', (s) => s.meta.getAll())) ?? []
  const gone = new Set<string>()
  let total = 0
  for (const r of all) {
    if (now - r.usedAt > COPY_MAX_AGE_MS) gone.add(r.key)
    else total += r.bytes
  }
  const byUse = all.filter((r) => !gone.has(r.key)).sort((a, b) => a.usedAt - b.usedAt)
  for (const r of byUse) {
    if (total <= cap) break
    gone.add(r.key)
    total -= r.bytes
  }
  await drop(gone)
}

/** How much the copy holds (Kept on this device). */
export async function copySize(): Promise<{ items: number; bytes: number }> {
  const all = (await run<MetaRow[]>('readonly', (s) => s.meta.getAll())) ?? []
  return { items: all.length, bytes: all.reduce((n, r) => n + r.bytes, 0) }
}

/** Removes every copy on this device (sign-out, B6; the admin switch, B10). */
export async function wipeCopies(): Promise<void> {
  epoch += 1
  corpus = null
  clearServed()
  await run('readwrite', (s) => {
    s.meta.clear()
    s.bodies.clear()
    return undefined
  })
}

/** Removes copies kept for anyone but `who`: another member signed in on this device. */
export async function keepOnly(who: string): Promise<void> {
  const keys = ((await run<IDBValidKey[]>('readonly', (s) => s.meta.getAllKeys())) ?? []).map(
    String,
  )
  await drop(keys.filter((k) => !k.startsWith(`${who} `)))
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
/** Moves on with each screen; a read started on an earlier screen doesn't count on this one. */
let screen = 0
const listeners = new Set<() => void>()

/** What this screen read from the device: the oldest copy's time, and how many of its kept
 * reads had no copy at all. Reads the shell makes on every screen don't count. */
export interface ScreenCopies {
  since: number | null
  missed: number
}

let snapshot: ScreenCopies = { since: null, missed: 0 }

function emit(): void {
  snapshot = { since: served.size ? Math.min(...served.values()) : null, missed }
  for (const l of listeners) l()
}

function screenRead(address: string): boolean {
  return !SHELL.has(address.split('?')[0] ?? '')
}

/** Taken when a request starts. */
export function screenGeneration(): number {
  return screen
}

/** Called by the API client when it answers from the copy. */
export function noteServed(record: CopyRecord, generation = screen): void {
  if (record.body && typeof record.body === 'object') fromDevice.add(record.body)
  if (generation !== screen || !screenRead(record.address)) return
  served.set(record.address, record.savedAt)
  emit()
}

/** Called by the API client when a kept read couldn't reach the server and had no copy. */
export function noteMissed(address: string, generation = screen): void {
  if (generation !== screen || !screenRead(address)) return
  missed += 1
  emit()
}

/** Whether an API answer came from the device copy rather than the server. */
export function isFromDevice(body: unknown): boolean {
  return typeof body === 'object' && body !== null && fromDevice.has(body)
}

/** Forget what was shown from the device: on a new screen and when the connection is back. */
export function clearServed(): void {
  screen += 1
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
  corpus = null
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
