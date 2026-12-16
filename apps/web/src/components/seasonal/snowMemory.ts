// S17 (docs/PLAN-seasonal-touches.md): the snow on each panel stays there for the whole visit.
// Switching apps takes a panel off the page and puts a new one back later, so snow can't be kept
// on the element itself. It's kept here instead, by where the panel sits: which app is open and
// the panel's place on the page. A reload or quitting the app starts clear, because this lives
// only in the page's memory.

/** Panels remembered at most; the oldest is forgotten past this. */
export const REMEMBERED_MAX = 200

const keys = new WeakMap<Element, string>()
/** Which element on the page holds each key, so two panels on screen never share one pile. */
const owners = new Map<string, WeakRef<Element>>()
/** Every store, so tests can start clear. */
const stores: { clear(): void }[] = []

/** The app part of the address: `/docs/abc` and `/docs/xyz` are both `docs`. */
function appOf(pathname: string): string {
  return pathname.split('/').find(Boolean) ?? ''
}

/**
 * Where `el` sits on the page: its place among its siblings, at each level up to the nearest
 * named ancestor (an `id` or `data-testid`), so bars that come and go higher up the page (offline,
 * a break, the string lights) don't change it.
 */
function placeOf(el: Element): string {
  const parts: string[] = []
  let at: Element | null = el
  while (at && at !== document.body && at.parentElement) {
    const tag: string = at.tagName
    const name = at.getAttribute('data-testid') ?? at.id
    if (name) {
      parts.push(`${tag}#${name}`)
      if (at !== el) break
    } else {
      let i = 0
      for (let s = at.previousElementSibling; s; s = s.previousElementSibling)
        if (s.tagName === tag) i++
      parts.push(`${tag}${i}`)
    }
    at = at.parentElement
  }
  return parts.reverse().join('>')
}

/**
 * A name for the panel that stays the same when the app is left and opened again. Read once per
 * element, since the element's place doesn't change while it's on the page.
 */
export function snowKey(el: Element, pathname = window.location.pathname): string {
  let key = keys.get(el)
  if (key === undefined) {
    const base = `${appOf(pathname)}|${placeOf(el)}`
    key = base
    for (let n = 2; ; n++) {
      const owner = owners.get(key)?.deref()
      if (!owner || owner === el || !owner.isConnected) break
      key = `${base}~${n}`
    }
    owners.set(key, new WeakRef(el))
    keys.set(el, key)
  }
  return key
}

/** One store of snow per kind (3D piles, flat drifts), kept for the visit. */
export interface SnowMemory<T> {
  get(el: Element): T | undefined
  set(el: Element, value: T): void
  clear(): void
  readonly size: number
}

export function snowMemory<T>(): SnowMemory<T> {
  const byKey = new Map<string, T>()
  const store: SnowMemory<T> = {
    get: (el) => byKey.get(snowKey(el)),
    set: (el, value) => {
      // Set every frame a panel shows, so the oldest is the one seen longest ago.
      const key = snowKey(el)
      byKey.delete(key)
      byKey.set(key, value)
      while (byKey.size > REMEMBERED_MAX) {
        const oldest = byKey.keys().next().value
        if (oldest === undefined) break
        byKey.delete(oldest)
      }
    },
    clear: () => byKey.clear(),
    get size() {
      return byKey.size
    },
  }
  stores.push(store)
  return store
}

/** Forgets every panel's snow in every store: for tests. */
export function forgetAllSnow(): void {
  for (const s of stores) s.clear()
}
