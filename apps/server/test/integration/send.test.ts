import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { makeTestPdf } from '../../src/links/test-pdf.js'
import { FakeLLM, scriptedResponse } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, OutsideEditor, removeDir } from '../helpers/git.js'

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'

let root: string
let services: Services
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  root = await makeTempDir('hotsauce-send-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    ORG_NAME: 'Fieldwork',
    PUBLIC_URL: 'https://hotsauce.example.test',
  })
  services = createServices(config, { llm: new FakeLLM(scriptedResponse) })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await services.meetings.sessions.close()
  services.meetings.calendarSync?.cache.close()
  services.sendStore.close()
  services.shareLinks.close()
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

// biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by assertions
async function api<T = any>(
  method: string,
  path: string,
  opts: { as?: string; json?: unknown; status?: number } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'x-hearth-dev-user': opts.as ?? ALICE }
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  const res = await app.request(path, {
    method,
    headers,
    ...(opts.json !== undefined ? { body: JSON.stringify(opts.json) } : {}),
  })
  const text = await res.text()
  expect(res.status, `${method} ${path} → ${text}`).toBe(opts.status ?? 200)
  return (
    text && (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : text
  ) as T
}

function extractCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? ''
  const match = /hs_send_session=[^;]+/.exec(raw)
  expect(match, `expected hs_send_session cookie in "${raw}"`).toBeTruthy()
  return match?.[0] ?? ''
}

