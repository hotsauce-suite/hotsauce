// The Mac app's side of seasonal touches (docs/PLAN-seasonal-touches.md S9): the page tells it
// whether it's winter, and the app puts a snow cap on its Dock icon. Nothing happens in a browser.

interface Handler {
  postMessage: (body: unknown) => void
}

function handler(): Handler | null {
  const w = window as { webkit?: { messageHandlers?: Record<string, Handler | undefined> } }
  return w.webkit?.messageHandlers?.hotsauceSeason ?? null
}

/** Tells the Mac app whether the Dock icon should wear its snow cap; false in a browser. */
export function tellMacSeason(winter: boolean): boolean {
  const mac = handler()
  if (!mac) return false
  mac.postMessage({ winter })
  return true
}
