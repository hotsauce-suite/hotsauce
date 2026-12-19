// Demo handlers for Hotsauce Send (docs/PLAN-send.md): ships a realistic sample pitch deck with
// per-link access rules and slide-by-slide visits for demo.hotsauce.work.

import { delay, HttpResponse, http } from 'msw'
import type { DeckDetail, DeckLinkView, DeckSummary, PublicDeckView } from '../api/send'

interface DemoDeck extends DeckDetail {
  passcodes: Record<string, string | null>
}

const DEMO_DECK_ID = '01JDEMO0000000000000SEND01'
const DEMO_LINK_1 = '01JDEMO00000000000SENDL001'
const DEMO_LINK_2 = '01JDEMO00000000000SENDL002'

function makeSampleDeck(): DemoDeck {
  const now = new Date()
  const day = 86_400_000
  const iso = (deltaMs: number) => new Date(now.getTime() + deltaMs).toISOString()
  const pages = Array.from({ length: 6 }, () => ({ width: 960, height: 540 }))
  const links: DeckLinkView[] = [
    {
      id: DEMO_LINK_1,
      name: 'Sequoia Capital',
      token: 'demo-sequoia-series-a-deck',
      url: '/d/demo-sequoia-series-a-deck',
      active: true,
      expired: false,
      requireEmail: true,
      hasPasscode: false,
      expiresAt: iso(24 * day),
      allowDownload: false,
      created: iso(-6 * day),
      createdBy: 'morgan@fieldwork.example',
      visits: 2,
      lastViewedAt: iso(-2 * 3600_000),
    },
    {
      id: DEMO_LINK_2,
      name: 'General investor link',
      token: 'demo-general-series-a-deck',
      url: '/d/demo-general-series-a-deck',
      active: true,
      expired: false,
      requireEmail: true,
      hasPasscode: true,
      expiresAt: null,
      allowDownload: true,
      created: iso(-5 * day),
      createdBy: 'morgan@fieldwork.example',
      visits: 1,
      lastViewedAt: iso(-18 * 3600_000),
    },
  ]

  return {
    space: 'team',
    id: DEMO_DECK_ID,
    title: 'Series A Pitch Deck',
    sourceName: 'Fieldwork Series A.pdf',
    pageCount: 6,
    version: 1,
    linkCount: 2,
    activeLinkCount: 2,
    visits: 3,
    lastViewedAt: iso(-2 * 3600_000),
    created: iso(-6 * day),
    createdBy: 'morgan@fieldwork.example',
    updated: iso(-2 * 3600_000),
    blobOid: 'demo-blob-1',
    versions: [
      {
        version: 1,
        file: '01JDEMO000000000000FILE001',
        space: 'team',
        name: 'Fieldwork Series A.pdf',
        sha256: 'a'.repeat(64),
        size: 1_840_220,
        pages,
        created: iso(-6 * day),
        created_by: 'morgan@fieldwork.example',
      },
    ],
    links,
    passcodes: { [DEMO_LINK_1]: null, [DEMO_LINK_2]: 'fieldwork' },
    analytics: {
      totalVisits: 3,
      uniqueViewers: 2,
      avgDurationMs: 148_000,
      avgCompletion: 89,
      downloads: 1,
      pages: [
        { page: 1, views: 3, totalMs: 42_000, avgMs: 14_000 },
        { page: 2, views: 3, totalMs: 78_000, avgMs: 26_000 },
        { page: 3, views: 3, totalMs: 93_000, avgMs: 31_000 },
        { page: 4, views: 3, totalMs: 60_000, avgMs: 20_000 },
        { page: 5, views: 2, totalMs: 124_000, avgMs: 62_000 },
        { page: 6, views: 2, totalMs: 47_000, avgMs: 23_500 },
      ],
      visits: [
        {
          id: '01JDEMOVISIT00000000000001',
          linkId: DEMO_LINK_1,
          linkName: 'Sequoia Capital',
          version: 1,
          viewerEmail: 'sarah@sequoia.example',
          startedAt: iso(-2 * 3600_000),
          lastSeenAt: iso(-2 * 3600_000 + 205_000),
          totalMs: 205_000,
          pagesViewed: 6,
          totalPages: 6,
          completion: 100,
          downloaded: false,
          pages: [
            { page: 1, durationMs: 12_000 },
            { page: 2, durationMs: 28_000 },
            { page: 3, durationMs: 35_000 },
            { page: 4, durationMs: 22_000 },
            { page: 5, durationMs: 82_000 },
            { page: 6, durationMs: 26_000 },
          ],
        },
        {
          id: '01JDEMOVISIT00000000000002',
          linkId: DEMO_LINK_2,
          linkName: 'General investor link',
          version: 1,
          viewerEmail: 'david@northstar.example',
          startedAt: iso(-18 * 3600_000),
          lastSeenAt: iso(-18 * 3600_000 + 151_000),
          totalMs: 151_000,
          pagesViewed: 6,
          totalPages: 6,
          completion: 100,
          downloaded: true,
          pages: [
            { page: 1, durationMs: 18_000 },
            { page: 2, durationMs: 30_000 },
            { page: 3, durationMs: 32_000 },
            { page: 4, durationMs: 24_000 },
            { page: 5, durationMs: 26_000 },
            { page: 6, durationMs: 21_000 },
          ],
        },
        {
          id: '01JDEMOVISIT00000000000003',
          linkId: DEMO_LINK_1,
          linkName: 'Sequoia Capital',
          version: 1,
          viewerEmail: 'sarah@sequoia.example',
          startedAt: iso(-36 * 3600_000),
          lastSeenAt: iso(-36 * 3600_000 + 88_000),
          totalMs: 88_000,
          pagesViewed: 4,
          totalPages: 6,
          completion: 67,
          downloaded: false,
          pages: [
            { page: 1, durationMs: 12_000 },
            { page: 2, durationMs: 20_000 },
            { page: 3, durationMs: 26_000 },
            { page: 4, durationMs: 14_000 },
          ],
        },
      ],
    },
  }
}

