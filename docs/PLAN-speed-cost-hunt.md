# Speed and cost hunt

## Status
Done (2026-12-27), apart from the choices waiting for the owner below. Hunters measured on local
seeded data, a separate reviewer tried to disprove each idea, and only the survivors were built,
one small pull request each (#459–#527). From round 19 on, each round asked "how else can we trim
database trips?" across reads, writes, paid AI and speech calls, the Mac app, the extension,
background jobs, the MCP server, the web app's requests and CI. Rounds 20, 21, 23 and 24 found
write-side, dictation, search and import wins; round 22 found nothing; rounds 25 and 26 found
nothing that cut work 3x on a common flow, so the hunt stopped after two empty rounds in a row.
Every read endpoint answers in 1–21 ms with at most two git processes on a 2,000-doc,
1,600-meeting workspace, and an idle server runs only the sync poll.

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

24. **Opening and reading a file run fewer git processes** (#487, #488: one process per read
    instead of two).
25. **Today and the app shell stop re-reading small settings files** (#489, via `HeadFileCache`).
26. **Task lists parse each task once per index change** (#490), and Who's waiting on me reuses
    that list (#492).
27. **Lists with due times reuse date formatters** (#493: 500 timed tasks 45 → 4.5 ms).
28. **Saving runs fewer git processes** (#494, #496).
29. **Today reads each meeting row once, and none when nothing changed** (#495).
30. **Images in shared docs don't walk file history** (#497), load with one git process and skip
    unchanged files (#501).
31. **Saving a table doesn't re-read it** and can't return another person's version (#499).
32. **Boards don't reload after their own autosave** (#500).
33. **Meeting folder suggestions don't freeze the server** (#503) and read dismissals from a cache
    (#508).
34. **The offline copy skips unchanged meeting notes, starred files** (#504) **and saved links**
    (#515).
35. **Indexing after a save reads all changed files in one git process** (#505).
36. **People pages reload only for people files** (#506); **check-ins read only the current
    round** (#507).
37. **Meeting notes over the connector open with one git process** (#509); **personal task sections
    open with one** (#517).
38. **Needs you and For you use the right index** (#510: Needs you 1,630 → 80 ms, For you
    845 → 61 ms).
39. **The Files list doesn't start git on a repeat open** (#511); **lists use the kind index**
    (#512).
40. **Opening a meeting note skips three repeat reads** (#513: templates loaded once and shared,
    kept audio fetched once).
41. **Docs ask the index, not git, about conflicts** (#516), trusted only while the in-memory
    count of conflict branches matches what the last sync recorded.

42. **Pasting or dropping several images uploads them in one request and one commit** (#518: 10
    images 150 → 15 git processes, 3.6 → 0.35 s). `POST /assets` takes up to 25 files of 10 MB
    each, under the 12 MB request cap, and keeps their order.
43. **Moving, trashing or restoring a folder reads and writes in batches** (#519: a 50-doc folder
    move 220 → 27 git processes, 7.6 → 0.8 s; trash 212 → 19; restore 215 → 22).
44. **Renaming a file reads only the files that might link to it** (#520: `git grep` narrows the
    candidates first, falling back to a full scan; 2.9 → 0.3 s).
45. **A dictation counts once in Year in review** (#521: an optional per-recording id makes later
    cleanups adjust the word count instead of adding a dictation; every call still takes a rate
    limit slot) **and the Mac sends at most 4 early cleanups per dictation, one at a time, in
    clean mode only** (#522: 20 pauses used to mean 20 paid model calls and about 22k input
    tokens; now at most 5 calls).

46. **⌘K search sends one request per pause, not per key** (#523: typing "hello doc" 16 → 1
    request), and skips the chat search when no chat room is read.
47. **Saving a doc doesn't read it back** (#524: one fewer file read per save) and the save itself
    keeps the offline copy current.
48. **Saving many files at once checks them in one git call** (#525: 200 new docs 211 → 12 git
    processes, 1.34 → 0.26 s; 200 notes imported 216 → 17).
49. **Importing from Google Drive into Files makes one commit** (#526: 10 files 172 → 21 git
    processes, 10 pushes → 1). The disk is checked before each download is set aside; a full disk
    or failed commit refuses the whole import and removes only what it stored.
50. **Importing many docs makes one request and one commit** (#527: 100 docs 200 → 1 request,
    1,702 → 17 git processes, 14.5 → 0.23 s), and creating a doc checks the name inside the write
    lock, so two people creating the same name can no longer overwrite each other.
51. **"Last visited" marks are saved once a minute, not on every first open** (owner-approved: a
    crash can lose up to a minute of marks). A new mark is kept in memory and every read sees it at
    once; all pending marks go to `.hearth/visits.json` in one commit and push per member about
    every 60 s and on shutdown, before git drains, laid over the file as it is in Git. Ten first
    opens: 162 → 27 git processes and 10 → 1 commits and pushes; marking a doc seen runs no git.
52. **A save runs about half the git processes** (owner-approved refactor of the core save path:
    one doc 13 → 6 git processes, a save through the app 17 → 10 with indexing). Every path a
    commit checks is read at HEAD in one `cat-file --batch`, the result in one `--batch-check`,
    and a save whose main was level with origin/main pushes first with a lease instead of fetching;
    a lost push still fetches, rebases and retries, and refusals, merges and conflicts are decided
    against the host's main as before.
53. **After a call, only the other people's audio is re-transcribed** (approved by the owner on
    2026-12-28). The after-call pass sends the call's track to the speech service and keeps the
    member's own microphone lines as the live transcript heard them, merged in time order with the
    call's new lines (speaker labels unchanged). A two-sided call sends half the audio it did: an
    hour-long call sends 60 minutes instead of 120, and a 3 s test call 6 s → 3 s. The mic is still
    sent, as before, when its live transcript is missing, when its live stream had a gap (a drop,
    audio dropped while reconnecting, a server restart mid-meeting), or when the call side has no
    speech (an in-person meeting, or a silent call track). The member's own lines keep the live
    wording and don't get the word-list spelling pass.
54. **Silence is trimmed before transcription** (approved by the owner on 2026-12-28). Before a
    whole recording goes to the speech service (the after-call pass, uploaded recordings and
    recovered takes), every silent stretch of 2 s or more is shortened to 1.2 s, and the answer's
    times are mapped back (split at a cut by word times) so transcript times, speaker turns and
    seeking in the kept audio match the original. "Silent" is judged against each recording's own
    noise floor and speech level, never louder than -50 dBFS, so quiet speakers are kept. The
    kept audio is streamed straight to the service; no copy is written. Measured on synthetic
    speech-like audio only: a 30-minute call track where the other side talks about 58% of the
    time, 1,808 s → 1,159 s sent (36% less); a 3-minute file of three 20 s turns with 40 s
    silences, 180 s → 63.6 s. Finding the silences reads the file once (about 0.15 s per 30
    minutes). The real saving still needs checking on a real recording. Live streaming is
    unchanged.

## Ideas tried and dropped
Measured or reviewed and not built, so the next hunt doesn't repeat them: re-stamping the marks
file cache; a page versions cache (versions change without the index changing); caches for Today's
docs and notes, the catch-up log, recaps and meeting folders; Today's start-here title from the
index (titles differ); search snippets before LIMIT (2x only on broad searches); per-call
statement prepares; one-row body reads; SQLite `data_version`; mmap; an ETag on the Needs you poll;
duplicate small fetches on boot and page open (1–2 ms each, no git); the `/api/meetings` payload
size; Today refetching only on relevant paths (parked with the Needs you path filter). Round 19
found WebSocket changes already filtered by space, MCP list tools at 4–15 ms, the Mac app's
requests already lean and the Chrome extension not polling. Round 20 parked pruning old search
embeddings (low value until a workspace holds far more passages) and batching to-dos made from a
voice note (marginal). Round 22 found the save path at about 15 git processes (a ~2x refactor of
core save code, since built as requirement 52) and completing a task reading the whole tasks
folder (about 1.6x at 3,000 tasks). Round 23 dropped a combined recents call, a catch-up write inside a GET, a dictation
word-list cache and fewer boot setup calls (1.8x). Round 24 parked batching to-dos from Ramble.
Round 25 measured every read at its floor; one Mac poll instead of three is 3x on requests but
about 1.15x on server work, Needs you's per-wait index lookups (315 SQL statements, about 3 ms) and
caching meeting templates and recipes (about 2.3x) fell short. Round 26 found background jobs,
startup, indexing, the extension and CI at their floor (CI is free on the public repo); a release
re-downloads about 680 KB of app files, of which an import map would save about half (2x).

## Waiting for the owner
Product, spending or core-save choices, not built:
- Meeting Ask (CHAT_MODEL) on Sonnet instead of Opus.
- Built, owner approved (2026-12-28): the nightly brief, Briefcast and the Daily Edition pause for
  a member who hasn't opened or played them for 14 days, until they next do.
- A slower local poller for Haven (POLL_INTERVAL_MS, a Fly setting).
- Built, owner approved (2026-12-28): kept meeting audio is deleted 90 days after recording
  (`MEETING_AUDIO_RETENTION_DAYS`, 0 keeps it forever); notes and transcripts stay.
- Usage tracking for every AI call.
- Caching the Google access token from Clerk between calls (sign-in adjacent).
- Daily Edition timer: it asks Clerk for members before checking whether it is the right hour
  (sign-in adjacent).
- Caching guest research facts between meeting cards (spends AI allowance; how fresh is fresh
  enough).
- How often calendars refresh.
- Several teammates recording the same meeting each pay for speech-to-text and notes (about $0.78
  per extra recorder per half hour). Offering "Alice is taking notes, open hers" is a product and
  privacy choice; count how often it happens on Haven first.
- Keeping meeting audio as Opus instead of WAV (about 10x smaller; lossy).
- Nightly agent brief: decide "nothing changed" from file versions before reading 80 files (each
  member gets one extra brief model call the first night).
- Sticky notes save (commit and push) after every 0.7 s pause in typing; about 3 s would mean
  roughly 3.5x fewer commits per note, but widens the window for losing typing (there is no local
  draft yet). Tables save after 1 s the same way.
- On a shared whiteboard every open copy re-saves the whole board after each burst of drawing
  (3 people: 3x the uploads, same commits). Saving only your own strokes is a sync-safety change.
