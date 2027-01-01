import { afterEach, describe, expect, it, vi } from 'vitest'
import { HotsauceError } from '../errors.js'
import { ClerkAuth, type ClerkClientLike, type ClerkUserLike } from './clerk.js'

function user(email: string, extra: Partial<ClerkUserLike> = {}): ClerkUserLike {
  return {
    primaryEmailAddressId: 'e1',
    emailAddresses: [
      { id: 'e0', emailAddress: 'secondary@example.test' },
      { id: 'e1', emailAddress: email },
    ],
    firstName: 'Jo',
    lastName: 'Smith',
    ...extra,
  }
}

function fakeClerk(opts: { userId: string | null; user?: ClerkUserLike | Error }) {
  const deleted: string[] = []
  const getUser = vi.fn(async (id: string) => {
    if (opts.user instanceof Error) throw opts.user
    if (!opts.user || deleted.includes(id)) {
      throw Object.assign(new Error('not found'), { status: 404 })
    }
    return opts.user
  })
  const authenticateRequest = vi.fn(async () =>
    opts.userId
      ? { isAuthenticated: true, toAuth: () => ({ userId: opts.userId }) }
      : { isAuthenticated: false, toAuth: () => ({ userId: null }) },
  )
  const clerk: ClerkClientLike = {
    authenticateRequest,
    users: {
      getUser,
      deleteUser: async (id: string) => {
        deleted.push(id)
      },
    },
  }
  return { clerk, deleted, getUser, authenticateRequest }
}

function authWith(clerk: ClerkClientLike) {
  return new ClerkAuth({
    clerk,
    allowedDomains: ['example.test'],
    adminEmails: ['ada@example.test'],
    authorizedParties: ['https://hearth.example'],
  })
}

const request = () =>
  new Request('http://localhost/api/me', { headers: { authorization: 'Bearer t' } })

afterEach(() => {
  vi.useRealTimers()
})

describe('ClerkAuth', () => {
  it('returns null when Clerk says the request is signed out', async () => {
    const { clerk, getUser } = fakeClerk({ userId: null })
    expect(await authWith(clerk).authenticate(request())).toBeNull()
    expect(getUser).not.toHaveBeenCalled()
  })

  it('passes authorizedParties to Clerk', async () => {
    const { clerk, authenticateRequest } = fakeClerk({ userId: null })
    await authWith(clerk).authenticate(request())
    expect(authenticateRequest).toHaveBeenCalledWith(expect.any(Request), {
      authorizedParties: ['https://hearth.example'],
    })
  })

  it('builds a principal from the primary email and real name', async () => {
    const { clerk } = fakeClerk({ userId: 'user_1', user: user('Ada@Example.test') })
    expect(await authWith(clerk).authenticate(request())).toEqual({
      userId: 'user_1',
      email: 'ada@example.test',
      name: 'Jo Smith',
      handle: 'ada',
      isAdmin: true,
    })
  })

  it('falls back to a name from the email when Clerk has none', async () => {
    const u = user('jo.smith@example.test', { firstName: null, lastName: null })
    const { clerk } = fakeClerk({ userId: 'user_1', user: u })
    expect((await authWith(clerk).authenticate(request()))?.name).toBe('Jo Smith')
  })

  it('deletes the Clerk user and throws domain_not_allowed for an outside domain', async () => {
    const { clerk, deleted } = fakeClerk({ userId: 'user_x', user: user('eve@gmail.com') })
    const attempt = authWith(clerk).authenticate(request())
    await expect(attempt).rejects.toBeInstanceOf(HotsauceError)
    await expect(attempt).rejects.toMatchObject({ code: 'domain_not_allowed', status: 403 })
    expect(deleted).toEqual(['user_x'])
  })

  it('treats a subdomain as an outside domain', async () => {
    const { clerk, deleted } = fakeClerk({
      userId: 'user_x',
      user: user('eve@eng.example.test'),
    })
    await expect(authWith(clerk).authenticate(request())).rejects.toMatchObject({
      code: 'domain_not_allowed',
    })
    expect(deleted).toEqual(['user_x'])
  })

  it('checks the primary address, not any address on the account', async () => {
    const u = user('eve@gmail.com') // the secondary address is in-domain
    const { clerk, deleted } = fakeClerk({ userId: 'user_x', user: u })
    await expect(authWith(clerk).authenticate(request())).rejects.toMatchObject({
      code: 'domain_not_allowed',
    })
    expect(deleted).toEqual(['user_x'])
  })

  it('deletes a user with no primary email', async () => {
    const u = user('jo@example.test', { primaryEmailAddressId: null })
    const { clerk, deleted } = fakeClerk({ userId: 'user_x', user: u })
    await expect(authWith(clerk).authenticate(request())).rejects.toMatchObject({
      code: 'domain_not_allowed',
    })
    expect(deleted).toEqual(['user_x'])
  })

  it('returns null for a still-valid token whose user was already deleted', async () => {
    const { clerk } = fakeClerk({ userId: 'user_gone' })
    expect(await authWith(clerk).authenticate(request())).toBeNull()
  })

  it('propagates other Clerk API failures', async () => {
    const { clerk } = fakeClerk({ userId: 'user_1', user: new Error('clerk down') })
    await expect(authWith(clerk).authenticate(request())).rejects.toThrow('clerk down')
  })

  it('caches the user for five minutes, keyed by userId', async () => {
    vi.useFakeTimers()
    const { clerk, getUser } = fakeClerk({ userId: 'user_1', user: user('jo@example.test') })
    const auth = authWith(clerk)

    await auth.authenticate(request())
    await auth.authenticate(request())
    expect(getUser).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(5 * 60 * 1000 - 1)
    await auth.authenticate(request())
    expect(getUser).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(2)
    await auth.authenticate(request())
    expect(getUser).toHaveBeenCalledTimes(2)
  })
})

