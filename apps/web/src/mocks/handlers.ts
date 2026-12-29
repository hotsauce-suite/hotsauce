import { type AnyHandler, delay, HttpResponse, http, ws } from 'msw'
import type { Connection } from '../api/oauth'
import type { Author, CommitResult, Me, ServerEvent } from '../api/types'
import { assistantHandlers } from './assistantHandlers'
import { boardHandlers, FakeBoards, seedBoards } from './boardHandlers'
import { bookingHandlers } from './bookingHandlers'
import { breakHandlers } from './breakHandlers'
import { briefcastHandlers, FakeBriefcasts } from './briefcastHandlers'
import { briefHandlers, FakeBriefs } from './briefHandlers'
import { checkinHandlers } from './checkinHandlers'
import { clipHandlers, FakeClips, seedClips } from './clipHandlers'
import { commentHandlers } from './commentHandlers'
import { dictationHandlers } from './dictationHandlers'
import { FakeMeetings } from './fakeMeetings'
import { FakeRepo, type FakeUser } from './fakeRepo'
import { FakeFiles, fileHandlers, seedFiles } from './fileHandlers'
import { FakeForms, formAnswerTable, formHandlers, seedForms } from './formHandlers'
import { googleDriveHandlers } from './googleDriveHandlers'
import { FakeLinks, linkHandlers, seedFakeLinks } from './linkHandlers'
import { meetingHandlers } from './meetingHandlers'
import { FakeNotes, noteHandlers } from './noteHandlers'
import { FakePages, pageHandlers, seedPages } from './pageHandlers'
import { peopleHandlers } from './peopleHandlers'
import { recapHandlers } from './recapHandlers'
import { recipeHandlers } from './recipeHandlers'
import { seed, seedPersonal } from './seed'
import { sendHandlers } from './sendHandlers'
import { FakeSign, seedSign, signHandlers } from './signHandlers'
import { slideHandlers } from './slideHandlers'
import { FakeTables, seedTables, tableHandlers } from './tableHandlers'
import { FakeTasks, seedTasksOnce, taskHandlers } from './taskHandlers'
import { themeHandlers } from './themeHandlers'
import { FakeTidy, tidyHandlers } from './tidyHandlers'
import { todayHandlers } from './todayHandlers'
import { type FakeTour, type TourMode, tourHandlers } from './tourHandlers'
import { wikiLinkHandlers } from './wikiLinkHandlers'
import { writeOutHandlers } from './writeOutHandlers'

const ALLOWED_DOMAIN = 'example.test'
const MAX_ASSET_BYTES = 10 * 1024 * 1024

function userFromEmail(email: string): FakeUser {
  const local = email.split('@')[0] ?? email
  const name = local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join(' ')
  return { email, name: name || local, handle: local.toLowerCase().replace(/[^a-z0-9-]/g, '-') }
}

interface MockToken {
  id: string
  name: string
  hint: string
  createdAt: string
  lastUsedAt: string | null
  email: string
}
const publicToken = ({ email: _email, ...t }: MockToken) => t

/** What an image's first bytes say it is, as the server reads them. */
function mockPhotoType(bytes: Uint8Array): string | null {
  const starts = (sig: number[], at = 0) => sig.every((b, i) => bytes[at + i] === b)
  if (starts([0x89, 0x50, 0x4e, 0x47])) return 'image/png'
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp'
  return null
}

const error = (status: number, code: string, message: string) =>
  HttpResponse.json({ error: { code, message } }, { status })

export interface MockApi {
  repo: FakeRepo
  meetings: FakeMeetings
  tasks: FakeTasks
  notes: FakeNotes
  boards: FakeBoards
  files: FakeFiles
  forms: FakeForms
  links: FakeLinks
  clips: FakeClips
  tables: FakeTables
  pages: FakePages
  /** The first-run tour's seen flag; tests flip it to see the welcome card. */
  tour: FakeTour
  handlers: AnyHandler[]
  /** Pushes a server event to every authenticated socket, like the real broadcaster. */
  broadcast: (event: ServerEvent) => void
  /** Drops a meeting's audio sockets, as a network failure would. */
  dropMeetingSockets: (sessionId: string) => void
}

