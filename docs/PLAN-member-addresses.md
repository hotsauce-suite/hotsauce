# Plan: a member is every one of their addresses

## Status

Built on branch `claude/project-thread-mnrtbx`. Every requirement maps to a test named by its number in `apps/server/src/auth/addresses.test.ts`, `apps/server/src/meetings/member-addresses.test.ts`, `apps/server/test/integration/member-addresses.test.ts`, `apps/web/src/lib/myEmails.test.ts` and `apps/web/src/routes/Desktop.test.tsx`. Not built: a screen that lists a member's addresses, and moving a member's existing records to a new home address.

## Why

A Google Workspace can be renamed (`old.test` to `new.test`). Everyone's address changes, Google gives the new one at sign-in, and Clerk keeps the same user with the old address still the main one. Hotsauce showed the old address, and matched people by one address. Worse, many stores file a member's things by email: their personal space's owner, pins, recents, stars, the tour, themes, places, Ask history, Dictate settings, clips. Switching the shown address, or the main address in Clerk, would have emptied all of those and blocked the personal space.

## Decisions

- Each member has a home address: the first address Hotsauce knew them by. `Principal.email` is the home address and never changes, so nothing filed under it moves. The sign-in record (`auth/identities.ts`) keeps it per member, next to their ids. Members recorded before this get their address at the time as home, when the server starts.
- `Principal.shownEmail` is the address to show and write to: their newer verified address over their home: the main one if it isn't their home, else the one Google has, else the main one.
- `Principal.emails` is every address that is them: the home address and every verified address on their account that could sign in here (an allowed domain or the invite list). Unverified addresses and addresses outside the lock never count.
- "Is this address the person asking?" is `isMemberEmail(principal, email)` on the server and `isMyEmail` in the web app. "Are these two addresses the same member?" is `sameMemberEmail(a, b)` (`auth/addresses.ts`), backed by the sign-in record's list of each member's addresses.
- New records that show or mail the address (e-sign senders and signers) use the shown address. Records Hotsauce files by member (commits, created_by of notes, links, tasks, forms, tables) keep the home address, as before.
- Who may sign in is unchanged: it still goes by the account's main address.

## Requirements

- A1: A member's home address stays the same when their account's main address changes, and when the old address is removed from the account. Their member id and handle stay too.
- A2: A member recorded before this change gets their address at that time as home, kept on the volume, even if the main address is switched before their next sign-in.
- A3: The shown address is the verified, allowed address that isn't their home, the main one before Google's; otherwise the main one. (Changed 2026-12-16: Google kept the old address on the linked account after Haven switched the main address, so Google's could not come first.)
- A4: Every verified, allowed address on the account is theirs; unverified and outside addresses are not. Admin by any of them. A principal with one address is exactly as before.
- A5: After a change of address the member keeps their personal space and settings.
- A6: Every feature counts any of their addresses as them: e-sign (waiting on them, signing, sending what they made), booking links (refusing their own address), For you and @mentions, Needs you, Who's waiting, tasks (assigning, mine), meetings and calendars (attended, focus blocks, shared calendars, prep), briefings, year in review, and the "mine" checks in Links, Notes, Files, Check-ins and Today.
- A7: Any of a member's addresses is the same member to everyone else (mentions, assignments, pushes), and to nobody else.
- A8: The web app and the Mac app (its sign-in page, account menu, Settings, phone and AI-tool connect pages) show the new address, and treat any of the member's addresses as them.
- A9: An address belongs to the newest member to list it, even when the one before never signs in again. A home address is never taken: an account that verifies another member's home doesn't get it, and a new account whose address is the home of a member who has moved off it is refused ("ask an admin") rather than handed that member's things. This replaces the old rule that a left address was free for someone new.

## After it ships

Each member's main address in Clerk can be switched to the new one, once each member has signed in on this version at least once or the server has started on it (that records their home). Nothing in Hotsauce moves when it is. Keep the old address on the account while mail to it still arrives.

Keep the old domain in `ALLOWED_EMAIL_DOMAINS` until every member's main address is on the new one: who may sign in still goes by the main address, and an account whose main address isn't allowed is removed.
