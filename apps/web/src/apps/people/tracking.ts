import { request } from '../../api/client'
import { browserZone, type PersonSummary } from '../../api/people'
import { type Connection, type Filters, rank } from './rank'

export type Cadence = 'weekly' | 'monthly' | 'quarterly' | 'yearly'
export type Contact = { email: string; cadence: Cadence; anchor: string; snooze: string | null }
export type Search = {
  id: string
  name: string
  question: string
  filters: Filters
  repeat: 'daily' | 'weekly' | 'monthly' | 'off'
  reviewed: string | null
}
export type Tracking = { contacts: Contact[]; searches: Search[]; blobOid: string | null }
export const loadTracking = () => request<Tracking>('/api/people/tracking')
export const saveTracking = (json: Tracking) =>
  request<Tracking>('/api/people/tracking', { method: 'PUT', json })

// A calendar day in the member's timezone. Use UTC only for arithmetic on date-only strings.
export function day(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}
export function advance(start: string, interval: Cadence | 'daily') {
  const d = new Date(start + 'T00:00:00Z')
  if (interval === 'weekly' || interval === 'daily')
    d.setUTCDate(d.getUTCDate() + (interval === 'weekly' ? 7 : 1))
  else {
    const n = d.getUTCDate()
    d.setUTCMonth(d.getUTCMonth() + { monthly: 1, quarterly: 3, yearly: 12 }[interval], 1)
    const end = new Date(d)
    end.setUTCMonth(end.getUTCMonth() + 1, 0)
    d.setUTCDate(Math.min(n, end.getUTCDate()))
  }
  return d.toISOString().slice(0, 10)
}
export function lastMeeting(p: PersonSummary, today: string) {
  const date = p.lastPast === undefined ? p.last?.date : p.lastPast
  if (!date || !Number.isFinite(Date.parse(date))) return null
  const value = date.length === 10 ? date : day(new Date(date))
  return value <= today ? value : null
}
export function dueDate(c: Contact, p: PersonSummary, today: string) {
  const met = lastMeeting(p, today)
  const due = advance(met && met > c.anchor ? met : c.anchor, c.cadence)
  return c.snooze && c.snooze > due ? c.snooze : due
}
export function reconnect(contacts: Contact[], people: PersonSummary[], today: string) {
  const byEmail = new Map(people.map((p) => [p.email, p]))
  return contacts
    .flatMap((c) => {
      const p = byEmail.get(c.email)
      if (!p) return []
      const due = dueDate(c, p, today)
      return due <= today ? [{ c, p, due }] : []
    })
    .sort((a, b) => a.due.localeCompare(b.due))
}
export function pending(searches: Search[], today: string) {
  return searches.filter(
    (s) => s.repeat !== 'off' && (!s.reviewed || advance(s.reviewed, s.repeat) <= today),
  )
}
export async function matches(searches: Search[]) {
  if (!searches.length) return []
  const { contacts, limited } = await request<{ contacts: Connection[]; limited: boolean }>(
    '/api/people/network',
    { method: 'POST', json: { tz: browserZone() } },
  )
  return searches.map((s) => ({
    s,
    count: rank(contacts, [], s.filters, Date.now()).length,
    limited,
  }))
}
