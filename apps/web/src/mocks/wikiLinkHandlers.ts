// MSW routes for double-bracket links and mentions (docs/PLAN-double-bracket-links.md). What a
// link means comes from `@hotsauce/format`, as on the server; the items come from the demo's own
// files, and from the other mock routes for what isn't a file here.

import {
  excerptAround,
  extractLinks,
  extractWikiLinks,
  LinkCatalog,
  type LinkItem,
  LinkNames,
  linkGraph,
  pageHeadings,
  parseFrontmatter,
  plainWikiLinks,
  resolveRelative,
  sectionOf,
  unlinkedMentions,
  wikiLinkFor,
} from '@hotsauce/format'
import { type AnyHandler, HttpResponse, http } from 'msw'
import type { LinkedPage, LinkRef, MentionList, MentionPage } from '../api/mentions'
import type { Author, CommitResult } from '../api/types'
import { refOfLink } from '../lib/wikiLinks'
import type { FakeRepo, FakeUser } from './fakeRepo'

interface Page {
  space: string
  path: string
  title: string
  kind: string
  date: string
  content: string
  body: string
  /** A task's title as written, links and all. */
  rawTitle?: string
}

interface Listed {
  space?: string
  id?: string
  email?: string
  path?: string
  title?: string | null
  name?: string | null
  body?: string
  notes?: string
  created?: string
}

const missing = (message: string) =>
  HttpResponse.json({ error: { code: 'not_found', message } }, { status: 404 })

