# Plan: Meeting prep on Coming up

## Status

2026-12-08: built on the recommended answers (thread "Build meeting prep on Coming up"; idea #1 on
the Granola ideas list the owner said yes to, after Recipes). Web, server and Mac app in one PR.

## What it is

Click an upcoming meeting under Coming up on Meetings home and a prep card opens under it: what you
last decided with these people, what's still open with them, docs that name them, and a line on
anyone from outside. Every line links to its source. It is read from the index, the task list and
People, with no model call, so it opens at once and never makes anything up. "Ask for a fuller
brief" hands the meeting to Ask (⌘J) for a written, cited brief.

The web card leads with up to three agenda points from explicit invite lines and the latest matching
note. It asks what changed when only prior context is available. Open commitments link to their
notes and repeated wording appears once in the checklist. Attendee tasks stay collapsed because
they may be about another meeting. The fuller brief asks for cited owners, dates and decisions.

## Decisions

- **Inline, not a page**: the row's title toggles the card; `?prep=<event id>` opens one.
- **No AI in the card**; the AI brief is a button that runs a recipe-style question in Ask.
- **Earlier meetings**: up to 3 notes dated before the event, from spaces the member reads (and the
  same rule picks Today's "Last time" line). The same calendar series first (covering recurring 1:1s
  and syncs), then the same non-generic subject with a shared relevant attendee: outside guests when
  the event has outside guests (so internal teammates who attend many calls together never
  cross-match different guests), or internal-only notes with a shared teammate when internal-only.
  Newest first within each group; skip conflicting series and empty or greeting-only transcript
  notices before counting notes. One event's copy in two spaces counts once.
- **What was decided**: the lines under a Decisions heading (also "What we decided", "Agreed",
  and "Next steps" for templates without a Decisions section), up to 3; "None recorded." is none.
  A note with none shows its first line instead.
- **Open with them**: open tasks assigned to someone in the meeting (tasks only go to members);
  the member's own tasks from those notes; the member's own tasks naming a guest by first name.
  Plus unticked `- [ ]` items still in those notes.
- **Docs**: docs naming an attendee by full name (FTS phrase), up to 3.
- **Outside guests**: attendees who aren't members or on the organization's domains: company
  (none for personal mail), meetings together, last one, first line of their People About note.
  No web research: it would send guest names to an outside service.
- **One line** for reminders: "Last time: <first decision, else first line> · N open tasks", or
  "First meeting with them". Empty when there's nothing to say.
- **Mac app**: the reminder's body gets the line on a second line; the "Take notes" call card
  that replaces a reminder shows it under the app name.

## Requirements

- R1. `GET /api/calendar/prep?event=&at=` returns the event, earlier meetings with their
  decisions, open tasks, action items, docs, guests and the line. [integration meeting-prep]
- R2. Series first, then matching subjects with shared people, newest within each group, at most 3. [integration meeting-prep]
- R3. Tasks, action items and docs as above. [integration meeting-prep]
- R4. A guest line per outside attendee; first meeting says so; personal mail has no company.
  [integration meeting-prep]
- R5. Only what the member can read. [integration meeting-prep]
- R6. Unknown event 404; bad input 400. [integration meeting-prep]
- R7. Clicking a Coming up meeting toggles its card; links go to the note, task, person and doc;
  `?prep=` opens one. [PrepCard.test]
- R8. "Ask for a fuller brief" opens Ask with the meeting, attendees and a request to cite.
  [PrepCard.test]
- R9. Nothing on file says so; a failed load says so and still offers Ask. [PrepCard.test]
- R10. The web push reminder's body carries the line; a failing prep leaves it out.
  [reminders.test]
- R11. The Mac app reads the line strictly from `/api/calendar/prep`, adds it to the reminder,
  and the call card shows it. [SuiteRouterTests prepLine*, reminderBody*]
- R12. Decisions parsing and the one line. [people/prep.test]
- R13. The demo (demo.hotsauce.work) has prep for its upcoming meetings. [mocks, PrepCard.test]
