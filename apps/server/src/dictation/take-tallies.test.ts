import { describe, expect, it } from 'vitest'
import { TakeTallies } from './service.js'
import type { DictationStore } from './store.js'

function fakeStore() {
  const row = { dictations: 0, words: 0 }
  const store = {
    tally: (_email: string, words: number) => {
      if (words > 0)
        Object.assign(row, { dictations: row.dictations + 1, words: row.words + words })
    },
    adjustWords: (_email: string, delta: number) => {
      row.words = Math.max(0, row.words + delta)
    },
  } as unknown as DictationStore
  return { store, row }
}

describe('TakeTallies', () => {
  it('ignores a cleanup that arrived before the last one counted', () => {
    const takes = new TakeTallies()
    const { store, row } = fakeStore()
    const early = takes.begin('a@x.test', 'take-0001')
    const final = takes.begin('a@x.test', 'take-0001')
    takes.tally(store, final, 6, 0)
    takes.tally(store, early, 2, 10)
    expect(row).toEqual({ dictations: 1, words: 6 })
  })

  it('counts a first call with no words only once words arrive', () => {
    const takes = new TakeTallies()
    const { store, row } = fakeStore()
    takes.tally(store, takes.begin('a@x.test', 'take-0001'), 0, 0)
    takes.tally(store, takes.begin('a@x.test', 'take-0001'), 3, 10)
    expect(row).toEqual({ dictations: 1, words: 3 })
  })

  it('forgets a dictation after ten minutes, and keeps at most 1,000', () => {
    const takes = new TakeTallies()
    const { store, row } = fakeStore()
    takes.tally(store, takes.begin('a@x.test', 'take-0001'), 2, 0)
    takes.tally(store, takes.begin('a@x.test', 'take-0001'), 2, TakeTallies.TTL_MS + 1)
    expect(row).toEqual({ dictations: 2, words: 4 })
    for (let i = 0; i < TakeTallies.MAX; i++) {
      takes.tally(store, takes.begin('a@x.test', `fill-${i}-0000`), 1, TakeTallies.TTL_MS + 2)
    }
    // The first id has been pushed out, so it counts again.
    takes.tally(store, takes.begin('a@x.test', 'take-0001'), 2, TakeTallies.TTL_MS + 3)
    expect(row.dictations).toBe(2 + TakeTallies.MAX + 1)
  })
})
