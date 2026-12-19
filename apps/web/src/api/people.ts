// Client for People (ARCHITECTURE §17): `/api/people` and `/api/companies`.

import { request } from './client'
import type { TaskView } from './tasks'

export interface MeetingRef {
  space: string
  path: string
  title: string
  decisions?: string[]
  date: string
}

export interface Profile {
  name: string
  organization: string
  role: string
  owner: string
  location: string
  phone?: string
  introducedBy: string
  linkedIn: string
  tags: string[]
}

export interface PersonSummary {
  inferred?: Partial<Profile>
  research?: {
    checked: number
    facts: Partial<Record<'role' | 'organization' | 'location', { value: string; url: string }>>
  }
  domainCompany?: string
  inferredName?: string
  profile?: Profile
  email: string
  name: string | null
  /** The email's domain; null for personal mail. */
  company: string | null
  team: boolean
  meetings: number
  lastPast?: string | null
  last: MeetingRef | null
  next: { title: string; start: string } | null
}

export interface PersonView extends PersonSummary {
  inferred?: Partial<Profile>
  aboutLinkedIn?: string | null
  suggestions?: Array<{ space: string; path: string; title: string; text: string }>
  history: MeetingRef[]
  tasks: TaskView[]
  about: { text: string; blobOid: string | null }
  /** Only for someone the whole team can already see. */
  canEditAbout: boolean
}

export interface CompanyView {
  domain: string
  team: boolean
  people: PersonSummary[]
  meetings: MeetingRef[]
}

export interface GoogleContactsStatus {
  connected: boolean
  reason: 'ok' | 'no_google' | 'missing_scope' | 'api_disabled' | 'error'
  message?: string | undefined
}

export interface GoogleContact {
  email: string
  name: string
  role: string
  organization: string
  location: string
  phone: string
  linkedIn: string
  notes: string
  labels: string[]
  exists?: boolean | undefined
}

export interface GoogleContactsListing {
  contacts: GoogleContact[]
  labels: string[]
  skippedWithoutEmail: number
}

const enc = encodeURIComponent

export const peopleApi = {
  list: (q?: string) =>
    request<{ people: PersonSummary[] }>('/api/people', q?.trim() ? { query: { q } } : {}),
  get: (email: string) => request<PersonView>(`/api/people/${enc(email)}`),
  saveProfile: (email: string, profile: Profile, blobOid: string | null, create: boolean) =>
    request<{ blobOid: string }>(`/api/people/${enc(email)}/profile`, {
      method: 'PUT',
      json: { profile, blobOid, create },
    }),
  saveAbout: (email: string, text: string, blobOid: string | null) =>
    request<{ blobOid: string }>(`/api/people/${enc(email)}/about`, {
      method: 'PUT',
      json: { text, blobOid },
    }),
  company: (domain: string) => request<CompanyView>(`/api/companies/${enc(domain)}`),
  googleContactsStatus: () => request<GoogleContactsStatus>('/api/people/google-contacts/status'),
  googleContacts: () => request<GoogleContactsListing>('/api/people/google-contacts'),
  importGoogleContacts: (contacts: GoogleContact[]) =>
    request<{ created: number; updated: number; skipped: number }>(
      '/api/people/google-contacts/import',
      { method: 'POST', json: { contacts } },
    ),
}

/** A person's page. */
export function personUrl(email: string): string {
  return `/people/${enc(email.toLowerCase())}`
}

/** A company's page. */
export function companyUrl(domain: string): string {
  return `/people/company/${enc(domain.toLowerCase())}`
}

/** What to call someone: their name, else their email. */
export function displayName(p: Pick<PersonSummary, 'name' | 'email' | 'inferredName'>): string {
  return p.name || p.inferredName || p.email
}

/** The member's IANA time zone, so the server counts date-only meetings by their own day. */
export function browserZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}
