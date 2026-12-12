import { type Embedder, normalize } from './embedder.js'

const DIMS = 64
// A few words that mean the same, so tests can find a passage by meaning with no shared word.
const SAME_MEANING: Record<string, string> = {
  hiring: 'hire',
  hire: 'hire',
  recruiting: 'hire',
  recruit: 'hire',
  recruiter: 'hire',
  candidates: 'hire',
  money: 'money',
  budget: 'money',
  revenue: 'money',
  cash: 'money',
  runway: 'money',
}

/**
 * Stands in for the real model in tests: each word (or the group it belongs to in SAME_MEANING)
 * lands in one of 64 slots, so texts sharing words or meanings point the same way.
 */
export class FakeEmbedder implements Embedder {
  readonly model: string
  ready = true
  /** Every text embedded, in order: tests count them. */
  readonly seen: string[] = []
  failing = false
  /** A passage containing this can't be read: its batch fails. */
  unreadable: string | null = null

  constructor(model = 'fake-1') {
    this.model = model
  }

  async load(): Promise<void> {}

  async embedQuery(text: string): Promise<Float32Array> {
    if (this.failing) throw new Error('fake model failure')
    return vectorOf(text)
  }

  async embedPassages(texts: string[]): Promise<Float32Array[]> {
    if (this.failing) throw new Error('fake model failure')
    const bad = this.unreadable
    if (bad && texts.some((t) => t.includes(bad))) throw new Error('fake unreadable text')
    this.seen.push(...texts)
    return texts.map(vectorOf)
  }
}

function vectorOf(text: string): Float32Array {
  const v = new Float32Array(DIMS)
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const word = SAME_MEANING[raw] ?? raw
    let h = 2166136261
    for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 16777619)
    v[(h >>> 0) % DIMS] = (v[(h >>> 0) % DIMS] ?? 0) + 1
  }
  return normalize(v)
}
