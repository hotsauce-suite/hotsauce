# Audits

Learnings from the second audit (`docs/PLAN-audit-2.md`, Nov 2026).

- **Ask reviewers for "steps, then what is lost or exposed".** Two read-only reviewers with that
  one instruction returned nineteen findings with file lines and no style notes. Tell them which
  attackers to play (a visitor, a link holder, a member, a web page, an AI tool holding a token,
  someone at the laptop after sign-out) and to drop anything they can't trace end to end.
- **Have them run it.** The findings that held up best came with a throwaway script against
  `app.request` or a store class. Give reviewers a scratch folder outside the repository.
- **Frontmatter a member can type is input, not state.** `share:` was treated as the server's own
  record, yet any save could write it. Any key that grants something (a link, an owner, a role)
  needs a rule for who may write it, enforced where text enters (`saveFile`, conflict resolve),
  as restore already did.
- **Guard the place every write passes, on the final text.** The first fix patched the two
  entry points that take a whole file. An independent reviewer then planted a link five more
  ways: the header on one line, the key through a YAML alias, a `.txt` renamed to `.md`, two
  saves whose merge made the key, and a `.md` uploaded as an asset. The rule now lives in
  `GitStore` (`guardMarkdown`), runs after the merge, refuses instead of repairing, and one
  writer is `trusted`. Review the fix as hard as the code it fixes.
- **A test that pins the old behavior is part of the change.** `index.test.ts` asserted that a
  newer database is refused. Grep the tests for the message you are removing before you push.
- **An AI tool is a different attacker from its member.** It acts with the member's rights on
  instructions from whatever it last read: a public form answer, a saved page, a meeting invite.
  Review each tool for what one call could publish or send out, not only for what it can reach.
- **A rollback runs old code on new data.** The updater's rollback was tested with a fake Fly and
  never against a database the new release had already migrated. Stores that hold real data
  must open a newer schema and never lower its version; the search index is made again for the
  older release instead, so it never holds rows two releases wrote differently (CONTRIBUTING
  rule 7). Test both by raising the version by hand.
- **A changed contract breaks scripted callers.** Requiring `base_blob_oid` to replace a file
  broke the assistant tests that scripted a blind `write_file`. The in-app assistant uses the
  same tools, so run its tests after any connector change.
- **Check main is green before you start.** A date bug turned the booking test red at midnight
  UTC on a Monday, mid-audit. A baseline run at the start tells you which red is yours.

Learnings from the review of the December hardening work (`docs/PLAN-crypto-review.md`).

- **A capability in a library isn't a feature until something calls it.** Key rotation had good
  unit tests (`previousMasterKeys`, `reSealSecrets()`), yet no setting fed it and nothing ran it,
  so rotating the master key in production would have lost every saved key. When reviewing, grep
  for the production callers of each claimed capability, not its tests.
- **"Allows" is not "takes".** A rate limiter whose check doesn't record a hit limits nothing, and
  a test that only calls once can't tell. Test the call after the limit.
- **Sealing data with a key that lives only in a host secret moves the backup risk.** Before the
  hardening a backup alone could rebuild everything; now restoring needs the master key too. Any
  change that encrypts at rest needs a line in the operator docs about keeping the key.
- **Fail closed, but not at startup for optional features.** An unopenable push key stopped the
  whole server; turning push off with a log line keeps everything else running.
- **A sync that swallows errors can't confirm anything.** The rotation's "old key can go" message
  first trusted `StateMirror.sync()`, which logged failed uploads and resolved anyway. Anything
  that tells an operator it's safe to delete a key must check the copy actually landed.
- **Flattening a message to one line breaks callers that packed a trailer into it.** Clips built
  `subject + Via` and passed it as the custom message; pass Via separately. Grep every caller
  before narrowing an input.
- **A cloud sandbox can't test TLS.** Its egress proxy terminates TLS (the peer certificate is the
  proxy's), so handshake checks such as post-quantum key exchange must run in a real browser.

Learnings from the December review's leftovers (`docs/PLAN-security-leftovers.md`, Dec 2026).

- **A rule enforced only where the choice is saved doesn't cover choices already saved.** The
  first fix for "All meetings" on a teammate's calendar filtered the save and hid the menu, so a
  choice made before the release kept importing the colleague's calendar, and nobody could see or
  undo it. Put the rule where the data is used (the sync), not only where it's written.
- **Tag errors by whether they cost money.** Research treated every failure the same, so a failed
  paid search ran again on every visit while an outage looked like "allowance used up". Typed
  errors (busy, allowance, unavailable before an answer, failed after one) made each case honest.
- **Date-only notes need the member's day, and a fallback for zones the server lacks.** Browsers
  can report zones like `Etc/Unknown` that Node's ICU rejects; refusing them broke the whole view.
  Use the zone when the server knows it, else the old tolerant rule.
- **Editing a help page means running `node scripts/update-help-keywords.mjs`.** The site test
  fails otherwise.
- A test that pins one clock but reads through a service with its own real clock passes until the real date drifts past a window. The check-ins brief test went red exactly 30 days after its pinned Monday. When a test pins time, pass the same clock to every service it reads through.
- Cloudflare's zone HSTS setting replaces a Worker's own Strict-Transport-Security header; the Worker doesn't win. Check the live header (and `x-site-version`) after the deploy before claiming a header change shipped.

## Fixing what a junk-code audit found (2026-12-26)

- **Recheck every audit finding against today's main before fixing it.** One of the four "serious"
  bugs (Notes sign-out leak) had already been fixed by another thread between the audit and the fix.
- **"Which client address do I trust?" depends on where the server runs.** The first fix trusted the
  last `X-Forwarded-For` entry everywhere; the reviewer pointed out a self-hosted server with no
  proxy would still take a forged header. The rule that held: Cloudflare's header on Cloudflare,
  Fly's on Fly, and on self-host the socket address unless that address is private (then the proxy's
  last forwarded entry). `getConnInfo` from `@hono/node-server/conninfo` gives the socket address.
- **A Mac fix that defers an action needs a matching "now do it" hook.** Skipping a workspace switch
  during a recording stopped the cut-off, but nothing applied the switch afterwards. Check "when
  does the deferred thing happen?" for every guard you add. And "the recording stopped" is not
  "the meeting is saved": the web page releases the mic before it saves, so switching the page then
  could cut off the save. The Mac app now opens the new workspace the next time the window is shown.
- **The full `pnpm test` doesn't fit a 10-minute container run.** Run the affected files locally and
  let CI run the whole suite.
- **A batch of small fixes still needs its own independent review.** The reviewer found the Mac
  app's own slow-mic tip and five help-page lines pointing at a settings page that no longer exists,
  next to the one line the fix changed. When a fix renames a setting in copy, grep the whole repo
  (web, Mac Swift, `site/public/help`) for the old name.
- **"Couldn't load" and "isn't there" are different answers.** Version history treated every failed
  load as no changes; the first fix treated every failure as a connection error, including a 404 for
  a file that didn't exist in that version. Branch on the status.
