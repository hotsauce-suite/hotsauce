// Which member an address belongs to, for comparing two addresses that may not be the person
// asking (docs/PLAN-member-addresses.md). A member can have more than one address: the one their
// things are filed under (their home) and the ones their sign-in lists now, such as after a
// Workspace rename. To ask "is this address the person signed in?", use `isMemberEmail` on the
// principal instead.
//
// The book is filled from the sign-in record (auth/identities.ts) when the server starts. Until
// then, and in tests that don't set it, two addresses are the same member only when they are the
// same address.

type Lookup = (email: string) => string | null

let homeOf: Lookup = () => null

/** Points the book at the sign-in record. Called once at startup; tests may set their own. */
export function useAddressBook(lookup: Lookup | null): void {
  homeOf = lookup ?? (() => null)
}

function bare(email: string): string {
  const bracketed = /<([^<>]*)>\s*$/.exec(email)
  return (bracketed?.[1] ?? email).trim().toLowerCase()
}

/**
 * The address a member's things are filed under, for any of their addresses; an address that is
 * nobody's comes back as itself, lowercased. Accepts `Name <address>`.
 */
export function homeEmail(email: string): string {
  const clean = bare(email)
  return homeOf(clean) ?? clean
}

/** Whether two addresses (any case, `Name <address>` or bare) are the same member. */
export function sameMemberEmail(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false
  const x = bare(a)
  const y = bare(b)
  if (x === '' || y === '') return false
  return x === y || homeEmail(x) === homeEmail(y)
}
