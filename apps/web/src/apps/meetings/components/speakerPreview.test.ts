import { describe, expect, it } from 'vitest'
import {
  previewTrackFor,
  previewWindow,
  sampleForSpeaker,
  VOICE_PREVIEW_LEAD_IN_SECONDS,
  VOICE_PREVIEW_SECONDS,
} from './speakerPreview'

describe('sampleForSpeaker', () => {
  it('picks the first substantive line (>= 25 chars) over short backchannels', () => {
    const lines = [
      { at: 2, speaker: 'Speaker 1', text: 'Yeah.' },
      { at: 8, speaker: 'Speaker 1', text: 'Right, sure.' },
      {
        at: 19,
        speaker: 'Speaker 1',
        text: 'Let us walk through the Q3 launch milestones before Friday.',
      },
      {
        at: 42,
        speaker: 'Speaker 1',
        text: 'Another long sentence that comes later in the call.',
      },
    ]
    expect(sampleForSpeaker(lines, 'Speaker 1')).toEqual({
      at: 19,
      text: 'Let us walk through the Q3 launch milestones before Friday.',
    })
  })

  it('falls back to the longest line when all lines are short', () => {
    const lines = [
      { at: 4, speaker: 'Speaker 2', text: 'Hi' },
      { at: 10, speaker: 'Speaker 2', text: 'Sounds good to me.' },
      { at: 15, speaker: 'Speaker 2', text: 'Yep.' },
    ]
    expect(sampleForSpeaker(lines, 'Speaker 2')).toEqual({
      at: 10,
      text: 'Sounds good to me.',
    })
  })

  it('returns null when the speaker has no lines', () => {
    expect(
      sampleForSpeaker([{ at: 1, speaker: 'Me', text: 'Hello there everyone' }], 'Speaker 1'),
    ).toBeNull()
  })
})

describe('previewTrackFor', () => {
  it('prefers the call track and falls back to mic track', () => {
    expect(previewTrackFor(['me', 'them'])).toBe('them')
    expect(previewTrackFor(['me'])).toBe('me')
    expect(previewTrackFor([])).toBeNull()
  })
})

describe('previewWindow', () => {
  it('clamps start to 0 and spans VOICE_PREVIEW_SECONDS', () => {
    expect(previewWindow(0.1)).toEqual({ start: 0, stop: VOICE_PREVIEW_SECONDS })
    expect(previewWindow(20)).toEqual({
      start: 20 - VOICE_PREVIEW_LEAD_IN_SECONDS,
      stop: 20 - VOICE_PREVIEW_LEAD_IN_SECONDS + VOICE_PREVIEW_SECONDS,
    })
  })
})
