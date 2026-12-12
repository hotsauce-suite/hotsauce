# Needs you

## Status
Building (2026-12-11). Morgan said yes to the shape (Sunflower ideas, idea 1) and to these choices:
Done on a due task ticks it off; a Sign request in a space the
member can't open still shows, pointing at the email link; the small-updates line covers 7 days of
teammates' team docs, clips and links; the Mac count has an off switch in Settings → This Mac.

## What
A "Needs you" section at the top of Today that gathers everything waiting on the member to act,
inside Hotsauce only (no email): @mentions not yet Done, their tasks due today or overdue, Sign
requests waiting on their signature, check-ins to answer, and new answers on forms they made. Below
it, one quiet line of small updates (docs teammates changed, clips teammates recorded, links
teammates saved) with Clear all. For you stays the full list of mentions; marks are shared, so
Done or Later on a mention in one place holds in the other. The Mac app shows the count on its
Dock icon and menu bar icon, and lists the items at the top of its menu bar menu.

## Requirements
- **R1** `GET /api/needs-you?date` lists, for the member asking: mentions For you shows; their
  open tasks due on or before `date`; envelopes sent for signature where they are a signer whose
  turn it is; check-in rounds open for them and unanswered; forms they made with an answer newer
  than their last look (before any look, only answers from the last 7 days count). Each item has a key, kind, title, a line saying why, a page to open (or
  none) and when it moved. `count` is how many items there are. Tests: `needsyou/service.test.ts`.
- **R2** Order: Sign requests, check-ins, due tasks (oldest due first), form answers, then mentions
  (newest first). Tests: `needsyou/service.test.ts`.
- **R3** Done and Later work as in For you: Done hides an item until something new happens on it;
  Later hides it until 9 AM tomorrow or next Monday in the member's zone. A mention's marks are For
  you's own. Done on a due task completes the task (a repeating one moves to its next date, with
  no Undo). A due task counts from the first moment its day exists anywhere, so Later holds in
  every zone. Opening a form's answers (from Needs you, the Forms app or the Mac menu) marks it Done. Tests: `needsyou/service.test.ts`, API test.
- **R4** A Sign request in a space the member can open links to its signing page; one in a space
  they can't (a teammate's own) has no link and says to use the link in their email.
  Tests: `needsyou/service.test.ts`.
- **R5** The updates line: team docs changed by someone else, team clips recorded by someone else
  and team links saved by someone else, since the later of 7 days ago and the member's last Clear
  all. Never their own. Counts per kind, each list a click away. Clear all empties it until new
  ones arrive. Tests: `needsyou/service.test.ts`.
- **R6** Today shows Needs you above the tiles with a count in its heading; each row opens its page
  and has Done and Later. With nothing waiting it says "Nothing needs you right now" in one quiet
  line. The updates line sits under it, hidden when empty. It follows changes as Today does.
  Tests: `today/NeedsYou.test.tsx`.
- **R7** Demo data (demo.hotsauce.work) shows Needs you with a few items and updates.
  Tests: `mocks` handler test through `TodayPage.test.tsx`.
- **R8** Mac app: every 30 seconds (with its notifications check) it asks for Needs you; the Dock
  icon shows the count (none at 0), the menu bar icon shows it beside the bottle, and the menu bar
  menu has a "Needs you" section (below the app's status line) with a heading and up to 8 items, each opening its page in the window,
  plus "Open Today". A This Mac switch, "Show the Needs you count", on by default, turns the Dock
  and menu bar counts off. Tests: `DictateCoreTests/NeedsYouTests.swift`, `MacSettings` tests.
- **R9** Marks live in `.hearth/for-you.json` under keys that can never be a path or a mention's id
  (`due:`, `sign:`, `checkin:`, `form:`, `updates:all`). Tests: `packages/format/src/needs-you.test.ts`.
- **R10** One read is index-only apart from the team history walk for the updates line, which is
  read at most once a minute (or when the team head moves, after that) and shared by requests
  that arrive together, so Macs polling every 30 s and autosaves cost little. One odd name or id
  leaves out that item, never the whole list.

## Pieces
- `packages/format/src/needs-you.ts`: mark keys.
- `apps/server/src/needsyou/`: the service; `api/needs-you.ts`: the routes.
- `apps/web/src/api/needsYou.ts`, `apps/web/src/apps/today/NeedsYou.tsx`, a store shared with
  For you's refresh.
- `apps/dictate-mac`: `DictateCore/NeedsYou.swift` (path, decode, labels), the poller, Dock and
  menu bar.

## Not now
Email, chat messages. Reminders for people waiting on the member became `docs/PLAN-waiting.md`.
