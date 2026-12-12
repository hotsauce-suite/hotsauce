// Cross-tab Web Locks coordination and IndexedDB mirror for offline drafts (Offline Step B prep).
// Every operation is fail-soft so private browsing, quota errors, or jsdom without IndexedDB/Locks
// continue to work through localStorage without throwing.

const DB_NAME = 'hotsauce-drafts'
const DB_VERSION = 1
const STORE = 'drafts'

export interface DraftRecord {
  key: string
  content: string
  savedAt: number
  state: 'editing' | 'waiting' | 'stranded'
}

let dbPromise: Promise<IDBDatabase | null> | null = null

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  dbPromise ??= new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'key' })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbPromise
}

/** Runs `fn` under an exclusive browser Web Lock when available, preventing multi-tab races. */
export async function withDraftLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (locks && typeof locks.request === 'function') {
    return locks.request(name, async () => fn())
  }
  return fn()
}

/** Best-effort mirror of a draft record into IndexedDB (survives localStorage quota pressure). */
export async function mirrorDraftPut(record: DraftRecord): Promise<boolean> {
  const db = await openDb()
  if (!db) return false
  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(record)
      tx.oncomplete = () => resolve(true)
      tx.onerror = () => resolve(false)
      tx.onabort = () => resolve(false)
    } catch {
      resolve(false)
    }
  })
}

/** Best-effort removal of a mirrored draft from IndexedDB. */
export async function mirrorDraftDelete(key: string): Promise<void> {
  const db = await openDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).delete(key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

/** Clears the IndexedDB draft mirror (called on explicit sign-out). */
export async function clearDraftMirror(): Promise<void> {
  const db = await openDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}
