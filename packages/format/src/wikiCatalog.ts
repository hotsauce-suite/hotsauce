// What double-bracket links point at (docs/PLAN-double-bracket-links.md): the names and paths one
// reader can open, what a link means to them, what to offer while they type, and where a name is
// written without a link. Pure, so the server and the demo give the same answers.

import { atxHeading, scanLines } from './blocks.js'
import { extractLinks, skipCodeSpan } from './links.js'
import { slugify } from './paths.js'
import {
  decodeTarget,
  encodeTarget,
  extractWikiLinks,
  plainWikiLinks,
  rewriteWikiLinks,
} from './wikiLinks.js'

/** Something a link can open. `space` is empty for people and clips, which aren't in one. */
export interface LinkItem {
  space: string
  /** Its file in the space; `people/<email>` or `clips/<id>` for a person or a clip. */
  path: string
  title: string
  kind: string
  aliases?: string[] | undefined
  /** When it happened or last changed, for newest first. */
  date?: string | undefined
}

/** An item to offer while typing, and the target that links to it. */
export interface LinkSuggestion extends LinkItem {
  target: string
  /** The other name it was found by. */
  alias?: string
}

export type LinkResolution =
  /** Exactly one item. */
  | { status: 'found'; item: LinkItem }
  /** Several: the reader chooses. */
  | { status: 'many'; items: LinkItem[] }
  /** A page not written yet. */
  | { status: 'none' }
  /** In a space the reader can't open. */
  | { status: 'hidden' }

const MAX_CHOICES = 20

/** A name as it is compared: case, spacing and accents' encoding don't matter. */
export function linkName(name: string): string {
  return name.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
}

/** A path as it is compared: no leading slash, no `.md`, any case. */
export function linkPathKey(path: string): string {
  return decodeTarget(path.trim())
    .normalize('NFC')
    .replace(/^\.?\/+/, '')
    .replace(/\.md$/i, '')
    .toLowerCase()
}

const stemOf = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')

/** The slug a name would be filed under, or null when it has none of its own. */
export function linkSlug(name: string): string | null {
  const slug = slugify(name)
  return slug === 'untitled' ? null : slug
}

/** One space's items, looked up by path, name or file name. Built once and kept until it changes. */
export class LinkNames {
  readonly items: readonly LinkItem[]
  readonly #paths = new Map<string, LinkItem>()
  readonly #names = new Map<string, LinkItem[]>()
  readonly #stems = new Map<string, LinkItem[]>()

