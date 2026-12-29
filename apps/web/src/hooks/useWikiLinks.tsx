// Double-bracket links for a page (docs/PLAN-double-bracket-links.md): what to offer while
// typing, and what a click does. Render `dialogs` anywhere on the page.

import {
  decodeTarget,
  encodeTarget,
  extractWikiLinks,
  type LinkItem,
  type LinkSuggestion,
  newDoc,
  slugify,
} from '@hotsauce/format'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { api } from '../api/client'
import { type LinkRef, mentionsApi } from '../api/mentions'
import { appForFile } from '../apps/registry'
import { useConfirm } from '../components/ConfirmDialog'
import { Dialog } from '../components/Dialog'
import { Embed, embedKey } from '../components/Embed'
import { LinkPreview } from '../components/LinkPreview'
import type { LinkOpener } from '../components/WikiText'
import type { OpenHow } from '../editor/livePreview'
import { headingUrl, itemKindLabel, linkUrl } from '../lib/fileLinks'
import type { OfferedLink } from '../lib/linkPicking'
import { displayName, docUrl } from '../lib/paths'
import { refOfLink, WikiLinks } from '../lib/wikiLinks'
import { type Session, useSession } from '../state/session'
import { freeDocPath } from '../state/treeStore'

export interface PageWikiLinks {
  wikiLinks: WikiLinks
  suggestLinks: (query: string) => Promise<OfferedLink[]>
  /** The headings of the page a link names, as written. */
  suggestHeadings: (target: string) => Promise<Array<{ text: string }>>
  /** Asks before a team page links to something only the member can open. */
  allowLink: (item: Pick<LinkItem, 'space' | 'title'>) => boolean | Promise<boolean>
  /** The same for text about to be written in, or moved to, the space `to`. */
  allowText: (text: string, to: string) => Promise<boolean>
  openWikiLink: (link: LinkRef, how: OpenHow) => void
  /** The pointer rests on a link (`el`), or left it: shows what it opens. */
  previewLink: (link: LinkRef | null, el?: Element) => void
  /** What the links written on another page, shown inside this one, open. */
  linksOn: (page: LinkItem) => LinkOpener
  /** Draws an `![[page]]` into `host`, in the editor; returns the cleanup. */
  mountEmbed: (link: LinkRef, host: HTMLElement) => () => void
  /** Includes the embeds, so they are part of the page. */
  dialogs: ReactNode
}

interface Choice {
  items: LinkItem[]
  how: OpenHow
  heading: string | undefined
}

/** How long the pointer rests on a link before its preview, and may be off both before it goes. */
const REST_MS = 400
const LEAVE_MS = 200
const HEADINGS_MS = 20_000

interface Preview {
  /** The space of the page the link is on. */
  space: string
  link: LinkRef
  place: { left: number; top: number; bottom: number }
}

