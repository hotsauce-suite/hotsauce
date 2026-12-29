# Meetings: learnings

## Meeting prep on Coming up (Dec 2026, PLAN-meeting-prep)

- People already gathers everything a per-meeting view needs (history per email, open tasks,
  members, About notes). Adding `People.prep` as a method reused one gather instead of a new
  service. Today's `#prep` originally kept its own `shared >= 2` fallback, which pulled unrelated
  teammate/guest notes and greeting-only recordings into Today's Meetings card; both now share
  `matchPrepMeetings` in `people/prep.ts`, and external meetings require sharing an outside guest
  rather than internal teammates who attend many calls together.
- Tasks can only be assigned to members, so "open tasks with an outside guest" has to come from
  the member's own tasks that name them, plus unticked items in the shared notes. A first test
  that assigned a task to a guest failed with "No member called …".
- Only the General template has a `## Decisions` heading; customer-call and 1:1 notes say
  "Next steps". Read both, and match "None recorded." as a whole line, not a prefix, or
  "Nothing ships before Q2" disappears.
- The calendar on Meetings home reloads with new objects every minute: an effect keyed on the
  event object refetches each time. Key on `id` and `start`.
- Notes in a personal and the team space for one event dedupe on `calendar_event_id`, not
  date + title (dates are written differently).
- Swift can't build in the cloud; `swift test` runs on the PR's mac-app check. Waits on the page
  (`apiGet`) have no timeout, so poll a box for at most a few seconds (as SelfTest does) rather
  than holding a reminder on it.
- Landing feature lists live in `site/public/apps.json`; `node site/sync-apps.mjs` rewrites
  index.html. Editing index.html alone fails the site test.

## Folders (Dec 2026)

- A folder is just `meetings/<name>/`. Filing is a `git.move` with `linksInto` and
  `transcriptFollows`, so the transcript and links come along; audio, comments and raw notes are
  keyed by meeting id and need nothing. Put pure rules (names, paths, the suggestion rule) in
  `@hotsauce/format` from the start: the server's list and folder modules imported each other, and
  the demo mocks need the same rule anyway.
- Anything kept in one shared YAML file (the ✕ answers) must commit with `unchanged:` on the blob it
  read and retry on `conflict`. Two optimistic clicks a second apart otherwise drop one answer.
- A move of a meeting note races the post-call cleanup and Enhance, which write to the stop-time
  path. Refuse moves while `sessions.cleanupRunning(id)`.
- Validate only *new* folder names. Folders made through Docs before the feature can have any
  name; look those up by their exact listed name for move, rename and remove. Compare names
  case-insensitively before creating: Macs can't check out `Acme` and `acme` side by side.
- Company match for suggestions must skip gmail.com and friends (`PERSONAL_MAIL_DOMAINS`, now in
  format); `externalDomains` puts them in `companies`.
- The meetings socket fires on every autosave; debounce folder reloads, skip transcript and raw
  files, and drop stale responses with a sequence number.
- Lazy demo seeding: seeding a second set of files before the first `meetingsApi.list()` stops the
  personal space's own seed. Call `list()` first in tests.
- The landing page's app windows come from `site/public/apps.json`; a test fails when
  `index.html` and it differ. Edit both.

## Live transcript view (Dec 11, docs/PLAN-live-transcript.md)

- A transcript already streamed live (strip + side panel) before anyone asked for "a live
  transcript like Granola": check what exists first; the ask was a redesign, not plumbing.
- `applySegment` settles a partial in place, so a partial can sit mid-list. A Deepgram final split
  by speaker settles it with run 1 and used to append run 2 after the other track's newer lines;
  grouping by speaker made that visible. Later runs now go right after the track's last line.
- Hiding the notepad (`hidden`, kept mounted so text and undo survive) drops focus onto the switch
  button or `<body>`, where one-key shortcuts (`g`, `c`) fire. Move focus with the view.
- ⇧⌘T is browser-owned (catalog test rejects it); ⌥⌘T is free on the web and in the Mac menu but
  Ctrl+Alt+T opens a terminal on GNOME/ChromeOS.
- The demo build (`vite build --mode demo` + `vite preview`) is the quickest real-browser check of
  a live meeting: the dev server's dep re-optimizing breaks lazy imports mid-run.
- `FeedbackScreenshots.test.tsx` S7 can hit its 5 s timeout locally when the whole suite runs at
  once; it passes alone and in CI.

## Extra calendars (Dec 16, docs/PLAN-extra-calendars.md)

- "A second calendar shows nothing" was a filter, not an error: on a non-primary calendar Google's
  `self` and `organizer` describe the *calendar*, so meetings someone put on their own secondary
  calendar have only `creator` pointing at them. Check `creator` before blaming the grant.
- Quietly fixing state behind someone's back (the old auto-untick on 403/404) reads as a bug to
  them. Keep the choice, store the reason per calendar, and say it where they made the choice.
- `calendarList` hides free/busy-only calendars unless `minAccessRole=freeBusyReader`; listing them
  is the only way Settings can explain why one is missing.
- New per-calendar state went in its own table (`calendar_health`) rather than new columns on
  `sync_state`: `CREATE TABLE IF NOT EXISTS` doesn't add columns to an existing cache file.

## Attach a voice note to a meeting (Dec 16, docs/PLAN-attach-voice-note.md)

- `assertUnedited` in `enhance/note.ts` falls back to checking the latest commit message starts
  with `meetings: capture ` when a note has never been enhanced yet (`models.enhanced_blob` is
  absent). A frontmatter-only `meetings: attach` commit must be skipped when walking the log so
  enhancing a freshly-attached unenhanced note doesn't falsely 409, while still catching manual
  body edits made before attaching.
