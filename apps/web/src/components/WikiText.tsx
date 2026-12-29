// Double-bracket links outside the editor (docs/PLAN-double-bracket-links.md): one link, and a
// line of plain text with its links in it.

import { extractWikiLinks, wikiLinkText } from '@hotsauce/format'
import {
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useSyncExternalStore,
} from 'react'
import type { LinkRef } from '../api/mentions'
import type { PageWikiLinks } from '../hooks/useWikiLinks'
import { linkUrl } from '../lib/fileLinks'
import { refOfLink } from '../lib/wikiLinks'

export type LinkOpener = Pick<PageWikiLinks, 'wikiLinks' | 'openWikiLink'> &
  Partial<Pick<PageWikiLinks, 'previewLink' | 'linksOn'>>

/** A double-bracket link: opens what it names, faded while that has no page. */
export function WikiAnchor({
  link,
  links: { wikiLinks, openWikiLink, previewLink },
  children,
}: {
  link: LinkRef
  links: LinkOpener
  children: ReactNode
}) {
  const answer = useSyncExternalStore(
    useCallback((listener) => wikiLinks.subscribe(listener), [wikiLinks]),
    // A heading on the same page has nothing to ask about.
    () => (link.target === '' ? null : wikiLinks.get(link)),
  )
  const props = {
    // Drawn over a text box, only its links take clicks.
    style: { pointerEvents: 'auto' as const },
    onClick: (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      openWikiLink(link, { newTab: event.metaKey || event.ctrlKey })
    },
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'mouse') previewLink?.(link, event.currentTarget)
    },
    onPointerLeave: () => previewLink?.(null),
  }
  if (answer?.status === 'found') {
    return (
      <a href={linkUrl(answer.item, link.heading)} className="cm-lp-link" {...props}>
        {children}
      </a>
    )
  }
  const missing = answer?.status === 'none' || answer?.status === 'hidden'
  return (
    <button
      type="button"
      className={missing ? 'cm-lp-link cm-lp-link-missing' : 'cm-lp-link'}
      {...props}
    >
      {children}
    </button>
  )
}

/** Where in the text a place in its drawn words is; inside a link's words, just after the link. */
export function placeInText(text: string, drawn: number): number {
  let cursor = 0
  let shown = 0
  for (const link of extractWikiLinks(text, 0)) {
    const starts = shown + (link.from - cursor)
    if (drawn <= starts) break
    shown = starts + wikiLinkText(link).length
    cursor = link.to
    if (drawn <= shown) return cursor
  }
  return Math.min(text.length, cursor + (drawn - shown))
}

/**
 * Text with its links drawn as links and everything else as `plain` makes it (`at` is where the
 * piece starts in the text).
 */
export function wikiPieces(
  text: string,
  links: LinkOpener,
  plain: (piece: string, at: number) => ReactNode = (piece) => piece,
): ReactNode[] {
  const out: ReactNode[] = []
  let cursor = 0
  for (const link of extractWikiLinks(text, 0)) {
    if (link.from > cursor) out.push(plain(text.slice(cursor, link.from), cursor))
    out.push(
      <WikiAnchor key={`wiki-${link.from}`} link={refOfLink(link)} links={links}>
        {wikiLinkText(link)}
      </WikiAnchor>,
    )
    cursor = link.to
  }
  if (cursor < text.length) out.push(plain(text.slice(cursor), cursor))
  return out
}
