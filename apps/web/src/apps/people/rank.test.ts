import { expect, it } from 'vitest'
import { type Connection, defaults, rank } from './rank'

const now = Date.parse('2026-12-15')
const latest = { space: 'team', path: 'a', title: 'Pilot', date: '2026-12-01' }
const p: Connection = {
  email: 'a@acme.com',
  name: null,
  team: false,
  company: 'acme.com',
  meetings: 2,
  last: latest,
  latest,
  recent: 2,
  next: null,
  topics: ['Pilot'],
  shared: { meeting: latest, names: ['Ben'] },
  inferred: { role: 'Founder' },
}
it('combines activity by email, uses one mail signal, and explains introduction matches', () => {
  const mail = { name: 'Alice', email: p.email, sent: 30, lastSent: '2026-12-12' }
  expect(
    rank([p], [mail], { ...defaults, words: ['founder', 'Ben', 'pilot'], introduction: true }, now),
  ).toMatchObject([{ name: 'Alice', score: 3, strength: 'active' }])
  expect(rank([], [mail], defaults, now)[0]?.strength).toBe('recent')
  expect(rank([p], [], { ...defaults, minMeetings: 3 }, now)).toEqual([])
  expect(rank([p], [], { ...defaults, activity: 'quiet' }, Date.parse('2027-06-10'))).toHaveLength(
    1,
  )
})

it('includes Gmail-only external contacts under audience=external and internal ones under audience=team', () => {
  const externalMail = {
    name: 'Sam External',
    email: 'sam@partner.io',
    sent: 2,
    lastSent: '2026-12-10',
    team: false,
  }
  const teamMail = {
    name: 'Pat Teammate',
    email: 'pat@ourco.test',
    sent: 1,
    lastSent: '2026-12-11',
    team: true,
  }
  expect(
    rank([], [externalMail, teamMail], { ...defaults, audience: 'external' }, now).map(
      (r) => r.email,
    ),
  ).toEqual(['sam@partner.io'])
  expect(
    rank([], [externalMail, teamMail], { ...defaults, audience: 'team' }, now).map((r) => r.email),
  ).toEqual(['pat@ourco.test'])
})
