import os from 'node:os'
import type { Index, PendingPassage } from '../index/index.js'
import { embeddingInput } from '../index/index.js'
import type { Embedder } from './embedder.js'

type WorkerIndex = Pick<
  Index,
  'passagesToEmbed' | 'pendingPassages' | 'storeEmbeddings' | 'pruneEmbeddings' | 'onChange'
>

export type MeaningState = 'off' | 'loading' | 'indexing' | 'ready' | 'failed'

/**
 * How long to rest after each batch, as a multiple of the batch's time, on a machine with `cpus`
 * cores. The model takes a whole core while it runs, so on a one-core machine an even split
 * starves requests and, on a shared core, spends the CPU allowance until the host throttles the
 * whole server (Haven, Dec 15: health checks of 10 to 35 s). One core: 1 part in 25 (4%); two:
 * 1 in 5; more: an even split, as before.
 */
export function restFactorFor(cpus: number): number {
  if (cpus <= 1) return 24
  if (cpus <= 2) return 4
  return 1
}

export interface EmbedWorkerOptions {
  /** Passages per model call. */
  batch?: number
  /**
   * Rest after each batch, as a multiple of the time the batch took: 1 keeps the model to about
   * half of one core while it catches up. Defaults to `restFactorFor` this machine's cores.
   */
  restFactor?: number
  /** Wait before trying again after the model failed to load or run. */
  retryMs?: number
  log?: (message: string, err?: unknown) => void
}

/**
 * Embeds the index's passages in the background (docs/PLAN-search-by-meaning.md R2): a batch, a
 * rest, the next batch, until none is left; then vectors nothing uses are deleted. A change to the
 * index starts it again. Only one run at a time.
 */
export class EmbedWorker {
  readonly #index: WorkerIndex
  readonly #embedder: Embedder
  readonly #batch: number
  readonly #restFactor: number
  readonly #retryMs: number
  readonly #log: (message: string, err?: unknown) => void
  #running: Promise<void> | null = null
  #again = false
  #stopped = false
  #state: MeaningState = 'loading'
  #timer: NodeJS.Timeout | null = null
  #restTimer: NodeJS.Timeout | null = null
  #restResolve: (() => void) | null = null
  #unsubscribe: (() => void) | null = null
  /** Passages that failed alone once while the model was healthy: a second time, they are skipped. */
  readonly #suspect = new Set<string>()

  constructor(index: WorkerIndex, embedder: Embedder, opts: EmbedWorkerOptions = {}) {
    this.#index = index
    this.#embedder = embedder
    this.#batch = opts.batch ?? 8
    this.#restFactor = opts.restFactor ?? restFactorFor(os.availableParallelism())
    this.#retryMs = opts.retryMs ?? 5 * 60_000
    this.#log = opts.log ?? ((message, err) => console.warn(`[search] ${message}`, err ?? ''))
  }

  /** Starts embedding, and again whenever the index changes. */
  start(): void {
    this.#stopped = false
    this.#unsubscribe ??= this.#index.onChange(() => this.kick())
    this.kick()
  }

