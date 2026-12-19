import { describe, expect, it } from 'vitest'
import { HotsauceError } from '../errors.js'
import {
  addQuickHistory,
  clearQuickHistory,
  deleteQuickHistoryItem,
  HISTORY_PATH,
  listQuickHistory,
  MAX_HISTORY_ITEMS,
  readWritingStyle,
  STYLE_PATH,
  writeWritingStyle,
} from './history'

function fakeDeps() {
  const files = new Map<string, string>()
  return {
    files,
    deps: {
      git: {
        readFile: async (_space: string, path: string) => {
          const content = files.get(path)
          if (content === undefined) throw new HotsauceError('not_found', 'Missing history')
          return { content, blobOid: 'b', headOid: 'h' }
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
        visibleSpaces: async () => [
          { name: 'personal-morgan', kind: 'personal' as const, label: 'Personal' },
        ],
      },
      now: () => new Date('2026-12-18T12:00:00Z'),
    },
  }
}

const PRINCIPAL = {
  userId: 'u1',
  email: 'morgan@example.test',
  name: 'Morgan',
  handle: 'morgan',
  isAdmin: true,
}
const AUTHOR = { name: 'Morgan', email: 'morgan@example.test' }

describe('Quick Dictate history & writing style', () => {
  it('saves, lists, deletes, clears, and caps history at 50 entries', async () => {
    const { deps, files } = fakeDeps()
    const first = await addQuickHistory(deps, PRINCIPAL, AUTHOR, {
      text: 'Follow up with Rajiv tomorrow',
      mode: 'clean',
    })
    expect(first.mode).toBe('clean')
    expect(files.has(HISTORY_PATH)).toBe(true)

    const list = await listQuickHistory(deps, PRINCIPAL)
    expect(list).toHaveLength(1)
    expect(list[0]?.text).toBe('Follow up with Rajiv tomorrow')

    await deleteQuickHistoryItem(deps, PRINCIPAL, AUTHOR, first.id)
    expect(await listQuickHistory(deps, PRINCIPAL)).toEqual([])

    for (let i = 1; i <= MAX_HISTORY_ITEMS + 5; i++) {
      await addQuickHistory(deps, PRINCIPAL, AUTHOR, { text: `Entry ${i}`, mode: 'voice' })
    }
    const capped = await listQuickHistory(deps, PRINCIPAL)
    expect(capped).toHaveLength(MAX_HISTORY_ITEMS)
    expect(capped[0]?.text).toBe(`Entry ${MAX_HISTORY_ITEMS + 5}`)

    await clearQuickHistory(deps, PRINCIPAL, AUTHOR)
    expect(await listQuickHistory(deps, PRINCIPAL)).toEqual([])
  })

  it('serializes additions, deletions and clearing across devices', async () => {
    const { deps } = fakeDeps()
    const add = (text: string) => addQuickHistory(deps, PRINCIPAL, AUTHOR, { text, mode: 'clean' })
    const [phone, desktop] = await Promise.all([add('phone'), add('desktop')])
    const list = () => listQuickHistory(deps, PRINCIPAL)
    expect(await list()).toEqual([desktop, phone])
    const [, next] = await Promise.all([
      deleteQuickHistoryItem(deps, PRINCIPAL, AUTHOR, phone.id),
      add('next'),
    ])
    expect(await list()).toEqual([next, desktop])
    const [, last] = await Promise.all([clearQuickHistory(deps, PRINCIPAL, AUTHOR), add('last')])
    expect(await list()).toEqual([last])
  })

  it('reapplies a conflicting change and never overwrites an unreadable history', async () => {
    const { deps, files } = fakeDeps()
    const commit = deps.git.commit
    let attempts = 0
    deps.git.commit = async (space, req) => {
      if (++attempts === 1) {
        files.set(HISTORY_PATH, JSON.stringify([{ id: 'remote', text: 'remote' }]))
        throw new HotsauceError('conflict', 'changed remotely')
      }
      return commit(space, req)
    }
    await addQuickHistory(deps, PRINCIPAL, AUTHOR, { text: 'local', mode: 'clean' })
    const list = await listQuickHistory(deps, PRINCIPAL)
    expect(list.map((item) => item.text)).toEqual(['local', 'remote'])
    files.set(HISTORY_PATH, 'broken')
    await expect(clearQuickHistory(deps, PRINCIPAL, AUTHOR)).rejects.toThrow()
    expect(files.get(HISTORY_PATH)).toBe('broken')
    expect(attempts).toBe(2)
  })

  it('persists and reads the optional How I write style note', async () => {
    const { deps, files } = fakeDeps()
    expect(await readWritingStyle(deps, PRINCIPAL)).toBe('')
    await writeWritingStyle(deps, PRINCIPAL, AUTHOR, 'Direct, warm, short paragraphs.')
    expect(files.get(STYLE_PATH)).toContain('Direct, warm, short paragraphs.')
    expect(await readWritingStyle(deps, PRINCIPAL)).toBe('Direct, warm, short paragraphs.')
  })
})
