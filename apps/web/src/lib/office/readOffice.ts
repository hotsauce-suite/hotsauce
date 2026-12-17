// Reads and writes office files in the browser with crates/office, built to WebAssembly by
// scripts/build-office-wasm.sh. The module loads only when someone imports an office file or
// downloads slides as PowerPoint.

import type { PptxExportRequest } from '../download/toPptx'
import type { Deck } from './deck'
import type { FlowDoc } from './flowDoc'
import type { SheetData } from './sheet'

/** File kinds `office_read` / `office_read_with_password` understand (crates/office/src/lib.rs). */
export const OfficeKind = {
  pptx: 1,
  ppt: 2,
  docx: 3,
  doc: 4,
  rtf: 5,
  odt: 6,
  xlsx: 7,
  xls: 8,
  ods: 9,
} as const

export class PasswordRequiredError extends Error {
  constructor(message = 'This file is protected with a password.') {
    super(message)
    this.name = 'PasswordRequiredError'
  }
}

export class WrongPasswordError extends Error {
  constructor(message = 'The password is incorrect.') {
    super(message)
    this.name = 'WrongPasswordError'
  }
}

interface OfficeExports {
  memory: WebAssembly.Memory
  office_alloc(len: number): number
  office_free(ptr: number, len: number): void
  office_read(kind: number, ptr: number, len: number): bigint
  office_read_with_password(
    kind: number,
    ptr: number,
    len: number,
    pwPtr: number,
    pwLen: number,
  ): bigint
  office_write_pptx(ptr: number, len: number): bigint
}

type WasmReply =
  | { ok: true; deck?: unknown; doc?: unknown; sheet?: unknown; pptx?: string }
  | { ok: false; error: string; code?: string }

/**
 * The module names wasm-bindgen's placeholders (zip asks for random numbers through them when it
 * writes an encrypted archive). Reading and writing unencrypted files never call them; if one ever
 * is, it fails loudly.
 */
function stubImports(module: WebAssembly.Module): WebAssembly.Imports {
  const imports: Record<string, Record<string, () => never>> = {}
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    imports[from] ??= {}
    ;(imports[from] as Record<string, () => never>)[name] = () => {
      throw new Error(`office reader called ${from}.${name}`)
    }
  }
  return imports
}

/** The largest file the reader is given. */
export const MAX_BYTES = 200 * 1024 * 1024

let loaded: Promise<WebAssembly.Module> | null = null

async function fetchModule(): Promise<WebAssembly.Module> {
  const { default: url } = await import('./office.wasm?url')
  const response = await fetch(url)
  if (!response.ok) throw new Error('the office file reader didn’t load')
  return WebAssembly.compile(await response.arrayBuffer())
}

/** Compiles the module once. Tests pass its bytes; the app fetches it. */
export function loadOffice(bytes?: BufferSource): Promise<WebAssembly.Module> {
  loaded ??= bytes ? WebAssembly.compile(bytes) : fetchModule()
  loaded.catch(() => {
    loaded = null
  })
  return loaded
}

function throwWasmError(error: string, code?: string): never {
  if (code === 'password_required') throw new PasswordRequiredError(error)
  if (code === 'wrong_password') throw new WrongPasswordError(error)
  throw new Error(error)
}

function decodeReply(wasm: OfficeExports, result: bigint): WasmReply {
  // The u64 comes back as a signed i64: a pointer past 2 GB would read as negative.
  const packed = BigInt.asUintN(64, result)
  const outPtr = Number(packed >> 32n)
  const outLen = Number(packed & 0xffffffffn)
  const json = new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, outPtr, outLen))
  return JSON.parse(json) as WasmReply
}

/**
 * Executes `office_read_with_password` on a fresh instance of `module`, so a file that exhausts
 * the reader's 32-bit wasm memory cannot affect subsequent imports.
 */
export async function runOfficeWasm(
  module: WebAssembly.Module,
  kind: number,
  data: ArrayBuffer,
  password?: string,
): Promise<unknown> {
  const instance = await WebAssembly.instantiate(module, stubImports(module))
  const wasm = instance.exports as unknown as OfficeExports
  const input = new Uint8Array(data)
  const pwBytes = password ? new TextEncoder().encode(password) : null
  let result: bigint
  try {
    const ptr = wasm.office_alloc(input.length)
    new Uint8Array(wasm.memory.buffer, ptr, input.length).set(input)
    let pwPtr = 0
    const pwLen = pwBytes?.length ?? 0
    if (pwBytes && pwLen > 0) {
      pwPtr = wasm.office_alloc(pwLen)
      new Uint8Array(wasm.memory.buffer, pwPtr, pwLen).set(pwBytes)
    }
    result = wasm.office_read_with_password(kind, ptr, input.length, pwPtr, pwLen)
  } catch {
    // A panic aborts the instance (panic = "abort"): out of memory, or a file too damaged.
    throw new Error(
      'the file is damaged, too large, or uses something the reader doesn’t understand',
    )
  }
  const answer = decodeReply(wasm, result)
  if (!answer.ok) throwWasmError(answer.error, answer.code)
  return answer.deck ?? answer.doc ?? answer.sheet
}

