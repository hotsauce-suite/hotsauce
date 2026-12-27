import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import type { Principal } from '../../src/auth/index.js'
import { loadConfig } from '../../src/config.js'
import { runGit } from '../../src/git/index.js'
import type { CalendarEvent, CalendarSource } from '../../src/meetings/calendar/types.js'
import { FakeLLM, scriptedResponse } from '../../src/meetings/index.js'
import type { CompanyView, PersonSummary, PersonView } from '../../src/people/index.js'
import { createServices, type Services } from '../../src/services.js'
import { catFile, makeTempDir, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

// People (ARCHITECTURE §17, plan P1–P5): a light CRM derived from meeting attendees, calendar
// events and task assignees, only from what each member can read.

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const DANA = 'dana@acme.com'
const LEE = 'lee@acme.com'
const PAT = 'pat@gmail.com'
const SECRET = 'secret@hidden.org'

class TestCalendar implements CalendarSource {
  events: CalendarEvent[] = []
  async upcoming(_p: Principal, range: { from: string; to: string }): Promise<CalendarEvent[]> {
    return this.events.filter((e) => e.end > range.from && e.start < range.to)
  }
}

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let calendar: TestCalendar

beforeEach(async () => {
  root = await makeTempDir('hotsauce-people-')
  calendar = new TestCalendar()
  services = createServices(
    loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      HOST_KIND: 'local',
      DATA_DIR: join(root, 'data'),
      LOCAL_HOST_DIR: join(root, 'remotes'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
    }),
    { calendar, llm: new FakeLLM(scriptedResponse) },
  )
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  await call('GET', '/api/me', ALICE)
  await call('GET', '/api/me', BOB)
})