- `enhanceNote` looks up calendar context with `findEvent(..., fm.date)` (±1 day around `fm.date`).
  Updating `date` to `event.start` on attach ensures calendar context, series ordering, and People
  timelines all line up even when a voice note was recorded on a different day than the meeting.

## Rename while recording (Dec 18, docs/PLAN-rename-while-recording.md)

- The live session's title lives only in `SessionMeta` until Stop; the note's path, frontmatter and
  commit message all read `meta.title` at save time, so a rename is just a meta write plus
  `writeMeta` for restart safety. No path is chosen earlier.
- Like the notes, the title rides along on the Stop request (only when renamed on that page), so a
  rename lost to a flaky connection still lands. Controller tests assert the exact Stop body, so
  sending it unconditionally would change that contract for no gain.
- The Mac app's window title observes `webView.title`, which `useRecordingTitle` sets from the live
  snapshot: patching the snapshot's title is enough for the Mac app.

## Phone screen-off recording (Dec 2026)

- Mobile browsers (especially iOS Safari/PWA) cannot guarantee microphone access once the screen
  locks; a silent looping WAV `<audio>` + Media Session API gives Android Chrome PWAs lock-screen
  Pause/Resume/Stop controls and background persistence, while `AudioContext` `statechange` +
  `MediaStreamTrack` `unmute` listeners revive suspended audio on unlock. Only enable the silent
  keepalive on mobile (`isMobileDevice()`), never on desktop where it would hijack hardware media
  keys.
- On iOS (`apps/ios`), `AVAudioSession` must be `.playAndRecord` *without* `.mixWithOthers` plus
  an active zero-amplitude `AVAudioSourceNode` for `MPNowPlayingInfoCenter` / `MPRemoteCommandCenter`
  to show Lock Screen Pause/Resume/Stop controls, and `beginBackgroundTask` must wrap `finish()` so
  iOS does not suspend the process before `/stop` completes when stopped from the Lock Screen.
- On Android (`apps/android`), `LauncherActivity.SAFE_PATH` must allow single dots and `%XX`
  encoding (blocking `..` and `//`) so "Open in Hotsauce" can open saved `.md` meeting/voice-note
  paths directly in the TWA.

- **Trimming silence trips the after-call pass's own safety check in tests.** The fake live
  transcriber writes a line for every second of audio, silence included, so a trimmed
  re-transcription "hears" far fewer words than the live one and is thrown away as a failure
  (under half the live words). Tests of trimming need a live fake that hears less
  (`bytesPerSegment`), as the real service does with silence.
- **A kept gap shorter than the service's utterance split glues turns together.** With 0.5 s
  kept of a long silence, Deepgram (which ends an utterance at 0.8 s of quiet) heard speech at
  0 s and at 23 s of a call as one line, timed 0–25 s. Now each trimmed silence keeps 1.2 s,
  `utt_split` is set explicitly, and an utterance that still crosses a cut is split by its
  words' times. The fake retranscriber's `listen` mode hears words and splits utterances the
  same way, so tests catch this; its fixed one-second lines could not.
- **A fixed silence level cuts quiet speakers.** A -50 dBFS line removed a remote speaker at
  about -52 dBFS. The threshold now follows each recording's own noise floor and speech level
  (`silenceThresholdDb`), capped at -50 dBFS.
- **The live transcript had no record of where it had holes.** The live transcriber's `error`
  event carries no track and fires only for errors; drops that reconnect, audio dropped from the
  reconnect queue and a restart mid-meeting left holes silently. Keeping the mic's live lines
  (2026-12-28) needed a per-track `gap` event from `TrackStream` and `liveGaps` in the session's
  meta.json; a recovered session marks the mic gapped. A failed final flush (timeout, abnormal
  close) is a gap too, and so is a restart after Stop but before the flush was saved: Stop writes
  `liveFlushed` only once it is.
- **Markdown transcripts round times down to the second.** Rebuilding the mic's lines from the saved
  transcript put a line said at 12.8 s before a call line at 12.3 s. Carry the live segments (ms)
  into the cleanup job instead.
- **Mic-only meetings are not calls.** With no call audio, or a call track with no speech, the mic
  is the whole room (several people, not diarized), so the after-call pass still re-transcribes
  it; keeping its live lines would drop the only better transcript an in-person meeting gets.

## Kept audio retention (2026-12-28)

- **The same audio store holds more than meeting audio.** Briefcast episodes, Clips and Files share
  it, so the retention job only deletes keys that exactly match `meetings/<space>/<meeting id>/
  (me|them).wav` *and* are named by that meeting's own pointer file. Keep that filter strict and its
  unit tests hard; a looser prefix match would delete other apps' files.
- **A meeting id is a ULID, so it carries the recording time.** `idTime()` in `@hotsauce/format`
  decodes it, and the retention job uses it for the cutoff. After adding an export to
  `packages/format`, run `pnpm build:format` or server and web tests fail with "is not a function".
- **Say "removed" from the job's record, not from a date sum.** The first version had the browser
  work out "removed" from the id's age; review caught that the note would say so before the job had
  run, during the first-run grace period, or after the setting was raised. The server now answers
  from the job's own progress file (`/api/meetings/audio/status`).
- **Switching a deleting job on needs a grace period.** Without one, the first run on an instance
  deletes every old recording at once. Nothing goes for 14 days after the first run, and the note
  says when each recording will go.

## Change the meeting of a linked note (Dec 29, docs/PLAN-right-meeting.md)

- **Our own body edit looks like the member's.** Renaming the heading changes the body's blob, and
  Enhance compares that with `models.enhanced_blob` to protect edits. Update the blob in the same
  commit, but only when it matched before, or a real edit would be marked as untouched.
- **A setting shown only while unset can't be corrected.** The attach button hid once a note was
  linked, so a wrong link was permanent. Offer the change where the value is shown.
