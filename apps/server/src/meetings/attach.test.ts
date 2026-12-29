import { parseFrontmatter } from '@hotsauce/format'
import { describe, expect, it, vi } from 'vitest'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import type { CommitResult, GitStore } from '../git/index.js'
import { attachMeeting } from './attach.js'
import type { CalendarEvent, CalendarSource } from './calendar/types.js'
import { blobOidOf } from './enhance/note.js'
import type { MeetingTemplates } from './templates.js'

function calendarOf(events: CalendarEvent[]): CalendarSource {
  return {
    upcoming: async (_principal, range) => {
      const from = Date.parse(range.from)
      const to = Date.parse(range.to)
      return events.filter((e) => Date.parse(e.end) > from && Date.parse(e.start) < to)
    },
  }
}

const mira: Principal = {
  userId: 'user-mira',
  email: 'mira@hotsauce.example',
  name: 'Mira Chen',
  handle: 'mira',
  isAdmin: false,
}

function makeNote(extraFrontmatter = '', body = '# 10:12 PM Voice note\n\nSome notes here.\n') {
  return [
    '---',
    'id: 01J00000000000000000000001',
    'type: meeting',
    'title: 10:12 PM Voice note',
    'date: 2026-12-16T18:12:00Z',
    'duration_min: 3',
    'attendees:',
    '  - Mira Chen <mira@hotsauce.example>',
    'companies: []',
    'template: voice-note',
    'transcript: 2026-12-16-voice-note.transcript.md',
    extraFrontmatter,
    '---',
    body,
  ]
    .filter((line) => line !== '')
    .join('\n')
}

function fakeTemplates(): Pick<MeetingTemplates, 'getTemplate'> {
  return {
    getTemplate: async (_principal, id) => ({
      id,
      name: id === '1-on-1' ? '1-on-1' : 'General',
      description: '',
      preamble: '',
      sections: [{ heading: 'Summary', title: 'Summary', instructions: '' }],
      source: 'builtin',
    }),
  }
}

type CommitArg = Parameters<GitStore['commit']>[1]

function fakeGit(initial: string) {
  let committed: CommitArg | null = null
  const git: Pick<GitStore, 'readFile' | 'commit'> = {
    readFile: async () => ({ content: initial, blobOid: 'blob-1', commitOid: 'c1' }),
    commit: async (_space, input) => {
      committed = input
      const result: CommitResult = { status: 'committed', oid: 'c2', blobOid: 'blob-2' }
      return result
    },
  }
  return { git, getCommitted: () => committed }
}