afterEach(async () => {
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

async function call(method: string, url: string, as = ALICE, json?: unknown): Promise<Response> {
  return app.request(url, {
    method,
    headers: {
      'x-hearth-dev-user': as,
      ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  })
}

// biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
async function api<T = any>(
  method: string,
  url: string,
  as = ALICE,
  json?: unknown,
  status = 200,
): Promise<T> {
  const res = await call(method, url, as, json)
  const text = await res.text()
  expect(res.status, `${method} ${url} → ${text}`).toBe(status)
  return (text ? JSON.parse(text) : null) as T
}

const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()

const meetingNote = (title: string, date: string, attendees: string[]) =>
  [
    '---',
    'type: meeting',
    `title: ${title}`,
    `date: ${date}`,
    'attendees:',
    ...attendees.map((a) => `  - ${a}`),
    '---',
    `# ${title}`,
    '',
    'Notes.',
    '',
  ].join('\n')

const write = (space: string, path: string, content: string, as = ALICE) =>
  api('PUT', `/api/spaces/${space}/file`, as, { path, content })

const people = async (as = ALICE, query = '') =>
  (await api<{ people: PersonSummary[] }>('GET', `/api/people${query}`, as)).people
const person = (email: string, as = ALICE) =>
  api<PersonView>('GET', `/api/people/${encodeURIComponent(email)}`, as)

const bare = (space: string) => join(root, 'remotes', `${space}.git`)
const lastCommit = async (space: string) =>
  (await runGit(bare(space), ['log', '-1', '--format=%an <%ae>|%s', 'main'])).trim()

/** Alice's world: two Acme meetings (one personal), a team one with Pat, and Bob's secret one. */
async function seed() {
  const now = Date.now()
  await write(
    'alice',
    'meetings/2026/11/acme-1.md',
    meetingNote('Acme kickoff', iso(now - 9 * DAY), [ALICE, `Dana Lee <${DANA}>`]),
  )
  await write(
    'team',
    'meetings/2026/11/acme-2.md',
    meetingNote('Acme sync', iso(now - 2 * DAY), [ALICE, DANA, LEE, BOB]),
  )
  await write(
    'team',
    'meetings/2026/11/pat.md',
    meetingNote('Coffee with Pat', iso(now - 5 * DAY), [ALICE, `Pat Q <${PAT}>`]),
  )
  await write(
    'bob',
    'meetings/2026/11/secret.md',
    meetingNote('Bob private', iso(now - 1 * DAY), [BOB, SECRET, DANA]),
    BOB,
  )
  calendar.events = [
    {
      id: 'ev-next',
      title: 'Acme renewal',
      start: iso(now + 3 * DAY),
      end: iso(now + 3 * DAY + 1_800_000),
      attendees: [{ email: ALICE }, { email: DANA, name: 'Dana Lee' }],
    },
    {
      id: 'ev-later',
      title: 'Acme QBR',
      start: iso(now + 10 * DAY),
      end: iso(now + 10 * DAY + 1_800_000),
      attendees: [{ email: ALICE }, { email: DANA }, { email: 'new@fresh.io', name: 'Nia New' }],
    },
  ]
}

describe('People', () => {
  it('P1: every attendee of a readable meeting is a person with count, last and next meeting', async () => {
    await seed()
    const list = await people()
    const byEmail = new Map(list.map((p) => [p.email, p]))
    expect([...byEmail.keys()].sort()).toEqual([BOB, DANA, LEE, 'new@fresh.io', PAT].sort())
    expect(byEmail.has(ALICE)).toBe(false)
    expect(byEmail.get(DANA)).toMatchObject({
      name: 'Dana Lee',
      company: 'acme.com',
      team: false,
      meetings: 2,
      last: { space: 'team', path: 'meetings/2026/11/acme-2.md', title: 'Acme sync' },
      next: { title: 'Acme renewal' },
    })
    expect(byEmail.get(LEE)).toMatchObject({ meetings: 1, next: null, name: null })
    // Seen only on the calendar: a person with no meetings yet, and their next one.
    expect(byEmail.get('new@fresh.io')).toMatchObject({
      name: 'Nia New',
      meetings: 0,
      last: null,
      next: { title: 'Acme QBR' },
    })
    // Most recent meeting first (then most meetings, then email); people with none come last.
    expect(list.map((p) => p.email)).toEqual([DANA, BOB, LEE, PAT, 'new@fresh.io'])

    const view = await person(DANA)
    expect(view.history.map((m) => m.title)).toEqual(['Acme sync', 'Acme kickoff'])
    expect(view.about).toEqual({ text: '', blobOid: null })
    // Search by name, email or company.
    expect((await people(ALICE, '?q=dana')).map((p) => p.email)).toEqual([DANA])
    expect((await people(ALICE, '?q=acme')).map((p) => p.email)).toEqual([DANA, LEE])
  })

  it('P2: someone seen only in a teammate’s personal meeting doesn’t exist for you', async () => {
    await seed()
    expect((await people()).map((p) => p.email)).not.toContain(SECRET)
    await api('GET', `/api/people/${SECRET}`, ALICE, undefined, 404)
    // Dana is shared, but Bob's private meeting doesn't count toward Alice's view of her.
    const dana = await person(DANA)
    expect(dana.history.map((m) => m.title)).not.toContain('Bob private')
    expect(JSON.stringify(dana)).not.toMatch(/Bob private/)
    // Bob sees his own: the secret person and the private meeting.
    const bobs = await people(BOB)
    expect(bobs.map((p) => p.email)).toContain(SECRET)
    expect((await person(DANA, BOB)).history.map((m) => m.title)).toEqual([
      'Bob private',
      'Acme sync',
    ])
    await api('PUT', `/api/people/${SECRET}/about`, ALICE, { text: 'x', blobOid: null }, 404)
  })

  it('P2: no team About for someone only you can see', async () => {
    await seed()
    // Only in Bob's personal meeting: a team file would tell Alice they exist.
    await api('PUT', `/api/people/${SECRET}/about`, BOB, { text: 'x', blobOid: null }, 403)
    expect((await person(SECRET, BOB)).canEditAbout).toBe(false)
    // Only on Alice's calendar: same.
    await api('PUT', '/api/people/new@fresh.io/about', ALICE, { text: 'x', blobOid: null }, 403)
    const files = await api('GET', '/api/spaces/team/tree?dir=', ALICE).catch(() => null)
    expect(JSON.stringify(files ?? '')).not.toContain('hidden.org')
    await call('GET', `/api/spaces/team/file?path=people/${SECRET}.md`).then((r) =>
      expect(r.status).toBe(404),
    )
    // Seen in a team meeting, or a member: the team can already see them.
    expect((await person(DANA)).canEditAbout).toBe(true)
    expect((await person(BOB)).canEditAbout).toBe(true)
  })

  it('two first saves of an About at once: one lands, the other is a conflict', async () => {
    await seed()
    const url = `/api/people/${DANA}/about`
    const [a, b] = await Promise.all([
      call('PUT', url, ALICE, { text: 'From Alice', blobOid: null }),
      call('PUT', url, BOB, { text: 'From Bob', blobOid: null }),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    const winner = a.status === 200 ? 'From Alice' : 'From Bob'
    expect((await person(DANA)).about.text).toBe(winner)
  })

  it('an email with a percent sign works in the URL', async () => {
    const now = Date.now()
    await write(
      'team',
      'meetings/2026/11/odd.md',
      meetingNote('Odd', iso(now - DAY), [ALICE, 'a%b@acme.com']),
    )
    expect((await person('a%b@acme.com')).email).toBe('a%b@acme.com')
  })

  it('P3: companies group by domain; ours are Team; personal mail forms no company', async () => {
    await seed()
    const list = await people()
    const bob = list.find((p) => p.email === BOB)
    expect(bob).toMatchObject({ team: true, company: 'example.test' })
    const pat = list.find((p) => p.email === PAT)
    expect(pat).toMatchObject({ team: false, company: null, name: 'Pat Q' })
    const acme = await api<CompanyView>('GET', '/api/companies/acme.com')
    expect(acme.domain).toBe('acme.com')
    expect(acme.team).toBe(false)
    expect(acme.people.map((p) => p.email)).toEqual([DANA, LEE])
    expect(acme.meetings.map((m) => m.title)).toEqual(['Acme sync', 'Acme kickoff'])
    await api('GET', '/api/companies/gmail.com', ALICE, undefined, 404)
    await api('GET', '/api/companies/hidden.org', ALICE, undefined, 404)
  })

  it('P4: About is a team file written by the member and survives a reindex', async () => {
    await seed()
    const saved = await api<{ blobOid: string }>(
      'PUT',
      `/api/people/${encodeURIComponent(DANA)}/about`,
      ALICE,
      { text: 'Head of security at Acme.\nPrefers email.', blobOid: null },
    )
    expect(await lastCommit('team')).toBe(`Alice <${ALICE}>|people: edit "Dana Lee"`)
    const file = await catFile(bare('team'), 'main', `people/${DANA}.md`)
    expect(file).toContain(`email: ${DANA}`)
    expect(file).toContain('Head of security at Acme.\nPrefers email.')
    expect((await person(DANA)).about).toEqual({
      text: 'Head of security at Acme.\nPrefers email.',
      blobOid: saved.blobOid,
    })
    // Bob sees the same About.
    expect((await person(DANA, BOB)).about.text).toBe('Head of security at Acme.\nPrefers email.')

    // A stale save is refused; creating over an existing file too.
    await api(
      'PUT',
      `/api/people/${DANA}/about`,
      BOB,
      { text: 'Old', blobOid: '0'.repeat(40) },
      409,
    )
    await api('PUT', `/api/people/${DANA}/about`, BOB, { text: 'New', blobOid: null }, 409)
    const again = await api('PUT', `/api/people/${DANA}/about`, BOB, {
      text: 'Head of security. Prefers email.',
      blobOid: saved.blobOid,
    })
    expect(again.blobOid).not.toBe(saved.blobOid)

    const before = await people()
    services.index.reindexSpace('team', [])
    services.index.reindexSpace('alice', [])
    await services.indexer.full('team')
    await services.indexer.full('alice')
    expect(await people()).toEqual(before)
    expect((await person(DANA)).about.text).toBe('Head of security. Prefers email.')
  })

  it('P5: the person page lists open tasks assigned to them', async () => {
    await seed()
    await api('POST', '/api/tasks', ALICE, { title: 'Review Acme contract', assignee: BOB }, 201)
    const done = await api('POST', '/api/tasks', ALICE, { title: 'Old thing', assignee: BOB }, 201)
    await api('POST', '/api/tasks', ALICE, { title: 'Mine' }, 201)
    await api('POST', `/api/tasks/${done.space}/${done.id}/complete`, ALICE, { tz: 'UTC' })
    const bob = await person(BOB)
    expect(bob.tasks.map((t) => t.title)).toEqual(['Review Acme contract'])
  })

  it('refuses a bad email and a bad body', async () => {
    await api('GET', '/api/people/not-an-email', ALICE, undefined, 400)
    await seed()
    await api('PUT', `/api/people/${DANA}/about`, ALICE, { text: 5, blobOid: null }, 400)
    await api(
      'PUT',
      `/api/people/${DANA}/about`,
      ALICE,
      { text: 'x'.repeat(20_001), blobOid: null },
      400,
    )
  })

  it('MCP: find_person and get_person, only from what the member can read', async () => {
    await seed()
    const res = await call('POST', '/api/tokens', ALICE, { name: 'Claude' })
    const { token } = (await res.json()) as { token: string }
    const transport = new StreamableHTTPClientTransport(new URL('http://hearth.test/mcp'), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: async (input, init) => app.request(new Request(input, init)),
    })
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(transport)
    const callTool = async (name: string, args: Record<string, unknown>) => {
      const r = (await client.callTool({ name, arguments: args })) as CallToolResult
      const first = r.content[0]
      return { error: r.isError === true, text: first?.type === 'text' ? first.text : '' }
    }
    const found = await callTool('find_person', { q: 'acme' })
    expect(JSON.parse(found.text).map((p: PersonSummary) => p.email)).toEqual([DANA, LEE])
    const got = await callTool('get_person', { email: DANA })
    expect(JSON.parse(got.text)).toMatchObject({ email: DANA, meetings: 2 })
    const hidden = await callTool('get_person', { email: SECRET })
    expect(hidden.error).toBe(true)
    expect((await callTool('find_person', { q: 'secret' })).text).toBe('[]')
    await client.close()
  })
})

it('shares deliberate contacts, keeps About and profile edits together and rejects stale saves', async () => {
  const email = 'new@pilot.test'
  const url = `/api/people/${email}`
  const profile = {
    name: 'Jamie',
    role: 'Founder',
    location: 'NY',
    organization: 'Pilot',
    owner: 'Alice',
    introducedBy: 'Bob',
    linkedIn: '',
    tags: ['partner'],
  }
  const create = { profile, blobOid: null, create: true }
  const saved = await api('PUT', `${url}/profile`, ALICE, create)
  expect((await person(email, BOB)).profile).toEqual(profile)
  expect((await people(BOB, '?q=partner')).map((p) => p.email)).toContain(email)
  await api('PUT', `${url}/profile`, BOB, create, 409)
  const note = await api('PUT', `${url}/about`, BOB, {
    text: 'Pilot notes',
    blobOid: saved.blobOid,
  })
  expect((await person(email)).profile).toEqual(profile)
  const edit = { profile: { ...profile, owner: 'Bob' }, create: false, blobOid: saved.blobOid }
  await api('PUT', `${url}/profile`, ALICE, edit, 409)
  await api('PUT', `${url}/profile`, ALICE, { ...edit, blobOid: note.blobOid })
  expect((await person(email)).about.text).toBe('Pilot notes')
  expect((await person(email)).profile?.owner).toBe('Bob')
  await seed()
  await api('PUT', `/api/people/${SECRET}/profile`, BOB, { ...create, create: false }, 403)
  await api('GET', `/api/people/${SECRET}`, ALICE, undefined, 404)
})

it('suggests open items only from readable meetings and keeps follow-ups personal', async () => {
  await seed()
  await write(
    'alice',
    'meetings/2026/11/private.md',
    `${meetingNote('Private', iso(Date.now()), [ALICE, DANA])}\n## Decisions\n- Start Friday\n\n## Tasks\n- [ ] Send deck\n- [x] Past\n`,
  )
  expect((await person(DANA)).history[0]?.decisions).toEqual(['Start Friday'])
  expect((await person(DANA)).suggestions.map((i) => i.text)).toContain('Send deck')
  expect((await person(DANA, BOB)).suggestions.map((i) => i.text)).not.toContain('Send deck')
  const email = 'quiet@pilot.test'
  await api(
    'POST',
    '/api/tasks',
    ALICE,
    {
      space: 'alice',
      title: 'Call',
      due: '2026-12-15',
      source: { kind: 'manual', from: 'people', ref: email },
    },
    201,
  )
  const today = '/api/today?from=2026-12-15T00:00:00Z&to=2026-12-16T00:00:00Z&date=2026-12-15'
  expect((await api('GET', today, ALICE)).tasks).toContainEqual(
    expect.objectContaining({ title: 'Call' }),
  )
  expect((await api('GET', today, BOB)).tasks).not.toContainEqual(
    expect.objectContaining({ title: 'Call' }),
  )
  expect((await person(email)).canEditAbout).toBe(false)
  await api('GET', `/api/people/${email}`, BOB, undefined, 404)
})

it('builds introduction paths and meeting topics only from visible notes', async () => {
  await seed()
  const a = await api('POST', '/api/people/network', ALICE, {})
  expect(JSON.stringify(a)).not.toContain(SECRET)
  expect(JSON.stringify(a)).not.toContain('Bob private')
  expect(a.contacts).toContainEqual(
    expect.objectContaining({
      email: DANA,
      recent: 2,
      shared: expect.objectContaining({ names: ['Bob'] }),
    }),
  )
  const b = await api('POST', '/api/people/network', BOB, {})
  expect(JSON.stringify(b)).not.toContain('Acme kickoff')
  expect((await api('POST', '/api/people/gmail', ALICE, {})).connect).toBe(true)
  await api('PUT', `/api/people/${DANA}/about`, ALICE, {
    text: 'Role: Founder\nLocation: Boston\nhttps://linkedin.com/in/dana',
    blobOid: null,
  })
  expect(await person(DANA)).toMatchObject({
    inferred: { role: 'Founder', location: 'Boston' },
    aboutLinkedIn: 'https://www.linkedin.com/in/dana',
  })
})

it('rejects control chars in profile fields, deduplicates tags, preserves custom frontmatter, and validates created emails', async () => {
  const email = 'meta@pilot.test'
  const baseProfile = {
    name: 'Morgan',
    role: 'CTO',
    location: 'Austin',
    organization: 'Pilot',
    owner: 'Alice',
    introducedBy: '',
    linkedIn: '',
    tags: ['vip', 'vip', 'partner'],
  }
  // Control characters / newlines in profile fields are rejected (prevents Git trailer injection).
  await api(
    'PUT',
    `/api/people/${email}/profile`,
    ALICE,
    {
      profile: { ...baseProfile, name: 'Morgan\n\nHotsauce-Via: mcp (client "Fake")' },
      blobOid: null,
      create: true,
    },
    400,
  )
  // Malformed domain rejected on create: true.
  await api(
    'PUT',
    '/api/people/bad@../profile',
    ALICE,
    { profile: baseProfile, blobOid: null, create: true },
    400,
  )
  // Valid create deduplicates tags.
  await api('PUT', `/api/people/${email}/profile`, ALICE, {
    profile: baseProfile,
    blobOid: null,
    create: true,
  })
  expect((await person(email)).profile?.tags).toEqual(['vip', 'partner'])

  // Manually add a custom frontmatter field to people/<email>.md and edit About:
  // both the custom key and the profile must survive.
  const raw = await catFile(bare('team'), 'main', `people/${email}.md`)
  const withCustom = raw.replace('---\n', '---\ncrm_id: cust_42\n')
  const updated = await write('team', `people/${email}.md`, withCustom)
  await api('PUT', `/api/people/${email}/about`, ALICE, {
    text: 'Prefers morning calls.',
    blobOid: updated.blobOid,
  })
  const after = await catFile(bare('team'), 'main', `people/${email}.md`)
  expect(after).toContain('crm_id: cust_42')
  expect(after).toContain('Prefers morning calls.')
  expect((await person(email)).profile).toEqual({ ...baseProfile, tags: ['vip', 'partner'] })

  // A profile saved before the single-line rule, with a tab or line break in a field, still shows:
  // reading turns those into spaces instead of hiding the whole profile.
  const current = await catFile(bare('team'), 'main', `people/${email}.md`)
  const legacy = current.replace(/^ {2}role: .*$/m, '  role: "Head\\tof\\nSales"')
  expect(legacy).not.toBe(current)
  await write('team', `people/${email}.md`, legacy)
  expect((await person(email)).profile?.role).toBe('Head of Sales')

  // Existing contact with % in email can still have its profile edited when create: false.
  await write(
    'team',
    'meetings/2026/11/percent.md',
    meetingNote('Percent sync', iso(Date.now() - DAY), [ALICE, 'a%b@acme.com']),
  )
  await api('PUT', `/api/people/${encodeURIComponent('a%b@acme.com')}/profile`, ALICE, {
    profile: { ...baseProfile, name: 'Percent Contact', tags: ['edge'] },
    blobOid: null,
    create: false,
  })
  expect((await person('a%b@acme.com')).profile?.name).toBe('Percent Contact')
})

it('network includes date-only today meetings and internal-domain teammates without a personal space', async () => {
  const today = new Date().toISOString().slice(0, 10)
  await write(
    'team',
    'meetings/2026/12/today.md',
    meetingNote('Today intro', today, [ALICE, 'Carol Teammate <carol@example.test>', DANA]),
  )
  const net = await api('POST', '/api/people/network', ALICE, {})
  const dana = net.contacts.find((c: { email: string }) => c.email === DANA)
  expect(dana).toMatchObject({
    meetings: 1,
    recent: 1,
    shared: expect.objectContaining({ names: ['Carol Teammate'] }),
  })
  const carol = net.contacts.find((c: { email: string }) => c.email === 'carol@example.test')
  expect(carol).toMatchObject({ team: true, shared: null })
})

it("network counts a date-only meeting by the member's own day, so tomorrow's isn't past yet", async () => {
  // UTC-12: the member's tomorrow is always within 14 hours of UTC, which the old rule counted as past.
  const tz = 'Etc/GMT+12'
  const day = (offset: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(Date.now() + offset))
  const guest = 'tomorrow-guest@partner.test'
  await write(
    'team',
    'meetings/2026/12/tomorrow.md',
    meetingNote('Tomorrow intro', day(86_400_000), [ALICE, `Tomorrow Guest <${guest}>`]),
  )
  await write(
    'team',
    'meetings/2026/12/today-west.md',
    meetingNote('Today west', day(0), [ALICE, `Today Guest <today-guest@partner.test>`]),
  )
  const net = await api('POST', '/api/people/network', ALICE, { tz })
  const tomorrow = net.contacts.find((c: { email: string }) => c.email === guest)
  expect(tomorrow?.lastPast ?? null).toBeNull()
  expect(tomorrow?.recent ?? 0).toBe(0)
  const today = net.contacts.find((c: { email: string }) => c.email === 'today-guest@partner.test')
  expect(today).toMatchObject({ recent: 1, lastPast: day(0) })
  // A zone the server doesn't know still loads Network, by the old rule.
  const unknown = await api('POST', '/api/people/network', ALICE, { tz: 'Etc/Unknown' })
  expect(unknown.contacts.length).toBeGreaterThan(0)
})

it('keeps cadence and saved filters private and guards concurrent edits', async () => {
  const url = '/api/people/tracking'
  const empty = { contacts: [], searches: [], blobOid: null }
  const data = {
    ...empty,
    contacts: [{ email: DANA, cadence: 'monthly', anchor: '2026-01-31', snooze: null }],
    searches: [
      {
        id: crypto.randomUUID(),
        name: 'Quiet',
        question: '',
        filters: {
          activity: 'quiet30',
          audience: 'external',
          introduction: false,
          minMeetings: 0,
          words: [],
        },
        repeat: 'weekly',
        reviewed: null,
      },
    ],
  }
  expect(await (await call('GET', url)).json()).toEqual(empty)
  expect((await call('PUT', url, ALICE, data)).status).toBe(200)
  expect(await (await call('GET', url, BOB)).json()).toEqual(empty)
  expect(await (await call('GET', url)).json()).toEqual({ ...data, blobOid: expect.any(String) })
  expect((await call('PUT', url, ALICE, { ...data, contacts: [] })).status).toBe(409)
  expect((await call('PUT', url, ALICE, { ...data, contacts: [{}] })).ok).toBe(false)
})

it('searches suggested names and prefers a full meeting label over calendar placeholders', async () => {
  const address = 'ada.lovelace+event@acme.com'
  await write(
    'team',
    'meetings/2026/11/names.md',
    meetingNote('Names', iso(Date.now() - DAY), [address, 'office@acme.com']),
  )
  expect((await people(ALICE, '?q=ada%20lovelace'))[0]).toMatchObject({
    email: address,
    name: null,
    inferredName: 'Ada Lovelace',
  })
  expect((await person('office@acme.com')).inferredName).toBeUndefined()
  calendar.events = [
    {
      id: 'test',
      title: 'Intro',
      start: iso(Date.now() + DAY),
      end: iso(Date.now() + DAY + 3600000),
      attendees: [{ email: address, name: address }],
    },
  ]
  await write(
    'alice',
    'meetings/2026/11/intro.md',
    meetingNote('Intro', iso(Date.now() - DAY), [`Augusta King <${address}>`]),
  )
  expect((await person(address)).name).toBe('Augusta King')
  expect((await person(address, BOB)).inferredName).toBe('Ada Lovelace')
})

it('enriches the directory from About and unambiguous work domains without changing shared profiles', async () => {
  await seed()
  await api('PUT', '/api/people/' + DANA + '/about', ALICE, {
    text: '- **Employer:** Acme Labs\nCity: Montpelier',
    blobOid: null,
  })
  expect((await people(ALICE, '?q=Montpelier')).map((p) => p.email)).toEqual([DANA])
  expect(await person(LEE)).toMatchObject({
    domainCompany: 'Acme Labs',
    about: { text: '', blobOid: null },
  })
  expect((await people(ALICE, '?q=Acme%20Labs')).map((p) => p.email)).toContain(LEE)
  await api('PUT', '/api/people/third@acme.com/profile', ALICE, {
    create: true,
    blobOid: null,
    profile: {
      name: 'Third',
      role: '',
      location: '',
      organization: 'Other',
      owner: '',
      introducedBy: '',
      linkedIn: '',
      tags: [],
    },
  })
  expect((await person(LEE)).domainCompany).toBeUndefined()
  expect((await call('POST', '/api/people/enrichment', ALICE, { action: 'enable' })).status).toBe(
    403,
  )
})

it('limits Gmail syncs and People questions per member (docs/PLAN-crypto-review.md R6)', async () => {
  // Without a Google grant each sync answers at once, so every call counts as a fresh one.
  for (let i = 0; i < 6; i++) await api('POST', '/api/people/gmail', ALICE, {})
  await api('POST', '/api/people/gmail', ALICE, {}, 429)
  // Another member has their own allowance.
  await api('POST', '/api/people/gmail', BOB, {})

  for (let i = 0; i < 20; i++)
    await api('POST', '/api/people/question', ALICE, { question: 'Dana' })
  await api('POST', '/api/people/question', ALICE, { question: 'Dana' }, 429)
  await api('POST', '/api/people/question', BOB, { question: 'Dana' })
})

it('keeps hand-written About frontmatter byte for byte (docs/PLAN-crypto-review.md R8)', async () => {
  const email = 'yaml@pilot.test'
  const profile = {
    name: 'Yael',
    role: 'CEO',
    location: 'Austin',
    organization: 'Pilot',
    owner: 'Alice',
    introducedBy: '',
    linkedIn: '',
    tags: ['vip'],
  }
  await api('PUT', `/api/people/${email}/profile`, ALICE, { profile, blobOid: null, create: true })
  const raw = await catFile(bare('team'), 'main', `people/${email}.md`)
  const custom = [
    '# CRM sync, do not edit',
    "crm_id: '00123' # kept as a string",
    'aliases: [y, yael]',
    'summary: >',
    '  Folded text',
    '  over two lines',
  ].join('\n')
  const handWritten = raw.replace('---\n', `---\n${custom}\n`)
  const saved = await write('team', `people/${email}.md`, handWritten)
  await api('PUT', `/api/people/${email}/about`, ALICE, {
    text: 'Prefers morning calls.',
    blobOid: saved.blobOid,
  })
  const after = await catFile(bare('team'), 'main', `people/${email}.md`)
  expect(after.startsWith(`---\n${custom}\n`)).toBe(true)
  expect(after).toContain('Prefers morning calls.')
  expect((await person(email)).profile).toEqual(profile)

  // A profile-only save leaves a hand-written body exactly as it was.
  const oddBody = after.replace(
    /\nPrefers morning calls\.\n$/,
    '\n\n\nPrefers morning calls.  \n\n',
  )
  const saved2 = await write('team', `people/${email}.md`, oddBody)
  await api('PUT', `/api/people/${email}/profile`, ALICE, {
    profile: { ...profile, role: 'CTO' },
    blobOid: saved2.blobOid,
    create: false,
  })
  const after2 = await catFile(bare('team'), 'main', `people/${email}.md`)
  expect(after2.endsWith('---\n\n\n\nPrefers morning calls.  \n\n')).toBe(true)
  expect(after2).toContain('role: CTO')
})

it('reads the research file from no git while nothing changed, and sees a new finding at once', async () => {
  await seed()
  // A research provider with budget, as when an admin turns People research on.
  const profile = async () => ({ role: { value: 'CTO', url: 'https://acme.com/team' } })
  ;(services.people.enrichment as unknown as { provider: () => unknown }).provider = () => ({
    hasBudget: true,
    profile,
  })
  await api('POST', '/api/people/enrichment', ALICE, { action: 'enable' })

  const first = await countGitSpawns(() => people())
  const second = await countGitSpawns(() => people())
  expect(second.result).toEqual(first.result)
  expect(second.calls).toEqual([])
  expect(second.result.find((p) => p.email === DANA)?.research).toBeUndefined()

  // A check saves a finding: the next list and page show it.
  expect(await api('POST', '/api/people/enrichment', ALICE, { action: 'next' })).toMatchObject({
    found: true,
  })
  const research = { facts: { role: { value: 'CTO', url: 'https://acme.com/team' } } }
  expect((await people()).find((p) => p.email === DANA)?.research).toMatchObject(research)
  expect((await person(DANA)).research).toMatchObject(research)
  const warm = await countGitSpawns(() => people())
  expect(warm.calls).toEqual([])

  // Turning it off hides findings on the very next read.
  await api('POST', '/api/people/enrichment', ALICE, { action: 'disable' })
  expect((await people()).find((p) => p.email === DANA)?.research).toBeUndefined()
})
