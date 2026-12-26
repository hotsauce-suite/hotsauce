import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import type { Entry } from '../api/types'
import { TreeStore } from './treeStore'

afterEach(() => vi.restoreAllMocks())

/** A store with `docs`, `docs/plans` and `notes` loaded, and a spy counting /tree requests. */
async function loadedStore() {
  const tree = vi.spyOn(api, 'tree').mockImplementation(async (): Promise<Entry[]> => [])
  const store = new TreeStore()
  await Promise.all([
    store.load('team', 'docs'),
    store.load('team', 'docs/plans'),
    store.load('team', 'notes'),
  ])
  tree.mockClear()
  return { store, tree }
}

/** Lets in-flight listings land, so the next refresh isn't folded into them. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const fetched = (tree: { mock: { calls: unknown[][] } }) =>
  tree.mock.calls.map(([, dir]) => dir as string).sort()

describe('TreeStore.refreshPaths', () => {
  it('reloads no folder when every changed file was only edited', async () => {
    const { store, tree } = await loadedStore()
    store.refreshPaths('team', ['docs/plans/q1.md', 'notes/a.md'], {
      'docs/plans/q1.md': 'M',
      'notes/a.md': 'M',
    })
    expect(tree).not.toHaveBeenCalled()
  })

  it('reloads the loaded folders above added, deleted or retyped files, and skips edited ones', async () => {
    const { store, tree } = await loadedStore()
    store.refreshPaths('team', ['docs/plans/new.md', 'notes/a.md'], {
      'docs/plans/new.md': 'A',
      'notes/a.md': 'M',
    })
    expect(fetched(tree)).toEqual(['docs', 'docs/plans'])

    await settle()
    tree.mockClear()
    store.refreshPaths('team', ['notes/gone.md', 'docs/link.md'], {
      'notes/gone.md': 'D',
      'docs/link.md': 'T',
    })
    expect(fetched(tree)).toEqual(['docs', 'notes'])
  })

  it('reloads every loaded folder on the path when it is not told what kind of change it was', async () => {
    const { store, tree } = await loadedStore()
    store.refreshPaths('team', ['docs/plans/q1.md', 'notes/a.md'])
    expect(fetched(tree)).toEqual(['docs', 'docs/plans', 'notes'])

    // A path missing from the kinds is treated the same way.
    await settle()
    tree.mockClear()
    store.refreshPaths('team', ['notes/a.md'], { 'docs/other.md': 'M' })
    expect(fetched(tree)).toEqual(['notes'])
  })
})
