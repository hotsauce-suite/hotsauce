import { describe, expect, it } from 'vitest'
import { VectorStore } from './vectors.js'

describe('VectorStore (slabbed storage)', () => {
  it('stores, updates, searches, and deletes across multiple slabs (>2048 vectors)', () => {
    const dims = 4
    const store = new VectorStore(dims)
    const count = 2500
    for (let i = 0; i < count; i++) {
      const vec = new Float32Array([
        Math.cos(i * 0.001),
        Math.sin(i * 0.001),
        i === 2300 ? 1 : 0,
        0,
      ])
      // Normalize so dot product equals cosine similarity.
      const len = Math.hypot(vec[0]!, vec[1]!, vec[2]!, vec[3]!)
      for (let j = 0; j < dims; j++) vec[j] = vec[j]! / len
      store.set(`h${i}`, vec)
    }
    expect(store.size).toBe(count)

    // Vector in the second slab (index 2300) is uniquely aligned on dim 2.
    const query = new Float32Array([0, 0, 1, 0])
    const top = store.nearest(query, 0.5, 3)
    expect(top[0]?.hash).toBe('h2300')
    expect(top[0]?.similarity).toBeGreaterThan(0.6)

    // Update h2300 in place to point along dim 3 instead.
    store.set('h2300', new Float32Array([0, 0, 0, 1]))
    expect(store.nearest(query, 0.5, 3)).toEqual([])
    expect(store.nearest(new Float32Array([0, 0, 0, 1]), 0.9, 3)[0]?.hash).toBe('h2300')

    // Delete every entry in the second slab to exercise swap-remove and tail-slab release.
    for (let i = 2000; i < count; i++) {
      store.delete(`h${i}`)
    }
    expect(store.size).toBe(2000)
    expect(store.nearest(new Float32Array([0, 0, 0, 1]), 0.9, 3)).toEqual([])
    // Earlier slab entries remain intact and searchable.
    const first = store.nearest(new Float32Array([1, 0, 0, 0]), 0.99999, 5)
    expect(first.some((h) => h.hash === 'h0')).toBe(true)
  })
})
