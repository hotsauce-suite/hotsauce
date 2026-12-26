import { describe, expect, it } from 'vitest'
import { HotsauceError } from '../errors.js'
import { readWritingStyle, STYLE_PATH, writeWritingStyle } from './history.js'
import { MODES_PATH, readDictationModes, writeDictationModes } from './modes.js'
import { DictationPersonalCache } from './personal-cache.js'

const PRINCIPAL = {
  userId: 'u1',
  email: 'morgan@example.test',
  name: 'Morgan',
  handle: 'morgan',
  isAdmin: false,
}
const AUTHOR = { name: 'Morgan', email: 'morgan@example.test' }
const SPACE = 'personal-morgan'

const CUSTOM = [
  {
    id: 'standup',
    name: 'Standup',
    baseMode: 'clean' as const,
    instructions: 'Short bullets.',
    apps: ['Linear'],
    enabled: true,
  },
]

/** A personal space whose git reads are counted, with an index HEAD the test moves. */
function fakeSpace(opts: { personal?: boolean } = {}) {
  const files = new Map<string, string>()
  const heads = new Map<string, string>([[SPACE, 'h1']])
  const reads: string[] = []
  let beforeRead: (() => void) | null = null
  const index = {
    getSyncState: (space: string) => {
      const headOid = heads.get(space)
      return headOid ? { headOid, syncedAt: '2026-12-26T00:00:00Z' } : null
    },
    setSyncState: (space: string, headOid: string) => heads.set(space, headOid),
  }
  const cache = new DictationPersonalCache(index)
  const deps = {
    cache,
    git: {
      readFile: async (_space: string, path: string) => {
        reads.push(path)
        beforeRead?.()
        const content = files.get(path)
        if (content === undefined) throw new HotsauceError('not_found', 'Missing')
        return { content, blobOid: 'b', headOid: heads.get(SPACE) ?? '' }
      },
      commit: async (
        _space: string,
        req: { changes: Array<{ path: string; content: string | Uint8Array | null }> },
      ) => {
        for (const f of req.changes) {
          if (typeof f.content === 'string') files.set(f.path, f.content)
        }
        return { status: 'committed' as const, oid: 'c1', blobOid: 'b1' }
      },
    },
    spaces: {
      visibleSpaces: async () =>
        opts.personal === false
          ? [{ name: 'team', kind: 'team' as const, label: 'Team' }]
          : [
              { name: 'team', kind: 'team' as const, label: 'Team' },
              { name: SPACE, kind: 'personal' as const, label: 'Personal' },
            ],
    },
  }
  return {
    files,
    reads,
    index,
    cache,
    deps,
    onRead: (fn: (() => void) | null) => {
      beforeRead = fn
    },
  }
}

