import { describe, expect, it } from 'vitest'
import {
  decisionsOf,
  linkedInFor,
  MAX_DECISIONS,
  matchPrepMeetings,
  prepLine,
  prepSubject,
  prepSummary,
  usefulPrepLine,
} from './prep.js'

describe('decisionsOf', () => {
  it('reads the list under a Decisions heading, plain, and stops at the next heading', () => {
    const body = [
      '## Summary',
      '- Not this',
      '## Decisions',
      '<!-- Only what was agreed.',
      'spanning lines -->',
      '- Run a **pilot** in `January`',
      '1. [x] Price per seat',
      '',
      '## Action items',
      '- [ ] Not a decision',
    ].join('\n')
    expect(decisionsOf(body)).toEqual(['Run a pilot in January', 'Price per seat'])
  })

  it('knows other wordings, and "None recorded." is none', () => {
    expect(decisionsOf('### What we decided\n- Go')).toEqual(['Go'])
    expect(decisionsOf('# Key decisions\n* Go')).toEqual(['Go'])
    expect(decisionsOf('## Decisions\nNone recorded.')).toEqual([])
    expect(decisionsOf('## Decision log\nNothing yet')).toEqual([])
    expect(decisionsOf('## Decisions\n- Nothing ships before Q2')).toEqual([
      'Nothing ships before Q2',
    ])
    expect(decisionsOf('## Summary\n- Go')).toEqual([])
    expect(decisionsOf('## Next steps\n- Send the one-pager')).toEqual(['Send the one-pager'])
  })

  it('never returns more than three, each short and non-empty', () => {
    const words = ['', ' ', 'None', '**', 'a'.repeat(400), '[x] done', '<!-- x -->', 'Go', '# Not']
    for (let n = 0; n < 200; n++) {
      const lines = Array.from(
        { length: n % 12 },
        (_, i) => `- ${words[(n * 7 + i * 3) % words.length]}`,
      )
      const out = decisionsOf(['## Decisions', ...lines].join('\n'))
      expect(out.length).toBeLessThanOrEqual(MAX_DECISIONS)
      for (const d of out) {
        expect(d.length).toBeGreaterThan(0)
        expect(d.length).toBeLessThanOrEqual(160)
      }
    }
  })
})

describe('prepSubject, prepLine and usefulPrepLine', () => {
  it('normalizes trailing meeting suffixes and drops bare generic titles', () => {
    expect(prepSubject('Inventory tooling meeting')).toBe('inventory tooling')
    expect(prepSubject('Acme check-in')).toBe('acme')
    expect(prepSubject('Sync')).toBe('')
    expect(prepSubject('Sync call')).toBe('')
    expect(prepSubject('Catch-up call')).toBe('')
    expect(prepSubject('Meeting')).toBe('')
    expect(prepSubject('Catch-up')).toBe('')
    expect(prepSubject('Kickoff')).toBe('')
  })

  it('skips multi-line comments and None recorded in prepLine and rejects empty-transcript boilerplate', () => {
    expect(prepLine('<!-- multi\nline -->\n## Summary\n- Shipped v2.')).toBe('Shipped v2.')
    expect(prepLine('## Decisions\nNone recorded.\n\n## Summary\n- Pricing due Friday.')).toBe(
      'Pricing due Friday.',
    )
    expect(
      usefulPrepLine(
        'The transcript captures only the opening greetings, so no meeting content, outcomes or decisions were recorded.',
      ),
    ).toBe(false)
    expect(usefulPrepLine('The recording covers only brief small talk.')).toBe(false)
    expect(usefulPrepLine('Agreed to launch on Tuesday.')).toBe(true)
  })
})

