/**
 * Settings → This Mac → Test dictation key (docs/PLAN-fast-shortcut.md, R7). The Mac app tells the
 * page each step of a dictation with a `hotsauce:dictation-test` window event (apps/dictate-mac
 * DictationTestEvent); this turns those into what the page shows. Numbers and the mic's name only.
 */

export const DICTATION_TEST_EVENT = 'hotsauce:dictation-test'

export type DictationTestEvent =
  | { stage: 'pressed' }
  | { stage: 'connecting'; mic: string }
  | { stage: 'released' }
  | { stage: 'listening'; mic: string; ms: number }
  | { stage: 'text'; ms: number }
  | { stage: 'failed'; message: string }

export interface DictationTestState {
  /** The key went down for this try. */
  pressed: boolean
  /** The mic is still opening / switching modes before usable sound arrives. */
  connectingMic?: string | null
  released: boolean
  /** The mic's first usable sound, and how long after the key went down. */
  mic: { name: string; ms: number } | null
  /** The words went in, this long after the key came up. */
  textMs: number | null
  problem: string | null
}

export const IDLE_TEST: DictationTestState = {
  pressed: false,
  released: false,
  mic: null,
  textMs: null,
  problem: null,
}

/** A mic that takes longer than this to give its first usable sound is slow (Bluetooth headsets). */
export const SLOW_MIC_MS = 1000

export function parseDictationTestEvent(detail: unknown): DictationTestEvent | null {
  if (!detail || typeof detail !== 'object') return null
  const d = detail as Record<string, unknown>
  switch (d.stage) {
    case 'pressed':
    case 'released':
      return { stage: d.stage }
    case 'connecting':
      return typeof d.mic === 'string' ? { stage: 'connecting', mic: d.mic } : null
    case 'listening':
      return typeof d.mic === 'string' && typeof d.ms === 'number' && Number.isFinite(d.ms)
        ? { stage: 'listening', mic: d.mic, ms: d.ms }
        : null
    case 'text':
      return typeof d.ms === 'number' && Number.isFinite(d.ms) ? { stage: 'text', ms: d.ms } : null
    case 'failed':
      return typeof d.message === 'string' ? { stage: 'failed', message: d.message } : null
    default:
      return null
  }
}

/** The next state: a new press starts a fresh try. */
export function stepDictationTest(
  state: DictationTestState,
  event: DictationTestEvent,
): DictationTestState {
  switch (event.stage) {
    case 'pressed':
      return { ...IDLE_TEST, pressed: true }
    case 'connecting':
      return { ...state, connectingMic: event.mic }
    case 'released':
      return { ...state, released: true }
    case 'listening': {
      const { connectingMic: _, ...rest } = state
      return { ...rest, mic: { name: event.mic, ms: event.ms } }
    }
    case 'text':
      return { ...state, textMs: event.ms, problem: null }
    case 'failed': {
      const { connectingMic: _, ...rest } = state
      return { ...rest, problem: event.message }
    }
  }
}

/** Calls `onEvent` for each step the Mac app reports; returns the unsubscribe. */
export function listenToDictationTest(
  onEvent: (event: DictationTestEvent) => void,
  win: Window = window,
): () => void {
  const listener = (e: Event) => {
    const event = parseDictationTestEvent((e as CustomEvent).detail)
    if (event) onEvent(event)
  }
  win.addEventListener(DICTATION_TEST_EVENT, listener)
  return () => win.removeEventListener(DICTATION_TEST_EVENT, listener)
}
