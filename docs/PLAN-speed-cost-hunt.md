# Speed and cost hunt

## Status
In progress (2026-12-26), apart from the choices waiting for the owner below. Hunters measure on
local seeded data, a separate reviewer tries to disprove each idea, and only the survivors are
built, one small pull request each (#459–#476, then #479–#485). Rounds 6–8 kept finding wins
(requirements 17–23); the hunt stops after two rounds in a row find nothing.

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
9. **Catch-up reuses what it already read.** Opening a doc again reuses the newest-version lookup
   for the same index head and skips writing a visit that is already recorded (6 → 2 git processes).
10. **Templates and recipes read in one batch** (18 → 3 git processes per list).
11. **Folder lists refresh only on add or delete.** A sync event carries each path's change kind,
    and an outside edit to an existing file no longer reloads its folder.
12. **Meetings home pauses its minute tick while hidden** (120 → 0 requests per hidden hour).
13. **Chat threads are re-read by age.** Threads under 2 hours old every pass, under a day hourly,
    older ones every 6 hours (about 34,600 → 5,600 thread reads a day on Haven's rooms).
14. **The offline warm-up skips what hasn't changed.** A reload within 15 minutes of a complete
    warm-up skips it, and a doc whose listed version is already on the device is not re-downloaded
    (its last-used time is still refreshed, so it doesn't age out).
15. **An idle sync poll runs 4 git processes instead of 10.** HEAD and origin/main are read in one
    `rev-parse`; conflict reconciliation still runs on every poll.
16. **Briefcast reads git once per space, not once per doc** (96 → 22 git processes per member's
    brief), with identical brief content.
17. **Meetings home asks for the meeting list once.** Parts of the page that load at the same
    time share one in-flight request (3 → 1 requests, about 1.05 MB → 349 KB) (#479).
18. **Renaming or deleting a Files folder reads in batches** pinned to one HEAD (223 → 26 git
    processes for a 100-file folder) (#480).
19. **Year in review reads bodies from the index** with a git fallback (one Shuffle 323 → 23 git
    processes, about 20 s → 1.5 s) (#481).
20. **Send link pings skip git.** Tracking a view on a shared deck trusts the index's frontmatter
    when the indexed path matches (12 pings 24 → 0 git processes) (#482).
21. **Meeting Ask reads notes and transcripts from the index**, falling back to git when the index
    can't strip frontmatter the same way, with identical citations and line numbers (a person
    question 80 → 0 git processes, about 1.4 s → 10 ms) (#483).
22. **Dictation reuses its modes and writing style** per personal space until that space's indexed
    HEAD moves; Dictate's own writes clear the entry (2 → 0 git processes per dictation) (#484).
23. **Saving your reading place checks the index**, not the article file (2 → 0 git processes per
    save) (#485).

## Waiting for the owner
Product, spending or core-save choices, not built:
- Meeting Ask (CHAT_MODEL) on Sonnet instead of Opus.
- Re-transcribing only the call track after a call.
- Skipping the nightly brief and Briefcast for members who never read or listen.
- A slower local poller for Haven (POLL_INTERVAL_MS, a Fly setting).
- Trimming silence before sending audio to the speech service.
- How long kept meeting audio is retained (deletes data).
- Usage tracking for every AI call.
- Save path: drop the duplicate reads in a commit (about 29 → 13 git processes per save; core save
  code, refactor only) and pushing before fetching when nothing is behind.
- Batching "last visited" marks and flushing them about once a minute instead of one commit and push
  per first open (a crash can lose up to a minute of marks).
- Caching the Google access token from Clerk between calls (sign-in adjacent).
- Daily Edition timer: it asks Clerk for members before checking whether it is the right hour
  (sign-in adjacent).
- Caching guest research facts between meeting cards (spends AI allowance; how fresh is fresh
  enough).
- How often calendars refresh.
- Nightly agent brief: decide "nothing changed" from file versions before reading 80 files (each
  member gets one extra brief model call the first night).
