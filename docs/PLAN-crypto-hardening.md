# Plan: crypto hardening

## Status

- 2026-11-30: Phase 1 (audit, read-only) done. Findings below. Phase 2 (owner decisions) asked
  in the thread; nothing is changed yet. Instance-specific findings (secret names, host settings)
  live in the operator's private ops repo, not here.
- Next: Phase 3 slice 1, the `crypto` module (lands alone), once the decisions are in.

## Why

RSA is treated as deprecated from now on (unconfirmed reports of 2048-bit RSA being broken, and
quantum risk long-term). Elliptic curves (Ed25519, X25519, P-256) are the current standard but are
also quantum-vulnerable, so the real goals are: no RSA anywhere we control it, strong symmetric
encryption everywhere, and crypto agility: one module where algorithms change. No home-made crypto:
only `node:crypto`, WebCrypto, libsodium or `@noble/*`.

## Target standards

| Area | Standard |
|---|---|
| Signatures, tokens | Ed25519 or ES256. No RS256/PS256. HS256 only for internal tokens with a 256-bit random key. |
| JWT verification | Pin the expected algorithm. Reject `none` and any algorithm we don't issue. |
| TLS | 1.3 preferred, 1.2 minimum. HSTS with preload. Post-quantum hybrid (X25519MLKEM768) where the host offers it. |
| Data at rest (app level) | AES-256-GCM or XChaCha20-Poly1305, a fresh nonce per message, a key ID stored with each ciphertext. |
| Hashing | SHA-256, SHA-512 or BLAKE3 for anything security-related. Webhooks: HMAC-SHA256, constant-time compare. |
| Passwords | argon2id (Hotsauce stores none today). |
| Randomness | CSPRNG only (`randomBytes`, `getRandomValues`). Never `Math.random` for tokens, IDs that act as secrets, or codes. |
| SSH, commit signing | Ed25519, ideally hardware-backed (`ed25519-sk`). |

## Findings

Risk is about what an attacker gains, not how loud the finding sounds. "Agent" means a code change
in this repo; "Owner" means a dashboard or account step only the operator can do.