export function wikiLinkHandlers(deps: {
  repo: FakeRepo
  principal: (request: Request) => FakeUser | Response
  authorOf: (user: FakeUser) => Author
  put: (space: string, body: { path: string; content: string }, author: Author) => CommitResult
}): AnyHandler[] {
  const { repo, principal } = deps

  const pagesOf = (space: string): Page[] =>
    [...repo.space(space).files].flatMap(([path, content]) => {
      const kind = /^docs\/.*\.md$/i.test(path)
        ? 'docs'
        : /^meetings\/.*(?<!\.transcript)\.md$/i.test(path)
          ? 'meeting'
          : null
      if (!kind) return []
      const { data, body } = parseFrontmatter(content)
      const heading = /^#\s+(.+)$/m.exec(body)?.[1]
      const stem = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
      const title = typeof data.title === 'string' ? data.title : (heading ?? stem)
      const date = String(data.date ?? data.updated ?? '')
      return [{ space, path, title, kind, date, content, body }]
    })

  /** What another mock route lists; nothing when it has none. */
  const listed = async (request: Request, route: string): Promise<Listed[]> => {
    const url = new URL(`/api/${route}`, new URL(request.url).origin)
    const answer = await fetch(url, { headers: headersOf(request) }).catch(() => null)
    if (!answer?.ok) return []
    const body = (await answer.json()) as Listed[] | Record<string, Listed[] | undefined>
    return Array.isArray(body) ? body : (body[route] ?? [])
  }

  async function catalogFor(request: Request, user: FakeUser) {
    const spaces = ['team', user.handle]
    const [people, clips, boards, tables, files, links, tasks, notes] = await Promise.all(
      ['people', 'clips', 'boards', 'tables', 'files', 'links', 'tasks', 'notes'].map((r) =>
        listed(request, r),
      ),
    )
    const written = (rows: Listed[] | undefined, kind: string): Page[] =>
      (rows ?? []).flatMap(({ space, path, title, body, notes, created }) => {
        const text = body ?? notes ?? ''
        const name = plainWikiLinks(title || (text.split('\n').find(Boolean) ?? ''))
        return space && path && name
          ? [
              {
                space,
                path,
                title: name,
                kind,
                date: created ?? '',
                content: '',
                body: text,
                rawTitle: title ?? '',
              },
            ]
          : []
      })
    const pages = [...spaces.flatMap(pagesOf), ...written(tasks, 'task'), ...written(notes, 'note')]
    const items: LinkItem[] = pages.map(({ space, path, title, kind, date }) => ({
      space,
      path,
      title,
      kind,
      ...(date ? { date } : {}),
    }))
    const add = (rows: Listed[] | undefined, kind: string, folder: string) => {
      for (const r of rows ?? []) {
        const title = r.title ?? r.name
        if (!r.space || !r.id || !title) continue
        items.push({ space: r.space, path: r.path ?? `${folder}/${r.id}.md`, title, kind })
      }
    }
    add(boards, 'board', 'boards')
    add(tables, 'table', 'tables')
    add(files, 'file', 'files')
    add(links, 'link', 'links')
    const catalog = new LinkCatalog({
      spaces: spaces.map((name) => ({
        name,
        names: new LinkNames(items.filter((i) => i.space === name)),
      })),
      closedSpaces: [],
      people: new LinkNames(
        (people ?? []).flatMap((p) =>
          p.email && p.name
            ? [{ space: '', path: `people/${p.email}`, title: p.name, kind: 'person' }]
            : [],
        ),
      ),
      clips: new LinkNames(
        (clips ?? []).flatMap((c) =>
          c.id && c.title
            ? [{ space: '', path: `clips/${c.id}`, title: c.title, kind: 'clip' }]
            : [],
        ),
      ),
    })
    return { catalog, pages }
  }

  const mentionPage = (page: Page, places: Array<{ from: number; to: number }>): MentionPage[] => {
    if (places.length === 0) return []
    const { space, path, title, kind, date, body } = page
    const mentions = places.map((p) => ({
      at: p.from,
      words: body.slice(p.from, p.to),
      ...excerptAround(body, p.from, p.to),
    }))
    return [{ space, path, title, kind, date, mentions, canLink: page.content !== '' }]
  }

  return [
    http.get('/api/wiki-links/targets', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const query = new URL(request.url).searchParams
      const { catalog } = await catalogFor(request, user)
      return HttpResponse.json(catalog.suggest(query.get('q') ?? '', query.get('space')))
    }),

    http.post('/api/wiki-links/resolve', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const { space, links } = (await request.clone().json()) as { space: string; links: LinkRef[] }
      const { catalog } = await catalogFor(request, user)
      return HttpResponse.json(links.map((l) => catalog.resolve(l.target, space, l.text)))
    }),

    http.get('/api/wiki-links/page', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const query = new URL(request.url).searchParams
      const { catalog, pages } = await catalogFor(request, user)
      const found = catalog.resolve(
        query.get('target') ?? '',
        query.get('space') ?? '',
        query.get('text') ?? undefined,
      )
      if (found.status !== 'found') return HttpResponse.json({ page: null })
      const { item } = found
      const body = pages.find((p) => p.space === item.space && p.path === item.path)?.body ?? ''
      const section = sectionOf(body, query.get('heading'), 0)
      const max = query.has('whole') ? 40_000 : 1200
      const page: LinkedPage = {
        item,
        headings: pageHeadings(body, 0).map((h) => h.text),
        excerpt: section.slice(0, max),
        cut: section.length > max,
      }
      return HttpResponse.json({ page })
    }),

    http.get('/api/graph', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const { catalog, pages } = await catalogFor(request, user)
      const links = pages.flatMap(({ space, path, body, rawTitle }) => [
        ...[...extractWikiLinks(rawTitle ?? '', 0), ...extractWikiLinks(body, 0)].map((l) => ({
          space,
          path,
          relative: false,
          target: l.target,
          label: l.text,
        })),
        ...extractLinks(body).map((l) => ({
          space,
          path,
          relative: true,
          target: resolveRelative(path, l.href),
          label: null,
        })),
      ])
      return HttpResponse.json(linkGraph(catalog, links))
    }),

    http.get('/api/mentions', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const query = new URL(request.url).searchParams
      const { catalog, pages } = await catalogFor(request, user)
      const item = catalog.itemAt(query.get('space') ?? '', query.get('path') ?? '')
      const found: MentionList = { linked: [], unlinked: [] }
      if (!item) return HttpResponse.json(found)
      for (const page of pages) {
        if (page.space === item.space && page.path === item.path) continue
        const isItem = (l: LinkRef) => {
          const answer = catalog.resolve(l.target, page.space, l.text)
          return (
            answer.status === 'found' &&
            answer.item.space === item.space &&
            answer.item.path === item.path
          )
        }
        const wiki = extractWikiLinks(page.body, 0).filter((l) => isItem(refOfLink(l)))
        const inTitle = extractWikiLinks(page.rawTitle ?? '', 0).some((l) => isItem(refOfLink(l)))
        const plain =
          page.space === item.space
            ? extractLinks(page.body).filter(
                (l) => resolveRelative(page.path, l.href) === item.path,
              )
            : []
        const [linked] = mentionPage(page, [...wiki, ...plain])
        if (inTitle) {
          const { space, path, title, kind, date } = page
          const mentions = [
            { at: -1, words: '', before: '', match: title, after: '' },
            ...(linked?.mentions ?? []),
          ]
          found.linked.push({ space, path, title, kind, date, mentions, canLink: false })
        } else if (linked) found.linked.push(linked)
        found.unlinked.push(
          ...mentionPage(page, unlinkedMentions(page.body, [item.title, ...(item.aliases ?? [])])),
        )
      }
      return HttpResponse.json(found)
    }),

    http.post('/api/mentions/link', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const { item, page, at, words } = (await request.clone().json()) as {
        item: { space: string; path: string }
        page: { space: string; path: string }
        at: number
        words: string
      }
      const { catalog, pages } = await catalogFor(request, user)
      const target = catalog.itemAt(item.space, item.path)
      const on = pages.find((p) => p.space === page.space && p.path === page.path)
      if (!target || !on) return missing('That page is gone')
      if (on.body.slice(at, at + words.length) !== words) {
        return HttpResponse.json(
          { error: { code: 'conflict', message: 'That page has changed. Try again.' } },
          { status: 409 },
        )
      }
      const start = on.content.length - on.body.length + at
      const link = wikiLinkFor(catalog.targetFor(target, page.space), words)
      const content = on.content.slice(0, start) + link + on.content.slice(start + words.length)
      deps.put(page.space, { path: page.path, content }, deps.authorOf(user))
      return HttpResponse.json({ ok: true })
    }),
  ]
}

/** Who is asking, for the other mock routes. */
function headersOf(request: Request): Record<string, string> {
  return Object.fromEntries([...request.headers].filter(([name]) => name !== 'content-type'))
}
