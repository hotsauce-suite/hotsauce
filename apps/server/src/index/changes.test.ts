import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Index } from './db.js'

// Each space's change count lets a reader keep what it built from that space's rows until they change.

const file = (path: string, body = 'Hello') => ({
  path,
  content: `---\ntitle: ${path}\n---\n\n${body}\n`,
  blobOid: `${path}-${body}`,
})

let index: Index

beforeEach(() => {
  index = new Index(':memory:')
})

afterEach(() => index.close())

describe('Index change counts', () => {
  it('start at 0 and move on every upsert, removal and reindex of that space only', () => {
    expect(index.changeCount('team')).toBe(0)
    index.upsertFiles('team', [file('docs/a.md')])
    const afterUpsert = index.changeCount('team')
    expect(afterUpsert).toBeGreaterThan(0)
    expect(index.changeCount('alice')).toBe(0)

    index.removeFiles('team', ['docs/a.md'])
    const afterRemove = index.changeCount('team')
    expect(afterRemove).toBeGreaterThan(afterUpsert)

    index.reindexSpace('team', [file('docs/b.md')])
    expect(index.changeCount('team')).toBeGreaterThan(afterRemove)
    expect(index.changeCount('alice')).toBe(0)
  })

  it('stay put for reads, sync points and conflicts', () => {
    index.upsertFiles('team', [file('docs/a.md')])
    const count = index.changeCount('team')
    index.listFiles({ space: 'team' })
    index.setSyncState('team', 'abc')
    index.addConflict('team', 'refs/conflicts/x', 'docs/a.md')
    expect(index.changeCount('team')).toBe(count)
  })

  it('move when another process writes the same index file (the reindex command)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'index-changes-'))
    const server = new Index(path.join(dir, 'index.sqlite'))
    const cli = new Index(path.join(dir, 'index.sqlite'))
    try {
      server.upsertFiles('team', [file('docs/a.md')])
      const before = server.changeCount('team')
      cli.reindexSpace('team', [file('docs/b.md')])
      expect(server.changeCount('team')).toBeGreaterThan(before)
      const after = server.changeCount('team')
      expect(server.changeCount('team')).toBe(after)
    } finally {
      cli.close()
      server.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
