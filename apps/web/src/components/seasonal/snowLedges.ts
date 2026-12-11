// Where snow settles and when it rests, shared by the flat snow and the 3D snow.

/** Panels that take snow on top: any that opt in with `data-snow-ledge`, and Today's tiles. */
export const LEDGES =
  '[data-snow-ledge], [data-testid="today-column-0"] > :not([data-testid="today-edit-tile"]), [data-testid="today-column-1"] > :not([data-testid="today-edit-tile"])'
/** S6: no input for this long and the snow rests until the next one. */
export const IDLE_MS = 2 * 60_000

/** A panel nothing covers: under an open dialog, or with a list open above the box, it takes no snow. */
export function uncovered(el: Element): boolean {
  const r = el.getBoundingClientRect()
  if (r.width < 40) return false
  if (el.querySelector('[role="listbox"], [aria-expanded="true"]')) return false
  if (typeof document.elementFromPoint !== 'function') return true
  const hit = document.elementFromPoint(r.left + r.width / 2, Math.max(0, r.top) + 3)
  return hit !== null && (el.contains(hit) || hit.contains(el))
}
