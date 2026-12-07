// A PowerPoint deck as crates/office reads it, and the slides Doc it becomes (docs/PLAN-pptx-import.md).
// The Doc is the format Present reads (packages/format/src/slides.ts): slides split by `---`, the
// first slide's title as the doc's `#` title, every other slide's as a `##` heading, and the
// speaker notes after `Notes:`.

export interface Run {
  text: string
  bold?: boolean
  italic?: boolean
  link?: string
}

export interface Para {
  level: number
  list: 'bullet' | 'number' | 'none'
  runs: Run[]
}

export type Block =
  | { type: 'text'; paragraphs: Para[] }
  | { type: 'image'; media: number; alt: string }
  | { type: 'table'; rows: Para[][][] }
  | {
      type: 'chart'
      title: string
      categories: string[]
      series: { name: string; values: (number | null)[] }[]
    }

export interface DeckSlide {
  title: Run[]
  blocks: Block[]
  notes: Para[]
}

export interface Deck {
  slides: DeckSlide[]
  media: { name: string; type: string; data: string }[]
  /** Slides hidden in PowerPoint, left out. */
  hidden: number
  /** Slides the file lists but that couldn't be read, left out. */
  unreadable: number
}

/** Text for one line of Markdown (alt text, a table cell): line breaks become spaces. */
const oneLine = (text: string) => escapeInline(text.replace(/\s+/g, ' ').trim())

/** Backslash-escapes what Markdown would read as formatting inside a run of text. */
export function escapeInline(text: string): string {
  return text.replace(/[\\`*_[\]<>~|]/g, '\\$&').replace(/&(?=#?\w+;)/g, '\\&')
}

/**
 * Escapes what would make a line something other than a paragraph: a list marker, heading, quote,
 * a `---` that would end the slide, or a `Notes:` that would start the notes.
 */
function escapeLineStart(line: string): string {
  return line
    .replace(/^(\s*)([-+=#>])/, '$1\\$2')
    .replace(/^(\s*)(\d+)([.)])/, '$1$2\\$3')
    .replace(/^(\s*)(notes)(\s*:)/i, '$1$2\\$3')
}

const sameStyle = (a: Run, b: Run) =>
  !!a.bold === !!b.bold && !!a.italic === !!b.italic && a.link === b.link

/** Wraps text in a marker, keeping spaces at either end outside it (`** a**` isn't bold). */
function wrap(text: string, marker: string): string {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)
  const [, lead = '', core = '', trail = ''] = match ?? []
  return core ? `${lead}${marker}${core}${marker}${trail}` : text
}

function linkTarget(url: string): string {
  // A `|` would split a table cell, wherever the link sits.
  const safe = url.replace(/\|/g, '%7C')
  return /[\s()<>]/.test(safe) ? `<${safe.replace(/[<>]/g, encodeURIComponent)}>` : safe
}

/** A paragraph's runs as inline Markdown; `breakWith` is what a line break inside it becomes. */
export function inline(runs: Run[], breakWith = '  \n'): string {
  const merged: Run[] = []
  for (const run of runs) {
    const last = merged.at(-1)
    if (last && sameStyle(last, run)) last.text += run.text
    else merged.push({ ...run })
  }
  return merged
    .map((run) =>
      run.text
        .split('\n')
        .map((part, i) => {
          // A line after a break could otherwise start a list, a heading or a new slide.
          let text = i > 0 ? escapeLineStart(escapeInline(part)) : escapeInline(part)
          if (run.bold) text = wrap(text, '**')
          if (run.italic) text = wrap(text, '*')
          if (run.link && text.trim()) text = `[${text}](${linkTarget(run.link)})`
          return text
        })
        .join(breakWith),
    )
    .join('')
    .trim()
}

function paragraphs(paras: Para[]): string {
  const out: string[] = []
  let previousWasList = false
  // The open list items, outermost first, by the width of their markers. A paragraph nests at
  // most one level below the one before it, and under its parent's text, so it never becomes an
  // indented code block or slips out of its parent.
  const open: number[] = []
  for (const para of paras) {
    if (!inline(para.runs)) continue
    const isList = para.list !== 'none'
    const marker = para.list === 'bullet' ? '- ' : para.list === 'number' ? '1. ' : ''
    open.length = isList ? Math.min(para.level, open.length) : 0
    const indent = ' '.repeat(open.reduce((sum, w) => sum + w, 0))
    const continuation = `  \n${indent}${' '.repeat(marker.length)}`
    const body = inline(para.runs, continuation)
    if (!body) continue
    const line = `${indent}${marker}${escapeLineStart(body)}`
    if (out.length > 0) out.push(isList && previousWasList ? '\n' : '\n\n')
    out.push(line)
    if (isList) open.push(marker.length)
    previousWasList = isList
  }
  return out.join('')
}

function tableCell(paras: Para[]): string {
  return paras
    .map((p) => inline(p.runs, '<br>'))
    .filter(Boolean)
    .join('<br>')
}

function table(rows: string[][]): string {
  const width = Math.max(...rows.map((r) => r.length))
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`
  const [head = [], ...body] = rows
  return [line(head), line(Array(width).fill('---')), ...body.map(line)].join('\n')
}

function number(value: number | null): string {
  return value === null ? '' : String(Number(value.toPrecision(12)))
}

function block(b: Block, imageLink: (media: number) => string): string {
  switch (b.type) {
    case 'text':
      return paragraphs(b.paragraphs)
    case 'image':
      return `![${oneLine(b.alt)}](${imageLink(b.media)})`
    case 'table':
      return b.rows.length ? table(b.rows.map((row) => row.map(tableCell))) : ''
    case 'chart': {
      const count = Math.max(b.categories.length, ...b.series.map((s) => s.values.length))
      if (b.series.length === 0 || count === 0) return b.title ? `**${oneLine(b.title)}**` : ''
      const rows = [
        ['', ...b.series.map((s) => oneLine(s.name))],
        ...Array.from({ length: count }, (_, i) => [
          oneLine(b.categories[i] ?? String(i + 1)),
          ...b.series.map((s) => number(s.values[i] ?? null)),
        ]),
      ]
      return [b.title ? `**${oneLine(b.title)}**` : '', table(rows)].filter(Boolean).join('\n\n')
    }
  }
}

/**
 * The deck as a slides Doc. `name` titles a deck whose first slide has no title; `imageLink`
 * says where picture `i` of `deck.media` will be.
 */
export function deckToMarkdown(
  deck: Deck,
  name: string,
  imageLink: (media: number) => string,
): string {
  const slides = deck.slides.map((slide, i) => {
    const title = inline(slide.title, ' ')
    // A heading's closing `#`s are markup: "C #" would lose its `#`.
    const titled = (text: string) => text.replace(/(\s)(#+)$/, '$1\\$2')
    const heading =
      i === 0 ? `# ${titled(title || escapeInline(name))}` : title ? `## ${titled(title)}` : ''
    const notes = paragraphs(slide.notes)
    return [
      heading,
      ...slide.blocks.map((b) => block(b, imageLink)),
      notes ? `Notes:\n\n${notes}` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
  })
  if (slides.length === 0) slides.push(`# ${escapeInline(name)}`)
  return `${slides.join('\n\n---\n\n')}\n`
}

/** The deck's pictures as files to upload, in `deck.media` order. */
export function deckImages(deck: Deck): File[] {
  return deck.media.map((m, i) => {
    const bytes = Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0))
    const ext = m.type.split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg') ?? 'png'
    return new File([bytes], `slide-image-${i + 1}.${ext}`, { type: m.type })
  })
}
