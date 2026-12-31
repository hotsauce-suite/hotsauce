import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { fileExtension, MAX_FILE_TEXT_CHARS } from '@hotsauce/format'
import { strFromU8, unzipSync } from 'fflate'

/** Files bigger than this aren't read for text: a 2 GB video has none worth the memory. */
export const MAX_EXTRACT_BYTES = 100 * 1024 * 1024
/** An Office file's XML parts, unzipped, may not exceed this (a zip bomb stops here). */
const MAX_UNZIPPED_BYTES = 200 * 1024 * 1024
/** Bigger PDFs are stored without their text so extraction stays bounded in memory. */
const MAX_PDF_BYTES = 50 * 1024 * 1024
/** Reading stops here (and its worker thread is terminated) with `text: failed`. */
const EXTRACT_TIMEOUT_MS = 60_000

export type Extracted = { status: 'extracted'; text: string } | { status: 'none' | 'failed' }

export interface ExtractJob {
  file: string
  name: string
  mime: string
  size: number
}

const TEXT_TYPES = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json'])

const WORKER_URL = new URL('./extract-worker.js', import.meta.url)

const OFFICE_WASM_KIND: Record<string, number> = {
  ppsx: 1,
  potx: 1,
  ppt: 2,
  pps: 2,
  pot: 2,
  doc: 4,
  rtf: 5,
  odt: 6,
  fodt: 6,
  xlsm: 7,
  xlsb: 7,
  xls: 8,
  ods: 9,
  ots: 9,
  fods: 9,
}

type ExtractKind = 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'text' | { wasm: number }

function classify(name: string, mime: string, size: number): ExtractKind | null {
  if (size > MAX_EXTRACT_BYTES) return null
  const ext = fileExtension(name)
  const wasmKind = OFFICE_WASM_KIND[ext]
  const kind: ExtractKind | null =
    mime === 'application/pdf'
      ? 'pdf'
      : ext === 'docx' || ext === 'pptx' || ext === 'xlsx'
        ? ext
        : wasmKind !== undefined
          ? { wasm: wasmKind }
          : TEXT_TYPES.has(mime)
            ? 'text'
            : null
  if (kind === null) return null
  if ((kind === 'pdf' || typeof kind === 'object') && size > MAX_PDF_BYTES) return null
  return kind
}

/**
 * The searchable text of a stored file (ARCHITECTURE §18.3): PDF through pdf.js (unpdf), Word,
 * PowerPoint and Excel by reading their XML, legacy Office and OpenDocument files through
 * crates/office (office.wasm), text files as they are. Heavy PDF/Office parses run in a
 * `worker_threads` worker when compiled so they cannot stall the HTTP event loop and can be
 * terminated cleanly on timeout. Never throws.
 */
export function extractText(
  file: string,
  name: string,
  mime: string,
  size: number,
): Promise<Extracted> {
  // One file at a time, so several big uploads finishing together don't stack up memory.
  const run = queue.then(() => runExtraction({ file, name, mime, size }))
  queue = run.then(
    () => {},
    () => {},
  )
  return run
}

let queue: Promise<void> = Promise.resolve()

function runExtraction(job: ExtractJob): Promise<Extracted> {
  const kind = classify(job.name, job.mime, job.size)
  if (kind === null) return Promise.resolve({ status: 'none' })
  // Plain text decoding is cheap; offload PDF and Office parsing when the compiled worker exists.
  if (kind !== 'text' && existsSync(fileURLToPath(WORKER_URL))) {
    return runInWorker(job, EXTRACT_TIMEOUT_MS)
  }
  return withTimeout(readInProcess(job.file, job.name, job.mime, job.size), EXTRACT_TIMEOUT_MS)
}

function runInWorker(job: ExtractJob, ms: number): Promise<Extracted> {
  return new Promise<Extracted>((resolve) => {
    let settled = false
    const worker = new Worker(WORKER_URL, { workerData: job })
    const finish = (result: Extracted) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate().catch(() => {})
      resolve(result)
    }
    const timer = setTimeout(() => finish({ status: 'failed' }), ms)
    worker.once('message', (msg: Extracted) => finish(msg))
    worker.once('error', () => finish({ status: 'failed' }))
    worker.once('exit', () => finish({ status: 'failed' }))
  })
}

