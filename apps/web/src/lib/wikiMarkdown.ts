// Double-bracket links for a renderer that only knows Markdown: each becomes an ordinary link
// whose address holds what it points at, so the reading view can open it.

import { extractWikiLinks, wikiLinkText } from '@hotsauce/format'
import type { LinkRef } from '../api/mentions'

const PREFIX = '#wiki='

/** `![[page]]` with nothing else on its line, which shows the page there. */
export const EMBED_LINE = /^ {0,3}!\[\[[^[\]\n]+\]\][ \t]*$/

/**
 * `[[docs/q4|the plan]]` as `[the plan](#wiki=…)`, every other byte as it was. With
 * `embeds`, an `![[page]]` alone on a line becomes a picture of that address, in a paragraph alone.
 */
export function wikiToMarkdownLinks(markdown: string, embeds = false): string {
  let out = ''
  let cursor = 0
  for (const link of extractWikiLinks(markdown)) {
    const ref = JSON.stringify([link.target, link.text ?? '', link.heading ?? ''])
    // Encoded further than a URI needs, since a bare `(`, `)` or `'` can end a Markdown address.
    const href = encodeURIComponent(ref).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    )
    const words = wikiLinkText(link).replace(/[!-/:-@[-`{-~]/g, '\\$&')
    const shown = `[${words}](${PREFIX}${href})`
    const line = embeds && link.embed ? lineOf(markdown, link.from) : null
    if (line && EMBED_LINE.test(markdown.slice(line.from, line.to))) {
      out += `${markdown.slice(cursor, line.from)}\n!${shown}\n`
      cursor = line.to
    } else {
      out += `${markdown.slice(cursor, link.from)}${shown}`
      cursor = link.to
    }
  }
  return cursor === 0 ? markdown : out + markdown.slice(cursor)
}

function lineOf(text: string, pos: number): { from: number; to: number } {
  const end = text.indexOf('\n', pos)
  return { from: text.lastIndexOf('\n', pos - 1) + 1, to: end === -1 ? text.length : end }
}

/** The link an address from `wikiToMarkdownLinks` stands for, or null for any other address. */
export function wikiRefOf(href: string): LinkRef | null {
  if (!href.startsWith(PREFIX)) return null
  try {
    const [target, text, heading] = JSON.parse(
      decodeURIComponent(href.slice(PREFIX.length)),
    ) as string[]
    if (target === undefined) return null
    return { target, ...(text ? { text } : {}), ...(heading ? { heading } : {}) }
  } catch {
    return null
  }
}
