import type { Embedder } from '../embed/embedder.js'
import type { Index, MeaningHit, SearchHit, SearchOptions } from '../index/index.js'

export interface FoundHit extends SearchHit {
  /** `words`: the words are in it (score is bm25). `meaning`: it is about the same thing (score is similarity, 0 to 1). */
  match: 'words' | 'meaning'
}

export interface SearchServiceOptions {
  /** Meaning hits less similar than this are left out. */
  minSimilarity?: number
  /** Meaning hits further than this below the best one are left out too. */
  maxGap?: number
  /** A query the model hasn't embedded by then is searched by words alone. */
  queryTimeoutMs?: number
  /** After the model fails to load, searches wait this long before trying again. */
  retryMs?: number
  log?: (message: string, err?: unknown) => void
}

// Calibrated on the real model over 120 of these docs and in embed/onnx.test.ts: the right doc for
// a plain question scores about 0.62 to 0.75 and unrelated ones mostly under 0.6, with a few near
// ones just under the best.
export const MIN_SIMILARITY = 0.6
export const MAX_GAP = 0.06
// At most this many meaning hits follow the word hits: they are suggestions, not a second list.
export const MAX_MEANING_HITS = 8
const SNIPPET_CHARS = 240
const MIN_QUERY_LETTERS = 3
const CACHED_QUERIES = 64

/**
 * Search by words and by meaning (docs/PLAN-search-by-meaning.md R4). Word matches come first, as
 * `Index.search` ranks them; then files close in meaning that the words missed. Without a model,
 * or while it loads or fails, it is word search alone.
 */
export class Search {
  readonly #index: Pick<Index, 'search' | 'searchByMeaning'>
  readonly #embedder: Embedder | null
  readonly #minSimilarity: number
  readonly #maxGap: number
  readonly #timeoutMs: number
  readonly #log: (message: string, err?: unknown) => void
  readonly #cache = new Map<string, Float32Array>()
  readonly #retryMs: number
  /** When the model last failed to load: searches don't try again for `retryMs`. */
  #loadFailedAt = Number.NEGATIVE_INFINITY

  constructor(
    index: Pick<Index, 'search' | 'searchByMeaning'>,
    embedder: Embedder | null,
    opts: SearchServiceOptions = {},
  ) {
    this.#index = index
    this.#embedder = embedder
    this.#minSimilarity = opts.minSimilarity ?? MIN_SIMILARITY
    this.#maxGap = opts.maxGap ?? MAX_GAP
    this.#timeoutMs = opts.queryTimeoutMs ?? 2000
    this.#retryMs = opts.retryMs ?? 5 * 60_000
    this.#log = opts.log ?? ((message, err) => console.warn(`[search] ${message}`, err ?? ''))
  }

  /** Whether meaning is in use at all (a model is configured). */
  get meaningOn(): boolean {
    return this.#embedder !== null
  }

  /** Word matches, then meaning matches the words missed, up to `limit` in all. */
  async find(q: string, opts: SearchOptions): Promise<FoundHit[]> {
    const limit = opts.limit ?? 20
    const words: FoundHit[] = this.#index
      .search(q, opts)
      .map((hit) => ({ ...hit, match: 'words' as const }))
    if (words.length >= limit) return words
    const seen = new Set(words.map((h) => `${h.space}\0${h.path}`))
    // Files the words found are left out before the best is picked, so a good match elsewhere
    // isn't dropped for being far below one already listed.
    const meaning = (await this.closest(q, { ...opts, limit: limit + words.length }, seen))
      .slice(0, Math.min(limit - words.length, MAX_MEANING_HITS))
      .map(({ similarity, ...hit }) => ({
        ...hit,
        snippet: shorten(hit.snippet),
        score: similarity,
        match: 'meaning' as const,
      }))
    return [...words, ...meaning]
  }

  /**
   * Files close in meaning to `q`, best first, each with its closest passage in full; [] when
   * meaning isn't available right now.
   */
  async closest(
    q: string,
    opts: SearchOptions,
    exclude: ReadonlySet<string> = new Set(),
  ): Promise<MeaningHit[]> {
    const vector = await this.#queryVector(q)
    if (!vector || !this.#embedder) return []
    const { anyTerm: _anyTerm, ...rest } = opts
    const hits = this.#index.searchByMeaning(vector, {
      ...rest,
      model: this.#embedder.model,
      minSimilarity: this.#minSimilarity,
    })
    const left = hits.filter((h) => !exclude.has(`${h.space}\0${h.path}`))
    const best = left[0]?.similarity ?? 0
    return left.filter((h) => h.similarity >= best - this.#maxGap)
  }

  async #queryVector(q: string): Promise<Float32Array | null> {
    const embedder = this.#embedder
    const query = q.trim().replace(/\s+/g, ' ')
    if (!embedder || (query.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < MIN_QUERY_LETTERS) return null
    const key = query.toLowerCase()
    const cached = this.#cache.get(key)
    if (cached) return cached
    if (!embedder.ready) {
      // The first search after a start loads the model; this one is answered by words. After a
      // failed load, searches leave it alone for a while (the worker retries on its own).
      if (Date.now() - this.#loadFailedAt >= this.#retryMs) {
        embedder.load().catch((err) => {
          this.#loadFailedAt = Date.now()
          this.#log('The search model did not load', err)
        })
      }
      return null
    }
    let timer: NodeJS.Timeout | undefined
    try {
      const vector = await Promise.race([
        embedder.embedQuery(query),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), this.#timeoutMs)
        }),
      ])
      if (vector) {
        this.#cache.set(key, vector)
        if (this.#cache.size > CACHED_QUERIES) {
          const oldest = this.#cache.keys().next().value
          if (oldest !== undefined) this.#cache.delete(oldest)
        }
      }
      return vector
    } catch (err) {
      this.#log('Searching by meaning failed; answered by words', err)
      return null
    } finally {
      clearTimeout(timer)
    }
  }
}

/** The start of a passage, cut at a word, as a snippet. */
function shorten(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= SNIPPET_CHARS) return flat
  const cut = flat.slice(0, SNIPPET_CHARS)
  const space = cut.lastIndexOf(' ')
  return `${space > SNIPPET_CHARS / 2 ? cut.slice(0, space) : cut}…`
}
