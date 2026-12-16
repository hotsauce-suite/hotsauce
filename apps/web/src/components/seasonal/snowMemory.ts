// S17 (docs/PLAN-seasonal-touches.md): the snow on each panel stays there for the whole visit.
// Switching apps takes a panel off the page and puts a new one back later, so snow can't be kept
// on the element itself. It's kept here instead, by where the panel sits: which app is open and
// the panel's place on the page. A reload or quitting the app starts clear, because this lives
// only in the page's memory.

/** Panels remembered at most; the oldest is forgotten past this. */
export const REMEMBERED_MAX = 200

const keys = new WeakMap<Element, string>()

/** The app part of the address: `/docs/abc` and `/docs/xyz` are both `docs`. */
function appOf(pathname: string): string {
  return pathname.split('/').find(Boolean) ?? ''
}

/** Where `el` sits on the page: its place among its siblings, at each level up to the body. */
function placeOf(el: Element): string {
  const parts: string[] = []
  let at: Element | null = el
  while (at && at !== document.body && at.parentElement) {
    const tag: string = at.tagName
    let i = 0
    for (let s = at.previousElementSibling; s; s = s.previousElementSibling)
      if (s.tagName === tag) i++
    const id = at.getAttribute('data-testid')
    parts.push(id ? `${tag}#${id}` : `${tag}${i}`)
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
    key = `${appOf(pathname)}|${placeOf(el)}`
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
  return {
    get: (el) => byKey.get(snowKey(el)),
    set: (el, value) => {
      const key = snowKey(el)
      if (byKey.get(key) === value) return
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
}