describe('matchPrepMeetings', () => {
  const isTeam = (email: string) => email.endsWith('@example.test')
  const start = '2026-12-16T10:00:00Z'
  const note = (o: {
    path: string
    title: string
    hoursAgo: number
    attendees: string[]
    seriesId?: string | null
    eventId?: string | null
    personal?: boolean
  }) => ({
    space: o.personal ? 'alice' : 'team',
    path: o.path,
    title: o.title,
    date: new Date(Date.parse(start) - o.hoursAgo * 3_600_000).toISOString(),
    time: Date.parse(start) - o.hoursAgo * 3_600_000,
    attendees: o.attendees,
    eventId: o.eventId ?? null,
    seriesId: o.seriesId ?? null,
    personal: o.personal ?? false,
  })

  it('does not cross-match external meetings that share only internal teammates', () => {
    const notes = [
      note({
        path: 'haven.md',
        title: 'Intro call',
        hoursAgo: 2,
        attendees: ['alice@example.test', 'rajiv@example.test', 'ben@haven.com'],
      }),
      note({
        path: 'standup.md',
        title: 'Daily standup',
        hoursAgo: 1,
        attendees: ['alice@example.test', 'rajiv@example.test'],
      }),
    ]
    const res = matchPrepMeetings(
      {
        id: 'ev-acme',
        title: 'Intro call',
        start,
        others: ['rajiv@example.test', 'dana@acme.com'],
      },
      notes,
      isTeam,
    )
    expect(res.candidates).toEqual([])
    expect(res.metBefore).toBe(false)
  })

  it('marks metBefore true for an outside guest met in an earlier different-subject call', () => {
    const notes = [
      note({
        path: 'prior.md',
        title: 'Acme demo',
        hoursAgo: 48,
        attendees: ['alice@example.test', 'dana@acme.com'],
      }),
    ]
    const res = matchPrepMeetings(
      {
        id: 'ev-pricing',
        title: 'Pricing review',
        start,
        others: ['rajiv@example.test', 'dana@acme.com'],
      },
      notes,
      isTeam,
    )
    expect(res.candidates).toEqual([])
    expect(res.metBefore).toBe(true)
  })

  it('keeps internal meetings separate from external guest notes and generic titles', () => {
    const notes = [
      note({
        path: 'haven.md',
        title: 'Haven/Ben Cogan',
        hoursAgo: 1,
        attendees: ['alice@example.test', 'rajiv@example.test', 'ben@haven.com'],
      }),
      note({
        path: 'inv-ext.md',
        title: 'Inventory tooling',
        hoursAgo: 2,
        attendees: ['alice@example.test', 'rajiv@example.test', 'vendor@supply.com'],
      }),
      note({
        path: 'inv-int.md',
        title: 'Inventory tooling',
        hoursAgo: 4,
        attendees: ['alice@example.test', 'rajiv@example.test'],
      }),
      note({
        path: 'sync.md',
        title: 'Sync',
        hoursAgo: 3,
        attendees: ['alice@example.test', 'rajiv@example.test'],
      }),
    ]
    const inv = matchPrepMeetings(
      {
        id: 'ev-inv',
        title: 'Inventory tooling meeting',
        start,
        others: ['rajiv@example.test'],
      },
      notes,
      isTeam,
    )
    expect(inv.candidates.map((c) => c.path)).toEqual(['inv-int.md'])

    const generic = matchPrepMeetings(
      {
        id: 'ev-sync',
        title: 'Sync',
        start,
        others: ['rajiv@example.test'],
      },
      notes,
      isTeam,
    )
    expect(generic.candidates).toEqual([])
  })

  it('puts same-series ahead of newer subject matches, skips conflicting series, and prefers personal on ties', () => {
    const notes = [
      note({
        path: 'other-series.md',
        title: 'Weekly roadmap',
        hoursAgo: 1,
        attendees: ['alice@example.test', 'rajiv@example.test'],
        seriesId: 'series-other',
      }),
      note({
        path: 'ad-hoc-newer.md',
        title: 'Weekly roadmap',
        hoursAgo: 2,
        attendees: ['alice@example.test', 'rajiv@example.test'],
        seriesId: null,
      }),
      note({
        path: 'team-copy.md',
        title: 'Weekly roadmap',
        hoursAgo: 24,
        attendees: ['alice@example.test', 'rajiv@example.test'],
        seriesId: 'series-1on1',
        personal: false,
      }),
      note({
        path: 'my-copy.md',
        title: 'Weekly roadmap',
        hoursAgo: 24,
        attendees: ['alice@example.test', 'rajiv@example.test'],
        seriesId: 'series-1on1',
        personal: true,
      }),
    ]
    const res = matchPrepMeetings(
      {
        id: 'ev-1on1',
        title: 'Weekly roadmap',
        start,
        seriesId: 'series-1on1',
        others: ['rajiv@example.test'],
      },
      notes,
      isTeam,
    )
    expect(res.candidates.map((c) => [c.path, c.series])).toEqual([
      ['my-copy.md', true],
      ['team-copy.md', true],
      ['ad-hoc-newer.md', false],
    ])
  })

  it('handles boundary cases: same event, future notes, invalid start, empty attendees, and solo events', () => {
    const notes = [
      note({
        path: 'same-event.md',
        title: 'Inventory tooling',
        hoursAgo: 1,
        attendees: ['alice@example.test', 'rajiv@example.test'],
        eventId: 'ev-inv',
      }),
      note({
        path: 'future.md',
        title: 'Inventory tooling',
        hoursAgo: -1,
        attendees: ['alice@example.test', 'rajiv@example.test'],
      }),
      note({
        path: 'with-blank.md',
        title: 'Inventory tooling',
        hoursAgo: 3,
        attendees: ['', 'alice@example.test', 'rajiv@example.test'],
      }),
      note({
        path: 'solo-series.md',
        title: 'Weekly review',
        hoursAgo: 5,
        attendees: ['alice@example.test'],
        seriesId: 'series-solo',
      }),
    ]
    expect(
      matchPrepMeetings(
        {
          id: 'ev-inv',
          title: 'Inventory tooling',
          start: 'not-a-date',
          others: ['rajiv@example.test'],
        },
        notes,
        isTeam,
      ),
    ).toEqual({ candidates: [], metBefore: false })

    const inv = matchPrepMeetings(
      {
        id: 'ev-inv',
        title: 'Inventory tooling',
        start,
        others: ['', 'rajiv@example.test'],
      },
      notes,
      isTeam,
    )
    expect(inv.candidates.map((c) => c.path)).toEqual(['with-blank.md'])

    expect(
      matchPrepMeetings(
        { id: 'ev-solo-ad-hoc', title: 'Inventory tooling', start, others: [] },
        notes,
        isTeam,
      ).candidates,
    ).toEqual([])
    expect(
      matchPrepMeetings(
        {
          id: 'ev-solo-series',
          title: 'Weekly review',
          start,
          seriesId: 'series-solo',
          others: [],
        },
        notes,
        isTeam,
      ).candidates.map((c) => c.path),
    ).toEqual(['solo-series.md'])
  })
})

