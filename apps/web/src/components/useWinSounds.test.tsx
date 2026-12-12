import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WIN_SOUNDS_KEY, win, writeWinSounds } from '../lib/winSounds'
import { useWinSounds } from './useWinSounds'

// A stand-in for Web Audio that counts the sounds started (jsdom has none).
const audio = { started: 0 }
class FakeAudioContext {
  state = 'running'
  sampleRate = 8000
  currentTime = 0
  destination = {}
  createBuffer(_c: number, length: number) {
    return { length, copyToChannel() {} }
  }
  createBufferSource() {
    return { buffer: null, connect() {}, start: () => void audio.started++ }
  }
  resume() {
    return Promise.resolve()
  }
  suspend() {
    return Promise.resolve()
  }
}

beforeEach(() => {
  audio.started = 0
  ;(window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
})
afterEach(() => {
  Reflect.deleteProperty(document, 'hidden')
  localStorage.removeItem(WIN_SOUNDS_KEY)
})

describe('useWinSounds (PLAN-win-sounds R1, R5)', () => {
  it('plays a win only while the switch is on, and stops listening when it goes off', () => {
    const { unmount } = renderHook(() => useWinSounds())
    win('task')
    expect(audio.started).toBe(0)
    act(() => writeWinSounds(true))
    win('task')
    win('cleared')
    expect(audio.started).toBe(2)
    act(() => writeWinSounds(false))
    win('comment')
    expect(audio.started).toBe(2)
    unmount()
  })
})
