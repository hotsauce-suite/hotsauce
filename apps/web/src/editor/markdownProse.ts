// Extracts checkable prose segments from a Markdown document while preserving exact 1-to-1
// UTF-16 document offsets. Skips YAML frontmatter, fenced code blocks (including tasks/mermaid,
// indented inside lists, or inside blockquotes), table separator rows, inline code, wikilinks,
// image embeds, link URLs, HTML tags, and inline LaTeX math while leaving visible link text and
// HTML-wrapped prose checkable.

import { parser } from '@lezer/markdown'
import type { ProofSegment } from '../lib/proof/proofWasm'

const HR_RE = /^\s{0,3}(?:[-*_]\s*){3,}$/
const TABLE_SEP_RE = /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/
const HEADING_RE = /^(\s{0,3}#{1,6}\s+)/
const BLOCKQUOTE_RE = /^(\s{0,3}(?:>\s?)+)/
const LIST_RE = /^(\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+))/

type Mask = [number, number]

// Use the editor's Markdown grammar for nested syntax. A list can open a fence
// on the same line as its marker, and links can contain inline code in the label.
// Collect just the outermost non-prose spans, in document order.
const NON_PROSE = new Set([
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'Image',
  'HTMLTag',
  'Autolink',
  'LinkMark',
  'LinkTitle',
  'LinkLabel',
  'LinkReference',
  'URL',
])

function syntaxMasks(doc: string, start: number): Mask[] {
  const ranges: Mask[] = []
  parser.parse(doc.slice(start)).iterate({
    enter(node) {
      if (!NON_PROSE.has(node.name)) return
      ranges.push([start + node.from, start + node.to])
      return false
    },
  })
  return ranges
}

// Bare URLs and email addresses, wikilinks, inline math, and tags inside HTML blocks.
// Only start testing for an email once per token. Starting at every character of a
// long token (including base64) made this scan quadratic.
const EXTRA_MASKS = [
  /\[\[[^[\]\n]+\]\]/g,
  /<\/?[A-Za-z][^<>\n]*>/g,
  /https?:\/\/[^\s)<>]+|www\.[^\s)<>]+|(?<![\w.+-])[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g,
  /(?<!\\)\$(?!\s)(?:[^$\n]*?[^\s$\\])\$(?!\d)/g,
]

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

  const masks = syntaxMasks(doc, pos)
  let next = 0

  for (; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx] ?? ''
    const lineStart = pos
    pos += rawLine.length + 1

    const trimmed = rawLine.trim()
    if (!trimmed || HR_RE.test(rawLine) || TABLE_SEP_RE.test(trimmed)) continue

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

    const offset = lineStart + lead
    const end = offset + prose.length
    while (next < masks.length && (masks[next]?.[1] ?? 0) <= offset) next++
    const maskedRanges: Mask[] = []
    for (let i = next; i < masks.length; i++) {
      const span = masks[i]
      if (!span || span[0] >= end) break
      maskedRanges.push([Math.max(0, span[0] - offset), Math.min(end, span[1]) - offset])
    }
    const syntaxCount = maskedRanges.length
    if (maskedRanges[0]?.[0] === 0 && maskedRanges[0][1] === prose.length) continue

    // Don't let a URL or tag starting inside code hide prose after the closing backtick.
    // Both the syntax spans and matches arrive in order, so each pass is linear.
    for (const pattern of EXTRA_MASKS) {
      let cursor = 0
      for (const m of prose.matchAll(pattern)) {
        while (cursor < syntaxCount && (maskedRanges[cursor]?.[1] ?? 0) <= m.index) cursor++
        if (cursor < syntaxCount && (maskedRanges[cursor]?.[0] ?? 0) <= m.index) continue
        maskedRanges.push([m.index, m.index + m[0].length])
      }
    }

    // Replace syntax with spaces so UTF-16 offsets remain exact, including around emoji.
    let text = prose
    if (maskedRanges.length) {
      const units = prose.split('')
      for (const [from, to] of maskedRanges) units.fill(' ', from, to)
      text = units.join('')
      if (!text.trim()) continue
    }
    segments.push({
      text,
      offset,
      listItem,
      ...(maskedRanges.length > 0 ? { maskedRanges } : {}),
    })
  }

  return segments
}
