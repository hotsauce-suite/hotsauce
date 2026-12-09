/**
 * The Mac app's offline speech model (docs/PLAN-offline-speech-model.md R6, R7). Inside the Mac
 * app, Dictate → Models asks about it and starts its download through
 * `webkit.messageHandlers.hotsauceSpeechModel` (apps/dictate-mac SpeechModelBridge). In a browser,
 * or a Mac app that predates it, there is no bridge and no section.
 */

export type SpeechModelRequest = { type: 'get' | 'download' | 'cancel' | 'remove' }

export interface SpeechModelBridge {
  postMessage(message: SpeechModelRequest): Promise<unknown> | undefined
}

export type SpeechModelPhase = 'absent' | 'downloading' | 'installed' | 'failed' | 'unsupported'

export interface SpeechModelState {
  state: SpeechModelPhase
  /** The model's name, as the Mac has it ("Cohere Transcribe 2 Nano"). */
  name: string
  /** Bytes downloaded so far, and of how many. */
  received: number
  total: number
  /** Why the last download failed; null otherwise. */
  error: string | null
}

export const SPEECH_MODEL_HANDLER = 'hotsauceSpeechModel'

const PHASES: SpeechModelPhase[] = ['absent', 'downloading', 'installed', 'failed', 'unsupported']

export function speechModelBridge(win: Window = window): SpeechModelBridge | null {
  const handlers = (win as { webkit?: { messageHandlers?: Record<string, SpeechModelBridge> } })
    .webkit?.messageHandlers
  return handlers?.[SPEECH_MODEL_HANDLER] ?? null
}

const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** The Mac's answer, checked: anything malformed is null. */
export function parseSpeechModel(reply: unknown): SpeechModelState | null {
  if (!reply || typeof reply !== 'object') return null
  const r = reply as Record<string, unknown>
  if (!PHASES.includes(r.state as SpeechModelPhase)) return null
  if (typeof r.name !== 'string' || !r.name) return null
  if (!count(r.received) || !count(r.total)) return null
  if (r.error !== undefined && r.error !== null && typeof r.error !== 'string') return null
  return {
    state: r.state as SpeechModelPhase,
    name: r.name,
    received: Math.min(r.received, r.total),
    total: r.total,
    error: typeof r.error === 'string' && r.error ? r.error : null,
  }
}

/** Asks the Mac; null when there is no bridge or it doesn't answer. */
export async function askSpeechModel(
  type: SpeechModelRequest['type'],
  bridge: SpeechModelBridge | null = speechModelBridge(),
): Promise<SpeechModelState | null> {
  if (!bridge) return null
  try {
    return parseSpeechModel(await bridge.postMessage({ type }))
  } catch {
    return null
  }
}

/** "530 MB", "1.2 GB". */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`
}
