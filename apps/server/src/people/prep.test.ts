import { describe, expect, it } from 'vitest'
import { decisionsOf, linkedInFor, MAX_DECISIONS, prepSummary } from './prep.js'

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
