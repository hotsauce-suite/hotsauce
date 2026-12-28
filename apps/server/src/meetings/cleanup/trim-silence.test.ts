import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { syntheticSpeech } from '../../../test/helpers/speech.js'
import type { TranscriptSegment } from '../transcriber/types.js'
import { FakeRetranscriber, type MeetingRetranscriber } from './retranscriber.js'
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

describe('SilenceTrimmingRetranscriber', () => {
  it('sends the speech without the long silences and times the answer in the original', async () => {
    // A call where the other side talks for 5 s, is quiet for a minute, then talks for 5 s more.
    const input = await track([{ speechMs: 5_000 }, { silenceMs: 60_000 }, { speechMs: 5_000 }])
    const fake = new FakeRetranscriber()
    const trimmer = new SilenceTrimmingRetranscriber(fake, { log: (m) => logs.push(m) })
    const segments = await trimmer.transcribe(input)

    // 70 s recorded; 5 s + 0.5 s pause + 5 s (to a frame) sent.
    expect(input.bytes / 32_000).toBe(70)
    const sent = (fake.calls[0]?.bytes ?? 0) / 32_000
    expect(sent).toBeGreaterThan(10)
    expect(sent).toBeLessThan(11)
    expect(fake.calls[0]?.vocabulary).toEqual(['Dana Lee'])
    expect(logs.join('\n')).toMatch(/them track trimmed of silence, 11 s sent of 70 s/)
    // The fake hears one line a second of what it was sent: the first five at 0–4 s, the rest
    // after the quiet minute, where they were said.
    const ats = segments.map((s) => Math.floor(s.at / 1000))
    expect(ats.slice(0, 5)).toEqual([0, 1, 2, 3, 4])
    expect(ats.slice(-5)).toEqual([65, 66, 67, 68, 69])
    expect(ats.every((s) => s < 6 || s >= 64)).toBe(true)
    // A line that crosses the cut (5–6 s sent) spans the quiet minute, as it does in the original;
    // every other line keeps its second (the fake's last runs past the 10.5 s sent and ends with
    // the recording), and the copy sent is gone.
    const crossing = segments.filter((s) => s.durationMs !== 1_000)
    expect(crossing.map((s) => [s.at, s.at + s.durationMs])).toEqual([
      [5_000, 65_500],
      [69_500, 70_000],
    ])
    expect(await readdir(dir)).toEqual(['them.pcm'])
  })

  it('sends the track as it is when there is little silence to take out', async () => {
    const input = await track([{ speechMs: 8_000 }, { silenceMs: 4_000 }, { speechMs: 8_000 }])
    const fake = new FakeRetranscriber()
    await new SilenceTrimmingRetranscriber(fake, { log: (m) => logs.push(m) }).transcribe(input)
    expect(fake.calls[0]).toMatchObject({ file: input.file, bytes: input.bytes })
    expect(logs).toEqual([])
  })

  it('removes the trimmed copy when the speech service fails', async () => {
    const input = await track([{ speechMs: 2_000 }, { silenceMs: 30_000 }])
    const failing = new FakeRetranscriber({ fail: true })
    await expect(
      new SilenceTrimmingRetranscriber(failing, { log: () => {} }).transcribe(input),
    ).rejects.toThrow(/refused/)
    expect(await readdir(dir)).toEqual(['them.pcm'])
  })

  it('maps a speaker turn that spans the cut back over the whole silence', async () => {
    const input = await track([{ speechMs: 2_000 }, { silenceMs: 30_000 }, { speechMs: 2_000 }])
    // One utterance from 1 s to 3.5 s of the trimmed audio, crossing the cut at 2.25 s.
    const spanning: MeetingRetranscriber = {
      async transcribe(i) {
        const seg: TranscriptSegment = {
          track: i.track,
          speaker: 'Speaker 1',
          at: 1_000,
          durationMs: 2_500,
          text: 'before and after',
          final: true,
        }
        return [seg]
      },
    }
    const [seg] = await new SilenceTrimmingRetranscriber(spanning, { log: () => {} }).transcribe(
      input,
    )
    expect(seg?.at).toBe(1_000)
    // Sent: 2 s of speech and 0.25 s of pause, the cut, 0.25 s of pause and the speech after.
    // So it ends 1 s into the speech after the 30 s silence: 33 s into the original.
    expect((seg?.at ?? 0) + (seg?.durationMs ?? 0)).toBe(33_000)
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
