# Offline mode

## Status

- **Step A (PR #102, `offline-step-a`): built, reviewed and tested; merging 2026-11-16.** The app opens with no connection,
  starts as the last signed-in member, shows an Offline bar, greys out what needs the server, and
  Docs never lose a save. A5: the Mac app's window runs the service worker (checked on
  2026-11-15 with a WKWebView configured like the app's, against a local server and against
  hotsauce.havenbiosec.com: registered, installed, controlling; with the server stopped, the
  window opened the cached app with the Offline bar, not the retry page). No Mac app change
  needed.
- **Step A2 (Dictate on the Mac with no connection): shipped (PR #143), Mac app 0.29.2 (build
  111), published as release `mac-app-111` (PR #149: one release per build, since releases are
  immutable).** On-device speech checked on the owner's Mac on 2026-11-16 (a recorded sentence,
  en-US, right text in 153 ms), and the owner checked it with Wi-Fi off the same day: "offline
  works".
- Step B (read recently used things offline): in progress (2026-12-14, thread "Make the phone app work better offline").
- Step C (edit offline, sync when back): planned 2026-12-14, owner approved; see Step C below. Not started.
- Approved by the owner on 2026-11-15 from the scope page (three steps, A then B then C; skip a
  full local-first rewrite).

## Why

Today the installed web app keeps its screens on the device but none of the data, and sign-in
needs the internet, so with no connection every page fails and the app can't even start. Hotsauce
is already half-built for offline: every doc is a file with a version, and the server already
merges a save made from an older version or sets a clash aside on a conflict branch. Offline work
needs the app to keep copies on the device, hold changes while offline, and send them on return.

## Step A: never lose what you typed

Each requirement maps to a test at a public boundary. Playwright offline tests
(`context.setOffline(true)`) cover the critical journeys only.

**A1. The installed app opens with no connection.** The service worker precaches every screen of
the app: the shell and every route chunk built from our own code, with their CSS and fonts.
Library extras loaded on demand (CodeMirror language modes, diagram renderers, Whiteboard's
locales and its WebAssembly) stay cache-on-first-use. Precaching happens in the worker's install,
after the page has loaded, so it doesn't slow the first load.
- A1.1 The precache list holds every chunk reachable from the entry and from our own lazy routes,
  and none of the on-demand library chunks (unit test on the selection).
- A1.2 After the worker is ready, a screen never opened before still opens offline (e2e).

**A2. Offline start past sign-in.** If the server (or Clerk) can't be reached at start, the app
starts as the last signed-in member instead of the error page or the sign-in screen.
- A2.1 The device remembers only the member's id, name, email and the workspace name, plus the
  instance's public start-up facts (sign-in mode, names, brand), after a successful start.
- A2.2 Signing out forgets the member (both sign-in modes).
- A2.3 A start that can't reach the server, with a remembered member, opens the app as that
  member; with no remembered member it shows "You're offline" with sign-in needing a connection,
  never the raw error. A start that can't reach the server and has nothing remembered keeps
  today's "isn't reachable, trying again" page.
- A2.4 When the connection comes back, the app reloads into the normal sign-in, so the real Clerk
  session takes over; if it expired, the member signs in again and everything held on the device
  (A4) is still there and sent after.
- A2.5 e2e: sign in, go offline, reload: the app opens as the member, no error page.

**A3. A clear Offline bar, and what needs the server says so.**
- A3.1 The app is offline when the browser says so, or when a request to the server fails to
  connect; it's back when the browser is online and the server answers again (unit test on the
  connection state).
- A3.2 While offline, a bar under the top of the app says "Offline" and what still works.
- A3.3 Actions that need the server (Ask, Briefcast, Enhance, sharing, the team chat link,
  uploads) are greyed out with "Needs a connection".
- A3.4 A screen opened while offline that has nothing on the device shows "Not available offline
  yet" (with a list of docs kept on this device), never a raw error. A screen already open when
  the connection drops keeps what it shows.
- A3.5 e2e: the bar appears offline, Ask is greyed out, and goes away online.

**A4. Docs never lose a save.**
- A4.1 A save that fails because the app is offline is kept on the device (the existing draft
  store, keyed with its base version, marked as waiting to send) and the save chip shows "Saved
  on this device" (`data-testid="save-state"`, new `data-state="offline"`).
- A4.2 When the connection is back, the open doc sends it at once with its base version, so the
  server's merge or conflict path applies.
