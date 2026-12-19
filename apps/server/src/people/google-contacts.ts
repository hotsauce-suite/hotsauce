import { z } from 'zod'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import type { GoogleGrantSource } from '../meetings/calendar/google.js'

/** Read-only Google Contacts scope requested via Clerk incremental consent. */
export const GOOGLE_CONTACTS_SCOPE = 'https://www.googleapis.com/auth/contacts.readonly'

const PEOPLE_API = 'https://people.googleapis.com/v1'
const TIMEOUT_MS = 15_000
const MAX_PAGES = 4
const PAGE_SIZE = 500

const EMAIL_RE =
  /^[a-z0-9_+.'-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i
const LINKEDIN_RE = /^https?:\/\/(?:www\.)?linkedin\.com\/in\/[a-z0-9_%.-]+\/?$/i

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
  /** True when this email already appears in Hotsauce People. */
  exists?: boolean | undefined
}

export interface GoogleContactsListing {
  contacts: GoogleContact[]
  labels: string[]
  skippedWithoutEmail: number
}

const ContactGroupSchema = z.looseObject({
  resourceName: z.string().optional(),
  name: z.string().optional(),
  formattedName: z.string().optional(),
  groupType: z.string().optional(),
})

const ContactGroupsResponse = z.looseObject({
  contactGroups: z.array(ContactGroupSchema).default([]),
})