describe('ClerkAuth.principalForUser', () => {
  it('loads the member by id, and is null once they are gone from Clerk', async () => {
    const { clerk } = fakeClerk({ userId: null, user: user('jo@example.test') })
    const principal = await authWith(clerk).principalForUser('user_1')
    expect(principal).toMatchObject({
      userId: 'user_1',
      email: 'jo@example.test',
      name: 'Jo Smith',
    })
    const gone = fakeClerk({ userId: null })
    expect(await authWith(gone.clerk).principalForUser('user_1')).toBeNull()
  })

  it('is null for a member banned or locked in Clerk', async () => {
    for (const flag of [{ banned: true }, { locked: true }]) {
      const { clerk } = fakeClerk({ userId: null, user: user('jo@example.test', flag) })
      expect(await authWith(clerk).principalForUser('user_1')).toBeNull()
    }
  })

  it('applies the domain lock', async () => {
    const { clerk, deleted } = fakeClerk({ userId: null, user: user('eve@example.com') })
    await expect(authWith(clerk).principalForUser('user_1')).rejects.toMatchObject({
      code: 'domain_not_allowed',
    })
    expect(deleted).toEqual(['user_1'])
  })
})

describe('ClerkAuth with invited people', () => {
  function invitedAuth(clerk: ClerkClientLike) {
    return new ClerkAuth({
      clerk,
      allowedDomains: ['example.test'],
      allowedEmails: ['jo@partner.org'],
      adminEmails: [],
      authorizedParties: [],
    })
  }
  const withPrimary = (email: string, status: string | null): ClerkUserLike =>
    user(email, {
      emailAddresses: [{ id: 'e1', emailAddress: email, verification: status ? { status } : null }],
    })

  it('lets a verified invited address in, with a qualified handle', async () => {
    const { clerk, deleted } = fakeClerk({
      userId: 'user_2',
      user: withPrimary('jo@partner.org', 'verified'),
    })
    expect(await invitedAuth(clerk).authenticate(request())).toMatchObject({
      email: 'jo@partner.org',
      handle: 'jo-partner-org',
      isAdmin: false,
    })
    expect(deleted).toEqual([])
  })

  it('refuses and deletes an invited address Clerk hasn’t verified', async () => {
    for (const status of ['unverified', null]) {
      const { clerk, deleted } = fakeClerk({
        userId: 'user_3',
        user: withPrimary('jo@partner.org', status),
      })
      await expect(invitedAuth(clerk).authenticate(request())).rejects.toMatchObject({
        code: 'domain_not_allowed',
      })
      expect(deleted).toEqual(['user_3'])
    }
  })

  it('still refuses and deletes anyone else, including the rest of the invitee’s domain', async () => {
    for (const email of ['eve@partner.org', 'outsider@gmail.com']) {
      const { clerk, deleted } = fakeClerk({
        userId: 'user_4',
        user: withPrimary(email, 'verified'),
      })
      await expect(invitedAuth(clerk).authenticate(request())).rejects.toMatchObject({
        code: 'domain_not_allowed',
      })
      expect(deleted).toEqual(['user_4'])
    }
  })

  it('judges the primary address, not an invited secondary one', async () => {
    const { clerk, deleted } = fakeClerk({
      userId: 'user_5',
      user: user('outsider@gmail.com', {
        emailAddresses: [
          { id: 'e0', emailAddress: 'jo@partner.org', verification: { status: 'verified' } },
          { id: 'e1', emailAddress: 'outsider@gmail.com', verification: { status: 'verified' } },
        ],
      }),
    })
    await expect(invitedAuth(clerk).authenticate(request())).rejects.toMatchObject({
      code: 'domain_not_allowed',
    })
    expect(deleted).toEqual(['user_5'])
  })

  it('an invited person’s access token stops once they’re off the list', async () => {
    const { clerk } = fakeClerk({
      userId: 'user_6',
      user: withPrimary('jo@partner.org', 'verified'),
    })
    const off = new ClerkAuth({
      clerk,
      allowedDomains: ['example.test'],
      allowedEmails: [],
      adminEmails: [],
      authorizedParties: [],
    })
    await expect(off.principalForUser('user_6')).rejects.toMatchObject({
      code: 'domain_not_allowed',
    })
  })
})

