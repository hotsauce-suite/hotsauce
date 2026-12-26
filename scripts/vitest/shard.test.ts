import { describe, expect, it } from 'vitest'
import { assignShards, FILE_OVERHEAD_S } from './shard'

// A small seeded generator, so every run checks the same many random file lists.
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

function randomCase(seed: number) {
  const next = rng(seed)
  const files = Array.from({ length: 1 + Math.floor(next() * 80) }, (_, i) => `test/f${i}.test.ts`)
  const durations: Record<string, number> = {}
  for (const f of files) if (next() < 0.8) durations[f] = Math.round(next() * 600) / 10
  const count = 1 + Math.floor(next() * 8)
  return { files, durations, count }
}

describe('assignShards (docs/PLAN-faster-ci.md C2)', () => {
  it('C2: puts every file in exactly one shard, whatever the durations say', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { files, durations, count } = randomCase(seed)
      const shards = assignShards(files, durations, count)
      expect(shards).toHaveLength(count)
      expect(shards.flat().sort()).toEqual([...files].sort())
    }
  })

  it('C2: gives every runner the same answer for the same files, in any order', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { files, durations, count } = randomCase(seed)
      const shuffled = [...files].reverse()
      expect(assignShards(shuffled, durations, count)).toEqual(
        assignShards(files, durations, count),
      )
    }
  })

  it('C2: keeps the slowest shard within one file of an even split', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { files, durations, count } = randomCase(seed)
      const known = Object.values(durations).sort((a, b) => a - b)
      const fallback = known.length ? known[Math.floor(known.length / 2)] : 1
      const weight = (f: string) => (durations[f] ?? fallback) + FILE_OVERHEAD_S
      const total = files.reduce((sum, f) => sum + weight(f), 0)
      const biggest = Math.max(...files.map(weight))
      const slowest = Math.max(
        ...assignShards(files, durations, count).map((s) =>
          s.reduce((sum, f) => sum + weight(f), 0),
        ),
      )
      expect(slowest).toBeLessThanOrEqual(total / count + biggest + 1e-9)
    }
  })

  it('C2: splits the slow files apart instead of by name', () => {
    const files = ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts']
    const shards = assignShards(files, { 'a.test.ts': 50, 'b.test.ts': 50, 'c.test.ts': 1 }, 2)
    expect(shards.map((s) => s.includes('a.test.ts') !== s.includes('b.test.ts'))).toEqual([
      true,
      true,
    ])
  })
})
