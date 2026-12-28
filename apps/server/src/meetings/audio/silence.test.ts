import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { syntheticSpeech } from '../../../test/helpers/speech.js'
import {
  findSilences,
  planTrim,
  readSpans,
  silenceMap,
  silenceThresholdDb,
  TrimMap,
} from './silence.js'

const MS = 32 // bytes of 16 kHz PCM16 a millisecond

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hotsauce-silence-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

/** Ordered, non-overlapping silent stretches (bytes) inside a file of `total` bytes. */
const layout = fc
  .tuple(
    fc.array(fc.tuple(fc.integer({ min: 0, max: 4_000 }), fc.integer({ min: 0, max: 6_000 })), {
      maxLength: 12,
    }),
    fc.integer({ min: 0, max: 3_000 }),
  )
  .map(([gaps, tail]) => {
    const silences: Array<[number, number]> = []
    let pos = 0
    for (const [soundMs, silenceMs] of gaps) {
      pos += soundMs * MS
      if (silenceMs > 0) silences.push([pos, pos + silenceMs * MS])
      pos += silenceMs * MS
    }
    return { silences, total: pos + tail * MS }
  })

describe('planTrim and TrimMap', () => {
  it('keeps every sound and every short pause, and shortens long silences to 1.2 s', () => {
    fc.assert(
      fc.property(layout, ({ silences, total }) => {
        const spans = planTrim(silences, total)
        const map = new TrimMap(spans, total)
        // Spans are ordered, disjoint, inside the file, and packed end to end in the trimmed audio.
        let at = 0
        let prev = 0
        for (const s of spans) {
          expect(s.from).toBeGreaterThanOrEqual(prev)
          expect(s.to).toBeGreaterThan(s.from)
          expect(s.to).toBeLessThanOrEqual(total)
          expect(s.at).toBe(at)
          at += s.to - s.from
          prev = s.to
        }
        expect(map.trimmedBytes).toBe(at)
        const kept = (b: number) => spans.some((s) => b >= s.from && b < s.to)
        // Sound is never cut: every byte outside the silences is kept.
        let cursor = 0
        for (const [start, end] of [...silences, [total, total] as [number, number]]) {
          for (let b = cursor; b < start; b += 997) expect(kept(b)).toBe(true)
          cursor = end
        }
        // Each silence keeps all of itself when under 2 s, or exactly 1.2 s (more than the speech
        // service's 0.8 s utterance split) when longer.
        for (const [start, end] of silences) {
          let left = 0
          for (const s of spans) left += Math.max(0, Math.min(s.to, end) - Math.max(s.from, start))
          expect(left).toBe(end - start >= 2_000 * MS ? 1_200 * MS : end - start)
        }
      }),
    )
  })

  it('maps trimmed times back to original times', () => {
    fc.assert(
      fc.property(
        layout,
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 2, maxLength: 20 }),
        ({ silences, total }, fractions) => {
          const map = new TrimMap(planTrim(silences, total), total)
          const trimmedMs = map.trimmedBytes / MS
          const removedMs = (total - map.trimmedBytes) / MS
          const times = fractions.map((f) => f * trimmedMs).sort((a, b) => a - b)
          let last = -1
          for (const t of times) {
            const start = map.toOriginalMs(t, 'start')
            const end = map.toOriginalMs(t, 'end')
            // Never earlier than the trimmed time, never later by more than was taken out.
            expect(start).toBeGreaterThanOrEqual(t - 1e-9)
            expect(start - t).toBeLessThanOrEqual(removedMs + 1e-9)
            // Monotonic, and an end never lies after the start at the same time.
            expect(start).toBeGreaterThanOrEqual(last)
            expect(end).toBeLessThanOrEqual(start + 1e-9)
            last = start
            // Times land in kept audio, never inside a removed silence (an empty file has none).
            const b = start * MS
            const inKept = map.spans.some((s) => b >= s.from - 1e-6 && b <= s.to + 1e-6)
            expect(inKept || total === 0).toBe(true)
            // And come back again.
            expect(map.toTrimmedMs(start)).toBeCloseTo(t, 6)
          }
        },
      ),
    )
  })

  it('is the identity when nothing is long enough to cut', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_999 }),
        fc.integer({ min: 0, max: 600_000 }),
        (silenceMs, t) => {
          const total = 600_000 * MS
          const map = new TrimMap(planTrim([[MS * 1_000, MS * (1_000 + silenceMs)]], total), total)
          expect(map.trimmedBytes).toBe(total)
          expect(map.toOriginalMs(t)).toBe(t)
          expect(map.toTrimmedMs(t)).toBe(t)
        },
      ),
    )
  })

  it('puts a time on a cut after the silence when it starts, before it when it ends', () => {
    // 2 s of sound, 10 s of silence, 2 s of sound: 2.6 s kept, 8.8 s cut, 2.6 s kept.
    const total = 14_000 * MS
    const map = new TrimMap(planTrim([[2_000 * MS, 12_000 * MS]], total), total)
    expect(map.trimmedBytes / MS).toBe(5_200)
    expect(map.toOriginalMs(2_600, 'start')).toBe(11_400)
    expect(map.toOriginalMs(2_600, 'end')).toBe(2_600)
    expect(map.toOriginalMs(3_000)).toBe(11_800)
    expect(map.toOriginalMs(1_000)).toBe(1_000)
    expect(map.toOriginalMs(99_000)).toBe(14_000)
    expect(map.toTrimmedMs(7_000)).toBe(2_600)
    expect([0, 2_599, 2_600, 5_000].map((t) => map.spanIndex(t))).toEqual([0, 0, 1, 1])
  })
})

