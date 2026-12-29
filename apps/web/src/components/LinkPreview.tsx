import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { type LinkedPage, type LinkRef, mentionsApi } from '../api/mentions'
import { itemKindLabel } from '../lib/fileLinks'
import type { LinkOpener } from './WikiText'

const ReadingView = lazy(() => import('./ReadingView'))

/** Where the link is on screen. */
export interface LinkPlace {
  left: number
  top: number
  bottom: number
}

const GAP = 6
const noImages = () => Promise.reject(new Error('A preview shows no images'))

/**
 * The start of what a link opens, beside the link while the pointer rests on it
 * (docs/PLAN-double-bracket-links.md). Nothing for a link the member can't open.
 */
export function LinkPreview({
  link,
  place,
  linksOn,
  space,
  onKeep,
  onLeave,
  onClose,
}: {
  link: LinkRef
  place: LinkPlace
  /** The links written on the page shown, which mean what they mean there. */
  linksOn: (page: LinkedPage['item']) => LinkOpener
  /** The space of the page the link is on. */
  space: string
  onKeep: () => void
  onLeave: () => void
  onClose: () => void
}) {
  const [page, setPage] = useState<LinkedPage | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)

  useEffect(() => {
    let live = true
    mentionsApi.page(space, link).then(
      (found) => live && setPage(found),
      // It is an extra: a link still opens without it.
      () => {},
    )
    return () => {
      live = false
    }
  }, [space, link])

  // Again as the text arrives and the card grows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `page` is what gives it a size.
  useLayoutEffect(() => {
    const el = card.current
    if (!el) return
    const settle = () => {
      const { width, height } = el.getBoundingClientRect()
      const under = place.bottom + GAP
      const above = place.top - GAP - height
      setAt({
        left: Math.max(8, Math.min(place.left, window.innerWidth - width - 8)),
        top: under + height > window.innerHeight - 8 && above >= 8 ? above : under,
      })
    }
    settle()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(settle)
    watch.observe(el)
    return () => watch.disconnect()
  }, [page, place])

  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const away = (event: Event) => {
      if (!(event.target instanceof Node && card.current?.contains(event.target))) close.current()
    }
    const key = () => close.current()
    document.addEventListener('scroll', away, true)
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('scroll', away, true)
      document.removeEventListener('pointerdown', away, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [])

  const links = useMemo(() => (page ? linksOn(page.item) : null), [page, linksOn])
  if (!page || !links) return null
  const text = page.excerpt.replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  // The title is already at the top of the card.
  const body = link.heading ? text : text.replace(/^#\s+[^\n]*\n*/, '')
  return createPortal(
    <div
      ref={card}
      data-testid="link-preview"
      onPointerEnter={onKeep}
      onPointerLeave={onLeave}
      style={at ?? { left: place.left, top: place.bottom + GAP, visibility: 'hidden' }}
      className="fixed z-[60] max-h-72 w-88 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-ash bg-paper-raised px-4 py-3 shadow-float"
    >
      <p className="font-medium break-words text-ink">{page.item.title}</p>
      <p className="text-xs text-ink-faint">{itemKindLabel(page.item)}</p>
      {body.trim() ? (
        <Suspense fallback={null}>
          <ReadingView
            markdown={`\n${body}`}
            space={page.item.space}
            path={page.item.path}
            resolveImage={noImages}
            // Not `previewLink`: a preview has none of its own.
            links={{ wikiLinks: links.wikiLinks, openWikiLink: links.openWikiLink }}
            embedded
            className="link-preview"
          />
        </Suspense>
      ) : null}
    </div>,
    document.body,
  )
}