const ConnectionSchema = z.looseObject({
  names: z.array(z.looseObject({ displayName: z.string().optional() })).optional(),
  emailAddresses: z
    .array(
      z.looseObject({
        value: z.string().optional(),
        metadata: z.looseObject({ primary: z.boolean().optional() }).optional(),
      }),
    )
    .optional(),
  organizations: z
    .array(
      z.looseObject({
        name: z.string().optional(),
        title: z.string().optional(),
      }),
    )
    .optional(),
  phoneNumbers: z.array(z.looseObject({ value: z.string().optional() })).optional(),
  addresses: z
    .array(
      z.looseObject({
        formattedValue: z.string().optional(),
        city: z.string().optional(),
        region: z.string().optional(),
        country: z.string().optional(),
      }),
    )
    .optional(),
  urls: z.array(z.looseObject({ value: z.string().optional() })).optional(),
  biographies: z.array(z.looseObject({ value: z.string().optional() })).optional(),
  memberships: z
    .array(
      z.looseObject({
        contactGroupMembership: z
          .looseObject({
            contactGroupId: z.string().optional(),
            contactGroupResourceName: z.string().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
})

const ConnectionsResponse = z.looseObject({
  connections: z.array(ConnectionSchema).default([]),
  nextPageToken: z.string().optional(),
})

export function hasContactsScope(scopes: string[] | null): boolean {
  if (scopes === null) return true
  return scopes.some(
    (s) =>
      s === GOOGLE_CONTACTS_SCOPE ||
      s === 'https://www.googleapis.com/auth/contacts' ||
      s === 'https://www.google.com/m8/feeds',
  )
}

function cleanSingleLine(value: string | undefined, max: number): string {
  if (!value) return ''
  let out = ''
  for (const ch of value) {
    const code = ch.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) out += ch
    else if (!out.endsWith(' ')) out += ' '
  }
  return out.trim().slice(0, max)
}

function extractLinkedIn(urls: Array<{ value?: string | undefined }> | undefined): string {
  if (!urls) return ''
  for (const u of urls) {
    const raw = u.value?.trim() ?? ''
    if (!raw) continue
    if (LINKEDIN_RE.test(raw)) {
      return raw.replace(/^http:\/\//i, 'https://').slice(0, 300)
    }
  }
  return ''
}

function extractLocation(
  addresses:
    | Array<{
        formattedValue?: string | undefined
        city?: string | undefined
        region?: string | undefined
        country?: string | undefined
      }>
    | undefined,
): string {
  const first = addresses?.[0]
  if (!first) return ''
  const parts = [first.city, first.region, first.country].filter(Boolean).join(', ')
  return cleanSingleLine(parts || first.formattedValue, 120)
}

export interface GoogleContactsDeps {
  googleGrant: GoogleGrantSource
  fetch?: typeof fetch | undefined
}

/**
 * Server-side Google People API v1 client for reading saved Google Contacts
 * (docs/PLAN-google-contacts-import.md).
 */
export class GoogleContacts {
  readonly #grant: GoogleGrantSource
  readonly #fetch: typeof fetch

  constructor(deps: GoogleContactsDeps) {
    this.#grant = deps.googleGrant
    this.#fetch = deps.fetch ?? fetch
  }

  async status(principal: Principal): Promise<GoogleContactsStatus> {
    try {
      const grant = await this.#grant(principal)
      if (!grant) {
        return {
          connected: false,
          reason: 'no_google',
          message: 'Sign in with Google to import contacts from Google Contacts.',
        }
      }
      if (!hasContactsScope(grant.scopes)) {
        return {
          connected: false,
          reason: 'missing_scope',
          message: 'Connect Google Contacts to browse and import your contacts.',
        }
      }
      return { connected: true, reason: 'ok' }
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'forbidden') {
        return { connected: false, reason: 'missing_scope', message: err.message }
      }
      return {
        connected: false,
        reason: 'error',
        message: err instanceof Error ? err.message : 'Couldn’t check Google Contacts access.',
      }
    }
  }

  async list(principal: Principal): Promise<GoogleContactsListing> {
    const token = await this.#token(principal)

    // Load user-created contact groups (labels) best-effort.
    const groupNames = new Map<string, string>()
    try {
      const groupUrl = new URL(`${PEOPLE_API}/contactGroups`)
      groupUrl.searchParams.set('pageSize', '200')
      const groupsRaw = await this.#json(groupUrl, token)
      const groups = ContactGroupsResponse.parse(groupsRaw)
      for (const g of groups.contactGroups) {
        if (g.groupType !== 'USER_CONTACT_GROUP') continue
        const label = cleanSingleLine(g.formattedName || g.name, 40)
        if (!label || !g.resourceName) continue
        groupNames.set(g.resourceName, label)
        const shortId = g.resourceName.replace(/^contactGroups\//, '')
        if (shortId) groupNames.set(shortId, label)
      }
    } catch (err) {
      // If the API itself is disabled or scope is missing, surface that error immediately.
      if (err instanceof HotsauceError && err.code === 'forbidden') throw err
    }

    const contacts: GoogleContact[] = []
    const seenEmails = new Set<string>()
    const usedLabels = new Set<string>()
    let skippedWithoutEmail = 0
    let pageToken: string | undefined

    for (let page = 0; page < MAX_PAGES; page++) {
      const url = new URL(`${PEOPLE_API}/people/me/connections`)
      url.searchParams.set(
        'personFields',
        'names,emailAddresses,organizations,phoneNumbers,addresses,urls,biographies,memberships',
      )
      url.searchParams.set('pageSize', String(PAGE_SIZE))
      url.searchParams.set('sortOrder', 'FIRST_NAME_ASCENDING')
      if (pageToken) url.searchParams.set('pageToken', pageToken)

      const raw = await this.#json(url, token)
      const parsed = ConnectionsResponse.parse(raw)

      for (const c of parsed.connections) {
        const emails = c.emailAddresses ?? []
        const primary = emails.find((e) => e.metadata?.primary && e.value) ?? emails[0]
        const email = primary?.value?.trim().toLowerCase() ?? ''
        if (!email || !EMAIL_RE.test(email) || email.length > 240) {
          skippedWithoutEmail++
          continue
        }
        if (seenEmails.has(email)) continue
        seenEmails.add(email)

        const labels: string[] = []
        for (const m of c.memberships ?? []) {
          const ref =
            m.contactGroupMembership?.contactGroupResourceName ??
            m.contactGroupMembership?.contactGroupId
          if (!ref) continue
          const label = groupNames.get(ref)
          if (label && !labels.includes(label)) {
            labels.push(label)
            usedLabels.add(label)
          }
        }

        const org = c.organizations?.[0]
        contacts.push({
          email,
          name: cleanSingleLine(c.names?.[0]?.displayName, 120),
          role: cleanSingleLine(org?.title, 120),
          organization: cleanSingleLine(org?.name, 120),
          location: extractLocation(c.addresses),
          phone: cleanSingleLine(c.phoneNumbers?.[0]?.value, 60),
          linkedIn: extractLinkedIn(c.urls),
          notes: (c.biographies?.[0]?.value ?? '').trim().slice(0, 4000),
          labels: labels.slice(0, 12),
        })
      }

      pageToken = parsed.nextPageToken
      if (!pageToken) break
    }

    return {
      contacts,
      labels: [...usedLabels].sort((a, b) => a.localeCompare(b)),
      skippedWithoutEmail,
    }
  }

  async #token(principal: Principal): Promise<string> {
    const grant = await this.#grant(principal)
    if (!grant) {
      throw new HotsauceError(
        'forbidden',
        'Sign in with Google to import contacts from Google Contacts.',
        { details: { code: 'no_google' } },
      )
    }
    if (!hasContactsScope(grant.scopes)) {
      throw new HotsauceError(
        'forbidden',
        'Connect Google Contacts to browse and import your contacts.',
        { details: { code: 'missing_scope' } },
      )
    }
    return grant.token
  }

  async #json(url: URL, token: string): Promise<unknown> {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS)
    let res: Response
    try {
      res = await this.#fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: ac.signal,
      })
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new HotsauceError(
          'host_error',
          'Google Contacts took too long to respond. Try again.',
        )
      }
      throw new HotsauceError(
        'host_error',
        'Couldn’t reach Google Contacts. Try again in a moment.',
      )
    } finally {
      clearTimeout(timer)
    }

    if (res.ok) return res.json()

    const bodyText = await res.text().catch(() => '')
    const lower = bodyText.toLowerCase()
    if (
      res.status === 401 ||
      (res.status === 403 &&
        (lower.includes('insufficient') ||
          lower.includes('scope') ||
          lower.includes('invalid_token')))
    ) {
      throw new HotsauceError(
        'forbidden',
        'Google Contacts access is needed. Connect Google Contacts to continue.',
        { details: { code: 'missing_scope' } },
      )
    }
    if (
      res.status === 403 &&
      (lower.includes('accessnotconfigured') ||
        lower.includes('service_disabled') ||
        lower.includes('has not been used in project') ||
        lower.includes('people.googleapis.com'))
    ) {
      throw new HotsauceError(
        'forbidden',
        'The Google People API isn’t enabled in this workspace’s Google Cloud project yet. Ask an admin to turn on “Google People API” in Google Cloud Console.',
        { details: { code: 'api_disabled' } },
      )
    }
    if (res.status === 429) {
      throw new HotsauceError(
        'rate_limited',
        'Google Contacts is busy right now. Try again in a moment.',
      )
    }
    throw new HotsauceError('host_error', `Google Contacts returned an error (${res.status}).`)
  }
}