  constructor(items: readonly LinkItem[]) {
    this.items = items
    for (const item of items) {
      this.#paths.set(linkPathKey(encodeTarget(item.path)), item)
      const stem = stemOf(item.path)
      for (const name of new Set([item.title, stem, ...(item.aliases ?? [])].map(linkName))) {
        if (name !== '') push(this.#names, name, item)
      }
      push(this.#stems, stem.toLowerCase(), item)
    }
  }

  /** By a path `linkPathKey` has made comparable. */
  byPath(path: string): LinkItem | null {
    return this.#paths.get(path) ?? null
  }

  byName(name: string): readonly LinkItem[] {
    const exact = this.#names.get(linkName(name))
    if (exact) return exact
    const slug = linkSlug(name)
    return (slug && this.#stems.get(slug)) || []
  }

  byStem(stem: string): readonly LinkItem[] {
    return this.#stems.get(stem.toLowerCase()) ?? []
  }
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const had = map.get(key)
  if (had) had.push(value)
  else map.set(key, [value])
}

export interface CatalogParts {
  /** The spaces the reader can open. */
  spaces: ReadonlyArray<{ name: string; names: LinkNames }>
  /** Names of spaces that exist but aren't theirs. */
  closedSpaces: readonly string[]
  people: LinkNames
  clips: LinkNames
}

/** Everything one reader can link to. */
export class LinkCatalog {
  readonly #parts: CatalogParts
  readonly #spaces: Map<string, LinkNames>
  readonly #closed: Set<string>

  constructor(parts: CatalogParts) {
    this.#parts = parts
    this.#spaces = new Map(parts.spaces.map((s) => [s.name.toLowerCase(), s.names]))
    this.#closed = new Set(parts.closedSpaces.map((s) => s.toLowerCase()))
  }

  /** What a link in a page of `space` means to this reader. `text` is the link's own words. */
  resolve(target: string, space: string, text?: string | null): LinkResolution {
    const wanted = target.trim()
    if (wanted === '') return { status: 'none' }
    return wanted.includes('/')
      ? this.#resolvePath(wanted, space, text ?? null)
      : this.#resolveName(wanted, space)
  }

  #resolvePath(target: string, space: string, text: string | null): LinkResolution {
    const here = this.#spaces.get(space.toLowerCase())
    const path = linkPathKey(target)
    const direct = here?.byPath(path)
    if (direct) return { status: 'found', item: direct }
    const slash = path.indexOf('/')
    const first = path.slice(0, slash)
    if (first === 'people' || first === 'clips') {
      const item = this.#parts[first].byPath(path)
      return item ? { status: 'found', item } : { status: 'none' }
    }
    let scope = here
    const named = this.#spaces.get(first)
    if (named) {
      const there = named.byPath(path.slice(slash + 1))
      if (there) return { status: 'found', item: there }
      scope = named
    } else if (this.#closed.has(first)) {
      return { status: 'hidden' }
    }
    // Written by hand as `Projects/New thing`: the file a click on it makes (`placeFor`).
    const inScope = named ? path.slice(slash + 1) : path
    const made = inScope.split('/').map(slugify).join('/')
    const doc = scope?.byPath(made) ?? scope?.byPath(`docs/${made}`)
    if (doc) return { status: 'found', item: doc }
    // Moved or renamed since the link was written, somewhere its links couldn't be updated.
    const [moved, another] = scope?.byStem(stemOf(path)) ?? []
    if (moved && !another) return { status: 'found', item: moved }
    const byText = text === null ? null : this.#resolveName(text, space)
    return byText?.status === 'found' ? byText : { status: 'none' }
  }

  #resolveName(name: string, space: string): LinkResolution {
    const { people, clips, spaces } = this.#parts
    // People first: a one-to-one named after someone never takes their link.
    const persons = name.includes('@') ? people.byStem(name) : people.byName(name)
    if (persons.length > 0) return answer(persons)
    const here = this.#spaces.get(space.toLowerCase())?.byName(name) ?? []
    if (here.length > 0) return answer(here)
    return answer([
      ...spaces.filter((s) => s.name !== space).flatMap((s) => s.names.byName(name)),
      ...clips.byName(name),
    ])
  }

  /** Everything, people and clips last. */
  *items(): Iterable<LinkItem> {
    for (const { names } of this.#parts.spaces) yield* names.items
    yield* this.#parts.people.items
    yield* this.#parts.clips.items
  }

  /** The person or item at a page's own address, for its mentions. */
  itemAt(space: string, path: string): LinkItem | null {
    const p = linkPathKey(encodeTarget(path))
    const { people, clips } = this.#parts
    return space === ''
      ? (people.byPath(p) ?? clips.byPath(p))
      : (this.#spaces.get(space.toLowerCase())?.byPath(p) ?? null)
  }

  /**
   * The target that links to `item` from a page in `from`: a person's name, a path in the page's
   * own space, or a path that starts with the other space. Null `from` always names the space.
   */
  targetFor(item: LinkItem, from: string | null): string {
    if (item.kind === 'person') {
      const name = item.title
      const plain = !/[[\]|#^/%@]/.test(name)
      if (plain && this.#parts.people.byName(name).length === 1) return name
      return encodeTarget(item.path)
    }
    const path = encodeTarget(item.path.replace(/\.md$/i, ''))
    return item.space === '' || item.space === from ? path : `${item.space}/${path}`
  }

  /** What to offer for `query`: people, then the rest, best match first, then newest. */
  suggest(query: string, from: string | null, limit = MAX_CHOICES): LinkSuggestion[] {
    const q = linkName(query)
    const { people, clips, spaces } = this.#parts
    const rank = (names: LinkNames) => ranked(names.items, q)
    const byRank = (a: Ranked, b: Ranked) =>
      a.score - b.score ||
      Number(b.item.space === from) - Number(a.item.space === from) ||
      (b.item.date ?? '').localeCompare(a.item.date ?? '')
    const persons = rank(people).sort(byRank)
    const rest = [...spaces.flatMap((s) => rank(s.names)), ...rank(clips)].sort(byRank)
    // People lead, but never crowd out everything else.
    const lead = persons.slice(0, q === '' ? 3 : Math.ceil(limit / 2))
    return [...lead, ...rest].slice(0, limit).map(({ item, alias }) => ({
      ...item,
      target: this.targetFor(item, from),
      ...(alias ? { alias } : {}),
    }))
  }
}

/**
 * A page's text for another space: its links to files of `from`, the space it leaves, now name it.
 * Without that they would open the other space's file of the same path, or nothing.
 */
export function nameSpaceInLinks(markdown: string, from: string, names: LinkNames): string {
  return rewriteWikiLinks(markdown, (link) =>
    link.target.includes('/') && names.byPath(linkPathKey(link.target))
      ? { target: `${from}/${link.target.replace(/^\.?\/+/, '')}` }
      : null,
  )
}

/**
 * Points path links at what moved from `from` (a file, or a folder and all under it) to `to`, in a
 * page of the same space. `space` also catches links that name it. Every other byte stays.
 */
export function rewriteWikiPaths(
  markdown: string,
  move: { from: string; to: string },
  space?: string,
): string {
  const isFile = /\.md$/i.test(move.from)
  const key = linkPathKey(encodeTarget(move.from))
  return rewriteWikiLinks(markdown, (link) => {
    if (!link.target.includes('/')) return null
    const path = link.target.trim().replace(/^\.?\/+/, '')
    const prefix =
      space !== undefined && path.toLowerCase().startsWith(`${space.toLowerCase()}/`)
        ? path.slice(0, space.length + 1)
        : ''
    const written = path.slice(prefix.length)
    const target = linkPathKey(written)
    if (isFile) {
      if (target !== key) return null
      return { target: prefix + encodeTarget(move.to.replace(/\.md$/i, '')) }
    }
    if (!target.startsWith(`${key}/`)) return null
    const rest = decodeTarget(written)
      .normalize('NFC')
      .split('/')
      .slice(move.from.split('/').length)
    return { target: `${prefix}${encodeTarget(`${move.to}/${rest.join('/')}`)}` }
  })
}

function answer(items: readonly LinkItem[]): LinkResolution {
  const [first] = items
  if (!first) return { status: 'none' }
  if (items.length === 1) return { status: 'found', item: first }
  const newest = [...items].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
  return { status: 'many', items: newest.slice(0, MAX_CHOICES) }
}

interface Ranked {
  item: LinkItem
  score: number
  alias?: string
}

function ranked(items: readonly LinkItem[], q: string): Ranked[] {
  if (q === '') return items.map((item) => ({ item, score: 0 }))
  const words = q.split(' ')
  const out: Ranked[] = []
  for (const item of items) {
    const own = scoreOf(linkName(item.title), q, words)
    let best: Ranked | null = own === null ? null : { item, score: own }
    for (const alias of item.aliases ?? []) {
      const score = scoreOf(linkName(alias), q, words)
      if (score !== null && (best === null || score < best.score)) best = { item, score, alias }
    }
    if (best) out.push(best)
  }
  return out
}

/** Lower is better; null when it doesn't match. */
function scoreOf(name: string, q: string, words: string[]): number | null {
  if (name === q) return 0
  if (name.startsWith(q)) return 1
  if (name.includes(` ${q}`)) return 2
  if (name.includes(q)) return 3
  return words.every((w) => name.includes(w)) ? 4 : null
}

/** The three ways an indexed link can be looked up from the item it points at. */
export interface LinkKeys {
  target: string
  slug: string | null
  text: string | null
}

export function linkKeys(target: string, text: string | null): LinkKeys {
  const named = !target.includes('/')
  return {
    target: named ? linkName(target) : linkPathKey(target),
    // A path's last part, which still finds a file that moved to another folder.
    slug: linkSlug(named ? target : stemOf(linkPathKey(target))),
    text: text === null ? null : linkName(text),
  }
}

/** Every key a link to `item` could be indexed under. The links found still have to be resolved. */
export function keysOf(item: LinkItem): string[] {
  const path = linkPathKey(encodeTarget(item.path))
  const stem = stemOf(item.path).toLowerCase()
  const slug = linkSlug(stem)
  return [
    ...new Set([
      path,
      ...(item.space === '' ? [] : [`${item.space.toLowerCase()}/${path}`]),
      stem,
      ...(slug ? [slug] : []),
      linkName(item.title),
      ...(item.aliases ?? []).map(linkName),
    ]),
  ].filter((k) => k !== '')
}

/** One place a page is mentioned, ready to show: the words around it, as plain text. */
export interface Excerpt {
  before: string
  match: string
  after: string
}

const EXCERPT_SIDE = 120

/** The sentence around `from`..`to`, on its own line, without Markdown marks. */
export function excerptAround(body: string, from: number, to: number): Excerpt {
  const lineFrom = body.lastIndexOf('\n', from - 1) + 1
  const lineEnd = body.indexOf('\n', to)
  const head = body.slice(lineFrom, from)
  const tail = body.slice(to, lineEnd === -1 ? body.length : lineEnd)
  let before = head.replace(
    /^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|\|)?/,
    '',
  )
  const starts = [...before.matchAll(/[.!?]\s+/g)].at(-1)
  if (starts) before = before.slice(starts.index + starts[0].length)
  const stop = /[.!?](?=\s|$)/.exec(tail)
  let after = stop ? tail.slice(0, stop.index + 1) : tail
  before = plainText(before)
  after = plainText(after).trimEnd()
  if (before.length > EXCERPT_SIDE) before = `…${before.slice(-EXCERPT_SIDE).replace(/^\S*\s/, '')}`
  if (after.length > EXCERPT_SIDE) after = `${after.slice(0, EXCERPT_SIDE).replace(/\s\S*$/, '')}…`
  return { before, match: plainText(body.slice(from, to)), after }
}

function plainText(markdown: string): string {
  return plainWikiLinks(markdown)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\s*\\?\|\s*/g, ' ')
}

/** Shorter names turn up in ordinary sentences too often to be worth offering. */
const MIN_UNLINKED = 3

/**
 * Where `names` are written as whole words a link could take the place of: not in a link, code, a
 * page's title, an HTML tag, or part of an address, an email or a file name.
 */
export function unlinkedMentions(
  body: string,
  names: readonly string[],
): Array<{ from: number; to: number }> {
  const wanted = [...new Set(names.map(linkName))].filter((n) => n.length >= MIN_UNLINKED)
  if (wanted.length === 0) return []
  // Longest first, so "Q4 plan review" isn't taken as "Q4 plan".
  wanted.sort((a, b) => b.length - a.length)
  const words = wanted.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[ \\t]+'))
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.join('|')})(?![\\p{L}\\p{N}_])`, 'giu')
  let taken: Array<{ from: number; to: number }> | null = null
  const out: Array<{ from: number; to: number }> = []
  let next = 0
  for (const m of body.matchAll(pattern)) {
    taken ??= takenRanges(body)
    const from = m.index
    const to = from + m[0].length
    // Both run in order, and ranges don't overlap once merged.
    while ((taken[next]?.to ?? Infinity) <= from) next++
    if ((taken[next]?.from ?? Infinity) < to || inAddress(body, from, to)) continue
    out.push({ from, to })
  }
  return out
}

/** Further than this from a name, what it is part of doesn't matter. */
const MAX_WORD = 300

/** Whether a name is only part of a web address, an email or a path. */
function inAddress(body: string, from: number, to: number): boolean {
  const before =
    /[^\s()<>[\]{}"',;|]*$/.exec(body.slice(Math.max(0, from - MAX_WORD), from))?.[0] ?? ''
  const after = /^[^\s()<>[\]{}"',;|]*/.exec(body.slice(to, to + MAX_WORD))?.[0] ?? ''
  return /[@/\\]|\.[\p{L}\p{N}]|:\/\//u.test(`${before.slice(-MAX_WORD)}x${after}`)
}

const REFERENCE = /^[ \t]*(?:>[ \t]*)*\[[^\]\n]+\]:.*$/gm
const HTML_TAG = /<[a-zA-Z/!][^<>]*>/g

/** Links, code, tags and titles, where a name can't be turned into a link. In order, merged. */
function takenRanges(body: string): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [
    ...extractLinks(body),
    ...extractWikiLinks(body, 0),
  ]
  for (const pattern of [REFERENCE, HTML_TAG]) {
    for (const m of body.matchAll(pattern)) {
      ranges.push({ from: m.index, to: m.index + m[0].length })
    }
  }
  for (const line of scanLines(body)) {
    if (line.code || atxHeading(line.text)?.level === 1) {
      ranges.push({ from: line.from, to: line.to })
      continue
    }
    for (let i = line.text.indexOf('`'); i !== -1 && i < line.text.length; ) {
      const end = skipCodeSpan(line.text, i, line.text.length)
      ranges.push({ from: line.from + i, to: line.from + end })
      i = line.text.indexOf('`', end)
    }
  }
  ranges.sort((a, b) => a.from - b.from)
  const merged: Array<{ from: number; to: number }> = []
  for (const range of ranges) {
    const last = merged.at(-1)
    if (last && range.from < last.to) last.to = Math.max(last.to, range.to)
    else merged.push({ from: range.from, to: range.to })
  }
  return merged
}
