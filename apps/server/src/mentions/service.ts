// Double-bracket links for one member (docs/PLAN-double-bracket-links.md): what a link opens, what
// to offer while typing, and which pages mention an item. Everything comes from the index, and
// only from what the member can open.

import {
  commentRefOf,
  type Excerpt,
  excerptAround,
  type GraphLink,
  keysOf,
  LinkCatalog,
  type LinkGraph,
  type LinkItem,
  LinkNames,
  type LinkResolution,
  type LinkSuggestion,
  linkGraph,
  pageHeadings,
  sectionOf,
  taskPath,
  unlinkedMentions,
  wikiLinkFor,
} from '@hotsauce/format'
import { readIfExists, saveFile, writablePath } from '../api/save.js'
import { isTeamOnly, type Principal } from '../auth/index.js'
import type { Clips } from '../clips/index.js'
import { HotsauceError } from '../errors.js'
import type { Author, GitStore } from '../git/index.js'
import {
  extractDoc,
  type FileKind,
  IN_TITLE,
  type Index,
  type PageRow,
  relativeKey,
} from '../index/index.js'
import type { People } from '../people/index.js'
import { type SpaceService, TEAM_SPACE } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'

export interface Mention extends Excerpt {
  /** Where it is in the page's text and exactly what is there, to turn it into a link. */
  at: number
  words: string
  /** The comment it is in, when it is under the page rather than in it. */
  comment?: string
}

/** What a link opens, for the picker's headings and the preview on hover. */
export interface LinkedPage {
  item: LinkItem
  headings: string[]
  /** The start of it, or of the section asked for, as Markdown. Empty when it has no text to show. */
  excerpt: string
  /** There is more of it than `excerpt`. */
  cut: boolean
}

export interface MentionPage {
  space: string
  path: string
  title: string
  kind: FileKind
  date: string
  mentions: Mention[]
  /** Whether an unlinked mention here can be turned into a link in one click. */
  canLink: boolean
}

export interface MentionList {
  linked: MentionPage[]
  unlinked: MentionPage[]
}

export interface MentionsDeps {
  git: GitStore
  index: Index
  spaces: SpaceService
  syncer: Syncer
  people: Pick<People, 'names'>
  clips: Pick<Clips, 'store'>
  now?: () => number
}

/** People and clips are worked out per member, so they are kept this long. */
const KEEP_MS = 30_000
const MAX_KEPT_MEMBERS = 200
const MAX_CLIPS = 500
const MAX_LINKS = 1000
const MAX_PAGES = 100
const MAX_SCANNED = 200
const MAX_PER_PAGE = 20
/** Pages whose editor shows double-bracket links, so linking a mention there helps. */
const CAN_LINK: readonly FileKind[] = ['docs', 'meeting', 'task', 'note']
/** Items whose text is worth a preview; the others show their name and kind. */
const HAS_PREVIEW: readonly string[] = ['docs', 'meeting', 'task', 'note']
const MAX_PREVIEW = 1200
/** A page shown inside another (`![[page]]`). */
const MAX_WHOLE = 40_000
const MAX_GRAPH_LINKS = 50_000
const MAX_HEADINGS = 200

export class Mentions {
  readonly #deps: MentionsDeps
  readonly #now: () => number
  /** Each space's names, until its files change. */
  readonly #names = new Map<string, { count: number; names: LinkNames }>()
  readonly #own = new Map<string, { at: number; people: LinkNames; clips: LinkNames }>()

  constructor(deps: MentionsDeps) {
    this.#deps = deps
    this.#now = deps.now ?? Date.now
  }

  /** What each link in a page of `space` means to this member, in order. */
  async resolve(
    principal: Principal,
    space: string,
    links: ReadonlyArray<{ target: string; text?: string | undefined }>,
  ): Promise<LinkResolution[]> {
    const catalog = await this.#catalog(principal)
    return links.map((l) => catalog.resolve(l.target, space, l.text))
  }

  /** Which of these names open the file at `at`, for a page in its own space. */
  async opens(
    principal: Principal,
    at: { space: string; path: string },
    names: readonly string[],
  ): Promise<Set<string>> {
    const catalog = await this.#catalog(principal)
    return new Set(
      names.filter((name) => {
        const found = catalog.resolve(name, at.space)
        return (
          found.status === 'found' && found.item.space === at.space && found.item.path === at.path
        )
      }),
    )
  }

