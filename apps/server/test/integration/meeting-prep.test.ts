import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import type { Principal } from '../../src/auth/index.js'
import { loadConfig } from '../../src/config.js'
import type { CalendarEvent, CalendarSource } from '../../src/meetings/calendar/types.js'
import { FakeLLM, type LLMRequest } from '../../src/meetings/index.js'
import type { MeetingPrep } from '../../src/people/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Meeting prep on Coming up (docs/PLAN-meeting-prep.md R1–R6): one read per upcoming event,
// from the index, the task list and People only.

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const DANA = 'dana@acme.com'
const SAM = 'sam@example.test'

/** A calendar the test fills; `fail` makes it refuse as a missing grant does. */
class TestCalendar implements CalendarSource {
  events: CalendarEvent[] = []
  fail: Error | null = null
  async upcoming(_p: Principal, range: { from: string; to: string }): Promise<CalendarEvent[]> {
    if (this.fail) throw this.fail
    return this.events.filter((e) => e.end > range.from && e.start < range.to)
  }
}

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let calendar: TestCalendar
const llmCalls: LLMRequest[] = []

beforeEach(async () => {
  root = await makeTempDir('hotsauce-prep-')
  calendar = new TestCalendar()
  llmCalls.length = 0
  services = createServices(
    loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      HOST_KIND: 'local',
      DATA_DIR: join(root, 'data'),
      LOCAL_HOST_DIR: join(root, 'remotes'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
    }),
    {
      calendar,
      llm: new FakeLLM((req) => {
        llmCalls.push(req)
        return '{}'
      }),
    },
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
async function api<T = any>(method: string, url: string, as = ALICE, json?: unknown): Promise<T> {
  const res = await call(method, url, as, json)
  const text = await res.text()
  expect(res.status, `${method} ${url} → ${text}`).toBeLessThan(300)
  return (text ? JSON.parse(text) : null) as T
}

const meetingNote = (o: {
  title: string
  date: string
  attendees: string[]
  series?: string
  event?: string
  body: string
}) =>
  [
    '---',
    'type: meeting',
    `title: ${o.title}`,
    `date: ${o.date}`,
    'attendees:',
    ...o.attendees.map((a) => `  - ${a}`),
    ...(o.series ? [`calendar_series_id: ${o.series}`] : []),
    ...(o.event ? [`calendar_event_id: ${o.event}`] : []),
    '---',
    `# ${o.title}`,
    '',
    o.body,
    '',
  ].join('\n')

const write = (space: string, path: string, content: string, as = ALICE) =>
  api('PUT', `/api/spaces/${space}/file`, as, { path, content })

const hour = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()
const prep = (event: CalendarEvent, as = ALICE) =>
  api<MeetingPrep>(
    'GET',
    `/api/calendar/prep?event=${encodeURIComponent(event.id)}&at=${encodeURIComponent(event.start)}`,
    as,
  )

const now = Date.now()
const upcoming = (o: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'ev-next',
  title: 'Acme check-in',
  start: iso(now + 2 * hour),
  end: iso(now + 3 * hour),
  attendees: [{ email: ALICE }, { email: BOB }, { email: DANA, name: 'Dana Reyes' }],
  ...o,
})

describe('GET /api/calendar/prep', () => {
  it('R1–R3: earlier meetings with these people, what they decided, open tasks and action items', async () => {
    await write(
      'team',
      'meetings/2026/11/acme-1.md',
      meetingNote({
        title: 'Acme kickoff',
        date: iso(now - 30 * 24 * hour),
        attendees: [ALICE, 'Dana Reyes <dana@acme.com>'],
        body: '## Summary\n- Met Acme\n\n## Decisions\n<!-- Only what was agreed -->\n- Run a **pilot** in January\n- [x] Price per seat\n\n## Action items\n- [ ] Alice: send the airflow spec\n- [x] Done already',
      }),
    )
    await write(
      'alice',
      'meetings/2026/12/acme-2.md',
      meetingNote({
        title: 'Acme follow-up',
        date: iso(now - 7 * 24 * hour),
        attendees: [ALICE, DANA],
        body: '## Summary\n- They asked about pricing\n\n## Decisions\nNone recorded.',
      }),
    )
    // Not with these people, and one after the event: neither shows.
    await write(
      'team',
      'meetings/2026/12/other.md',
      meetingNote({ title: 'Other', date: iso(now - hour), attendees: [ALICE, SAM], body: 'x' }),
    )
    // Bob's (he's in the meeting), and Alice's own that names Dana.
    const bobs = await api('POST', '/api/tasks', ALICE, {
      title: 'Review the pilot',
      assignee: BOB,
    })
    const named = await api('POST', '/api/tasks', ALICE, { title: 'Send Dana the contract' })
    await api('POST', '/api/tasks', ALICE, { title: 'Unrelated, Danae' })
    calendar.events = [upcoming()]

    const p = await prep(calendar.events[0] as CalendarEvent)
    expect(p.event).toMatchObject({ id: 'ev-next', title: 'Acme check-in' })
    expect(p.meetings.map((m) => [m.title, m.decisions])).toEqual([
      ['Acme follow-up', []],
      ['Acme kickoff', ['Run a pilot in January', 'Price per seat']],
    ])
    expect(p.meetings[0]?.line).toBe('They asked about pricing')
    expect(p.actionItems).toEqual([
      {
        space: 'team',
        path: 'meetings/2026/11/acme-1.md',
        title: 'Acme kickoff',
        text: 'Alice: send the airflow spec',
      },
    ])
    expect(p.tasks.map((t) => t.id).sort()).toEqual([bobs.id, named.id].sort())
    expect(p.line).toBe('Last time: They asked about pricing · 3 open tasks')
  })

  it('R2: the same calendar series comes first, without unrelated notes from shared people', async () => {
    await write(
      'team',
      'meetings/2026/10/weekly.md',
      meetingNote({
        title: 'Weekly',
        date: iso(now - 60 * 24 * hour),
        attendees: [ALICE, SAM],
        series: 'series-1',
        body: '## Decisions\n- Ship on Fridays',
      }),
    )
    for (const n of [1, 2, 3])
      await write(
        'team',
        `meetings/2026/12/bob-${n}.md`,
        meetingNote({
          title: `Bob ${n}`,
          date: iso(now - n * 24 * hour),
          attendees: [ALICE, BOB],
          body: 'Talked',
        }),
      )
    const event = upcoming({ seriesId: 'series-1', attendees: [{ email: ALICE }, { email: BOB }] })
    calendar.events = [event]
    const p = await prep(event)
    expect(p.meetings.map((m) => m.title)).toEqual(['Weekly'])
    expect(p.meetings.find((m) => m.title === 'Weekly')?.sameSeries).toBe(true)
    expect(p.line).toBe('Last time: Ship on Fridays')
  })

  it('keeps standup and inventory history separate and skips empty recordings before limiting', async () => {
    const attendees = [ALICE, BOB]
    const standup = 'Example Daily Standup'
    const notes = [
      ['Example/Pat', '## Decisions\n- Approve the contract\n## Action items\n- [ ] Call Pat'],
      ['Example project review', 'Review the scope'],
      [
        standup,
        'The transcript captures only the opening greetings, so no meeting content was recorded.',
      ],
      [standup, 'The transcript is too short and fragmentary to say what the meeting covered.'],
      [standup, '## Decisions\nNone recorded.'],
      [standup, '## Decisions\n- Ship today'],
      ['Inventory tooling', 'Count stock on Friday'],
    ] as const
    for (const [i, [title, body]] of notes.entries()) {
      await write(
        'team',
        `meetings/2026/12/note-${i}.md`,
        meetingNote({ title, body, attendees, date: iso(now - (i + 1) * hour) }),
      )
    }
    const events = [standup, 'Inventory tooling meeting', 'Hiring'].map((title, i) =>
      upcoming({ id: `next-${i}`, title, attendees: attendees.map((email) => ({ email })) }),
    )
    calendar.events = events
    const [daily, inventory, hiring] = await Promise.all(events.map((event) => prep(event)))
    expect(daily?.meetings.map((m) => m.title)).toEqual([standup])
    expect(daily?.line).toBe('Last time: Ship today')
    expect(daily?.actionItems).toEqual([])
    expect(inventory?.meetings.map((m) => m.title)).toEqual(['Inventory tooling'])
    expect(hiring).toMatchObject({ meetings: [], actionItems: [], line: '' })
  })

  it('excludes internal teammates when matching external calls and detecting first meetings', async () => {
    await write(
      'team',
      'meetings/2026/12/intro-haven.md',
      meetingNote({
        title: 'Intro call',
        date: iso(now - 2 * hour),
        attendees: [ALICE, BOB, 'ben@haven.com'],
        body: '## Decisions\n- Send Haven deck',
      }),
    )
    const event = upcoming({
      id: 'ev-intro-acme',
      title: 'Intro call',
      attendees: [{ email: ALICE }, { email: BOB }, { email: DANA, name: 'Dana Reyes' }],
    })
    calendar.events = [event]
    const p = await prep(event)
    expect(p.meetings).toEqual([])
    expect(p.line).toBe('First meeting with them')
  })

  it('canonicalizes teammate email aliases and falls back from an empty personal copy to the team copy', async () => {
    const { useAddressBook } = await import('../../src/auth/index.js')
    useAddressBook((email) => (email === 'bob@old-domain.test' ? BOB : null))
    try {
      const sameDate = iso(now - 24 * hour)
      await write(
        'alice',
        'meetings/2026/12/inv-personal.md',
        meetingNote({
          title: 'Inventory tooling',
          date: sameDate,
          attendees: [ALICE, 'bob@old-domain.test'],
          event: 'ev-past-inv',
          body: 'The transcript captures only the opening greetings, so no meeting content was recorded.',
        }),
      )
      await write(
        'team',
        'meetings/2026/12/inv-team.md',
        meetingNote({
          title: 'Inventory tooling',
          date: sameDate,
          attendees: [ALICE, 'bob@old-domain.test'],
          event: 'ev-past-inv',
          body: '## Decisions\n- Migrate barcode API',
        }),
      )
      const event = upcoming({
        id: 'ev-inv-next',
        title: 'Inventory tooling meeting',
        attendees: [{ email: ALICE }, { email: BOB }],
      })
      calendar.events = [event]
      const p = await prep(event)
      expect(p.meetings.map((m) => [m.space, m.decisions])).toEqual([
        ['team', ['Migrate barcode API']],
      ])
    } finally {
      useAddressBook(null)
    }
  })

  it('R4: an outside guest gets a line: company, meetings, last, and their About note', async () => {
    await write(
      'team',
      'meetings/2026/11/acme-1.md',
      meetingNote({
        title: 'Acme kickoff',
        date: iso(now - 30 * 24 * hour),
        attendees: [ALICE, DANA],
        body: '## Decisions\n- Run a pilot',
      }),
    )
    await api('PUT', `/api/people/${DANA}/about`, ALICE, {
      text: 'Head of ops at Acme. Prefers email.',
      blobOid: null,
    })
    calendar.events = [upcoming()]
    const p = await prep(calendar.events[0] as CalendarEvent)
    // Bob is a member: no guest line for him.
    expect(p.guests).toEqual([
      {
        email: DANA,
        name: 'Dana Reyes',
        company: 'acme.com',
        linkedIn: {
          search: 'https://www.linkedin.com/search/results/people/?keywords=Dana%20Reyes',
        },
        meetings: 1,
        last: expect.objectContaining({ title: 'Acme kickoff' }),
        about: 'Head of ops at Acme. Prefers email.',
      },
    ])
    expect(p.line).toBe('Last time: Run a pilot')
  })

  it('R4: a first meeting says so, and personal mail has no company', async () => {
    const event = upcoming({
      attendees: [{ email: ALICE }, { email: 'pat@gmail.com', name: 'Pat Lee' }],
    })
    calendar.events = [event]
    const p = await prep(event)
    expect(p.meetings).toEqual([])
    expect(p.guests).toEqual([
      {
        email: 'pat@gmail.com',
        name: 'Pat Lee',
        company: null,
        linkedIn: { search: 'https://www.linkedin.com/search/results/people/?keywords=Pat%20Lee' },
        meetings: 0,
        last: null,
        about: '',
      },
    ])
    expect(p.line).toBe('First meeting with them')
  })

  it('R3: docs that name someone in the meeting, by full name', async () => {
    await write(
      'team',
      'meetings/2026/11/acme-1.md',
      meetingNote({
        title: 'Kickoff',
        date: iso(now - 9 * hour),
        attendees: [ALICE, 'Dana Reyes <dana@acme.com>'],
        body: 'x',
      }),
    )
    await write('team', 'docs/acme-plan.md', '# Acme plan\n\nDana Reyes owns the pilot.\n')
    await write('team', 'docs/unrelated.md', '# Unrelated\n\nNothing here about Dana.\n')
    calendar.events = [upcoming()]
    const p = await prep(calendar.events[0] as CalendarEvent)
    expect(p.docs).toEqual([{ space: 'team', path: 'docs/acme-plan.md', title: 'Acme plan' }])
  })

  it('R5: only what the member can read', async () => {
    await write(
      'bob',
      'meetings/2026/12/private.md',
      meetingNote({
        title: 'Bob private',
        date: iso(now - hour),
        attendees: [BOB, DANA],
        body: '## Decisions\n- Secret',
      }),
      BOB,
    )
    calendar.events = [upcoming()]
    const p = await prep(calendar.events[0] as CalendarEvent)
    expect(JSON.stringify(p)).not.toContain('Secret')
    expect(p.meetings).toEqual([])
  })

  it('R6: an event not on the calendar is a 404, bad input a 400', async () => {
    calendar.events = []
    const res = await call(
      'GET',
      `/api/calendar/prep?event=nope&at=${encodeURIComponent(iso(now))}`,
    )
    expect(res.status).toBe(404)
    expect((await call('GET', '/api/calendar/prep?event=x&at=soon')).status).toBe(400)
    expect((await call('GET', '/api/calendar/prep?at=2026-01-01T00:00:00Z')).status).toBe(400)
  })
})
