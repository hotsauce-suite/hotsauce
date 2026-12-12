import os from 'node:os'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { MAX_GAP, MIN_SIMILARITY } from '../search/service.js'
import { OnnxEmbedder } from './embedder.js'
import { ensureModel, hasModel, modelDir } from './model.js'

// The real model, downloaded once per machine (CI caches this folder).
const dir = modelDir(
  process.env.HOTSAUCE_MODEL_CACHE ?? path.join(os.homedir(), '.cache', 'hotsauce-models'),
)
const embedder = new OnnxEmbedder(dir)
const dot = (a: Float32Array, b: Float32Array) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0)

const PASSAGES = [
  'Team\n\nWe are recruiting a senior software engineer for the platform team this spring.',
  'Lunch\n\nThe lunch menu on Friday will have tacos and salad.',
  'Lab supplies\n\nOur biosecurity lab needs new suppliers for gloves and other protective gear.',
  'Board update\n\nQuarterly revenue forecast and cash runway planning for the board.',
  'Bug fix\n\nFixed the bug where the Mac app crashed on launch.',
]

describe('the search model (R6)', () => {
  beforeAll(async () => {
    await ensureModel(dir)
    await embedder.load()
  }, 180_000)

  it('is the pinned files', () => {
    expect(hasModel(dir)).toBe(true)
  })

  it('finds passages by meaning, above the floor, with unrelated ones below it', async () => {
    const passages = await embedder.embedPassages(PASSAGES)
    expect(passages.every((v) => v.length === 384)).toBe(true)
    // Each question shares no word with the passage it should find.
    const cases: Array<[string, number | null]> = [
      ['who are we hiring', 0],
      ['protective equipment', 2],
      ['application crash', 4],
      ['food', 1],
      ['xylophone', null],
    ]
    for (const [query, want] of cases) {
      const q = await embedder.embedQuery(query)
      const sims = passages.map((p) => dot(q, p))
      const top = Math.max(...sims)
      const kept = sims
        .map((s, i) => (s >= MIN_SIMILARITY && s >= top - MAX_GAP ? i : -1))
        .filter((i) => i >= 0)
      expect(kept, `${query}: ${sims.map((s) => s.toFixed(3)).join(' ')}`).toEqual(
        want === null ? [] : [want],
      )
    }
  })

  it('embeds a query quickly', async () => {
    await embedder.embedQuery('warm up')
    const started = performance.now()
    for (let i = 0; i < 10; i++) await embedder.embedQuery(`what did we decide about hiring ${i}`)
    // About 4 ms on a developer machine; generous for shared CI runners.
    expect((performance.now() - started) / 10).toBeLessThan(250)
  })
})
