import { describe, expect, it } from 'vitest'
import {
  addressEnv,
  checkAddress,
  clerkFrontendHost,
  emailDomainOf,
  normalizeAddress,
  predictClerkKey,
} from './address.js'

const live = (host: string) => `pk_live_${Buffer.from(`${host}$`).toString('base64')}`

describe('normalizeAddress', () => {
  it('takes a bare host or a full address, and gives an origin', () => {
    expect(normalizeAddress('Office.Acme.org')).toBe('https://office.acme.org')
    expect(normalizeAddress('https://office.acme.org/today/')).toBe('https://office.acme.org')
    expect(normalizeAddress('http://localhost:3000')).toBe('http://localhost:3000')
  })
  it('refuses plain http, credentials and single words', () => {
    expect(normalizeAddress('http://office.acme.org')).toBeNull()
    expect(normalizeAddress('https://a:b@office.acme.org')).toBeNull()
    expect(normalizeAddress('office')).toBeNull()
    expect(normalizeAddress('')).toBeNull()
  })
})

describe('Clerk keys (R3)', () => {
  it('reads the Frontend API host out of a key', () => {
    expect(clerkFrontendHost(live('clerk.office.acme.org'))).toBe('clerk.office.acme.org')
    expect(clerkFrontendHost('pk_live_nonsense')).toBeNull()
  })

  it('round-trips any host', () => {
    for (const host of ['clerk.a.io', 'clerk.Hot-Sauce.example.co.uk', 'x1.y2.z3.example']) {
      expect(clerkFrontendHost(live(host))).toBe(host.toLowerCase())
    }
  })

  it('moves a production key from clerk.<old host> to clerk.<new host>', () => {
    const p = predictClerkKey(
      live('clerk.office.acme.com'),
      'https://office.acme.com',
      'https://hotsauce.acme.org',
    )
    expect(p).toEqual({
      key: live('clerk.hotsauce.acme.org'),
      frontendHost: 'clerk.hotsauce.acme.org',
    })
  })

  it('keeps a development key, and gives up on a key it can’t follow', () => {
    const test = `pk_test_${Buffer.from('fun-cat-12.clerk.accounts.dev$').toString('base64')}`
    expect(predictClerkKey(test, 'https://a.acme.com', 'https://b.acme.org')?.key).toBe(test)
    expect(
      predictClerkKey(live('clerk.acme.com'), 'https://office.acme.com', 'https://b.acme.org'),
    ).toBeNull()
    expect(predictClerkKey(undefined, 'https://a.acme.com', 'https://b.acme.org')).toBeNull()
  })
})

describe('addressEnv (R5)', () => {
  it('is nothing without a move', () => {
    expect(addressEnv(null, { PUBLIC_URL: 'https://a.acme.com' })).toEqual({})
  })
  it('overrides the address, merges old addresses and sets the key', () => {
    const env = addressEnv(
      {
        url: 'https://b.acme.org',
        oldHosts: ['a.acme.com'],
        clerkPublishableKey: live('clerk.b.acme.org'),
        movedAt: '2026-12-12T00:00:00Z',
      },
      { PUBLIC_URL: 'https://a.acme.com', LEGACY_HOSTS: 'old.acme.com, b.acme.org' },
    )
    expect(env).toEqual({
      PUBLIC_URL: 'https://b.acme.org',
      LEGACY_HOSTS: 'old.acme.com,a.acme.com',
      CLERK_PUBLISHABLE_KEY: live('clerk.b.acme.org'),
    })
  })
  it('leaves the key alone when the move kept it', () => {
    const env = addressEnv(
      { url: 'https://b.acme.org', oldHosts: [], clerkPublishableKey: '', movedAt: 'x' },
      {},
    )
    expect(env).not.toHaveProperty('CLERK_PUBLISHABLE_KEY')
  })
  it('merges addedEmailDomains with env ALLOWED_EMAIL_DOMAINS without clobbering saved domains when env is unset', () => {
    const withEnv = addressEnv(
      {
        url: 'https://b.acme.org',
        oldHosts: ['a.acme.com'],
        clerkPublishableKey: '',
        addedEmailDomains: ['acme.org'],
        movedAt: 'x',
      },
      { ALLOWED_EMAIL_DOMAINS: 'acme.com' },
    )
    expect(withEnv.ALLOWED_EMAIL_DOMAINS).toBe('acme.com,acme.org')

    const withoutEnv = addressEnv(
      {
        url: 'https://b.acme.org',
        oldHosts: ['a.acme.com'],
        clerkPublishableKey: '',
        addedEmailDomains: ['acme.org'],
        movedAt: 'x',
      },
      {},
    )
    expect(withoutEnv).not.toHaveProperty('ALLOWED_EMAIL_DOMAINS')
  })
})