describe('Send (docs/PLAN-send.md Slice 1)', () => {
  it('uploads a PDF, gates viewing with email + passcode, tracks per-page time, and revokes on turn-off', async () => {
    const pdfBytes = makeTestPdf([
      ['Slide 1: Vision'],
      ['Slide 2: Traction'],
      ['Slide 3: Financials'],
    ])
    const form = new FormData()
    form.append(
      'file',
      new File([new Uint8Array(pdfBytes)], 'Series A.pdf', { type: 'application/pdf' }),
    )
    form.append('title', 'Series A Pitch Deck')

    const uploadRes = await app.request('/api/send/upload', {
      method: 'POST',
      headers: { 'x-hearth-dev-user': ALICE },
      body: form,
    })
    expect(uploadRes.status).toBe(200)
    const { deck } = (await uploadRes.json()) as {
      deck: {
        space: string
        id: string
        title: string
        pageCount: number
        links: Array<{ id: string; token: string; name: string }>
      }
    }
    expect(deck.space).toBe('alice')
    expect(deck.title).toBe('Series A Pitch Deck')
    expect(deck.pageCount).toBe(3)
    expect(deck.links).toHaveLength(1)

    // Bob cannot see Alice's personal deck.
    const bobList = await api<{ decks: unknown[] }>('GET', '/api/send', { as: BOB })
    expect(bobList.decks).toEqual([])
    await api('GET', `/api/send/${deck.space}/${deck.id}`, { as: BOB, status: 403 })

    // Create a passcode-protected link for Sequoia with download off.
    const created = await api<{
      link: { id: string; token: string; hasPasscode: boolean; allowDownload: boolean }
    }>('POST', `/api/send/${deck.space}/${deck.id}/links`, {
      json: {
        name: 'Sequoia Capital',
        requireEmail: true,
        passcode: 'pepper-2026',
        allowDownload: false,
      },
    })
    const { token, id: linkId } = created.link
    expect(created.link.hasPasscode).toBe(true)
    expect(created.link.allowDownload).toBe(false)
    // Passcode hash must never leak in API responses.
    expect(JSON.stringify(created)).not.toContain('pepper-2026')
    expect(JSON.stringify(created)).not.toContain('scrypt:')

    // Public GET returns locked metadata and does NOT record a visit or allow PDF access.
    const infoRes = await app.request(`/api/send-view/${token}`)
    expect(infoRes.status).toBe(200)
    const info = (await infoRes.json()) as {
      status: string
      title: string
      orgName: string
      requireEmail: boolean
      requirePasscode: boolean
      pageCount: number
    }
    expect(info.status).toBe('locked')
    expect(info.title).toBe('Series A Pitch Deck')
    expect(info.orgName).toBe('Fieldwork')
    expect(info.requireEmail).toBe(true)
    expect(info.requirePasscode).toBe(true)
    expect(info.pageCount).toBe(3)

    const pdfDenied = await app.request(`/api/send-view/${token}/pdf`)
    expect(pdfDenied.status).toBe(401)

    // Wrong passcode is refused with 403.
    const badPass = await app.request(`/api/send-view/${token}/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'sarah@sequoia.example', passcode: 'wrong' }),
    })
    expect(badPass.status).toBe(403)

    // Correct email + passcode unlocks and issues an HttpOnly viewer cookie.
    const unlockRes = await app.request(`/api/send-view/${token}/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'Sarah@Sequoia.Example', passcode: 'pepper-2026' }),
    })
    expect(unlockRes.status).toBe(200)
    const cookie = extractCookie(unlockRes)
    const unlocked = (await unlockRes.json()) as { status: string; viewerEmail: string }
    expect(unlocked.status).toBe('ready')
    expect(unlocked.viewerEmail).toBe('sarah@sequoia.example')

    // PDF inline stream works with cookie; download is blocked while allowDownload is false.
    const pdfOk = await app.request(`/api/send-view/${token}/pdf`, {
      headers: { cookie },
    })
    expect(pdfOk.status).toBe(200)
    expect(pdfOk.headers.get('content-type')).toBe('application/pdf')
    expect(pdfOk.headers.get('content-disposition')).toBeNull()

    const downloadBlocked = await app.request(`/api/send-view/${token}/pdf?download=1`, {
      headers: { cookie },
    })
    expect(downloadBlocked.status).toBe(403)

    // Track dwell time on slide 1 (JSON) and slide 3 (sendBeacon text/plain).
    const t1 = await app.request(`/api/send-view/${token}/track`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ page: 1, durationMs: 14_000 }),
    })
    expect(t1.status).toBe(200)

    const t3 = await app.request(`/api/send-view/${token}/track`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', cookie },
      body: JSON.stringify({ page: 3, durationMs: 42_000 }),
    })
    expect(t3.status).toBe(200)

    // Owner sees visit and slide-by-slide breakdown.
    const detail = await api<{
      deck: {
        analytics: {
          totalVisits: number
          uniqueViewers: number
          pages: Array<{ page: number; avgMs: number; views: number }>
          visits: Array<{ viewerEmail: string; completion: number; totalMs: number }>
        }
      }
    }>('GET', `/api/send/${deck.space}/${deck.id}`)
    expect(detail.deck.analytics.totalVisits).toBe(1)
    expect(detail.deck.analytics.uniqueViewers).toBe(1)
    expect(detail.deck.analytics.visits[0]?.viewerEmail).toBe('sarah@sequoia.example')
    expect(detail.deck.analytics.visits[0]?.completion).toBe(67)
    expect(detail.deck.analytics.visits[0]?.totalMs).toBe(56_000)
    expect(detail.deck.analytics.pages[0]).toEqual({
      page: 1,
      views: 1,
      totalMs: 14_000,
      avgMs: 14_000,
    })
    expect(detail.deck.analytics.pages[1]).toEqual({ page: 2, views: 0, totalMs: 0, avgMs: 0 })
    expect(detail.deck.analytics.pages[2]).toEqual({
      page: 3,
      views: 1,
      totalMs: 42_000,
      avgMs: 42_000,
    })

    // Enable download, then download succeeds and increments downloads count.
    await api('PATCH', `/api/send/${deck.space}/${deck.id}/links/${linkId}`, {
      json: { allowDownload: true },
    })
    const dlOk = await app.request(`/api/send-view/${token}/pdf?download=1`, {
      headers: { cookie },
    })
    expect(dlOk.status).toBe(200)
    expect(dlOk.headers.get('content-disposition')).toContain('attachment')

    // Turn link off → active session and public URL immediately return 410.
    await api('PATCH', `/api/send/${deck.space}/${deck.id}/links/${linkId}`, {
      json: { active: false },
    })
    const afterOff = await app.request(`/api/send-view/${token}/pdf`, { headers: { cookie } })
    expect(afterOff.status).toBe(410)
    const infoOff = await app.request(`/api/send-view/${token}`)
    expect(infoOff.status).toBe(410)
  })

  it('creates a deck from an existing Files PDF, moves it to Team with analytics intact, and guards send/** writes', async () => {
    const pdfBytes = makeTestPdf([['Page One'], ['Page Two']])
    // Ensure Alice's personal space exists first via GET /api/me.
    await api('GET', '/api/me')
    const stored = await services.files.storeFormFile(
      { name: 'alice', email: ALICE },
      {
        space: 'alice',
        folder: '',
        name: 'Board Update.pdf',
        mime: 'application/pdf',
        bytes: pdfBytes,
      },
    )

    const { deck } = await api<{
      deck: { space: string; id: string; title: string; links: Array<{ token: string }> }
    }>('POST', '/api/send', {
      json: { fileSpace: 'alice', fileId: stored.id },
    })
    expect(deck.title).toBe('Board Update')

    // Record one visit before moving to Team.
    const token = deck.links[0]!.token
    const unlock = await app.request(`/api/send-view/${token}/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'board@investor.example' }),
    })
    const cookie = extractCookie(unlock)
    await app.request(`/api/send-view/${token}/track`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ page: 1, durationMs: 9_000 }),
    })

    // Moving just the source keeps both previews and viewer permissions intact.
    await api('POST', `/api/files/item/alice/${stored.id}/move`, { json: { to: 'team' } })
    const pdfUrl = `/api/send-view/${token}/pdf`
    expect((await app.request(pdfUrl)).status).toBe(401)
    const pdf = await app.request(pdfUrl, { headers: { cookie } })
    expect(pdf.status).toBe(200)
    expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(new Uint8Array(pdfBytes))
    const download = await app.request(`${pdfUrl}?download=1`, { headers: { cookie } })
    expect(download.status).toBe(403)
    const preview = await app.request(`/api/send/${deck.space}/${deck.id}/source.pdf`, {
      headers: { 'x-hearth-dev-user': ALICE },
    })
    expect(preview.status).toBe(200)

    // Move to Team space; Bob can now see it AND its analytics survived the move.
    const moved = await api<{ deck: { space: string; id: string } }>(
      'POST',
      `/api/send/${deck.space}/${deck.id}/move`,
      { json: { toSpace: 'team' } },
    )
    expect(moved.deck.space).toBe('team')

    const bobView = await api<{
      deck: { analytics: { totalVisits: number } }
    }>('GET', `/api/send/team/${deck.id}`, { as: BOB })
    expect(bobView.deck.analytics.totalVisits).toBe(1)

    // Direct writes to send/** via Docs API are forbidden.
    await api('PUT', `/api/spaces/team/file`, {
      json: { path: `send/${deck.id}.md`, content: '# tampered' },
      status: 403,
    })

    // Deleting moves it to .trash and revokes sessions.
    await api('DELETE', `/api/send/team/${deck.id}`, { status: 204 })
    const gone = await app.request(`/api/send-view/${token}`)
    expect(gone.status).toBe(404)
  })

  it('scopes the viewer cookie to each link token and handles Unicode filenames on download', async () => {
    const pdfBytes = makeTestPdf([['Unicode Deck']])
    const form = new FormData()
    form.set(
      'file',
      new File([new Uint8Array(pdfBytes)], 'Founder’s Q4 — Deck.pdf', { type: 'application/pdf' }),
    )
    const uploaded = await app.request('/api/send/upload', {
      method: 'POST',
      headers: { 'x-hearth-dev-user': ALICE },
      body: form,
    })
    expect(uploaded.status).toBe(200)
    const { deck } = (await uploaded.json()) as {
      deck: { space: string; id: string; links: Array<{ id: string; token: string }> }
    }
    const { id: linkId, token } = deck.links[0]!
    await api('PATCH', `/api/send/${deck.space}/${deck.id}/links/${linkId}`, {
      json: { allowDownload: true },
    })

    const unlock = await app.request(`/api/send-view/${token}/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'reader@example.com' }),
    })
    expect(unlock.status).toBe(200)
    const setCookieHeader = unlock.headers.get('set-cookie') ?? ''
    expect(setCookieHeader).toContain(`Path=/api/send-view/${token}`)

    const cookie = extractCookie(unlock)
    const dl = await app.request(`/api/send-view/${token}/pdf?download=1`, {
      headers: { cookie },
    })
    expect(dl.status).toBe(200)
    const disp = dl.headers.get('content-disposition') ?? ''
    expect(disp).toContain('attachment;')
    expect(disp).toContain("filename*=UTF-8''")
  })
})