function withTimeout(work: Promise<Extracted>, ms: number): Promise<Extracted> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<Extracted>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'failed' }), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/** Runs extraction in the current thread (used directly for plain text, tests, and inside the worker). */
export async function readInProcess(
  file: string,
  name: string,
  mime: string,
  size: number,
): Promise<Extracted> {
  const kind = classify(name, mime, size)
  if (kind === null) return { status: 'none' }
  try {
    const bytes = new Uint8Array(await readFile(file))
    const text =
      kind === 'pdf'
        ? await pdfText(bytes)
        : kind === 'text'
          ? new TextDecoder('utf-8', { fatal: false }).decode(
              bytes.subarray(0, MAX_FILE_TEXT_CHARS * 4),
            )
          : typeof kind === 'object'
            ? await officeWasmText(bytes, kind.wasm)
            : officeText(bytes, kind)
    const trimmed = tidy(text)
    return trimmed ? { status: 'extracted', text: trimmed } : { status: 'none' }
  } catch {
    return { status: 'failed' }
  }
}

let cachedOfficeModule: Promise<WebAssembly.Module | null> | null = null

function loadOfficeModule(): Promise<WebAssembly.Module | null> {
  cachedOfficeModule ??= (async () => {
    const candidates = [
      new URL('./office.wasm', import.meta.url),
      new URL('../../../web/src/lib/office/office.wasm', import.meta.url),
    ]
    for (const url of candidates) {
      const p = fileURLToPath(url)
      if (existsSync(p)) {
        const bytes = await readFile(p)
        return WebAssembly.compile(bytes)
      }
    }
    return null
  })()
  cachedOfficeModule.catch(() => {
    cachedOfficeModule = null
  })
  return cachedOfficeModule
}

interface OfficeWasmExports {
  memory: WebAssembly.Memory
  office_alloc(len: number): number
  office_read_text_only(kind: number, ptr: number, len: number): bigint
}

/** Extracts plain searchable text from legacy Office & OpenDocument files via office.wasm. */
export async function officeWasmText(bytes: Uint8Array, kind: number): Promise<string> {
  const module = await loadOfficeModule()
  if (!module) return ''
  const imports: Record<string, Record<string, () => never>> = {}
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    imports[from] ??= {}
    ;(imports[from] as Record<string, () => never>)[name] = () => {
      throw new Error(`office reader called ${from}.${name}`)
    }
  }
  const instance = await WebAssembly.instantiate(module, imports)
  const wasm = instance.exports as unknown as OfficeWasmExports
  const ptr = wasm.office_alloc(bytes.length)
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes)
  const packed = BigInt.asUintN(64, wasm.office_read_text_only(kind, ptr, bytes.length))
  const outPtr = Number(packed >> 32n)
  const outLen = Number(packed & 0xffffffffn)
  const json = new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, outPtr, outLen))
  const parsed = JSON.parse(json) as {
    ok: boolean
    doc?: { title?: string; blocks?: Array<Record<string, unknown>> }
    deck?: { slides?: Array<Record<string, unknown>> }
    sheet?: { rows?: string[][] }
  }
  if (!parsed.ok) return ''
  const parts: string[] = []
  const runText = (runs: unknown): string =>
    Array.isArray(runs)
      ? runs
          .map((r) =>
            typeof (r as { text?: unknown }).text === 'string' ? (r as { text: string }).text : '',
          )
          .join('')
      : ''

  if (parsed.doc) {
    if (parsed.doc.title) parts.push(parsed.doc.title)
    for (const b of parsed.doc.blocks ?? []) {
      if (b.type === 'code' && typeof b.text === 'string') parts.push(b.text)
      else if (b.type === 'table' && Array.isArray(b.rows)) {
        for (const row of b.rows as unknown[][]) {
          parts.push(
            row
              .map((cell) => runText(cell))
              .filter(Boolean)
              .join(' '),
          )
        }
      } else if ('runs' in b) {
        const line = runText(b.runs)
        if (line.trim()) parts.push(line)
      }
    }
  } else if (parsed.deck) {
    for (const [i, slide] of (parsed.deck.slides ?? []).entries()) {
      const slideLines: string[] = [`Slide ${i + 1}`]
      const title = runText(slide.title)
      if (title.trim()) slideLines.push(title)
      for (const b of (slide.blocks as Array<Record<string, unknown>>) ?? []) {
        if (b.type === 'text' && Array.isArray(b.paragraphs)) {
          for (const p of b.paragraphs as Array<{ runs?: unknown }>) {
            const line = runText(p.runs)
            if (line.trim()) slideLines.push(line)
          }
        } else if (b.type === 'table' && Array.isArray(b.rows)) {
          for (const row of b.rows as Array<Array<Array<{ runs?: unknown }>>>) {
            slideLines.push(
              row
                .map((cell) => cell.map((p) => runText(p.runs)).join(' '))
                .filter(Boolean)
                .join(' '),
            )
          }
        }
      }
      for (const p of (slide.notes as Array<{ runs?: unknown }>) ?? []) {
        const line = runText(p.runs)
        if (line.trim()) slideLines.push(line)
      }
      parts.push(slideLines.join('\n'))
    }
  } else if (parsed.sheet) {
    for (const row of parsed.sheet.rows ?? []) {
      const line = row.filter(Boolean).join(' ')
      if (line.trim()) parts.push(line)
    }
  }
  return parts.join('\n\n')
}

