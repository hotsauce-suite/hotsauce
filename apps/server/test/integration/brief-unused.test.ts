import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ulid } from 'ulid'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import type { Principal } from '../../src/auth/index.js'
import { UNUSED_PAUSE_DAYS } from '../../src/brief/index.js'
import { FakeSpeaker } from '../../src/briefcast/index.js'
import { loadConfig } from '../../src/config.js'
import { fakePageFetcher } from '../../src/links/index.js'
import { FakeLLM, scriptedResponse } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// The agent brief, Briefcast and the Daily Edition stop calling the model for a member who hasn't
// opened or played them for UNUSED_PAUSE_DAYS, and start again on the next run after they do.
// Model calls are counted on the fake LLM; time is a fake clock handed to each service.
//
// The same suite runs against every host adapter this environment can reach, as hosts.test.ts
// does: LocalHost always; Forgejo with FORGEJO_URL + FORGEJO_TOKEN (scripts/forgejo-init.sh);
// GitHub only with GITHUB_TOKEN + GITHUB_TEST_ORG. Each test's member has a personal space of
// its own, so runs against a real host never share a repo.

interface HostCase {
  name: string
  env: (root: string) => Record<string, string>
}

const hostCases: HostCase[] = [
  { name: 'local', env: (root) => ({ HOST_KIND: 'local', LOCAL_HOST_DIR: join(root, 'remotes') }) },
]
const { FORGEJO_URL, FORGEJO_TOKEN, GITHUB_TOKEN, GITHUB_TEST_ORG } = process.env
if (FORGEJO_URL && FORGEJO_TOKEN) {
  hostCases.push({
    name: 'forgejo',
    env: () => ({
      HOST_KIND: 'forgejo',
      FORGEJO_URL,
      FORGEJO_TOKEN,
      FORGEJO_ORG: process.env.FORGEJO_ORG ?? 'hotsauce-test',
    }),
  })
}
if (GITHUB_TOKEN && GITHUB_TEST_ORG) {
  hostCases.push({
    name: 'github',
    env: () => ({ HOST_KIND: 'github', GITHUB_TOKEN, GITHUB_ORG: GITHUB_TEST_ORG }),
  })
}

const runId = ulid().toLowerCase().slice(-10)
let counter = 0
const DAY = 86_400_000

