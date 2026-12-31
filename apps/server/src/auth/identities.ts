import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { hash } from '../crypto/index.js'
import { HotsauceError } from '../errors.js'

// Who each member is, whatever id the sign-in provider gives them (docs/PLAN-sign-in-identity.md).
//
// Everything a member owns is keyed by `Principal.userId`. That used to be the provider's own id,
// which changes when the organization moves to another sign-in instance (development to
// production). So the member id is now ours: the first provider id a person was seen with, kept
// for good. An id from another instance with the same verified email is linked to it here, and
// nothing the member owns has to be rewritten.

const Link = z.object({
  /** The member this provider id belongs to. */
  member: z.string(),
  /** Which sign-in instance issued the id (a fingerprint, see `instanceOf`). */
  instance: z.string(),
  email: z.string(),
  /** Whether the provider had verified that email. Only verified links are matched by email. */
  verified: z.boolean().default(false),
  linkedAt: z.string(),
})
type Link = z.infer<typeof Link>

const Addresses = z.object({
  /**
   * The address the member's things are filed under (personal space, pins, settings...). The
   * first address they were known by, kept for good even when they change address
   * (docs/PLAN-member-addresses.md).
   */
  home: z.string(),
  /** Their other addresses that could sign in here, verified, as their account last listed them. */
  also: z.array(z.string()).default([]),
})

const State = z.object({
  /** Provider id → its link. */
  ids: z.record(z.string(), Link).default({}),
  /** Member → every address that is them. */
  addresses: z.record(z.string(), Addresses).default({}),
  /** Instances whose existing accounts were all recorded, and when. */
  listed: z.record(z.string(), z.string()).default({}),
})
type State = z.infer<typeof State>

/**
 * Names a sign-in instance without keeping anything usable from its key: the start of a hash of
 * the secret key, which is long and random.
 */
export function instanceOf(secretKey: string): string {
  return hash(`hotsauce-sign-in:${secretKey}`).slice(0, 12)
}

/**
 * The record of provider ids and the members they belong to. It can't be rebuilt from anything
 * else, so it lives on the volume at `DATA_DIR/identities/identities.json` and is backed up with
 * the rest. Without a data directory (tests) it is kept in memory.
 */
export class IdentityLedger {
  readonly #file: string | null
  readonly #log: (message: string) => void
  #state: State

  constructor(opts: { dataDir?: string; log?: (message: string) => void } = {}) {
    this.#file = opts.dataDir ? path.join(opts.dataDir, 'identities', 'identities.json') : null
    this.#log = opts.log ?? console.log
    this.#state = this.#read()
    this.#backfillHomes()
  }