  /**
   * Stops once the batch in hand is stored, waiting at most `waitMs`: a model still downloading
   * must not hold up a shutdown (the index is closed after this; a late batch is then dropped).
   */
  async stop(waitMs = 5000): Promise<void> {
    this.#stopped = true
    this.#unsubscribe?.()
    this.#unsubscribe = null
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
    if (this.#restTimer) {
      clearTimeout(this.#restTimer)
      this.#restTimer = null
      this.#restResolve?.()
      this.#restResolve = null
    }
    if (!this.#running) return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      this.#running,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs)
      }),
    ])
    clearTimeout(timer)
  }

  get state(): MeaningState {
    return this.#state
  }

  /** Distinct passage texts still waiting for a vector. */
  pending(): number {
    return this.#index.pendingPassages(this.#embedder.model)
  }

  #counted: { at: number; pending: number } | null = null

  /** The state and the waiting count, counted at most every 30 seconds (health is polled). */
  status(now = Date.now()): { meaning: MeaningState; pending: number } {
    if (!this.#counted || now - this.#counted.at > 30_000) {
      this.#counted = { at: now, pending: this.pending() }
    }
    return { meaning: this.#state, pending: this.#counted.pending }
  }

  /** Runs now, or once more after the run in progress. Resolves when no work is left. */
  kick(): Promise<void> {
    if (this.#stopped) return Promise.resolve()
    if (this.#running) {
      this.#again = true
      return this.#running
    }
    this.#running = (async () => {
      try {
        do {
          this.#again = false
          await this.#runOnce()
        } while (this.#again && !this.#stopped)
      } finally {
        this.#running = null
      }
    })()
    return this.#running
  }

  /**
   * Vectors for a batch. When the batch fails, each passage is tried alone. One that fails alone
   * twice while the model can still embed other text gets an empty vector, which matches nothing,
   * so one bad text can't stop the rest; when every passage fails the model is what's broken, and
   * the run stops to try again later without poisoning passages.
   */
  async #embed(batch: PendingPassage[]): Promise<Array<{ hash: string; vector: Float32Array }>> {
    try {
      const vectors = await this.#embedder.embedPassages(batch.map(embeddingInput))
      for (const p of batch) this.#suspect.delete(p.hash)
      return batch.map((p, i) => ({ hash: p.hash, vector: vectors[i] as Float32Array }))
    } catch (err) {
      const rows: Array<{ hash: string; vector: Float32Array }> = []
      const failed: string[] = []
      for (const p of batch) {
        try {
          const [vector] = await this.#embedder.embedPassages([embeddingInput(p)])
          this.#suspect.delete(p.hash)
          rows.push({ hash: p.hash, vector: vector as Float32Array })
        } catch {
          failed.push(p.hash)
        }
      }
      // If nothing in a multi-item batch succeeded, the model itself is unhealthy — never poison
      // passages with empty vectors or mark them suspect across retries.
      if (rows.length === 0) {
        if (batch.length > 1) throw err
        // Single-item batch: verify the model can still embed a trivial string before blaming it.
        try {
          await this.#embedder.embedPassages(['ok'])
        } catch {
          throw err
        }
      }
      const skip = failed.filter((hash) => this.#suspect.has(hash))
      for (const hash of failed) this.#suspect.add(hash)
      for (const hash of skip) {
        this.#suspect.delete(hash)
        rows.push({ hash, vector: new Float32Array(0) })
      }
      if (skip.length > 0)
        this.#log(`Skipped ${skip.length} passage(s) the search model can't read`)
      return rows
    }
  }

  async #runOnce(): Promise<void> {
    const model = this.#embedder.model
    try {
      if (!this.#embedder.ready) {
        this.#state = 'loading'
        await this.#embedder.load()
      }
      for (;;) {
        if (this.#stopped) return
        const batch = this.#index.passagesToEmbed(model, this.#batch)
        if (batch.length === 0) break
        this.#state = 'indexing'
        const started = Date.now()
        const rows = await this.#embed(batch)
        if (this.#stopped) return
        this.#index.storeEmbeddings(model, rows)
        const rest = (Date.now() - started) * this.#restFactor
        if (rest > 0 && !this.#stopped) {
          await new Promise<void>((resolve) => {
            this.#restResolve = resolve
            this.#restTimer = setTimeout(() => {
              this.#restTimer = null
              this.#restResolve = null
              resolve()
            }, rest)
            this.#restTimer.unref()
          })
        }
      }
      if (this.#stopped) return
      this.#index.pruneEmbeddings(model)
      this.#state = 'ready'
    } catch (err) {
      this.#state = 'failed'
      this.#log('Search by meaning paused; word search still works', err)
      if (!this.#stopped) {
        if (this.#timer) clearTimeout(this.#timer)
        this.#timer = setTimeout(() => void this.kick(), this.#retryMs)
        this.#timer.unref()
      }
    }
  }
}
