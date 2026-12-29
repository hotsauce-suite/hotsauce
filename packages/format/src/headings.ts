// Headings in a page, for `[[page#Heading]]` (docs/PLAN-double-bracket-links.md). The server, the
// editor and the reading view find the same one.

import { atxHeading, scanLines } from './blocks.js'
import { findFrontmatter } from './frontmatter.js'
import { plainWikiLinks } from './wikiLinks.js'

export interface PageHeading {
  level: number
  /** What a reader sees, without Markdown's marks. */
  text: string
  /** Where its line starts in the text. */
  from: number
  /** Where the text under it starts. */
  next: number
}

/** The words of a heading: emphasis, code marks and links read as their text. */
function headingWords(title: string): string {
  return plainWikiLinks(title)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}])([*_])(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}])/gu, '$2')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .trim()
}

/** Every heading outside frontmatter and code, in order. */
export function pageHeadings(
  markdown: string,
  start = findFrontmatter(markdown)?.bodyFrom ?? 0,
): PageHeading[] {
  return scanLines(markdown, start).flatMap((line) => {
    const found = line.code ? null : atxHeading(line.text)
    const text = found ? headingWords(found.title) : ''
    return found && text ? [{ level: found.level, text, from: line.from, next: line.next }] : []
  })
}

/** What is written after the `#` for a heading: the characters that would end the link are out. */
export function headingTarget(text: string): string {
  return text
    .replace(/[[\]|#^\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const keyOf = (text: string) => headingTarget(headingWords(text)).toLowerCase()

/**
 * The heading a link names, ignoring case and spacing; the first when several match. In
 * `Plan#Decisions` the second is looked for under the first.
 */
export function findHeading(headings: readonly PageHeading[], wanted: string): PageHeading | null {
  let from = 0
  let to = headings.length
  let found: PageHeading | null = null
  for (const part of wanted.split('#')) {
    const key = keyOf(part)
    if (key === '') continue
    const at = headings.findIndex((h, i) => i >= from && i < to && keyOf(h.text) === key)
    const heading = headings[at]
    if (!heading) return null
    found = heading
    from = at + 1
    const end = headings.findIndex((h, i) => i > at && i < to && h.level <= heading.level)
    if (end !== -1) to = end
  }
  return found
}

/** The part of a page a link opens at: the section under its heading, or the whole of it. */
export function sectionOf(
  markdown: string,
  wanted: string | null | undefined,
  start = findFrontmatter(markdown)?.bodyFrom ?? 0,
): string {
  const headings = pageHeadings(markdown, start)
  const heading = wanted ? findHeading(headings, wanted) : null
  if (!heading) return markdown.slice(start)
  const end = headings.find((h) => h.from > heading.from && h.level <= heading.level)
  return markdown.slice(heading.from, end?.from ?? markdown.length)
}
