# Plan: a calmer All apps panel, grouped by purpose

**Status:** in progress (Dec 10, 2026). Morgan picked option A on the options page and said yes to every recommendation.

Morgan found the All apps panel overwhelming: 30 tiles for 18 apps (his 12 pins, then every app
again), all in the same dark tile. Now each app shows once, in four groups by purpose, with a
search box on top. The phone's Apps sheet gets the same groups and search. The Mac app shows the
web panel, so it gets the change with no Mac code.

## Requirements (each maps to a test)

1. Every app and link sits in exactly one group: Your day (Today, For you, Briefcast); Make (Docs,
   Notes, Tables, Boards, Forms); Talk and record (Meetings, Chat, Check-ins, Clips, Dictate);
   Organize (Tasks, People, Files, Links, Sign). An app missing from the list still shows, at the
   end of Organize, so a new app never disappears. *(groups.test)*
2. Search keeps the apps whose name or label has a word starting with what was typed, keeps their
   group headings, and hides empty groups; with no match it says so. *(groups.test, Launcher test)*
3. The desktop launcher shows each app once (no "Your pinned apps" grid). Pinned apps carry a small
   dot. The search box has focus when it opens; Enter opens the first match. *(AppRail.test)*
4. "Edit pins" shows the rail's order on top (drag or Alt+arrow to reorder, click to unpin) and turns
   every grouped tile into a pin toggle, as before. *(AppRail.test; e2e app-rail)*
5. Each group's icons carry its own soft colour on the dark tile, in light and dark looks; the open
   app keeps the ember highlight. *(groups.test: every group has a tone)*
6. The phone Apps sheet shows the same search and groups, keeps the recording dot and the For you
   count, and Edit tab bar keeps working. The search box does not take focus on a phone (no
   keyboard popping up). *(AppRail.test phone; AppsSheet.test; e2e mobile)*
7. Help pages, demo and screenshots describe the new panel. *(manual; listed in the PR)*

## Shared files touched

`apps/web/src/components/Launcher.tsx`, `apps/web/src/components/AppsSheet.tsx`, new
`apps/web/src/apps/groups.ts` and `apps/web/src/components/AppGroups.tsx`, `styles/tokens.css`
(four tone colours). No server, settings or schema change.