// Outside viewers ping /track every 5 s while the page is visible. The ping only adds dwell time,
// so it checks the link against the index (which every save and sync refreshes) instead of
// re-reading the deck from Git. Opening the PDF still re-reads Git.
describe('Send view tracking', () => {
  async function uploadAndUnlock() {
    const form = new FormData()
    form.set(
      'file',
      new File([new Uint8Array(makeTestPdf([['One'], ['Two']]))], 'Deck.pdf', {
        type: 'application/pdf',
      }),
    )
    const res = await app.request('/api/send/upload', {
      method: 'POST',
      headers: { 'x-hearth-dev-user': ALICE },
      body: form,
    })
    expect(res.status).toBe(200)
    const { deck } = (await res.json()) as {
      deck: { space: string; id: string; links: Array<{ id: string; token: string }> }
    }
    const [link] = deck.links
    if (!link) throw new Error('expected the deck to have a link')
    const { id: linkId, token } = link
    const unlock = await app.request(`/api/send-view/${token}/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'viewer@outside.example' }),
    })
    expect(unlock.status).toBe(200)
    return { deck, linkId, token, cookie: extractCookie(unlock) }
  }

  function ping(token: string, cookie: string, page = 1) {
    return app.request(`/api/send-view/${token}/track`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ page, durationMs: 5_000 }),
    })
  }

  function deckReads(spy: { mock: { calls: unknown[][] } }) {
    return spy.mock.calls.filter((c) => String(c[1]).startsWith('send/')).length
  }

  it('records pings without reading the deck from Git, while the PDF still does', async () => {
    const { deck, token, cookie } = await uploadAndUnlock()
    const readFile = vi.spyOn(services.git, 'readFile')

    for (let i = 0; i < 12; i++) {
      expect((await ping(token, cookie, (i % 2) + 1)).status).toBe(200)
    }
    expect(deckReads(readFile)).toBe(0)

    const detail = await api<{ deck: { analytics: { visits: Array<{ totalMs: number }> } } }>(
      'GET',
      `/api/send/${deck.space}/${deck.id}`,
    )
    expect(detail.deck.analytics.visits[0]?.totalMs).toBe(60_000)

    readFile.mockClear()
    const pdf = await app.request(`/api/send-view/${token}/pdf`, { headers: { cookie } })
    expect(pdf.status).toBe(200)
    expect(deckReads(readFile)).toBe(1)
  })

  it('stops pings once the link is turned off in the app', async () => {
    const { deck, linkId, token, cookie } = await uploadAndUnlock()
    await api('PATCH', `/api/send/${deck.space}/${deck.id}/links/${linkId}`, {
      json: { active: false },
    })
    expect((await ping(token, cookie)).status).toBe(410)
  })

  it('stops pings once the link is turned off by a hand edit, with no session revoked', async () => {
    const { deck, token, cookie } = await uploadAndUnlock()
    const path = `send/${deck.id}.md`
    const { content } = await services.git.readFile(deck.space, path)
    expect(content.match(/active: true/g)).toHaveLength(1)

    const { cloneUrl } = await services.host.ensureRepo(deck.space)
    const editor = await OutsideEditor.clone(cloneUrl, join(root, 'outside'))
    await editor.push({ [path]: content.replace('active: true', 'active: false') })
    expect((await ping(token, cookie)).status).toBe(200)

    await services.syncer.syncSpace(deck.space)
    expect((await ping(token, cookie)).status).toBe(410)
    expect((await app.request(`/api/send-view/${token}/pdf`, { headers: { cookie } })).status).toBe(
      410,
    )
  })

  it('stops pings once the link expires, with nothing written', async () => {
    const { deck, linkId, token, cookie } = await uploadAndUnlock()
    const expiresAt = new Date(Date.now() + 60 * 60_000)
    await api('PATCH', `/api/send/${deck.space}/${deck.id}/links/${linkId}`, {
      json: { expiresAt: expiresAt.toISOString() },
    })
    expect((await ping(token, cookie)).status).toBe(200)

    vi.useFakeTimers({ toFake: ['Date'], now: expiresAt.getTime() + 60_000 })
    expect((await ping(token, cookie)).status).toBe(410)
  })

  it('stops pings once the link is deleted', async () => {
    const { deck, linkId, token, cookie } = await uploadAndUnlock()
    await api('DELETE', `/api/send/${deck.space}/${deck.id}/links/${linkId}`)
    expect((await ping(token, cookie)).status).toBe(404)
  })
})
