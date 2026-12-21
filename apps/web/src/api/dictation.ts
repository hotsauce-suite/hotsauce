// Client for `/api/dictation` (ARCHITECTURE §9.2): Hotsauce Dictate's devices and word lists.

import { isVoiceEdition } from '../brand/product'
import type { SoundTheme } from '../lib/dictateSounds'
import { request } from './client'

export type DeviceKind = 'mac' | 'phone' | 'iphone'

export interface DictationDevice {
  id: string
  name: string
  createdAt: string
  lastUsedAt: string | null
  /** The Mac app version the device last reported; null until it does (older apps never do). */
  appVersion?: string | null
  /**
   * A Mac, a phone connected for the Android app's widgets (docs/PLAN-android.md R5), or an
   * iPhone dictating through Apple Shortcuts (docs/PLAN-iphone-dictation.md R1).
   */
  kind?: DeviceKind
}

export interface DictationSnippet {
  trigger: string
  expansion: string
}

export type QuickDictationMode = 'clean' | 'literal' | 'voice'

export interface QuickDictationItem {
  id: string
  text: string
  mode: QuickDictationMode
  createdAt: string
}

export interface DictationWords {
  /** Signed-in member as identified by the same endpoint used by Dictate for Mac. */
  account?: string
  mine: string[]
  team: string[]
  /** Each word's "also heard as" spellings, by list (docs/PLAN-dictate-punctuation-and-fixes.md). */
  heardAs?: { mine: Record<string, string[]>; team: Record<string, string[]> }
  /** Spoken trigger phrases that expand into full text (docs/PLAN-dictate-voice-snippets.md). */
  snippets?: { mine: DictationSnippet[]; team: DictationSnippet[] }
  /** Auto-discovered terms from calendar invites and meetings awaiting one-tap approval. */
  suggestions?: string[]
}

export type WordScope = 'mine' | 'team'

/** How a member's dictations are cleaned up (docs/PLAN-dictate-models.md). */
export type CleanupChoice = 'fast' | 'careful' | 'off'

/** Where the Mac app hears the member: online, or on the Mac alone. */
export type SpeechChoice = 'online' | 'device'

/** The key that ends a dictation and sends it (docs/PLAN-dictate-send-and-sounds.md). */
export type SendKey = 'space' | 'return' | 'tab' | 'off'

/** The member's cleanup choice and the plain names of the models in use. */
export interface DictationSettings {
  speech: SpeechChoice
  cleanup: CleanupChoice
  sendKey: SendKey
  sounds: SoundTheme
  /** False when the server has no AI key: nothing is cleaned, whatever the choice. */
  cleanupAvailable: boolean
  models: { speech: string; offline: string; fast: string; careful: string }
}

export const DICTATION_WORDS_CHANGED = 'hotsauce:dictation-words-changed'

async function saveWords(scope: WordScope, change: { add: string[] } | { words: string[] }) {
  const result = await request<{ scope: WordScope; words: string[] }>('/api/dictation/words', {
    method: 'PUT',
    json: { scope, ...change },
  })
  window.dispatchEvent(new Event(DICTATION_WORDS_CHANGED))
  return result
}

