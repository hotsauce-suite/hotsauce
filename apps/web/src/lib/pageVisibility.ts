// Background work waits while the page is out of sight (docs/PLAN-speed-cost-hunt.md, requirement
// 5): a background tab, a minimized window, or the Mac app's hidden window. Whatever fell due while
// hidden happens once, as soon as the page is visible again.

/** Whether the page is out of sight. */
export function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

/** Runs `fn` now if the page is visible, otherwise once it becomes visible. Returns a cancel. */
export function whenVisible(fn: () => void): () => void {
  if (!pageHidden()) {
    fn()
    return () => {}
  }
  const onChange = () => {
    if (pageHidden()) return
    document.removeEventListener('visibilitychange', onChange)
    fn()
  }
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

/**
 * Runs `refresh` every `everyMs` while the page is visible, and on each `poke()`. A run that falls
 * due while the page is hidden waits: however many piled up, `refresh` runs once, as soon as the
 * page is visible again (so time-based content, like "In 5 min", catches up at once).
 */
export function refreshWhileVisible(
  refresh: () => void,
  everyMs: number,
): { poke: () => void; stop: () => void } {
  let waiting: (() => void) | null = null
  let lastRun = Number.NEGATIVE_INFINITY
  const run = () => {
    lastRun = Date.now()
    refresh()
  }
  const poke = () => {
    if (waiting) return
    if (!pageHidden()) {
      run()
      return
    }
    waiting = whenVisible(() => {
      waiting = null
      run()
    })
  }
  // A throttled tick that lands just after the catch-up run on becoming visible is skipped, so
  // coming back to the page loads once, not twice.
  const tick = () => {
    if (!waiting && !pageHidden() && Date.now() - lastRun < everyMs / 2) return
    poke()
  }
  const every = setInterval(tick, everyMs)
  return {
    poke,
    stop: () => {
      clearInterval(every)
      waiting?.()
      waiting = null
    },
  }
}
