// Double-bracket links in the text (docs/PLAN-double-bracket-links.md): `[[target]]`,
// `[[target|text]]`, `[[target#heading]]`. The brackets stay in the file, as in Obsidian.
// What a target names is decided per reader, in wikiCatalog.ts.

import { scanLines } from './blocks.js'
import { findFrontmatter } from './frontmatter.js'
import { skipCodeSpan } from './links.js'

export interface WikiLink {
  /** The whole link, `[[` to `]]` (and the `!` of an embed). */
  from: number
  to: number
  /** What it points at, as written, without `#heading`. Empty for a heading on the same page. */
  target: string
  targetFrom: number
  targetTo: number
  /** After the `#`: a heading, or `^block`. */
  heading: string | null
  /** After the `|`. */
  text: string | null
  textFrom: number
  embed: boolean
}

// No line breaks and no nested brackets. In a table the `|` is escaped, so `\|` separates too.
const LINK = /(!?)\[\[([^[\]\n|]*?)(?:(\\?\|)([^[\]\n]*))?\]\](?!\()/y

/**
 * The link starting at `at` in one line of text, or null. `[[1]](url)` is an ordinary link whose
 * text has brackets.
 */
function linkAt(line: string, at: number, offset: number): WikiLink | null {
  LINK.lastIndex = at
  const m = LINK.exec(line)
  if (!m) return null
  const inner = m[2] ?? ''
  const hash = inner.indexOf('#')
  const rawTarget = hash === -1 ? inner : inner.slice(0, hash)
  const target = rawTarget.trim()
  const heading = hash === -1 ? null : inner.slice(hash + 1).trim() || null
  if (target === '' && heading === null) return null
  const innerFrom = offset + at + (m[1] ?? '').length + 2
  const targetFrom = innerFrom + (rawTarget.length - rawTarget.trimStart().length)
  const text = m[4]?.trim() || null
  return {
    from: offset + at,
    to: offset + at + m[0].length,
    target,
    targetFrom,
    targetTo: targetFrom + target.length,
    heading,
    text,
    textFrom: innerFrom + inner.length + (m[3]?.length ?? 0),
    embed: m[1] === '!',
  }
}

/** The links in one line, code spans left out. `offset` is where the line starts in its file. */
export function wikiLinksInLine(line: string, offset = 0): WikiLink[] {
  const out: WikiLink[] = []
  if (!line.includes('[[')) return out
  let i = 0
  while (i < line.length) {
    const c = line[i]
    if (c === '\\') {
      i += 2
    } else if (c === '`') {
      i = skipCodeSpan(line, i, line.length)
    } else if (c === '[' || c === '!') {
      const link = linkAt(line, i, offset)
      if (link) out.push(link)
      i = link ? link.to - offset : i + 1
    } else {
      i++
    }
  }
  return out
}

/**
 * Every double-bracket link in a file, in order, outside frontmatter, fences and code spans. For
 * text whose frontmatter is already off, pass 0: it can start with a `---` of its own.
 */
export function extractWikiLinks(
  markdown: string,
  bodyFrom = findFrontmatter(markdown)?.bodyFrom ?? 0,
): WikiLink[] {
  if (!markdown.includes('[[')) return []
  return scanLines(markdown, bodyFrom).flatMap((line) =>
    line.code ? [] : wikiLinksInLine(line.text, line.from),
  )
}

/** What a reader sees for a link: its text, else what it points at. */
export function wikiLinkText(link: Pick<WikiLink, 'target' | 'heading' | 'text'>): string {
  if (link.text) return link.text
  const heading = link.heading?.replace(/^\^/, '') ?? null
  const target = decodeTarget(link.target)
  if (heading === null) return target
  return target === '' ? heading : `${target} > ${heading}`
}

/** `[[target]]`, or `[[target|text]]` when they differ. `inTable` escapes the bar. */
export function wikiLinkFor(target: string, text: string, inTable = false): string {
  const shown = text
    .replace(/[[\]|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return shown === '' || shown === target
    ? `[[${target}]]`
    : `[[${target}${inTable ? '\\' : ''}|${shown}]]`
}

/** Characters that would end or split a link are percent-encoded in a path. */
export function encodeTarget(path: string): string {
  return path.replace(
    /^\s|\s$|[%[\]|#^\\]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

export function decodeTarget(target: string): string {
  if (!target.includes('%')) return target
  try {
    return decodeURIComponent(target)
  } catch {
    return target
  }
}

/** Points links somewhere else: `next` gives a link's new target, or null to leave its bytes. */
export function rewriteWikiLinks(
  markdown: string,
  next: (link: WikiLink) => { target: string; text?: string } | null,
): string {
  let out = ''
  let cursor = 0
  for (const link of extractWikiLinks(markdown)) {
    const to = next(link)
    if (!to || (to.target === link.target && to.text === undefined)) continue
    out += markdown.slice(cursor, link.targetFrom) + to.target
    cursor = link.targetTo
    if (to.text !== undefined && link.text === null) {
      const bar = /^\s*(?:>\s*)*\|/.test(lineAt(markdown, link.from)) ? '\\|' : '|'
      out += `${markdown.slice(cursor, link.to - 2)}${bar}${to.text}`
      cursor = link.to - 2
    }
  }
  return cursor === 0 ? markdown : out + markdown.slice(cursor)
}

function lineAt(source: string, pos: number): string {
  const end = source.indexOf('\n', pos)
  return source.slice(source.lastIndexOf('\n', pos - 1) + 1, end === -1 ? source.length : end)
}

/**
 * The text with each link replaced by its words, for a title, a copy, a download or a shared page.
 * A path without words of its own gives only its last part: where a file is kept isn't shared.
 * Takes text whose frontmatter is already off: a body can start with a `---` of its own.
 */
export function plainWikiLinks(markdown: string): string {
  let out = ''
  let cursor = 0
  for (const link of extractWikiLinks(markdown, 0)) {
    const target = link.target.slice(link.target.lastIndexOf('/') + 1)
    out += markdown.slice(cursor, link.from) + wikiLinkText({ ...link, target })
    cursor = link.to
  }
  return cursor === 0 ? markdown : out + markdown.slice(cursor)
}
