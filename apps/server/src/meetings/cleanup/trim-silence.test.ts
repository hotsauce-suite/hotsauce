import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { syntheticSpeech } from '../../../test/helpers/speech.js'
import { FakeRetranscriber, type HeardSegment, type MeetingRetranscriber } from './retranscriber.js'
import { SilenceTrimmingRetranscriber } from './trim-silence.js'

let dir: string
let logs: string[]
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hotsauce-trim-'))
  logs = []
})
afterEach(() => rm(dir, { recursive: true, force: true }))

async function track(parts: Parameters<typeof syntheticSpeech>[0]) {
  const pcm = syntheticSpeech(parts)
  const file = join(dir, 'them.pcm')
  await writeFile(file, pcm)
  return { track: 'them' as const, file, bytes: pcm.length, vocabulary: ['Dana Lee'] }
}

const lines = (segments: HeardSegment[]) =>
  segments.map((s) => [Math.round(s.at / 100) / 10, Math.round((s.at + s.durationMs) / 100) / 10])

describe('SilenceTrimmingRetranscriber', () => {
  it('sends the speech without the long silences and times the answer in the original', async () => {
    // A call where the other side talks for 5 s, is quiet for a minute, then talks for 5 s more.
    const input = await track([{ speechMs: 5_000 }, { silenceMs: 60_000 }, { speechMs: 5_000 }])
    // Hears words in what it is sent and splits utterances at 0.8 s of quiet, as Deepgram does.
    const fake = new FakeRetranscriber({ listen: true })
    const trimmer = new SilenceTrimmingRetranscriber(fake, { log: (m) => logs.push(m) })
    const segments = await trimmer.transcribe(input)

    // 70 s recorded; 5 s + 1.2 s of the quiet minute + 5 s sent.
    expect(input.bytes / 32_000).toBe(70)
    expect((fake.calls[0]?.bytes ?? 0) / 32_000).toBe(11.2)
    expect(fake.calls[0]?.vocabulary).toEqual(['Dana Lee'])
    expect(logs.join('\n')).toMatch(/them track trimmed of silence, 11 s sent of 70 s/)
    // Two lines, each where it was said, with no word lists left on them.
    expect(lines(segments)).toEqual([
      [0, 5],
      [65, 70],
    ])
    expect(segments.every((s) => !('words' in s))).toBe(true)
    // Nothing was copied: the kept spans were read from the track itself.
    expect(await readdir(dir)).toEqual(['them.pcm'])
  })

  it('keeps two turns apart that the speech service hears as one across a cut', async () => {
    // Speech at 0 s and at 23 s. Keeping only 0.5 s of the silence between them leaves a pause
    // shorter than the service's 0.8 s utterance split, so it joins them into one line.
    const input = await track([{ speechMs: 2_000 }, { silenceMs: 21_000 }, { speechMs: 2_000 }])
    const fake = new FakeRetranscriber({ listen: true })
    const trimmer = new SilenceTrimmingRetranscriber(fake, {
      silence: { keepMs: 500 },
      minSavedMs: 1_000,
      log: () => {},
    })
    const segments = await trimmer.transcribe(input)
    // What the service heard in what it was sent: one line.
    expect(await fake.transcribe(fake.calls[0] ?? input)).toHaveLength(1)
    // Split again at the cut by the words' times: each part where it was said.
    expect(lines(segments)).toEqual([
      [0, 2],
      [23, 25],
    ])
    expect(segments.map((s) => s.text.split(' ')[0])).toEqual(['w1', 'w5'])
  })

  it('keeps more of a long silence than the utterance split, so turns stay apart anyway', async () => {
    const input = await track([{ speechMs: 2_000 }, { silenceMs: 21_000 }, { speechMs: 2_000 }])
    const fake = new FakeRetranscriber({ listen: true })
    const segments = await new SilenceTrimmingRetranscriber(fake, { log: () => {} }).transcribe(
      input,
    )
    expect((fake.calls[0]?.bytes ?? 0) / 32_000).toBe(5.2)
    expect(await fake.transcribe(fake.calls[0] ?? input)).toHaveLength(2)
    expect(lines(segments)).toEqual([
      [0, 2],
      [23, 25],
    ])
  })

  it('sends the track as it is when there is little silence to take out', async () => {
    // 4 s of silence keeps 1.2 s: 2.8 s saved, under the 5 s worth trimming for.
    const input = await track([{ speechMs: 8_000 }, { silenceMs: 4_000 }, { speechMs: 8_000 }])
    const fake = new FakeRetranscriber({ listen: true })
    const segments = await new SilenceTrimmingRetranscriber(fake, {
      log: (m) => logs.push(m),
    }).transcribe(input)
    expect(fake.calls[0]).toMatchObject({ file: input.file, bytes: input.bytes })
    expect(fake.calls[0]?.spans).toBeUndefined()
    expect(logs).toEqual([])
    expect(lines(segments)).toEqual([
      [0, 8],
      [12, 20],
    ])
    expect(segments.every((s) => !('words' in s))).toBe(true)
  })

  it('passes a failure of the speech service on and leaves nothing behind', async () => {
    const input = await track([{ speechMs: 2_000 }, { silenceMs: 30_000 }])
    const failing = new FakeRetranscriber({ fail: true })
    await expect(
      new SilenceTrimmingRetranscriber(failing, { log: () => {} }).transcribe(input),
    ).rejects.toThrow(/refused/)
    expect(await readdir(dir)).toEqual(['them.pcm'])
  })

  it('splits a line that spans a cut at the cut, by its words', async () => {
    const input = await track([{ speechMs: 2_000 }, { silenceMs: 30_000 }, { speechMs: 2_000 }])
    // Sent: 2 s of speech and 0.6 s of the silence, the cut (at 2.6 s), 0.6 s more and the
    // speech after. One line from 1 s to 3.5 s of that, crossing the cut.
    const spanning: MeetingRetranscriber = {
      async transcribe(i) {
        return [
          {
            track: i.track,
            speaker: 'Speaker 1',
            at: 1_000,
            durationMs: 2_500,
            text: 'before after',
            final: true,
            words: [
              { at: 1_000, end: 2_000, text: 'before' },
              { at: 2_700, end: 3_500, text: 'after' },
            ],
          },
        ]
      },
    }
    const segments = await new SilenceTrimmingRetranscriber(spanning, {
      log: () => {},
    }).transcribe(input)
    // "after" was said 0.1 s past the cut, which is 31.4 s into the original.
    expect(segments.map((s) => [s.text, s.at, s.at + s.durationMs])).toEqual([
      ['before', 1_000, 2_000],
      ['after', 31_500, 32_300],
    ])
  })

  it('ends a one-word line timed across a cut where its kept speech ends', async () => {
    const input = await track([{ speechMs: 2_000 }, { silenceMs: 30_000 }, { speechMs: 2_000 }])
    // The cut is at 2.6 s of what was sent; the service timed one word from 2 s to 2.9 s.
    const straddling: MeetingRetranscriber = {
      async transcribe(i) {
        return [
          {
            track: i.track,
            speaker: 'Speaker 1',
            at: 2_000,
            durationMs: 900,
            text: 'okay',
            final: true,
            words: [{ at: 2_000, end: 2_900, text: 'okay' }],
          },
        ]
      },
    }
    const segments = await new SilenceTrimmingRetranscriber(straddling, {
      log: () => {},
    }).transcribe(input)
    // Not 2 s to 31.7 s: the line stops at the cut, 2.6 s into the original.
    expect(segments.map((s) => [s.at, s.at + s.durationMs])).toEqual([[2_000, 2_600]])
  })

  it('maps a line with no word times whole, across the silence', async () => {
    const input = await track([{ speechMs: 2_000 }, { silenceMs: 30_000 }, { speechMs: 2_000 }])
    const spanning: MeetingRetranscriber = {
      async transcribe(i) {
        return [
          {
            track: i.track,
            speaker: 'Speaker 1',
            at: 1_000,
            durationMs: 2_500,
            text: 'before after',
            final: true,
          },
        ]
      },
    }
    const [seg] = await new SilenceTrimmingRetranscriber(spanning, { log: () => {} }).transcribe(
      input,
    )
    expect([seg?.at, (seg?.at ?? 0) + (seg?.durationMs ?? 0)]).toEqual([1_000, 32_300])
  })

  it('stops reading when the job is aborted', async () => {
    const input = await track([{ speechMs: 2_000 }, { silenceMs: 30_000 }])
    const fake = new FakeRetranscriber()
    await expect(
      new SilenceTrimmingRetranscriber(fake, { log: () => {} }).transcribe({
        ...input,
        signal: AbortSignal.abort(),
      }),
    ).rejects.toThrow()
    expect(fake.calls).toHaveLength(0)
  })
})
