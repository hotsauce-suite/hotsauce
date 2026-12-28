# Catch me up

## Status
Built (2026-12-12), PR #299. Sunflower ideas, idea 3; the owner said yes to building it on 2026-12-11.
The choices below are the recommended answers, put to the owner on 2026-12-12: docs and meeting
notes both get it; a visit is kept per member in their personal space; only other people's
changes (and AI tools' changes made for you) count; the strip shows who, when, how many edits, a
two-line gist when AI is set up, and **See changes**; comment threads longer than 8 get a summary
card, and a "New since your last visit" line marks the comments you haven't seen. Ask and AI tools
get nothing new yet.

## What
When a member opens a doc or meeting note that other people changed since they last opened it, a
thin strip above the text says so: "Changed since your last visit 3 days ago · Rajiv, Ana · 4
edits", two lines of AI gist when AI is set up, **See changes** (the added and removed lines) and
×. Under the doc, a conversation longer than 8 comments starts with a short AI summary, and a
"New since your last visit" line sits above the first comment someone else wrote since then.

Nothing new is stored but the member's own visits: one JSON file in their personal space,
`.hearth/visits.json` (`{ schema: 1, docs: { "<space>:<id or path>": { commit, at } } }`), kept to
the 2,000 most recent. Gists and summaries are cached in memory only; losing them costs one AI
call.

## Requirements
- **R1** The visits file parses leniently (anything not understood reads as empty), serializes
  stably, and keeps the newest 2,000 entries. Tests: `packages/format/src/visits.test.ts`.
- **R2** What counts as new (pure, `catchUpSince`): given the doc's commits newest first and the
  visit, the changes are the commits after the visit; if the member's own commit (one with no AI
  trailer) is among them, only the commits after their newest one count, and the diff starts
  there. No visit, or a visit at the newest commit, means nothing to show. A visit whose commit
  is no longer in the doc's history falls back to the commits dated after the visit. Tests:
  `packages/format/src/visits.test.ts` (property tests too).
- **R3** `GET /api/catch-up?space&path` answers `{ head, visitedAt, changes }`; `changes` is null
  or `{ since, base, head, edits, added, removed, people: [{ email, name, via? }] }`. It reads one
  Git log and one diff; it writes nothing. Only spaces the member can open. Tests:
  `apps/server/test/integration/catch-up.test.ts`.
- **R4** `POST /api/catch-up/seen { space, path, head }` records the visit at that commit when it is
  the doc's newest commit and differs from the record, or when teammates commented since the
  recorded visit (so the "new" divider doesn't stick); otherwise it writes nothing. A new visit is
  kept in memory and counts at once for every read; all pending visits are written to the file in
  one commit per member about once a minute and on shutdown, laid over the file as it is in Git
  (so another device's visits are kept). A crash can lose up to a minute of visits. Tests:
  `apps/server/test/integration/catch-up.test.ts`, `catch-up-marks.test.ts`.
- **R5** `GET /api/catch-up/gist?space&path&base&head` answers `{ gist }`: two short plain lines
  from the diff (cut to 12,000 characters), null when AI is off or the diff is empty. One AI call
  per (space, path, base, head). `GET /api/catch-up/diff` (same query) answers `{ diff }` for **See
  changes**. A doc renamed since the visit diffs from its old path. Tests:
  `apps/server/test/integration/catch-up.test.ts`.
- **R6** `GET /api/catch-up/thread?space&path` answers `{ summary, count }` for a team item with
  more than 8 comments: at most 60 words, naming people by first name, what's decided and what's
  open. Null below 9 comments or with AI off. Cached until the conversation changes. Tests:
  `apps/server/test/integration/catch-up.test.ts`.
- **R7** Web: the strip shows above docs and meeting notes when `changes` is set: "Changed since
  your last visit {when}", the people's first names, "{n} edits", the gist when it arrives, **See
  changes** (opens the diff in a pop-up with ×) and × (hides it for this visit). The page records
  the visit once it has loaded. Tests: `components/CatchUp.test.tsx`.
- **R8** Web: the conversation shows the summary card above the comments when there is one, and a
  "New since your last visit" divider above the first comment by someone else created after the
  visit and after the member's own newest comment (none on a first visit). Tests:
  `components/CatchUp.test.tsx`.
- **R9** Demo: one sample doc shows the strip, the gist and the changes; one long conversation shows
  the summary and the divider. Tests: `components/CatchUp.test.tsx` runs on the demo handlers;
  `e2e/catch-up.spec.ts` drives the whole journey on a real server.
- **R10** Mac app: the strip, See changes and the summary render inside the app's web view (no
  Swift change). The Playwright setup runs Chromium only, so this was checked in Chromium and by
  reading that the web view loads the same page; nothing in it is Chromium-specific.
- **R11** Help: the UI guide (`docs/ui-guide/docs.md`, `meetings.md`), the help center's Docs page
  and STATUS say what the strip and the summary do.

## Pieces
- `packages/format/src/visits.ts`: the file, `catchUpSince`.
- `apps/server/src/catchup/`: the service; `api/catch-up.ts`.
- `apps/web/src/components/CatchUp.tsx`, `api/catchUp.ts`; `DocumentView` puts the strip above
  the text; `comments/Conversation.tsx` gets the summary and the divider.

## Not now
Ask and AI tools ("what changed since I last looked"), highlighting the changed lines in the
editor itself, catch-up for tasks, boards, tables and files, a digest across many docs. Batching
visit writes: each open that moves a visit is one small commit to the member's personal space, as
For you already does; batch them if personal-space history gets noisy.
