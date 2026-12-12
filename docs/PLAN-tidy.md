# Tidy suggestions

## Status
Building (2026-12-12). Sunflower ideas, idea 6. The owner said yes to the recommended answers
(Q1 to Q6 below) on 2026-12-12.

## What
Links, Tasks and Files each notice their own clutter for the member looking ("14 pages unread for 2
months") and put it away only when the member confirms. Nothing is put away quietly: a quiet line
at the top of the app offers a **Review**, which lists every item ticked; the member unticks what
to keep and presses one button. An **Undo** shows for a few seconds, and **Recently tidied** in the
app's ⋯ menu brings any batch of the last 30 days back. The Mac app shows the same screens, so the
same ⋯ menu.

Decisions (2026-12-12):
- **Q1 Links**: the member's own saves, not done, never opened, saved 60+ days ago. Archive marks
  them done, so they sit in Links' Archive tab.
- **Q2 Tasks**: open tasks the member made, with no due date, not repeating, not assigned to
  someone else, made 30+ days ago (tasks keep no "last changed" date). They go to the trash.
- **Q3 Files**: exact duplicate copies (same bytes) the member uploaded into the same space; the
  oldest copy stays. Files keeps no "last opened" date, so age isn't a fair test.
- **Q4** The line shows at the top of the app when 5 or more items qualify; "Tidy up…" sits in
  the app's ⋯ menu at any count. Not on Today or Needs you.
- **Q5** Review lists everything ticked; one button ("Archive 14", "Move 6 to Trash"). **Not now**
  hides the line for 30 days.
- **Q6** Undo for a few seconds, and **Recently tidied** (30 days) with **Bring back** per batch.

Storage: one JSON file in the member's personal space, `.hearth/tidy.json`:
`{ schema: 1, snoozed: { links?: iso }, runs: [{ id, app, at, items: [{ space, id, title,
trash? }], undone? }] }`. A trashed task or file records where it went (`trash`), which is how it
comes back. Batches older than 30 days drop out of the file (Git keeps them).

## Requirements
- **R1** The tidy file parses leniently (anything not understood reads as empty), serializes
  stably, prunes batches past 30 days and passed snoozes. Tests: `packages/format/src/tidy.test.ts`.
- **R2** The rules are pure: `staleLinks`, `staleTasks`, `duplicateFiles` (property tests: every
  pick passes the rule, every rule-passer is picked; exactly one copy of each group stays).
  Tests: `packages/format/src/tidy.test.ts`.
- **R3** `GET /api/tidy/:app` (links, tasks, files) answers `{ app, label, verb, items: [{ space,
  id, title, detail }], show }`; `show` is 5 or more and not "Not now". Tests:
  `apps/server/test/integration/tidy.test.ts`.
- **R4** `POST /api/tidy/:app { items }` puts away only items that still match the rule (others
  are skipped and counted), records one batch, answers `{ run, skipped }`. Tests: same file.
- **R5** `POST /api/tidy/runs/:id/undo` brings a batch back: links unarchived, tasks and files
  moved back from the trash (`Tasks.restoreFromTrash`, `Files.restoreFromTrash`). Twice is
  harmless. Tests: same file.
- **R6** `POST /api/tidy/:app/not-now` hides the line for 30 days; `GET /api/tidy/runs?app`
  lists the last 30 days' batches. Tests: same file.
- **R7** Web: `TidyLine` at the top of Links, Tasks and Files; `TidyDialog` (ticked list, one
  button, Not now); Undo toast; ⋯ menu items "Tidy up…" and "Recently tidied". Tests:
  `apps/web/src/components/tidy/tidy.test.tsx`.
- **R8** Demo: the dialog works on sample data. Docs: STATUS, ARCHITECTURE, UI guide, help center,
  landing page's Links/Tasks/Files windows.

## Not in this slice
An MCP tool for tidying, notes and boards, a Today tile.
