// Browser wrapper for crates/pdf-tools (pdf-tools.wasm): inspects PDF version/metadata,
// unlocks password-protected PDFs, encrypts PDFs with AES-256, and edits/strips metadata.
// Passwords never leave the browser.

export interface PdfMetadata {
  title: string
  author: string
  subject: string
  keywords: string
  creator: string
  producer: string
}

export interface PdfInspectInfo {
  version: string
  encrypted: boolean
  hasXmp: boolean
  hasInfo: boolean
  metadata: PdfMetadata
}

export class PdfPasswordRequiredError extends Error {
  constructor(message = 'This PDF is locked with a password.') {
    super(message)
    this.name = 'PdfPasswordRequiredError'
  }
}

export class PdfWrongPasswordError extends Error {
  constructor(message = 'The password is incorrect.') {
    super(message)
    this.name = 'PdfWrongPasswordError'
  }
}

interface PdfWasmExports {
  memory: WebAssembly.Memory
  pdf_alloc(len: number): number
  pdf_free(ptr: number, len: number): void
  pdf_inspect(ptr: number, len: number, pwPtr: number, pwLen: number): bigint
  pdf_unlock(
    ptr: number,
    len: number,
    pwPtr: number,
    pwLen: number,
    seedPtr: number,
    seedLen: number,
  ): bigint
  pdf_protect(ptr: number, len: number, reqPtr: number, reqLen: number): bigint
  pdf_update_metadata(ptr: number, len: number, reqPtr: number, reqLen: number): bigint
}

type WasmReply =
  | { ok: true; info?: PdfInspectInfo; pdf?: string }
  | { ok: false; error: string; code?: string }

export type PdfWorkerMessage =
  | { op: 'inspect'; data: ArrayBuffer; password?: string | undefined }
  | { op: 'unlock'; data: ArrayBuffer; password: string; seedHex: string }
  | {
      op: 'protect'
      data: ArrayBuffer
      userPassword: string
      ownerPassword?: string | undefined
      openPassword?: string | undefined
      seedHex: string
    }
  | {
      op: 'updateMetadata'
      data: ArrayBuffer
      openPassword?: string | undefined
      stripAll?: boolean | undefined
      metadata?: PdfMetadata | undefined
      seedHex: string
    }

const MAX_BYTES = 200 * 1024 * 1024

function stubImports(module: WebAssembly.Module): WebAssembly.Imports {
  const imports: Record<string, Record<string, () => never>> = {}
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    imports[from] ??= {}
    ;(imports[from] as Record<string, () => never>)[name] = () => {
      throw new Error(`pdf tools called ${from}.${name}`)
    }
  }
  return imports
}

let loaded: Promise<WebAssembly.Module> | null = null

async function fetchModule(): Promise<WebAssembly.Module> {
  const { default: url } = await import('./pdf-tools.wasm?url')
  const response = await fetch(url)
  if (!response.ok) throw new Error('the PDF security helper didn’t load')
  return WebAssembly.compile(await response.arrayBuffer())
}

/** Compiles the module once. Tests pass its bytes; the app fetches it. */
export function loadPdfToolsWasm(bytes?: BufferSource): Promise<WebAssembly.Module> {
  loaded ??= bytes ? WebAssembly.compile(bytes) : fetchModule()
  loaded.catch(() => {
    loaded = null
  })
  return loaded
}

function randomSeedHex(byteCount = 32): string {
  const buf = new Uint8Array(byteCount)
  globalThis.crypto.getRandomValues(buf)
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('')
}

function throwWasmError(error: string, code?: string): never {
  if (code === 'password_required') throw new PdfPasswordRequiredError(error)
  if (code === 'wrong_password') throw new PdfWrongPasswordError(error)
  throw new Error(error)
}

function writeBytes(wasm: PdfWasmExports, bytes: Uint8Array): { ptr: number; len: number } {
  if (bytes.length === 0) return { ptr: 0, len: 0 }
  const ptr = wasm.pdf_alloc(bytes.length) >>> 0
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes)
  return { ptr, len: bytes.length }
}