describe.each(hostCases)('briefs pause for people who don’t use them: $name', (host) => {
  let root: string
  let services: Services
  let app: ReturnType<typeof createApp>
  let llm: FakeLLM
  let now: Date
  let space: string
  let email: string

  const principal = (): Principal => ({
    userId: `dev:${email}`,
    email,
    name: 'Alice',
    handle: space,
    isAdmin: false,
  })
  const briefCalls = () =>
    llm.calls.filter((c) => c.messages[0]?.content.includes('<previous_brief>')).length
  const castCalls = () =>
    llm.calls.filter((c) => c.messages[0]?.content.includes('<calendar_today>')).length
  const editionCalls = () =>
    llm.calls.filter((c) => c.messages[0]?.content.includes('<saved_pages>')).length

  beforeEach(async () => {
    root = await makeTempDir('hotsauce-brief-unused-')
    // Thursday, November 12, 2026, 10:00 UTC.
    now = new Date('2026-11-12T10:00:00Z')
    const config = loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      DATA_DIR: join(root, 'data'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
      ORG_NAME: 'Example Co',
      PUBLIC_URL: 'https://hearth.example.test',
      BRIEF_REFRESH_GAP_SECONDS: '0',
      AUDIO_STORE: 'local',
      ...host.env(root),
    })
    llm = new FakeLLM(scriptedResponse)
    const clock = () => now
    services = createServices(config, {
      llm,
      speaker: new FakeSpeaker(),
      linkFetch: fakePageFetcher,
      briefNow: clock,
      briefcastNow: clock,
      editionNow: clock,
    })
    await services.spaces.ensureTeamSpace()
    app = createApp(services)
    space = `u${runId}${counter++}`
    email = `${space}@example.test`
  })

  afterEach(async () => {
    await services.briefs.close()
    await services.briefcasts.close()
    await services.editions.close()
    await services.links.idle()
    if (host.name !== 'local') await services.host.deleteRepo(space).catch(() => {})
    services.index.close()
    services.dictation.store.close()
    await removeDir(root)
  })

  async function call(method: string, url: string, json?: unknown): Promise<Response> {
    const headers: Record<string, string> = { 'x-hearth-dev-user': email }
    if (json !== undefined) headers['content-type'] = 'application/json'
    return app.request(url, {
      method,
      headers,
      ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
    })
  }

  // biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
  async function api(method: string, url: string, json?: unknown, status = 200): Promise<any> {
    const res = await call(method, url, json)
    const text = await res.text()
    expect(res.status, `${method} ${url} → ${text}`).toBe(status)
    return text ? JSON.parse(text) : null
  }

  /** A meeting in the member's own space, an hour before `now`. */
  async function meeting(title: string): Promise<void> {
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const date = new Date(now.getTime() - 3_600_000).toISOString()
    await api('PUT', `/api/spaces/${space}/file`, {
      path: `meetings/2026/11/${slug}.md`,
      content: `---\ntype: meeting\ntitle: ${title}\ndate: ${date}\nattendees:\n  - Alice <${email}>\n---\n# ${title}\n\n${title} notes\n`,
    })
  }

  const later = (days: number, hourUtc = 10) => {
    const d = new Date(now.getTime() + days * DAY)
    d.setUTCHours(hourUtc, 0, 0, 0)
    now = d
  }

  /** Writes a schedule's members.json as a release before this change (or a departed member) left it. */
  async function members(dir: 'brief' | 'briefcast' | 'edition', list: Record<string, object>) {
    await mkdir(join(root, 'data', dir), { recursive: true })
    await writeFile(join(root, 'data', dir, 'members.json'), JSON.stringify({ members: list }))
  }
  async function enrolled(dir: 'brief' | 'briefcast' | 'edition'): Promise<string[]> {
    const raw = JSON.parse(await readFile(join(root, 'data', dir, 'members.json'), 'utf8'))
    return Object.keys(raw.members)
  }
  /** Someone who left the organization (no longer signs in) and hasn't used it in a month. */
  const departed = () => ({
    user_gone: {
      email: 'gone@example.test',
      tz: 'UTC',
      checkedAt: null,
      since: new Date(now.getTime() - 30 * DAY).toISOString(),
      usedAt: null,
    },
  })

  it('pauses after two weeks', () => {
    expect(UNUSED_PAUSE_DAYS).toBe(14)
  })

  describe('agent brief', () => {
    it('makes no model call for a member who hasn’t opened it in 15 days', async () => {
      await api('GET', '/api/brief') // opened on day 0
      later(15)
      await meeting('Weekly sync')
      await services.briefs.tick()
      expect(briefCalls()).toBe(0)
      // Already looked at tonight: nothing more, still nothing written.
      await services.briefs.tick()
      expect(briefCalls()).toBe(0)
      expect((await api('GET', '/api/brief')).brief).toBeNull()
    })

    it('writes again on the next night after the member opens it', async () => {
      await api('GET', '/api/brief')
      later(15)
      await meeting('Weekly sync')
      await services.briefs.tick()
      expect(briefCalls()).toBe(0)
      await api('GET', '/api/brief') // opened: tonight is already done, tomorrow writes
      later(1)
      await services.briefs.tick()
      expect(briefCalls()).toBe(1)
    })

    it('counts an AI tool reading it over MCP as opening it', async () => {
      await services.briefs.touch(principal()) // enrolled by taking notes
      later(10)
      await meeting('Weekly sync')
      const transport = new StreamableHTTPClientTransport(new URL('http://hearth.test/mcp'), {
        requestInit: { headers: { 'x-hearth-dev-user': email } },
        fetch: async (input, init) => app.request(new Request(input, init)),
      })
      const client = new Client({ name: 'test', version: '1.0.0' })
      await client.connect(transport)
      await client.callTool({ name: 'get_agent_brief', arguments: {} })
      await client.close()
      expect(briefCalls()).toBe(1) // the first read writes it
      later(10) // 20 days after joining, 10 after the tool read it
      await meeting('Planning')
      await services.briefs.tick()
      expect(briefCalls()).toBe(2)
    })

    it('writes for a new member in their first two weeks, then pauses', async () => {
      // Enrolled by taking notes, never opened the brief.
      await services.briefs.touch(principal())
      later(13)
      await meeting('Kickoff')
      await services.briefs.tick()
      expect(briefCalls()).toBe(1)
      later(2)
      await meeting('Follow-up')
      await services.briefs.tick()
      expect(briefCalls()).toBe(1)
    })

    it('gives a member from before this change two weeks from the first night', async () => {
      await mkdir(join(root, 'data', 'brief'), { recursive: true })
      await writeFile(
        join(root, 'data', 'brief', 'members.json'),
        JSON.stringify({
          members: { [`dev:${email}`]: { email, tz: 'UTC', checkedAt: null } },
        }),
      )
      await meeting('Weekly sync')
      await services.briefs.tick()
      expect(briefCalls()).toBe(1)
      later(13)
      await meeting('Planning')
      await services.briefs.tick()
      expect(briefCalls()).toBe(2)
      later(2)
      await meeting('Review')
      await services.briefs.tick()
      expect(briefCalls()).toBe(2)
    })

    it('still drops a member who left, even while their brief is paused', async () => {
      await members('brief', departed())
      await services.briefs.tick()
      expect(await enrolled('brief')).toEqual([])
      expect(briefCalls()).toBe(0)
    })

    it('counts writing in the member’s voice (it reads the brief’s style)', async () => {
      await api('GET', '/api/brief')
      await meeting('Weekly sync')
      await services.briefs.tick() // first brief written
      expect(briefCalls()).toBe(1)
      later(10)
      await services.writeOut.voice(principal())
      later(10) // 20 days since opening, 10 since writing in their voice
      await meeting('Planning')
      await services.briefs.tick()
      expect(briefCalls()).toBe(2)
    })
  })

  describe('Briefcast', () => {
    it('makes no episode for a member who hasn’t opened or played one in 15 days', async () => {
      await api('GET', '/api/briefcast?opened=1') // Thursday: opened the page
      later(15) // Friday, November 27
      await meeting('Standup')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(0)
      // The Today tile loading the overview isn't opening Briefcast.
      await api('GET', '/api/briefcast')
      later(3) // Monday
      await meeting('Monday standup')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(0)
    })

    it('makes the next morning’s episode after the member opens Briefcast', async () => {
      await api('GET', '/api/briefcast')
      later(15)
      await meeting('Standup')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(0)
      await api('GET', '/api/briefcast?opened=1')
      later(3) // Monday
      await meeting('Monday standup')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(1)
    })

    it('counts playing an episode, and makes episodes for a new member', async () => {
      await api('GET', '/api/briefcast') // enrolled from Today, not opened
      await meeting('Standup')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(1) // new: their first two weeks run
      const first = now.toISOString().slice(0, 10)
      later(15)
      await meeting('Standup again')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(1)
      const res = await call('GET', `/api/briefcast/episodes/${first}/audio`)
      expect(res.status).toBe(200)
      later(3) // Monday
      await meeting('Monday standup')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(2)
    })
  })

  describe('Briefcast: what counts as listening', () => {
    /** Thursday's episode, then 15 days on (a Friday), paused; returns the episode's date. */
    async function pausedWithEpisode(): Promise<string> {
      await api('GET', '/api/briefcast?opened=1')
      await meeting('Standup')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(1)
      const first = now.toISOString().slice(0, 10)
      later(15)
      await meeting('Standup again')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(1)
      return first
    }
    /** Monday morning after: did Briefcast make an episode? */
    async function mondayMakes(): Promise<boolean> {
      const before = castCalls()
      later(3)
      await meeting('Monday standup')
      await services.briefcasts.tick()
      return castCalls() > before
    }
    async function feedAudio(date: string, init: { method?: string; range?: string } = {}) {
      const { feedUrl } = await api('POST', '/api/briefcast/feed')
      const path = new URL(feedUrl).pathname.replace(/\.xml$/, '')
      return app.request(`${path}/${date}.mp3`, {
        method: init.method ?? 'GET',
        headers: init.range ? { range: init.range } : {},
      })
    }

    it('opening an episode’s page counts', async () => {
      const first = await pausedWithEpisode()
      await api('GET', `/api/briefcast/episodes/${first}`)
      expect(await mondayMakes()).toBe(true)
    })

    it('a podcast app downloading an episode counts', async () => {
      const first = await pausedWithEpisode()
      const res = await feedAudio(first)
      expect(res.status).toBe(200)
      expect(await mondayMakes()).toBe(true)
    })

    it('a podcast app’s HEAD request doesn’t count', async () => {
      const first = await pausedWithEpisode()
      const res = await feedAudio(first, { method: 'HEAD' })
      expect(res.status).toBe(200)
      expect(await mondayMakes()).toBe(false)
    })

    it('a probe for the first few bytes doesn’t count', async () => {
      const first = await pausedWithEpisode()
      const res = await feedAudio(first, { range: 'bytes=0-1' })
      expect(res.status).toBe(206)
      expect(await mondayMakes()).toBe(false)
    })

    it('makes episodes for a new member who never opened it, for two weeks', async () => {
      await services.briefcasts.touch(principal()) // enrolled without opening Briefcast
      later(13) // Wednesday, November 25
      await meeting('Standup')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(1)
      later(2) // Friday: 15 days
      await meeting('Standup again')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(1)
    })

    it('gives a member from before this change two weeks from the first morning', async () => {
      await members('briefcast', { [`dev:${email}`]: { email, tz: 'UTC', checkedAt: null } })
      await meeting('Standup')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(1)
      later(13) // Wednesday
      await meeting('Standup again')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(2)
      later(2) // Friday: 15 days
      await meeting('Friday standup')
      await services.briefcasts.tick()
      expect(castCalls()).toBe(2)
    })

    it('still drops a member who left, even while Briefcast is paused for them', async () => {
      await members('briefcast', departed())
      await services.briefcasts.tick()
      expect(await enrolled('briefcast')).toEqual([])
      expect(castCalls()).toBe(0)
    })
  })

  describe('Daily Edition', () => {
    const NY = 'America/New_York'
    let saved = 0
    async function saveLinks(n: number) {
      for (let i = 0; i < n; i++) {
        await api('POST', '/api/links', { url: `https://a.test/read-${saved++}` }, 201)
      }
      await services.links.idle()
    }

    it('isn’t made each morning after 15 days unopened, and opening it makes one', async () => {
      now = new Date('2026-12-12T12:05:00Z') // 7:05 AM in New York
      await api('GET', `/api/links/edition?tz=${NY}`)
      const before = editionCalls()
      later(15, 12)
      now = new Date(now.getTime() + 5 * 60_000)
      await saveLinks(4)
      await services.editions.tick()
      expect(editionCalls()).toBe(before)
      // Opening it makes today's on the spot, and the mornings resume.
      await api('GET', `/api/links/edition?tz=${NY}`)
      expect(editionCalls()).toBe(before + 1)
      later(1, 12)
      now = new Date(now.getTime() + 5 * 60_000)
      await saveLinks(1)
      await services.editions.tick()
      expect(editionCalls()).toBe(before + 2)
    })

    /**
     * `days` mornings at 7:05 AM in New York; returns the model calls made. The test saves four
     * unread pages first (enough for the model to name topics): each morning's edition gathers
     * them again, and saving more every day is slow against a real host.
     */
    async function mornings(days: number): Promise<number> {
      const before = editionCalls()
      for (let i = 0; i < days; i++) {
        later(1, 12)
        now = new Date(now.getTime() + 5 * 60_000)
        await services.editions.tick()
      }
      return editionCalls() - before
    }

    it('is made for a new member who never opened it, for two weeks', async () => {
      now = new Date('2026-12-12T12:05:00Z')
      await services.editions.touch(principal(), NY) // enrolled without opening it
      await saveLinks(4)
      expect(await mornings(13)).toBe(13)
      expect(await mornings(2)).toBe(0)
    })

    it('gives a member from before this change two weeks from the first morning', async () => {
      now = new Date('2026-12-12T12:05:00Z')
      await members('edition', { [`dev:${email}`]: { email, tz: NY, checkedAt: null } })
      await saveLinks(4)
      // The two weeks start at the first morning that sees them (tomorrow's), not today.
      expect(await mornings(14)).toBe(14)
      expect(await mornings(1)).toBe(0)
    })
  })
})
