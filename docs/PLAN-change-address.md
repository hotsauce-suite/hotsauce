# Change address

## Status
Done (2026-12-12): server, Settings page, help and guides shipped in one PR; independent review
fixed (one watcher, dry run before arming, no switch-now before Clerk moves, escape hatch
`HOTSAUCE_IGNORE_ADDRESS_MOVE`, 302 forwards). Not automated: Clerk's own Change domain, DNS and the
host's certificate stay manual steps the page checks. Recommendations put to the product owner; built on them while waiting:
the page may override the host's address, old addresses and Clerk key (Q1); Hotsauce works out the
new Clerk key (Q2); backups keep one folder for good (Q3); a new email domain is offered, unticked
(Q4); old addresses forward until an admin removes them (Q5); no command-line tool (Q6).

## What
Moving an instance to a new address (say `office.acme.com` to `hotsauce.acme.org`) used to mean
editing the host's environment, rebuilding with a new Clerk key, and finding by trial and error the
Google, Turnstile, DNS and certificate steps. Now an admin opens **Settings → Organization →
Workspace → Address**, types the new address, and sees a live checklist. Each line is green or says
exactly what to do, with a copy button. One **Switch** button then moves the instance: the new
address, the old one kept forwarding, the new Clerk key, a restart. No redeploy and no Terminal.
The Mac app already follows a move (its `followMove`), and the old address keeps answering the API
(`legacyHosts.ts`), so installed apps and extensions carry on.

## Requirements
- **R1** `POST /api/admin/org/address/check {url}` (admins) returns the checklist for a proposed
  address: `address` (a valid https address, not the current one), `reaches` (the address answers
  and is this same server, proved by `/api/org/address-probe`'s instance id), `clerk` (Clerk's
  sign-in service answers at the new address and says its home is there), `google` (the redirect
  address to add, manual), `turnstile` (only when Turnstile is on, manual), `signin` (whether the
  new address's email domain may sign in; informational), and `after` (the manual follow-ups:
  uptime monitors, bookmarks). Each line has a state (`ok`, `todo`, `fail`, `manual`), a title, a
  plain-words detail and an optional value to copy. Tests: `org/address.test.ts`, `org.test.ts`.
- **R2** `GET /api/org/address-probe` (public) returns `{ id }`: a stable id for this instance
  derived from its master key, revealing nothing about it. Tests: `org.test.ts`.
- **R3** Hotsauce works out the new Clerk publishable key: a production key is
  `pk_live_` + base64(`<frontend host>$`); when the current key's frontend host is `clerk.<current
  address host>`, the new one is `clerk.<new host>`. A development key (`pk_test_`) stays as it is.
  Any other key can't be predicted, and the page asks for it to be pasted. A pasted key always
  wins. Tests: `org/address.test.ts`.
- **R4** `POST /api/admin/org/address/move {url, clerkPublishableKey?, allowEmailDomain?}` refuses
  unless `address` and `reaches` pass, saves the move (new address, the old host added to the old
  addresses, the key, when) and restarts. With `allowEmailDomain` the new domain joins the saved
  sign-in domains (refused with a clear message when the environment sets them). A move the server
  couldn't start with is undone, as other saves are. Tests: `org.test.ts`.
- **R5** A saved move wins over the environment for exactly three values: `PUBLIC_URL`,
  `LEGACY_HOSTS` (the union of both lists, minus the new host) and `CLERK_PUBLISHABLE_KEY`. Every
  other setting keeps "the environment always wins". Tests: `org/address.test.ts`, `org.test.ts`.
- **R6** `DELETE /api/admin/org/address/old/:host` stops an old address forwarding (after a
  restart). Old addresses set in the environment show as set by the host and can't be removed
  here. Tests: `org.test.ts`.
- **R7** The admin org state reports `address`: the current address, old addresses (each saying
  whether the host or Settings set it), whether a move overrides the environment, and the current
  Clerk key's kind. Tests: `org.test.ts`.
- **R8** Backups keep the folder they started with: the folder name is fixed on the volume
  (`org/backup-folder`) the first time it's needed, so a move doesn't start a new folder.
  `BACKUP_FOLDER` in the environment wins. Tests: `backup` unit test.
- **R9** The web app prefers the server's Clerk key to one baked into the build, so a new key
  takes effect at restart. Tests: covered by the e2e sign-in path; reasoning in the code comment.
- **R10** Settings → Organization → Workspace shows an **Address** section: the current address
  and old addresses (with Remove), a "Change address" field with **Check**, the checklist with
  copy buttons and Check again, the Clerk key (worked out, or a box to paste), the email-domain tick
  box, and **Switch to the new address**, enabled once the must-pass lines pass. After the restart
  the page goes to the same page on the new address (the Mac app follows it there). Tests:
  `AddressSection.test.tsx`.
- **R11** Help: a help-center page (`site/public/help/change-address.html`), a section in
  `docs/self-host.md` and `site/public/install.md`, and the UI guide (`docs/ui-guide/settings.md`).
  Tests: the help-center and UI-guide checks in CI.

## Out of scope
Changing DNS, certificates, Clerk, Google or Turnstile for the admin (they're in other accounts;
the page links to each and checks the result). A command-line tool (Q6).