export const dictationApi = {
  /** The member's Macs, their phones with `'phone'` (PLAN-android R5), or their iPhones. */
  devices: (kind: DeviceKind = 'mac') =>
    request<DictationDevice[]>(
      kind === 'mac' ? '/api/dictation/devices' : `/api/dictation/devices?kind=${kind}`,
    ),
  /** A new device token. It is shown once: the server keeps only its hash. */
  connect: (name: string) =>
    request<DictationDevice & { token: string }>('/api/dictation/devices', {
      method: 'POST',
      json: { name },
    }),
  /** Today gets widgets only. The Android consent prompt also covers recording. */
  connectPhone: (name: string, recording = false) =>
    request<DictationDevice & { token: string }>('/api/dictation/devices', {
      method: 'POST',
      json: { name, kind: 'phone', recording },
    }),
  /** An iPhone for dictating through Shortcuts; its key is shown once (PLAN-iphone-dictation R1). */
  connectIphone: (name: string) =>
    request<DictationDevice & { token: string }>('/api/dictation/devices', {
      method: 'POST',
      json: { name, kind: 'iphone' },
    }),
  revoke: (id: string) =>
    request<void>(`/api/dictation/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  words: () => request<DictationWords>('/api/dictation/words'),
  settings: () => request<DictationSettings>('/api/dictation/settings'),
  setChoice: (
    choice:
      | { cleanup: CleanupChoice }
      | { speech: SpeechChoice }
      | { sendKey: SendKey }
      | { sounds: SoundTheme },
  ) => request<DictationSettings>('/api/dictation/settings', { method: 'PUT', json: choice }),
  /** Speech in, cleaned-up text out (the browser's recording; nothing is kept on the server). */
  transcribe: (audio: Blob, mode: QuickDictationMode = 'clean') =>
    request<{ text: string }>('/api/dictation/transcribe', {
      method: 'POST',
      query: { mode, app_name: 'Hotsauce Voice' },
      body: audio,
      contentType: (audio.type || 'audio/webm').split(';')[0] ?? 'audio/webm',
    }),
  history: () => request<{ items: QuickDictationItem[] }>('/api/dictation/history'),
  addHistory: (text: string, mode: QuickDictationMode) =>
    request<{ item: QuickDictationItem }>('/api/dictation/history', {
      method: 'POST',
      json: { text, mode },
    }),
  deleteHistory: (id: string) =>
    request<void>(`/api/dictation/history/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  clearHistory: () => request<void>('/api/dictation/history', { method: 'DELETE' }),
  writingStyle: () => request<{ style: string }>('/api/dictation/style'),
  setWritingStyle: (style: string) =>
    request<{ style: string }>('/api/dictation/style', { method: 'PUT', json: { style } }),
  modes: () =>
    request<{ modes: DictationCustomMode[]; defaults: DictationCustomMode[] }>(
      '/api/dictation/modes',
    ),
  setModes: (modes: DictationCustomMode[]) =>
    request<{ modes: DictationCustomMode[]; defaults: DictationCustomMode[] }>(
      '/api/dictation/modes',
      { method: 'PUT', json: { modes } },
    ),
  dismissSuggestion: (word: string) =>
    request<void>('/api/dictation/suggestions/dismiss', { method: 'POST', json: { word } }),
  setHeardAs: (scope: WordScope, word: string, heard: string[]) =>
    request<{ scope: WordScope; word: string; heard: string[] }>('/api/dictation/words/heard-as', {
      method: 'PUT',
      json: { scope, word, heard },
    }),
  /** Adds to the list as it is now on the server, so nobody else's new words are lost. */
  addWords: (scope: WordScope, add: string[]) => saveWords(scope, { add }),
  setWords: (scope: WordScope, words: string[]) => saveWords(scope, { words }),
  setSnippets: (scope: WordScope, snippets: DictationSnippet[]) =>
    request<{ scope: WordScope; snippets: DictationSnippet[] }>('/api/dictation/snippets', {
      method: 'PUT',
      json: { scope, snippets },
    }),
  /** Re-runs cleanup or Write it out on an existing transcript (docs/PLAN-dictate-try-again.md). */
  clean: (body: {
    text: string
    mode: 'clean' | 'literal' | 'voice'
    cleanup?: 'fast' | 'careful'
    force?: boolean
    app_name?: string
    app_bundle?: string
  }) =>
    request<{ text: string; raw: string; cleaned: boolean }>('/api/dictation/clean', {
      method: 'POST',
      json: body,
    }),
}

export interface DictationCustomMode {
  id: string
  name: string
  baseMode: 'clean' | 'literal' | 'voice'
  instructions: string
  apps: string[]
  enabled: boolean
}

/** The link the Mac app opens to connect itself; also the code to paste when it isn't installed. */
export function connectLink(token: string, server: string): string {
  const params = new URLSearchParams({ token, server })
  const scheme = isVoiceEdition() ? 'hearth-voice-dictate' : 'hearth-dictate'
  return `${scheme}://connect?${params.toString()}`
}
