import { useEffect, useState } from 'react'
import { sunPlace } from '../apps/today/sky/followSun'
import { isVoiceEdition } from '../brand/product'
import { applyAppIcon, lookFor, useAppIconChoice } from '../lib/appIcon'

// Mounted once in the app shell: shows this device's app icon in the tab, offers it to the next
// install and tells the Mac app's Dock (docs/PLAN-app-icon.md I4 to I6). Seasonal is read again
// every hour, so a new season starts without a reload.
export function AppIconSync() {
  const choice = useAppIconChoice()
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (choice !== 'seasonal') return
    const timer = window.setInterval(() => setNow(new Date()), 60 * 60_000)
    return () => window.clearInterval(timer)
  }, [choice])
  const look = lookFor(choice, now, sunPlace()?.lat ?? null, isVoiceEdition())
  useEffect(() => {
    applyAppIcon(look)
  }, [look])
  return null
}
