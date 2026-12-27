import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { meetingNotesByEvent } from '../api/calendar.js'
import { type Principal, useAddressBook } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { Index, type IndexFile } from '../index/index.js'
import { People } from '../people/service.js'
import type { Space } from '../spaces/index.js'
import { Tasks } from '../tasks/service.js'
import { Today } from '../today/service.js'
import type { CalendarEvent } from './calendar/types.js'
import { listMeetings } from './list.js'
import { previousInSeries } from './series.js'

// Today, the Meetings list, the calendar, series context and People read every meeting row in
// each visible space. The rows are kept per space until the index says it changed; these tests
// drive those public entry points over a real index and check that what they return is the same,
// that changes show at once, and that attendee addresses still follow the sign-in record.

const ME = 'alice@example.test'
const alice = { userId: 'u-alice', email: ME, name: 'Alice', handle: 'alice', isAdmin: false }
const principal = alice as Principal
const SPACES: Space[] = [
  { name: 'alice', kind: 'personal', label: 'Alice' },
  { name: 'team', kind: 'team', label: 'Team' },
]
const DAY = { from: '2026-12-11T00:00:00Z', to: '2026-12-12T00:00:00Z', date: '2026-12-11' }
const TODAY_EVENT: CalendarEvent = {
  id: 'evt-today',
  title: 'Acme sync',
  start: '2026-12-11T15:00:00Z',
  end: '2026-12-11T15:30:00Z',
  attendees: [{ email: ME }, { email: 'new@acme.test', name: 'Gina Guest' }],
}

const oid = (s: string) => createHash('sha1').update(s).digest('hex')
const raw = (path: string, content: string): IndexFile => ({ path, content, blobOid: oid(content) })
function note(path: string, fm: Record<string, unknown>, body = ''): IndexFile {
  const yaml = Object.entries(fm)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join('\n')
  return raw(path, `---\n${yaml}\n---\n${body}\n`)
}

const TEAM_FILES: IndexFile[] = [
  note(
    'meetings/2026/12/acme-1.md',
    {
      type: 'meeting',
      title: 'Acme sync',
      date: '2026-12-04T15:00:00Z',
      attendees: ['Alice <alice@example.test>', 'Old Guest <old@acme.test>'],
      companies: ['acme.test'],
      duration_min: 30,
      template: 'default',
      transcript: 'acme-1.transcript.md',
      calendar_event_id: 'evt-a1',
      calendar_series_id: 'series-acme',
    },
    '## Decisions\n- Ship the pilot\n\n- [ ] Alice: send the deck',
  ),
  raw('meetings/2026/12/acme-1.transcript.md', '**Alice:** hello\n'),
  note('meetings/2026/12/escape.md', {
    type: 'meeting',
    title: 'Escaping transcript',
    date: '2026-12-03T10:00:00+02:00',
    transcript: '../../secret.transcript.md',
  }),
  note('meetings/2026/12/gone.md', {
    type: 'meeting',
    title: 'Transcript gone',
    date: '2026-12-03T09:00:00Z',
    transcript: 'gone.transcript.md',
  }),
  note('meetings/2026/12/no-type.md', { title: 'No type', date: '2026-12-02T09:00:00Z' }),
  note('meetings/2026/12/bad-date.md', {
    type: 'meeting',
    title: 'Bad date',
    date: 'soon',
    attendees: ['old@acme.test'],
    calendar_event_id: 'evt-bad',
  }),
  note('meetings/2026/12/odd-types.md', {
    type: 'meeting',
    title: 'Odd types',
    date: '2026-12-02T08:00:00Z',
    attendees: 'bob@example.test',
    companies: [1, 'ACME.test', null],
    duration_min: '30',
    template: 5,
    calendar_event_id: 7,
    calendar_series_id: ['x'],
  }),
  raw('meetings/2026/12/no-frontmatter.md', 'Just some text\n'),
  raw('meetings/2026/12/list-frontmatter.md', '---\n- a\n- b\n---\nbody\n'),
  raw('meetings/2026/12/bad-yaml.md', '---\ntype: meeting\ndate: [unclosed\n---\nbody\n'),
  raw('meetings/2026/12/weird.transcript.md', '---\n[\n---\ntext\n'),
  note('meetings/projects/x/folder-note.md', {
    type: 'meeting',
    title: 'In a folder',
    date: '2026-12-01T12:00:00Z',
    attendees: ['Old Guest <old@acme.test>'],
    transcript: 'folder-note.transcript.md',
  }),
  raw('meetings/projects/x/folder-note.transcript.md', '**Me:** hi\n'),
  note('meetings/projects/x/outside.md', {
    type: 'meeting',
    title: 'Transcript outside the folder',
    date: '2026-12-01T11:00:00Z',
    transcript: 'outside.transcript.md',
  }),
  raw('meetings/projects/outside.transcript.md', 'not here\n'),
]