function decodeReply(wasm: PdfWasmExports, result: bigint): WasmReply {
  const packed = BigInt.asUintN(64, result)
  const outPtr = Number(packed >> 32n)
  const outLen = Number(packed & 0xffffffffn)
  const json = new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, outPtr, outLen))
  return JSON.parse(json) as WasmReply
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64)
  const out = new Uint8Array(new ArrayBuffer(bin.length))
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export async function runPdfToolsWasm(
  module: WebAssembly.Module,
  msg: PdfWorkerMessage,
): Promise<PdfInspectInfo | Uint8Array<ArrayBuffer>> {
  const instance = await WebAssembly.instantiate(module, stubImports(module))
  const wasm = instance.exports as unknown as PdfWasmExports
  const enc = new TextEncoder()
  const pdfBuf = new Uint8Array(msg.data)
  let result: bigint
  try {
    const file = writeBytes(wasm, pdfBuf)
    if (msg.op === 'inspect') {
      const pw = writeBytes(wasm, msg.password ? enc.encode(msg.password) : new Uint8Array(0))
      result = wasm.pdf_inspect(file.ptr, file.len, pw.ptr, pw.len)
    } else if (msg.op === 'unlock') {
      const pw = writeBytes(wasm, enc.encode(msg.password))
      const seed = writeBytes(wasm, enc.encode(msg.seedHex))
      result = wasm.pdf_unlock(file.ptr, file.len, pw.ptr, pw.len, seed.ptr, seed.len)
    } else if (msg.op === 'protect') {
      const req = writeBytes(
        wasm,
        enc.encode(
          JSON.stringify({
            userPassword: msg.userPassword,
            ...(msg.ownerPassword ? { ownerPassword: msg.ownerPassword } : {}),
            ...(msg.openPassword ? { openPassword: msg.openPassword } : {}),
            seedHex: msg.seedHex,
          }),
        ),
      )
      result = wasm.pdf_protect(file.ptr, file.len, req.ptr, req.len)
    } else {
      const req = writeBytes(
        wasm,
        enc.encode(
          JSON.stringify({
            ...(msg.openPassword ? { openPassword: msg.openPassword } : {}),
            ...(msg.stripAll ? { stripAll: true } : {}),
            ...(msg.metadata ? { metadata: msg.metadata } : {}),
            seedHex: msg.seedHex,
          }),
        ),
      )
      result = wasm.pdf_update_metadata(file.ptr, file.len, req.ptr, req.len)
    }
  } catch {
    throw new Error('This PDF couldn’t be processed here.')
  }
  const reply = decodeReply(wasm, result)
  if (!reply.ok) throwWasmError(reply.error, reply.code)
  if (msg.op === 'inspect') {
    if (!reply.info) throw new Error('Couldn’t read PDF details.')
    return reply.info
  }
  if (typeof reply.pdf !== 'string') throw new Error('Couldn’t build the PDF.')
  return decodeBase64(reply.pdf)
}

function runInWorker<T>(msg: PdfWorkerMessage, transfer: Transferable[]): Promise<T> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(new URL('./pdfToolsWasm.worker.ts', import.meta.url), { type: 'module' })
    } catch {
      reject(new Error('the PDF security helper didn’t load'))
      return
    }
    const cleanup = () => worker.terminate()
    worker.addEventListener(
      'message',
      (
        event: MessageEvent<{ ok: true; value: T } | { ok: false; error: string; code?: string }>,
      ) => {
        cleanup()
        if (event.data.ok) resolve(event.data.value)
        else {
          try {
            throwWasmError(event.data.error, event.data.code)
          } catch (err) {
            reject(err)
          }
        }
      },
    )
    const failLoad = () => {
      cleanup()
      reject(new Error('the PDF security helper didn’t load'))
    }
    worker.addEventListener('error', failLoad)
    worker.addEventListener('messageerror', failLoad)
    try {
      worker.postMessage(msg, transfer)
    } catch {
      failLoad()
    }
  })
}

function copyBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

async function exec<T>(
  bytes: Uint8Array,
  build: (data: ArrayBuffer) => PdfWorkerMessage,
): Promise<T> {
  if (bytes.byteLength > MAX_BYTES) {
    throw new Error('This PDF is too large to process here (limit is 200 MB).')
  }
  if (loaded === null && typeof Worker !== 'undefined') {
    try {
      const buf = copyBytes(bytes)
      return await runInWorker<T>(build(buf), [buf])
    } catch (err) {
      if (err instanceof Error && err.message !== 'the PDF security helper didn’t load') throw err
    }
  }
  const module = await loadPdfToolsWasm()
  return (await runPdfToolsWasm(module, build(copyBytes(bytes)))) as T
}

/** Reads PDF version, encryption state, XMP presence, and Info metadata. */
export async function inspectPdf(bytes: Uint8Array, password?: string): Promise<PdfInspectInfo> {
  return exec<PdfInspectInfo>(bytes, (data) => ({ op: 'inspect', data, password }))
}

/** Decrypts a password-protected PDF right in the browser and returns clean unlocked bytes. */
export async function unlockPdf(
  bytes: Uint8Array,
  password: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const seedHex = randomSeedHex(32)
  return exec<Uint8Array<ArrayBuffer>>(bytes, (data) => ({
    op: 'unlock',
    data,
    password,
    seedHex,
  }))
}

/** Encrypts a PDF with AES-256 right in the browser (48-byte seed: 32 key + 16 file ID entropy). */
export async function protectPdf(
  bytes: Uint8Array,
  options: { userPassword: string; ownerPassword?: string; openPassword?: string },
): Promise<Uint8Array<ArrayBuffer>> {
  const seedHex = randomSeedHex(48)
  return exec<Uint8Array<ArrayBuffer>>(bytes, (data) => ({
    op: 'protect',
    data,
    userPassword: options.userPassword,
    ownerPassword: options.ownerPassword,
    openPassword: options.openPassword,
    seedHex,
  }))
}

/** Edits Info dictionary metadata or strips all Info + XMP metadata cleanly. */
export async function updatePdfMetadata(
  bytes: Uint8Array,
  options: { openPassword?: string; stripAll?: boolean; metadata?: PdfMetadata },
): Promise<Uint8Array<ArrayBuffer>> {
  const seedHex = randomSeedHex(32)
  return exec<Uint8Array<ArrayBuffer>>(bytes, (data) => ({
    op: 'updateMetadata',
    data,
    openPassword: options.openPassword,
    stripAll: options.stripAll,
    metadata: options.metadata,
    seedHex,
  }))
}
