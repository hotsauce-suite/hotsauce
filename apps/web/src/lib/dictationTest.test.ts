import { describe, expect, it } from 'vitest'
import {
  DICTATION_TEST_EVENT,
  type DictationTestEvent,
  IDLE_TEST,
  listenToDictationTest,
  parseDictationTestEvent,
  stepDictationTest,
} from './dictationTest'

const run = (events: DictationTestEvent[]) => events.reduce(stepDictationTest, IDLE_TEST)

describe('dictation key test', () => {
  it('lights up each step of a good dictation', () => {
    expect(
      run([
        { stage: 'pressed' },
        { stage: 'listening', mic: 'Logitech BRIO', ms: 250 },
        { stage: 'released' },
        { stage: 'text', ms: 330 },
      ]),
    ).toEqual({
      pressed: true,
      released: true,
      mic: { name: 'Logitech BRIO', ms: 250 },
      textMs: 330,
      problem: null,
    })
  })

  it('shows connecting while a slow mic wakes up and clears it once usable sound arrives', () => {
    const connecting = run([{ stage: 'pressed' }, { stage: 'connecting', mic: 'Bose QC' }])
    expect(connecting.connectingMic).toBe('Bose QC')
    expect(connecting.mic).toBeNull()
    const listening = stepDictationTest(connecting, {
      stage: 'listening',
      mic: 'Bose QC',
      ms: 1400,
    })
    expect(listening.connectingMic).toBeUndefined()
    expect(listening.mic).toEqual({ name: 'Bose QC', ms: 1400 })
  })

  it('keeps the problem when the mic never gave a sound', () => {
    const state = run([
      { stage: 'pressed' },
      { stage: 'released' },
      { stage: 'failed', message: 'No sound came from the microphone' },
    ])
    expect(state.mic).toBeNull()
    expect(state.problem).toBe('No sound came from the microphone')
  })

  it('starts fresh on the next press', () => {
    const state = run([
      { stage: 'pressed' },
      { stage: 'failed', message: 'x' },
      { stage: 'pressed' },
    ])
    expect(state).toEqual({ ...IDLE_TEST, pressed: true })
  })

  it('ignores anything that is not a known step', () => {
    expect(parseDictationTestEvent({ stage: 'listening', mic: 3, ms: 1 })).toBeNull()
    expect(parseDictationTestEvent({ stage: 'nope' })).toBeNull()
    expect(parseDictationTestEvent(null)).toBeNull()
    expect(parseDictationTestEvent({ stage: 'text', ms: 12 })).toEqual({ stage: 'text', ms: 12 })
  })

  it('hears the Mac app’s window events', () => {
    const seen: DictationTestEvent[] = []
    const stop = listenToDictationTest((e) => seen.push(e))
    window.dispatchEvent(new CustomEvent(DICTATION_TEST_EVENT, { detail: { stage: 'pressed' } }))
    stop()
    window.dispatchEvent(new CustomEvent(DICTATION_TEST_EVENT, { detail: { stage: 'released' } }))
    expect(seen).toEqual([{ stage: 'pressed' }])
  })
})
