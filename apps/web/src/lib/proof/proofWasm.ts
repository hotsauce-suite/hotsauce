// Browser-local offline spellcheck and grammar engine backed by crates/proof (proof.wasm).
// Runs in a dedicated Web Worker in browsers and falls back to in-process execution in Node/tests.

import wasmUrl from './proof.wasm?url'

export type ProofLang = 'en-US' | 'en-GB' | 'en-CA' | 'en-AU'

export const PROOF_LANGS: Array<{ id: ProofLang; label: string }> = [
  { id: 'en-US', label: 'English (US)' },
  { id: 'en-GB', label: 'English (UK)' },
  { id: 'en-CA', label: 'English (Canada)' },
  { id: 'en-AU', label: 'English (Australia)' },
]

export interface ProofSegment {
  text: string
  offset: number
  listItem?: boolean | undefined
  maskedRanges?: Array<[number, number]> | undefined
}

export interface ProofCheckRequest {
  lang: ProofLang
  grammar?: boolean | undefined
  userWords?: string[] | undefined
  ignoreWords?: string[] | undefined
  segments: ProofSegment[]
}

export interface ProofIssue {
  start: number
  end: number
  kind: 'spelling' | 'grammar'
  message: string
  word: string
  suggestions: string[]
}

export interface ProofSuggestRequest {
  word: string
  lang: ProofLang
  max?: number | undefined
}

interface ProofWasmExports {
  memory: WebAssembly.Memory
  proof_alloc: (len: number) => number
  proof_free: (ptr: number, len: number) => void
  proof_check: (reqPtr: number, reqLen: number) => bigint
  proof_suggest: (reqPtr: number, reqLen: number) => bigint
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

let wasmPromise: Promise<ProofWasmExports> | null = null

async function loadWasmBytes(): Promise<ArrayBuffer> {
  if (typeof process !== 'undefined' && process.versions?.node && !wasmUrl.startsWith('http')) {
    const { readFile } = await import('node:fs/promises')
    const { existsSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const candidates = [
      resolve(process.cwd(), 'src/lib/proof/proof.wasm'),
      resolve(process.cwd(), 'apps/web/src/lib/proof/proof.wasm'),
    ]
    const file = candidates.find((p) => existsSync(p))
    if (file) {
      const buf = await readFile(file)
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    }
  }
  const res = await fetch(wasmUrl)
  if (!res.ok) throw new Error(`Couldn’t load spellcheck engine (${res.status}).`)
  return res.arrayBuffer()
}

async function loadWasm(): Promise<ProofWasmExports> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const bytes = await loadWasmBytes()
      const mod = await WebAssembly.compile(bytes)
      const stubImports: WebAssembly.Imports = {}
      for (const imp of WebAssembly.Module.imports(mod)) {
        let ns = stubImports[imp.module]
        if (!ns) {
          ns = {}
          stubImports[imp.module] = ns
        }
        if (imp.kind === 'function') ns[imp.name] = () => 0
      }
      const inst = await WebAssembly.instantiate(mod, stubImports)
      return inst.exports as unknown as ProofWasmExports
    })().catch((err) => {
      wasmPromise = null
      throw err
    })
  }
  return wasmPromise
}

function callWasm<T>(
  wasm: ProofWasmExports,
  fn: 'proof_check' | 'proof_suggest',
  payload: unknown,
): T {
  const reqBytes = encoder.encode(JSON.stringify(payload))
  const reqPtr = wasm.proof_alloc(reqBytes.length) >>> 0
  let resPtr = 0
  let resLen = 0
  try {
    new Uint8Array(wasm.memory.buffer, reqPtr, reqBytes.length).set(reqBytes)
    const packed = wasm[fn](reqPtr, reqBytes.length)
    resPtr = Number((packed >> 32n) & 0xffffffffn) >>> 0
    resLen = Number(packed & 0xffffffffn) >>> 0
    const slice = new Uint8Array(wasm.memory.buffer, resPtr, resLen)
    const parsed = JSON.parse(decoder.decode(slice)) as T & { ok?: boolean; error?: string }
    if (parsed.ok === false) {
      throw new Error(parsed.error || 'Proofing engine returned an error.')
    }
    return parsed
  } catch (err) {
    if (err instanceof WebAssembly.RuntimeError) {
      wasmPromise = null
    }
    throw err
  } finally {
    try {
      wasm.proof_free(reqPtr, reqBytes.length)
      if (resPtr && resLen) wasm.proof_free(resPtr, resLen)
    } catch {
      wasmPromise = null
    }
  }
}

/** Runs a proofing operation directly in the current JS context (worker or Node test). */
export async function runProofInProcess(
  op: 'check' | 'suggest',
  payload: unknown,
): Promise<unknown> {
  const wasm = await loadWasm()
  if (op === 'check') {
    const res = callWasm<{ issues?: ProofIssue[] }>(wasm, 'proof_check', payload)
    return res.issues ?? []
  }
  const res = callWasm<{ suggestions?: string[] }>(wasm, 'proof_suggest', payload)
  return res.suggestions ?? []
}

// Worker management for browsers so spellcheck never blocks typing.
let worker: Worker | null = null
let workerFailed = false
let nextReqId = 1
const pending = new Map<
  number,
  {
    op: 'check' | 'suggest'
    payload: unknown
    resolve: (value: unknown) => void
    reject: (err: Error) => void
  }
>()

function resetWorkerWithFallback() {
  if (worker) {
    try {
      worker.terminate()
    } catch {
      // ignore
    }
    worker = null
  }
  const inFlight = [...pending.values()]
  pending.clear()
  for (const entry of inFlight) {
    void runProofInProcess(entry.op, entry.payload).then(
      (res) => entry.resolve(res),
      (err) => entry.reject(err instanceof Error ? err : new Error(String(err))),
    )
  }
}

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null
  if (typeof process !== 'undefined' && process.versions?.node) return null
  if (!worker) {
    try {
      const w = new Worker(new URL('./proofWasm.worker.ts', import.meta.url), { type: 'module' })
      w.onmessage = (
        event: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>,
      ) => {
        const entry = pending.get(event.data.id)
        if (!entry) return
        pending.delete(event.data.id)
        if (event.data.ok) entry.resolve(event.data.result)
        else entry.reject(new Error(event.data.error || 'Proofing failed.'))
      }
      w.onerror = () => {
        workerFailed = true
        resetWorkerWithFallback()
      }
      w.onmessageerror = () => {
        workerFailed = true
        resetWorkerWithFallback()
      }
      worker = w
    } catch {
      workerFailed = true
      return null
    }
  }
  return worker
}

async function exec<T>(op: 'check' | 'suggest', payload: unknown): Promise<T> {
  const w = getWorker()
  if (!w) return (await runProofInProcess(op, payload)) as T
  const id = nextReqId++
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { op, payload, resolve: resolve as (v: unknown) => void, reject })
    try {
      w.postMessage({ id, op, payload })
    } catch {
      workerFailed = true
      resetWorkerWithFallback()
    }
  })
}

export async function checkProof(request: ProofCheckRequest): Promise<ProofIssue[]> {
  if (request.segments.length === 0) return []
  return exec<ProofIssue[]>('check', request)
}

export async function suggestProof(word: string, lang: ProofLang, max = 5): Promise<string[]> {
  if (!word.trim()) return []
  return exec<string[]>('suggest', { word, lang, max } satisfies ProofSuggestRequest)
}
