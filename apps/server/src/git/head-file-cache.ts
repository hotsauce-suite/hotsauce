// A small cache of the little per-member files read on nearly every page load or dictation
// (Dictate's modes and "How I write" note, screen breaks, the Today layout, Tidy's file, the
// dismissed word suggestions), so those reads spawn no git. Git stays the truth: an entry is only
// used while the space's indexed HEAD is the one it was read at, and each owning service clears
// the file right after its own commit.
//
// Only the text is kept, never a blob id: anything that uses a file's blob id as the revision it
// writes against must read it from git.

import { HotsauceError } from '../errors.js'
import type { Index } from '../index/index.js'
import type { GitStore } from './git-store.js'

export const MAX_HEAD_FILE_CACHE_ENTRIES = 500

interface Entry {
  head: string
  /** The file's text, or null when it doesn't exist at that head. */
  content: string | null
}

export class HeadFileCache {
  readonly #index: Pick<Index, 'getSyncState'>
  readonly #max: number
  readonly #entries = new Map<string, Entry>()
  /** Bumped by clear(), so a read that started before a write never stores what it read. */
  readonly #generations = new Map<string, number>()

  constructor(index: Pick<Index, 'getSyncState'>, max = MAX_HEAD_FILE_CACHE_ENTRIES) {
    this.#index = index
    this.#max = max
  }

  /**
   * The file's text at the space's indexed HEAD: from the cache when it was read at that head,
   * otherwise from `load` (which returns null for a missing file and throws on anything else).
   * Nothing is cached for a space that has no indexed HEAD yet.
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
    if (hit && hit.head === head) {
      this.#store(key, hit)
      return hit.content
    }
    const generation = this.#generations.get(key) ?? 0
    const content = await load()
    if ((this.#generations.get(key) ?? 0) === generation) this.#store(key, { head, content })
    return content
  }

  /** `read` through `git.readFile`: the file's text, or null when it doesn't exist. */
  readFile(git: Pick<GitStore, 'readFile'>, space: string, path: string): Promise<string | null> {
    return this.read(space, path, async () => {
      try {
        return (await git.readFile(space, path)).content
      } catch (err) {
        if (err instanceof HotsauceError && err.code === 'not_found') return null
        throw err
      }
    })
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
