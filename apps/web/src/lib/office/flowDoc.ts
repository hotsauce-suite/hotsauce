// A word-processing document as crates/office reads it (.docx, .doc, .rtf, .odt), and the
// Markdown Doc it becomes.

import { escapeInline } from './deck'

export interface FlowRun {
  text: string
  bold?: boolean
  italic?: boolean
  strike?: boolean
  code?: boolean
  link?: string
}

export type FlowBlock =
  | { type: 'heading'; level: number; runs: FlowRun[] }
  | { type: 'para'; level: number; list: 'bullet' | 'number' | 'none'; runs: FlowRun[] }
  | { type: 'quote'; runs: FlowRun[] }
  | { type: 'code'; text: string }
  | { type: 'rule' }
  | { type: 'table'; rows: FlowRun[][][] }
  | { type: 'image'; media: number; alt: string }

export interface FlowDoc {
  title: string
  blocks: FlowBlock[]
  media: { name: string; type: string; data: string }[]
}

const sameStyle = (a: FlowRun, b: FlowRun) =>
  !!a.bold === !!b.bold &&
  !!a.italic === !!b.italic &&
  !!a.strike === !!b.strike &&
  !!a.code === !!b.code &&
  a.link === b.link

function wrap(text: string, marker: string): string {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)
  const [, lead = '', core = '', trail = ''] = match ?? []
  return core ? `${lead}${marker}${core}${marker}${trail}` : text
}

function inlineCode(text: string): string {
  const ticks = Math.max(...[...text.matchAll(/`+/g)].map((m) => m[0].length), 0) + 1
  const fence = '`'.repeat(ticks)
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${text}${pad}${fence}`
}

function linkTarget(url: string): string {
  const safe = url.replace(/\|/g, '%7C')
  return /[\s()<>]/.test(safe) ? `<${safe.replace(/[<>]/g, encodeURIComponent)}>` : safe
}

function escapeLineStart(line: string): string {
  return line.replace(/^(\s*)([-+=#>])/, '$1\\$2').replace(/^(\s*)(\d+)([.)])/, '$1$2\\$3')
}

export function flowInline(runs: FlowRun[], breakWith = '  \n', inTable = false): string {
  const merged: FlowRun[] = []
  for (const run of runs) {
    const last = merged.at(-1)
    if (last && sameStyle(last, run)) last.text += run.text
    else merged.push({ ...run })
  }
  return merged
    .map((run) => {
      if (run.code) {
        const raw = run.text.replace(/\r?\n/g, ' ')
        const piece = inlineCode(inTable ? raw.replace(/\|/g, '\\|') : raw)
        return run.link ? `[${piece}](${linkTarget(run.link)})` : piece
      }
      return run.text
        .split('\n')
        .map((part, i) => {
          let text = i > 0 ? escapeLineStart(escapeInline(part)) : escapeInline(part)
          if (run.bold) text = wrap(text, '**')
          if (run.italic) text = wrap(text, '*')
          if (run.strike) text = wrap(text, '~~')
          if (run.link && text.trim()) text = `[${text}](${linkTarget(run.link)})`
          return text
        })
        .join(breakWith)
    })
    .join('')
    .trim()
}

function tableMarkdown(rows: FlowRun[][][]): string {
  const width = Math.max(0, ...rows.map((r) => r.length))
  if (width === 0) return ''
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  const pad = (row: FlowRun[][]) =>
    Array.from({ length: width }, (_, i) =>
      flowInline(row[i] ?? [], ' ', true).replace(/\r?\n/g, ' '),
    )
  const [first, ...rest] = rows
  if (!first) return ''
  return [line(pad(first)), line(Array(width).fill('---')), ...rest.map((r) => line(pad(r)))].join(
    '\n',
  )
}

function fencedCode(text: string): string {
  const max = Math.max(...[...text.matchAll(/^ {0,3}`+/gm)].map((m) => m[0].trimStart().length), 2)
  const fence = '`'.repeat(max + 1)
  return `${fence}\n${text.replace(/\n+$/, '')}\n${fence}`
}

/** Turns a FlowDoc into Markdown, with images linked via `imageUrl(mediaIndex)`. */
export function flowDocToMarkdown(
  doc: FlowDoc,
  fallbackTitle: string,
  imageUrl: (mediaIndex: number) => string,
): string {
  const out: string[] = []
  let previousWasList = false
  let hasH1 = false
  const open: number[] = []

  const pushBlock = (chunk: string) => {
    open.length = 0
    if (out.length > 0) out.push('')
    out.push(chunk)
    previousWasList = false
  }

  for (const block of doc.blocks) {
    switch (block.type) {
      case 'heading': {
        const text = flowInline(block.runs, ' ')
        if (!text) continue
        const level = Math.min(6, Math.max(1, block.level))
        if (level === 1) hasH1 = true
        const hashes = '#'.repeat(level)
        pushBlock(`${hashes} ${text}`)
        break
      }
      case 'para': {
        const isList = block.list !== 'none'
        const marker = block.list === 'bullet' ? '- ' : block.list === 'number' ? '1. ' : ''
        open.length = isList ? Math.min(block.level, open.length) : 0
        const indent = ' '.repeat(open.reduce((sum, w) => sum + w, 0))
        const continuation = `  \n${indent}${' '.repeat(marker.length)}`
        const body = flowInline(block.runs, continuation)
        if (!body) continue
        if (isList) {
          if (out.length > 0 && !previousWasList) out.push('')
          out.push(`${indent}${marker}${escapeLineStart(body)}`)
          open.push(marker.length)
          previousWasList = true
        } else {
          pushBlock(escapeLineStart(body))
        }
        break
      }
      case 'quote': {
        const body = flowInline(block.runs, '\n')
        if (!body) continue
        const quoted = body
          .split('\n')
          .map((l) => `> ${l}`)
          .join('\n')
        pushBlock(quoted)
        break
      }
      case 'code': {
        if (!block.text.trim()) continue
        pushBlock(fencedCode(block.text))
        break
      }
      case 'rule': {
        pushBlock('***')
        break
      }
      case 'table': {
        const md = tableMarkdown(block.rows)
        if (md) pushBlock(md)
        break
      }
      case 'image': {
        const alt = escapeInline(block.alt.replace(/\s+/g, ' ').trim())
        pushBlock(`![${alt}](${imageUrl(block.media)})`)
        break
      }
    }
  }

  const body = out.join('\n').trim()
  const title = doc.title.trim() || fallbackTitle.trim() || 'Imported'
  if (!body) return `# ${escapeInline(title)}\n`
  return hasH1 ? `${body}\n` : `# ${escapeInline(title)}\n\n${body}\n`
}

/** Decodes the document's base64 media into File objects ready to upload as assets. */
export function flowDocImages(doc: FlowDoc): File[] {
  return doc.media.map((item, i) => {
    const raw = atob(item.data)
    const bytes = new Uint8Array(raw.length)
    for (let j = 0; j < raw.length; j++) bytes[j] = raw.charCodeAt(j)
    const ext = item.type.split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg') ?? 'png'
    const name = item.name || `image-${i + 1}.${ext}`
    return new File([bytes], name, { type: item.type })
  })
}
