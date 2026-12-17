# Active Meeting Button in the Left App Rail

**Date:** 2026-12-17
**Size:** Small change

## Intent & Why

When someone leaves a live recording to check a doc, task, or past meeting note, there is currently no obvious one-click anchor in the left navigation to jump straight back to the active meeting. The Meetings icon only gets a small dot (and clicking it goes to Meetings home or the last visited Meetings page, not the live recording), which makes navigating away during a live meeting feel scary.

A dedicated, unmistakable button pinned at the top of the far-left app rail gives users constant reassurance that their recording is still running and a guaranteed one-click path back from anywhere in Hotsauce.

## Goals, Non-Goals, Anti-Goals

- **Goals:**
  - Always show a dedicated one-click return button in the far-left desktop app rail while a meeting is actively recording or paused.
  - Keep it pinned above the scrolling pinned-apps list so it never scrolls out of sight and stays visible even if Meetings isn't pinned or the inner sidebar is collapsed.
  - Show live recording state at a glance (lit ember coal dot while recording, ash dot while paused, plus elapsed timer; plus meeting title in the wide rail and tooltip).
  - Keep the regular Meetings app icon free for browsing past meetings while recording.
- **Non-Goals:**
  - Removing the existing top `RecordingIndicator` strip (it still serves mobile, where there is no left rail, and acts as an extra safeguard on desktop).
  - Changing the Meetings sidebar ("New meeting" button stays as-is).
  - Cross-tab/cross-device active-session polling (uses the existing in-window `useLive()` state, matching the top strip and Meetings dot).
- **Anti-Goals:**
  - Layout jitter when clicking back and forth between the live meeting and other apps (the button stays in place while on the live page, marked active).
  - Turning a Dictate voice note into a misleading "meeting" shortcut (if a live session is a voice note, either skip the meeting button or link to `/dictate/voice`—left to builder, see below; default: only show for meetings, or route voice notes to `/dictate/voice` cleanly).
  - Distracting motion that breaks Hotsauce's calm recording aesthetic (use the existing `.rec-dot` / `.rec-dot-live` coal glow rather than aggressive pulsing animations).

## Constraints

- Fits both desktop rail widths: narrow (`3.75rem` / `w-13.5`) and wide (`12.5rem` / `w-[calc(100%-1rem)]`).
- Participates cleanly in the rail's existing arrow-key / Home / End keyboard navigation (`moveInRail`) and `useRailTip` hover tooltips.
- Does not pull heavy audio/controller code into the entry chunk (reads from `liveState.ts`, like `AppRail` already does).
- Must keep support materials current per `CLAUDE.md` (check UI guide / help docs if they describe navigating back to a live recording).

## Approaches Considered

1. **Option 1 — Dedicated button pinned at the top of the far-left app rail *(Picked)***
   - Appears right below the Hotsauce logo (above the scrolling app list) whenever a meeting is recording or paused, and disappears when stopped.
   - *Trade-off:* Shifts pinned app icons down by one slot while a meeting is live, in exchange for one unmistakable, always-visible anchor across every app without touching how the Meetings icon works.
2. **Option 2 — Far-left rail button + replace "New meeting" in the Meetings sidebar**
   - Same as Option 1, plus swaps the Meetings sidebar's top "New meeting" button for a "Return to meeting" button while live.
   - *Trade-off:* Removes a dead-end button inside Meetings, at the cost of showing two return buttons side-by-side whenever you're browsing past meetings.
3. **Option 3 — Reuse the Meetings rail icon + replace "New meeting" in the Meetings sidebar**
   - No new item in the far-left rail; clicking the Meetings icon (with its dot) jumps to the live meeting, and the Meetings sidebar button returns to it.
   - *Trade-off:* Zero rail shift, but still easy to miss from Docs/Tasks, invisible if Meetings isn't pinned, and blocks one-click access to Meetings home during a call.

**Why Option 1 was picked:** Morgan agreed with Option 1—one unmistakable, permanent spot across the entire app directly solves the fear of losing the live meeting without duplicating buttons side-by-side.

## What's Decided

- **Placement:** Desktop vertical `AppRail`, pinned right below the logo toggle (`RailToggle`) and above the scrolling `RailApps` list, so it is always visible regardless of pinned apps, scroll position, or sidebar visibility.
- **When it shows:** Whenever a meeting is actively `recording` or `paused` in `useLive()`. Disappears once the meeting stops.
- **Target:** Always navigates directly to `/meetings/live/:id` for the active meeting.
- **Narrow rail appearance:** Highlighted pill/button (`bg-ember-wash` / subtle ember border) with the `.rec-dot` (`.rec-dot-live` when recording), mic icon, and ticking elapsed clock (tabular monospace digits). Hover tooltip shows the meeting title and status (e.g. `Return to Acme sync` / `Recording · 04:12` or `Paused`).
- **Wide rail appearance:** Highlighted row with `.rec-dot`, truncated meeting title (fallback "Live meeting"), and ticking elapsed clock on the right.
- **When already on the live page:** Stays rendered in the same slot with `aria-current="page"` and active styling so the rail never shifts as the user switches away and back.
- **Existing Meetings icon dot:** Keep or drop? *My call:* Keep the Meetings icon working normally (navigating to Meetings) and drop the redundant tiny dot on the Meetings icon only on the desktop rail (or keep it on mobile's `AppsTab` where there is no desktop live button) — wait: keeping the Meetings rail dot on desktop doesn't hurt, OR dropping it avoids double indicators on desktop. Check existing tests (`AppRail.test.tsx`) and keep existing behavior intact unless it visually clashes; keeping the existing `rail-recording` dot on Meetings preserves backward compatibility with existing tests and clearly shows which app owns the recording.

## What's Left to the Builder

- Exact visual polish (padding, border opacity, focus ring, long `1:02:15` timer fit in narrow rail).
- Voice-note handling: tag `LiveSnapshot` with `voiceNote?: boolean` (from `session.template === 'voice-note'`) so voice notes don't pose as a live meeting (or route cleanly to `/dictate/voice` if shown). Recommended: only show the live-meeting rail button for actual meetings (`!live.voiceNote`).
- Unit tests (`AppRail.test.tsx`) and E2E test verifying navigation from Docs / Tasks / another Meeting note directly back to `/meetings/live/:id`, plus narrow and wide rail rendering.
- Support-material check (`docs/ui-guide/`, `site/public/help/`) and full repo verification gates.
