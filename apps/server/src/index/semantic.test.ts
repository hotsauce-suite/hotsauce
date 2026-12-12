import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeEmbedder } from '../embed/fake.js'
import { Index } from './db.js'
import { embeddingInput, MAX_PASSAGES, passagesOf } from './passages.js'

const MODEL = 'fake-1'
let index: Index
const fake = new FakeEmbedder(MODEL)

const file = (path: string, content: string, blobOid = `oid-${path}-${content.length}`) => ({
  path,
  content,
  blobOid,
})

/** Embeds everything waiting, as the worker would. */
async function embedAll(model = MODEL): Promise<number> {
  let n = 0
  for (;;) {
    const batch = index.passagesToEmbed(model, 50)
    if (batch.length === 0) return n
    const vectors = await fake.embedPassages(batch.map(embeddingInput))
    index.storeEmbeddings(
      model,
      batch.map((p, i) => ({ hash: p.hash, vector: vectors[i] as Float32Array })),
    )
    n += batch.length
  }
}

beforeEach(() => {
  index = new Index(':memory:', { passages: true })
})
afterEach(() => index.close())

describe('passagesOf (R1)', () => {
  it('cuts a body into passages that carry the title and heading', () => {
    const body = `Intro line.\n\n## Budget\n\n${'Spend less on travel. '.repeat(60)}`
    const ps = passagesOf('docs', 'Q4 plan', body)
    expect(ps[0]).toMatchObject({ context: 'Q4 plan', text: 'Intro line.' })
    expect(ps.length).toBeGreaterThan(2)
    expect(ps.slice(1).every((p) => p.context === 'Q4 plan > Budget')).toBe(true)
    expect(ps.every((p) => p.text.length <= 900)).toBe(true)
  })

  it("doesn't repeat the title when the file's H1 is its title", () => {
    const ps = passagesOf('docs', 'Plan', '# Plan\n\nWhy.\n\n## Budget\n\nLess travel.\n')
    expect(ps.map((p) => [p.context, p.text])).toEqual([
      ['Plan', 'Why.'],
      ['Plan > Budget', 'Less travel.'],
    ])
  })

  it('finds a file with no body by its title, and leaves out kinds that are data', () => {
    expect(passagesOf('task', 'Call the recruiter', '')).toEqual([
      expect.objectContaining({ context: 'Call the recruiter', text: '' }),
    ])
    expect(passagesOf('comment', 'x', 'a comment')).toEqual([])
    expect(passagesOf('table', 'x', 'a,b\n1,2')).toEqual([])
  })

  it('keeps at most MAX_PASSAGES of a very long file', () => {
    const body = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} ${'x '.repeat(400)}`).join(
      '\n\n',
    )
    expect(passagesOf('file', 'Long PDF', body)).toHaveLength(MAX_PASSAGES)
  })
})

describe('Index passages (R1, R2)', () => {
  it('keeps passages in step with files: add, change, move and delete', async () => {
    index.upsertFiles('team', [
      file('docs/hire.md', '# Hiring\n\nWe are recruiting an engineer.\n'),
    ])
    expect(index.pendingPassages(MODEL)).toBe(1)
    expect(await embedAll()).toBe(1)
    expect(index.pendingPassages(MODEL)).toBe(0)

    // Unchanged: nothing new to embed. A full reindex of the same files neither.
    index.reindexSpace('team', [
      file('docs/hire.md', '# Hiring\n\nWe are recruiting an engineer.\n'),
    ])
    expect(index.pendingPassages(MODEL)).toBe(0)

    // Changed text: one new passage.
    index.upsertFiles('team', [file('docs/hire.md', '# Hiring\n\nWe are recruiting a designer.\n')])
    expect(await embedAll()).toBe(1)

    // Moved (same text, new path): its vector is reused.
    index.removeFiles('team', ['docs/hire.md'])
    index.upsertFiles('team', [
      file('docs/people/hire.md', '# Hiring\n\nWe are recruiting a designer.\n'),
    ])
    expect(index.pendingPassages(MODEL)).toBe(0)

    // The engineer version is no longer used anywhere: pruned.
    expect(index.pruneEmbeddings(MODEL)).toBe(1)
    index.removeFiles('team', ['docs/people/hire.md'])
    expect(index.pruneEmbeddings(MODEL)).toBe(1)
  })

  it('keeps no passages when it is off', () => {
    const off = new Index(':memory:')
    off.upsertFiles('team', [file('docs/a.md', '# A\n\nText.\n')])
    expect(off.pendingPassages(MODEL)).toBe(0)
    off.close()
  })

  it('tells listeners when files change', () => {
    const listener = vi.fn()
    const stop = index.onChange(listener)
    index.upsertFiles('team', [file('docs/a.md', '# A\n')])
    index.reindexSpace('team', [file('docs/a.md', '# A\n')])
    expect(listener).toHaveBeenCalledTimes(2)
    stop()
    index.upsertFiles('team', [file('docs/b.md', '# B\n')])
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('fills in passages for files indexed before it was on', () => {
    // An index from an older release: rows but no passages. The same file indexed again gets them.
    const path = `/tmp/hotsauce-semantic-${process.pid}-${Date.now()}.sqlite`
    const before = new Index(path)
    before.upsertFiles('team', [file('docs/a.md', '# A\n\nSomething to find.\n')])
    before.close()
    const after = new Index(path, { passages: true })
    expect(after.pendingPassages(MODEL)).toBe(0)
    after.reindexSpace('team', [file('docs/a.md', '# A\n\nSomething to find.\n')])
    expect(after.pendingPassages(MODEL)).toBe(1)
    after.close()
  })

  it('drops old text when a file changes while it is off', async () => {
    // Turned off, edited, turned back on: the old passage must not come back as a snippet.
    const path = `/tmp/hotsauce-semantic-off-${process.pid}-${Date.now()}.sqlite`
    const first = new Index(path, { passages: true })
    first.upsertFiles('team', [file('docs/a.md', '# A\n\nThe secret budget is large.\n')])
    index.close()
    index = first
    await embedAll()
    first.close()
    const off = new Index(path)
    off.upsertFiles('team', [file('docs/a.md', '# A\n\nWe are recruiting now.\n')])
    off.close()
    index = new Index(path, { passages: true })
    index.reindexSpace('team', [file('docs/a.md', '# A\n\nWe are recruiting now.\n')])
    await embedAll()
    const hits = index.searchByMeaning(await fake.embedQuery('budget recruiting'), {
      spaces: ['team'],
      model: MODEL,
      minSimilarity: 0,
    })
    expect(hits.map((h) => h.snippet)).toEqual(['We are recruiting now.'])
  })

  it('reads every space again when it is turned on over an index built with it off', () => {
    const path = `/tmp/hotsauce-semantic-meta-${process.pid}-${Date.now()}.sqlite`
    const off = new Index(path)
    off.setSyncState('team', 'abc')
    off.close()
    const on = new Index(path, { passages: true })
    expect(on.getSyncState('team')).toBeNull()
    on.setSyncState('team', 'abc')
    on.close()
    const again = new Index(path, { passages: true })
    expect(again.getSyncState('team')?.headOid).toBe('abc')
    again.close()
  })

  it('hands out a fresh edit first, and prunes only after something went away', async () => {
    index.upsertFiles('team', [
      file('docs/a.md', '# A\n\nOne.\n'),
      file('docs/b.md', '# B\n\nTwo.\n'),
    ])
    await embedAll()
    expect(index.pruneEmbeddings(MODEL)).toBe(0)
    expect(index.passagesToEmbed(MODEL, 8)).toEqual([])
    index.upsertFiles('team', [file('docs/a.md', '# A\n\nOne, edited.\n')])
    expect(index.pendingPassages(MODEL)).toBe(1)
    expect(index.passagesToEmbed(MODEL, 8).map((p) => p.text)).toEqual(['One, edited.'])
    await embedAll()
    expect(index.pendingPassages(MODEL)).toBe(0)
    expect(index.pruneEmbeddings(MODEL)).toBe(1)
    expect(index.pruneEmbeddings(MODEL)).toBe(0)
    index.removeFiles('team', ['docs/b.md'])
    expect(index.pruneEmbeddings(MODEL)).toBe(1)
  })

  it('embeds new vectors for a new model and prunes the old ones', async () => {
    index.upsertFiles('team', [file('docs/a.md', '# A\n\nText.\n')])
    await embedAll()
    expect(index.pendingPassages('fake-2')).toBe(1)
    await embedAll('fake-2')
    expect(index.pruneEmbeddings('fake-2')).toBe(1)
  })
})

describe('searchByMeaning (R3)', () => {
  beforeEach(async () => {
    index.upsertFiles('team', [
      file('docs/hire.md', '# Team\n\nWe are recruiting a senior engineer this spring.\n'),
      file('docs/lunch.md', '# Lunch\n\nTacos on Friday.\n'),
      file('meetings/2026/standup.md', '# Standup\n\nThe recruiter sent three candidates.\n'),
      file('docs/.hidden-note.md', '# x\n'),
    ])
    index.upsertFiles('alice', [file('docs/mine.md', '# Mine\n\nRecruiting plans.\n')])
    await embedAll()
  })

  const near = async (q: string, opts: Partial<Parameters<Index['searchByMeaning']>[1]> = {}) =>
    index.searchByMeaning(await fake.embedQuery(q), {
      spaces: ['team'],
      model: MODEL,
      minSimilarity: 0.2,
      ...opts,
    })

  it('finds files by meaning with their closest passage as the snippet', async () => {
    const hits = await near('hiring')
    expect(hits.map((h) => h.path).sort()).toEqual(['docs/hire.md', 'meetings/2026/standup.md'])
    expect(hits[0]?.similarity).toBeGreaterThanOrEqual(hits[1]?.similarity ?? 1)
    expect(hits.find((h) => h.path === 'docs/hire.md')).toMatchObject({
      space: 'team',
      title: 'Team',
      snippet: 'We are recruiting a senior engineer this spring.',
    })
    expect(hits[0]?.similarity).toBeGreaterThan(0.2)
    expect(hits[0]?.similarity).toBeLessThanOrEqual(1)
  })

  it('keeps to the spaces, kinds and folder asked for', async () => {
    expect((await near('hiring', { spaces: ['alice'] })).map((h) => h.path)).toEqual([
      'docs/mine.md',
    ])
    expect((await near('hiring', { kinds: ['meeting'] })).map((h) => h.path)).toEqual([
      'meetings/2026/standup.md',
    ])
    expect((await near('hiring', { prefix: 'docs/' })).map((h) => h.path)).toEqual(['docs/hire.md'])
    expect(await near('hiring', { spaces: [] })).toEqual([])
  })

  it('finds what was embedded after its first search', async () => {
    expect((await near('hiring', { prefix: 'notes/' })).length).toBe(0)
    index.upsertFiles('team', [file('notes/jobs.md', '# Jobs\n\nHiring two designers.\n')])
    await embedAll()
    expect((await near('hiring', { prefix: 'notes/' })).map((h) => h.path)).toEqual([
      'notes/jobs.md',
    ])
  })

  it('finds a match in the spaces asked for behind thousands of closer ones elsewhere', async () => {
    index.upsertFiles(
      'alice',
      Array.from({ length: 2100 }, (_, i) =>
        file(`docs/r${i}.md`, `# Recruiting\n\nRecruiting engineers n${i}.\n`),
      ),
    )
    await embedAll()
    const hits = await near('recruiting engineers', { spaces: ['team'], kinds: ['meeting'] })
    expect(hits.map((h) => h.path)).toEqual(['meetings/2026/standup.md'])
  }, 30_000)

  it('leaves out what is not similar enough, and vectors of another model', async () => {
    expect(await near('hiring', { minSimilarity: 0.99 })).toEqual([])
    expect(await near('hiring', { model: 'other' })).toEqual([])
  })
})
