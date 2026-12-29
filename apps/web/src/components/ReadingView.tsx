import { parseFrontmatter, resolveRelative } from '@hotsauce/format'
import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import Markdown, { type Components } from 'react-markdown'
import { useNavigate } from 'react-router'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import type { LinkRef } from '../api/mentions'
import { type PageWikiLinks, useWikiLinks } from '../hooks/useWikiLinks'
import { itemUrl } from '../lib/fileLinks'
import { docUrl, isExternalHref, isMarkdown } from '../lib/paths'
import { remarkCallouts } from '../lib/remarkCallouts'
import { wikiRefOf, wikiToMarkdownLinks } from '../lib/wikiMarkdown'
import { TaskQueryList } from './TaskQueryList'

/** Turns an image src from the document into a loadable URL (see `ImageUrls`). */
export type ResolveImage = (src: string) => Promise<string>

function RepoImage({
  src,
  alt,
  resolveImage,
}: {
  src: string
  alt: string
  resolveImage: ResolveImage
}) {
  const [url, setUrl] = useState<string | null>(isExternalHref(src) ? src : null)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    let live = true
    resolveImage(src).then(
      (resolved) => live && setUrl(resolved),
      () => live && setMissing(true),
    )
    return () => {
      live = false
    }
  }, [resolveImage, src])
  if (missing) return <span className="text-sm text-ink-faint italic">Image not found: {src}</span>
  return url ? <img src={url} alt={alt} /> : <span className="block h-40" aria-hidden="true" />
}

type LinkOpener = Pick<PageWikiLinks, 'wikiLinks' | 'openWikiLink'>

/** A double-bracket link: opens what it names, faded while that has no page. */
function WikiAnchor({
  link,
  wikiLinks,
  openWikiLink,
  children,
}: LinkOpener & { link: LinkRef; children: ReactNode }) {
  const answer = useSyncExternalStore(
    useCallback((listener) => wikiLinks.subscribe(listener), [wikiLinks]),
    () => wikiLinks.get(link),
  )
  const open = (event: MouseEvent) => {
    event.preventDefault()
    openWikiLink(link, { newTab: event.metaKey || event.ctrlKey })
  }
  if (answer?.status === 'found') {
    return (
      <a href={itemUrl(answer.item)} onClick={open}>
        {children}
      </a>
    )
  }
  const missing = answer?.status === 'none' || answer?.status === 'hidden'
  return (
    <button
      type="button"
      className={missing ? 'cm-lp-link cm-lp-link-missing' : 'cm-lp-link'}
      onClick={open}
    >
      {children}
    </button>
  )
}

interface ReadingViewProps {
  markdown: string
  space: string
  path: string
  resolveImage: ResolveImage
  /** Inside another view (history preview): no test ID, so the main reading view stays unique. */
  embedded?: boolean
  /** What a `tasks` block's `space: personal` means. */
  personalSpace?: string | null
  /** More classes on the article (a slide's own type sizes). */
  className?: string
  /** The page's double-bracket links, when it keeps them for its editor too. */
  links?: LinkOpener
}

/** The whole document rendered, read-only. Relative links to docs open in the app. */
export default function ReadingView(props: ReadingViewProps) {
  return props.links || !props.markdown.includes('[[') ? (
    <Reading {...props} />
  ) : (
    <ReadingWithLinks {...props} />
  )
}

function ReadingWithLinks(props: ReadingViewProps) {
  const links = useWikiLinks({ space: props.space, path: props.path })
  return (
    <>
      <Reading {...props} links={links} />
      {links.dialogs}
    </>
  )
}

function Reading({
  markdown,
  space,
  path,
  resolveImage,
  embedded = false,
  personalSpace = null,
  className = '',
  links: { wikiLinks, openWikiLink } = {},
}: Omit<ReadingViewProps, 'links'> & { links?: Partial<LinkOpener> }) {
  const navigate = useNavigate()
  const body = useMemo(() => wikiToMarkdownLinks(parseFrontmatter(markdown).body), [markdown])

  const components = useMemo<Components>(
    () => ({
      a: ({ href = '', children }) => {
        const ref = wikiRefOf(href)
        if (ref) {
          if (!wikiLinks || !openWikiLink) return <>{children}</>
          return (
            <WikiAnchor link={ref} wikiLinks={wikiLinks} openWikiLink={openWikiLink}>
              {children}
            </WikiAnchor>
          )
        }
        if (isExternalHref(href) || href.startsWith('#')) {
          const external = isExternalHref(href)
          return (
            <a href={href} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
              {children}
            </a>
          )
        }
        const target = resolveRelative(path, href)
        if (!isMarkdown(target)) return <a href={href}>{children}</a>
        const url = docUrl(space, target)
        const open = (event: MouseEvent) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return
          event.preventDefault()
          navigate(url)
        }
        return (
          <a href={url} onClick={open}>
            {children}
          </a>
        )
      },
      // A `tasks` block reads as its live task list.
      pre: ({ children, node }) => {
        const code = node?.children[0]
        const classes = code?.type === 'element' ? code.properties.className : undefined
        if (Array.isArray(classes) && classes.includes('language-tasks')) {
          const text = code?.type === 'element' ? textOf(code) : ''
          return (
            <TaskQueryList
              source={text.replace(/\n$/, '')}
              personalSpace={personalSpace}
              onOpen={navigate}
            />
          )
        }
        return <pre>{children}</pre>
      },
      img: ({ src, alt }) =>
        typeof src === 'string' ? (
          <RepoImage src={src} alt={alt ?? ''} resolveImage={resolveImage} />
        ) : null,
    }),
    [navigate, space, path, resolveImage, personalSpace, wikiLinks, openWikiLink],
  )

  return (
    <article
      data-testid={embedded ? undefined : 'reading-view'}
      className={`prose-hotsauce ${className}`.trim()}
    >
      <Markdown
        remarkPlugins={[remarkGfm, remarkCallouts]}
        rehypePlugins={[rehypeHighlight]}
        components={components}
      >
        {body}
      </Markdown>
    </article>
  )
}

/** The plain text of a hast element (a code block's source, before highlighting is applied). */
function textOf(node: { type: string; value?: string; children?: unknown[] }): string {
  if (node.type === 'text') return node.value ?? ''
  return (node.children ?? []).map((c) => textOf(c as Parameters<typeof textOf>[0])).join('')
}
