import { createReadStream } from 'node:fs'

// Session audio is 16 kHz mono PCM16 little-endian (ARCHITECTURE §7.1): 32 bytes a millisecond.
const BYTES_PER_MS = 32

export interface SilenceOptions {
  /** Loudness is measured over frames this long. */
  frameMs?: number
  /** A frame is never silent above this (RMS, dB below full scale), however loud the file. */
  ceilingDb?: number
  /** A frame is silent only within this many dB of the file's noise floor (its 10th percentile)… */
  floorMarginDb?: number
  /** …and at least this many dB under its speech level (90th percentile of the louder frames). */
  speechMarginDb?: number
  /** Silent stretches at least this long are shortened. */
  minSilenceMs?: number
  /**
   * What is left of each shortened stretch, half at each edge. Longer than the speech service's
   * utterance split (`utt_split`, 0.8 s), so separate turns never come back as one utterance.
   */
  keepMs?: number
}

const DEFAULTS: Required<SilenceOptions> = {
  frameMs: 20,
  ceilingDb: -50,
  floorMarginDb: 6,
  speechMarginDb: 30,
  minSilenceMs: 2_000,
  keepMs: 1_200,
}

/** Exact digital silence (a muted tab) is silent whatever else the file holds. */
const DIGITAL_SILENCE_DB = -90
/** The quietest a noise floor is taken to be, so digital silence doesn't drag it to -infinity. */
const FLOOR_MIN_DB = -90

/**
 * The level (dBFS) under which a frame of this file counts as silent: within `floorMarginDb` of
 * its noise floor, `speechMarginDb` under its speech, and never above `ceilingDb`. A quiet speaker
 * in a loud meeting stays above it.
 */
export function silenceThresholdDb(frameDbs: ArrayLike<number>, opts: SilenceOptions = {}): number {
  const o = { ...DEFAULTS, ...opts }
  if (frameDbs.length === 0) return DIGITAL_SILENCE_DB
  const sorted = Float64Array.from(frameDbs).sort()
  const floor = Math.max(FLOOR_MIN_DB, percentile(sorted, 0.1))
  const louder = sorted.subarray(lowerBound(sorted, floor + 10))
  // No frame clearly above the floor: nothing to tell speech from, so nothing is cut.
  const speech = louder.length > 0 ? percentile(louder, 0.9) : floor
  return Math.min(o.ceilingDb, floor + o.floorMarginDb, speech - o.speechMarginDb)
}

function percentile(sorted: Float64Array, q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
}

