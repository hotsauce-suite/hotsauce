import fs from 'node:fs'
import path from 'node:path'
import type { InferenceSession, Tensor } from 'onnxruntime-node'
import { MODEL } from './model.js'

/** Turns text into vectors whose closeness says how alike in meaning they are. */
export interface Embedder {
  /** Names the model, so vectors from another one are never compared with these. */
  readonly model: string
  /** Whether the model is loaded, so a search can use it without waiting. */
  readonly ready: boolean
  /** Loads the model if it isn't yet; rejects if it can't be. */
  load(): Promise<void>
  /** A search: worded as a question or a few words. */
  embedQuery(text: string): Promise<Float32Array>
  /** Passages of documents, in order. */
  embedPassages(texts: string[]): Promise<Float32Array[]>
}

interface TokenizerLike {
  encode(text: string): { ids: number[] }
}

/**
 * The model of `MODEL` on onnxruntime, in this process. One thread, so embedding in the background
 * never takes more than one core from the server. The vector is the first token's last hidden
 * state, normalized, as the model's makers use it.
 */
export class OnnxEmbedder implements Embedder {
  readonly model = MODEL.id
  readonly #dir: string | (() => string)
  readonly #prepare: (() => Promise<void>) | undefined
  #loading: Promise<{
    session: InferenceSession
    tokenizer: TokenizerLike
    ort: typeof import('onnxruntime-node')
  }> | null = null
  #ready = false

  /**
   * `dir` holds the model's files (a function: read once `prepare` has run); `prepare` (a
   * download, say) runs before the first load.
   */
  constructor(dir: string | (() => string), prepare?: () => Promise<void>) {
    this.#dir = dir
    this.#prepare = prepare
  }

  get ready(): boolean {
    return this.#ready
  }

  async load(): Promise<void> {
    await this.#loaded()
  }

  #loaded() {
    if (!this.#loading) {
      this.#loading = (async () => {
        await this.#prepare?.()
        const ort = await import('onnxruntime-node')
        const { Tokenizer } = await import('@huggingface/tokenizers')
        const dir = typeof this.#dir === 'string' ? this.#dir : this.#dir()
        const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
        const tokenizer = new Tokenizer(read('tokenizer.json'), read('tokenizer_config.json'))
        const session = await ort.InferenceSession.create(path.join(dir, 'model.onnx'), {
          intraOpNumThreads: 1,
          interOpNumThreads: 1,
          graphOptimizationLevel: 'all',
          // The arena keeps its peak forever; without it memory goes back after a batch.
          enableCpuMemArena: false,
        })
        this.#ready = true
        return { session, tokenizer, ort }
      })()
      // A failed load can be tried again later (the download may work next time).
      this.#loading.catch(() => {
        this.#loading = null
      })
    }
    return this.#loading
  }

  async embedQuery(text: string): Promise<Float32Array> {
    const [vector] = await this.#embed([MODEL.queryPrefix + text])
    if (!vector) throw new Error('The model returned no vector')
    return vector
  }

  embedPassages(texts: string[]): Promise<Float32Array[]> {
    return this.#embed(texts)
  }

  #inFlight: Promise<unknown> = Promise.resolve()
  #queued = 0
  static readonly #MAX_QUEUED = 16
  static readonly #MAX_INPUT_CHARS = 4_000

  async #embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return []
    if (this.#queued >= OnnxEmbedder.#MAX_QUEUED) {
      throw new Error('Embedding queue is full')
    }
    this.#queued++
    const run = this.#inFlight.then(
      () => this.#runBatch(texts),
      () => this.#runBatch(texts),
    )
    this.#inFlight = run.catch(() => {})
    try {
      return await run
    } finally {
      this.#queued--
    }
  }

  async #runBatch(texts: string[]): Promise<Float32Array[]> {
    const { session, tokenizer, ort } = await this.#loaded()
    const ids = texts.map((t) =>
      truncate(tokenizer.encode(t.slice(0, OnnxEmbedder.#MAX_INPUT_CHARS)).ids, MODEL.maxTokens),
    )
    const width = Math.max(...ids.map((x) => x.length))
    const n = texts.length
    const inputIds = new BigInt64Array(n * width)
    const mask = new BigInt64Array(n * width)
    ids.forEach((row, i) => {
      row.forEach((id, j) => {
        inputIds[i * width + j] = BigInt(id)
        mask[i * width + j] = 1n
      })
    })
    const shape = [n, width]
    const feeds: Record<string, Tensor> = {
      input_ids: new ort.Tensor('int64', inputIds, shape),
      attention_mask: new ort.Tensor('int64', mask, shape),
    }
    if (session.inputNames.includes('token_type_ids')) {
      feeds.token_type_ids = new ort.Tensor('int64', new BigInt64Array(n * width), shape)
    }
    const output = await session.run(feeds)
    const hidden = output[session.outputNames[0] ?? 'last_hidden_state']
    if (!hidden) throw new Error('The model returned no output')
    const data = hidden.data as Float32Array
    const dims = hidden.dims[2] ?? MODEL.dims
    return ids.map((_, i) => normalize(data.slice(i * width * dims, i * width * dims + dims)))
  }
}

/** At most `max` token ids, keeping the closing separator the tokenizer added. */
function truncate(ids: number[], max: number): number[] {
  if (ids.length <= max) return ids
  const last = ids[ids.length - 1] as number
  return [...ids.slice(0, max - 1), last]
}

export function normalize(v: Float32Array): Float32Array {
  let sum = 0
  for (const x of v) sum += x * x
  const norm = Math.sqrt(sum) || 1
  return v.map((x) => x / norm)
}
