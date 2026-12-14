import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '../../../api/types'
import { groupSegments, speakerLabel, transcriptText } from './transcriptGroups'

function seg(
  track: 'me' | 'them',
  speaker: string,
  at: number,
  text: string,
  final = true,
): TranscriptSegment {
  return { track, speaker, at, durationMs: 500, text, final }
}

describe('speaker labels (docs/PLAN-live-transcript.md R2)', () => {
  it('names the member’s own mic', () => {
    expect(speakerLabel({ track: 'me', speaker: 'Me' }, 'Morgan Holland')).toBe(
      'Morgan Holland’s mic',
    )
    expect(speakerLabel({ track: 'me', speaker: 'Me' }, '  ')).toBe('Your mic')
    expect(speakerLabel({ track: 'me', speaker: 'Me' })).toBe('Your mic')
  })

  it('keeps supplied speaker labels and does not invent names for call audio', () => {
    expect(speakerLabel({ track: 'them', speaker: 'Speaker 2' })).toBe('Speaker 2')
    expect(speakerLabel({ track: 'them', speaker: ' Dana Lee ' })).toBe('Dana Lee')
    expect(speakerLabel({ track: 'them', speaker: 'Them' })).toBe('Call audio')
    expect(speakerLabel({ track: 'them', speaker: ' ' })).toBe('Call audio')
  })
})

describe('grouping the live transcript (R1)', () => {
  it('merges a speaker’s consecutive lines and keeps the arriving words as the tail', () => {
    const groups = groupSegments(
      [
        seg('me', 'Me', 0, 'Hello.'),
        seg('me', 'Me', 1_000, 'Can you hear me?'),
        seg('them', 'Them', 3_000, 'Yes, loud'),
        seg('them', 'Them', 4_000, 'and clear', false),
      ],
      'Dana Lee',
    )
    expect(groups).toEqual([
      expect.objectContaining({
        label: 'Dana Lee’s mic',
        at: 0,
        text: 'Hello. Can you hear me?',
        pending: '',
      }),
      expect.objectContaining({
        label: 'Call audio',
        at: 3_000,
        text: 'Yes, loud',
        pending: 'and clear',
      }),
    ])
  })

  it('starts a group for a partial nobody is speaking yet', () => {
    const [group] = groupSegments([seg('them', 'Speaker 1', 0, 'Hi', false)])
    expect(group).toMatchObject({ label: 'Speaker 1', text: '', pending: 'Hi' })
  })

  it('breaks up a long same-speaker run and repeats the label and time', () => {
    const phrase = 'A shorter portion of the transcript is easier to scan. '.repeat(4).trim()
    const groups = groupSegments([
      seg('them', 'Speaker 2', 1_000, phrase),
      seg('them', 'Speaker 2', 2_000, phrase),
      seg('them', 'Speaker 2', 22_000, 'This is a later thought.'),
      seg('them', 'Speaker 2', 23_000, 'Still talking', false),
    ])
    expect(groups.map(({ label, at, text, pending }) => ({ label, at, text, pending }))).toEqual([
      { label: 'Speaker 2', at: 1_000, text: phrase, pending: '' },
      { label: 'Speaker 2', at: 2_000, text: phrase, pending: '' },
      { label: 'Speaker 2', at: 22_000, text: 'This is a later thought.', pending: 'Still talking' },
    ])
    expect(new Set(groups.map((group) => group.key)).size).toBe(3)
  })

  const segment = fc.record({
    track: fc.constantFrom<'me' | 'them'>('me', 'them'),
    speaker: fc.constantFrom('Me', 'Them', 'Speaker 1', 'Speaker 2'),
    at: fc.nat(10_000_000),
    durationMs: fc.nat(5_000),
    text: fc.stringMatching(/^[a-z]{1,8}( [a-z]{1,8}){0,3}$/),
    final: fc.boolean(),
  })

  it('keeps every word in order across speaker rows', () => {
    fc.assert(
      fc.property(fc.array(segment, { maxLength: 40 }), (segments) => {
        const groups = groupSegments(segments, 'Me Person')
        const words = (s: string) => s.split(' ').filter(Boolean)
        expect(groups.flatMap((g) => [...words(g.text), ...words(g.pending)])).toEqual(
          segments.flatMap((s) => words(s.text)),
        )
        expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length)
      }),
    )
  })
})

describe('copying the transcript (R6)', () => {
  it('writes one labelled, timed line per group', () => {
    const groups = groupSegments(
      [seg('me', 'Me', 65_000, 'First.'), seg('them', 'Speaker 1', 70_000, 'Second', false)],
      'Dana',
    )
    expect(transcriptText(groups)).toBe('Dana’s mic (1:05): First.\nSpeaker 1 (1:10): Second')
  })
})