- A4.3 A doc with a waiting save opens from it when offline, and sends it automatically when it
  opens online (no "restore" prompt for a waiting save).
- A4.4 Waiting saves for docs that aren't open are sent when the app starts online or the
  connection comes back. A conflict is kept on the server's conflict branch, as today, and the
  member is told; a doc deleted meanwhile keeps its text on the device.
- A4.5 e2e (the critical journey): open a doc, go offline, type, see "Saved on this device",
  reload offline, the doc opens with the text, go online, the text is committed.

**A5. The Mac app.** Check whether its window (WKWebView) runs the service worker for the remote
site. If it does, the window shows the cached app offline instead of its retry page. If it
doesn't, record it here as a step B item and leave the Mac app as it is.
- Result: it does (see Status). The window's own "can't reach" page appears only when a load
  fails, and a load the service worker answers doesn't fail, so nothing changes in the app.

**Hardening from two audits (2026-11-16).** Each has a test:
- A4.6 Drafts belong to one member and one tab (`hotsauce.draft:<owner>/<tab>/<space>/<path>/
  <blobOid>`). Another member on the same browser is never offered, shown, sent or able to erase
  them; two tabs never erase each other's. Drafts saved before this (`hearth.draft:`) are still
  read and offered for restore online, never opened offline or sent by themselves.
- A4.7 A draft's owner is never downgraded: a sign-in that expired offline (a 401 that signs the
  member out) leaves the text waiting as theirs, sent once they sign in again.
- A4.8 A write the device's storage refuses keeps the last good copy, says "Couldn't keep this on
  the device" instead of "Saved on this device", and keeps the leave-page warning.
- A4.9 A waiting save the server refuses for good (the doc was moved, renamed or deleted, or
  access changed) is kept as "stranded", named in a message with the reason, and listed in Docs →
  Kept on this device (copy or discard there); the doc's "isn't here" page points to it. Not
  followed to a moved doc's new place: there's no id lookup on the server yet (step C).
- A2.6 Sign out pressed offline is owed on the device and done as soon as sign-in loads again,
  before anything opens as that member. Settings (where Sign out is) opens offline.

**From the independent review before merge (2026-11-16).** Each has a test:
- A4.10 Only a save left *waiting* opens a doc offline and is sent by itself; an old copy left
  when a tab closed online is offered to restore once online, never sent on its own.
- A4.11 Stranded text is removed only by Discard in Kept on this device, never by later typing
  or saving at the same path.
- A4.12 A save another open tab is still typing into is left for that tab to send (open tabs
  write a heartbeat, `hotsauce.tab-alive:<tab>`); a closed tab's is sent by whichever tab is left.
- A4.13 A comment's kept draft belongs to the member who typed it, like a doc draft; offline,
  the comments under a doc say they need a connection.
- A1.4 The service worker leaves `/mcp` and `/.well-known/` (MCP sign-in) to the server.

Not in step A: an organization switch to turn offline off (step B, when real data is stored),
reading docs never opened on this device, new docs made offline.

## Step A2: Dictate on the Mac with no connection

Approved by the owner on 2026-11-15 as a small extra after step A. When the Hotsauce server
can't be reached, the Mac app's dictation key still types, using Apple's on-device speech
recognition (`SFSpeechRecognizer` with `requiresOnDeviceRecognition`; it runs on every macOS the
app supports, so there is one path, not two). When the server is reachable, nothing changes.

- A2.1 The app picks on-device speech at the key press when the Mac has no network, or when the
  server failed to answer in the last minute (`SpeechRoute.choose`, pure, in DictateCore).
- A2.2 A dictation sent to the server that can't reach it (the stream and the upload both fail
  with a network error) is written up on the device from the same recording instead of waiting
  for Retry; it is still kept for Retry if on-device speech can't write it up either.
- A2.3 The hotkey never waits on a dead connection: the key press starts recording at once in
  every case, and a stream that never got the server's "ready" gives up within 3 seconds of
  key-up (not 25), so the upload or the device takes over quickly.
- A2.4 While recording on the device, the pill says "Offline: on-device".
- A2.5 Speech Recognition permission is asked for only the first time on-device speech is needed,
  with a plain explanation (`NSSpeechRecognitionUsageDescription`). If it's refused, the pill says
  where to turn it on.
- A2.6 On-device dictation never sends audio anywhere: no stream, no upload, and the recognizer
  is told to stay on the device.
