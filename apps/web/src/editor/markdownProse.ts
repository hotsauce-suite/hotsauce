// Extracts checkable prose segments from a Markdown document while preserving exact 1-to-1
// UTF-16 document offsets. Skips YAML frontmatter, fenced code blocks (including tasks/mermaid,
// indented inside lists, or inside blockquotes), table separator rows, inline code, wikilinks,
// image embeds, link URLs, HTML tags, and inline LaTeX math while leaving visible link text and
// HTML-wrapped prose checkable.

import type { ProofSegment } from '../lib/proof/proofWasm'

const FENCE_RE = /^(\s*(?:>\s?)*)\s*(`{3,}|~{3,})(.*)$/
const HR_RE = /^\s{0,3}(?:[-*_]\s*){3,}$/
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/
const HEADING_RE = /^(\s{0,3}#{1,6}\s+)/
const BLOCKQUOTE_RE = /^(\s{0,3}(?:>\s?)+)/
const LIST_RE = /^(\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+))/

/** Masks `[start, end)` in `units` with spaces (preserving exact UTF-16 length) and records the range. */
function maskSpan(
  units: string[],
  masked: Array<[number, number]>,
  start: number,
  end: number,
): void {
  if (end <= start) return
  for (let i = start; i < end; i++) units[i] = ' '
  masked.push([start, end])
}

/**
 * Masks inline Markdown syntax inside a single prose line while keeping exact UTF-16 length.
 * Uses spaces (not digits) so words touching `[text](url)` or `<b>word</b>` are never glued to
 * digits; Rust's `touches_masked` suppresses whitespace/adjacent grammar noise on `maskedRanges`.
 */
function maskInlineMarkdown(line: string): { text: string; maskedRanges: Array<[number, number]> } {
  const units: string[] = new Array(line.length)
  for (let i = 0; i < line.length; i++) units[i] = line[i] ?? ''
  const masked: Array<[number, number]> = []

  // 1. Inline code spans (`code` or ``code``)
  let i = 0
  while (i < line.length) {
    if (line[i] === '`') {
      let ticks = 1
      while (i + ticks < line.length && line[i + ticks] === '`') ticks++
      const delim = '`'.repeat(ticks)
      const close = line.indexOf(delim, i + ticks)
      if (close !== -1) {
        maskSpan(units, masked, i, close + ticks)
        i = close + ticks
        continue
      }
      i += ticks
      continue
    }
    i++
  }

  const runOnUnmasked = (re: RegExp, handler: (m: RegExpExecArray) => void) => {
    re.lastIndex = 0
    for (let m = re.exec(line); m !== null; m = re.exec(line)) {
      const start = m.index
      const end = start + m[0].length
      if (masked.some(([ms, me]) => start < me && end > ms)) continue
      handler(m)
    }
  }

  // 2. Images: ![alt](url) -> mask entire image syntax
  runOnUnmasked(/!\[[^\]]*\]\([^)\n]+\)/g, (m) => {
    maskSpan(units, masked, m.index, m.index + m[0].length)
  })

  // 3. Wikilinks: [[target]] or [[target|label]] -> mask entire wikilink
  runOnUnmasked(/\[\[[^\]\n]+\]\]/g, (m) => {
    maskSpan(units, masked, m.index, m.index + m[0].length)
  })

  // 4. Markdown links: [label](url) -> keep `label` checkable, mask `[` and `](url)`
  runOnUnmasked(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (m) => {
    const label = m[1] ?? ''
    const start = m.index
    maskSpan(units, masked, start, start + 1)
    maskSpan(units, masked, start + 1 + label.length, start + m[0].length)
  })

  // 5. Autolinks and inline HTML tags: <https://...>, <br>, <span class="...">
  runOnUnmasked(/<\/?[A-Za-z][^>\n]*>|<(?:https?:\/\/|mailto:)[^>\s]+>/g, (m) => {
    maskSpan(units, masked, m.index, m.index + m[0].length)
  })

  // 6. Bare URLs and emails
  runOnUnmasked(/https?:\/\/[^\s)<>]+|www\.[^\s)<>]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, (m) => {
    maskSpan(units, masked, m.index, m.index + m[0].length)
  })

  // 7. Inline LaTeX math ($...$) following Pandoc/KaTeX rules: no whitespace immediately inside
  // delimiters and closing `$` not followed by a digit (avoids swallowing "$5 ... and $10").
  runOnUnmasked(/(?<!\\)\$(?!\s)(?:[^$\n]*?[^\s$\\])\$(?!\d)/g, (m) => {
    maskSpan(units, masked, m.index, m.index + m[0].length)
  })

  return { text: units.join(''), maskedRanges: masked }
}

/**
 * Scans a Markdown document into prose segments ready for `checkProof()`.
 * Every returned segment's `offset` + local UTF-16 index equals the exact CodeMirror document offset.
 */
export function extractMarkdownProse(doc: string): ProofSegment[] {
  const segments: ProofSegment[] = []
  const lines = doc.split('\n')
  let pos = 0
  let lineIdx = 0

  // Skip YAML frontmatter at start of document.
  if (lines.length >= 2 && lines[0]?.trim() === '---') {
    let endIdx = -1
    for (let j = 1; j < lines.length; j++) {
      const trimmed = lines[j]?.trim()
      if (trimmed === '---' || trimmed === '...') {
        endIdx = j
        break
      }
    }
    if (endIdx !== -1) {
      for (let j = 0; j <= endIdx; j++) {
        pos += (lines[j]?.length ?? 0) + 1
      }
      lineIdx = endIdx + 1
    }
  }

  let fenceChar: string | null = null
  let fenceLen = 0

  for (; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx] ?? ''
    const lineStart = pos
    pos += rawLine.length + 1

    const fenceMatch = FENCE_RE.exec(rawLine)
    if (fenceMatch) {
      const marker = fenceMatch[2] ?? ''
      const rest = fenceMatch[3] ?? ''
      if (fenceChar === null) {
        // CommonMark: backtick fence info strings cannot contain backticks (prevents ```inline``` from opening a fence).
        const ch = marker[0] ?? '`'
        if (ch !== '`' || !rest.includes('`')) {
          fenceChar = ch
          fenceLen = marker.length
          continue
        }
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && rest.trim() === '') {
        fenceChar = null
        fenceLen = 0
        continue
      }
    }
    if (fenceChar !== null) continue

    if (!rawLine.trim() || HR_RE.test(rawLine) || TABLE_SEP_RE.test(rawLine)) continue

    let lead = 0
    let listItem = false

    const bq = BLOCKQUOTE_RE.exec(rawLine)
    if (bq?.[1]) {
      lead += bq[1].length
    }

    const restAfterBq = rawLine.slice(lead)
    const heading = HEADING_RE.exec(restAfterBq)
    if (heading?.[1]) {
      lead += heading[1].length
      listItem = true
    } else {
      const list = LIST_RE.exec(restAfterBq)
      if (list?.[1]) {
        lead += list[1].length
        listItem = true
      }
    }

    const prose = rawLine.slice(lead)
    if (!prose.trim()) continue
    if (prose.trimStart().startsWith('|')) {
      listItem = true
    }

    const { text, maskedRanges } = maskInlineMarkdown(prose)
    segments.push({
      text,
      offset: lineStart + lead,
      listItem,
      ...(maskedRanges.length > 0 ? { maskedRanges } : {}),
    })
  }

  return segments
}
