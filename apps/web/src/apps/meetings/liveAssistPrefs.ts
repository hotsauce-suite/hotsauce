const KEY = 'hotsauce:live-assist-autostart'

/** Whether Live assist should turn on automatically when a meeting starts (default: off). */
export function getLiveAssistAutoStart(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function setLiveAssistAutoStart(enabled: boolean): void {
  try {
    if (enabled) window.localStorage.setItem(KEY, '1')
    else window.localStorage.removeItem(KEY)
  } catch {
    // Storage unavailable (private mode, sandboxed iframe); ignore.
  }
}