export function useWikiLinks({
  space,
  path,
  anySpace = false,
}: {
  space: string
  /** The page itself, which isn't offered. */
  path?: string
  /** The page can still be saved to another space, so its links always name theirs. */
  anySpace?: boolean
}): PageWikiLinks {
  const session = useSession()
  const navigate = useNavigate()
  const { tree, spaces } = session
  // The session changes with every notice and star; a page drawn from these must not.
  const sessionNow = useRef(session)
  useEffect(() => {
    sessionNow.current = session
  })
  const opening = useRef(new Set<string>())
  const [wikiLinks] = useState(() => new WikiLinks(space))
  useEffect(() => wikiLinks.setSpace(space), [wikiLinks, space])
  const { confirm, dialog } = useConfirm()
  const [choice, setChoice] = useState<Choice | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(previewTimer.current), [])

  const labelOf = useCallback(
    (name: string) => {
      const found = spaces.find((s) => s.name === name)
      return found ? (found.kind === 'personal' ? 'Personal' : 'Team') : ''
    },
    [spaces],
  )
  const detailOf = useCallback(
    (item: LinkItem) => {
      const where = item.space && item.space !== space ? labelOf(item.space) : ''
      const when =
        itemKindLabel(item) === 'Meeting' && item.date
          ? new Date(item.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
          : ''
      return [itemKindLabel(item), when, where].filter(Boolean).join(' · ')
    },
    [space, labelOf],
  )

  const suggestLinks = useCallback(
    async (query: string): Promise<OfferedLink[]> => {
      const offered = await mentionsApi
        .suggest(query.slice(0, 200), anySpace ? undefined : space)
        .catch((): LinkSuggestion[] => {
          // Offline: the docs this page already knows of.
          const q = query.trim().toLowerCase()
          return tree
            .knownDocs()
            .map((d) => ({ ...d, title: displayName(d.path), kind: 'docs' }))
            .filter((d) => d.title.toLowerCase().includes(q))
            .slice(0, 20)
            .map((d) => ({ ...d, target: targetOf(d, anySpace ? null : space) }))
        })
      return offered
        .filter((item) => item.space !== space || item.path !== path)
        .map((item) => ({ ...item, detail: detailOf(item) }))
    },
    [anySpace, space, path, tree, detailOf],
  )

  /** The headings of the page last asked about, while one of them is typed. */
  const headings = useRef<{ key: string; until: number; found: Promise<string[] | null> }>(null)
  const suggestHeadings = useCallback(
    async (target: string) => {
      const key = `${space}\n${target}`
      const kept = headings.current
      const known = kept?.key === key && kept.until > Date.now() ? await kept.found : null
      if (known) return known.map((text) => ({ text }))
      const found = mentionsApi.page(space, { target }).then(
        (page) => page?.headings ?? [],
        () => null,
      )
      headings.current = { key, until: Date.now() + HEADINGS_MS, found }
      return ((await found) ?? []).map((text) => ({ text }))
    },
    [space],
  )

  const keepPreview = useCallback(() => clearTimeout(previewTimer.current), [])
  const leavePreview = useCallback(() => {
    clearTimeout(previewTimer.current)
    previewTimer.current = setTimeout(() => setPreview(null), LEAVE_MS)
  }, [])
  const closePreview = useCallback(() => {
    clearTimeout(previewTimer.current)
    setPreview(null)
  }, [])
  const previewLink = useCallback(
    (link: LinkRef | null, el?: Element, on = space) => {
      if (!link || !el || link.target === '') return leavePreview()
      clearTimeout(previewTimer.current)
      previewTimer.current = setTimeout(() => {
        if (!el.isConnected) return
        // A link that wraps has a box per line; the first is where the reader is looking.
        const { left, top, bottom } = el.getClientRects()[0] ?? el.getBoundingClientRect()
        setPreview({ space: on, link, place: { left, top, bottom } })
      }, REST_MS)
    },
    [leavePreview, space],
  )

  const isPersonalInTeam = useCallback(
    (item: Pick<LinkItem, 'space'>, to = space) => {
      const kindOf = (name: string) => spaces.find((s) => s.name === name)?.kind
      return kindOf(to) === 'team' && kindOf(item.space) === 'personal'
    },
    [spaces, space],
  )
  /** What the member said yes to here, so sending it doesn't ask again. */
  const allowed = useRef(new Set<string>())
  const askPersonal = useCallback(
    async (items: Array<Pick<LinkItem, 'space' | 'title'>>) => {
      const [first] = items
      const more = items.length - 1
      const yes = await confirm({
        title: 'Link to something personal?',
        message:
          more === 0
            ? `“${first?.title}” is in your Personal space. The team will see its name here, but only you can open it.`
            : `“${first?.title}” and ${more} more ${more === 1 ? 'link' : 'links'} are in your Personal space. The team will see their names here, but only you can open them.`,
        confirmLabel: more === 0 ? 'Link it' : 'Link them',
        testId: 'link-personal',
      })
      if (yes) for (const { space, title } of items) allowed.current.add(`${space}\n${title}`)
      return yes
    },
    [confirm],
  )
  const allowLink = useCallback(
    (item: Pick<LinkItem, 'space' | 'title'>) => !isPersonalInTeam(item) || askPersonal([item]),
    [isPersonalInTeam, askPersonal],
  )
  const allowText = useCallback(
    async (text: string, to: string) => {
      if (!isPersonalInTeam({ space: ownSpaceOf(spaces) }, to)) return true
      // A name says no more than its own words; a path says where the page is.
      const paths = extractWikiLinks(text, 0)
        .filter((l) => l.target.includes('/'))
        .map(refOfLink)
      if (paths.length === 0) return true
      const personal = new Map<string, LinkItem>()
      for (const answer of await mentionsApi.resolve(space, paths)) {
        if (answer.status !== 'found' || !isPersonalInTeam(answer.item, to)) continue
        const key = `${answer.item.space}\n${answer.item.title}`
        if (!allowed.current.has(key)) personal.set(key, answer.item)
      }
      return personal.size === 0 || askPersonal([...personal.values()])
    },
    [spaces, space, isPersonalInTeam, askPersonal],
  )

  const go = useCallback(
    (url: string, how: OpenHow) => {
      if (how.newTab) window.open(url, '_blank', 'noopener')
      else navigate(url)
    },
    [navigate],
  )

  /** Opens a link written on this page, or on `from`, the page a preview shows. */
  const open = useCallback(
    (link: LinkRef, how: OpenHow, wikiLinks: WikiLinks, space: string, from?: LinkItem) => {
      closePreview()
      const { heading } = link
      if (link.target === '') {
        if (heading) go(from ? linkUrl(from, heading) : headingUrl(heading), how)
        return
      }
      // A double click is one click: two would each make the doc.
      if (opening.current.has(link.target)) return
      opening.current.add(link.target)
      const { notify } = sessionNow.current
      void (async () => {
        try {
          const answer = await wikiLinks.ask(link).catch((err: unknown) => {
            // Offline: what it was a moment ago will do, but never to create a doc.
            const known = wikiLinks.get(link)
            if (known && known.status !== 'none') return known
            throw err
          })
          if (answer.status === 'found') return go(linkUrl(answer.item, heading), how)
          if (answer.status === 'many') return setChoice({ items: answer.items, how, heading })
          if (answer.status === 'hidden') {
            return notify('That’s in a space you can’t open.')
          }
          const place =
            how.onlyIfThere && link.target.includes('/')
              ? null
              : placeFor(link, space, sessionNow.current)
          if (!place) return notify('That’s gone, or it was never here.')
          const url = await createDoc(place, sessionNow.current)
          wikiLinks.refresh()
          go(url, how)
        } catch (err) {
          notify(err instanceof Error ? err.message : 'Couldn’t open that link.')
        } finally {
          opening.current.delete(link.target)
        }
      })()
    },
    [go, closePreview],
  )
  const openWikiLink = useCallback(
    (link: LinkRef, how: OpenHow) => open(link, how, wikiLinks, space),
    [open, wikiLinks, space],
  )
  const linksOn = useMemo(() => {
    const on = (page: LinkItem): LinkOpener => {
      const theirs = new WikiLinks(page.space)
      return {
        wikiLinks: theirs,
        openWikiLink: (link, how) => open(link, how, theirs, page.space, page),
        previewLink: (link, el) => previewLink(link, el, page.space),
        linksOn: on,
      }
    }
    return on
  }, [open, previewLink])

  const [embeds, setEmbeds] = useState<Array<{ id: number; link: LinkRef; host: HTMLElement }>>([])
  const lastEmbed = useRef(0)
  const mountEmbed = useCallback((link: LinkRef, host: HTMLElement) => {
    const id = ++lastEmbed.current
    setEmbeds((had) => [...had, { id, link, host }])
    return () => setEmbeds((had) => had.filter((e) => e.id !== id))
  }, [])

  const pick = (item: LinkItem) => {
    if (!choice) return
    setChoice(null)
    // Opening something personal is no reason to write its path where the team reads it.
    if (!isPersonalInTeam(item)) choice.how.pin?.(targetOf(item, anySpace ? null : space))
    go(linkUrl(item, choice.heading), choice.how)
  }
  const dialogs = (
    <>
      {dialog}
      {embeds.map(({ id, link, host }) =>
        createPortal(
          <Embed
            link={link}
            space={space}
            links={{ wikiLinks, openWikiLink, previewLink, linksOn }}
            within={[embedKey({ space, path: path ?? '' })]}
            personalSpace={ownSpaceOf(spaces) || null}
          />,
          host,
          id,
        ),
      )}
      {preview ? (
        <LinkPreview
          key={JSON.stringify(preview.link)}
          {...preview}
          linksOn={linksOn}
          onKeep={keepPreview}
          onLeave={leavePreview}
          onClose={closePreview}
        />
      ) : null}
      {choice ? (
        <Dialog title="Which one?" testId="link-choice" onClose={() => setChoice(null)}>
          <ul className="-mx-2">
            {choice.items.map((item) => (
              <li key={`${item.space}/${item.path}`}>
                <button
                  type="button"
                  onClick={() => pick(item)}
                  className="flex min-h-11 w-full items-baseline gap-3 rounded-md px-2 py-2 text-left hover:bg-paper-sunk"
                >
                  <span className="min-w-0 flex-1 truncate text-ink">{item.title}</span>
                  <span className="shrink-0 text-xs text-ink-faint">{detailOf(item)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Dialog>
      ) : null}
    </>
  )
  return {
    wikiLinks,
    suggestLinks,
    suggestHeadings,
    allowLink,
    allowText,
    openWikiLink,
    previewLink,
    linksOn,
    mountEmbed,
    dialogs,
  }
}

/** The member's own space, or a name no space has. */
const ownSpaceOf = (spaces: Session['spaces']) =>
  spaces.find((s) => s.kind === 'personal')?.name ?? ''

/** A target that can only mean `item`, from a page in `from` (null: any space). */
function targetOf(item: Pick<LinkItem, 'space' | 'path'>, from: string | null): string {
  const path = encodeTarget(item.path.replace(/\.md$/i, ''))
  return item.space === '' || item.space === from ? path : `${item.space}/${path}`
}

interface Place {
  space: string
  dir: string
  stem: string
  title: string
}

/** Where the doc for a link with no page yet goes; null when it could never be a doc. */
export function placeFor(
  link: LinkRef,
  space: string,
  { spaces }: Pick<Session, 'spaces'>,
): Place | null {
  const parts = decodeTarget(link.target)
    .replace(/\.md$/i, '')
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p !== '' && p !== '.' && p !== '..')
  const named = parts.length > 1 ? spaces.find((s) => s.name === parts[0]) : undefined
  if (named) parts.shift()
  const name = parts.pop()
  if (!name) return null
  // `meetings/x` or `people/y` that is gone isn't a doc to write.
  const [folder] = parts
  if (
    folder === 'clips' ||
    (folder && appForFile(`${folder}/x.md`).folder === folder && folder !== 'docs')
  ) {
    return null
  }
  // A path's file name is no title when the link has words of its own.
  const title = link.text && link.target.includes('/') ? link.text : name
  if (parts[0] === 'docs') parts.shift()
  return {
    space: named?.name ?? space,
    dir: ['docs', ...parts.map(slugify)].join('/'),
    stem: slugify(name),
    title,
  }
}

async function createDoc(place: Place, session: Session): Promise<string> {
  const { tree } = session
  const { text } = newDoc(place.title)
  for (let attempt = 0; ; attempt++) {
    const path = await freeDocPath(tree, place.space, place.dir, place.stem, {
      fresh: true,
    })
    const result = await api.putFile(place.space, { path, content: text, createOnly: true })
    if (result.status !== 'conflict') {
      tree.refreshPaths(place.space, [path])
      return docUrl(place.space, path)
    }
    if (attempt === 1) throw new Error('Couldn’t create that doc. Try again.')
  }
}
