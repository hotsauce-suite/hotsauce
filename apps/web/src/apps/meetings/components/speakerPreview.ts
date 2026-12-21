import type { TranscriptLine } from '@hotsauce/format'
import type { AudioTrack } from '../../../api/meetings'

/** Length of a speaker voice-sample preview clip, in seconds. */
export const VOICE_PREVIEW_SECONDS = 7

/** Start slightly before the line's timestamp so the first syllable isn't clipped. */
export const VOICE_PREVIEW_LEAD_IN_SECONDS = 0.4

/** Prefer lines with at least this many characters so the preview isn't just "Yeah" or "Okay". */
const SUBSTANTIVE_LINE_CHARS = 25

export interface SpeakerSample {
  /** Timestamp (seconds from start of recording) where the sample begins. */
  at: number
  /** Spoken text for that line (useful as a short preview quote / accessible title). */
  text: string
}

/**
 * Picks the clearest transcript line to preview a speaker's voice:
 * the first substantive line (>= 25 chars), falling back to their longest line.
 */
export function sampleForSpeaker(lines: TranscriptLine[], speaker: string): SpeakerSample | null {
  let longest: TranscriptLine | null = null
  for (const line of lines) {
    if (line.speaker !== speaker) continue
    const trimmed = line.text.trim()
    if (trimmed.length >= SUBSTANTIVE_LINE_CHARS) {
      return { at: line.at, text: trimmed }
    }
    if (!longest || trimmed.length > longest.text.trim().length) {
      longest = line
    }
  }
  return longest ? { at: longest.at, text: longest.text.trim() } : null
}

/**
 * Chooses which kept audio track holds the other speakers' voices:
 * prefers `'them'` (the call track), falling back to `'me'` (single-mic / uploaded recordings).
 */
export function previewTrackFor(tracks: AudioTrack[]): AudioTrack | null {
  if (tracks.includes('them')) return 'them'
  if (tracks.includes('me')) return 'me'
  return null
}

/** Computes the start and stop timestamps (in seconds) for playing a voice sample. */
export function previewWindow(at: number): { start: number; stop: number } {
  const start = Math.max(0, at - VOICE_PREVIEW_LEAD_IN_SECONDS)
  return { start, stop: start + VOICE_PREVIEW_SECONDS }
}
