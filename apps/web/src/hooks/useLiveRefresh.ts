import { useEffect } from 'react'
import { hotsauceSocket } from '../api/ws'
import { refreshWhileVisible } from '../lib/pageVisibility'

/**
 * Keeps a view current: `load` runs at once, every `everyMs`, and after each change the server
 * announces (`debounceMs` later, so a burst of changes is one load), and on reconnect unless
 * `reconnect` is false. While the page is hidden none of these run; one load catches up as soon as
 * the page is visible again. `load` should be stable (useCallback).
 */
export function useLiveRefresh(
  load: () => unknown,
  opts: { everyMs: number; debounceMs?: number; reconnect?: boolean },
): void {
  const { everyMs, debounceMs = 0, reconnect = true } = opts
  useEffect(() => {
    void load()
    const refresher = refreshWhileVisible(() => void load(), everyMs)
    let timer: ReturnType<typeof setTimeout> | null = null
    const soon = () => {
      if (debounceMs <= 0) return refresher.poke()
      if (timer) clearTimeout(timer)
      timer = setTimeout(refresher.poke, debounceMs)
    }
    const offChanged = hotsauceSocket.onChanged(soon)
    const offReconnect = reconnect ? hotsauceSocket.onReconnect(soon) : () => {}
    return () => {
      offChanged()
      offReconnect()
      refresher.stop()
      if (timer) clearTimeout(timer)
    }
  }, [load, everyMs, debounceMs, reconnect])
}
