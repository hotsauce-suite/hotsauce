import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { homeEmail, sameMemberEmail, useAddressBook } from './addresses.js'
import { ClerkAuth, type ClerkClientLike, type ClerkUserLike } from './clerk.js'
import { IdentityLedger, instanceOf } from './identities.js'
import { isMemberEmail, memberEmails, shownEmailOf, toPrincipal } from './principal.js'

// docs/PLAN-member-addresses.md. Tests are named by requirement (A1...).

const dirs: string[] = []
afterEach(async () => {
  useAddressBook(null)
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

interface Address {
  email: string
  verified?: boolean
}

/** A Clerk account with these addresses; the first is the main one unless `primary` says. */
function account(
  addresses: Address[],
  opts: { primary?: string; google?: string; googleVerified?: boolean } = {},
): ClerkUserLike {
  const emailAddresses = addresses.map((a, i) => ({
    id: `e${i}`,
    emailAddress: a.email,
    verification: { status: a.verified === false ? 'unverified' : 'verified' },
  }))
  const primary = emailAddresses.find(
    (e) => e.emailAddress === (opts.primary ?? addresses[0]?.email),
  )
  return {
    primaryEmailAddressId: primary?.id ?? null,
    emailAddresses,
    ...(opts.google
      ? {
          externalAccounts: [
            {
              emailAddress: opts.google,
              verification: { status: opts.googleVerified === false ? 'unverified' : 'verified' },
            },
          ],
        }
      : {}),
    firstName: 'Ada',
    lastName: null,
  }
}

function fakeClerk(accounts: Record<string, ClerkUserLike>) {
  const state = { signedInAs: null as string | null }
  const clerk: ClerkClientLike = {
    authenticateRequest: async () => ({
      isAuthenticated: state.signedInAs !== null,
      toAuth: () => ({ userId: state.signedInAs }),
    }),
    users: {
      getUser: async (id) => {
        const found = accounts[id]
        if (!found) throw Object.assign(new Error('not found'), { status: 404 })
        return found
      },
      deleteUser: async (id) => {
        delete accounts[id]
      },
    },
  }
  return { clerk, state, accounts }
}

function authFor(fake: ReturnType<typeof fakeClerk>, identities: IdentityLedger) {
  return new ClerkAuth({
    clerk: fake.clerk,
    allowedDomains: ['old.test', 'new.test'],
    allowedEmails: ['guest@elsewhere.test'],
    adminEmails: ['ada@new.test'],
    authorizedParties: [],
    identities,
    instance: instanceOf('sk_test_addresses'),
    log: () => {},
  })
}

/** Uncached each time: a new ClerkAuth reads the account afresh, as after the 5-minute cache. */
async function signIn(accounts: Record<string, ClerkUserLike>, identities: IdentityLedger) {
  const fake = fakeClerk(accounts)
  fake.state.signedInAs = 'user_ada'
  const principal = await authFor(fake, identities).authenticate(new Request('http://x/api/me'))
  if (!principal) throw new Error('not signed in')
  return principal
}

describe('a member with more than one address', () => {
  it('A1: their home address stays when the main address changes, so their things stay theirs', async () => {
    const identities = new IdentityLedger({ log: () => {} })
    const before = await signIn({ user_ada: account([{ email: 'ada@old.test' }]) }, identities)
    expect(before.email).toBe('ada@old.test')

    // The Workspace is renamed: Google gives the new address, then the main one is switched.
    const renamed = account([{ email: 'ada@old.test' }, { email: 'ada@new.test' }], {
      google: 'ada@new.test',
    })
    const during = await signIn({ user_ada: renamed }, identities)
    const switched = account([{ email: 'ada@old.test' }, { email: 'ada@new.test' }], {
      primary: 'ada@new.test',
      google: 'ada@new.test',
    })
    const after = await signIn({ user_ada: switched }, identities)
    // Even with the old address gone from the account altogether.
    const gone = await signIn(
      { user_ada: account([{ email: 'ada@new.test' }], { google: 'ada@new.test' }) },
      identities,
    )
    for (const p of [during, after, gone]) {
      expect(p.userId).toBe(before.userId)
      expect(p.email).toBe('ada@old.test')
      expect(p.handle).toBe(before.handle)
    }
  })

  it('A2: a member recorded before addresses were kept gets their address then as home', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'hotsauce-addresses-'))
    dirs.push(dir)
    await mkdir(path.join(dir, 'identities'), { recursive: true })
    // The record as 0.99 wrote it: links only.
    await writeFile(
      path.join(dir, 'identities', 'identities.json'),
      JSON.stringify({
        ids: {
          user_ada: {
            member: 'user_ada',
            instance: instanceOf('sk_test_addresses'),
            email: 'ada@old.test',
            verified: true,
            linkedAt: '2026-11-17T00:00:00.000Z',
          },
        },
        listed: {},
      }),
    )
    const identities = new IdentityLedger({ dataDir: dir, log: () => {} })
    expect(identities.homeOf('user_ada')).toBe('ada@old.test')
    // Switching the main address before her next sign-in doesn't move her home.
    const p = await signIn(
      {
        user_ada: account([{ email: 'ada@old.test' }, { email: 'ada@new.test' }], {
          primary: 'ada@new.test',
        }),
      },
      identities,
    )
    expect(p.email).toBe('ada@old.test')
    // And it is kept on the volume.
    expect(new IdentityLedger({ dataDir: dir, log: () => {} }).homeOf('user_ada')).toBe(
      'ada@old.test',
    )
  })

  it('A3: the address shown is their newer one: the main one, or Google’s, over the address they started with', async () => {
    const identities = new IdentityLedger({ log: () => {} })
    await signIn({ user_ada: account([{ email: 'ada@old.test' }]) }, identities)
    const both = [{ email: 'ada@old.test' }, { email: 'ada@new.test' }]
    const google = await signIn({ user_ada: account(both, { google: 'ada@new.test' }) }, identities)
    expect(shownEmailOf(google)).toBe('ada@new.test')

    const noGoogle = await signIn({ user_ada: account(both) }, identities)
    expect(shownEmailOf(noGoogle)).toBe('ada@old.test')

    // Google's address counts only when the account has it verified and it could sign in here.
    const unverified = await signIn(
      {
        user_ada: account([{ email: 'ada@old.test' }, { email: 'ada@new.test', verified: false }], {
          google: 'ada@new.test',
        }),
      },
      identities,
    )
    expect(shownEmailOf(unverified)).toBe('ada@old.test')
    const outside = await signIn(
      {
        user_ada: account([{ email: 'ada@old.test' }, { email: 'ada@gmail.example' }], {
          google: 'ada@gmail.example',
        }),
      },
      identities,
    )
    expect(shownEmailOf(outside)).toBe('ada@old.test')

    // Google can keep the old address on the linked account after a rename. Once the main
    // address is switched to the new one, the new one shows.
    const staleGoogle = await signIn(
      { user_ada: account(both, { primary: 'ada@new.test', google: 'ada@old.test' }) },
      identities,
    )
    expect(shownEmailOf(staleGoogle)).toBe('ada@new.test')
  })

  it('A4: every verified address that could sign in here is theirs; no other address is', async () => {
    const identities = new IdentityLedger({ log: () => {} })
    const p = await signIn(
      {
        user_ada: account(
          [
            { email: 'ada@old.test' },
            { email: 'Ada@New.test' },
            { email: 'ada.alias@new.test', verified: false },
            { email: 'ada@gmail.example' },
          ],
          { google: 'ada@new.test' },
        ),
      },
      identities,
    )
    expect([...memberEmails(p)].sort()).toEqual(['ada@new.test', 'ada@old.test'])
    expect(isMemberEmail(p, 'ADA@new.test')).toBe(true)
    expect(isMemberEmail(p, 'Ada Lovelace <ada@old.test>')).toBe(true)
    expect(isMemberEmail(p, 'ada.alias@new.test')).toBe(false)
    expect(isMemberEmail(p, 'ada@gmail.example')).toBe(false)
    expect(isMemberEmail(p, '')).toBe(false)
    // Admin by any of their addresses.
    expect(p.isAdmin).toBe(true)
  })

  it('A4: a principal with one address behaves exactly as before', () => {
    const p = toPrincipal({ userId: 'u', email: 'Bo@Old.test', name: 'Bo' }, [])
    expect(p).toEqual({
      userId: 'u',
      email: 'bo@old.test',
      name: 'Bo',
      handle: 'bo',
      isAdmin: false,
    })
    expect(memberEmails(p)).toEqual(['bo@old.test'])
    expect(shownEmailOf(p)).toBe('bo@old.test')
  })

  it('A7: any of a member’s addresses is the same member to everyone else, and to nobody else', async () => {
    const identities = new IdentityLedger({ log: () => {} })
    useAddressBook((e) => identities.homeOfEmail(e))
    await signIn({ user_ada: account([{ email: 'ada@old.test' }]) }, identities)
    await signIn(
      {
        user_ada: account([{ email: 'ada@old.test' }, { email: 'ada@new.test' }], {
          google: 'ada@new.test',
        }),
      },
      identities,
    )
    const bo = fakeClerk({ user_bo: account([{ email: 'bo@new.test' }]) })
    bo.state.signedInAs = 'user_bo'
    await authFor(bo, identities).authenticate(new Request('http://x/api/me'))

    expect(sameMemberEmail('ada@new.test', 'ADA@old.test')).toBe(true)
    expect(sameMemberEmail('Ada <ada@new.test>', 'ada@old.test')).toBe(true)
    expect(homeEmail('ada@new.test')).toBe('ada@old.test')
    expect(sameMemberEmail('ada@new.test', 'bo@new.test')).toBe(false)
    expect(sameMemberEmail('stranger@x.test', 'stranger@X.test')).toBe(true)
    expect(sameMemberEmail('stranger@x.test', 'ada@old.test')).toBe(false)
    expect(sameMemberEmail('', '')).toBe(false)
  })

  it('A9: an address belongs to the newest member to list it, even if the last one never signs in again', () => {
    const ledger = new IdentityLedger({ log: () => {} })
    ledger.resolve('user_a', { email: 'a@old.test', verified: true, instance: 'i' })
    ledger.resolve('user_b', { email: 'b@old.test', verified: true, instance: 'i' })
    ledger.noteAddresses('user_a', ['a@old.test', 'shared@new.test'])
    expect(ledger.homeOfEmail('shared@new.test')).toBe('a@old.test')
    // A leaves it without signing in again; B lists it.
    ledger.noteAddresses('user_b', ['b@old.test', 'shared@new.test'])
    expect(ledger.homeOfEmail('shared@new.test')).toBe('b@old.test')
    // Someone else listing a member's home doesn't take it.
    ledger.noteAddresses('user_b', ['b@old.test', 'a@old.test'])
    expect(ledger.homeOfEmail('a@old.test')).toBe('a@old.test')
  })

  it('A9: a reused address never hands a newcomer the home of the member who moved off it', async () => {
    const identities = new IdentityLedger({ log: () => {} })
    await signIn({ user_ada: account([{ email: 'ada@old.test' }]) }, identities)
    // Ada moves to her new address and drops the old one.
    await signIn(
      { user_ada: account([{ email: 'ada@new.test' }], { google: 'ada@new.test' }) },
      identities,
    )
    // Later someone else is given ada@old.test.
    const fake = fakeClerk({ user_new: account([{ email: 'ada@old.test' }]) })
    fake.state.signedInAs = 'user_new'
    await expect(
      authFor(fake, identities).authenticate(new Request('http://x/api/me')),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(identities.homeOf('user_new')).toBeNull()
  })

  it('A9: an account that verifies another member’s home address doesn’t become them', async () => {
    const identities = new IdentityLedger({ log: () => {} })
    useAddressBook((e) => identities.homeOfEmail(e))
    const bo = fakeClerk({ user_bo: account([{ email: 'bo@old.test' }]) })
    bo.state.signedInAs = 'user_bo'
    await authFor(bo, identities).authenticate(new Request('http://x/api/me'))
    const ada = await signIn(
      {
        user_ada: account([{ email: 'ada@old.test' }, { email: 'bo@old.test' }], {
          google: 'bo@old.test',
        }),
      },
      identities,
    )
    expect(isMemberEmail(ada, 'bo@old.test')).toBe(false)
    expect(shownEmailOf(ada)).toBe('ada@old.test')
    expect(sameMemberEmail('bo@old.test', 'ada@old.test')).toBe(false)
  })

  it('A7: sameMemberEmail is an equivalence whatever the addresses (every combination)', () => {
    const ledger = new IdentityLedger({ log: () => {} })
    const people = ['a', 'b', 'c']
    for (const p of people) {
      ledger.resolve(`user_${p}`, { email: `${p}@old.test`, verified: true, instance: 'i' })
      ledger.noteAddresses(`user_${p}`, [`${p}@old.test`, `${p}@new.test`, `${p}.x@new.test`])
    }
    useAddressBook((e) => ledger.homeOfEmail(e))
    const all = ['a', 'b', 'c', 'd'].flatMap((who) =>
      ['@old.test', '@new.test', '.x@new.test'].map((at) => `${who}${at}`),
    )
    // Every triple, exhaustively.
    for (const x of all) {
      expect(sameMemberEmail(x, x)).toBe(true)
      for (const y of all) {
        expect(sameMemberEmail(x, y)).toBe(sameMemberEmail(y, x))
        expect(sameMemberEmail(x, y)).toBe(x[0] === y[0] && (x[0] !== 'd' || x === y))
        for (const z of all) {
          if (sameMemberEmail(x, y) && sameMemberEmail(y, z)) {
            expect(sameMemberEmail(x, z)).toBe(true)
          }
        }
      }
    }
  })
})