// One link per page: every ws.link() adds a listener to MSW's shared BroadcastChannel.
const socket = ws.link(new URL('/ws', window.location.origin).href.replace(/^http/, 'ws'))

function createHandlers(
  repo: FakeRepo,
  meetings: FakeMeetings,
  tasks: FakeTasks,
  notes: FakeNotes,
  work: {
    boards: FakeBoards
    files: FakeFiles
    forms: FakeForms
    links: FakeLinks
    clips: FakeClips
    tables: FakeTables
    pages: FakePages
    tidy: FakeTidy
  },
  latencyMs: number,
  seeded: boolean,
): Omit<
  MockApi,
  | 'repo'
  | 'meetings'
  | 'tasks'
  | 'notes'
  | 'boards'
  | 'files'
  | 'forms'
  | 'links'
  | 'clips'
  | 'tables'
  | 'pages'
  | 'tour'
> {
  const ready = new Set<{ send: (data: string) => void }>()

  const broadcast = (event: ServerEvent) => {
    for (const client of ready) client.send(JSON.stringify(event))
  }

  const wait = () => (latencyMs > 0 ? delay(latencyMs) : Promise.resolve())

  /** Authenticates like the dev server: header email, domain lock, personal space provisioning. */
  function principal(request: Request): FakeUser | Response {
    const email = request.headers.get('x-hearth-dev-user')?.trim().toLowerCase()
    const bearer = request.headers.get('authorization')
    if (!email && !bearer) return error(401, 'unauthorized', 'Sign in to continue')
    const user = userFromEmail(email ?? `ada@${ALLOWED_DOMAIN}`)
    if (!user.email.endsWith(`@${ALLOWED_DOMAIN}`)) {
      return error(403, 'domain_not_allowed', `Only ${ALLOWED_DOMAIN} accounts are allowed`)
    }
    seedPersonal(repo, user)
    return user
  }

  const authorOf = (user: FakeUser): Author => ({ name: user.name, email: user.email })

  const canAccess = (user: FakeUser, space: string) => space === 'team' || space === user.handle

  type Resolver = (args: {
    request: Request
    user: FakeUser
    space: string
    url: URL
  }) => Response | Promise<Response>

  /** Wraps a /api/spaces/:space route with latency, auth and the space check. */
  const spaceRoute =
    (resolve: Resolver) =>
    async ({ request, params }: { request: Request; params: Record<string, unknown> }) => {
      await wait()
      const user = principal(request)
      if (user instanceof Response) return user
      const space = String(params.space)
      if (!canAccess(user, space)) return error(403, 'forbidden', 'You cannot open this space')
      return resolve({ request, user, space, url: new URL(request.url) })
    }

  const commitResponse = (result: CommitResult) =>
    HttpResponse.json(result, { status: result.status === 'conflict' ? 409 : 200 })

  const afterCommit = (space: string, paths: string[]) =>
    broadcast({ type: 'changed', space, headOid: repo.space(space).headOid(), paths })

  const socketHandler = socket.addEventListener('connection', ({ client }) => {
    const timer = setTimeout(() => {
      if (!ready.has(client)) client.close(4401, 'auth timeout')
    }, 5000)
    client.addEventListener('message', (event) => {
      if (ready.has(client)) return
      let message: { type?: string; devUser?: unknown; token?: unknown } = {}
      try {
        message = JSON.parse(String(event.data))
      } catch {
        // Falls through to the failure below.
      }
      const email = typeof message.devUser === 'string' ? message.devUser : null
      const authed =
        message.type === 'auth' &&
        (typeof message.token === 'string' || email?.endsWith(`@${ALLOWED_DOMAIN}`) === true)
      clearTimeout(timer)
      if (!authed) {
        client.close(4401, 'unauthorized')
        return
      }
      ready.add(client)
      client.send(JSON.stringify({ type: 'ready' }))
    })
    client.addEventListener('close', () => {
      clearTimeout(timer)
      ready.delete(client)
    })
  })

  // Access tokens live as long as this mock API (one test, or one page load).
  const mockTokens: MockToken[] = []
  const mockPhotos = new Map<
    string,
    { type: string; bytes: Uint8Array<ArrayBuffer>; tag: string }
  >()
  let mockPhotoTag = 0
  const mockPhotoUrl = (email: string): string | null => {
    const photo = mockPhotos.get(email)
    return photo ? `/api/members/${encodeURIComponent(email)}/photo?v=${photo.tag}` : null
  }
  const mockConnections: Connection[] = [
    {
      id: 'conn_demo',
      clientName: 'Claude',
      redirectHost: 'claude.ai',
      createdAt: new Date(Date.now() - 6 * 86_400_000).toISOString(),
      lastUsedAt: new Date(Date.now() - 3_600_000).toISOString(),
      access: 'full',
    },
    {
      id: 'conn_team_chat',
      clientName: 'Team chat',
      redirectHost: 'chat.example.com',
      createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      lastUsedAt: new Date(Date.now() - 600_000).toISOString(),
      access: 'team-read',
    },
  ]

  const seasonal = new Map<string, Me['settings']['seasonal']>()
  const recapBannerDismissed = new Map<string, Set<number>>()
  const handlers: AnyHandler[] = [
    socketHandler,

    // VITE_MOCK_AUTH_MODE=clerk shows the Clerk sign-in against the mock (API calls stay dev-authed).
    http.get('/api/health', () =>
      HttpResponse.json({
        ok: true,
        authMode: import.meta.env.VITE_MOCK_AUTH_MODE === 'clerk' ? 'clerk' : 'dev',
        setupRequired: false,
        productName: 'Hotsauce',
        orgName: 'Acme',
        clerkPublishableKey: null,
        chatUrl: 'https://chat.example.test',
        signInDomain: 'example.test',
        features: { ai: true, transcription: true, chatSearch: true },
        version: import.meta.env.MODE === 'demo' ? '0.97.0' : '0.8.0',
      }),
    ),

    // The default brand: no overrides, so the app keeps its own look.
    http.get('/api/org/brand', () =>
      HttpResponse.json({
        productName: 'Hotsauce',
        orgName: 'Acme',
        primary: '#c63d19',
        accent: '#ee9a46',
        neutral: 'warm',
        fonts: {
          choice: 'classic',
          label: 'Fraunces + IBM Plex Sans',
          display: 'Fraunces',
          ui: 'IBM Plex Sans',
        },
        defaultTheme: 'system',
        logoUrl: null,
        markUrl: null,
        voice: '',
        updatedAt: null,
      }),
    ),

    http.get('/api/feedback/status', () => HttpResponse.json({ enabled: false })),

    http.get('/api/me', async ({ request }) => {
      await wait()
      const user = principal(request)
      if (user instanceof Response) return user
      const me: Me = {
        principal: {
          userId: `user_${user.handle}`,
          email: user.email,
          name: user.name,
          handle: user.handle,
          isAdmin: false,
        },
        spaces: [
          { name: 'team', kind: 'team', label: 'Team' },
          { name: user.handle, kind: 'personal', label: 'Personal' },
        ],
        settings: {
          idleCommitMs: repo.idleCommitMs,
          deviceCopies,
          seasonal: seasonal.get(user.email) ?? null,
          recapBannerDismissedYears: [...(recapBannerDismissed.get(user.email) ?? [])].sort(
            (a, b) => a - b,
          ),
        },
        photo: mockPhotoUrl(user.email),
      }
      return HttpResponse.json(me)
    }),

    http.put('/api/me/seasonal', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const { choice } = (await request.json()) as { choice: Me['settings']['seasonal'] }
      seasonal.set(user.email, choice)
      return HttpResponse.json({ choice })
    }),

    http.post('/api/me/recap-banner/dismiss', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const { year } = (await request.json()) as { year?: unknown }
      if (typeof year !== 'number' || !Number.isInteger(year) || year < 2000 || year > 2100) {
        return error(400, 'bad_request', 'Invalid year')
      }
      const years = recapBannerDismissed.get(user.email) ?? new Set<number>()
      years.add(year)
      recapBannerDismissed.set(user.email, years)
      return HttpResponse.json({ dismissedYears: [...years].sort((a, b) => a - b) })
    }),

    // Profile photos, kept in memory per page (the server keeps them in its account store).
    http.put('/api/me/photo', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const bytes = new Uint8Array(await request.arrayBuffer())
      const type = mockPhotoType(bytes)
      if (!type) {
        return error(400, 'bad_request', 'A profile photo must be a JPEG, PNG or WebP image')
      }
      mockPhotos.set(user.email, { type, bytes, tag: (++mockPhotoTag).toString(16) })
      return HttpResponse.json({ photo: mockPhotoUrl(user.email) })
    }),
    http.delete('/api/me/photo', ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      mockPhotos.delete(user.email)
      return HttpResponse.json({ photo: null })
    }),
    http.get('/api/members/photos', ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const photos: Record<string, string> = {}
      for (const email of mockPhotos.keys()) photos[email] = mockPhotoUrl(email) as string
      return HttpResponse.json({ photos })
    }),
    http.get('/api/members/:email/photo', ({ request, params }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const photo = mockPhotos.get(String(params.email).toLowerCase())
      if (!photo) return error(404, 'not_found', 'No photo')
      return new HttpResponse(photo.bytes, { headers: { 'content-type': photo.type } })
    }),

    // Access tokens (ARCHITECTURE §8.1), kept in memory per page.
    http.get('/api/tokens', ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      return HttpResponse.json(mockTokens.filter((t) => t.email === user.email).map(publicToken))
    }),
    http.post('/api/tokens', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const { name } = (await request.json()) as { name?: string }
      if (!name?.trim()) return error(400, 'bad_request', 'A token name is 1 to 80 characters')
      const token = `hth_mock${crypto.randomUUID().replaceAll('-', '')}`
      const entry = {
        id: crypto.randomUUID(),
        name: name.trim(),
        hint: token.slice(-4),
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
        email: user.email,
      }
      mockTokens.push(entry)
      return HttpResponse.json({ ...publicToken(entry), token }, { status: 201 })
    }),
    http.delete('/api/tokens/:id', ({ request, params }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const i = mockTokens.findIndex((t) => t.id === params.id && t.email === user.email)
      if (i === -1) return error(404, 'not_found', 'No such token')
      mockTokens.splice(i, 1)
      return new HttpResponse(null, { status: 204 })
    }),

    // Apps connected by signing in (ARCHITECTURE §8.4): the demo shows one, kept in memory.
    http.get('/api/oauth/connections', ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      return HttpResponse.json(mockConnections)
    }),
    http.delete('/api/oauth/connections/:id', ({ request, params }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const i = mockConnections.findIndex((c) => c.id === params.id)
      if (i === -1) return error(404, 'not_found', 'No such connection')
      mockConnections.splice(i, 1)
      return new HttpResponse(null, { status: 204 })
    }),

    http.get(
      '/api/spaces/:space/tree',
      spaceRoute(({ space, url }) =>
        HttpResponse.json(repo.space(space).list(url.searchParams.get('dir') ?? '')),
      ),
    ),

    http.get(
      '/api/spaces/:space/file',
      spaceRoute(({ space, url }) => {
        const path = url.searchParams.get('path') ?? ''
        const file = repo.read(space, path, url.searchParams.get('ref') ?? undefined)
        return file ? HttpResponse.json(file) : error(404, 'not_found', `No file at ${path}`)
      }),
    ),

    http.put(
      '/api/spaces/:space/file',
      spaceRoute(async ({ request, space, user }) => {
        const body = (await request.json()) as {
          path: string
          content: string
          baseBlobOid?: string
          label?: string
          message?: string
          createOnly?: boolean
        }
        if (body.createOnly && repo.read(space, body.path)) {
          return error(409, 'conflict', `${body.path} already exists`)
        }
        const result = repo.put(space, body, authorOf(user))
        if (result.status === 'conflict') {
          broadcast({ type: 'conflict', space, path: body.path, ref: result.conflictRef })
        } else afterCommit(space, [body.path])
        return commitResponse(result)
      }),
    ),

    http.post(
      '/api/spaces/:space/import',
      spaceRoute(async ({ request, space, user }) => {
        const { files } = (await request.json()) as {
          files: Array<{ path: string; content: string }>
        }
        const result = repo.create(space, files, authorOf(user))
        afterCommit(
          space,
          result.files.map((f) => f.path),
        )
        return HttpResponse.json(result)
      }),
    ),

    http.delete(
      '/api/spaces/:space/file',
      spaceRoute(async ({ request, space, user }) => {
        const { path } = (await request.json()) as { path: string }
        const result = repo.remove(space, path, authorOf(user))
        if (!result) return error(404, 'not_found', `No file at ${path}`)
        afterCommit(space, [path])
        return HttpResponse.json(result)
      }),
    ),

    http.post(
      '/api/spaces/:space/move',
      spaceRoute(async ({ request, space, user }) => {
        const { from, to } = (await request.json()) as { from: string; to: string }
        const result = repo.move(space, from, to, authorOf(user))
        if (!result) return error(400, 'bad_request', `Cannot move ${from} to ${to}`)
        afterCommit(space, [from, to])
        return HttpResponse.json(result)
      }),
    ),

    http.post(
      '/api/spaces/:space/share-to-team',
      spaceRoute(async ({ request, space, user }) => {
        const { path, toFolder } = (await request.json()) as { path: string; toFolder: string }
        if (space === 'team') return error(400, 'bad_request', 'Already in the team space')
        const result = repo.shareToTeam(space, path, toFolder, authorOf(user))
        if (!result) return error(404, 'not_found', `No file at ${path}`)
        afterCommit(space, [path])
        afterCommit('team', [result.teamPath])
        return HttpResponse.json(result)
      }),
    ),

    http.post(
      '/api/spaces/:space/folder',
      spaceRoute(async ({ request, space, user }) => {
        const { path } = (await request.json()) as { path: string }
        const result = repo.createFolder(space, path, authorOf(user))
        afterCommit(space, [`${path}/.gitkeep`])
        return HttpResponse.json(result)
      }),
    ),

    http.get(
      '/api/spaces/:space/history',
      spaceRoute(({ space, url }) => {
        const limit = Number(url.searchParams.get('limit') ?? 50)
        return HttpResponse.json(repo.history(space, url.searchParams.get('path') ?? '', limit))
      }),
    ),

    http.get(
      '/api/spaces/:space/show',
      spaceRoute(({ space, url }) => {
        const content = repo
          .space(space)
          .contentAt(url.searchParams.get('oid') ?? '', url.searchParams.get('path') ?? '')
        return content === null
          ? error(404, 'not_found', 'No such version')
          : HttpResponse.json({ content })
      }),
    ),

    http.get(
      '/api/spaces/:space/diff',
      spaceRoute(({ space, url }) => {
        const q = (key: string) => url.searchParams.get(key) ?? ''
        return HttpResponse.json({ diff: repo.diff(space, q('from'), q('to'), q('path')) })
      }),
    ),

    http.post(
      '/api/spaces/:space/restore',
      spaceRoute(async ({ request, space, user }) => {
        const { oid, path } = (await request.json()) as { oid: string; path: string }
        const result = repo.restore(space, oid, path, authorOf(user))
        if (!result) return error(404, 'not_found', 'No such version')
        afterCommit(space, [path])
        return commitResponse(result)
      }),
    ),

    http.get(
      '/api/spaces/:space/conflicts',
      spaceRoute(({ space }) => HttpResponse.json(repo.listConflicts(space))),
    ),

    http.get(
      '/api/spaces/:space/conflict',
      spaceRoute(({ space, url }) => {
        const detail = repo.conflict(space, url.searchParams.get('ref') ?? '')
        return detail ? HttpResponse.json(detail) : error(404, 'not_found', 'No such conflict')
      }),
    ),

    http.post(
      '/api/spaces/:space/conflict/resolve',
      spaceRoute(async ({ request, space, user }) => {
        const { ref, content } = (await request.json()) as { ref: string; content: string }
        const path = repo.conflict(space, ref)?.path
        const result = repo.resolve(space, ref, content, authorOf(user))
        if (!result || !path) return error(404, 'not_found', 'No such conflict')
        afterCommit(space, [path])
        return commitResponse(result)
      }),
    ),

    http.post(
      '/api/spaces/:space/assets',
      spaceRoute(async ({ request, space }) => {
        const form = await request.formData()
        // Several `file` fields are one upload, answered as `{ paths }` in order.
        // Not `instanceof File`: under test the parsed form's files come from another realm.
        const files = form.getAll('file').filter((f): f is File => typeof f !== 'string')
        if (files.length === 0) return error(400, 'bad_request', 'Expected a file field')
        if (files.some((file) => file.size > MAX_ASSET_BYTES)) {
          return error(413, 'too_large', 'Images must be 10 MB or smaller')
        }
        const paths: string[] = []
        for (const file of files) {
          const bytes = await file.arrayBuffer()
          paths.push(
            repo.uploadAsset(space, file.name, bytes, file.type || 'application/octet-stream'),
          )
        }
        afterCommit(space, paths)
        return HttpResponse.json(paths.length === 1 ? { path: paths[0] } : { paths })
      }),
    ),

    http.get(
      '/api/spaces/:space/raw',
      spaceRoute(({ space, url }) => {
        const path = url.searchParams.get('path') ?? ''
        const asset = repo.space(space).binaries.get(path)
        if (asset) return new HttpResponse(asset.bytes, { headers: { 'content-type': asset.type } })
        const text = repo.space(space).files.get(path)
        return text === undefined
          ? error(404, 'not_found', `No file at ${path}`)
          : new HttpResponse(text, { headers: { 'content-type': 'text/plain' } })
      }),
    ),

    http.get('/api/search', async ({ request }) => {
      await wait()
      const user = principal(request)
      if (user instanceof Response) return user
      const url = new URL(request.url)
      const spaces = (url.searchParams.get('spaces') ?? '')
        .split(',')
        .filter((s) => s && canAccess(user, s))
      return HttpResponse.json(repo.search(url.searchParams.get('q') ?? '', spaces))
    }),

    // Chat rooms read for context (docs/PLAN-chat-context.md): a few demo messages, no live chat.
    http.get('/api/chat/search', async ({ request }) => {
      await wait()
      const user = principal(request)
      if (user instanceof Response) return user
      const words = (new URL(request.url).searchParams.get('q') ?? '')
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 1)
      if (words.length === 0) return HttpResponse.json([])
      const hits = DEMO_CHAT.filter((m) => words.every((w) => m.text.toLowerCase().includes(w)))
      return HttpResponse.json(
        hits.map((m) => ({
          ...m,
          snippet: m.text.replace(
            new RegExp(`(${words.map(escapeRe).join('|')})`, 'gi'),
            '\u0002$1\u0003',
          ),
          url: '',
        })),
      )
    }),

    http.get('/api/recents', ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      return HttpResponse.json(repo.recents.get(user.email) ?? [])
    }),

    http.post('/api/recents', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const { space, path } = (await request.json()) as { space: string; path: string }
      repo.addRecent(user.email, space, path)
      return HttpResponse.json({ ok: true })
    }),

    http.get('/api/stars', ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      return HttpResponse.json(repo.stars.get(user.email) ?? [])
    }),

    http.post('/api/stars', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const body = (await request.json()) as { space: string; path: string; starred: boolean }
      repo.setStar(user.email, body.space, body.path, body.starred)
      return HttpResponse.json({ ok: true })
    }),

    http.get('/api/pins', ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      return HttpResponse.json({ pins: repo.pins.get(user.email) ?? null })
    }),

    http.put('/api/pins', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const { pins } = (await request.json()) as { pins: string[] }
      repo.pins.set(user.email, pins)
      return HttpResponse.json({ pins })
    }),

    http.get('/api/phone-pins', ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      return HttpResponse.json({ pins: repo.phonePins.get(user.email) ?? null })
    }),

    http.put('/api/phone-pins', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const { pins } = (await request.json()) as { pins: string[] }
      if (pins.length > 5 || new Set(pins).size !== pins.length) {
        return HttpResponse.json({ error: 'bad_request' }, { status: 400 })
      }
      repo.phonePins.set(user.email, pins)
      return HttpResponse.json({ pins })
    }),
  ]

  // Before the meetings routes: ticking a meeting's action item is recorded here first.
  handlers.push(...taskHandlers({ tasks, latencyMs, principal, broadcast, seeded }))
  handlers.push(...noteHandlers({ notes, latencyMs, principal, broadcast, seeded }))

  const meetingRoutes = meetingHandlers({
    repo,
    meetings,
    files: work.files,
    latencyMs,
    principal,
    afterCommit,
    userFromEmail,
  })
  handlers.push(...meetingRoutes.handlers)
  handlers.push(...dictationHandlers({ principal }))
  handlers.push(...boardHandlers({ boards: work.boards, latencyMs, principal, seeded }))
  handlers.push(...fileHandlers({ files: work.files, latencyMs, principal }))
  handlers.push(...googleDriveHandlers(work.files, principal, latencyMs))
  handlers.push(...formHandlers({ forms: work.forms, files: work.files, latencyMs, principal }))
  const sign = new FakeSign()
  if (seeded) seedSign(sign, work.files)
  handlers.push(...signHandlers({ sign, files: work.files, latencyMs, principal }))
  handlers.push(...sendHandlers({ latencyMs, principal }))
  handlers.push(
    ...linkHandlers({ links: work.links, files: work.files, repo, latencyMs, principal }),
  )
  handlers.push(...clipHandlers({ clips: work.clips, latencyMs, principal }))
  handlers.push(
    ...tidyHandlers({
      tidy: work.tidy,
      links: work.links,
      tasks,
      files: work.files,
      latencyMs,
      seeded,
      principal,
    }),
  )
  handlers.push(
    ...tableHandlers({
      tables: work.tables,
      latencyMs,
      principal,
      seeded,
      answerTable: (user, space, id) => formAnswerTable(work.forms, user, space, id),
    }),
  )
  handlers.push(...pageHandlers({ pages: work.pages, latencyMs, principal, seeded }))
  handlers.push(...todayHandlers())
  handlers.push(...breakHandlers())
  handlers.push(...recipeHandlers())
  handlers.push(...writeOutHandlers({ latencyMs }))
  handlers.push(...themeHandlers({ principal, latencyMs }))
  handlers.push(...slideHandlers({ principal, latencyMs }))
  handlers.push(...checkinHandlers({ principal }))
  handlers.push(
    ...commentHandlers({
      repo,
      latencyMs,
      seeded,
      principal,
      broadcast,
      taskTitle: (path) =>
        tasks.tasks.get(tasks.key('team', path.slice('tasks/'.length, -'.md'.length)))?.title ??
        null,
      dueTasks: (user, date) => {
        seedTasksOnce(tasks, user)
        return [...tasks.tasks.values()]
          .filter((t) => t.status === 'open' && t.due && t.due.slice(0, 10) <= date)
          .map((t) => tasks.view(t, user))
          .filter((t) => t.mine)
          .map((t) => ({
            space: t.space,
            id: t.id,
            title: t.title,
            due: t.due ?? date,
            repeats: !!t.recur,
          }))
      },
      completeTask: (space, id, user) => {
        const t = tasks.tasks.get(tasks.key(space, id))
        if (t) {
          t.status = 'done'
          t.completed = new Date().toISOString()
          t.completedBy = user.email
        }
      },
      teamTaskPaths: (user) => {
        seedTasksOnce(tasks, user)
        return [...tasks.tasks.values()]
          .filter((t) => t.space === 'team')
          .map((t) => `tasks/${t.id}.md`)
      },
    }),
  )
  handlers.push(...assistantHandlers({ repo, principal, latencyMs }))
  handlers.push(...peopleHandlers())
  handlers.push(
    ...wikiLinkHandlers({
      repo,
      principal,
      authorOf,
      put: (space, body, author) => {
        const result = repo.put(space, body, author)
        afterCommit(space, [body.path])
        return result
      },
    }),
  )
  handlers.push(...bookingHandlers())
  handlers.push(
    ...briefHandlers({
      briefs: new FakeBriefs(),
      latencyMs,
      principal,
      meetingCount: (user) => meetings.list(['team', user.handle], {}).length,
    }),
  )
  handlers.push(...recapHandlers({ latencyMs, principal }))
  handlers.push(
    ...briefcastHandlers({
      briefcasts: new FakeBriefcasts(),
      latencyMs,
      principal,
      meetingCount: (user) => meetings.list(['team', user.handle], {}).length,
    }),
  )

  let publicShareLinks = false
  let deviceCopies = true
  const shareStates = new Map<
    string,
    {
      token: string
      url: string
      link: { anyone: boolean; expiresAt: string | null; ended: boolean }
    }
  >()
  handlers.push(
    http.get('/api/sharing', ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      return HttpResponse.json({ publicShareLinks })
    }),
    http.put('/api/sharing', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const body = (await request.json().catch(() => ({}))) as { publicShareLinks?: boolean }
      if (typeof body.publicShareLinks === 'boolean') publicShareLinks = body.publicShareLinks
      return HttpResponse.json({ publicShareLinks })
    }),
    http.put('/api/device-copies', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const body = (await request.json().catch(() => ({}))) as { deviceCopies?: boolean }
      if (typeof body.deviceCopies === 'boolean') deviceCopies = body.deviceCopies
      return HttpResponse.json({ deviceCopies })
    }),
    http.get('/api/shares', ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const url = new URL(request.url)
      const key = `${url.searchParams.get('space') ?? ''}/${url.searchParams.get('path') ?? ''}`
      return HttpResponse.json(shareStates.get(key) ?? { token: null, url: null, link: null })
    }),
    http.post('/api/shares', async ({ request }) => {
      const user = principal(request)
      if (user instanceof Response) return user
      const body = (await request.json().catch(() => ({}))) as {
        space?: string
        path?: string
        on?: boolean
        anyone?: boolean
        expiresDays?: number
      }
      const key = `${body.space ?? ''}/${body.path ?? ''}`
      if (!body.on) {
        shareStates.delete(key)
        return HttpResponse.json({ token: null, url: null, link: null })
      }
      const existing = shareStates.get(key)
      const token = existing?.token ?? `demo_${Math.random().toString(36).slice(2, 12)}`
      const days = body.expiresDays === undefined ? 30 : body.expiresDays
      const expiresAt = days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null
      const state = {
        token,
        url: `/s/${token}`,
        link: { anyone: Boolean(body.anyone && publicShareLinks), expiresAt, ended: false },
      }
      shareStates.set(key, state)
      return HttpResponse.json(state)
    }),
  )

  return { handlers, broadcast, dropMeetingSockets: meetingRoutes.dropSockets }
}

