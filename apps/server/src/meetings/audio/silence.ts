import { once } from 'node:events'
import { createReadStream, createWriteStream } from 'node:fs'
import { finished } from 'node:stream/promises'

// Session audio is 16 kHz mono PCM16 little-endian (ARCHITECTURE §7.1): 32 bytes a millisecond.
const BYTES_PER_MS = 32

export interface SilenceOptions {
  /** Loudness is measured over frames this long. */
  frameMs?: number
  /** A frame quieter than this (RMS, dB below full scale) is silent. */
  thresholdDb?: number
  /** Silent stretches at least this long are shortened. */
  minSilenceMs?: number
  /** What is left of each shortened stretch, half at each edge, so speech keeps a natural pause. */
  keepMs?: number
}

const DEFAULTS: Required<SilenceOptions> = {
  frameMs: 20,
  thresholdDb: -50,
  minSilenceMs: 1_000,
  keepMs: 500,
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
    const span = this.#spanAt(b, edge)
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

  /** The last span starting at or before trimmed byte `b` (`start`), or before it (`end`). */
  #spanAt(b: number, edge: 'start' | 'end'): KeptSpan {
    const spans = this.spans
    let lo = 0
    let hi = spans.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      const at = spans[mid]?.at ?? 0
      if (edge === 'start' ? at <= b : at < b) lo = mid
      else hi = mid - 1
    }
    return spans[lo] as KeptSpan
  }
}

/**
 * Reads a PCM file's first `bytes` bytes once and returns its silent stretches (`[start, end)`
 * in bytes, frame-aligned). A last frame shorter than `frameMs` counts as sound.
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
  // Mean square of a frame at the threshold, in PCM16 units.
  const limit = (32_768 * 10 ** (o.thresholdDb / 20)) ** 2 * samples
  const silences: Array<[number, number]> = []
  let runStart = -1
  let pos = 0
  let carry: Buffer = Buffer.alloc(0)
  if (bytes <= 0) return silences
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
      if (sum < limit) {
        if (runStart < 0) runStart = pos
      } else if (runStart >= 0) {
        silences.push([runStart, pos])
        runStart = -1
      }
      pos += frameBytes
    }
    carry = buf.subarray(i)
  }
  if (runStart >= 0) silences.push([runStart, pos])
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

/** Writes the kept spans of `file`, in order, to `out`: the trimmed PCM. */
export async function writeTrimmed(
  file: string,
  spans: readonly KeptSpan[],
  out: string,
  signal?: AbortSignal,
): Promise<void> {
  const stream = createWriteStream(out)
  try {
    for (const span of spans) {
      if (span.to <= span.from) continue
      for await (const chunk of createReadStream(file, { start: span.from, end: span.to - 1 })) {
        signal?.throwIfAborted()
        if (!stream.write(chunk)) await once(stream, 'drain')
      }
    }
  } finally {
    stream.end()
    await finished(stream)
  }
}