describe('silenceThresholdDb', () => {
  const frames = (counts: Array<[db: number, n: number]>) =>
    counts.flatMap(([db, n]) => Array<number>(n).fill(db))

  it('sits near the noise floor, well under the speech, and never above -50 dBFS', () => {
    // A quiet room (-70) with speech at -20: 6 dB over the floor.
    expect(
      silenceThresholdDb(
        frames([
          [-70, 40],
          [-20, 60],
        ]),
      ),
    ).toBe(-64)
    // A noisy room (-45 floor): capped at -50 and 30 dB under the speech (-25).
    expect(
      silenceThresholdDb(
        frames([
          [-45, 40],
          [-15, 60],
        ]),
      ),
    ).toBe(-50)
    expect(
      silenceThresholdDb(
        frames([
          [-58, 40],
          [-25, 60],
        ]),
      ),
    ).toBe(-55)
    // Digital silence doesn't drag the floor to -infinity.
    expect(
      silenceThresholdDb(
        frames([
          [-120, 40],
          [-20, 60],
        ]),
      ),
    ).toBe(-84)
    // Mostly silence: the speech level still comes from the speech frames.
    expect(
      silenceThresholdDb(
        frames([
          [-70, 95],
          [-20, 5],
        ]),
      ),
    ).toBe(-64)
    // Nothing clearly above the floor: nothing counts as silent.
    expect(silenceThresholdDb(frames([[-60, 100]]))).toBe(-90)
  })
})

describe('findSilences and readSpans', () => {
  it('finds the long silences in speech-like audio and streams only what is kept', async () => {
    const pcm = syntheticSpeech([
      { silenceMs: 3_000 },
      { speechMs: 4_000 },
      { silenceMs: 400 },
      { speechMs: 3_000 },
      { silenceMs: 20_000 },
      { speechMs: 5_000 },
      { silenceMs: 30_000 },
    ])
    const file = join(dir, 'them.pcm')
    await writeFile(file, pcm)
    const silences = await findSilences(file, pcm.length)
    const long = silences.filter(([s, e]) => e - s >= 2_000 * MS).map(([s, e]) => [s / MS, e / MS])
    expect(long).toEqual([
      [0, 3_000],
      [10_400, 30_400],
      [35_400, 65_400],
    ])
    const map = await silenceMap(file, pcm.length)
    // 12.4 s of speech (the 0.4 s pause and the dips between words included) plus 1.2 s for
    // each of the three long silences: 65.4 s in, 16 s out.
    expect(map.trimmedBytes / MS).toBe(16_000)
    const chunks: Buffer[] = []
    for await (const chunk of readSpans(file, map.spans)) chunks.push(chunk)
    const trimmed = Buffer.concat(chunks)
    expect(trimmed.length).toBe(map.trimmedBytes)
    // The last burst of speech, cut out of the original, is where the map says it is.
    const at = map.toTrimmedMs(30_400 - 600) * MS
    expect(trimmed.subarray(at, at + 5_000 * MS)).toEqual(
      pcm.subarray((30_400 - 600) * MS, (35_400 - 600) * MS),
    )
  })

  it('never cuts a quiet speaker (about -52 dBFS) between loud ones', async () => {
    const pcm = syntheticSpeech([
      { speechMs: 5_000 },
      { silenceMs: 5_000 },
      { speechMs: 5_000, gainDb: -30 },
      { silenceMs: 5_000 },
      { speechMs: 5_000 },
    ])
    const file = join(dir, 'them.pcm')
    await writeFile(file, pcm)
    const map = await silenceMap(file, pcm.length)
    // Only the two real silences are shortened: 25 s in, 15 s + 2 × 1.2 s out.
    expect(map.trimmedBytes / MS).toBe(17_400)
    for (let ms = 10_000; ms < 15_000; ms += 10) {
      expect(map.toOriginalMs(map.toTrimmedMs(ms))).toBe(ms)
    }
  })

  it('treats a file of nothing but sound, or of nothing at all, as nothing to cut', async () => {
    const pcm = syntheticSpeech([{ speechMs: 2_000 }])
    const file = join(dir, 'me.pcm')
    await writeFile(file, pcm)
    expect((await silenceMap(file, pcm.length)).trimmedBytes).toBe(pcm.length)
    expect(await findSilences(file, 0)).toEqual([])
  })

  it('cuts long digital silence (a muted tab) even when nothing else is quiet', async () => {
    const speech = syntheticSpeech([{ speechMs: 3_000 }])
    const pcm = Buffer.concat([speech, Buffer.alloc(10_000 * MS), speech])
    const file = join(dir, 'them.pcm')
    await writeFile(file, pcm)
    expect((await silenceMap(file, pcm.length)).trimmedBytes / MS).toBe(7_200)
  })
})
