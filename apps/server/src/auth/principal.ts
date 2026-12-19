import { HotsauceError } from '../errors.js'

export interface Principal {
  /**
   * Our id for the member, the same for good. Not always the sign-in provider's id for them:
   * auth/identities.ts keeps the link.
   */
  userId: string
  /**
   * The address this member's things are filed under: personal space, pins, settings, records
   * they made. It stays the same when they change address. Not for showing: use `shownEmail`.
   * To ask "is this address theirs?", use `isMemberEmail` (docs/PLAN-member-addresses.md).
   */
  email: string
  /**
   * The address to show them and to write to: the newest one their sign-in confirms. Absent
   * means the same as `email`.
   */
  shownEmail?: string
  /**
   * Every address that is this member, lowercased, `email` among them. Absent means `email` alone.
   */
  emails?: readonly string[]
  name: string
  handle: string
  isAdmin: boolean
  /**
   * Set when the request came with a personal access token rather than a session (ARCHITECTURE
   * §8.1). `access: 'team-read'` is a connection meant to be shared (a team chat's assistant): the
   * team space only, read only (§8.5).
   */
  via?: {
    kind: 'token'
    tokenId: string
    tokenName: string
    access?: 'team-read'
    iphone?: boolean
    phone?: boolean
  }
}

/**
 * A team-only connection (§8.5): it sees the team space and nothing that belongs to one member
 * (their personal space, calendar, brief, saved links, own clips), and it writes nothing.
 */
export function isTeamOnly(p: Pick<Principal, 'via'>): boolean {
  return p.via?.access === 'team-read'
}

/** Every address that is this member, lowercased. */
export function memberEmails(p: Pick<Principal, 'email' | 'emails'>): readonly string[] {
  return p.emails && p.emails.length > 0 ? p.emails : [p.email.toLowerCase()]
}

/** Whether this address (any case, `Name <address>` or bare) is one of the member's. */
export function isMemberEmail(
  p: Pick<Principal, 'email' | 'emails'>,
  email: string | null | undefined,
): boolean {
  if (!email) return false
  const bracketed = /<([^<>]*)>\s*$/.exec(email)
  const needle = (bracketed?.[1] ?? email).trim().toLowerCase()
  return needle !== '' && memberEmails(p).includes(needle)
}

/** The address to show the member and to write to. */
export function shownEmailOf(p: Pick<Principal, 'email' | 'shownEmail'>): string {
  return p.shownEmail || p.email
}

export interface Authenticator {
  /** Null when the request carries no valid session. Throws `domain_not_allowed` for outsiders. */
  authenticate(req: Request): Promise<Principal | null>
  /**
   * The member with this user id as they are now, or null when they no longer exist. Access
   * tokens are re-checked with it on every use, so a removed member's tokens stop working.
   */
  principalForUser(userId: string): Promise<Principal | null>
  /**
   * A one-time ticket that signs this member in somewhere else (the Mac app's window), for the
   * desktop sign-in hand-off. Absent where sign-in has no such ticket.
   */
  createSignInTicket?(userId: string): Promise<string>
  /**
   * Records every account the sign-in provider already has, so each member keeps their id if the
   * provider's ids ever change (auth/identities.ts). Absent where there is nothing to record.
   */
  recordExistingMembers?(): Promise<void>
}

function splitEmail(email: string): { local: string; domain: string } {
  const at = email.lastIndexOf('@')
  return { local: email.slice(0, at), domain: email.slice(at + 1) }
}

/**
 * Email local part, lowercased; anything outside [a-z0-9-] becomes a single hyphen. With
 * `qualified`, the domain is added (`jo@gmail.com` → `jo-gmail-com`): an invited person outside
 * the allowed domains gets one, so they can never take a member's handle (and personal space).
 */
export function deriveHandle(email: string, opts: { qualified?: boolean } = {}): string {
  const { local, domain } = splitEmail(email)
  return (opts.qualified ? `${local}-${domain}` : local)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** "ada.lovelace@x" → "Ada Lovelace". Used when no real name is known. */
export function nameFromEmail(email: string): string {
  return splitEmail(email)
    .local.split(/[._+-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
}

/** Exact, case-insensitive domain match. Subdomains are not allowed. */
export function isAllowedEmailDomain(email: string, allowedDomains: readonly string[]): boolean {
  if (!email.includes('@')) return false
  // Clerk's test mode verifies any `+clerk_test` address with a fixed code and sends no email, so
  // such an address proves nothing about who owns the mailbox.
  if (/\+clerk_test/i.test(splitEmail(email).local)) return false
  const domain = splitEmail(email).domain.toLowerCase()
  return allowedDomains.some((d) => d.toLowerCase() === domain)
}

/**
 * Why this email may sign in: `member` for an allowed domain, `invited` for an address on the
 * invite list (exact, case-insensitive), null for anyone else.
 */
export function signInAllowance(
  email: string,
  allowedDomains: readonly string[],
  allowedEmails: readonly string[] = [],
): 'member' | 'invited' | null {
  if (isAllowedEmailDomain(email, allowedDomains)) return 'member'
  if (!email.includes('@')) return null
  // The same Clerk test-mode guard as for domains.
  if (/\+clerk_test/i.test(splitEmail(email).local)) return null
  // ASCII only: lowercasing some Unicode letters (the Kelvin sign) yields ASCII look-alikes.
  if (/[^\x20-\x7e]/.test(email)) return null
  const needle = email.trim().toLowerCase()
  return allowedEmails.some((e) => e.trim().toLowerCase() === needle) ? 'invited' : null
}

/** The domain-lock refusal. Its message is shown on the sign-in page, so it says what is allowed. */
export function domainNotAllowed(email: string, allowedDomains: readonly string[]): HotsauceError {
  const domains = allowedDomains.join(' or ')
  return new HotsauceError(
    'domain_not_allowed',
    `${email} is not allowed. Sign in with your ${domains} account.`,
  )
}

export function toPrincipal(
  user: {
    userId: string
    /** The member's home address (see `Principal.email`). */
    email: string
    name: string
    /** The address to show; defaults to `email`. */
    shownEmail?: string
    /** Their other addresses. */
    emails?: readonly string[]
  },
  adminEmails: readonly string[],
  opts: { invited?: boolean } = {},
): Principal {
  const email = user.email.toLowerCase()
  const shownEmail = (user.shownEmail ?? email).toLowerCase()
  const emails = [
    ...new Set([email, shownEmail, ...(user.emails ?? []).map((e) => e.toLowerCase())]),
  ]
  const admins = new Set(adminEmails.map((a) => a.trim().toLowerCase()))
  return {
    userId: user.userId,
    email,
    ...(shownEmail !== email ? { shownEmail } : {}),
    ...(emails.length > 1 ? { emails } : {}),
    name: user.name,
    handle: deriveHandle(email, { qualified: opts.invited === true }),
    isAdmin: emails.some((e) => admins.has(e)),
  }
}
