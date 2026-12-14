import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Index } from '../index/db.js'
import { FakeEmbedder } from './fake.js'
import { EmbedWorker } from './worker.js'

let index: Index
let fake: FakeEmbedder
let worker: EmbedWorker
const logs: string[] = []

const file = (path: string, content: string) => ({ path, content, blobOid: `${path}:${content}` })

beforeEach(() => {
  index = new Index(':memory:', { passages: true })
  fake = new FakeEmbedder()
  logs.length = 0
  worker = new EmbedWorker(index, fake, { batch: 2, retryMs: 60_000, log: (m) => logs.push(m) })
})
afterEach(async () => {
  await worker.stop(100)
  index.close()
})

describe('EmbedWorker (R2)', () => {
  it('embeds every waiting passage in batches, then reports ready', async () => {
    index.upsertFiles('team', [
      file('docs/a.md', '# A\n\nOne.\n'),
      file('docs/b.md', '# B\n\nTwo.\n'),
      file('docs/c.md', '# C\n\nThree.\n'),
    ])
    expect(worker.status()).toEqual({ meaning: 'loading', pending: 3 })
    await worker.kick()
    expect(fake.seen).toHaveLength(3)
    expect(worker.status(Date.now() + 60_000)).toEqual({ meaning: 'ready', pending: 0 })
  })

  it('starts again on its own when files change, and never embeds a text twice', async () => {
    worker.start()
    index.upsertFiles('team', [file('docs/a.md', '# A\n\nOne.\n')])
    await worker.kick()
    expect(fake.seen).toEqual(['A\n\nOne.'])

    index.reindexSpace('team', [file('docs/a.md', '# A\n\nOne.\n')])
    index.upsertFiles('alice', [file('docs/copy.md', '# A\n\nOne.\n')])
    await worker.kick()
    expect(fake.seen).toHaveLength(1)

    index.upsertFiles('team', [file('docs/a.md', '# A\n\nOne more.\n')])
    await worker.kick()
    expect(fake.seen).toEqual(['A\n\nOne.', 'A\n\nOne more.'])
  })

  it('pauses when the model fails, and catches up when kicked again', async () => {
    index.upsertFiles('team', [file('docs/a.md', '# A\n\nOne.\n')])
    fake.failing = true
    await worker.kick()
    expect(worker.state).toBe('failed')
    expect(logs).toEqual(['Search by meaning paused; word search still works'])
    fake.failing = false
    await worker.kick()
    expect(worker.state).toBe('ready')
    expect(worker.pending()).toBe(0)
  })

  it("skips a passage the model can't read and embeds the rest", async () => {
    index.upsertFiles('team', [
      file('docs/a.md', '# A\n\nOne.\n'),
      file('docs/b.md', '# B\n\nPoison.\n'),
      file('docs/c.md', '# C\n\nThree.\n'),
    ])
    fake.unreadable = 'Poison'
    await worker.kick()
    expect(worker.state).toBe('ready')
    expect(worker.pending()).toBe(0)
    expect(fake.seen.sort()).toEqual(['A\n\nOne.', 'C\n\nThree.'])
    expect(logs).toEqual(["Skipped 1 passage(s) the search model can't read"])
  })

  it("doesn't hold up a shutdown while the model is still loading", async () => {
    fake.ready = false
    fake.load = () => new Promise(() => {})
    index.upsertFiles('team', [file('docs/a.md', '# A\n\nOne.\n')])
    void worker.kick()
    const started = Date.now()
    await worker.stop(50)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('does not poison passages with empty vectors when the model fails twice in a row', async () => {
    index.upsertFiles('team', [
      file('docs/a.md', '# A\n\nOne.\n'),
      file('docs/b.md', '# B\n\nTwo.\n'),
    ])
    fake.failing = true
    await worker.kick()
    await worker.kick()
    expect(worker.state).toBe('failed')
    expect(worker.pending()).toBe(2)

    fake.failing = false
    await worker.kick()
    expect(worker.state).toBe('ready')
    expect(worker.pending()).toBe(0)
    expect(fake.seen.sort()).toEqual(['A\n\nOne.', 'B\n\nTwo.'])
  })

  it('does nothing once stopped', async () => {
    index.upsertFiles('team', [file('docs/a.md', '# A\n\nOne.\n')])
    await worker.stop()
    await worker.kick()
    expect(fake.seen).toEqual([])
  })
})
