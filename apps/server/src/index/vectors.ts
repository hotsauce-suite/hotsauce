const SLAB_SLOTS = 2048

/**
 * One model's passage vectors in memory, stored in fixed-size Float32Array slabs so growth never
 * triggers a 3x-memory monolithic reallocation spike (docs/PLAN-search-by-meaning.md R3). Vectors
 * are unit length, so the dot product is the cosine similarity.
 */
export class VectorStore {
  readonly dims: number
  readonly #slabSlots: number
  readonly #slabs: Float32Array[] = []
  #hashes: string[] = []
  readonly #slots = new Map<string, number>()

  constructor(dims: number, capacity = 1024) {
    this.dims = dims
    this.#slabSlots = Math.min(SLAB_SLOTS, Math.max(capacity, 16))
  }

  get size(): number {
    return this.#hashes.length
  }

  has(hash: string): boolean {
    return this.#slots.has(hash)
  }

  /** Adds or replaces the vector for `hash`, made unit length. */
  set(hash: string, vector: Float32Array): void {
    if (vector.length !== this.dims) return
    let slot = this.#slots.get(hash)
    if (slot === undefined) {
      slot = this.#hashes.length
      const slabIdx = Math.floor(slot / this.#slabSlots)
      if (slabIdx >= this.#slabs.length) {
        this.#slabs.push(new Float32Array(this.#slabSlots * this.dims))
      }
      this.#hashes.push(hash)
      this.#slots.set(hash, slot)
    }
    let norm = 0
    for (let i = 0; i < vector.length; i++) norm += (vector[i] ?? 0) * (vector[i] ?? 0)
    const scale = norm > 0 ? 1 / Math.sqrt(norm) : 0
    const slab = this.#slabs[Math.floor(slot / this.#slabSlots)] as Float32Array
    const at = (slot % this.#slabSlots) * this.dims
    for (let i = 0; i < this.dims; i++) slab[at + i] = (vector[i] ?? 0) * scale
  }

  /** Removes `hash` in O(1) by swapping the last slot into its place and dropping empty tail slabs. */
  delete(hash: string): boolean {
    const slot = this.#slots.get(hash)
    if (slot === undefined) return false
    const last = this.#hashes.length - 1
    this.#slots.delete(hash)
    if (slot !== last) {
      const movedHash = this.#hashes[last] as string
      this.#hashes[slot] = movedHash
      this.#slots.set(movedHash, slot)
      const dstSlab = this.#slabs[Math.floor(slot / this.#slabSlots)] as Float32Array
      const srcSlab = this.#slabs[Math.floor(last / this.#slabSlots)] as Float32Array
      const dstAt = (slot % this.#slabSlots) * this.dims
      const srcAt = (last % this.#slabSlots) * this.dims
      dstSlab.set(srcSlab.subarray(srcAt, srcAt + this.dims), dstAt)
    }
    this.#hashes.pop()
    const neededSlabs = Math.ceil(this.#hashes.length / this.#slabSlots)
    while (this.#slabs.length > neededSlabs) this.#slabs.pop()
    return true
  }

  /**
   * Hashes whose vector is at least `minSimilarity` to `query` (unit length), best first, at most
   * `max`.
   */
  nearest(
    query: Float32Array,
    minSimilarity: number,
    max: number,
  ): Array<{ hash: string; similarity: number }> {
    const dims = this.dims
    const slabSlots = this.#slabSlots
    const total = this.#hashes.length
    const found: Array<{ hash: string; similarity: number }> = []
    for (let s = 0; s < this.#slabs.length; s++) {
      const slab = this.#slabs[s] as Float32Array
      const baseSlot = s * slabSlots
      const count = Math.min(slabSlots, total - baseSlot)
      for (let local = 0; local < count; local++) {
        const at = local * dims
        let dot = 0
        for (let i = 0; i < dims; i++) dot += (slab[at + i] as number) * (query[i] as number)
        if (dot >= minSimilarity) {
          found.push({ hash: this.#hashes[baseSlot + local] as string, similarity: dot })
        }
      }
    }
    found.sort((a, b) => b.similarity - a.similarity)
    return found.length > max ? found.slice(0, max) : found
  }
}
