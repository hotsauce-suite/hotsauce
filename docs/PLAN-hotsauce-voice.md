# Plan: Hotsauce Voice (standalone Meetings + Dictation edition)

## Status

- 2026-12-18: Decisions settled across 3 grilling rounds with Morgan. Implementing v1 slices 1–6 on branch `feat/hotsauce-voice`.

## Why

Many users only want bot-free AI meeting notes and fast voice dictation (a Granola + Wispr Flow replacement) without an 18-app office suite. For Morgan (Android + Mac) and Rajiv (iPhone + Mac), **Hotsauce Voice** ships as a focused, PWA-first edition built directly inside `hotsauce-suite/hotsauce` and turned on with `APP_EDITION=voice`.

## Decisions (Morgan, 2026-12-18)

1. **Brand & icon:** **Hotsauce Voice** in the Hotsauce family, with a distinct mic-badged icon in the same warm style.
2. **Audience & hosting:** Internal 2-person workspace for Morgan and Rajiv, deployed as its own Fly.io instance (`APP_EDITION=voice`) with separate clean storage.
3. **PWA first:** Ship the full Voice server + installable PWA for Android, iPhone, and desktop browsers as v1; native companions (notarized Mac app, Rajiv's iPhone TestFlight keyboard, optional Android widgets) follow in Phase 2.
4. **Bare-bones scope:** Strictly **Meetings** and **Dictate** (2-tab bottom bar on phones). Hide all other 15 apps, People, Ask (`⌘J`, Ask across meetings, per-meeting Ask, Recipes), Agent brief, Year in review, Booking links, and Comments/@mentions.
5. **Meetings-only MCP:** Keep MCP enabled quietly in Settings, scoped strictly to reading/searching meetings and transcripts.
6. **Granola-style mobile recording:** Opening the PWA lands on **Meetings home** (Coming up + Your notes + Folders + Record). On phones, tapping **Record** (ad-hoc) or **Take notes** (scheduled) skips the setup screen and immediately opens the live notepad and starts transcribing.
7. **Defaults:** Scheduled meetings default to **Team**; ad-hoc recordings default to **Personal** (one tap to flip either way). Raw audio is **off** by default for live recordings (with the per-meeting toggle) and **kept** for uploaded audio/video files.
8. **Sharing:** Keep Copy (Markdown / rich text), Word/PDF download, and Read-only share links.
9. **Quick Dictate pad:** Shown at the top of `/dictate` on both phones and desktop browsers with **Clean**, **Fast**, and **Write it out** (guided by an optional *"How I write"* style note in Settings), auto-copy, native Share sheet, and the last 50 dictations synced privately per member.
10. **Pre-recorded audio/video upload:** Drop in MP3, M4A, WAV, MP4, or MOV (up to 200 MB) → server extracts audio (`ffmpeg`), transcribes with speaker labels (Deepgram diarization), and auto-generates AI notes with the Auto template.
11. **Auto-learning shared dictionary:** Suggests new attendee names, company names, and recurring terms from calendar invites and meeting notes at the top of Dictionary for one-tap approve or dismiss.

## Requirements

- **R1** `APP_EDITION=voice` defaults `PRODUCT_NAME` to `"Hotsauce Voice"`, exposes `edition: 'voice'` on `GET /api/health`, and keeps `full` as the unchanged default.
- **R2** In Voice edition, `/manifest.webmanifest` serves `"Hotsauce Voice"`, the `voice` mic-badged icon look by default, `start_url: "/meetings?launch=home"`, and mobile shortcuts (*Record now*, *Quick dictate*).
- **R3** In Voice edition, MCP registers only Meetings/Calendar/Search/File-read/Share-link/Guide tools (no Docs/Tasks/Notes/Boards/Clips/Links/Check-ins/Tables/Forms/Pages/Brief/People writes).
- **R4** In Voice edition, navigation shows only **Meetings** and **Dictate** (2-tab bar on phones, no All-apps grid), `/` and hidden routes redirect to `/meetings`, and Ask (`⌘J`, Ask across meetings, per-meeting Ask, Recipes), Agent brief, Year in review, Booking links, Comments/@mentions, and non-Voice Settings pages are hidden.
- **R5** On phones in Voice edition, tapping Record (ad-hoc) or Take notes (scheduled) starts mic-only recording immediately in the live notepad without stopping at the setup screen.
- **R6** In Voice edition, scheduled calendar meetings default to **Team** space and ad-hoc recordings default to **Personal** space, both flippable in one tap.
- **R7** Quick Dictate pad appears at the top of `/dictate` on phones and desktop browsers with Clean, Fast, and Write it out modes, live streaming preview, auto-copy, native Share button, and synced personal history (last 50 entries, persisted in Git `.hearth/dictation/history.json`).
- **R8** Settings → Dictate includes an optional *"How I write"* style note (persisted in personal space) used by Write it out when no Agent Brief is present.
- **R9** `POST /api/meetings/upload` accepts MP3, M4A, WAV, MP4, and MOV (up to 200 MB), converts via `ffmpeg` when needed, keeps the uploaded audio, transcribes with speaker diarization, generates Auto-template AI notes, and saves a standard meeting note + transcript.
- **R10** `GET /api/dictation/words` includes `suggestions` extracted from calendar attendees and recent meeting notes (excluding common words, existing entries, and dismissed words), with `POST /api/dictation/suggestions/dismiss` and one-tap approve/dismiss UI in Dictionary.

## Slices

1. `APP_EDITION=voice` server config, distinct Voice icon, PWA manifest, Meetings-only MCP, and filtered web shell.
2. Granola-style one-tap mobile recording and Team/Personal defaults.
3. Quick Dictate pad (phones + desktop), synced personal history, and *"How I write"* style note.
4. Pre-recorded audio/video upload in Meetings (server + UI).
5. Auto-learning dictionary suggestions from calendar & meetings.
6. Fly.io Voice deployment guide, UI guide updates, and full E2E + visual verification.
