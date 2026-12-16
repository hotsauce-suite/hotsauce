# Independent review of the December hardening work

## Status

- 2026-12-15: review done. Crypto module, backup encryption, sealed keys and the ECDSA seal hold up
  as claimed. Fixes below; R1–R5 in the first PR, R6–R8 in the second.
- 2026-12-15: R1–R5 shipped (#377, 0.113.0, live at the reference instance). R6–R8 shipped (#378), which also keeps a clip's Via trailer
  when it is saved as a doc, and leaves an About body untouched on a profile-only save.
- Owner decisions (2026-12-15): keep the Mac app's RSA signing certificate until the Developer ID
  move (F9); no paid secret scanning on private repos (F19 done on the public repo); long-lived CI
  tokens stay for now (F18). Low findings go to a follow-up thread.
- 2026-12-16: owner steps done. Master key saved, backup key set and saved (Settings shows the
  last backup encrypted), Cloudflare HSTS 12 months (its longest) + subdomains and minimum TLS 1.2 (F7), and
  Chrome reports TLS 1.3 with X25519MLKEM768 (F8). Live check after deploying a two-year
  worker header: hotsauce.work still sends 12 months, because Cloudflare's zone HSTS setting replaces
  the worker's header. 12 months is what browsers' preload list asks for, so that is final.
- 2026-12-16: the low-severity leftovers are fixed in `docs/PLAN-security-leftovers.md`.

## What the review found that needed code

Crypto and keys:

- Rotation existed in the library but nothing used it: no setting named retired master keys, and
  nothing sealed old data again, so changing `HOTSAUCE_MASTER_KEY` lost every saved key, the Sign
  seal key and the push key.
- A push key sealed by a master key the server no longer had stopped the server from starting.
- Briefcast feed tokens saved before hashing stayed in plain text on the volume.

People (PR #364):

- The per-member limits on Gmail sync and People questions only checked, never counted, so they
  never limited anything.
- A save's own commit message (`PUT /file`, MCP `write_file`) could carry trailer lines such as
  `Hotsauce-Label:` or `Hotsauce-Via:`, making a named version or hiding which tool made a change.
- Saving an About page rewrote frontmatter a person wrote by hand (comments, quoting, layout), and
  invalid YAML silently lost every custom key.

## Requirements

- R1. `HOTSAUCE_PREVIOUS_MASTER_KEYS` (comma-separated) names retired master keys; every sealed store
  (org secrets, Sign seal key, push key, Briefcast feeds) accepts them.
- R2. At startup everything sealed by a retired key, by the generated `org/master.key`, or not
  sealed at all is sealed again under the current key, so the retired key can be dropped after one
  restart. No key is made that the install didn't have; a key nothing opens is reported and left
  as it is.
- R3. Plain-text Briefcast feed tokens are replaced by a hash and a sealed copy at startup; the
  feed link keeps working.
- R4. A push key that can't be opened turns push off with a log line instead of stopping the server.
- R5. `docs/self-host.md` explains the master key, the backup key and how to rotate either, and
  warns that losing them makes backups or saved keys unreadable.
- R6. Gmail sync and People questions are limited per member (6 and 20 a minute): the call after the
  limit is refused with `rate_limited`.
- R7. A custom commit message keeps only its first line, so it can't add trailers; reading the
  "via" label reads the trailer the server wrote.
- R8. Saving an About page changes only the keys Hotsauce owns in the frontmatter and keeps the rest
  of the YAML text byte for byte; invalid YAML is refused, not dropped.

## Tests

R1–R4: `apps/server/src/state/reseal.test.ts`. R6–R8: `apps/server/test/integration/people.test.ts` (limits, hand-written frontmatter, profile-only
save) and `apps/server/src/git/message.test.ts` (one-line messages, Via in the last paragraph);
clip Via: `apps/server/test/integration/clips.test.ts`.
