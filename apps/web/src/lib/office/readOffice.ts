// Reads office files in the browser with crates/office, built to WebAssembly by
// scripts/build-office-wasm.sh. The module (about 400 KB over the wire) loads only when someone
// imports one. Today it reads PowerPoint; spreadsheets and word-processing files are new kinds
// of the same `office_read` call.

import type { Deck } from './deck'

/** File kinds `office_read` understands (crates/office/src/lib.rs). */
export const OfficeKind = { pptx: 1 } as const

interface OfficeExports {
  memory: WebAssembly.Memory
  office_alloc(len: number): number
  office_free(ptr: number, len: number): void
  office_read(kind: number, ptr: number, len: number): bigint
}

/**
 * The module names wasm-bindgen's placeholders (zip asks for random numbers through them when it
 * writes an encrypted archive). Reading never calls them; if one ever is, it fails loudly.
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

let loaded: Promise<WebAssembly.Module> | null = null

async function fetchModule(): Promise<WebAssembly.Module> {
  const { default: url } = await import('./office.wasm?url')
  const response = await fetch(url)
  if (!response.ok) throw new Error('the PowerPoint reader didn’t load')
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

/**
 * Reads `data` as a file of `kind`. Each call gets a fresh instance, so a file that exhausts the
 * reader's memory can't affect the next one.
 */
async function readOffice(kind: number, data: ArrayBuffer): Promise<unknown> {
  const module = await loadOffice()
  const instance = await WebAssembly.instantiate(module, stubImports(module))
  const wasm = instance.exports as unknown as OfficeExports
  const input = new Uint8Array(data)
  const ptr = wasm.office_alloc(input.length)
  new Uint8Array(wasm.memory.buffer, ptr, input.length).set(input)
  let result: bigint
  try {
    result = wasm.office_read(kind, ptr, input.length)
  } catch {
    // A panic aborts the instance (panic = "abort"): the file is too damaged to read.
    throw new Error('the file is damaged or uses something the reader doesn’t understand')
  }
  const outPtr = Number(result >> 32n)
  const outLen = Number(result & 0xffffffffn)
  const json = new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, outPtr, outLen))
  const answer = JSON.parse(json) as { ok: true; deck: unknown } | { ok: false; error: string }
  if (!answer.ok) throw new Error(answer.error)
  return answer.deck
}

/** A PowerPoint file's slides, text, pictures, tables, charts and speaker notes. */
export async function readPptx(data: ArrayBuffer): Promise<Deck> {
  return (await readOffice(OfficeKind.pptx, data)) as Deck
}