function lowerBound(sorted: Float64Array, value: number): number {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if ((sorted[mid] ?? 0) < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** A stretch of the original audio that is kept: bytes `[from, to)`, starting at byte `at` of the trimmed audio. */
export interface KeptSpan {
  from: number
  to: number
  at: number
}

/**
 * The spans of a PCM file left once long silences are shortened, given the silent stretches
 * (`[start, end)` in bytes, ordered, not overlapping) and the file's length. Every byte outside a
 * long silence is kept; of each long silence, `keepMs / 2` stays at each edge.
 */
export function planTrim(
  silences: ReadonlyArray<readonly [number, number]>,
  totalBytes: number,
  opts: SilenceOptions = {},
): KeptSpan[] {
  const o = { ...DEFAULTS, ...opts }
  const minBytes = o.minSilenceMs * BYTES_PER_MS
  // Even, so a cut never splits a sample.
  const pad = Math.floor((o.keepMs * BYTES_PER_MS) / 4) * 2
  const spans: KeptSpan[] = []
  let from = 0
  let at = 0
  for (const [start, end] of silences) {
    if (end - start < minBytes || end - start <= 2 * pad) continue
    const cutFrom = start + pad
    const cutTo = end - pad
    if (cutFrom > from) {
      spans.push({ from, to: cutFrom, at })
      at += cutFrom - from
    }
    from = Math.max(from, cutTo)
  }
  if (totalBytes > from) spans.push({ from, to: totalBytes, at })
  return spans
}

/**
 * Where the trimmed audio's times fall in the original recording. Speech-to-text runs on the
 * trimmed audio; its times go back through `toOriginalMs` so the transcript, speaker turns and
 * seeking in the kept recording line up with the original.
 */
export class TrimMap {
  readonly spans: readonly KeptSpan[]
  readonly originalBytes: number
  readonly trimmedBytes: number

  constructor(spans: readonly KeptSpan[], originalBytes: number) {
    this.spans = spans
    this.originalBytes = originalBytes
    const last = spans.at(-1)
    this.trimmedBytes = last ? last.at + (last.to - last.from) : 0
  }

  /**
   * The original time (ms) of a time in the trimmed audio. A time on a cut belongs to the speech
   * after it when it starts something (`start`) and to the speech before it when it ends something
   * (`end`), so a segment never grows to swallow the silence that was taken out.
   */
  toOriginalMs(trimmedMs: number, edge: 'start' | 'end' = 'start'): number {
    if (this.spans.length === 0) return trimmedMs
    const b = Math.max(0, trimmedMs * BYTES_PER_MS)
    const span = this.spans[this.#spanAt(b, edge)] as KeptSpan
    const offset = Math.min(Math.max(0, b - span.at), span.to - span.from)
    return (span.from + offset) / BYTES_PER_MS
  }

  /** The trimmed time (ms) of an original time; a time inside a removed silence lands on its cut. */
  toTrimmedMs(originalMs: number): number {
    const b = Math.max(0, originalMs * BYTES_PER_MS)
    let out = 0
    for (const s of this.spans) {
      if (b < s.from) break
      out = s.at + Math.min(b, s.to) - s.from
    }
    return out / BYTES_PER_MS
  }

  /** Which kept span a time (ms) of the trimmed audio falls in; times on a cut start the next. */
  spanIndex(trimmedMs: number): number {
    return this.spans.length === 0
      ? 0
      : this.#spanAt(Math.max(0, trimmedMs * BYTES_PER_MS), 'start')
  }

  /** Where kept span `index` ends in the trimmed audio (ms): the cut after it. */
  spanEndMs(index: number): number {
    const span = this.spans[index]
    return span ? (span.at + span.to - span.from) / BYTES_PER_MS : this.trimmedBytes / BYTES_PER_MS
  }

  /** The last span starting at or before trimmed byte `b` (`start`), or before it (`end`). */
  #spanAt(b: number, edge: 'start' | 'end'): number {
    const spans = this.spans
    let lo = 0
    let hi = spans.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      const at = spans[mid]?.at ?? 0
      if (edge === 'start' ? at <= b : at < b) lo = mid
      else hi = mid - 1
    }
    return lo
  }
}

/**
 * Reads a PCM file's first `bytes` bytes once and returns its silent stretches (`[start, end)`
 * in bytes, frame-aligned), by `silenceThresholdDb`. A last frame shorter than `frameMs` counts
 * as sound.
 */
export async function findSilences(
  file: string,
  bytes: number,
  opts: SilenceOptions = {},
  signal?: AbortSignal,
): Promise<Array<[number, number]>> {
  const o = { ...DEFAULTS, ...opts }
  const frameBytes = o.frameMs * BYTES_PER_MS
  const samples = frameBytes / 2
  const silences: Array<[number, number]> = []
  if (bytes <= 0) return silences
  let dbs = new Float64Array(Math.ceil(bytes / frameBytes))
  let frames = 0
  let carry: Buffer = Buffer.alloc(0)
  for await (const chunk of createReadStream(file, { start: 0, end: bytes - 1 })) {
    signal?.throwIfAborted()
    const buf = carry.length > 0 ? Buffer.concat([carry, chunk as Buffer]) : (chunk as Buffer)
    let i = 0
    for (; i + frameBytes <= buf.length; i += frameBytes) {
      let sum = 0
      for (let j = i; j < i + frameBytes; j += 2) {
        const v = buf.readInt16LE(j)
        sum += v * v
      }
      const rms = Math.sqrt(sum / samples)
      dbs[frames++] = rms > 0 ? 20 * Math.log10(rms / 32_768) : -120
    }
    carry = buf.subarray(i)
  }
  dbs = dbs.subarray(0, frames)
  const threshold = silenceThresholdDb(dbs, o)
  let runStart = -1
  for (let f = 0; f < frames; f++) {
    const db = dbs[f] ?? 0
    if (db < threshold || db < DIGITAL_SILENCE_DB) {
      if (runStart < 0) runStart = f
    } else if (runStart >= 0) {
      silences.push([runStart * frameBytes, f * frameBytes])
      runStart = -1
    }
  }
  if (runStart >= 0) silences.push([runStart * frameBytes, frames * frameBytes])
  return silences
}

/** Where long silences in a PCM file could be cut, as a map from trimmed to original times. */
export async function silenceMap(
  file: string,
  bytes: number,
  opts: SilenceOptions = {},
  signal?: AbortSignal,
): Promise<TrimMap> {
  const silences = await findSilences(file, bytes, opts, signal)
  return new TrimMap(planTrim(silences, bytes, opts), bytes)
}

/** The kept spans of a PCM file, in order, read from disk as they are consumed: the trimmed PCM. */
export async function* readSpans(
  file: string,
  spans: ReadonlyArray<{ from: number; to: number }>,
  signal?: AbortSignal,
): AsyncGenerator<Buffer> {
  for (const span of spans) {
    if (span.to <= span.from) continue
    for await (const chunk of createReadStream(file, { start: span.from, end: span.to - 1 })) {
      signal?.throwIfAborted()
      yield chunk as Buffer
    }
  }
}
