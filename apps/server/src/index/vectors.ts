/**
 * One model's passage vectors in memory, as one block of floats, so a search compares a query with
 * every vector in a few milliseconds instead of reading each one out of SQLite
 * (docs/PLAN-search-by-meaning.md R3). Vectors are unit length, so the dot product is the cosine
 * similarity. The SQLite table stays the truth: this is filled from it and kept in step.
 */
export class VectorStore {
  readonly dims: number
  #data: Float32Array
  #hashes: string[] = []
  readonly #slots = new Map<string, number>()

  constructor(dims: number, capacity = 1024) {
    this.dims = dims
    this.#data = new Float32Array(dims * Math.max(capacity, 16))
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
      if ((slot + 1) * this.dims > this.#data.length) {
        const grown = new Float32Array(this.#data.length * 2)
        grown.set(this.#data)
        this.#data = grown
      }
      this.#hashes.push(hash)
      this.#slots.set(hash, slot)
    }
    let norm = 0
    for (let i = 0; i < vector.length; i++) norm += (vector[i] ?? 0) * (vector[i] ?? 0)
    const scale = norm > 0 ? 1 / Math.sqrt(norm) : 0
    const at = slot * this.dims
    for (let i = 0; i < this.dims; i++) this.#data[at + i] = (vector[i] ?? 0) * scale
  }

  /** Removes `hash` in O(1) by swapping the last slot into its place. */
  delete(hash: string): boolean {
    const slot = this.#slots.get(hash)
    if (slot === undefined) return false
    const last = this.#hashes.length - 1
    this.#slots.delete(hash)
    if (slot !== last) {
      const movedHash = this.#hashes[last] as string
      this.#hashes[slot] = movedHash
      this.#slots.set(movedHash, slot)
      const dst = slot * this.dims
      const src = last * this.dims
      this.#data.copyWithin(dst, src, src + this.dims)
    }
    this.#hashes.pop()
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
    const data = this.#data
    const found: Array<{ hash: string; similarity: number }> = []
    for (let slot = 0; slot < this.#hashes.length; slot++) {
      const at = slot * dims
      let dot = 0
      for (let i = 0; i < dims; i++) dot += (data[at + i] as number) * (query[i] as number)
      if (dot >= minSimilarity) found.push({ hash: this.#hashes[slot] as string, similarity: dot })
    }
    found.sort((a, b) => b.similarity - a.similarity)
    return found.length > max ? found.slice(0, max) : found
  }
}
