# Attach a voice note to a calendar meeting

## Status

- **State:** Shipped (2026-12-16)
- **Owner:** Morgan (product)
- **Scope:** Server `POST /api/meetings/attach`, web **Attach to a meeting** picker on voice notes and unattached meeting notes, MSW mock, unit/integration/E2E tests, and UI guide.

## Problem

Voice notes recorded in Dictate (`template: voice-note`) are already stored as meeting notes with a transcript and raw notes, but they have no `calendar_event_id`, `calendar_series_id`, or meeting attendees. If you record a voice note for a meeting instead of clicking "Record" from Meetings, it won't show up under Recent meetings coverage, won't feed into Meeting prep or recurring series context, and won't appear on attendees' People pages.

## Requirements

- **R1:** Any voice note (or unattached meeting note) can be attached to a calendar event via `POST /api/meetings/attach`.
- **R2:** Attaching patches frontmatter in place (`calendar_event_id`, `calendar_series_id`, `title`, `date`, `attendees`, `companies`, and `template` defaulting from `voice-note` to `general`) without touching the body or transcript.
- **R3:** Once attached, the note behaves identically to a note recorded from that meeting: it shows in Recent meetings coverage, Meeting prep, recurring series history for Enhance, People history, and calendar-linked views.
- **R4:** Attaching from the UI immediately re-enhances an unedited note with the meeting template and calendar context (while still guarding manual edits with 409).
- **R5:** Works on desktop, Mac app WKWebView, and phone viewports.

## Slices

1. **Server (`attachMeeting` + `POST /api/meetings/attach`)**: frontmatter patch, `findEvent` with explicit `at`, `assertUnedited` skipping `meetings: attach` commits, unit & integration tests.
2. **Web (`AttachToMeetingButton` + picker dialog + MSW mock)**: calendar picker sorted by proximity to the note's time with search filter, wired into `VoiceNoteActions` and `MeetingHeader`, web & E2E tests.
3. **Docs & UI guide**: `docs/ui-guide/dictate.md`, `docs/ui-guide/meetings.md`, `docs/STATUS.md`, `docs/ARCHITECTURE.md`, `docs/learnings/meetings.md`.