export function createMockApi(
  opts: { latencyMs?: number; seeded?: boolean; tour?: TourMode } = {},
): MockApi {
  const repo = new FakeRepo()
  if (opts.seeded ?? true) seed(repo)
  const meetings = new FakeMeetings(repo)
  const tasks = new FakeTasks(repo)
  const notes = new FakeNotes()
  const seeded = opts.seeded ?? true
  const work = {
    boards: new FakeBoards(),
    files: new FakeFiles(),
    forms: new FakeForms(),
    links: new FakeLinks(),
    clips: new FakeClips(),
    tables: new FakeTables(),
    pages: new FakePages(),
    tidy: new FakeTidy(),
  }
  if (seeded) {
    seedClips(work.clips)
    seedTables(work.tables)
    seedPages(work.pages)
    seedBoards(work.boards)
    seedFiles(work.files)
    seedForms(work.forms)
    seedFakeLinks(work.links, work.files)
  }
  const api = createHandlers(repo, meetings, tasks, notes, work, opts.latencyMs ?? 0, seeded)
  const tour = tourHandlers(opts.tour ?? 'seen')
  return {
    repo,
    meetings,
    tasks,
    notes,
    ...work,
    ...api,
    tour: tour.tour,
    handlers: [...tour.handlers, ...api.handlers],
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What the demo's team said in its chat, for ⌘K's "In chat" group. */
const DEMO_CHAT = [
  {
    room: 'General',
    id: 'demo-1',
    author: 'Priya Natarajan',
    createdAt: '2026-11-12T15:04:00.000Z',
    text: 'The posting for the assay scientist role is in Docs. Comments by Wednesday please.',
  },
  {
    room: 'General',
    id: 'demo-2',
    author: 'Sam Okafor',
    createdAt: '2026-11-13T10:22:00.000Z',
    text: 'Acme pricing call moved to Thursday at 2. Notes will be in Meetings.',
  },
  {
    room: 'Pilots',
    id: 'demo-3',
    author: 'Sam Okafor',
    createdAt: '2026-11-14T09:47:00.000Z',
    text: 'Decided: we rerun the Northwind pilot next week with the new barcode labels.',
  },
]