const ALICE_FILES: IndexFile[] = [
  note(
    'meetings/2026/12/mine.md',
    {
      type: 'meeting',
      title: 'Acme sync',
      date: '2026-12-11T15:00:00Z',
      attendees: ['old@acme.test'],
      calendar_event_id: 'evt-today',
    },
    '',
  ),
  note(
    'meetings/2026/12/acme-0.md',
    {
      type: 'meeting',
      title: 'Acme sync',
      date: '2026-11-27T15:00:00Z',
      attendees: ['old@acme.test'],
      calendar_event_id: 'evt-a0',
      calendar_series_id: 'series-acme',
    },
    'Private prep notes for the Acme pilot rollout.',
  ),
]

let index: Index

function services() {
  const spaces = {
    visibleSpaces: async () => SPACES,
    canAccess: () => true,
  }
  const tasks = new Tasks({
    git: {
      readFile: async () => {
        throw new HotsauceError('not_found', 'no git reads here')
      },
    } as never,
    index,
    spaces,
    syncer: { afterHeadChanged: async () => {} },
    log: () => {},
  })
  const calendar = { upcoming: async () => [TODAY_EVENT] }
  const today = new Today({
    index,
    spaces,
    tasks,
    notes: { list: async () => [] },
    calendar,
    now: () => new Date('2026-12-11T09:00:00Z'),
  })
  const people = new People({
    index,
    spaces,
    tasks,
    calendar,
    git: { readFile: async () => ({ content: '' }) } as never,
    syncer: { afterHeadChanged: async () => {} },
    internalDomains: ['example.test'],
    now: () => new Date('2026-12-11T09:00:00Z'),
  })
  const git = {
    readFile: async (space: string, path: string) => {
      const body = index.bodyAt(space, path)
      if (!body) throw new HotsauceError('not_found', path)
      return { content: body.body }
    },
  }
  const deps = { index, spaces } as never
  return {
    today: () => today.view(principal, DAY),
    meetings: (filters = {}) => listMeetings(index, ['alice', 'team'], filters),
    byEvent: async () => [...(await meetingNotesByEvent(deps, principal))],
    series: () =>
      previousInSeries({ index, git: git as never, spaces }, principal, {
        seriesId: 'series-acme',
        date: '2026-12-11T15:00:00Z',
        space: 'alice',
        path: 'meetings/2026/12/mine.md',
      }),
    prep: () => people.prep(principal, TODAY_EVENT),
    person: () => people.get(principal, 'old@acme.test'),
  }
}

beforeEach(() => {
  index = new Index(':memory:')
  index.upsertSpace({ name: 'alice', kind: 'personal', ownerEmail: ME })
  index.upsertSpace({ name: 'team', kind: 'team', ownerEmail: null })
  index.upsertFiles('team', TEAM_FILES)
  index.upsertFiles('alice', ALICE_FILES)
})

afterEach(() => {
  useAddressBook(null)
  index.close()
})