| # | Location | Current | Target | Risk | Fix | Owner |
|---|---|---|---|---|---|---|
| F1 | Nightly backups (`apps/server/src/backup/`) | `.tar.gz` of the whole data dir, no app-level encryption. Holds every document, meeting transcript, the Sign seal private key, web push keys and the sealed org secrets. Relies on the object store's own at-rest encryption. | Encrypt each backup with AES-256-GCM (chunked, key ID in the header) under a backup key that is never stored in the bucket. | High | Slice 3 | Agent; owner adds the backup key secret |
| F2 | Org secrets (`apps/server/src/org/store.ts`) | AES-256-GCM, fresh 96-bit IV per secret (good). Key = one SHA-256 of `HOTSAUCE_MASTER_KEY`, no KDF, no key ID; opening tries each known key in turn. | HKDF-SHA256 from a 256-bit random master key, versioned envelope with key ID, rotation by re-sealing. | Med | Slice 2 | Agent |
| F3 | Instances without `HOTSAUCE_MASTER_KEY` | The generated `org/master.key` sits on the same volume, and so in the same backup, as `secrets.json`: a backup reader can open every saved secret. | Require the env key in production, or make F1 cover it. | High where unset | Slice 2 + check | Agent; owner checks the env |
| F4 | Sign seal (`packages/sign/src/engine.ts`, `apps/server/src/state/seal-key.ts`) | Self-signed RSA-2048 key, PEM in plaintext on the data volume (0600), in the state mirror and in backups. CMS built with `node-forge`, which has no ECDSA. | ECDSA P-256 seal (PAdES allows it; Acrobat validates it) via a CMS library with EC support; the private key sealed by the crypto module. Old PDFs keep validating: each carries its own certificate. | Med | Slice 4 | Agent |
| F5 | Sign-in tokens (`apps/server/src/auth/clerk.ts`) | Clerk session JWTs are RS256 (checked: the instance's JWKS publishes one RSA key, `alg: RS256`). `@clerk/backend` accepts only RS256/384/512, so `none` and HS-confusion are rejected; `authorizedParties` is set; session tokens live about 60 s. Not changeable on Clerk's side. | Accept, mitigated by the short lifetime and pinned parties. Revisit if Clerk ships ES256/EdDSA. | Med (provider) | Decision | Owner |
| F6 | Self-hosted server responses | No `Strict-Transport-Security` header from the app (a Fly-hosted instance sends none). | Send `max-age=63072000; includeSubDomains` on HTTPS `PUBLIC_URL`s; `preload` only by owner choice (it binds the whole domain). | Med | Slice 2 | Agent |
| F7 | hotsauce.work, demo site (Cloudflare) | HSTS `max-age=31536000`, no `includeSubDomains`, no `preload`. | 2 years, `includeSubDomains`, `preload`; minimum TLS 1.2 in the zone. | Low | Dashboard | Owner |
| F8 | TLS on hosts (checked with SSL Labs, 2026-11-30) | Fly edge: TLS 1.2 + 1.3, AEAD suites only, ECDSA P-256 certificate (Let's Encrypt EC chain). Groups seen: X25519, P-256, P-384. Post-quantum hybrid not seen; SSL Labs may not probe it, so a direct X25519MLKEM768 handshake test is still owed. Cloudflare hosts: same test owed (Cloudflare documents ML-KEM hybrid on by default). | X25519MLKEM768 offered. | Low | Check | Agent (needs a machine with OpenSSL 3.5) |
| F9 | Mac app signing (`apps/dictate-mac/scripts/create-release-signing.sh`) | Self-signed RSA-2048 code-signing certificate. Self-update pins the running app's designated requirement, so a new certificate makes every installed app refuse the update. | ECDSA P-256 certificate, with a bridge release that accepts both, or a one-time manual reinstall. | Low-Med | Decision | Owner + Agent |
| F10 | Android upload key (`apps/android/scripts/create-upload-key.sh`) | RSA-2048, 30-year self-signed. Google holds the real app signing key; an upload key can be reset through Play support. | EC P-256 if Play accepts it; otherwise accept (resettable). | Low | Later | Agent |
| F11 | Play upload script (`apps/android/scripts/play-upload.mjs`) | Service-account JWT signed RS256: Google's OAuth design. | Accept. Workload identity federation would remove the key file. | Low | Accept | Owner |
| F12 | GitHub App private keys | RSA by GitHub's design. | Accept; minimal permissions, yearly rotation. | Low | Accept | Owner |
| F13 | No single crypto module | About 25 call sites use `node:crypto` directly (tokens, HMACs, hashes, ciphers). | One module (`sign`, `verify`, `encrypt`, `decrypt`, `hash`, `hmac`, `random`, `safeEqual`) every caller uses; a lint rule bans `node:crypto` elsewhere. | Med (agility) | Slice 1 | Agent |
| F14 | Briefcast feed tokens (`apps/server/src/briefcast/store.ts`) | 192-bit random, stored as-is, constant-time compare. | Store a SHA-256 of the token, like API and device tokens. | Low | Slice 5 | Agent |
| F15 | Chat bot webhook (`apps/server/src/chat/claude.ts`) | Shared secret, constant-time compare (not an HMAC of the body). | HMAC-SHA256 of the body with a timestamp, when the chat side can send one. | Low | Later | Agent |
| F16 | SHA-1 (`meetings/enhance/note.ts`, `tasks/todoist.ts`, test fixtures) | Git blob IDs (git's own format) and an import de-duplication key. Not security uses. | Keep git's; move the import key to SHA-256 when touched. | Low | Note | Agent |
| F17 | `Math.random` (`apps/web` drafts, forms question IDs, eggs, mocks, tour script) | UI-only IDs; none is a secret or a token. | Keep; the lint rule in F13 flags new uses near tokens. | Low | Note | Agent |
| F18 | CI secrets | Long-lived tokens: Fly API, two Cloudflare API tokens, a feedback-board PAT, Anthropic key, Mac and Android signing material. No OIDC. Release robot deploy key is Ed25519. No `dependabot.yml`. | Scoped, expiring Fly deploy token; narrowest Cloudflare token scopes; fine-grained PAT with expiry; Dependabot for npm and Actions. | Med | Slice 6 | Agent + Owner |
| F19 | Secret scan of full git history (gitleaks 8.28, both repos) | 13 hits, all test fixtures shaped like keys or Clerk publishable keys (public by design). No real secrets found. | Turn on GitHub secret scanning and push protection. | Low | Settings | Owner |

Already good, no change: GitHub/Forgejo push webhooks (HMAC-SHA256, constant time); signed media
URLs for Files and Clips (HMAC-SHA256, 256-bit random key, expiry); API, device, OAuth and signing
link tokens (256-bit CSPRNG, stored as SHA-256 hashes; PKCE S256); web push VAPID keys (ES256);
Android token vault (Android Keystore, AES-GCM); Mac app connection token (0600 file, documented
trade-off); setup token compare (constant time).

## Providers

| Provider | Used for | Tokens and signing | TLS | At rest | Rotation | Post-quantum |
|---|---|---|---|---|---|---|
| Clerk | Sign-in | Session JWT RS256, fixed; webhooks via Svix (HMAC-SHA256), unused here | Cloudflare edge | Provider-managed | Secret key rotatable in dashboard | None published |
| Fly.io | App hosting, volume | API tokens are macaroons (HMAC-based); org or deploy-scoped tokens with expiry | Fly edge, see F8 | Volumes encrypted (provider-managed keys) | `fly tokens` | None published |
| Cloudflare | DNS, sites, Workers/Containers, R2, Turnstile | API tokens (scoped); Turnstile secret | 1.2/1.3, ML-KEM hybrid documented | R2: AES-256 at rest | Tokens rollable | Hybrid key exchange at the edge |
| Google | Sign-in (through Clerk), Calendar, Play | OAuth/OIDC RS256 (Google's) | Google front end, hybrid PQ in Chrome-to-Google | Provider | Service-account keys rotatable | Google ships hybrid KEX |
| Resend | Sign emails | API key; webhooks via Svix HMAC-SHA256 (unused) | TLS | Provider | Key rotatable | None published |
| Anthropic, Deepgram | AI, speech | Bearer API keys over TLS | TLS | Provider | Keys rotatable | None published |
| GitHub | Code, CI, releases | Apps: RSA private keys (F12); deploy keys; PATs | TLS | Provider | Yes | None published |
| Apple | Mac app (self-signed today, not Developer ID) | F9 | n/a | n/a | n/a | n/a |
| Chrome Web Store | Extension | Store signs CRX (RSA, Google's) | n/a | n/a | n/a | n/a |

Not used by Hotsauce: Vercel, Neon, Shopify, Stripe.

## Sensitive data

| Data | Where | Encrypted at rest | Kept |
|---|---|---|---|
| Documents, notes, tasks, boards, tables, people records | Git repos on the data volume | Host disk encryption only | Forever in git history, even after delete (trash restores) |
| Meeting notes and transcripts | Git repos | Host disk only | Forever in history |
| Meeting audio (when kept), Clips video, uploaded Files | Object store (R2/S3) or local volume | Provider at rest | Until deleted; Files can expire |
| Sign envelopes, sealed PDFs, audit certificates | Git + Files | Host / provider | Forever (legal record) |
| Saved signatures and initials (PNG) | Member's personal space (git) | Host disk only | Until the member removes them; stay in git history |
| Form answers, booking requests | Git repos | Host disk only | Forever in history |
| Org secrets (provider API keys) | `org/secrets.json` | AES-256-GCM (F2) | Until replaced |
| Sign seal private key, web push keys | `sign/seal.json`, `push/vapid.json` | None at app level (F4) | Forever |
| Search index | SQLite on the volume | Host disk only | Rebuildable |
| Backups | Object store `backups/` | Provider at rest only (F1) | 14 daily + 8 weekly |
| Member profile (name, email, photo) | Clerk; email in git commits | Provider | Clerk account lifetime |

## Phase 3 slices (draft, after decisions)

1. `crypto` module with property tests (fast-check): round-trips, unique nonces, tampering rejected,
   wrong-algorithm tokens rejected, key IDs, rotation. Lint rule: `node:crypto` only inside it.
   Lands alone.
2. Org secrets onto the module (versioned envelope, key IDs, old format still opens); HSTS header.
3. Encrypted backups (F1), restore reads both old and new.
4. Sign seal to ECDSA P-256 (F4), key sealed at rest.
5. Remaining callers (tokens, HMACs, hashes) onto the module; Briefcast token hashing (F14).
6. Dependabot, CI token scoping (F18).

## Requirements

Numbered when Phase 2 is answered.