- A2.7 The language is the Mac's own (the app has no dictation language setting; the server
  picks one), falling back to English (US) when the Mac's language has no on-device model. Only
  languages whose model is on this Mac count; a language without its region picks the Mac's
  region, else the same one every time; Chinese picks by script (Simplified: zh-CN).
- A2.8 When no language the Mac could use has an on-device model, the pill says so and where to
  get one (System Settings → Keyboard → Dictation).
- A2.10 (from review) A server that's on the network but not answering costs seconds, not
  minutes: after a stream that never got "ready" the upload gives up after 10 s of silence; a
  "ready" that arrives after key-up gets the full wait, 10 to 25 s by length (a short dictation
  is never sent twice; see docs/PLAN-dictate-stalled-server.md).
  On-device recognition gets 30 s, or 1.5 times the dictation's length if longer. A recording
  kept for Retry stays kept until it is itself sent, and one the server couldn't take but this
  Mac heard nothing in is kept for Retry too.
- A2.9 On-device dictations are typed and kept in history like any other, marked "on this Mac",
  without the server's clean-up (that needs the connection) and without the word list.

## Step B: read anything you've used recently

Asked for again by the owner on 2026-12-14 ("On mobile, make the pwa work better offline"). The
device keeps a copy of what the member reads, so with no signal the phone (and the Mac app, which
runs the same web app) opens Tasks, Notes, Today and recently used docs, links and meeting notes.
Read-only: changes still need step C (docs already keep offline edits from step A).

How: one read-through copy at the API client. Every successful GET to a kept address is stored
on the device for the member who asked (IndexedDB `hotsauce-device-copy`); a GET that can't reach
the server answers from that copy instead of failing. No app keeps its own cache.

- B1. Kept addresses: the member (`/api/me`), Tasks (list, projects, people, sections, one task),
  Notes (list, labels, one note), Links (list, tags, one link with its saved page), Docs (tree,
  file, recents, stars), meeting notes (list and one), Today. Nothing else is stored (unit test on
  the address list); AI, chat, search, shares, history and settings answers never are.
