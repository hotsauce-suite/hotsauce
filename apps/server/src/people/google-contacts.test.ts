import { describe, expect, it } from 'vitest'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { FakeGoogleContacts, GOOGLE_CONTACTS_SCOPE, GoogleContacts } from './index.js'

const ALICE: Principal = {
  userId: 'user_alice',
  email: 'alice@example.test',
  name: 'Alice',
  handle: 'alice',
  isAdmin: false,
}

describe('GoogleContacts', () => {
  it('reports connection status from the Google grant and scopes', async () => {
    const noGoogle = new GoogleContacts({ googleGrant: async () => null })
    expect(await noGoogle.status(ALICE)).toMatchObject({ connected: false, reason: 'no_google' })

    const missingScope = new GoogleContacts({
      googleGrant: async () => ({
        token: 'tok',
        scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
      }),
    })
    expect(await missingScope.status(ALICE)).toMatchObject({
      connected: false,
      reason: 'missing_scope',
    })

    const connected = new GoogleContacts({
      googleGrant: async () => ({ token: 'tok', scopes: [GOOGLE_CONTACTS_SCOPE] }),
    })
    expect(await connected.status(ALICE)).toEqual({ connected: true, reason: 'ok' })
  })

  it('lists contacts with labels, phone, LinkedIn, notes, and skips contacts without email', async () => {
    const fake = new FakeGoogleContacts()
    const svc = new GoogleContacts({
      googleGrant: async () => ({ token: 'tok', scopes: [GOOGLE_CONTACTS_SCOPE] }),
      fetch: fake.fetch,
    })

    const res = await svc.list(ALICE)
    expect(res.skippedWithoutEmail).toBe(1)
    expect(res.labels).toEqual(['Advisors', 'Customers', 'Investors'])
    expect(res.contacts).toHaveLength(3)

    const elena = res.contacts.find((c) => c.email === 'elena@northstar.vc')
    expect(elena).toMatchObject({
      name: 'Elena Rostova',
      role: 'Partner',
      organization: 'Northstar Ventures',
      phone: '+1 415-555-0192',
      location: 'San Francisco, CA',
      linkedIn: 'https://www.linkedin.com/in/elenarostova',
      notes: 'Met at SaaStr. Interested in Series A.',
      labels: ['Investors'],
    })
  })

  it('maps People API disabled error cleanly', async () => {
    const svc = new GoogleContacts({
      googleGrant: async () => ({ token: 'tok', scopes: [GOOGLE_CONTACTS_SCOPE] }),
      fetch: async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 403,
              message: 'People API has not been used in project 123 before or it is disabled.',
              errors: [{ reason: 'accessNotConfigured' }],
            },
          }),
          { status: 403 },
        ),
    })

    try {
      await svc.list(ALICE)
      expect.unreachable('should have thrown')
    } catch (err) {
      expect(err).toBeInstanceOf(HotsauceError)
      expect((err as HotsauceError).details).toEqual({ code: 'api_disabled' })
    }
  })
})
