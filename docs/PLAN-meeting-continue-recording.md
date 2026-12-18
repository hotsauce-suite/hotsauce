# Plan: Continue recording on a finished meeting

## Problem
When a call drops and restarts a few minutes later, or when someone stops a meeting or voice note too early, starting a new recording creates a separate meeting note with a split transcript and summary. Users want to pick up right where the meeting left off inside the same note.

## Goal
Add a **Continue recording** action on any editable finished meeting note (including voice notes) that starts a live capture session targeting that existing note, appends the new transcript under a `--- Resumed ---` divider with monotonic timestamps, preserves existing raw notes, updates `duration_min`, and automatically refreshes the AI summary only if the note hasn't been manually edited.

## Requirements
- **R1 — Start a continuation session (`sessions.ts`, `session-store.ts`, `api/meetings.ts`):**
  - `POST /api/meetings/sessions` accepts optional `resume: { space, path }`.
  - Validates the caller has access to `space`, `path` is a writable path pointing to an existing meeting note, no after-call cleanup is currently running on that note, and no other open session is already continuing the same note.
  - Binds the session to that meeting's space, title, template, attendees, companies, and vocabulary, recording `resumeTarget` in `SessionMeta` (including `timeOffsetMs` from the end of the existing transcript).
- **R2 — Append on Stop without losing data (`sessions.ts`, `files.ts`):**
  - On Stop, appends final new segments (deduplicated with `dropEchoes` and shifted past the last existing timestamp) to the existing `.transcript.md` after a `--- Resumed ---` divider.
  - Appends any new typed raw notes onto `.hearth/meetings/raw/<id>.md` rather than overwriting prior notes.
  - Patches `duration_min` in the existing note's frontmatter while keeping the note body untouched, committing all updates in a single `meetings: continue "<title>"` commit.
  - If the original note was moved or deleted while recording, falls back to saving as a new meeting so audio and transcript are never lost.
  - Skips overwriting the existing transcript via after-call retranscribe cleanup or overwriting prior kept-audio pointers.
- **R3 — Safe re-enhancement (`enhance/note.ts`, `MeetingHeader.tsx`):**
  - `assertUnedited` skips `meetings: continue ` (alongside `meetings: attach `) when checking never-enhanced notes; already-enhanced notes hash `parsed.body` only, so frontmatter `duration_min` updates preserve unedited status.
  - Stopping a continued recording returns to the meeting note with `state: { enhance: true }`: unedited notes automatically re-enhance with the combined transcript; manually edited notes return `409 conflict` and display the existing **Re-enhance anyway** / **Keep my edits** confirmation banner.
- **R4 — Web UI & Demo parity (`MeetingHeader.tsx`, `StartMeeting.tsx`, `LiveMeeting.tsx`, `TranscriptPanel.tsx`, `mocks/`):**
  - Add **Continue recording** button to `MeetingHeader` (saves pending edits first, disabled offline or while enhancing).
  - `StartMeeting` recognizes `resumeSpace` + `resumePath` query params, shows `"Continue recording"` with the existing meeting title, hides the template picker, and submits `resume` on Start.
  - `TranscriptPanel` renders a subtle `"Resumed"` divider where `--- Resumed ---` appears in the transcript.
  - Update MSW `fakeMeetings` + `meetingHandlers` so `demo.hotsauce.work` supports the full flow.

## Verification
- Server unit tests (`sessions.test.ts`, `enhance.test.ts`): resume appends `--- Resumed ---` with monotonic timestamps, preserves raw notes, increments `duration_min`, refuses concurrent continuation or missing access, auto-enhances when unedited, refuses with `409` when manually edited.
- Web component tests (`MeetingNote.test.tsx`, `StartMeeting.test.tsx`) + Playwright E2E test covering the full click-to-resume → record → stop → verify combined transcript flow.
