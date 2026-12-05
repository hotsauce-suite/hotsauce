import { describe, expect, it } from 'vitest'
import { cleanHeadline, cleanTitle, parsePersonalAnswer } from './prompt.js'
import {
  meetingsInYear,
  meetingTotals,
  meetingYears,
  parseAttendee,
  personalMeetingStats,
  quoteCandidates,
  type RecapMeeting,
} from './stats.js'

const NY = 'America/New_York'
const ME = 'me@example.test'

function m(date: string, extra: Partial<RecapMeeting> = {}): RecapMeeting {
  return {
    space: 'me',
    path: `meetings/${date}.md`,
    title: `Meeting ${date}`,
    date,
    durationMin: 30,
    attendees: [],
    companies: [],
    calendarEventId: null,
    ...extra,
  }
}

describe('parseAttendee', () => {
  it('reads a name and address, or a bare address', () => {
    expect(parseAttendee('Dana Lee <Dana@Acme.test>')).toEqual({
      name: 'Dana Lee',
      email: 'dana@acme.test',
    })
    expect(parseAttendee('sam@acme.test')).toEqual({
      name: 'sam@acme.test',
      email: 'sam@acme.test',
    })
    expect(parseAttendee('Just a name')).toBeNull()
  })
})

describe('meetingsInYear', () => {
  it('uses the member’s zone for the year', () => {
    // 11 PM on Dec 31 in New York is already Jan 1 in UTC.
    const late = m('2026-12-31T23:00:00-05:00')
    expect(meetingsInYear([late], 2026, NY)).toHaveLength(1)
    expect(meetingsInYear([late], 2027, 'UTC')).toHaveLength(1)
    expect(meetingsInYear([late], 2026, 'UTC')).toHaveLength(0)
  })

  it('counts two notes of one calendar event on one day once (R2)', () => {
    const a = m('2026-03-02T10:00:00-05:00', { calendarEventId: 'ev1', space: 'me' })
    const b = m('2026-03-02T10:01:00-05:00', { calendarEventId: 'ev1', space: 'team' })
    const nextWeek = m('2026-03-09T10:00:00-05:00', { calendarEventId: 'ev1' })
    expect(meetingsInYear([a, b, nextWeek], 2026, NY)).toHaveLength(2)
  })

  it('skips dates that don’t parse', () => {
    expect(meetingsInYear([m('not a date')], 2026, NY)).toHaveLength(0)
    expect(
      meetingYears([m('nope'), m('2025-05-01T09:00:00Z'), m('2026-01-01T15:00:00Z')], NY),
    ).toEqual([2026, 2025])
  })

  it('never returns more meetings than it was given, for any mix of dates', () => {
    for (let seed = 1; seed < 200; seed++) {
      const list = Array.from({ length: seed % 17 }, (_, i) =>
        m(
          new Date(Date.UTC(2025 + ((seed + i) % 3), (seed * i) % 12, 1 + (i % 27))).toISOString(),
          {
            calendarEventId: i % 3 === 0 ? `e${i % 5}` : null,
          },
        ),
      )
      const years = [2025, 2026, 2027].map((y) => meetingsInYear(list, y, NY).length)
      expect(years.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(list.length)
    }
  })
})

describe('personalMeetingStats', () => {
  const meetings = [
    m('2026-03-02T10:00:00-05:00', {
      durationMin: 45,
      attendees: [`Me <${ME}>`, 'Dana Lee <dana@acme.test>', 'sam@acme.test'],
      companies: ['acme.test'],
    }),
    m('2026-03-03T10:00:00-05:00', {
      title: 'Board',
      durationMin: 120,
      attendees: ['dana@acme.test', `Me <${ME}>`],
      companies: ['acme.test'],
    }),
    m('2026-07-14T10:00:00-04:00', {
      durationMin: null,
      attendees: ['Priya <priya@globex.test>', 'Dana Lee <dana@acme.test>'],
      companies: ['globex.test'],
    }),
  ]
  const stats = personalMeetingStats(meetings, NY, 'ME@example.test')

  it('counts meetings, minutes, people (not the member) and companies', () => {
    expect(stats.meetings).toBe(3)
    expect(stats.minutes).toBe(165)
    expect(stats.people).toBe(3)
    expect(stats.companies).toBe(2)
    expect(stats.topCompanies[0]).toEqual({ domain: 'acme.test', meetings: 2 })
  })

  it('names who they met most, keeping a real name over a bare address', () => {
    expect(stats.topPeople[0]).toEqual({ name: 'Dana Lee', email: 'dana@acme.test', meetings: 3 })
    expect(stats.topPeople.map((p) => p.email)).not.toContain(ME)
  })

  it('finds the busiest month and weekday, the longest and the first meeting', () => {
    expect(stats.busiestMonth).toEqual({ month: 3, meetings: 2 })
    expect(stats.byMonth[6]).toBe(1)
    expect(stats.busiestWeekday).toEqual({ weekday: 2, meetings: 2 }) // Tuesdays
    expect(stats.longest).toMatchObject({ title: 'Board', minutes: 120 })
    expect(stats.first?.date).toBe('2026-03-02T10:00:00-05:00')
  })

  it('is empty for no meetings', () => {
    const none = personalMeetingStats([], NY, ME)
    expect(none).toMatchObject({ meetings: 0, minutes: 0, people: 0, longest: null, first: null })
    expect(none.busiestMonth).toBeNull()
  })
})

describe('meetingTotals', () => {
  it('can leave addresses out of people (outside people only, R7)', () => {
    const totals = meetingTotals(
      [m('2026-01-05T10:00:00Z', { attendees: ['a@example.test', 'b@acme.test'] })],
      'UTC',
      { exclude: (e) => e.endsWith('@example.test') },
    )
    expect(totals.people).toBe(1)
  })
})

describe('quoteCandidates', () => {
  it('keeps lines of 6–40 words, spread evenly up to the cap', () => {
    const lines = [
      { text: 'Too short.' },
      { text: 'This one is long enough to be a quote.' },
      { text: Array.from({ length: 41 }, () => 'word').join(' ') },
    ]
    expect(quoteCandidates(lines).map((l) => l.text)).toEqual([
      'This one is long enough to be a quote.',
    ])
    const many = Array.from({ length: 1000 }, (_, i) => ({
      text: `line ${i} has enough words here`,
    }))
    const picked = quoteCandidates(many, 300)
    expect(picked).toHaveLength(300)
    expect(picked[0]?.text).toBe('line 0 has enough words here')
    expect(picked.at(-1)?.text).not.toBe('line 299 has enough words here')
  })
})

describe('the model’s answers', () => {
  it('only takes a candidate number it was given (R4)', () => {
    expect(parsePersonalAnswer('{"title": "Head of Things", "quote": 2}', 3)).toEqual({
      title: 'Head of Things',
      quote: 2,
    })
    expect(parsePersonalAnswer('Sure! {"title": "x", "quote": 9}', 3)).toEqual({
      title: null,
      quote: 0,
    })
    expect(parsePersonalAnswer('not json', 3)).toEqual({ title: null, quote: 0 })
  })

  it('cleans a title and a headline to plain text of the right length', () => {
    expect(cleanTitle('**Chief of [Unblocking](https://x.test) Things**')).toBe(
      'Chief of Unblocking Things',
    )
    expect(cleanTitle('One')).toBeNull()
    expect(cleanTitle(Array.from({ length: 9 }, () => 'w').join(' '))).toBeNull()
    expect(cleanHeadline('"A year of shipping."')).toBe('A year of shipping.')
    expect(cleanHeadline('Hi')).toBeNull()
  })
})
