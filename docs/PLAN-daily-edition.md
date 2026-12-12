# Daily Edition

## Status
Building (2026-12-12). Sunflower ideas, idea 4; the owner said yes to building it on 2026-12-11.
Built on the recommended answers put to the owner on 2026-12-12 (Q1 to Q5 below); change this
block if he answers differently.

## What
Each morning, one calm page in Links made from what the member saved but hasn't read: a two-line
gist per page, grouped under a few topics, with **Read** on each and one **Archive the rest** at
the foot. It is a tab in Links ("Edition"), next to Unread, which Links still opens on. A quiet
notification at the member's hour (7 AM by default, their zone) opens it, on the web and in the
Mac app, only when there is something to read.

Decisions (2026-12-12, recommended answers):
- **Q1** In it: links the member saved themselves (any space), not done and not read to the end
  (95%), newest first, at most 12. Teammates' saves stay out.
- **Q2** The gist is the link's existing summary (else its description): no new AI call per page.
  One small AI call per member per morning puts the pages under 2 to 4 topics; with no AI key, or
  3 pages or fewer, they group by their first tag ("More to read" for the rest).
- **Q3** Archive the rest marks done every page in today's edition the member hasn't opened. Pages
  they've started stay. An Undo shows for a few seconds; no "are you sure".
- **Q4** Every day, weekends too, at 7 AM in the member's zone unless they pick another hour on the
  page; the notification has an off switch beside the hour.
- **Q5** A tab "Edition" in Links, second after Unread (the open tab is always the first, per
  `e2e/consistency.spec.ts`); the notification and the Mac app's Go → Daily Edition
  open `/links?view=edition`.

Storage: one JSON file in the member's personal space, `.hearth/edition.json`:
`{ schema: 1, settings: { hour, notify }, edition: { date, generated, topics: [{ name, items:
[{ space, id }] }] } | null }`. Each morning overwrites `edition`; Git keeps the old ones. The
morning schedule is volume state like Briefcast's (`DATA_DIR/edition/members.json`).

## Requirements
- **R1** The edition file parses leniently (anything not understood reads as defaults: hour 7,
  notify on, no edition), serializes stably, and clamps the hour to 0–23. Tests:
  `packages/format/src/edition.test.ts`.
- **R2** Picking (pure, `pickEditionLinks`): the member's own saves, not archived, not read to 95%,
  ready (not waiting, fetching or failed), newest first, at most 12. Property tests:
  `packages/format/src/edition.test.ts`.
- **R3** Grouping (pure): `groupByTag` puts each page under its first tag in first-seen order, the
  untagged under "More to read"; `parseTopicAnswer` reads the AI's JSON and places every page
  exactly once (unknown or repeated indexes dropped, missed pages under "More to read"), at most
  4 topics, names cut to 40 characters. Property tests: `packages/format/src/edition.test.ts`.
- **R4** `GET /api/links/edition?tz` answers `{ date, generated, topics: [{ name, links:
  [LinkView] }], settings }` for the member's local day; it makes today's edition first when the
  file has none for today (one AI call at most), and enrols the member for mornings. Links deleted
  since drop out; done and read ones stay, marked. `POST /api/links/edition/refresh` makes it again
  now. Tests: `apps/server/test/integration/edition.test.ts`.
- **R5** `POST /api/links/edition/archive-rest` marks done the edition's pages that aren't done and
  that the member hasn't opened, and answers the ones it changed (`{ archived: [{ space, id }] }`)
  for Undo, which uses the existing `PATCH /api/links/:space/:id`. Tests:
  `apps/server/test/integration/edition.test.ts`.
- **R6** `PUT /api/links/edition/settings { hour?, notify? }` saves the member's hour and switch.
  Tests: `apps/server/test/integration/edition.test.ts`.
- **R7** Mornings: every 15 minutes the server looks at each enrolled member; once a day, from their
  hour (until 5 hours later), it makes the edition if today's isn't there and, when it has pages
  and notify is on, sends one notification ("Your Daily Edition", "6 pages: Biosecurity, AI and
  one more", `/links?view=edition`, tag `edition-<date>`). Tests:
  `apps/server/test/integration/edition.test.ts` (fake clock, fake push).
- **R8** Web: Links has an Edition tab next to Unread. It shows the day, "6 pages · about 40 min", each
  topic with its pages (title to the reader, site and reading time, the gist in two lines, Read and
  Mark done), done/read pages dimmed, Archive the rest with an Undo toast, the hour picker and
  notify switch, **Make it again** (the refresh), and an empty state ("Nothing waiting. Enjoy the quiet."). Tests:
  `apps/web/src/apps/links/edition.test.tsx`.
- **R9** Mac app: Go → Daily Edition opens `/links?view=edition`; the notification opens there in
  the app (existing server notifications). Tests: `apps/dictate-mac/Tests` (menu path).
- **R10** Demo: the Edition tab works on sample data. Docs: STATUS, ARCHITECTURE §23, UI guide,
  help center, landing page's Links window. Journey: `e2e/links-edition.spec.ts`.

## Not in this slice
Newsletters by email (still planned for Links), an MCP tool for the edition, a Today tile.