async function pdfText(bytes: Uint8Array): Promise<string> {
  const { extractText: unpdfText, getDocumentProxy } = await import('unpdf')
  const pdf = await getDocumentProxy(bytes)
  try {
    const { text } = await unpdfText(pdf, { mergePages: false })
    return (text as string[]).join('\n\n')
  } finally {
    await pdf.cleanup()
  }
}

/** Text from the XML inside a .docx, .pptx or .xlsx. */
export function officeText(bytes: Uint8Array, kind: 'docx' | 'pptx' | 'xlsx'): string {
  let total = 0
  const parts = unzipSync(bytes, {
    filter: (f) => {
      const wanted =
        kind === 'docx'
          ? /^word\/(document|footnotes|endnotes|header\d*|footer\d*)\.xml$/.test(f.name)
          : kind === 'pptx'
            ? /^ppt\/(slides\/slide|notesSlides\/notesSlide)\d+\.xml$/.test(f.name)
            : /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(f.name)
      if (!wanted) return false
      total += f.originalSize
      if (total > MAX_UNZIPPED_BYTES) throw new Error('Too large unzipped')
      return true
    },
  })
  // Zip headers can underreport originalSize (e.g. 0 on streaming ZIPs); verify actual bytes.
  let actualTotal = 0
  for (const u8 of Object.values(parts)) {
    actualTotal += u8.byteLength
    if (actualTotal > MAX_UNZIPPED_BYTES) throw new Error('Too large unzipped')
  }
  const names = Object.keys(parts).sort(byNumber)
  const xml = (n: string) => strFromU8(parts[n] as Uint8Array)
  let remaining = MAX_FILE_TEXT_CHARS + 1
  if (kind === 'docx') {
    const out: string[] = []
    for (const n of names) {
      if (remaining <= 0) break
      const text = paragraphs(xml(n), 'w:p', 'w:t', remaining)
      out.push(text)
      remaining -= text.length + 2
    }
    return out.join('\n\n')
  }
  if (kind === 'pptx') {
    const out: string[] = []
    const slides = names.filter((n) => n.startsWith('ppt/slides/'))
    for (let i = 0; i < slides.length && remaining > 0; i++) {
      const n = slides[i] as string
      const block = `Slide ${i + 1}\n${paragraphs(xml(n), 'a:p', 'a:t', remaining)}`
      out.push(block)
      remaining -= block.length + 2
    }
    return out.join('\n\n')
  }
  // Excel: shared strings hold most text; inline strings and numbers live in the sheets.
  const out: string[] = []
  if (parts['xl/sharedStrings.xml']) {
    const shared = paragraphs(xml('xl/sharedStrings.xml'), 'si', 't', remaining)
    out.push(shared)
    remaining -= shared.length + 1
  }
  for (const n of names.filter((n) => n.startsWith('xl/worksheets/'))) {
    if (remaining <= 0) break
    const inline = paragraphs(xml(n), 'is', 't', remaining)
    if (inline) {
      out.push(inline)
      remaining -= inline.length + 1
    }
  }
  return out.join('\n')
}

/** Each `<para>` as one line: the text of its `<run>` elements joined. */
function paragraphs(
  xml: string,
  para: string,
  run: string,
  maxChars = MAX_FILE_TEXT_CHARS,
): string {
  const lines: string[] = []
  let length = 0
  const paraRe = new RegExp(`<${para}[\\s>][\\s\\S]*?</${para}>`, 'g')
  const runRe = new RegExp(`<${run}(?:\\s[^>]*)?>([\\s\\S]*?)</${run}>`, 'g')
  for (;;) {
    const match = paraRe.exec(xml)
    if (!match) break
    let line = ''
    for (const m of match[0].matchAll(runRe)) line += decodeXml(m[1] ?? '')
    if (line.trim()) {
      lines.push(line)
      length += line.length + 1
    }
    if (length > maxChars) break
  }
  return lines.join('\n')
}

function decodeXml(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => safeChar(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => safeChar(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function safeChar(code: number): string {
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
}

/** `slide10` after `slide9`. */
function byNumber(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true })
}

function tidy(text: string): string {
  // Cut before the regexes run: a little over the cap leaves room for what they remove.
  return text
    .slice(0, MAX_FILE_TEXT_CHARS * 2)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_FILE_TEXT_CHARS)
}