  /** Items to offer for `[[query`. Null `space`: the page may be saved to either space. */
  async suggest(
    principal: Principal,
    query: string,
    space: string | null,
  ): Promise<LinkSuggestion[]> {
    return (await this.#catalog(principal)).suggest(query, space)
  }

  /** The page one link opens, or null when it opens nothing this member can see. */
  async page(
    principal: Principal,
    space: string,
    link: { target: string; text?: string | undefined; heading?: string | undefined },
    whole = false,
  ): Promise<LinkedPage | null> {
    const found = (await this.#catalog(principal)).resolve(link.target, space, link.text)
    if (found.status !== 'found') return null
    const { item } = found
    const body = HAS_PREVIEW.includes(item.kind)
      ? (this.#deps.index.bodyAt(item.space, item.path)?.body ?? '')
      : ''
    const start = startOf(sectionOf(body, link.heading, 0), whole ? MAX_WHOLE : MAX_PREVIEW)
    return {
      item,
      headings: pageHeadings(body, 0)
        .slice(0, MAX_HEADINGS)
        .map((h) => h.text),
      ...start,
    }
  }

  /** Everything this member can open and the links between it. */
  async graph(principal: Principal): Promise<LinkGraph> {
    const spaces = (await this.#deps.spaces.visibleSpaces(principal)).map((s) => s.name)
    const links: GraphLink[] = []
    const rows = this.#deps.index.allLinks(spaces, MAX_GRAPH_LINKS + 1)
    for (const { kind, relative, target, label, ...page } of rows.slice(0, MAX_GRAPH_LINKS)) {
      const comment = kind === 'comment' ? commentRefOf(page.path) : null
      const on = comment ? this.#commentedItem(comment.item) : page
      if (on) links.push({ space: on.space, path: on.path, relative, target, label })
    }
    const graph = linkGraph(await this.#catalog(principal), links)
    return { ...graph, more: graph.more || rows.length > MAX_GRAPH_LINKS }
  }

  /** The pages that link to an item, and those that only say its name. */
  async list(principal: Principal, at: { space: string; path: string }): Promise<MentionList> {
    const { index } = this.#deps
    const catalog = await this.#catalog(principal)
    const item = catalog.itemAt(at.space, at.path)
    if (!item) return { linked: [], unlinked: [] }
    const spaces = (await this.#deps.spaces.visibleSpaces(principal)).map((s) => s.name)
    const isItself = (page: { space: string; path: string }) =>
      item.kind === 'person'
        ? page.path === `${item.path}.md`
        : page.path === item.path && page.space === item.space

    const linked = new Map<string, MentionPage>()
    for (const row of index.linksTo(keysOf(item), spaces, MAX_LINKS)) {
      if (!pointsAt(catalog, row, item)) continue
      const comment = row.kind === 'comment' ? commentRefOf(row.path) : null
      const on = comment ? this.#commentedItem(comment.item) : row
      if (!on || isItself(on)) continue
      const page = pageFor(linked, on)
      if (page) addMention(page, row.body, row, comment?.id)
    }

    const names = [item.title, ...(item.aliases ?? [])]
    const unlinked = new Map<string, MentionPage>()
    for (const row of index.pagesWith(names, spaces, MAX_SCANNED)) {
      if (isItself(row)) continue
      for (const place of unlinkedMentions(row.body, names)) {
        const page = pageFor(unlinked, row)
        if (!page) break
        addMention(page, row.body, place)
      }
    }
    return { linked: [...linked.values()], unlinked: [...unlinked.values()] }
  }

  /** Turns one unlinked mention into a link, keeping its words and every other byte. */
  async link(
    principal: Principal,
    args: {
      item: { space: string; path: string }
      page: { space: string; path: string }
      at: number
      words: string
    },
    author: Author,
    via?: string | undefined,
  ): Promise<void> {
    const { git, spaces, syncer } = this.#deps
    const { page } = args
    const path = writablePath(page.path)
    if (!spaces.canAccess(principal, page.space)) {
      throw new HotsauceError('not_found', 'That page is gone')
    }
    const catalog = await this.#catalog(principal)
    const item = catalog.itemAt(args.item.space, args.item.path)
    const file = await readIfExists(git, page.space, path)
    if (!item || !file) throw new HotsauceError('not_found', 'That page is gone')
    const doc = extractDoc(path, file.content)
    if (!CAN_LINK.includes(doc.kind)) {
      throw new HotsauceError('bad_request', 'Links can’t be added to that page')
    }
    const place = unlinkedMentions(doc.body, [item.title, ...(item.aliases ?? [])]).find(
      (m) => m.from === args.at && doc.body.slice(m.from, m.to) === args.words,
    )
    if (!place) throw new HotsauceError('conflict', 'That page has changed. Try again.')
    const start = file.content.length - doc.body.length
    const lineFrom = doc.body.lastIndexOf('\n', place.from - 1) + 1
    const inTable = /^\s*(?:>\s*)*\|/.test(doc.body.slice(lineFrom, place.from))
    const link = wikiLinkFor(catalog.targetFor(item, page.space), args.words, inTable)
    const result = await saveFile(
      { git, syncer },
      {
        space: page.space,
        path,
        content:
          file.content.slice(0, start + place.from) + link + file.content.slice(start + place.to),
        author,
        baseBlobOid: file.blobOid,
        via,
      },
    )
    if (result.status === 'conflict') {
      throw new HotsauceError('conflict', 'That page has changed. Try again.')
    }
  }

  /** The item a comment is under; null when it has gone. */
  #commentedItem(id: string): Omit<PageRow, 'body'> | null {
    const { index } = this.#deps
    const file = index.getFile(TEAM_SPACE, taskPath(id)) ?? index.fileById(TEAM_SPACE, id)
    if (!file) return null
    const { space, path, title, kind, mtime } = file
    return { space, path, title, kind, date: mtime }
  }

  async #catalog(principal: Principal): Promise<LinkCatalog> {
    const { index, spaces } = this.#deps
    const [visible, own] = await Promise.all([
      spaces.visibleSpaces(principal),
      this.#ownNames(principal),
    ])
    const open = new Set(visible.map((s) => s.name))
    return new LinkCatalog({
      spaces: visible.map((s) => ({ name: s.name, names: this.#spaceNames(s.name) })),
      closedSpaces: index
        .listSpaces()
        .map((s) => s.name)
        .filter((name) => !open.has(name)),
      people: own.people,
      clips: own.clips,
    })
  }

  #spaceNames(space: string): LinkNames {
    const { index } = this.#deps
    const count = index.changeCount(space)
    const kept = this.#names.get(space)
    if (kept?.count === count) return kept.names
    const names = new LinkNames(index.linkables(space))
    this.#names.set(space, { count, names })
    return names
  }

  async #ownNames(principal: Principal): Promise<{ people: LinkNames; clips: LinkNames }> {
    const teamOnly = isTeamOnly(principal)
    const key = `${teamOnly ? 'team' : 'member'}:${principal.userId}`
    const kept = this.#own.get(key)
    if (kept && this.#now() - kept.at < KEEP_MS) return kept
    const people = await this.#deps.people.names(principal)
    const clips = this.#deps.clips.store.list({
      userId: teamOnly ? '' : principal.userId,
      scope: 'team',
      limit: MAX_CLIPS,
    })
    const item = (kind: string, path: string, title: string, date: string | null): LinkItem => ({
      space: '',
      path,
      title,
      kind,
      ...(date ? { date } : {}),
    })
    const persons = people.map((p) => item('person', `people/${p.email}`, p.name, p.last))
    // People leaves the member out of their own list, but a teammate's link to them is no dead end.
    const self = principal.email.toLowerCase()
    if (!teamOnly && principal.name && !people.some((p) => p.email === self)) {
      persons.push(item('person', `people/${self}`, principal.name, null))
    }
    const fresh = {
      at: this.#now(),
      people: new LinkNames(persons),
      clips: new LinkNames(clips.map((c) => item('clip', `clips/${c.id}`, c.title, c.createdAt))),
    }
    if (this.#own.size >= MAX_KEPT_MEMBERS) this.#own.clear()
    this.#own.set(key, fresh)
    return fresh
  }
}

function pointsAt(
  catalog: LinkCatalog,
  link: { space: string; relative: boolean; target: string; label: string | null },
  item: LinkItem,
): boolean {
  if (link.relative) {
    return link.space === item.space && relativeKey(link.target) === relativeKey(item.path)
  }
  const found = catalog.resolve(link.target, link.space, link.label)
  return (
    found.status === 'found' && found.item.space === item.space && found.item.path === item.path
  )
}

function pageFor(pages: Map<string, MentionPage>, row: Omit<PageRow, 'body'>): MentionPage | null {
  const key = `${row.space}\n${row.path}`
  const had = pages.get(key)
  if (had) return had
  if (pages.size >= MAX_PAGES) return null
  const { space, path, title, kind, date } = row
  const page = { space, path, title, kind, date, mentions: [], canLink: CAN_LINK.includes(kind) }
  pages.set(key, page)
  return page
}

function addMention(
  page: MentionPage,
  body: string,
  { from, to }: { from: number; to: number },
  comment?: string,
): void {
  if (page.mentions.length >= MAX_PER_PAGE) return
  if (from === IN_TITLE) {
    if (page.mentions.some((m) => m.at === IN_TITLE)) return
    page.mentions.push({ at: from, words: '', before: '', match: page.title, after: '' })
    return
  }
  page.mentions.push({
    at: from,
    words: body.slice(from, to),
    ...(comment ? { comment } : {}),
    ...excerptAround(body, from, to),
  })
}

/** The first lines of a text, whole lines when it can. */
function startOf(text: string, max: number): Pick<LinkedPage, 'excerpt' | 'cut'> {
  const all = text.trim()
  if (all.length <= max) return { excerpt: all, cut: false }
  const cut = all.slice(0, max)
  const line = cut.lastIndexOf('\n')
  return { excerpt: `${cut.slice(0, line > max / 2 ? line : max).trimEnd()}…`, cut: true }
}