  /** Whether this provider id already belongs to a recorded member. */
  isKnownAuthId(authId: string): boolean {
    return Object.hasOwn(this.#state.ids, authId)
  }

  /**
   * The member behind a provider id, linking the id when it is new.
   *
   * A new id becomes an existing member only when all of this holds: the provider verified its
   * email, a verified link of that member carries the same email, and the member has no id in
   * this instance yet. So a move to another instance keeps everyone, while an account deleted
   * and made again in the same instance starts fresh, as it always has (its old tokens and
   * devices stay dead). A new id whose unverified email is a member's is refused.
   */
  resolve(
    authId: string,
    who: { email: string; verified: boolean; instance: string },
    now: Date = new Date(),
  ): string {
    const email = who.email.trim().toLowerCase()
    const known = this.#state.ids[authId]
    if (known) {
      // The address their things were filed under before any change below.
      if (!this.#state.addresses[known.member]) this.#setHome(known.member, known.email)
      const ids = { ...this.#state.ids }
      let changed = false
      // The same account under a rotated key: it is in this instance now.
      if (known.instance !== who.instance) {
        ids[authId] = { ...known, instance: who.instance }
        changed = true
      }
      // A verified change of address moves the whole member, so the address they left can't
      // be used to become them.
      if (who.verified && (known.email !== email || !known.verified)) {
        for (const [id, link] of Object.entries(ids)) {
          if (link.member === known.member) ids[id] = { ...link, email, verified: true }
        }
        changed = true
      }
      if (changed) this.#write({ ...this.#state, ids })
      return known.member
    }
    const isMatchable = matchable(who.email.trim())
    const candidate = isMatchable ? this.#memberWithEmail(email) : null
    const holder = isMatchable ? this.memberWithHome(email) : null
    const existingOwner = candidate ?? holder ?? (isMatchable ? this.homeOfEmail(email) : null)
    const member =
      candidate !== null && this.authIdFor(candidate, who.instance) === null ? candidate : null
    // Never let an unverified new account claim an address already belonging to a member
    // (whether in another instance or the same one).
    if (!who.verified && existingOwner !== null) {
      throw new HotsauceError(
        'unauthorized',
        `${email} isn't verified yet. Sign in with Google, or with the code emailed to you.`,
      )
    }
    // A new member never gets the home of a member who has moved off that address (a reused
    // address, say): everything of the first member's is filed under it. An account made again
    // by the same person, whose member still carries the address, starts fresh as before.
    if (member === null && holder !== null && this.emailOf(holder) !== email) {
      throw new HotsauceError(
        'forbidden',
        `${email} belonged to another member here. Ask an admin to sort out your account.`,
      )
    }
    const link: Link = {
      member: member ?? authId,
      instance: who.instance,
      email,
      verified: who.verified,
      linkedAt: now.toISOString(),
    }
    this.#write({ ...this.#state, ids: { ...this.#state.ids, [authId]: link } })
    if (!this.#state.addresses[link.member]) {
      // On a verified same-instance recreation (I11), transfer `home` off the superseded
      // member record so `memberWithHome(email)` remains unique.
      this.#setHome(link.member, email, member === null ? holder : null)
    }
    if (member !== null) {
      this.#log(`sign-in: ${email} has a new account id; kept as the same member`)
    } else if (Object.values(this.#state.listed).length > 0 && !this.wasListed(who.instance)) {
      // Worth a look after a move: someone the record should have known, if it was complete.
      this.#log(`sign-in: ${email} is new to the record and starts as a new member`)
    }
    return link.member
  }

  /** The member's newest provider id in this instance, or null when they have none there. */
  authIdFor(member: string, instance: string): string | null {
    let best: { id: string; at: string } | null = null
    for (const [id, link] of Object.entries(this.#state.ids)) {
      if (link.member !== member || link.instance !== instance) continue
      if (!best || link.linkedAt > best.at) best = { id, at: link.linkedAt }
    }
    return best?.id ?? null
  }

  /** The member's email as last seen, or null for a member this record doesn't know. */
  emailOf(member: string): string | null {
    let best: Link | null = null
    for (const link of Object.values(this.#state.ids)) {
      if (link.member !== member) continue
      if (!best || link.linkedAt > best.linkedAt) best = link
    }
    return best?.email ?? null
  }

  /**
   * The address this member's things are filed under, or null for a member this record doesn't
   * know. It never changes, whatever their account's main address becomes.
   */
  homeOf(member: string): string | null {
    return this.#state.addresses[member]?.home ?? null
  }

  /**
   * Records the member's current addresses (verified, able to sign in here), so other members'
   * mentions, requests and invites to any of them reach the same person.
   */
  noteAddresses(member: string, emails: readonly string[]): void {
    const entry = this.#state.addresses[member]
    if (!entry) return
    // Another member's home is never someone else's (see `memberWithHome`).
    const also = [...new Set(emails.map((e) => e.trim().toLowerCase()))]
      .filter((e) => e !== entry.home && matchable(e))
      .filter((e) => (this.memberWithHome(e) ?? member) === member)
      .sort()
    const addresses = { ...this.#state.addresses, [member]: { ...entry, also } }
    let changed = also.join('\n') !== [...entry.also].sort().join('\n')
    // The newest member to list an address has it: it leaves anyone who listed it before.
    for (const [other, e] of Object.entries(addresses)) {
      if (other === member || !e.also.some((x) => also.includes(x))) continue
      addresses[other] = { ...e, also: e.also.filter((x) => !also.includes(x)) }
      changed = true
    }
    if (changed) this.#write({ ...this.#state, addresses })
  }

  /** The member whose home this address is, or null. */
  memberWithHome(email: string): string | null {
    const needle = email.trim().toLowerCase()
    for (const [member, entry] of Object.entries(this.#state.addresses)) {
      if (entry.home === needle) return member
    }
    return null
  }

  /**
   * The home address of the member this address belongs to (their home or one of their other
   * addresses), or null when it is nobody's. Only one member lists an address at a time (the
   * newest to list it), and a home is never anyone else's.
   */
  homeOfEmail(email: string): string | null {
    const needle = email.trim().toLowerCase()
    let other: string | null = null
    for (const entry of Object.values(this.#state.addresses)) {
      if (entry.home === needle) return entry.home
      if (other === null && entry.also.includes(needle)) other = entry.home
    }
    return other
  }

  /** How many members are recorded (logged at startup, so a move can be checked first). */
  memberCount(): number {
    return new Set(Object.values(this.#state.ids).map((l) => l.member)).size
  }

  /** How many members have an id in this instance. */
  memberCountIn(instance: string): number {
    return new Set(
      Object.values(this.#state.ids)
        .filter((l) => l.instance === instance)
        .map((l) => l.member),
    ).size
  }

  wasListed(instance: string): boolean {
    return this.#state.listed[instance] !== undefined
  }

  markListed(instance: string, now: Date = new Date()): void {
    this.#write({
      ...this.#state,
      listed: { ...this.#state.listed, [instance]: now.toISOString() },
    })
  }

  #setHome(member: string, email: string, superseding: string | null = null): void {
    const normalized = email.trim().toLowerCase()
    const addresses = { ...this.#state.addresses }
    if (superseding && superseding !== member) {
      delete addresses[superseding]
    }
    for (const [other, entry] of Object.entries(addresses)) {
      if (other !== member && entry.also.includes(normalized)) {
        addresses[other] = { ...entry, also: entry.also.filter((x) => x !== normalized) }
      }
    }
    addresses[member] = { home: normalized, also: [] }
    this.#write({ ...this.#state, addresses })
  }

  /**
   * Members recorded before addresses were kept get their current address as their home. That
   * is the address everything of theirs was filed under until then.
   */
  #backfillHomes(): void {
    const missing = new Set(
      Object.values(this.#state.ids)
        .map((l) => l.member)
        .filter((m) => !this.#state.addresses[m]),
    )
    if (missing.size === 0) return
    const addresses = { ...this.#state.addresses }
    for (const member of missing) {
      const email = this.emailOf(member)
      if (email !== null) addresses[member] = { home: email, also: [] }
    }
    this.#write({ ...this.#state, addresses })
  }

  /** The member whose newest verified link carries this email, or null. */
  #memberWithEmail(email: string): string | null {
    let best: Link | null = null
    for (const link of Object.values(this.#state.ids)) {
      if (link.email !== email || !link.verified) continue
      // On a tie the later link wins: links are kept in the order they were made.
      if (!best || link.linkedAt >= best.linkedAt) best = link
    }
    return best?.member ?? null
  }

  #read(): State {
    if (!this.#file) return { ids: {}, addresses: {}, listed: {} }
    let text: string
    try {
      text = readFileSync(this.#file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT')
        return { ids: {}, addresses: {}, listed: {} }
      throw err
    }
    try {
      return State.parse(JSON.parse(text))
    } catch (err) {
      // Starting empty would hand every member a fresh id the next time theirs changes.
      throw new Error(`${this.#file} is unreadable: ${err}`)
    }
  }

  #write(next: State): void {
    if (this.#file) {
      mkdirSync(path.dirname(this.#file), { recursive: true, mode: 0o700 })
      // Flushed before it replaces the old file: a crash must not leave an empty record.
      const fd = openSync(`${this.#file}.tmp`, 'w', 0o600)
      try {
        writeSync(fd, JSON.stringify(next))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(`${this.#file}.tmp`, this.#file)
    }
    this.#state = next
  }
}

/** ASCII only: lowercasing some Unicode letters (the Kelvin sign) yields ASCII look-alikes. */
function matchable(email: string): boolean {
  return email.includes('@') && !/[^\x20-\x7e]/.test(email)
}
