# Who's waiting on me, with nudges

## Status
Building (2026-12-12). Sunflower ideas, idea 2; the owner said yes to the shape on 2026-12-11.
The five choices below are the recommended answers, put to the owner on 2026-12-12: a reply is a
comment on the item (or finishing the task); a task with a due date comes back only once that date
has passed; Nudge posts a set line in one click; the clock starts over after a nudge, with no cap;
workdays are Monday to Friday in the member's zone.

## What
Two directions of "waiting", worked out from what is already in the team space (comments and
tasks), nothing new stored but the member's own marks:

- **Waiting on you**: a teammate @mentioned you and you haven't commented on that item since, or a
  teammate assigned you a team task that is still open.
- **You're waiting on**: you @mentioned a teammate and they haven't commented on that item since,
  or you assigned a teammate a team task that is still open.

When something you're waiting on has had no reply for 3 workdays, it comes back to you in **Needs
you** on Today (and in the Mac app's menu bar list) with a **Nudge** button. Nudge adds a polite
comment that @mentions them, so they get it like any mention: a notification (on the Mac too) and
a line in their For you. Ask and connected AI tools get a `list_waiting` tool for both directions,
and a built-in recipe, "Who's waiting on me?", uses it (it appears in the Mac app's Recipes
submenu like every recipe).

## Requirements
- **R1** A reply is a comment on the item by the person waited on, written after the newest
  comment by the waiter that names them; finishing a waited-on task ends the wait. Naming yourself
  is never a wait. Tests: `waiting/service.test.ts`.
- **R2** `Waiting.list(principal)` answers both directions, oldest wait first: each entry has the
  item, its title, a page to open, the other person (email and name), when the wait began, the
  waiter's last words (for a mention) and whether it is a mention or a task. A task waited on both
  ways (assigned and mentioned) is one entry, dated by the later. Tests: `waiting/service.test.ts`.
- **R3** Workdays: Monday to Friday after the day the wait began, up to and including the member's
  date, in the member's zone (UTC when the device doesn't say). A wait is ready to nudge at 3. A
  task with a due date is ready only once that date is before the member's date; a mention or nudge
  made after that starts the 3 workdays again. Only waits between current members count. Tests:
  `packages/format/src/waiting.test.ts`, `waiting/service.test.ts`.
- **R4** Needs you lists each wait ready to nudge as kind `waiting`, after mentions, under the key
  `wait:<item id>:<email>`, with "Waiting on Name for N workdays". Done hides it until the wait
  moves (a newer mention); Later works as elsewhere. Tests: `needsyou/service.test.ts`.
- **R5** `POST /api/needs-you/:key/nudge` adds, as the member, a comment on the item: "@Name, a
  gentle nudge on this one when you get a moment." (the mention resolves to that person), so the
  usual push and For you follow and the wait starts over. A wait that has ended answers 404.
  Tests: `needsyou/service.test.ts`, API test.
- **R6** Today: a waiting row shows Nudge beside Done and Later; Nudge takes the row off and says
  "Nudged Name". Tests: `today/NeedsYou.test.tsx`.
- **R7** MCP and Ask: `list_waiting` (read-only), `direction` `on_me`, `on_others` or `both`
  (default), each entry with its workdays, `readyToNudge` and app link. Tests: `mcp` tool test.
- **R8** A starter recipe "Who's waiting on me?" asks Ask to use `list_waiting`. Tests:
  `packages/format` recipes test.
- **R9** Demo data shows a waiting row with Nudge. Tests: through `TodayPage.test.tsx`.
- **R10** Mac app: the menu bar list labels a waiting item "Waiting" and opens its page; the nudge
  reaches the other person as the usual mention notification. Tests: `NeedsYouTests.swift`.
- **R11** One read is index-only: one query for the comments on items the member wrote in or was
  named in, one for team tasks.

## Pieces
- `packages/format/src/waiting.ts`: workdays, the `wait:` key (via `needsYouKey`).
- `apps/server/src/waiting/`: the service; Needs you uses it; `mcp/tools/waiting.ts`.
- `apps/web/src/apps/today/NeedsYou.tsx`: the Nudge button; `api/needsYou.ts`: `nudge`.
- `apps/dictate-mac/Sources/DictateCore/NeedsYou.swift`: the label.

## Not now
Email and chat, holidays, a cap on nudges, nudging from Ask (Ask lists; Today nudges). A task keeps
no record of who assigned it or when, so a task wait runs from when the task was made and is
waited on by whoever made it, even if someone else reassigned it later.
