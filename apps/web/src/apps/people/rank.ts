import type { MeetingRef, PersonSummary } from '../../api/people'

export interface Connection extends PersonSummary {
  inferred?: { role?: string; organization?: string; location?: string }
  recent: number
  latest: MeetingRef | null
  topics: string[]
  shared: { meeting: MeetingRef; names: string[] } | null
}
export interface Recipient {
  email: string
  name: string | null
  sent: number
  lastSent: string
  team?: boolean
}
export interface Mail {
  contacts: Recipient[]
  checked: number
  skipped: number
  connect: boolean
}
export interface Filters {
  words: string[]
  minMeetings: number
  activity: 'any' | 'active' | 'recent' | 'quiet' | 'quiet30' | 'unknown'
  audience: 'any' | 'team' | 'external'
  introduction: boolean
}
export const defaults: Filters = {
  words: [],
  minMeetings: 0,
  activity: 'any',
  audience: 'any',
  introduction: false,
}

export function rank(people: Connection[], contacts: Recipient[], filters: Filters, now: number) {
  const directory = new Map(people.map((p) => [p.email, p]))
  const mail = new Map(contacts.map((c) => [c.email, c]))
  const rows = []
  for (const email of new Set([...directory.keys(), ...mail.keys()])) {
    const p = directory.get(email)
    const m = mail.get(email)
    const profile = p?.profile
    const name = p?.name || m?.name || p?.inferredName || email
    const last = Math.max(
      Date.parse(p?.latest?.date ?? '') || 0,
      Date.parse(m?.lastSent ?? '') || 0,
    )
    const cutoff = now - 90 * 86400000
    const recent = (p?.recent ?? 0) + (m && Date.parse(m.lastSent) >= cutoff ? 1 : 0)
    const strength = !last ? 'unknown' : last < cutoff ? 'quiet' : recent >= 3 ? 'active' : 'recent'
    const via = profile?.introducedBy || p?.shared?.names.join(', ')
    const isTeam = p?.team ?? m?.team ?? false
    if ((filters.audience === 'external' && isTeam) || (filters.audience === 'team' && !isTeam))
      continue
    if (filters.introduction && !via) continue
    if (
      filters.activity === 'quiet30'
        ? !last || last >= now - 30 * 86400000
        : filters.activity !== 'any' &&
          strength !== filters.activity &&
          !(filters.activity === 'recent' && strength === 'active')
    )
      continue
    if ((p?.meetings ?? 0) < filters.minMeetings) continue
    const details = [
      profile?.role || p?.inferred?.role || p?.research?.facts.role?.value,
      profile?.organization ||
        p?.inferred?.organization ||
        p?.research?.facts.organization?.value ||
        p?.domainCompany ||
        p?.company,
      profile?.location || p?.inferred?.location || p?.research?.facts.location?.value,
      ...(profile?.tags ?? []),
      profile?.owner && `Owner · ${profile.owner}`,
    ]
      .filter(Boolean)
      .join(' · ')
    const text = [name, email, details, via, ...(p?.topics ?? [])].join(' ').toLowerCase()
    if (!filters.words.every((w) => text.includes(w.toLowerCase()))) continue
    const topic = p?.topics.find((t) =>
      filters.words.some((w) => t.toLowerCase().includes(w.toLowerCase())),
    )
    rows.push({ p, m, email, name, last, strength, details, topic, score: recent })
  }
  return rows.sort((a, b) => b.score - a.score || b.last - a.last || a.email.localeCompare(b.email))
}