describe('kept meeting rows', () => {
  it('lists the same meetings, malformed notes and transcripts included, on every call', async () => {
    const s = services()
    const list = s.meetings()
    expect(list.map((m) => [m.space, m.path, m.date, m.hasTranscript, m.folder])).toEqual([
      ['alice', 'meetings/2026/12/mine.md', '2026-12-11T15:00:00Z', false, null],
      ['team', 'meetings/2026/12/acme-1.md', '2026-12-04T15:00:00Z', true, null],
      ['team', 'meetings/2026/12/gone.md', '2026-12-03T09:00:00Z', false, null],
      ['team', 'meetings/2026/12/escape.md', '2026-12-03T10:00:00+02:00', false, null],
      ['team', 'meetings/2026/12/odd-types.md', '2026-12-02T08:00:00Z', false, null],
      ['team', 'meetings/projects/x/folder-note.md', '2026-12-01T12:00:00Z', true, 'projects'],
      ['team', 'meetings/projects/x/outside.md', '2026-12-01T11:00:00Z', false, 'projects'],
      ['alice', 'meetings/2026/12/acme-0.md', '2026-11-27T15:00:00Z', false, null],
      ['team', 'meetings/2026/12/bad-date.md', 'soon', false, null],
    ])
    expect(list[1]).toEqual({
      space: 'team',
      path: 'meetings/2026/12/acme-1.md',
      title: 'Acme sync',
      date: '2026-12-04T15:00:00Z',
      duration_min: 30,
      attendees: ['Alice <alice@example.test>', 'Old Guest <old@acme.test>'],
      companies: ['acme.test'],
      template: 'default',
      hasTranscript: true,
      folder: null,
      blobOid: expect.stringMatching(/^[0-9a-f]{40}$/),
    })
    expect(list.find((m) => m.path.endsWith('odd-types.md'))).toEqual({
      space: 'team',
      path: 'meetings/2026/12/odd-types.md',
      title: 'Odd types',
      date: '2026-12-02T08:00:00Z',
      duration_min: null,
      attendees: [],
      companies: ['ACME.test'],
      template: null,
      hasTranscript: false,
      folder: null,
      blobOid: expect.stringMatching(/^[0-9a-f]{40}$/),
    })
    expect(s.meetings()).toEqual(list)

    // A folder: only its notes, and only transcripts inside it count.
    const folder = s.meetings({ folder: 'projects/x' })
    expect(folder.map((m) => [m.path, m.hasTranscript])).toEqual([
      ['meetings/projects/x/folder-note.md', true],
      ['meetings/projects/x/outside.md', false],
    ])
    expect(s.meetings({ folder: 'projects/x' })).toEqual(folder)
    // Filters still apply.
    expect(
      s.meetings({ company: 'acme.test', from: '2026-12-01', to: '2026-12-31' }).map((m) => m.path),
    ).toEqual(['meetings/2026/12/odd-types.md', 'meetings/2026/12/acme-1.md'].reverse())
    expect(s.meetings({ person: 'old@acme.test' }).map((m) => m.path)).toEqual([
      'meetings/2026/12/mine.md',
      'meetings/2026/12/acme-1.md',
      'meetings/projects/x/folder-note.md',
      'meetings/2026/12/acme-0.md',
      'meetings/2026/12/bad-date.md',
    ])
  })

  it('gives Today, the calendar, series context and People the same answers on a repeat call', async () => {
    const s = services()
    const today = await s.today()
    expect(today.meetings.events).toEqual([
      {
        id: 'evt-today',
        title: 'Acme sync',
        start: '2026-12-11T15:00:00Z',
        end: '2026-12-11T15:30:00Z',
        attendees: TODAY_EVENT.attendees,
        meetLink: null,
        note: { space: 'alice', path: 'meetings/2026/12/mine.md' },
        prep: null,
      },
    ])
    expect(today.actionItems).toEqual([
      {
        space: 'team',
        path: 'meetings/2026/12/acme-1.md',
        title: 'Acme sync',
        date: '2026-12-04T15:00:00Z',
        items: [{ line: expect.any(Number), text: 'Alice: send the deck' }],
      },
    ])
    expect(await s.today()).toEqual(today)

    const byEvent = await s.byEvent()
    expect(byEvent).toEqual([
      ['evt-a0', { space: 'alice', path: 'meetings/2026/12/acme-0.md', title: 'Acme sync' }],
      ['evt-today', { space: 'alice', path: 'meetings/2026/12/mine.md', title: 'Acme sync' }],
      ['evt-a1', { space: 'team', path: 'meetings/2026/12/acme-1.md', title: 'Acme sync' }],
      ['evt-bad', { space: 'team', path: 'meetings/2026/12/bad-date.md', title: 'Bad date' }],
    ])
    expect(await s.byEvent()).toEqual(byEvent)

    const series = await s.series()
    expect(series.map((n) => [n.title, n.date])).toEqual([
      ['Acme sync', '2026-12-04T15:00:00Z'],
      ['Acme sync', '2026-11-27T15:00:00Z'],
    ])
    expect(await s.series()).toEqual(series)

    const prep = await s.prep()
    expect(prep.meetings).toEqual([])
    expect(prep.guests.map((g) => [g.email, g.meetings])).toEqual([['new@acme.test', 0]])
    expect(await s.prep()).toEqual(prep)

    const person = await s.person()
    expect(person.history.map((m) => m.path)).toEqual([
      'meetings/2026/12/mine.md',
      'meetings/2026/12/acme-1.md',
      'meetings/projects/x/folder-note.md',
      'meetings/2026/12/acme-0.md',
      'meetings/2026/12/bad-date.md',
    ])
    expect(await s.person()).toEqual(person)
  })

  it('shows a new, an edited and a deleted meeting on the next call', async () => {
    const s = services()
    expect(s.meetings()).toHaveLength(9)
    expect(await s.byEvent()).toHaveLength(4)

    index.upsertFiles('team', [
      note('meetings/2026/12/new.md', {
        type: 'meeting',
        title: 'Brand new',
        date: '2026-12-10T10:00:00Z',
        calendar_event_id: 'evt-new',
        transcript: 'new.transcript.md',
      }),
    ])
    expect(s.meetings()[1]).toMatchObject({
      path: 'meetings/2026/12/new.md',
      title: 'Brand new',
      hasTranscript: false,
    })
    expect(new Map(await s.byEvent()).get('evt-new')).toEqual({
      space: 'team',
      path: 'meetings/2026/12/new.md',
      title: 'Brand new',
    })

    // Its transcript arrives: the note says so on the next call.
    index.upsertFiles('team', [raw('meetings/2026/12/new.transcript.md', 'hi\n')])
    expect(s.meetings()[1]).toMatchObject({ path: 'meetings/2026/12/new.md', hasTranscript: true })

    index.upsertFiles('team', [
      note('meetings/2026/12/new.md', {
        type: 'meeting',
        title: 'Renamed',
        date: '2026-12-10T10:00:00Z',
        attendees: ['Old Guest <old@acme.test>'],
      }),
    ])
    expect(s.meetings()[1]).toMatchObject({
      title: 'Renamed',
      attendees: ['Old Guest <old@acme.test>'],
      hasTranscript: false,
    })
    expect(new Map(await s.byEvent()).has('evt-new')).toBe(false)
    expect((await s.person()).history.map((m) => m.path)).toContain('meetings/2026/12/new.md')

    index.removeFiles('team', ['meetings/2026/12/new.md', 'meetings/2026/12/acme-1.md'])
    const paths = s.meetings().map((m) => m.path)
    expect(paths).not.toContain('meetings/2026/12/new.md')
    expect(paths).not.toContain('meetings/2026/12/acme-1.md')
    expect((await s.today()).actionItems).toEqual([])
    expect(new Map(await s.byEvent()).has('evt-a1')).toBe(false)
  })

  it('maps attendee addresses through the sign-in record on every call, with no index change', async () => {
    const s = services()
    expect((await s.today()).meetings.events[0]?.prep).toBeNull()
    expect((await s.prep()).meetings).toEqual([])

    // The guest's old address now belongs to their new one.
    useAddressBook((email) => (email === 'old@acme.test' ? 'new@acme.test' : null))
    expect((await s.today()).meetings.events[0]?.prep).toEqual({
      space: 'team',
      path: 'meetings/2026/12/acme-1.md',
      title: 'Acme sync',
      date: '2026-12-04T15:00:00Z',
      line: 'Ship the pilot',
    })
    expect((await s.prep()).meetings.map((m) => m.path)).toEqual([
      'meetings/2026/12/acme-1.md',
      'meetings/2026/12/acme-0.md',
    ])

    useAddressBook(null)
    expect((await s.today()).meetings.events[0]?.prep).toBeNull()
    expect((await s.prep()).meetings).toEqual([])
  })

  it('reads each space’s meeting rows once until that space changes', async () => {
    const s = services()
    const listFiles = vi.spyOn(index, 'listFiles')
    const meetingReads = () => listFiles.mock.calls.filter(([o]) => o.kind === 'meeting').length

    await s.today()
    expect(meetingReads()).toBe(2)
    await s.today()
    s.meetings()
    s.meetings({ folder: 'projects/x' })
    await s.byEvent()
    await s.series()
    await s.prep()
    expect(meetingReads()).toBe(2)

    // Only the space that changed is read again.
    index.upsertFiles('team', [raw('docs/a.md', '# A\n')])
    s.meetings()
    expect(
      listFiles.mock.calls.filter(([o]) => o.kind === 'meeting').map(([o]) => o.space),
    ).toEqual(['alice', 'team', 'team'])
  })
})
