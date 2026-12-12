import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emailDomainOf } from './address.js'
import { saveMove, watchPendingMove } from './move.js'
import { OrgStore } from './store.js'

let dir: string
afterEach(() => {
  vi.useRealTimers()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

function store() {
  dir = mkdtempSync(join(tmpdir(), 'hotsauce-move-'))
  return new OrgStore({ dataDir: dir, masterKey: 'k', env: {} })
}

const KEY = `pk_live_${Buffer.from('clerk.b.acme.org$').toString('base64')}`

function clerk(home: string | null) {
  return (async () =>
    home === null
      ? new Response('nope', { status: 404 })
      : Response.json({ display_config: { home_url: home } })) as unknown as typeof fetch
}

describe('saveMove (R4)', () => {
  it('keeps earlier old addresses, adds the current one and can be undone', () => {
    const org = store()
    saveMove(org, 'https://a.acme.com', {
      url: 'https://b.acme.org',
      clerkPublishableKey: KEY,
      allowEmailDomain: true,
      emailDomain: 'acme.org',
    })
    expect(org.settings().addressMove).toMatchObject({
      url: 'https://b.acme.org',
      oldHosts: ['a.acme.com'],
      clerkPublishableKey: KEY,
    })
    expect(org.settings().allowedDomains).toEqual(['acme.org'])
    // Moving back drops the new host from the old ones.
    const undo = saveMove(org, 'https://b.acme.org', {
      url: 'https://a.acme.com',
      clerkPublishableKey: '',
      allowEmailDomain: false,
      emailDomain: null,
    })
    expect(org.settings().addressMove?.oldHosts).toEqual(['b.acme.org'])
    undo()
    expect(org.settings().addressMove?.url).toBe('https://b.acme.org')
  })
})

describe('a move waiting on Clerk', () => {
  const pending = {
    url: 'https://b.acme.org',
    clerkPublishableKey: KEY,
    clerkHost: 'clerk.b.acme.org',
    allowEmailDomain: false,
  }

  it('waits while Clerk hasn’t moved, then switches and restarts', async () => {
    const org = store()
    org.saveSettings({ addressPending: { ...pending, since: new Date().toISOString() } })
    let home: string | null = 'https://a.acme.com'
    const restart = vi.fn()
    const { stop } = watchPendingMove({
      org,
      currentUrl: 'https://a.acme.com',
      fetch: (async (...a: Parameters<typeof fetch>) => clerk(home)(...a)) as typeof fetch,
      problems: () => [],
      restart,
      emailDomain: emailDomainOf,
      intervalMs: 5,
      log: () => {},
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(restart).not.toHaveBeenCalled()
    home = 'https://b.acme.org'
    await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce())
    stop()
    expect(org.settings().addressPending).toBeNull()
    expect(org.settings().addressMove).toMatchObject({
      url: 'https://b.acme.org',
      oldHosts: ['a.acme.com'],
    })
  })

  it('undoes the move when the server couldn’t start with it, and keeps the reason', async () => {
    const org = store()
    org.saveSettings({ addressPending: { ...pending, since: new Date().toISOString() } })
    const restart = vi.fn()
    const { stop } = watchPendingMove({
      org,
      currentUrl: 'https://a.acme.com',
      fetch: clerk('https://b.acme.org'),
      problems: () => ['broken'],
      restart,
      emailDomain: emailDomainOf,
      intervalMs: 5,
      log: () => {},
    })
    await vi.waitFor(() => expect(org.settings().addressPending?.error).toBe('broken'))
    stop()
    expect(restart).not.toHaveBeenCalled()
    expect(org.settings().addressMove).toBeNull()
  })

  it('leaves a move alone when it was called off while Clerk was asked', async () => {
    const org = store()
    org.saveSettings({ addressPending: { ...pending, since: new Date().toISOString() } })
    const restart = vi.fn()
    const slow = (async () => {
      org.saveSettings({ addressPending: null })
      return Response.json({ display_config: { home_url: 'https://b.acme.org' } })
    }) as unknown as typeof fetch
    const { tick, stop } = watchPendingMove({
      org,
      currentUrl: 'https://a.acme.com',
      fetch: slow,
      problems: () => [],
      restart,
      emailDomain: emailDomainOf,
      intervalMs: 60_000,
      log: () => {},
    })
    await tick()
    stop()
    expect(restart).not.toHaveBeenCalled()
    expect(org.settings().addressMove).toBeNull()
  })

  it('gives up after the time limit', async () => {
    const org = store()
    org.saveSettings({ addressPending: { ...pending, since: '2020-01-01T00:00:00Z' } })
    const { stop } = watchPendingMove({
      org,
      currentUrl: 'https://a.acme.com',
      fetch: clerk(null),
      problems: () => [],
      restart: vi.fn(),
      emailDomain: emailDomainOf,
      intervalMs: 5,
      log: () => {},
    })
    await vi.waitFor(() => expect(org.settings().addressPending).toBeNull())
    stop()
    expect(org.settings().addressMove).toBeNull()
  })
})

describe('the escape hatch (R5)', () => {
  it('HOTSAUCE_IGNORE_ADDRESS_MOVE=true puts the environment back in charge', () => {
    dir = mkdtempSync(join(tmpdir(), 'hotsauce-move-'))
    const org = new OrgStore({ dataDir: dir, masterKey: 'k', env: {} })
    saveMove(org, 'https://a.acme.com', {
      url: 'https://b.acme.org',
      clerkPublishableKey: KEY,
      allowEmailDomain: false,
      emailDomain: null,
    })
    expect(org.addressEnv({ PUBLIC_URL: 'https://a.acme.com' }).PUBLIC_URL).toBe(
      'https://b.acme.org',
    )
    expect(
      org.addressEnv({ PUBLIC_URL: 'https://a.acme.com', HOTSAUCE_IGNORE_ADDRESS_MOVE: 'true' }),
    ).toEqual({})
  })
})