describe('Dictate’s personal-space cache', () => {
  it('reads the modes from git once per HEAD', async () => {
    const s = fakeSpace()
    s.files.set(MODES_PATH, JSON.stringify(CUSTOM))
    expect((await readDictationModes(s.deps, PRINCIPAL)).map((m) => m.id)).toEqual(['standup'])
    expect((await readDictationModes(s.deps, PRINCIPAL)).map((m) => m.id)).toEqual(['standup'])
    expect(s.reads).toEqual([MODES_PATH])
  })

  it('reads again once the space’s HEAD moves', async () => {
    const s = fakeSpace()
    await readDictationModes(s.deps, PRINCIPAL)
    s.files.set(MODES_PATH, JSON.stringify(CUSTOM))
    s.index.setSyncState(SPACE, 'h2')
    expect((await readDictationModes(s.deps, PRINCIPAL)).map((m) => m.id)).toEqual(['standup'])
    expect(s.reads).toEqual([MODES_PATH, MODES_PATH])
  })

  it('reads again after its own write, even before the index catches up', async () => {
    const s = fakeSpace()
    await readDictationModes(s.deps, PRINCIPAL)
    await writeDictationModes(s.deps, PRINCIPAL, AUTHOR, CUSTOM)
    expect((await readDictationModes(s.deps, PRINCIPAL)).map((m) => m.id)).toEqual(['standup'])
    expect(s.reads).toEqual([MODES_PATH, MODES_PATH])
  })

  it('never stores a read that started before a write', async () => {
    const s = fakeSpace()
    let write: Promise<unknown> | null = null
    s.onRead(() => {
      s.onRead(null)
      // The write lands while this read is in flight, and the index HEAD stays put.
      write = writeDictationModes(s.deps, PRINCIPAL, AUTHOR, CUSTOM)
    })
    await readDictationModes(s.deps, PRINCIPAL)
    await write
    expect((await readDictationModes(s.deps, PRINCIPAL)).map((m) => m.id)).toEqual(['standup'])
    expect(s.reads).toEqual([MODES_PATH, MODES_PATH])
  })

  it('stores content under the HEAD read before it, so a commit in between reads again', async () => {
    const s = fakeSpace()
    s.onRead(() => {
      s.onRead(null)
      // Someone commits between reading the key and reading the file.
      s.files.set(MODES_PATH, JSON.stringify(CUSTOM))
      s.index.setSyncState(SPACE, 'h2')
    })
    await readDictationModes(s.deps, PRINCIPAL)
    expect((await readDictationModes(s.deps, PRINCIPAL)).map((m) => m.id)).toEqual(['standup'])
    expect(s.reads).toEqual([MODES_PATH, MODES_PATH])
    await readDictationModes(s.deps, PRINCIPAL)
    expect(s.reads).toHaveLength(2)
  })

  it('leaves a member with no personal space on the defaults, and caches nothing', async () => {
    const s = fakeSpace({ personal: false })
    expect((await readDictationModes(s.deps, PRINCIPAL)).map((m) => m.id)).toEqual([
      'coding',
      'email',
      'chat',
    ])
    expect(s.reads).toEqual([])
    expect(s.cache.size).toBe(0)
  })

  it('caches nothing while the space has no indexed HEAD', async () => {
    const s = fakeSpace()
    s.index.setSyncState(SPACE, '')
    await readDictationModes(s.deps, PRINCIPAL)
    await readDictationModes(s.deps, PRINCIPAL)
    expect(s.reads).toEqual([MODES_PATH, MODES_PATH])
    expect(s.cache.size).toBe(0)
  })

  it('keeps the writing style note as its own entry, cleared by its own write', async () => {
    const s = fakeSpace()
    s.files.set(STYLE_PATH, 'Warm.\n')
    s.files.set(MODES_PATH, JSON.stringify(CUSTOM))
    expect(await readWritingStyle(s.deps, PRINCIPAL)).toBe('Warm.')
    await readDictationModes(s.deps, PRINCIPAL)
    expect(await readWritingStyle(s.deps, PRINCIPAL)).toBe('Warm.')
    expect(s.reads).toEqual([STYLE_PATH, MODES_PATH])
    await writeWritingStyle(s.deps, PRINCIPAL, AUTHOR, 'Short.')
    expect(await readWritingStyle(s.deps, PRINCIPAL)).toBe('Short.')
    await readDictationModes(s.deps, PRINCIPAL)
    expect(s.reads).toEqual([STYLE_PATH, MODES_PATH, STYLE_PATH])
  })

  it('drops the oldest entry past its cap', async () => {
    const index = { getSyncState: () => ({ headOid: 'h1', syncedAt: '' }) }
    const cache = new DictationPersonalCache(index, 2)
    let loads = 0
    const load = async () => {
      loads++
      return 'x'
    }
    await cache.read('a', 'f', load)
    await cache.read('b', 'f', load)
    await cache.read('c', 'f', load)
    expect(cache.size).toBe(2)
    await cache.read('c', 'f', load)
    await cache.read('a', 'f', load)
    expect(loads).toBe(4)
  })
})
