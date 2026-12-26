// A small cache of the files Dictate reads from a member's personal space on every dictation
// (the per-app modes and the "How I write" note), so finishing a dictation spawns no git.
// Git stays the truth: an entry is only used while the space's indexed HEAD is the one it was
// read at, and Dictate's own writes clear it.

import type { Index } from '../index/index.js'

export const MAX_PERSONAL_CACHE_ENTRIES = 500

interface Entry {
  head: string
  /** The file's text, or null when it doesn't exist at that head. */
  content: string | null
}

export class DictationPersonalCache {
  readonly #index: Pick<Index, 'getSyncState'>
  readonly #max: number
  readonly #entries = new Map<string, Entry>()
  /** Bumped by clear(), so a read that started before a write never stores what it read. */
  readonly #generations = new Map<string, number>()

  constructor(index: Pick<Index, 'getSyncState'>, max = MAX_PERSONAL_CACHE_ENTRIES) {
    this.#index = index
    this.#max = max
  }

  /**
   * The file's text at the space's indexed HEAD: from the cache when it was read at that head,
   * otherwise from `load` (which returns null for a missing file and throws on anything else).
   */
  async read(
    space: string,
    path: string,
    load: () => Promise<string | null>,
  ): Promise<string | null> {
    const key = `${space}\u0000${path}`
    // The key before the file: content read after this is never older than the head it's stored under.
    const head = this.#index.getSyncState(space)?.headOid
    if (!head) return load()
    const hit = this.#entries.get(key)
    if (hit && hit.head === head) return hit.content
    const generation = this.#generations.get(key) ?? 0
    const content = await load()
    if ((this.#generations.get(key) ?? 0) === generation) this.#store(key, { head, content })
    return content
  }

  /** Forgets the file, right after a commit that changed it. */
  clear(space: string, path: string): void {
    const key = `${space}\u0000${path}`
    this.#entries.delete(key)
    this.#generations.set(key, (this.#generations.get(key) ?? 0) + 1)
    if (this.#generations.size > this.#max) {
      const oldest = this.#generations.keys().next().value
      if (oldest !== undefined && oldest !== key) this.#generations.delete(oldest)
    }
  }

  /** How many files are cached, for tests. */
  get size(): number {
    return this.#entries.size
  }

  #store(key: string, entry: Entry): void {
    this.#entries.delete(key)
    this.#entries.set(key, entry)
    if (this.#entries.size > this.#max) {
      const oldest = this.#entries.keys().next().value
      if (oldest !== undefined) this.#entries.delete(oldest)
    }
  }
}
