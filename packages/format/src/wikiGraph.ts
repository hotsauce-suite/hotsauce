// The graph of pages and the links between them (docs/PLAN-double-bracket-links.md, R23): one
// reader's items and what their links mean to them. Pure, so the server and the demo agree.

import type { LinkCatalog, LinkItem } from './wikiCatalog.js'

export interface GraphNode {
  space: string
  path: string
  title: string
  kind: string
  /** How many other items it is joined to. */
  links: number
}

export interface LinkGraph {
  nodes: GraphNode[]
  /** Each line once, as two places in `nodes`, whichever way the link points. */
  lines: Array<[number, number]>
  /** Some were left out. */
  more: boolean
}

/** A link and the item it is written in (or under, for a comment). */
export interface GraphLink {
  space: string
  path: string
  /** An ordinary Markdown link: `target` is a path in the same space. */
  relative: boolean
  target: string
  label: string | null
}

/** Shown with no links of their own; anything else would only crowd the pages out. */
const ALONE = ['docs', 'meeting', 'note']
const MAX_NODES = 2000

const keyOf = (item: Pick<LinkItem, 'space' | 'path'>) => `${item.space}\n${item.path}`

export function linkGraph(
  catalog: LinkCatalog,
  links: Iterable<GraphLink>,
  max = MAX_NODES,
): LinkGraph {
  const near = new Map<string, { item: LinkItem; to: Set<string> }>()
  const at = (item: LinkItem) => {
    const key = keyOf(item)
    const had = near.get(key)
    if (had) return had
    const fresh = { item, to: new Set<string>() }
    near.set(key, fresh)
    return fresh
  }
  for (const link of links) {
    const from = catalog.itemAt(link.space, link.path) ?? personOf(catalog, link.path)
    if (!from) continue
    const to = opened(catalog, link)
    if (!to || keyOf(to) === keyOf(from)) continue
    at(from).to.add(keyOf(to))
    at(to).to.add(keyOf(from))
  }
  for (const item of catalog.items()) if (ALONE.includes(item.kind)) at(item)

  // The best joined are kept, then the newest.
  const all = [...near.values()].sort(
    (a, b) => b.to.size - a.to.size || (b.item.date ?? '').localeCompare(a.item.date ?? ''),
  )
  const kept = all.slice(0, max)
  const places = new Map(kept.map(({ item }, i) => [keyOf(item), i]))
  return {
    nodes: kept.map(({ item: { space, path, title, kind }, to }) => ({
      space,
      path,
      title,
      kind,
      links: to.size,
    })),
    lines: kept.flatMap(({ to }, i) =>
      [...to].flatMap((key): Array<[number, number]> => {
        const other = places.get(key)
        return other !== undefined && other > i ? [[i, other]] : []
      }),
    ),
    more: all.length > kept.length,
  }
}

function opened(catalog: LinkCatalog, link: GraphLink): LinkItem | null {
  if (link.relative) return catalog.itemAt(link.space, link.target)
  const found = catalog.resolve(link.target, link.space, link.label)
  return found.status === 'found' ? found.item : null
}

/** What is known about a person is kept in a file, but the person is who it is about. */
const personOf = (catalog: LinkCatalog, path: string) =>
  path.startsWith('people/') ? catalog.itemAt('', path.replace(/\.md$/i, '')) : null