/** Executes `office_write_pptx` on a fresh instance of `module`, returning the `.pptx` bytes. */
export async function runWritePptxWasm(
  module: WebAssembly.Module,
  request: PptxExportRequest,
): Promise<Uint8Array<ArrayBuffer>> {
  const instance = await WebAssembly.instantiate(module, stubImports(module))
  const wasm = instance.exports as unknown as OfficeExports
  const payload = new TextEncoder().encode(JSON.stringify(request))
  let result: bigint
  try {
    const ptr = wasm.office_alloc(payload.length)
    new Uint8Array(wasm.memory.buffer, ptr, payload.length).set(payload)
    result = wasm.office_write_pptx(ptr, payload.length)
  } catch {
    throw new Error('couldn’t build the PowerPoint file')
  }
  const answer = decodeReply(wasm, result)
  if (!answer.ok || typeof answer.pptx !== 'string') {
    throw new Error(answer.ok ? 'couldn’t build the PowerPoint file' : answer.error)
  }
  const bin = atob(answer.pptx)
  const bytes = new Uint8Array(new ArrayBuffer(bin.length))
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

function runInWorker<T>(
  message:
    | { op: 'read'; kind: number; data: ArrayBuffer; password?: string | undefined }
    | { op: 'writePptx'; request: PptxExportRequest },
  transfer: Transferable[] = [],
): Promise<T> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(new URL('./readOffice.worker.ts', import.meta.url), {
        type: 'module',
      })
    } catch {
      reject(new Error('the office file reader didn’t load'))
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
    worker.addEventListener('error', () => {
      cleanup()
      reject(new Error('the office file reader didn’t load'))
    })
    try {
      worker.postMessage(message, transfer)
    } catch {
      cleanup()
      reject(new Error('the office file reader didn’t load'))
    }
  })
}

/**
 * Reads `data` as a file of `kind`. In browsers, runs inside a dedicated Web Worker so large
 * files do not freeze the UI and wasm memory is reclaimed immediately on completion.
 */
async function readOffice(kind: number, data: ArrayBuffer, password?: string): Promise<unknown> {
  // The reader holds the file, its pictures and the answer at once in 32-bit memory (4 GB).
  if (data.byteLength > MAX_BYTES) {
    throw new Error('it’s too large to import (the limit is 200 MB)')
  }
  if (loaded === null && typeof Worker !== 'undefined') {
    try {
      const copy = data.slice(0)
      return await runInWorker({ op: 'read', kind, data: copy, password }, [copy])
    } catch (err) {
      // If the environment rejects module workers (e.g. restrictive test harness), fall back in-thread.
      if (err instanceof Error && err.message !== 'the office file reader didn’t load') throw err
    }
  }
  const module = await loadOffice()
  return runOfficeWasm(module, kind, data, password)
}

/** A PowerPoint (.pptx, .ppsx, .potx) deck, including password-protected decks. */
export async function readPptx(data: ArrayBuffer, password?: string): Promise<Deck> {
  return (await readOffice(OfficeKind.pptx, data, password)) as Deck
}

/** A legacy PowerPoint 95/97-2003 (.ppt, .pps, .pot) deck. */
export async function readPpt(data: ArrayBuffer): Promise<Deck> {
  return (await readOffice(OfficeKind.ppt, data)) as Deck
}

/** A Word (.docx) document, including password-protected files. */
export async function readDocx(data: ArrayBuffer, password?: string): Promise<FlowDoc> {
  return (await readOffice(OfficeKind.docx, data, password)) as FlowDoc
}

/** A legacy Word 97-2003 (.doc) document, including password-protected files. */
export async function readDoc(data: ArrayBuffer, password?: string): Promise<FlowDoc> {
  return (await readOffice(OfficeKind.doc, data, password)) as FlowDoc
}

/** A Rich Text Format (.rtf) document. */
export async function readRtf(data: ArrayBuffer): Promise<FlowDoc> {
  return (await readOffice(OfficeKind.rtf, data)) as FlowDoc
}

/** An OpenDocument Text (.odt, .fodt) document, including password-protected files. */
export async function readOdt(data: ArrayBuffer, password?: string): Promise<FlowDoc> {
  return (await readOffice(OfficeKind.odt, data, password)) as FlowDoc
}

/** An Excel (.xlsx, .xlsm, .xlsb) spreadsheet, including password-protected files. */
export async function readXlsx(data: ArrayBuffer, password?: string): Promise<SheetData> {
  return (await readOffice(OfficeKind.xlsx, data, password)) as SheetData
}

/** A legacy Excel 97-2003 (.xls) spreadsheet, including password-protected files. */
export async function readXls(data: ArrayBuffer, password?: string): Promise<SheetData> {
  return (await readOffice(OfficeKind.xls, data, password)) as SheetData
}

/** An OpenDocument (.ods, .ots, .fods) spreadsheet, including password-protected files. */
export async function readOds(data: ArrayBuffer, password?: string): Promise<SheetData> {
  return (await readOffice(OfficeKind.ods, data, password)) as SheetData
}

/** Builds a PowerPoint (.pptx) presentation from a Hotsauce slides export request. */
export async function writePptx(request: PptxExportRequest): Promise<Uint8Array<ArrayBuffer>> {
  if (loaded === null && typeof Worker !== 'undefined') {
    try {
      return await runInWorker<Uint8Array<ArrayBuffer>>({ op: 'writePptx', request })
    } catch (err) {
      if (err instanceof Error && err.message !== 'the office file reader didn’t load') throw err
    }
  }
  const module = await loadOffice()
  return runWritePptxWasm(module, request)
}