describe('emailDomainOf', () => {
  it('takes the registrable part', () => {
    expect(emailDomainOf('https://hotsauce.acme.org')).toBe('acme.org')
    expect(emailDomainOf('https://office.acme.co.uk')).toBe('acme.co.uk')
    expect(emailDomainOf('https://acme.org')).toBe('acme.org')
  })
  it('is nobody’s for an IP address or a one-word name', () => {
    expect(emailDomainOf('http://127.0.0.1:3999')).toBeNull()
    expect(emailDomainOf('http://localhost:3000')).toBeNull()
    expect(emailDomainOf('http://[::1]:3000')).toBeNull()
  })
})

/** A fake internet: each URL answers with JSON, or fails with a network code. */
function net(routes: Record<string, { status?: number; body?: unknown } | { error: string }>) {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    const r = routes[url]
    if (!r) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } })
    if ('error' in r) throw Object.assign(new Error('fetch failed'), { cause: { code: r.error } })
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 })
  }) as typeof fetch
}

const base = {
  currentUrl: 'https://office.acme.com',
  currentClerkKey: live('clerk.office.acme.com'),
  clerk: true,
  instanceId: 'me',
  allowedDomains: ['acme.com'],
  turnstile: false,
}

describe('checkAddress (R1)', () => {
  it('fails an empty or unchanged address without touching the network', async () => {
    const f = net({})
    expect((await checkAddress({ ...base, input: '', fetch: f })).checks[0]?.state).toBe('fail')
    const same = await checkAddress({ ...base, input: 'office.acme.com', fetch: f })
    expect(same.checks[0]?.detail).toMatch(/already uses/)
    expect(same.ready).toBe(false)
  })

  it('says to add DNS when the name doesn’t exist', async () => {
    const r = await checkAddress({ ...base, input: 'hotsauce.acme.org', fetch: net({}) })
    const reach = r.checks.find((c) => c.id === 'reaches')
    expect(reach?.state).toBe('todo')
    expect(reach?.detail).toMatch(/DNS record/)
    expect(r.ready).toBe(false)
  })

  it('says to add the certificate on a TLS error', async () => {
    const r = await checkAddress({
      ...base,
      input: 'hotsauce.acme.org',
      fetch: net({
        'https://hotsauce.acme.org/api/org/address-probe': {
          error: 'ERR_TLS_CERT_ALTNAME_INVALID',
        },
      }),
    })
    expect(r.checks.find((c) => c.id === 'reaches')?.detail).toMatch(/fly certs add/)
  })

  it('fails when the address reaches a different server', async () => {
    const r = await checkAddress({
      ...base,
      input: 'hotsauce.acme.org',
      fetch: net({ 'https://hotsauce.acme.org/api/org/address-probe': { body: { id: 'other' } } }),
    })
    expect(r.checks.find((c) => c.id === 'reaches')?.state).toBe('fail')
  })

  it('is ready but waits on Clerk until Clerk calls the new address home', async () => {
    const probe = { 'https://hotsauce.acme.org/api/org/address-probe': { body: { id: 'me' } } }
    const before = await checkAddress({ ...base, input: 'hotsauce.acme.org', fetch: net(probe) })
    expect(before.ready).toBe(true)
    expect(before.signInReady).toBe(false)
    expect(before.clerkHost).toBe('clerk.hotsauce.acme.org')
    expect(before.clerkPublishableKey).toBe(live('clerk.hotsauce.acme.org'))
    expect(before.checks.find((c) => c.id === 'google')?.copy).toBe(
      'https://clerk.hotsauce.acme.org/v1/oauth_callback',
    )
    const after = await checkAddress({
      ...base,
      input: 'hotsauce.acme.org',
      fetch: net({
        ...probe,
        'https://clerk.hotsauce.acme.org/v1/environment': {
          body: { display_config: { home_url: 'https://hotsauce.acme.org' } },
        },
      }),
    })
    expect(after.signInReady).toBe(true)
    expect(after.checks.find((c) => c.id === 'clerk')?.state).toBe('ok')
    // AI tools that signed in at the old address can't refresh there: say to add them again.
    expect(after.checks.find((c) => c.id === 'after')?.detail).toContain(
      'https://hotsauce.acme.org/mcp',
    )
  })

  it('asks for a pasted key when it can’t work one out, and offers the new email domain', async () => {
    const r = await checkAddress({
      ...base,
      currentClerkKey: live('clerk.acme.com'),
      input: 'hotsauce.acme.org',
      turnstile: true,
      fetch: net({ 'https://hotsauce.acme.org/api/org/address-probe': { body: { id: 'me' } } }),
    })
    expect(r.needsClerkKey).toBe(true)
    expect(r.emailDomain).toBe('acme.org')
    expect(r.emailDomainAllowed).toBe(false)
    expect(r.checks.map((c) => c.id)).toContain('turnstile')
  })
})
