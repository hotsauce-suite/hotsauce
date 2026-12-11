# Plan: more tiles for Today

**Status (2026-12-11):** building. Bug fixes from the same ask (snow over the Add tile menu, "Sky Sky") shipped in #289.

Owner's answers, 2026-12-11: one Quick actions tile rather than one tile per button; build Reading
list, Briefcast, A highlight to revisit and Pinned note (not Recent clips, which Recent files
covers); Quick actions joins the default Today for members who haven't arranged theirs.

The Add tile menu lists only tiles not on the page yet (plus repeatable ones), so a short menu
means the member already has the rest. That stays.

## Requirements

- **R1 Quick actions.** A tile with a row of buttons: Start meeting, Dictate, Record a clip, New
  doc, New note, Ask. In Edit Today the tile shows a tick box per button; the choice is saved with
  the layout, always in that order. None ticked is allowed and says how to pick.
- **R2** A new Quick actions tile shows Start meeting, Dictate, New doc and Ask.
- **R3** The default Today (a member who hasn't arranged theirs) has Quick actions at the top of
  the right column. Saved layouts are untouched.
- **R4** The buttons do exactly what the same Command-K entries do: Start meeting opens
  Meetings' start page (in the Mac app that records with the Mac's own capture), Dictate starts a
  voice note, Record a clip opens the recorder, New doc opens an untitled doc in the space
  that is open, New note opens the Notes box, Ask opens the assistant. Quick actions changes no
  recording code.
- **R5 Reading list.** Saved links not yet finished (unread view, less than 95% read, newest first, up to 8), each
  with its site and how far the member has read; a link opens it where they stopped. Empty: how
  to save one.
- **R6 Pinned note.** A tile that shows one note, chosen like a board (a picker until chosen,
  pinned notes first); it may be added more than once. A checklist's items can be ticked on
  Today and save to the note. A deleted or trashed note says so and offers to choose another.
- **R7 Briefcast.** The latest episode: its title and date, a player when it has audio, and a
  link to read it. None yet: when the next one is ready.
- **R8 A highlight to revisit.** One of the member's Links highlights, a different one each
  day (stable within a day), with its note and the link it came from. None: how to highlight.
- **R9** Each new tile appears in Add tile with a one-line description, works on a phone, and in
  the Mac app (which shows the web app).
- **R10** The demo at demo.hotsauce.work shows Quick actions, Reading list and A highlight to
  revisit on Today, and offers the rest in Add tile. (Briefcast there is empty until "Make today's" on its page.)

## Slices

1. Format: tile kinds, settings, default (R1–R3, R6 storage). Tests in `packages/format/src/today.test.ts`.
2. Web: Quick actions (R1, R2, R4), then Reading list (R5), Pinned note (R6), Briefcast (R7),
   Highlight (R8). Tests in `apps/web/src/apps/today/tiles/QuickTiles.test.tsx`.
3. Demo data, help center, landing page copy, STATUS.md (R10).

## Shared files touched

`packages/format/src/today.ts` (the layout schema; old layouts still parse), `apps/web/src/apps/today/TodayTiles.tsx`.
