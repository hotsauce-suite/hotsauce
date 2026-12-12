import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const played = { calls: 0 }
const play = (make: (rate: number) => Float32Array) => {
  played.calls++
  expect(make(8000).length).toBeGreaterThan(0)
  return true
}

import { renderSound, SOUND_THEMES, SOUNDS, soundLength } from './dictateSounds'
import {
  playWin,
  readWinSounds,
  setWinQuiet,
  setWinTheme,
  shouldPlayWin,
  WIN_SOUNDS,
  WIN_SOUNDS_KEY,
  winTheme,
  writeWinSounds,
} from './winSounds'

function memory() {
  const data = new Map<string, string>()
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  }
}

const peak = (s: Float32Array) => s.reduce((m, v) => Math.max(m, Math.abs(v)), 0)

beforeEach(() => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  played.calls = 0
  localStorage.clear()
  setWinQuiet(() => false)
  setWinTheme('soft')
})
afterEach(() => {
  localStorage.clear()
  Reflect.deleteProperty(document, 'hidden')
})

describe('small-win sounds (PLAN-win-sounds)', () => {
  it('R5: off until the member turns it on, remembered on this device', () => {
    const store = memory()
    expect(readWinSounds(store)).toBe(false)
    expect(readWinSounds(null)).toBe(false)
    writeWinSounds(true, store)
    expect(readWinSounds(store)).toBe(true)
    writeWinSounds(false, store)
    expect(readWinSounds(store)).toBe(false)
  })

  it('R4: follows the Dictate style, Soft when Dictate sounds are off', () => {
    for (const theme of SOUND_THEMES) {
      expect(winTheme(theme)).toBe(theme === 'off' ? 'soft' : theme)
    }
    expect(winTheme(null)).toBe('soft')
    expect(winTheme(undefined)).toBe('soft')
  })

  it('R6: plays only when on, nothing records and the page is showing', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), fc.boolean(), (on, recording, hidden) => {
        expect(shouldPlayWin(on, { recording, hidden })).toBe(on && !recording && !hidden)
      }),
    )
  })

  it('R7: every style has all three sounds, short and quieter than Dictate', () => {
    for (const theme of Object.keys(WIN_SOUNDS) as (keyof typeof WIN_SOUNDS)[]) {
      const loudestDictate = Math.max(
        ...Object.values(SOUNDS[theme]).map((t) => peak(renderSound(t, 8000))),
      )
      for (const event of ['task', 'comment', 'cleared'] as const) {
        const tones = WIN_SOUNDS[theme][event]
        expect(tones.length).toBeGreaterThan(0)
        expect(soundLength(tones)).toBeLessThan(1)
        expect(peak(renderSound(tones, 8000))).toBeLessThanOrEqual(loudestDictate)
      }
      // Clearing Needs you is the bigger moment: it lasts at least as long as a task.
      expect(soundLength(WIN_SOUNDS[theme].cleared)).toBeGreaterThanOrEqual(
        soundLength(WIN_SOUNDS[theme].task),
      )
    }
  })

  it('R1, R6: playWin is silent when off, while recording, and plays when on', () => {
    expect(playWin('task', play)).toBe(false)
    expect(played.calls).toBe(0)
    localStorage.setItem(WIN_SOUNDS_KEY, 'on')
    setWinQuiet(() => true)
    expect(playWin('task', play)).toBe(false)
    expect(played.calls).toBe(0)
    setWinQuiet(() => {
      throw new Error('no meeting state')
    })
    expect(playWin('comment', play)).toBe(true)
    setWinQuiet(() => false)
    setWinTheme('off')
    expect(playWin('cleared', play)).toBe(true)
    expect(played.calls).toBe(2)
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    expect(playWin('task', play)).toBe(false)
    expect(played.calls).toBe(2)
  })
})