- B2. A kept GET that can't reach the server answers from the copy for the same member and
  address; with no copy it fails as before (`network`). A copy is never served to another
  member, and never while the server answers (an error answer is the server's answer).
- B3. While offline, a screen that shows a copy says so: the Offline bar reads "Showing what's on
  this device, as of 2:14 PM" with the oldest copy's time on this screen.
- B4. Warm-up: while online and idle (at start and every 15 minutes), the app fetches the Tasks
  and Notes lists, recents and stars, then every doc, link and meeting note opened in the last
  30 days and every starred doc, so they're kept without being opened on this device. One at a
  time, skipped on a metered or "save data" connection, never during a save, and never while the
  page is hidden (a background tab or the Mac app's hidden window): a warm-up due then runs as
  soon as the page is visible again. A file the Docs tree, Recents, Stars or the Meetings list
  shows at the version already kept is only marked used, not fetched again (only lists the server
  just answered count, never ones answered from the device), and a page load within 15 minutes
  of the last finished warm-up for the same member skips the one at start (unless the device no
  longer holds their copy; sign-out forgets it).
- B5. The copy is capped at 50 MB per device; the least recently used goes first. Copies older
  than 30 days that weren't used are dropped. The browser is asked to keep the storage
  (`navigator.storage.persist`).
- B6. Sign-out wipes the copy (both sign-in modes, offline too); a different member signing in on
  the device never sees the last one's copy.
- B7. Screens that open offline from the copy: Today, Tasks, Notes, Links, Meetings, Docs and a
  doc. With nothing kept they show "Not available offline yet", never a raw error.
- B8. An offline start uses the kept `/api/me`, so personal spaces (not only Team) open.
- B9. Search offline looks through what's on the device (doc text, notes, tasks, links),
  labelled "Searching what's on this device".
- B10. An admin switch, Settings → Organization → "Keep copies on devices" (on by default), turns
  the copy off for everyone: the app stops storing and wipes what it kept at its next start.
- B11. e2e (the critical journey): sign in on a phone-sized window, open Tasks and Notes, go
  offline, reload: both open with their items and the "as of" line; a doc opened earlier opens.
- B12. The Mac app: same web app in its window, so nothing to build; checked in a real
  browser with the same service worker, recorded here.

Not in step B (owner, 2026-12-14): a "Keep offline" button for whole folders (wait and see if
the 30-day rule misses things).

## Step C: edit offline, sync when back

Approved by the owner on 2026-12-14 ("yes to all" to the step B/C questions). Written to be picked
up by an agent with no other context: read this whole file, `docs/learnings/offline.md`, then
`apps/web/src/api/client.ts`, `apps/web/src/lib/deviceCopy.ts`, `apps/web/src/lib/drafts.ts` and
`apps/web/src/lib/connection.ts` before starting.

### What the owner decided (2026-12-14)

- In: Tasks (add, quick add, tick, reopen, reschedule, edit title/notes/fields, delete), Notes
  (add, edit, pin, colour, label, archive, trash), Links (save a URL, tag, mark read, archive,
  delete), and edits to existing Docs (already kept by step A; step C only closes gaps).
- Out of step C: new docs made offline, moving or renaming anything offline, uploads, comments,
  Boards, Tables, Forms, Meetings recording, anything AI. They stay "Needs a connection".
- Clash rule: changes to different fields merge without asking. Only when the same text (a task's
  title or notes, a note's title or text, a doc's text) changed on both sides does the member see
  a picker: keep mine, keep theirs, or keep both.
- The org switch from B10 ("Keep copies on devices") also covers the outbox: off means no offline
  edits (actions say "Needs a connection" as today).
- Every feature covers the Mac app too (same web app in a WKWebView); see C11.

### What already exists (don't rebuild it)

- Step B's device copy answers GETs offline (`request()` in `api/client.ts`, owner + epoch rules
  in `lib/deviceCopy.ts`). Offline edits must show up in those copies (C4), or screens snap back.
- Task and note PATCH already take `baseBlobOid` and already merge field changes: the server
  returns 409 `conflict` only when the title or notes being replaced changed since that version
  (`tasks/service.ts` `update`, `notes/service.ts` `update`). That is the clash rule; reuse it.
- `newNoteFile` / `newTaskFile` in `packages/format` already accept an `id`.
- Saving a link whose URL is already saved returns the existing link (`links/service.ts`), so a
  repeated link save is already harmless.
- Docs: step A keeps a failed save as a "waiting" draft and sends it when back; a clash goes to
  the server's conflict branch and `components/ConflictResolver.tsx` resolves it.
- Connection state: `lib/connection.ts` (`useOnline`, `onBackOnline`, `reportUnreachable`).
- Safari and WKWebView have no Background Sync, so the outbox sends when the app is open and the
  connection is back, at start, and on `visibilitychange` to visible. Don't use Background Sync.

### Requirements

Each maps to a test at a public boundary. Slices land in this order, one PR each, each shippable.

**Slice 1: the server takes a change twice safely (C1, C2).**
- C1. Create with the client's id. `POST /api/tasks`, `/api/tasks/quick` and `/api/notes` accept
  an optional `id` (ULID, same pattern as today's ids). A create whose id already exists in that
  space, made by the same member, returns the existing item with 200 (not a second item); made by
  someone else, it's a 409. Integration test per endpoint, on both host adapters.
- C2. Repeat-safe actions. Every change the outbox sends carries an `Idempotency-Key` header (a
  ULID). The server remembers key → response for 7 days per member in SQLite (it's a cache: losing
  it on reindex only loses the dedupe, never data, which keeps "git is truth"). A repeat with the
  same key returns the first response and changes nothing. Required for tick on a recurring task
  (sending it twice must not skip a due date), reopen, delete, trash and archive. Middleware unit
  test plus an integration test: tick a weekly task twice with one key, it moves one week.
- C3. Typed-at time. Quick add and tick accept `at` (ISO time the member did it); "tomorrow" and
  a recurring task's next date are worked out from `at`, not from when the server got it. Capped
  to the last 30 days; missing means now. Unit test with a fixed clock.

**Slice 2: the outbox, with Tasks (C4–C7).**
- C4. Outbox on the device: IndexedDB `hotsauce-outbox`, one row per change
  `{id, owner, key, method, path, body, at, base, state}`, in order. Lives in a new
  `lib/outbox.ts`; the API client calls `queue()` when a write on the allow list (C5) fails with a
  network error or a gateway status (same test as step B's), or when the app already knows it's
  offline. Same owner and epoch rules as `deviceCopy.ts`: rows belong to one member, sign-out
  keeps them (they are that member's unsent work, like step A's drafts) but they're never sent or
  shown as another member, and a new member signing in never sees them.
- C5. Allow list. Only the endpoints listed in "In" above are queued; anything else fails as
  today. Unit test on the list (same shape as step B's kept-address test).
- C6. Optimistic local apply. A queued change is applied at once to the step B copies it affects
  (the task list views, the single task, Today), so the screen shows it and a reload offline
  still shows it. Items made offline use their client id (C1). Unit test: queue a tick offline,
  read the inbox list from the copy, the task is done.
- C7. Sending. When back (and at start, and when the tab becomes visible), one tab (Web Locks,
  as the warm-up does) sends rows oldest first, one at a time. 2xx: row removed, real answer kept
  in the copy. Network error: stop and wait for the next chance. 409 conflict: row becomes a clash
  (C9). Other 4xx (deleted, no access): row becomes "couldn't send" with the reason, listed for
  the member to copy or discard, never dropped silently. A 401 stops sending until sign-in.
- C8. The "changes waiting" chip. While rows are waiting, the Offline bar says "3 changes
  waiting" (`data-testid="outbox-count"`); online with rows left it says "Sending 3 changes…";
  with clashes or couldn't-send rows it says "2 need you" and opens a list (in Docs → Kept on
  this device, renamed "On this device", which already lists stranded doc drafts). Component
  test for each state.

**Slice 3: the clash picker (C9).**
- C9. A clash shows the member's text and the current text side by side with Keep mine, Keep
  theirs, Keep both. Keep mine resends with the server's current `blobOid` as base; Keep theirs
  drops the row; Keep both makes a copy ("Title (my copy)"). Different-field changes never reach
  the picker (the server merges them). Reuse `ConflictResolver`'s layout. Component test plus an
  integration test that edits a task's title on the server, then sends an offline title edit.

**Slice 4: Notes and Links (C10).**
- C10. Notes: add, edit, pin, colour, label, archive, trash go through the outbox with C6 local
  apply on the board and label views. Links: saving a URL offline shows it at once with the URL
  as its title and "Page copy when back online"; once sent, the server fetches the page as it
  does today. Tag, read, archive, delete through the outbox. Tests as for Tasks.

**Slice 5: Docs gaps, the Mac app, e2e and support materials (C11–C14).**
- C11. Docs: a doc kept by step B but never opened on this device can be edited offline (its
  save becomes a waiting draft with the copy's `blobOid` as base). Waiting doc drafts count in the
  C8 chip. Test it; fix only what fails.
- C12. Mac app: check in a real WKWebView-like browser run (as step A's A5 did) that IndexedDB
  survives an app restart and the outbox sends after reconnect. No native change expected;
  record the result here. If the Mac app needs a native change, it ships via the Mac app
  workflow (`.github/workflows/mac-app.yml`) and goes on the owner's checks in `todo.md`.
- C13. e2e (the critical journey, Pixel 7 project `*mobile.spec.ts`): online, open Tasks; go
  offline; add a task, tick another, edit a note; see "3 changes waiting"; reload offline, all
  three still show; go online; the chip clears and the server has all three (checked via API).
  Second e2e: offline title edit on a task whose title changed on the server shows the picker.
- C14. Support materials (CLAUDE.md rule): `docs/ui-guide/phone.md` and `offline` sections,
  help page `site/public/help/install-app.html` (replace "Coming next"), FAQ (`site/public/faq.html`
  HTML and JSON-LD, and the landing page FAQ in `site/public/index.html`), README "Works
  offline", `docs/STATUS.md`, demo mocks (`apps/web/src/mocks/handlers.ts`: accept `id` and
  `Idempotency-Key`), regenerate the UI guide (`UPDATE_UI_GUIDE=1`) and help keywords
  (`node scripts/update-help-keywords.mjs`).

### Traps found in step B (read `docs/learnings/offline.md` for the rest)

- The first request can race `/api/me`: wait for the owner (`copyOwnerSoon()`) before writing.
- Capture the epoch before sending; drop anything that lands after a sign-out.
- Tests need `pnpm -F @hotsauce/format build` before vitest; Playwright locally needs
  `PLAYWRIGHT_CHROMIUM=/opt/pw-browsers/chromium`.
- `apps/server/test/integration/api.test.ts` asserts the exact `/api/me` shape.
- Changing UI text fails CI until the UI guide and help keywords are regenerated.

### Not in step C

New docs offline, moves and renames, uploads, comments, Boards/Tables/Forms, AI features, and a
"Keep offline" button for folders (owner, 2026-12-14: wait and see).
