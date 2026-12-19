import { org } from '../../brand/product'

// Storage is already origin-scoped. Never migrate the old key shared by all signed-in members.
function preferenceKey(userId: string): string {
  return `hotsauce:live-assist-autostart:${JSON.stringify([org(), userId])}`
}

/** Whether Live assist should turn on automatically when a meeting starts (default: off). */
export function getLiveAssistAutoStart(userId: string | undefined): boolean {
  if (!userId) return false
  try {
    return window.localStorage.getItem(preferenceKey(userId)) === '1'
  } catch {
    return false
  }
}

export function setLiveAssistAutoStart(userId: string | undefined, enabled: boolean): void {
  if (!userId) return
  try {
    if (enabled) window.localStorage.setItem(preferenceKey(userId), '1')
    else window.localStorage.removeItem(preferenceKey(userId))
  } catch {
    // Storage unavailable (private mode, sandboxed iframe); ignore.
  }
}