describe('ClerkAuth.createSignInTicket', () => {
  it('asks Clerk for a sign-in token for that user, expiring in a minute', async () => {
    const { clerk } = fakeClerk({ userId: 'user_1' })
    const createSignInToken = vi.fn(async () => ({ token: 'tkt_123' }))
    const auth = new ClerkAuth({
      clerk: { ...clerk, signInTokens: { createSignInToken } },
      allowedDomains: ['acme.example'],
      adminEmails: [],
      authorizedParties: [],
    })
    expect(await auth.createSignInTicket('user_1')).toBe('tkt_123')
    expect(createSignInToken).toHaveBeenCalledWith({ userId: 'user_1', expiresInSeconds: 60 })
  })

  it("tells who asked about each member's sign-in picture, and nothing for a placeholder", async () => {
    const seen: [string, string | null][] = []
    const withPhoto = fakeClerk({
      userId: 'u1',
      user: user('jo@example.test', { imageUrl: 'https://img.example/jo', hasImage: true }),
    })
    const auth = new ClerkAuth({
      clerk: withPhoto.clerk,
      allowedDomains: ['example.test'],
      adminEmails: [],
      authorizedParties: [],
      onPhoto: (email, url) => seen.push([email, url]),
    })
    await auth.authenticate(request())
    const placeholder = fakeClerk({
      userId: 'u2',
      user: user('al@example.test', { imageUrl: 'https://img.example/default', hasImage: false }),
    })
    await new ClerkAuth({
      clerk: placeholder.clerk,
      allowedDomains: ['example.test'],
      adminEmails: [],
      authorizedParties: [],
      onPhoto: (email, url) => {
        seen.push([email, url])
        throw new Error('a photo never stops a sign-in')
      },
    }).authenticate(request())
    expect(seen).toEqual([
      ['jo@example.test', 'https://img.example/jo'],
      ['al@example.test', null],
    ])
  })
})

describe('ClerkAuth safety and concurrency guards', () => {
  it('deduplicates concurrent getUser calls for the same user id', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const { clerk, getUser } = fakeClerk({ userId: 'user_sf', user: user('jo@example.test') })
    const slowGetUser = vi.fn(async (id: string) => {
      await gate
      return getUser(id)
    })
    const auth = authWith({
      ...clerk,
      users: { ...clerk.users, getUser: slowGetUser },
    })

    const pending = Promise.all([auth.authenticate(request()), auth.authenticate(request())])
    release()
    const [a, b] = await pending
    expect(a?.email).toBe('jo@example.test')
    expect(b?.email).toBe('jo@example.test')
    expect(slowGetUser).toHaveBeenCalledTimes(1)
  })

  it('never deletes an already-recorded member on domain mismatch while still deleting unknown outsiders', async () => {
    const ledger = {
      resolve: () => ({ canonical: 'jo@old.test', aliases: [] }),
      record: () => {},
      isKnownAuthId: (id: string) => id === 'user_known',
    }
    const known = fakeClerk({ userId: 'user_known', user: user('jo@old.test') })
    const authKnown = new ClerkAuth({
      clerk: known.clerk,
      allowedDomains: ['new.test'],
      adminEmails: [],
      authorizedParties: [],
      identities: ledger as never,
    })
    await expect(authKnown.authenticate(request())).rejects.toMatchObject({
      code: 'domain_not_allowed',
    })
    expect(known.deleted).toEqual([])

    const unknown = fakeClerk({ userId: 'user_outsider', user: user('eve@evil.test') })
    const authUnknown = new ClerkAuth({
      clerk: unknown.clerk,
      allowedDomains: ['new.test'],
      adminEmails: [],
      authorizedParties: [],
      identities: ledger as never,
    })
    await expect(authUnknown.authenticate(request())).rejects.toMatchObject({
      code: 'domain_not_allowed',
    })
    expect(unknown.deleted).toEqual(['user_outsider'])
  })
})
