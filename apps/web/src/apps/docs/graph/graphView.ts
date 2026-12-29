// What the graph shows of all the pages and links (docs/PLAN-double-bracket-links.md, R23, R24).
// Pure: the drawing is in GraphCanvas.

import type { GraphNode, LinkGraph } from '@hotsauce/format'

/** The groups the dots are coloured and picked by, with their color's name in tokens.css. */
export const GROUPS = [
  { id: 'docs', label: 'Docs', color: '--tone-make' },
  { id: 'meetings', label: 'Meetings', color: '--tone-talk' },
  { id: 'people', label: 'People', color: '--ember' },
  { id: 'tasks', label: 'Tasks', color: '--tone-organize' },
  { id: 'notes', label: 'Notes', color: '--tone-day' },
  { id: 'other', label: 'Everything else', color: '--ink-faint' },
] as const

export type GroupId = (typeof GROUPS)[number]['id']

const GROUP_OF: Record<string, GroupId> = {
  docs: 'docs',
  meeting: 'meetings',
  transcript: 'meetings',
  person: 'people',
  task: 'tasks',
  note: 'notes',
}

export const groupOf = (kind: string): GroupId => GROUP_OF[kind] ?? 'other'

export const nodeKey = (item: { space: string; path: string }) => `${item.space}:${item.path}`

export interface GraphChoices {
  /** A space's name, or '' for all of them. */
  space: string
  /** Groups left out. */
  without: ReadonlySet<GroupId>
  words: string
  /** Pages with no links are shown too. */
  alone: boolean
  /** Only what is within `steps` links of this page (its `nodeKey`). */
  around: string | null
  steps: number
}

export interface GraphView {
  nodes: GraphNode[]
  /** Two places in `nodes`. */
  lines: Array<[number, number]>
}

export function graphView(graph: LinkGraph, choices: GraphChoices): GraphView {
  const { space, without, alone, around, steps } = choices
  const words = choices.words.toLowerCase().split(/\s+/).filter(Boolean)
  const all = graph.nodes
  const reached =
    around === null
      ? null
      : within(graph, around, steps, (node) => !without.has(groupOf(node.kind)))

  const wanted = all.map((node, i) => {
    if (reached && !reached.has(i)) return false
    // The page it is all about stays, whatever else is left out.
    if (nodeKey(node) === around) return true
    if (without.has(groupOf(node.kind))) return false
    // People and clips are in no space: they stay while something shown links to them (below).
    if (space && node.space && node.space !== space) return false
    const title = node.title.toLowerCase()
    return words.every((word) => title.includes(word))
  })
  const joined = new Set<number>()
  for (const [a, b] of graph.lines) {
    if (!wanted[a] || !wanted[b]) continue
    if (space && !all[a]?.space && !all[b]?.space) continue
    joined.add(a).add(b)
  }
  const place = new Map<number, number>()
  const nodes: GraphNode[] = []
  all.forEach((node, i) => {
    if (!wanted[i]) return
    const kept = joined.has(i) || nodeKey(node) === around || (alone && (!space || node.space))
    if (!kept) return
    place.set(i, nodes.length)
    nodes.push(node)
  })
  const lines = graph.lines.flatMap(([a, b]): Array<[number, number]> => {
    const from = place.get(a)
    const to = place.get(b)
    return from === undefined || to === undefined ? [] : [[from, to]]
  })
  return { nodes, lines }
}

/** The places in `graph.nodes` within `steps` links of a page. */
function within(
  graph: LinkGraph,
  around: string,
  steps: number,
  shown: (node: GraphNode) => boolean,
): Set<number> {
  const start = graph.nodes.findIndex((node) => nodeKey(node) === around)
  if (start === -1) return new Set()
  const near = neighbours(graph.nodes.length, graph.lines)
  const reached = new Set([start])
  let edge = [start]
  for (let step = 0; step < steps; step++) {
    const next: number[] = []
    for (const at of edge) {
      for (const other of near[at] ?? []) {
        const node = graph.nodes[other]
        // Nothing is reached through a page that is left out.
        if (reached.has(other) || !node || !shown(node)) continue
        reached.add(other)
        next.push(other)
      }
    }
    edge = next
  }
  return reached
}

export function neighbours(count: number, lines: Array<[number, number]>): Set<number>[] {
  const near = Array.from({ length: count }, () => new Set<number>())
  for (const [a, b] of lines) {
    near[a]?.add(b)
    near[b]?.add(a)
  }
  return near
}

/** A dot's size on the screen at zoom 1: better joined pages are bigger. */
export const dotSize = (links: number) => 4 + Math.min(12, Math.sqrt(links) * 1.8)