describe('attachMeeting', () => {
  const event: CalendarEvent = {
    id: 'evt-acme',
    title: 'Acme Q4 Review',
    start: '2026-12-16T17:00:00Z',
    end: '2026-12-16T17:30:00Z',
    attendees: [
      { email: 'mira@hotsauce.example', name: 'Mira Chen' },
      { email: 'alex@acme.example', name: 'Alex Rivera' },
    ],
    seriesId: 'series-acme-weekly',
  }

  it('patches frontmatter in place to match a recorded meeting and keeps the body intact', async () => {
    const body = '# 10:12 PM Voice note\n\nImportant thought about Acme.\n'
    const { git, getCommitted } = fakeGit(makeNote('', body))
    const calendar = calendarOf([event])
    const afterCommit = vi.fn(async () => {})

    const result = await attachMeeting(
      {
        git,
        calendar,
        templates: fakeTemplates(),
        internalDomains: ['hotsauce.example'],
        afterCommit,
      },
      mira,
      {
        space: 'mira',
        path: 'meetings/2026/12/2026-12-16-voice-note.md',
        eventId: 'evt-acme',
      },
    )

    expect(result).toEqual({
      path: 'meetings/2026/12/2026-12-16-voice-note.md',
      title: 'Acme Q4 Review',
      template: 'general',
      date: '2026-12-16T17:00:00Z',
      calendarEventId: 'evt-acme',
      calendarSeriesId: 'series-acme-weekly',
      attendees: ['Mira Chen <mira@hotsauce.example>', 'Alex Rivera <alex@acme.example>'],
      companies: ['acme.example'],
    })

    const committed = getCommitted()
    expect(committed).not.toBeNull()
    expect(committed?.message).toBe('meetings: attach "Acme Q4 Review"')
    expect(committed?.base).toEqual({
      path: 'meetings/2026/12/2026-12-16-voice-note.md',
      blobOid: 'blob-1',
    })
    const change = committed?.changes[0]
    expect(
      change && 'content' in change && typeof change.content === 'string' ? change.content : '',
    ).toContain(body)
    const parsed = parseFrontmatter(
      change && 'content' in change && typeof change.content === 'string' ? change.content : '',
    )
    expect(parsed.data.calendar_event_id).toBe('evt-acme')
    expect(parsed.data.calendar_series_id).toBe('series-acme-weekly')
    expect(parsed.data.template).toBe('general')
    expect(parsed.data.title).toBe('Acme Q4 Review')
    expect(parsed.data.companies).toEqual(['acme.example'])
    expect(afterCommit).toHaveBeenCalledOnce()
  })

  // docs/PLAN-right-meeting.md R4, R5
  it('moves a note linked to the wrong event: heading, details, and it still counts as unedited', async () => {
    const body = '# Daily standup\n\n- my own line\n\n## Summary\n\n- Daily standup moved\n'
    const linked = (text: string, blobOf = text) =>
      makeNote(
        [
          'calendar_event_id: evt-standup',
          'calendar_series_id: series-standup',
          'speaker_guesses: {Speaker 1: Sam Ortiz}',
          `models: {enhance: some-model, enhanced_blob: ${blobOidOf(blobOf)}}`,
        ].join('\n'),
        text,
      )
        .replace('title: 10:12 PM Voice note', 'title: Daily standup')
        .replace('template: voice-note', 'template: general')
    const move = async (note: string) => {
      const { git, getCommitted } = fakeGit(note)
      await attachMeeting(
        {
          git,
          calendar: calendarOf([event]),
          templates: fakeTemplates(),
          internalDomains: ['hotsauce.example'],
          afterCommit: async () => {},
        },
        mira,
        { space: 'mira', path: 'meetings/2026/12/x.md', eventId: 'evt-acme' },
      )
      const change = getCommitted()?.changes[0]
      if (!change || !('content' in change) || typeof change.content !== 'string') {
        throw new Error('nothing committed')
      }
      const parsed = parseFrontmatter(change.content)
      return { data: parsed.data as Record<string, unknown>, body: parsed.body }
    }

    const moved = await move(linked(body))
    expect(moved.body).toBe(body.replace('# Daily standup', '# Acme Q4 Review'))
    expect(moved.data).toMatchObject({
      title: 'Acme Q4 Review',
      calendar_event_id: 'evt-acme',
      calendar_series_id: 'series-acme-weekly',
      companies: ['acme.example'],
      models: { enhance: 'some-model', enhanced_blob: blobOidOf(moved.body) },
    })

    expect(moved.data).not.toHaveProperty('speaker_guesses')

    // Edited since it was enhanced: still counts as edited, so Enhance asks first.
    const edited = await move(linked(body, 'what Enhance wrote'))
    expect(edited.data.models).toMatchObject({ enhanced_blob: blobOidOf('what Enhance wrote') })

    // A heading the member wrote themselves stays.
    const own = body.replace('# Daily standup', '# My own heading')
    expect((await move(linked(own))).body).toBe(own)
  })

  it('finds events on another day when `at` is supplied and clears stale series id', async () => {
    const oldEvent: CalendarEvent = {
      id: 'evt-last-week',
      title: 'Kickoff',
      start: '2026-12-10T15:00:00Z',
      end: '2026-12-10T16:00:00Z',
      attendees: [],
    }
    const { git, getCommitted } = fakeGit(makeNote('calendar_series_id: old-series'))
    const calendar = calendarOf([oldEvent])

    const result = await attachMeeting(
      {
        git,
        calendar,
        templates: fakeTemplates(),
        internalDomains: ['hotsauce.example'],
        afterCommit: async () => {},
      },
      mira,
      {
        space: 'mira',
        path: 'meetings/2026/12/2026-12-16-voice-note.md',
        eventId: 'evt-last-week',
        at: '2026-12-10T15:00:00Z',
        template: '1-on-1',
      },
    )

    expect(result.calendarSeriesId).toBeUndefined()
    expect(result.template).toBe('1-on-1')
    expect(result.attendees).toEqual(['Mira Chen <mira@hotsauce.example>'])
    const change = getCommitted()?.changes[0]
    const parsed = parseFrontmatter(
      change && 'content' in change && typeof change.content === 'string' ? change.content : '',
    )
    expect(parsed.data.calendar_series_id).toBeUndefined()
  })

  it('rejects missing calendar events with 404', async () => {
    const { git } = fakeGit(makeNote())
    await expect(
      attachMeeting(
        {
          git,
          calendar: calendarOf([]),
          templates: fakeTemplates(),
          internalDomains: ['hotsauce.example'],
          afterCommit: async () => {},
        },
        mira,
        {
          space: 'mira',
          path: 'meetings/2026/12/2026-12-16-voice-note.md',
          eventId: 'nope',
        },
      ),
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('rejects non-meeting notes with bad_request', async () => {
    const { git } = fakeGit('---\ntitle: Plain doc\n---\nHello\n')
    await expect(
      attachMeeting(
        {
          git,
          calendar: calendarOf([event]),
          templates: fakeTemplates(),
          internalDomains: ['hotsauce.example'],
          afterCommit: async () => {},
        },
        mira,
        {
          space: 'mira',
          path: 'docs/hello.md',
          eventId: 'evt-acme',
        },
      ),
    ).rejects.toBeInstanceOf(HotsauceError)
  })

  it('rejects with conflict while transcript cleanup is running', async () => {
    const { git } = fakeGit(makeNote())
    await expect(
      attachMeeting(
        {
          git,
          calendar: calendarOf([event]),
          templates: fakeTemplates(),
          internalDomains: ['hotsauce.example'],
          afterCommit: async () => {},
          transcriptBusy: () => true,
        },
        mira,
        {
          space: 'mira',
          path: 'meetings/2026/12/2026-12-16-voice-note.md',
          eventId: 'evt-acme',
        },
      ),
    ).rejects.toMatchObject({ code: 'conflict' })
  })
})
