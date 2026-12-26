# Speed and cost hunt

## Status
Building (2026-12-26). The owner asked for a hunt for speed and running-cost wins across the
server, the web app and the Mac app. Hunters measured on local seeded data (about 4,100 files in
the team space, 3,400 in a personal one), a separate reviewer tried to disprove each idea, and only
the survivors are built here, one small pull request each.

## What we measured, and what turned out fine
- Warm API reads on first load are all under 100 ms on a seeded workspace; SQLite lookups per
  request are cheap; idle Node CPU is about 0.2%; startup is about 2 s.
- No paid AI or speech call runs on a timer except the nightly brief, the weekday Briefcast and the
  Daily Edition, and each already skips the model when nothing changed.
- The embedding backfill already rests to about a 4% duty cycle on a one-CPU machine.
- Behind a CDN (Cloudflare, as Haven is) responses are already compressed.
- The Chrome extension does no background polling.

## Requirements
Each requirement is built and tested in its own pull request.

1. **Move and rename read files in one batch.** Moving or renaming a doc or folder reads every
   Markdown file in its space to fix links that point at it. Read them with batched
   `git cat-file --batch` calls (bounded chunks) instead of two git processes per file, so the
   space's write lock is held for under a second on a 4,000-file space instead of about 35 s.
   Links are rewritten exactly as before.
2. **Meeting action items read from the search index.** `GET /api/meetings/action-items` and the
   Tasks page's meeting items read note bodies from the index, as Today already does, with
   byte-identical output; ticking an item still checks Git.
3. **Short AI calls aren't starved by thinking.** On Claude 5.x models adaptive thinking is on by
   default and counts toward `max_tokens`, so calls with small budgets (dictation cleanup, the Live
   assist detector, the catch-up gist and similar) can stop before writing any answer and silently
   fall back. Give those calls a budget that leaves room for the answer and a low effort setting
   where the model supports it, and log when a reply ends with no text.
4. **A version-only release doesn't re-download the app.** The release number reaches the web app
   without being compiled into a shared JavaScript chunk, so a release that changes no web code
   changes no precached file except `index.html`.
5. **Hidden pages stop polling.** Today's 60-second refreshes and the offline warm-up skip while the
   page is hidden (a background tab, or the Mac app's hidden window) and refresh as soon as it is
   visible again.
6. **Incremental indexing reads changed files in one batch** when three or more change at once.
7. **Live assist reuses its prompt cache** across turns and cards.
8. **Self-hosted servers serve precompressed static files** (Brotli and gzip made at build time)
   when the browser accepts them.

## Waiting for the owner
Product or spending choices, not built: meeting Ask on Sonnet instead of Opus; re-transcribing
only the call track after a call; skipping the nightly brief and Briefcast for members who never
read or listen; a slower local poller for Haven (a Fly setting); trimming silence before sending
audio to the speech service.
