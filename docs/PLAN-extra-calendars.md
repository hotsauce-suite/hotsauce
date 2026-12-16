# Plan: meetings from extra calendars

**Status:** building (Dec 16, 2026). Web and the Mac app (which shows the web app's Settings) get it
in the same release.

A member ticked a second Google calendar in Settings → Connections and none of its meetings showed
in Meetings. Two causes in the sync (ARCHITECTURE §7.8), neither of which said anything:

1. On a calendar other than primary, a meeting counts only when the member is a guest or the
   organizer. A meeting put on one's own second calendar names that *calendar* as organizer and
   the member only as its creator, so every such meeting was filtered out.
2. When Google refused a chosen calendar (403) or no longer found it (404), the sync quietly
   unticked it. Calendars shared as "See only free/busy" never appeared in the list at all.

Morgan's answers (Dec 16): keep "only meetings I'm invited to, organize or created" as the default
on shared calendars, with a hint saying how many are hidden; keep an unreadable calendar ticked
with a message instead of unticking it; list free/busy-only calendars greyed out with the reason.

Shared files: `apps/server/src/meetings/calendar/*`, `apps/server/src/api/calendar.ts`, the
Calendars section of Settings, `docs/ui-guide/settings.md`, the help center's Settings and Meetings
pages.

## Requirements (each maps to a test)

- X1. On an extra calendar, a meeting the member created counts as theirs, like one they organize.
  *(sync.test "counts meetings the member created")*
- X2. A chosen calendar Google refuses or can't find stays chosen; its cached meetings go, the other
  calendars keep syncing, the member's own status stays fine, and the calendar carries a plain
  problem until a later sync reads it again. *(sync.test "keeps an unreadable calendar chosen")*
- X3. The calendar list carries each chosen calendar's problem, and a chosen calendar Google no
  longer lists still appears (ticked, with its problem) so it can be unticked.
  *(integration "reports a calendar it can't read")*
- X4. Calendars shared as free/busy only are listed with `freeBusyOnly` and a problem, and choosing
  one is refused with a message saying what to ask the owner. *(integration "free/busy only")*
- X5. For a chosen calendar on "only meetings I'm invited to", the list says how many meetings on it
  the last full sync left out (`hidden`). *(sync.test "counts hidden meetings", integration)*
- X6. Settings shows each problem under its calendar, the hidden count with a one-click "Show all
  meetings", free/busy-only calendars greyed out, and which Google account's calendars are listed.
  *(SettingsRoute.test "extra calendars")*

## Mac app

The Mac app shows the web app's Settings in its window, so X6 reaches it in the same release with no
native change; links in the messages open in the browser like every other outside link.
