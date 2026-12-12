import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeEmbedder } from '../embed/fake.js'
import { EmbedWorker } from '../embed/worker.js'
import { Index, SNIPPET_OPEN } from '../index/index.js'
import { Search } from './service.js'

let index: Index
let fake: FakeEmbedder
const logs: string[] = []

const file = (path: string, content: string) => ({ path, content, blobOid: `${path}:${content}` })
const search = (embedder: FakeEmbedder | null = fake) =>
  new Search(index, embedder, { minSimilarity: 0.3, maxGap: 1, log: (m) => logs.push(m) })

beforeEach(async () => {
  index = new Index(':memory:', { passages: true })
  fake = new FakeEmbedder()
  logs.length = 0
  index.upsertFiles('team', [
    file('docs/hiring.md', '# Hiring plan\n\nOpen roles for next year.\n'),
    file('docs/recruit.md', `# Team growth\n\n${'We are recruiting an engineer. '.repeat(10)}\n`),
    file('docs/lunch.md', '# Lunch\n\nTacos on Friday.\n'),
  ])
  await new EmbedWorker(index, fake).kick()
})
afterEach(() => index.close())

describe('Search.find (R4)', () => {
  it('lists word matches first, then meaning matches the words missed', async () => {
    const hits = await search().find('hiring', { spaces: ['team'] })
    expect(hits.map((h) => [h.path, h.match])).toEqual([
      ['docs/hiring.md', 'words'],
      ['docs/recruit.md', 'meaning'],
    ])
    expect(hits[0]?.snippet).toContain(SNIPPET_OPEN)
    const meaning = hits[1]
    expect(meaning?.snippet.startsWith('We are recruiting an engineer.')).toBe(true)
    expect(meaning?.snippet.length).toBeLessThanOrEqual(241)
    expect(meaning?.snippet.endsWith('…')).toBe(true)
    expect(meaning?.score).toBeGreaterThan(0)
  })

  it('stops at the limit, and words alone can fill it', async () => {
    expect(
      (await search().find('hiring', { spaces: ['team'], limit: 1 })).map((h) => h.path),
    ).toEqual(['docs/hiring.md'])
  })

  it('is word search alone without a model, for very short queries, or when the model fails', async () => {
    expect((await search(null).find('hiring', { spaces: ['team'] })).map((h) => h.match)).toEqual([
      'words',
    ])
    expect((await search().find('hi', { spaces: ['team'] })).map((h) => h.match)).toEqual(['words'])
    fake.failing = true
    expect((await search().find('hiring', { spaces: ['team'] })).map((h) => h.match)).toEqual([
      'words',
    ])
    expect(logs).toEqual(['Searching by meaning failed; answered by words'])
  })

  it('answers by words while the model loads, and starts loading it', async () => {
    fake.ready = false
    const load = vi.spyOn(fake, 'load')
    expect((await search().find('hiring', { spaces: ['team'] })).map((h) => h.match)).toEqual([
      'words',
    ])
    expect(load).toHaveBeenCalledOnce()
  })

  it("doesn't try a failed model again on every search", async () => {
    fake.ready = false
    const load = vi.spyOn(fake, 'load').mockRejectedValue(new Error('offline'))
    const s = search()
    await s.find('hiring', { spaces: ['team'] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await s.find('hiring', { spaces: ['team'] })
    expect(load).toHaveBeenCalledOnce()
  })

  it('leaves out meaning matches far below the best one', async () => {
    const strict = new Search(index, fake, { minSimilarity: 0.01, maxGap: 0 })
    const hits = await strict.closest('recruiting engineer', { spaces: ['team'] })
    expect(hits.map((h) => h.path)).toEqual(['docs/recruit.md'])
  })

  it("measures 'far below' against what the words didn't already find", async () => {
    // hiring.md is the closest by meaning, but the words list it; recruit.md still follows.
    const strict = new Search(index, fake, { minSimilarity: 0.01, maxGap: 0 })
    const hits = await strict.find('hiring plan', { spaces: ['team'] })
    expect(hits.map((h) => [h.path, h.match])).toEqual([
      ['docs/hiring.md', 'words'],
      ['docs/recruit.md', 'meaning'],
    ])
  })
})
