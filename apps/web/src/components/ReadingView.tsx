import {
  findHeading,
  headingTarget,
  pageHeadings,
  parseFrontmatter,
  resolveRelative,
} from '@hotsauce/format'
import { type MouseEvent, useEffect, useMemo, useRef, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import { useNavigate } from 'react-router'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { useWikiLinks } from '../hooks/useWikiLinks'
import { docUrl, isExternalHref, isMarkdown } from '../lib/paths'
import { remarkCallouts } from '../lib/remarkCallouts'
import { wikiRefOf, wikiToMarkdownLinks } from '../lib/wikiMarkdown'
import { Embed } from './Embed'
import { TaskQueryList } from './TaskQueryList'
import { type LinkOpener, WikiAnchor } from './WikiText'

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
  /**
   * Shows `![[page]]` as the page: the pages this text is already inside, itself last
   * (`embedKey`). Without it, it is a link.
   */
  within?: readonly string[]
  /** The heading a link opened the page at, and which visit that was. */
  heading?: string | null
  visit?: string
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
  links: { wikiLinks, openWikiLink, previewLink, linksOn } = {},
  within,
  heading = null,
  visit,
}: Omit<ReadingViewProps, 'links'> & { links?: Partial<LinkOpener> }) {
  const navigate = useNavigate()
  const article = useRef<HTMLElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: again for each visit, but not as the text changes.
  useEffect(() => {
    if (heading) headingElement(article.current, markdown, heading)?.scrollIntoView()
  }, [heading, visit])
  const embeds = within !== undefined
  const body = useMemo(
    () => wikiToMarkdownLinks(parseFrontmatter(markdown).body, embeds),
    [markdown, embeds],
  )

  // One string, as a new list of the same pages each draw would load every embed again.
  const inside = within?.join('\0')
  const components = useMemo<Components>(
    () => ({
      a: ({ href = '', children }) => {
        const ref = wikiRefOf(href)
        if (ref) {
          if (!wikiLinks || !openWikiLink) return <>{children}</>
          return (
            <WikiAnchor
              link={ref}
              links={{ wikiLinks, openWikiLink, ...(previewLink ? { previewLink } : {}) }}
            >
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
      p: ({ children, node, ...rest }) => {
        const [only, another] = node?.children ?? []
        const src = only?.type === 'element' && only.tagName === 'img' ? only.properties.src : null
        const ref = !another && typeof src === 'string' ? wikiRefOf(src) : null
        if (!ref || !wikiLinks || !openWikiLink) return <p {...rest}>{children}</p>
        return (
          <Embed
            link={ref}
            space={space}
            links={{
              wikiLinks,
              openWikiLink,
              ...(previewLink ? { previewLink } : {}),
              ...(linksOn ? { linksOn } : {}),
            }}
            within={inside ? inside.split('\0') : []}
            personalSpace={personalSpace}
          />
        )
      },
      img: ({ src, alt }) =>
        typeof src === 'string' ? (
          <RepoImage src={src} alt={alt ?? ''} resolveImage={resolveImage} />
        ) : null,
    }),
    [
      navigate,
      space,
      path,
      resolveImage,
      personalSpace,
      wikiLinks,
      openWikiLink,
      previewLink,
      linksOn,
      inside,
    ],
  )

  return (
    <article
      ref={article}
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

/** The heading on screen that a link names, found in the text so every view agrees on which. */
function headingElement(article: HTMLElement | null, markdown: string, wanted: string) {
  const headings = pageHeadings(markdown)
  const found = findHeading(headings, wanted)
  if (!article || !found) return null
  const same = (text: string) => headingTarget(text) === headingTarget(found.text)
  const before = headings.filter((h) => h.from < found.from && same(h.text)).length
  const shown = [...article.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(
    (el) => el.closest('article') === article,
  )
  return shown.filter((el) => same(el.textContent ?? ''))[before] ?? null
}

/** The plain text of a hast element (a code block's source, before highlighting is applied). */
function textOf(node: { type: string; value?: string; children?: unknown[] }): string {
  if (node.type === 'text') return node.value ?? ''
  return (node.children ?? []).map((c) => textOf(c as Parameters<typeof textOf>[0])).join('')
}