describe('prepSummary', () => {
  it('says what was agreed, else the first line, then how much is open', () => {
    expect(
      prepSummary({ last: { decisions: ['Pilot'], line: 'x' }, open: 2, firstMeeting: false }),
    ).toBe('Last time: Pilot · 2 open tasks')
    expect(
      prepSummary({ last: { decisions: [], line: 'Talked' }, open: 1, firstMeeting: false }),
    ).toBe('Last time: Talked · 1 open task')
    expect(prepSummary({ last: null, open: 0, firstMeeting: true })).toBe('First meeting with them')
    expect(prepSummary({ last: null, open: 0, firstMeeting: false })).toBe('')
  })
})

describe('linkedInFor', () => {
  it('keeps only the profile path and falls back to an encoded name for ambiguous matches', () => {
    const note = 'Ops lead.\n[Bio](https://www.linkedin.com/in/lee-1/?trk=x)'
    expect(linkedInFor(null, note)).toEqual({ profile: 'https://www.linkedin.com/in/lee-1' })
    expect(linkedInFor('Léa & Co', `${note} https://linkedin.com/in/other`)).toEqual({
      search: 'https://www.linkedin.com/search/results/people/?keywords=L%C3%A9a%20%26%20Co',
    })
    expect(linkedInFor('pat@example.com', 'https://linkedin.com.evil.test/in/pat')).toBeNull()
    expect(linkedInFor(null, '')).toBeNull()
  })
})
