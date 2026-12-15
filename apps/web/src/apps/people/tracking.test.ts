import { expect, it } from 'vitest'
import { type Connection, defaults, rank } from './rank'
import { advance, type Contact, dueDate, pending, reconnect, type Search } from './tracking'

const today = '2026-12-15'
const c: Contact = {
  email: 'person@acme.com',
  anchor: '2026-12-08',
  snooze: null,
  cadence: 'weekly',
}
const p: Connection = {
  email: c.email,
  company: 'acme.com',
  team: false,
  name: null,
  next: null,
  last: null,
  meetings: 0,
  recent: 0,
  shared: null,
  topics: [],
  latest: null,
}
it('clamps calendar intervals and crosses DST without losing a day', () => {
  expect(advance('2028-01-31', 'monthly')).toBe('2028-02-29')
  expect(advance('2028-02-29', 'yearly')).toBe('2029-02-28')
  expect(advance('2026-11-30', 'quarterly')).toBe('2027-02-28')
  expect(advance('2026-03-07', 'weekly')).toBe('2026-03-14')
})
it('resets after a meeting or manual contact, ignores future meetings and hides inaccessible people', () => {
  expect(reconnect([c], [p], today)).toHaveLength(1)
  expect(reconnect([c], [], today)).toEqual([])
  expect(dueDate(c, { ...p, lastPast: '2026-12-12' }, today)).toBe('2026-12-19')
  expect(dueDate(c, { ...p, lastPast: '2026-12-22' }, today)).toBe(today)
  expect(dueDate({ ...c, anchor: today }, p, today)).toBe('2026-12-22')
  expect(reconnect([{ ...c, snooze: '2026-12-22' }], [p], today)).toEqual([])
})
it('only queues scheduled reviews when due and distinguishes no activity from quiet', () => {
  const s: Search = {
    id: 'id',
    name: 'Review',
    question: '',
    repeat: 'weekly',
    reviewed: c.anchor,
    filters: { ...defaults, activity: 'quiet30' },
  }
  expect(pending([s, { ...s, repeat: 'off' }, { ...s, reviewed: today }], today)).toEqual([s])
  const latest = { space: 'team', path: 'm', title: 'Meeting', date: '2026-11-05' }
  expect(rank([p], [], s.filters, Date.parse(today))).toEqual([])
  expect(rank([{ ...p, latest }], [], s.filters, Date.parse(today))).toHaveLength(1)
})
