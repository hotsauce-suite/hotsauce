import { useEffect, useSyncExternalStore } from 'react'
import { unlockAudio } from '../lib/switchFx'
import {
  playWin,
  readWinSounds,
  setWinQuiet,
  setWinTheme,
  subscribeWinSounds,
  WIN,
  type WinEvent,
} from '../lib/winSounds'
import { memberChoices } from './DictateButton'
import { recording } from './useSwitchFx'

// The app shell's side of the small-win sounds (docs/PLAN-win-sounds.md).

/** The member's choice on this device, live (Settings → Appearance). */
export function useWinSoundsOn(): boolean {
  return useSyncExternalStore(subscribeWinSounds, readWinSounds, () => false)
}

/**
 * While small-win sounds are on: learns the member's Dictate sound style, wakes the page's audio on
 * each click or key press (Safari and the Mac app only start audio then; the sound itself plays a
 * moment later, when the server says the task is done), and keeps them quiet while anything
 * records.
 */
export function useWinSounds(): void {
  const on = useWinSoundsOn()
  useEffect(() => {
    setWinQuiet(recording)
    if (!on) return
    let gone = false
    void memberChoices().then((c) => {
      if (!gone) setWinTheme(c.sounds)
    })
    const wake = () => unlockAudio()
    const onWin = (e: Event) => playWin((e as CustomEvent<WinEvent>).detail)
    document.addEventListener('pointerdown', wake, { capture: true, passive: true })
    document.addEventListener('keydown', wake, { capture: true })
    window.addEventListener(WIN, onWin)
    return () => {
      gone = true
      window.removeEventListener(WIN, onWin)
      document.removeEventListener('pointerdown', wake, { capture: true })
      document.removeEventListener('keydown', wake, { capture: true })
    }
  }, [on])
}
