// What typing `[[` offers and what picking writes (docs/PLAN-double-bracket-links.md), the same in
// the editor and in plain text boxes. Everything here works on one line of text.

import { headingTarget, type LinkSuggestion, wikiLinkFor } from '@hotsauce/format'

/** Something to offer, with the line that tells it from others of the same name. */
export interface OfferedLink extends LinkSuggestion {
  detail: string
}

/** The link being typed: where it starts, and the part that is being completed. */
export interface TypedLink {
  /** Its `[[`. */
  from: number
  /** Where the words being completed start: the name, or the heading after a `#`. */
  at: number
  query: string
  /** The page whose headings are wanted, as written; null while its name is typed. */
  headingOf: string | null
}

/** The link the cursor is in, up to `caret`; null outside one and in a link's own words. */
export function typedLink(line: string, caret: number): TypedLink | null {
  const match = /\[\[([^[\]\n|#]*)(#[^[\]\n|]*)?$/.exec(line.slice(0, caret))
  if (!match) return null
  const [whole, name = '', heading] = match
  if (heading === undefined) {
    return { from: match.index, at: match.index + 2, query: name, headingOf: null }
  }
  const query = heading.slice(1)
  return {
    from: match.index,
    at: match.index + whole.length - query.length,
    query,
    headingOf: name.trim(),
  }
}

/** One change to the line. */
export interface Edit {
  from: number
  to: number
  insert: string
}

const inTableRow = (before: string) => /^\s*(?:>\s*)*\|/.test(before)

/** What picking `item` changes in the line: the whole link, when it is already closed. */
export function pickItem(
  line: string,
  typed: TypedLink,
  caret: number,
  item: Pick<OfferedLink, 'target' | 'title' | 'alias'>,
): Edit {
  // Its heading and its own words stay.
  const rest = /^[^[\]#|\\]*(#[^[\]|\\]*)?(?:\\?\|([^[\]]*))?\]\]/.exec(line.slice(caret))
  const insert = wikiLinkFor(
    item.target + (rest?.[1]?.trimEnd() ?? ''),
    rest?.[2]?.trim() || (item.alias ?? item.title),
    inTableRow(line.slice(0, typed.from)),
  )
  return { from: typed.from, to: caret + (rest?.[0].length ?? 0), insert }
}

/** What picking a heading changes: the part after the `#`, and the closing brackets. */
export function pickHeading(line: string, typed: TypedLink, caret: number, heading: string): Edit {
  const rest = /^[^[\]|\\]*((?:\\?\|[^[\]]*)?\]\])/.exec(line.slice(caret))
  return {
    from: typed.at,
    to: caret + (rest?.[0].length ?? 0),
    insert: headingTarget(heading) + (rest?.[1] ?? ']]'),
  }
}

/** The headings that hold what was typed, in page order. */
export function matchingHeadings<T extends { text: string }>(headings: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return headings.filter((h) => words.every((w) => h.text.toLowerCase().includes(w))).slice(0, 50)
}
