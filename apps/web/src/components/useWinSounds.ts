import { useEffect, useSyncExternalStore } from 'react'
import { memberChoices } from '../lib/dictateChoices'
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
import { music } from '../music/player'
import { recording } from './useSwitchFx'

// The app shell's side of the small-win sounds (docs/PLAN-win-sounds.md).

/** The member's choice on this device, live (Settings → Appearance). */
export function useWinSoundsOn(): boolean {
  return useSyncExternalStore(subscribeWinSounds, readWinSounds, () => false)
}

/** Something is on air: a meeting or capture records, or the music is playing (R6). */
export function onAir(): boolean {
  if (recording()) return true
  try {
    return music().getState().playing
  } catch {
    return false
  }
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
    setWinQuiet(onAir)
    if (!on) return
    let gone = false
    // The style is read again after each win, so a change in Dictate (or a failed first read)
    // reaches the next one without a reload.
    const learnStyle = () =>
      void memberChoices().then((c) => {
        if (!gone) setWinTheme(c.sounds)
      })
    learnStyle()
    const wake = () => {
      unlockAudio()
      document.removeEventListener('pointerdown', wake, { capture: true })
      document.removeEventListener('keydown', wake, { capture: true })
    }
    const onWin = (e: Event) => {
      playWin((e as CustomEvent<WinEvent>).detail)
      learnStyle()
    }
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
