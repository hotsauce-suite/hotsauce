import type { Principal } from '../api/types'

// A member can have more than one address (docs/PLAN-member-addresses.md): `email` is the one
// their things are filed under, `shownEmail` the newest one their sign-in confirms, and `emails`
// all of them. Show `shownEmail`; ask "is this me?" against all of them.

type Who = Pick<Principal, 'email' | 'emails' | 'shownEmail'>

/** Every address that is this member, lowercased. */
export function myEmails(p: Who | null | undefined): readonly string[] {
  if (!p) return []
  return p.emails && p.emails.length > 0 ? p.emails : [p.email.toLowerCase()]
}

/** Whether this address (any case, `Name <address>` or bare) is one of the member's. */
export function isMyEmail(p: Who | null | undefined, email: string | null | undefined): boolean {
  if (!p || !email) return false
  const bracketed = /<([^<>]*)>\s*$/.exec(email)
  const needle = (bracketed?.[1] ?? email).trim().toLowerCase()
  return needle !== '' && myEmails(p).includes(needle)
}

/** The address to show the member. */
export function shownEmail(p: Who | null | undefined): string | undefined {
  return p ? p.shownEmail || p.email : undefined
}

/** Whether `email` is among `mine` (a member's addresses, or one address), ignoring case. */
export function amongEmails(
  mine: string | readonly string[] | null | undefined,
  email: string | null | undefined,
): boolean {
  if (!mine || !email) return false
  const list = typeof mine === 'string' ? [mine] : mine
  const needle = email.trim().toLowerCase()
  return list.some((e) => e.toLowerCase() === needle)
}
