// What the app chrome needs to know about the meeting being recorded: a tiny store, apart
// from the controller, so the indicator and the tab title don't pull audio code into the
// entry chunk. The transcript is not here; it changes every second and only the live page
// shows it.

import { useSyncExternalStore } from 'react'
import type { MeetingState, Track } from '../../../api/types'
import type { CaptureMode } from '../audio/capture'
import type { LinkStatus } from '../audio/socket'

export interface SaveOptions {
  keepAudio?: boolean
  allowMissingTranscript?: boolean
}

/** This recovery prompt shares the server's conflict code with unrelated stop errors. */
export function missingTranscript(message: string | null): boolean {
  return Boolean(message?.startsWith('No transcript was received for this recording.'))
}

export interface LiveSnapshot {
  id: string
  title: string
  /** A local destination choice stays authoritative through Stop, including while syncing. */
  savingTo?: 'personal' | 'team'
  syncingSpace?: boolean
  /** Undefined until the member or their auto-start preference has decided for this call. */
  assist?: { enabled: boolean; turnedOff: boolean; since: Record<Track, number> }
  startedAt: string
  state: MeetingState
  link: LinkStatus
  /** This page is capturing audio. False after a reload until capture is resumed. */
  capturing: boolean
  /** A track that ended on its own (the Meet tab share was stopped). */
  lostTrack: Track | null
  /** A web microphone is still attached but no longer delivering frames after unlock. */
  micStalled?: boolean
  /** How the attached capture listens, once there is one. */
  captureMode?: CaptureMode
  /** True when only the member's own microphone is muted while the call's other side keeps recording. */
  micMuted?: boolean
  /** The Mac app saw the call end: the meeting stops at this time (ms), unless kept. */
  callEndsAt?: number | null
  /** True for Dictate voice notes (`template === 'voice-note'`), not calendar/call meetings. */
  voiceNote?: boolean
  error: string | null
}

let snapshot: LiveSnapshot | null = null
const listeners = new Set<() => void>()

export function getLive(): LiveSnapshot | null {
  return snapshot
}

export function setLive(next: LiveSnapshot | null): void {
  snapshot = next
  for (const listener of listeners) listener()
}

export function patchLive(patch: Partial<LiveSnapshot>): void {
  if (snapshot) setLive({ ...snapshot, ...patch })
}

export function subscribeLive(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useLive(): LiveSnapshot | null {
  return useSyncExternalStore(subscribeLive, getLive)
}

/** "● Recording · Acme sync" while recording, "Paused · Acme sync" while paused. */
export function recordingTitle(live: Pick<LiveSnapshot, 'state' | 'title'>): string | null {
  if (live.state === 'recording') return `● Recording · ${live.title}`
  if (live.state === 'paused') return `Paused · ${live.title}`
  return null
}
