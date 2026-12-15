// Where snow settles and when it rests, shared by the flat snow and the 3D snow.

/** Panels that take snow on top: any that opt in with `data-snow-ledge`, and Today's tiles. */
export const LEDGES =
  '[data-snow-ledge], [data-testid="today-column-0"] > :not([data-testid="today-edit-tile"]), [data-testid="today-column-1"] > :not([data-testid="today-edit-tile"])'
/** S6: no input for this long and the snow rests until the next one. */
export const IDLE_MS = 2 * 60_000

/**
 * A panel nothing covers: under an open dialog, or with a list open above the box, it takes no
 * snow. The whole top edge is checked, not only its middle, so a menu that covers one end of a
 * wide panel (Add tile over Today's sky) doesn't get a ledge of snow drawn across it.
 */
export function uncovered(el: Element): boolean {
  const r = el.getBoundingClientRect()
  if (r.width < 40) return false
  if (el.querySelector('[role="listbox"], [aria-expanded="true"]')) return false
  if (typeof document.elementFromPoint !== 'function') return true
  const y = Math.max(0, r.top) + 3
  return LEDGE_SAMPLES.every((f) => {
    const hit = document.elementFromPoint(r.left + 4 + (r.width - 8) * f, y)
    return hit !== null && (el.contains(hit) || hit.contains(el))
  })
}

/** Where along a panel's top edge `uncovered` looks, from its left end (0) to its right (1). */
const LEDGE_SAMPLES = [0, 0.25, 0.5, 0.75, 1]

/**
 * S16: keeps the drifts on their panels while the page scrolls. Every scroll event calls
 * `onScroll` at once, so the next frame redraws the drifts where the panels are now; at most
 * every `refindMs` while it scrolls, `onRefind` looks again for panels that came into view.
 * Returns a function that stops listening.
 */
export function followScroll(
  onScroll: () => void,
  onRefind: () => void,
  refindMs = 120,
): () => void {
  let refind = 0
  const scrolled = () => {
    onScroll()
    if (refind) return
    refind = window.setTimeout(() => {
      refind = 0
      onRefind()
    }, refindMs)
  }
  window.addEventListener('scroll', scrolled, { capture: true, passive: true })
  return () => {
    window.clearTimeout(refind)
    window.removeEventListener('scroll', scrolled, { capture: true })
  }
}
