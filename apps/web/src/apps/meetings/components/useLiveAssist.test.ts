import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '../../../api/types'
import { speakerLabel } from './transcriptGroups'
import { toRecentTurns } from './useLiveAssist'

const seg = (track: 'me' | 'them', speaker: string, text: string): TranscriptSegment => ({
  track,
  speaker,
  at: 0,
  durationMs: 1000,
  text,
  final: true,
})

describe('Live assist speaker names', () => {
  it('uses the names the transcript shows', () => {
    const segments = [
      seg('me', '', 'Hi'),
      seg('them', 'Them', 'Hello'),
      seg('them', 'Speaker 2', 'Hey'),
    ]
    const turns = toRecentTurns(segments, 'Alex')
    expect(turns.map((t) => t.speaker)).toEqual(segments.map((s) => speakerLabel(s, 'Alex')))
    expect(turns.map((t) => t.speaker)).toEqual(['Alex’s mic', 'Call audio', 'Speaker 2'])
  })
})
