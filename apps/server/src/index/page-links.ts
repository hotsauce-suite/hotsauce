import {
  extractLinks,
  extractWikiLinks,
  linkKeys,
  linkPathKey,
  resolveRelative,
} from '@hotsauce/format'
import type { FileKind } from './extract.js'

/** Pages people write in: their links count, and their words can mention other pages. */
export const LINKING_KINDS: readonly FileKind[] = ['docs', 'meeting', 'task', 'note', 'person']

/** What a double-bracket link can open. Signing envelopes and tracked decks are left out. */
export const LINKABLE_KINDS: readonly FileKind[] = [
  'docs',
  'meeting',
  'task',
  'note',
  'board',
  'table',
  'file',
  'link',
  'page',
  'form',
  'checkin',
]

/** One link in a page's body, as the index keeps it. */
export interface PageLink {
  /** An ordinary `[text](path.md)` link, whose `target` is a path in the page's own space. */
  relative: boolean
  target: string
  label: string | null
  /** Where it is in the body. */
  from: number
  to: number
  keyTarget: string
  keySlug: string | null
  keyLabel: string | null
}

export function pageLinks(kind: FileKind, path: string, body: string): PageLink[] {
  if (!LINKING_KINDS.includes(kind)) return []
  const wiki = extractWikiLinks(body, 0)
    .filter((l) => l.target !== '')
    .map((l): PageLink => {
      const keys = linkKeys(l.target, l.text)
      return {
        relative: false,
        target: l.target,
        label: l.text,
        from: l.from,
        to: l.to,
        keyTarget: keys.target,
        keySlug: keys.slug,
        keyLabel: keys.text,
      }
    })
  const ordinary = extractLinks(body).flatMap((l): PageLink[] => {
    if (l.kind !== 'relative' || l.href.startsWith('#')) return []
    const target = resolveRelative(path, l.href)
    if (!/\.md$/i.test(target)) return []
    return [
      {
        relative: true,
        target,
        label: l.text || null,
        from: l.from,
        to: l.to,
        keyTarget: relativeKey(target),
        keySlug: null,
        keyLabel: null,
      },
    ]
  })
  return [...wiki, ...ordinary].sort((a, b) => a.from - b.from)
}

/** A real path (nothing in it is an escape), as `linkPathKey` makes paths comparable. */
export function relativeKey(path: string): string {
  return linkPathKey(path.replaceAll('%', '%25'))
}
