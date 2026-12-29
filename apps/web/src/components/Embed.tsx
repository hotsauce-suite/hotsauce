import { wikiLinkText } from '@hotsauce/format'
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { type LinkedPage, type LinkRef, mentionsApi } from '../api/mentions'
import { hotsauceSocket } from '../api/ws'
import { ImageUrls } from '../lib/assets'
import { itemKindLabel } from '../lib/fileLinks'
import type { WikiLinks } from '../lib/wikiLinks'
import { type LinkOpener, WikiAnchor } from './WikiText'

const ReadingView = lazy(() => import('./ReadingView'))

/**
 * What each embed on a page showed last. The editor drops one that is scrolled away, and it must
 * come back at the size it was, offline too.
 */
const lastShown = new WeakMap<WikiLinks, Map<string, LinkedPage>>()

/** Pages inside pages inside pages: further in, a link will do. */
const MAX_DEPTH = 3

/** A page as the ones around an embed are remembered, so none shows inside itself. */
export const embedKey = (item: { space: string; path: string }) => `${item.space}\n${item.path}`

/**
 * `![[page]]` alone on a line: the page's text, where it stands (docs/PLAN-double-bracket-links.md
 * R20). What can't be shown is the link it would otherwise be.
 */
export function Embed({
  link,
  space,
  links,
  within,
  personalSpace,
}: {
  link: LinkRef
  /** The space of the page the embed is written on. */
  space: string
  links: LinkOpener
  /** `embedKey` of the pages it is already inside, the outermost first. */
  within: readonly string[]
  personalSpace?: string | null | undefined
}) {
  const { target, text, heading } = link
  const shownKey = [space, target, text ?? '', heading ?? ''].join('\n')
  const { wikiLinks } = links
  const [page, setPage] = useState<LinkedPage | null | undefined>(() =>
    lastShown.get(wikiLinks)?.get(shownKey),
  )
  const [edits, setEdits] = useState(0)
  const canShow = target !== '' && within.length <= MAX_DEPTH

  // biome-ignore lint/correctness/useExhaustiveDependencies: `edits` asks for another read.
  useEffect(() => {
    if (!canShow) return
    let live = true
    const load = () => {
      if (document.visibilityState === 'hidden') return
      mentionsApi.page(space, { target, text, heading }, true).then(
        (found) => {
          if (!live) return
          setPage(found)
          const shown = lastShown.get(wikiLinks) ?? new Map<string, LinkedPage>()
          lastShown.set(wikiLinks, shown)
          if (found) shown.set(shownKey, found)
          else shown.delete(shownKey)
        },
        // Offline: what was shown stays.
        () => live && setPage((had) => had ?? null),
      )
    }
    load()
    // Back on the page, or on the network.
    document.addEventListener('visibilitychange', load)
    window.addEventListener('online', load)
    const offReconnect = hotsauceSocket.onReconnect(load)
    return () => {
      live = false
      document.removeEventListener('visibilitychange', load)
      window.removeEventListener('online', load)
      offReconnect()
    }
  }, [canShow, space, target, text, heading, wikiLinks, shownKey, edits])

  const item = page?.item
  const itemSpace = item?.space
  const itemPath = item?.path
  // Someone saved the page it shows.
  useEffect(
    () =>
      hotsauceSocket.onChanged((event) => {
        if (event.space !== itemSpace || !itemPath) return
        if (event.paths.includes(itemPath)) setEdits((n) => n + 1)
      }),
    [itemSpace, itemPath],
  )
  const images = useMemo(
    () =>
      itemSpace !== undefined && itemPath !== undefined ? new ImageUrls(itemSpace, itemPath) : null,
    [itemSpace, itemPath],
  )
  useEffect(() => () => images?.release(), [images])
  // The same one each time: a new one would start everything inside over.
  const resolveImage = useCallback(
    (src: string) => (images ? images.resolve(src) : Promise.reject(new Error('No page'))),
    [images],
  )
  const { linksOn } = links
  // biome-ignore lint/correctness/useExhaustiveDependencies: one per page shown, not per answer.
  const inner = useMemo(() => (item ? linksOn?.(item) : undefined), [itemSpace, itemPath, linksOn])

  if (canShow && page === undefined) {
    return <div className="embed embed-loading" data-testid="embed-loading" aria-hidden="true" />
  }
  if (!page || !images || !inner || within.includes(embedKey(page.item))) {
    return (
      <p>
        <WikiAnchor link={link} links={links}>
          {wikiLinkText({ target, text: text ?? null, heading: heading ?? null })}
        </WikiAnchor>
      </p>
    )
  }
  // Its title is already at the top.
  const body = heading ? page.excerpt : page.excerpt.replace(/^#\s+[^\n]*\n*/, '')
  return (
    <section className="embed" data-testid="embed" aria-label={page.item.title}>
      <p className="embed-title">
        <WikiAnchor link={link} links={links}>
          {page.item.title}
        </WikiAnchor>
        <span className="embed-kind">{itemKindLabel(page.item)}</span>
      </p>
      {body.trim() ? (
        <Suspense fallback={null}>
          <ReadingView
            // Its first line can be a `---` of its own.
            markdown={`\n${body}`}
            space={page.item.space}
            path={page.item.path}
            resolveImage={resolveImage}
            links={inner}
            personalSpace={personalSpace ?? null}
            within={[...within, embedKey(page.item)]}
            embedded
            className="embed-body"
          />
        </Suspense>
      ) : null}
      {page.cut ? <p className="embed-more">Open it to read the rest.</p> : null}
    </section>
  )
}
