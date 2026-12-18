# Plan: Send (DocSend-style tracked document sharing & Data Rooms)

Status (2026-12-18): Plan approved by Morgan (decisions D1–D5 settled below). Building Slice 1 now.

Send pitch decks, proposals, investor updates, and diligence documents outside your organization
with per-recipient links, access controls, live version swaps, watermarking, page-by-page viewing
analytics, and Data Rooms — all branded with your workspace Brand kit and hosted on your own
Hotsauce server.

## Decisions (Morgan, 2026-12-18)

- D1: A dedicated **Send** app in the *Organize* group (beside **Files** and **Sign**), plus
  **"Share with tracking…"** on PDFs in **Files** (and on Docs/Slides in Slice 2). Everyday
  read-only links (`/s/<token>`) stay simple and zero-tracking.
- D2: Independent of the existing *"Anyone with the link"* admin switch (like **Sign** and
  **Booking links**). Admins get a central view to see and revoke active external links in Slice 5.
- D3: Slice 1 supports **PDFs** (uploaded directly or picked from **Files**); Slice 2 adds
  one-click snapshots from **Hotsauce Docs / Slides**; Slice 4 adds **Data Rooms** supporting
  Docs, Tables, and Clips too.
- D4: Decks live in the member's **Personal** space by default (like **Sign**), with a choice to
  create in or move to the **Team** space so teammates can co-manage links and see the same stats.
- D5: Hotsauce's *"no tracking"* promise stays 100% intact for internal work and ordinary
  read-only links. Tracked viewing is strictly opt-in on **Send** links, with zero third-party
  trackers (all view data stays on your own server).

## Data model

- **Deck definitions in Git (`send/<id>.md`):** Frontmatter (`DeckFrontmatter` in
  `@hotsauce/format`) holds `id`, `type: 'deck'`, `title`, `created`, `created_by`, `updated`,
  `versions` (each pointing to its PDF in Files with SHA-256 and page sizes), and `links` (each
  with `id`, `name`, `token`, `active`, `require_email`, `passcode_hash`, `expires_at`,
  `allow_download`, `created`, `created_by`). Deleting `index.sqlite` and reindexing rebuilds every
  deck and link cleanly.
- **PDF bytes in Files / object store:** Picking a PDF from Files references it directly; uploading
  a PDF directly in Send stores it via `Files` (`Sent` folder) so bytes live on the volume or R2/S3.
- **Viewer telemetry & sessions in `DATA_DIR/send.sqlite`:** High-frequency slide-by-slide dwell
  times, visits, and short-lived `HttpOnly` viewer sessions live in `send.sqlite` (forward-only
  additive migrations, automatically included in nightly backups and Cloudflare state mirror).

## Requirements

### Slice 1: Core tracked PDF sharing & slide analytics

- R1. New **Send** app (`/send`, rail/launcher in *Organize*, shortcut `g k`) with All / Personal /
  Team tabs, search, red **New deck** button, and **"Share with tracking…"** on PDFs in **Files**.
- R2. Create a deck by uploading a PDF or picking an existing PDF from **Files**; stored as
  `send/<id>.md` in Git (Personal by default, or Team), with page count & sizes read on the server.
  Decks can be renamed, moved between Personal and Team (carrying their visit analytics along), or
  deleted (moved to `.trash/`).
- R3. Create multiple named links per deck, each with independent settings: Require email (default
  on), optional Passcode (scrypt-hashed, rate-limited), Expiration (7 days, 30 days, custom date,
  or never), Allow download (default off), and Active on/off toggle. Copy link gives `/d/<token>`.
- R4. Branded public viewer (`/d/<token>`) outside the app shell using the workspace Brand kit,
  `pdfjs-dist` canvas rendering, arrow keys, full-screen presentation mode, zoom, thumbnail strip,
  and mobile swipe. Locked decks never expose a raw PDF URL; unlocking issues a short-lived
  `HttpOnly` viewer session cookie scoped to that token and streams PDF bytes through the server.
- R5. Accurate page-by-page time tracking: records visits and per-page dwell time, pauses when the
  tab is hidden or idle (>60 s), flushes on tab close via `sendBeacon`, and ignores bot/link-preview
  fetches and pre-gate loads.
- R6. Deck detail screen (`/send/:space/:id`) shows summary stats, links management, live **Visits**
  list (email/anonymous, link name, timestamp, completion %, total duration), and a **Page-by-page
  time chart** (average across all visits + click any visitor for their individual slide breakdown).
- R7. Full unit, integration, and Playwright E2E tests, plus `STATUS.md`, `ARCHITECTURE.md`,
  `docs/ui-guide/send.md`, and demo mock data (`apps/web/src/mocks/`).

### Slice 2 (later): Live version swaps, dynamic watermarks & Docs/Slides integration

- R8. Upload v2, v3… onto an existing deck; active links immediately serve the newest version while
  analytics break down by version.
- R9. "Send as tracked deck…" on Docs & Slides (using Hotsauce's branded PDF exporter) with
  one-click "Update deck from Doc".
- R10. Per-link dynamic watermark (viewer email + timestamp) painted onto viewed canvases and
  stamped into downloaded PDFs via `pdf-lib`.

### Slice 3 (later): Email verification, allowlists, NDA gate & instant view alerts

- R11. Verified email gate (6-digit Resend code, rate-limited, 15-minute expiry).
- R12. Per-link allowlist / blocklist by email or domain.
- R13. One-click NDA / confidentiality gate before viewing.
- R14. Instant view alerts via web/Mac push notification and/or email (smartly throttled).

### Slice 4 (later): Data Rooms

- R15–R17. Branded multi-document Data Rooms (PDFs, Docs, Tables, Clips) with folders, single
  recipient link & gate, and unified activity dashboard + CSV export.

### Slice 5 (later): Suite synergy, admin controls & launch polish

- R18–R21. People profile activity, Ask/MCP tools, Settings → People and access admin overview,
  Help center page, Hotsauce 101 card, FAQ, and landing page window.
