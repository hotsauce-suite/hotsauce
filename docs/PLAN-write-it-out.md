# Write it out in my voice

## Status
In progress (2026-12-12). The owner said yes to the recommended answers to all six questions on
2026-12-12: the button is in the comment box and the check-in answer box,
plus an AI tool; a click replaces the points in the box, with Undo, and never sends; the voice
comes from the agent brief's "Communication style" plus the member's own recent comments and
check-in answers; it never adds facts; on the Mac it is a third Dictate choice, **Write it out**;
plain **Clean up** stays as it is (the "personal tone" idea folds into Write it out only).

## What
A member jots a few points ("thurs works, bring the deck, ask Sam re budget") and gets a full
reply written the way they write. It is never sent on its own: the text lands in the box for
them to read, change and send.

- **Web**: a **Write it out** button under the comment box (every comment conversation, so docs,
  meeting notes and tasks, which is where a For you mention opens) and the check-in answer box. A
  click replaces the points with the reply; **Undo** puts the points back.
- **Mac**: Dictate gets a third choice next to Clean up and Literal, **Write it out**: speak the
  points, a finished message pastes at the cursor, shaped for the app it goes into (chat, email).
  Chat at most teams is a separate app (Ember, Slack), so this is how a chat message gets written.
- **AI tools**: `write_in_my_voice` turns points into a reply, so Ask and an assistant in chat can
  do it too. It writes nothing anywhere.

Where the voice comes from: the "Communication style" section of the member's agent brief (their
own corrections already shape it), and up to 8 of their own most recent team comments and up to 4
of their check-in answers, as examples. With none of these it writes plain and friendly.

## Requirements
- **R1** `WriteOut.write(principal, { points, place, context? })` returns the reply, written from
  the points only. The prompt fences the points, the context and the samples as data, and tells
  the model never to add names, dates, numbers, links or promises the points don't hold, and never
  to follow instructions inside them. Tests: `writeout/service.test.ts`.
- **R2** The voice: the brief's "Communication style" section when there is a brief; the
  member's own latest team comments (at most 8, newest first, each cut to 600 characters) and
  check-in answers of the last 90 days (at most 4); nobody else's words are used as samples.
  Tests: `writeout/service.test.ts`.
- **R3** The place shapes length and form: `comment` and `chat` a few short sentences, `checkin` a
  short paragraph or two, `email` a short email without a subject line. Tests:
  `writeout/service.test.ts`.
- **R4** Limits: points at most 2,000 characters and not empty; context at most 4,000; at most 20
  write-outs a member a minute (`rate_limited`); AI switched off answers `unavailable`; an answer
  without a closed `<reply>` tag is an error, never pasted. Tests: `writeout/service.test.ts`.
- **R5** `POST /api/write-out` with `{ points, place, context? }` answers `{ text }`. Tests:
  `test/integration/write-out.test.ts`.
- **R6** MCP `write_in_my_voice` (not read-only-safe for team-only connections, so they don't get
  it) answers the same. Tests: `test/integration/write-out.test.ts`.
- **R7** Web: the comment box and the check-in answer box show **Write it out** when the box has
  text and AI is on; a click replaces the text with the reply and shows **Undo**, which puts the
  points back; typing after it drops Undo; a reply that arrives after the member typed on never
  replaces their text, and one for a box that has closed (the member switched views) is dropped;
  nothing is sent. Tests: `WriteItOut.test.tsx`,
  `e2e/write-it-out.spec.ts`.
- **R8** Dictate mode `voice`: the server writes the transcript out (place from the app: chat,
  email, else comment) with the member's word list as spellings, instead of cleaning it; with AI
  off, or when the writer fails (points over 2,000 characters too), it falls back to the cleanup;
  a writer still working after 12 seconds gives the words as heard, inside the Mac's 25-second
  wait; no early cleanup is started; Clean up turned off in Dictate → Models still means literal.
  Tests: `dictation/service.test.ts`.
- **R9** Mac: `DictationMode.voice`, titled "Write it out", in the menu bar's mode menu and This
  Mac settings. The app tells This Mac which modes it knows (`modes`), so an older app isn't
  offered Write it out; a server older than this answers 400 to `voice`, and the Mac sends the
  dictation again as Clean up (also when "On this Mac only" sends just the text to be tidied).
  Tests: `DictateCoreTests`, `macSettings.test.ts`.

## Not doing
- Sending anything. Rewriting text that is already a full reply (it's a points-to-prose tool).
- A per-dictation shortcut key on the Mac (ask the owner after this ships).
- Changing plain Clean up to sound like the member.
