import { wikiLinkText } from '@hotsauce/format'
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { type LinkedPage, type LinkRef, mentionsApi } from '../api/mentions'
import { ImageUrls } from '../lib/assets'
import { itemKindLabel } from '../lib/fileLinks'
import { type LinkOpener, WikiAnchor } from './WikiText'

const ReadingView = lazy(() => import('./ReadingView'))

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
  const [page, setPage] = useState<LinkedPage | null | undefined>(undefined)
  const canShow = target !== '' && within.length <= MAX_DEPTH

  useEffect(() => {
    if (!canShow) return
    let live = true
    const load = () => {
      if (document.visibilityState === 'hidden') return
      mentionsApi.page(space, { target, text, heading }, true).then(
        (found) => live && setPage(found),
        // Offline: what was shown stays.
        () => live && setPage((had) => had ?? null),
      )
    }
    load()
    // It may have been edited in another tab, or by a teammate.
    document.addEventListener('visibilitychange', load)
    return () => {
      live = false
      document.removeEventListener('visibilitychange', load)
    }
  }, [canShow, space, target, text, heading])

  const item = page?.item
  const itemSpace = item?.space
  const itemPath = item?.path
  const images = useMemo(
    () =>
      itemSpace !== undefined && itemPath !== undefined ? new ImageUrls(itemSpace, itemPath) : null,
    [itemSpace, itemPath],
  )
  useEffect(() => () => images?.release(), [images])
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
            resolveImage={(src) => images.resolve(src)}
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
