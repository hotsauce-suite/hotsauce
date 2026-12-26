# Sign-in and member ids

- Clerk user ids are per application. Moving from a development instance to production gives every person a new id. Never key new data by an id you don't own without a way to re-link it.
- A dozen stores and each browser's offline drafts were keyed by the Clerk id. Rewriting them all was the first plan; one alias record in front of `Principal.userId` replaced it and needs no migration, no downtime and no rollback step. Look for the one place an id enters the system before planning to rewrite everywhere it went.
- "This user doesn't exist" from the sign-in provider meant "revoke their devices". After a move that is true of everyone for a while. Keep "gone" and "not here yet" apart: refuse with a retryable error for the second.
- The record must exist before the move. Ship it, let it start once on the old instance, and read the `sign-in: N members on record` log line before changing keys.
- Many stores already keep the member's email beside the id (clips, devices, usage, briefings). That is a fallback map if a record is ever lost.
- `fast-check` is not installed in this repository; a small seeded loop gives the same kind of test without touching `package.json`.
- Matching people by email is an account-takeover surface. The review found three ways in: an address a member left, an unverified first account, and a deleted account made again (which would have revived its old tokens). Match only verified addresses, move every link on a change of address, and never match inside the same instance.
- Naming the instance by a hash of the secret key means a rotated key looks like a new instance. Heal the link when the same account id is seen again.
- The quickest proof after a real move is a credential made before it: a connected AI tool that still lists the member's own clips as theirs shows the id carried over, with no server access needed.
- Reading the server's data over SSH to cross-check ids can be refused by the operator's own safety rules. Put the check in the product's log line instead, so a move never depends on shell access.

## Moving an instance to a new address

- Clerk's "Change domain" signs everyone out the moment you confirm it, and the old publishable key stops working. Have the DNS records, the new key and the deploy queued first, so the gap is minutes.
- A Clerk publishable key is `pk_live_` plus base64 of `<frontend api host>$`. You can compute the new one before Clerk shows it, and check a deploy used the right one from `/api/health`.
- "Primary" vs "secondary" in Clerk's change-domain dialog decides the Frontend API host: primary puts it on `clerk.<apex>`, secondary on `clerk.<subdomain>`. When the apex already runs another Clerk app, only secondary works.
- Do every step that changes nothing for users first (DNS, certificate, OAuth redirect, Turnstile, allowed email domains). Then the risky switch is one dialog, one key and one deploy.
- A domain's DNS can sit in a different account from everything else. Find out which account owns the zone before planning steps that need it.


## A member with more than one address

- A Workspace rename changes everyone's address, but Clerk keeps the old one as the main address. Google's external account has the new address first, so that is the address to show.
- Dozens of stores file things by `principal.email`. Changing what that field holds would have emptied personal spaces, pins and settings. Keep the stored key stable (the home address) and add a shown address and a list of addresses beside it.
- Grep for `principal.email` compared with `===`, `!==` or `toLowerCase()`, and for `const me = principal.email`: those are the "is this them?" checks. Assignment and storage uses can stay.
- Calendar attendees come from Google, so after a rename they carry the new address while everything Hotsauce wrote carries the old one. Meetings, briefings and prep all needed the list of addresses.
- Integration tests can swap the authenticator: `createApp({ ...services, auth })` with a small fake that returns principals with several addresses.

## Staying signed in

- "Sign out on any 401" turns every transient token problem into a lost session. Clerk's
  `signOut()` ends the session server-side, so the cookie is gone too and the next launch shows
  the sign-in page. Retry once with `getToken({ skipCache: true })` and sign out only when a fresh
  token is refused.
- A desktop shell that keeps its web view alive while hidden hits this far more than a browser
  tab: after sleep every poller fires at once with whatever token is cached.
- "They have to sign in every time" reads like lost cookies. Check what calls `signOut()` before
  the web view's data store: the store was persistent all along.

## Mac app: Apple's sign-in window instead of the browser (2026-12-14)

- **Google blocks OAuth in an app's web view, not in `ASWebAuthenticationSession`.** The Safari
  user agent trick in the suite window isn't enough on its own; the allowed way to keep sign-in
  inside the app is Apple's sign-in window. The existing `/desktop/connect` → `hearth://` ticket
  flow works in it unchanged: only how the app opens the URL and receives the callback changed.
- **The callback no longer goes through macOS.** The session hands `hearth://auth/callback` straight
  back, so the old residual risk (another app registering `hearth://`) is gone for this path. Still
  check the state and time on it: the page in the window can be any page.
- **Tell the page what the app can do with a bridge's presence.** A new script handler name
  (`hotsauceSignInSheet`) lets the web page show the new wording only to apps that have the window,
  while older apps keep "Sign in with your browser". Cheaper than comparing versions.
- **No Swift toolchain in the cloud container.** Swift tests run only on the PR's `Mac app` check
  (macos-latest); write the logic in `DictateCore` so it is tested there.
- **Clerk can keep a renamed Google account's old address on the linked account.** After a Workspace rename and switching the main address by hand, Clerk's external account still held the old address, so "show what Google has" showed the old one. Don't trust either address alone: show whichever verified address isn't the member's home.
- **Every in-memory list cache needs a sign-out hook, and nothing enforces it.** Tasks was wired
  into `useSignOut` (AppRail) but Notes, recipes and meeting folders were not, so the next member
  on the same page saw the last member's lists. `test/setup.ts` resets every module cache between
  tests, which makes the leak invisible to tests unless one signs out and re-renders inside a
  single test. When adding a module-level cache of member data, add its forget call to
  `useSignOut` in the same PR, and test it with the next member's load failing.
