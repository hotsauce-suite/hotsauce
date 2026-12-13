/**
 * Calm sounds for small wins (docs/PLAN-win-sounds.md): a short sound when the member finishes a
 * task, sends a comment, or clears the last thing in Needs you. Off until they turn it on in
 * Settings → Appearance, kept per device. The sounds come in Dictate's styles (lib/dictateSounds.ts)
 * so the app sounds like one app; when Dictate's sounds are off, small wins use Soft.
 *
 * Only the member's own action plays one, never a teammate's, and never while a meeting records,
 * music plays or the page is hidden. The Mac app plays them through its web view.
 */

import { renderSound, type SoundTheme, type Tone } from './dictateSounds'
import { playSamples } from './switchFx'

export const WIN_SOUNDS_KEY = 'hotsauce:win-sounds'

export type WinEvent = 'task' | 'comment' | 'cleared'
export type WinTheme = Exclude<SoundTheme, 'off'>

const tone = (
  at: number,
  dur: number,
  freq: number,
  wave: Tone['wave'],
  gain: number,
  to?: number,
): Tone => (to === undefined ? { at, dur, freq, wave, gain } : { at, dur, freq, wave, gain, to })

/**
 * Each style's three sounds. Quieter than Dictate's (a win is not a prompt to act): a task is two
 * rising notes, a comment one soft lift, and clearing Needs you a three-note rise, the longest at
 * well under a second.
 */
export const WIN_SOUNDS: Record<WinTheme, Record<WinEvent, Tone[]>> = {
  soft: {
    task: [tone(0, 0.1, 659, 'sine', 0.14), tone(0.08, 0.16, 988, 'sine', 0.14)],
    comment: [tone(0, 0.14, 784, 'sine', 0.12, 1047)],
    cleared: [
      tone(0, 0.12, 523, 'sine', 0.12),
      tone(0.1, 0.12, 659, 'sine', 0.12),
      tone(0.2, 0.3, 784, 'sine', 0.13),
    ],
  },
  pop: {
    task: [
      tone(0, 0.05, 450, 'triangle', 0.16, 900),
      tone(0.07, 0.06, 650, 'triangle', 0.16, 1300),
    ],
    comment: [tone(0, 0.06, 500, 'triangle', 0.15, 1100)],
    cleared: [
      tone(0, 0.05, 400, 'triangle', 0.15, 800),
      tone(0.07, 0.05, 550, 'triangle', 0.15, 1100),
      tone(0.14, 0.08, 700, 'triangle', 0.16, 1500),
    ],
  },
  click: {
    task: [
      tone(0, 0.012, 0, 'noise', 0.2),
      tone(0.06, 0.012, 0, 'noise', 0.2),
      tone(0.06, 0.04, 2000, 'sine', 0.08),
    ],
    comment: [tone(0, 0.012, 0, 'noise', 0.18), tone(0, 0.03, 1600, 'sine', 0.08)],
    cleared: [
      tone(0, 0.012, 0, 'noise', 0.18),
      tone(0.06, 0.012, 0, 'noise', 0.18),
      tone(0.12, 0.012, 0, 'noise', 0.2),
      tone(0.12, 0.06, 2400, 'sine', 0.08),
    ],
  },
  chime: {
    task: [tone(0, 0.3, 1175, 'sine', 0.09), tone(0.1, 0.45, 1568, 'sine', 0.09)],
    comment: [tone(0, 0.35, 1318, 'sine', 0.08), tone(0, 0.35, 1975, 'sine', 0.03)],
    cleared: [
      tone(0, 0.3, 1047, 'sine', 0.08),
      tone(0.12, 0.3, 1318, 'sine', 0.08),
      tone(0.24, 0.55, 1568, 'sine', 0.09),
    ],
  },
}

/** The style small wins use: the member's Dictate style, or Soft when Dictate's sounds are off. */
export function winTheme(dictate: SoundTheme | null | undefined): WinTheme {
  return dictate && dictate !== 'off' ? dictate : 'soft'
}

export interface WinEnv {
  /** A meeting is recording or paused, or music is playing. */
  recording: boolean
  /** The page is in a background tab or a hidden window. */
  hidden: boolean
}

/** Whether a win plays a sound: only when the member turned it on, and only when nothing's on air. */
export function shouldPlayWin(on: boolean, env: WinEnv): boolean {
  return on && !env.recording && !env.hidden
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function storage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/** The member's choice on this device; off until they turn it on. */
export function readWinSounds(store: StorageLike | null = storage()): boolean {
  try {
    return store?.getItem(WIN_SOUNDS_KEY) === 'on'
  } catch {
    return false
  }
}

const listeners = new Set<() => void>()

export function writeWinSounds(on: boolean, store: StorageLike | null = storage()): void {
  try {
    store?.setItem(WIN_SOUNDS_KEY, on ? 'on' : 'off')
  } catch {}
  for (const listener of listeners) listener()
}

export function subscribeWinSounds(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Set by the app shell (components/useWinSounds.ts): the style to use and what counts as on air.
let currentTheme: WinTheme = 'soft'
let quiet: () => boolean = () => false

export function setWinTheme(theme: SoundTheme | null | undefined): void {
  currentTheme = winTheme(theme)
}

export function setWinQuiet(check: () => boolean): void {
  quiet = check
}

/** Sent on `window` when the member's own action is a small win; the app shell plays it. */
export const WIN = 'hotsauce:win'

/**
 * The member did something worth a small sound (a task done, a comment sent, Needs you cleared).
 * Only says so: the app shell (components/useWinSounds.ts) decides whether it sounds. Never throws.
 */
export function win(event: WinEvent): void {
  try {
    window.dispatchEvent(new CustomEvent<WinEvent>(WIN, { detail: event }))
  } catch {
    // No window to tell (a worker, a test without one).
  }
}

/** Plays a win's sound, unless it is off or something is on air. Never throws. */
export function playWin(event: WinEvent, play = playSamples): boolean {
  try {
    if (typeof document === 'undefined') return false
    let recording = false
    try {
      recording = quiet()
    } catch {}
    if (!shouldPlayWin(readWinSounds(), { recording, hidden: document.hidden })) return false
    const tones = WIN_SOUNDS[currentTheme][event]
    return play((rate) => renderSound(tones, rate))
  } catch {
    return false
  }
}
