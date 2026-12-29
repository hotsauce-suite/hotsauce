// Double-bracket links for a renderer that only knows Markdown: each becomes an ordinary link
// whose address holds what it points at, so the reading view can open it.

import { extractWikiLinks, wikiLinkText } from '@hotsauce/format'
import type { LinkRef } from '../api/mentions'

const PREFIX = '#wiki='

/** `[[docs/q4|the plan]]` as `[the plan](#wiki=…)`, every other byte as it was. */
export function wikiToMarkdownLinks(markdown: string): string {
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
    out += `${markdown.slice(cursor, link.from)}[${words}](${PREFIX}${href})`
    cursor = link.to
  }
  return cursor === 0 ? markdown : out + markdown.slice(cursor)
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