function toSummary(d: DemoDeck): DeckSummary {
  const { versions: _v, links: _l, analytics: _a, blobOid: _b, passcodes: _p, ...summary } = d
  return summary
}

function toDetail(d: DemoDeck): DeckDetail {
  const { passcodes: _p, ...detail } = d
  return detail
}

export function sendHandlers(opts: {
  latencyMs: number
  principal: (request: Request) => Response | { email: string }
}) {
  const emailOf = (request: Request) => {
    const p = opts.principal(request)
    return p instanceof Response ? 'morgan@fieldwork.example' : p.email
  }
  const decks = new Map<string, DemoDeck>()
  const seed = makeSampleDeck()
  decks.set(`${seed.space}/${seed.id}`, seed)
  let seq = 10

  const find = (space: string, id: string) => decks.get(`${space}/${id}`) ?? null
  const findByToken = (token: string) => {
    for (const deck of decks.values()) {
      const link = deck.links.find((l) => l.token === token)
      if (link) return { deck, link }
    }
    return null
  }

  return [
    http.get('/api/send', async () => {
      if (opts.latencyMs) await delay(opts.latencyMs)
      return HttpResponse.json({ decks: [...decks.values()].map(toSummary) })
    }),

    http.get('/api/send/:space/:id', async ({ params }) => {
      if (opts.latencyMs) await delay(opts.latencyMs)
      const deck = find(String(params.space), String(params.id))
      if (!deck) {
        return HttpResponse.json(
          { error: { code: 'not_found', message: 'No such deck' } },
          { status: 404 },
        )
      }
      return HttpResponse.json({ deck: toDetail(deck) })
    }),

    http.post('/api/send', async ({ request }) => {
      const body = (await request.json()) as { title?: string; space?: string }
      const id = `01JDEMO00000000000SEND${String(++seq).padStart(4, '0')}`
      const space = body.space || 'morgan'
      const nowIso = new Date().toISOString()
      const link: DeckLinkView = {
        id: `01JDEMO0000000000SENDL${String(++seq).padStart(4, '0')}`,
        name: 'General link',
        token: `demo-link-${seq}`,
        url: `/d/demo-link-${seq}`,
        active: true,
        expired: false,
        requireEmail: true,
        hasPasscode: false,
        expiresAt: null,
        allowDownload: false,
        created: nowIso,
        createdBy: emailOf(request),
        visits: 0,
        lastViewedAt: null,
      }
      const deck: DemoDeck = {
        ...makeSampleDeck(),
        space,
        id,
        title: body.title?.trim() || 'Shared Deck',
        links: [link],
        linkCount: 1,
        activeLinkCount: 1,
        visits: 0,
        lastViewedAt: null,
        passcodes: { [link.id]: null },
        analytics: {
          totalVisits: 0,
          uniqueViewers: 0,
          avgDurationMs: 0,
          avgCompletion: 0,
          downloads: 0,
          pages: Array.from({ length: 6 }, (_, i) => ({
            page: i + 1,
            views: 0,
            totalMs: 0,
            avgMs: 0,
          })),
          visits: [],
        },
      }
      decks.set(`${space}/${id}`, deck)
      return HttpResponse.json({ deck: toDetail(deck) })
    }),

    http.post('/api/send/upload', async ({ request }) => {
      const form = await request.formData()
      const file = form.get('file')
      const title = String(form.get('title') ?? '').trim()
      const space = String(form.get('space') ?? '').trim() || 'morgan'
      const name = file instanceof File ? file.name : 'Uploaded Deck.pdf'
      const id = `01JDEMO00000000000SEND${String(++seq).padStart(4, '0')}`
      const nowIso = new Date().toISOString()
      const link: DeckLinkView = {
        id: `01JDEMO0000000000SENDL${String(++seq).padStart(4, '0')}`,
        name: 'General link',
        token: `demo-link-${seq}`,
        url: `/d/demo-link-${seq}`,
        active: true,
        expired: false,
        requireEmail: true,
        hasPasscode: false,
        expiresAt: null,
        allowDownload: false,
        created: nowIso,
        createdBy: emailOf(request),
        visits: 0,
        lastViewedAt: null,
      }
      const deck: DemoDeck = {
        ...makeSampleDeck(),
        space,
        id,
        title: title || name.replace(/\.pdf$/i, ''),
        sourceName: name,
        links: [link],
        linkCount: 1,
        activeLinkCount: 1,
        visits: 0,
        lastViewedAt: null,
        passcodes: { [link.id]: null },
        analytics: {
          totalVisits: 0,
          uniqueViewers: 0,
          avgDurationMs: 0,
          avgCompletion: 0,
          downloads: 0,
          pages: Array.from({ length: 6 }, (_, i) => ({
            page: i + 1,
            views: 0,
            totalMs: 0,
            avgMs: 0,
          })),
          visits: [],
        },
      }
      decks.set(`${space}/${id}`, deck)
      return HttpResponse.json({ deck: toDetail(deck) })
    }),

    http.patch('/api/send/:space/:id', async ({ params, request }) => {
      const deck = find(String(params.space), String(params.id))
      if (!deck)
        return HttpResponse.json(
          { error: { code: 'not_found', message: 'Not found' } },
          { status: 404 },
        )
      const body = (await request.json()) as { title: string }
      deck.title = body.title.trim()
      return HttpResponse.json({ deck: toDetail(deck) })
    }),

    http.post('/api/send/:space/:id/move', async ({ params, request }) => {
      const space = String(params.space)
      const id = String(params.id)
      const deck = find(space, id)
      if (!deck)
        return HttpResponse.json(
          { error: { code: 'not_found', message: 'Not found' } },
          { status: 404 },
        )
      const { toSpace } = (await request.json()) as { toSpace: string }
      decks.delete(`${space}/${id}`)
      deck.space = toSpace
      decks.set(`${toSpace}/${id}`, deck)
      return HttpResponse.json({ deck: toDetail(deck) })
    }),

    http.delete('/api/send/:space/:id', ({ params }) => {
      decks.delete(`${String(params.space)}/${String(params.id)}`)
      return new HttpResponse(null, { status: 204 })
    }),

    http.post('/api/send/:space/:id/links', async ({ params, request }) => {
      const deck = find(String(params.space), String(params.id))
      if (!deck)
        return HttpResponse.json(
          { error: { code: 'not_found', message: 'Not found' } },
          { status: 404 },
        )
      const body = (await request.json()) as {
        name: string
        requireEmail?: boolean
        passcode?: string | null
        expiresAt?: string | null
        allowDownload?: boolean
      }
      const link: DeckLinkView = {
        id: `01JDEMO0000000000SENDL${String(++seq).padStart(4, '0')}`,
        name: body.name.trim(),
        token: `demo-link-${seq}`,
        url: `/d/demo-link-${seq}`,
        active: true,
        expired: false,
        requireEmail: body.requireEmail ?? true,
        hasPasscode: Boolean(body.passcode),
        expiresAt: body.expiresAt ?? null,
        allowDownload: body.allowDownload ?? false,
        created: new Date().toISOString(),
        createdBy: emailOf(request),
        visits: 0,
        lastViewedAt: null,
      }
      deck.links = [link, ...deck.links]
      deck.linkCount = deck.links.length
      deck.activeLinkCount = deck.links.filter((l) => l.active).length
      deck.passcodes[link.id] = body.passcode || null
      return HttpResponse.json({ deck: toDetail(deck), link })
    }),

    http.patch('/api/send/:space/:id/links/:linkId', async ({ params, request }) => {
      const deck = find(String(params.space), String(params.id))
      if (!deck)
        return HttpResponse.json(
          { error: { code: 'not_found', message: 'Not found' } },
          { status: 404 },
        )
      const link = deck.links.find((l) => l.id === String(params.linkId))
      if (!link)
        return HttpResponse.json(
          { error: { code: 'not_found', message: 'Not found' } },
          { status: 404 },
        )
      const body = (await request.json()) as Partial<DeckLinkView> & { passcode?: string | null }
      if (body.name !== undefined) link.name = body.name
      if (body.active !== undefined) link.active = body.active
      if (body.requireEmail !== undefined) link.requireEmail = body.requireEmail
      if (body.allowDownload !== undefined) link.allowDownload = body.allowDownload
      if (body.expiresAt !== undefined) link.expiresAt = body.expiresAt
      if (body.passcode !== undefined) {
        deck.passcodes[link.id] = body.passcode || null
        link.hasPasscode = Boolean(body.passcode)
      }
      deck.activeLinkCount = deck.links.filter((l) => l.active).length
      return HttpResponse.json({ deck: toDetail(deck) })
    }),

    http.delete('/api/send/:space/:id/links/:linkId', ({ params }) => {
      const deck = find(String(params.space), String(params.id))
      if (!deck)
        return HttpResponse.json(
          { error: { code: 'not_found', message: 'Not found' } },
          { status: 404 },
        )
      deck.links = deck.links.filter((l) => l.id !== String(params.linkId))
      deck.linkCount = deck.links.length
      deck.activeLinkCount = deck.links.filter((l) => l.active).length
      return HttpResponse.json({ deck: toDetail(deck) })
    }),

    http.get('/api/send-view/:token', ({ params }) => {
      const found = findByToken(String(params.token))
      if (!found) {
        return HttpResponse.json(
          { error: { code: 'not_found', message: 'No such link' } },
          { status: 404 },
        )
      }
      if (!found.link.active) {
        return HttpResponse.json(
          { error: { code: 'not_found', message: 'This link has been turned off' } },
          { status: 410 },
        )
      }
      const view: PublicDeckView = {
        status: 'locked',
        title: found.deck.title,
        orgName: 'Fieldwork',
        version: found.deck.version,
        pageCount: found.deck.pageCount,
        pages: found.deck.versions[0]?.pages ?? [],
        allowDownload: found.link.allowDownload,
        requireEmail: found.link.requireEmail,
        requirePasscode: found.link.hasPasscode,
        viewerEmail: null,
        visitId: null,
      }
      return HttpResponse.json(view)
    }),

    http.post('/api/send-view/:token/track', () => HttpResponse.json({ ok: true })),
  ]
}
