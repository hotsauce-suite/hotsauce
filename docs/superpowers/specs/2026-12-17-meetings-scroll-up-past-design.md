# Meetings view: scroll up for past meetings

**Size:** Small change (focused on the Meetings home page `/meetings`, its tests, and its help docs; no server API changes).

## Intent & why

Today, opening `/meetings` lands at the top of **Coming up** (up to 8 days of future calendar events), pushing saved meeting notes far down the page below Coming up, Recent meetings, and Open action items. When a user opens Meetings looking for notes from earlier today, yesterday, or earlier this week, they have to scroll past a whole week of upcoming events first.

Putting saved meeting notes directly *above* Coming up and landing on Today lets the user give one quick scroll up to grab recent meeting notes while keeping Today / Coming up immediately in view on open.

## Goals, non-goals, and anti-goals

- **Goals:**
  - Opening `/meetings` lands cleanly on **Today / Coming up** (plus any unsaved/open recordings right at the landing point).
  - Scrolling **up** reveals saved meeting notes in chronological order (most recent immediately above Coming up; older further up).
  - Older history loads in chunks at the top (e.g., 20 notes initially, with a **Load older meetings** control) so large workspaces stay fast and scroll anchoring stays rock-solid.
  - Search and filters (Space, Person, Company, Folder) stay accessible at the top; using search or any filter shows a normal top-down list of matching saved notes (newest first) across all history.
  - A subtle **Today** jump control lets the user snap back to Coming up after scrolling into the past.
- **Non-goals:**
  - Changing the `/api/meetings` or `/api/calendar/*` server endpoints or adding server-side pagination.
  - Changing folder pages (`/meetings/folder/:space/:name`), the Meetings sidebar, the iOS app, or the Mac app.
  - Mixing past calendar events *without* notes into the scroll-up timeline.
- **Anti-goals:**
  - Visible scroll jumps after the user has already started scrolling (e.g., when calendar or meeting data finishes loading, or when loading an older chunk above the viewport).
  - Duplicating saved notes both above and below Coming up.
  - Hiding unsaved/open recordings above the fold where a user could miss an active recording.
  - Breaking app-wide consistency rules (pinned `ListBar`, `LoadError` on `/api/meetings` failure, `EmptyState` when no saved meetings exist).

## Constraints

- Existing `MeetingList` is shared with `FolderPage`, which keeps newest-first ordering; `MeetingList` must preserve that default.
- Existing `data-testid` hooks and consistency guarantees (`meetings-home`, `list-bar`, `meetings-search`, `meeting-list`, `meeting-item`, `open-session`, `calendar-event`, `action-items`, `coverage`, `LoadError`, `EmptyState`) must remain intact for unit and Playwright e2e suites.
- Support materials (`docs/ui-guide/meetings.md`, help docs, etc.) must be checked and updated if they describe the old layout (per `CLAUDE.md`).

## Approaches considered

1. **Continuous chronological timeline anchored at Today, loading older notes in chunks *(Picked)***
   - Saved notes sit above Coming up in chronological order, starting with the most recent chunk (~20 notes) and a **Load older meetings** control at the top. Search and filters sit pinned at the top; active search/filters switch to a standard newest-first results list across all notes. **Open action items** and the **Recent meetings** calendar-coverage list stay tucked below Coming up.
   - *Trade-off:* Fast and steady for any history size with one consistent direction of time and no duplicate lists; reaching very old notes by scrolling pauses briefly to load the next batch (search/filters still cover everything immediately).
2. **Full continuous timeline anchored at Today (all saved notes rendered upfront)**
   - Same layout as #1, rendering every saved note above Today immediately with no chunk boundary.
   - *Trade-off:* Uninterrupted trackpad fling back months, but starts the scrollbar pinned near the bottom and renders hundreds of rows upfront for large/imported workspaces.
3. **Short "Recent notes" scroll-up zone above Coming up, keeping "All meetings" below**
   - Only ~10–15 recent saved notes sit above Coming up; the full "All meetings" list and filters stay below.
   - *Trade-off:* Minimal structural change, but duplicates recent notes in two places and splits past meetings into two opposite scroll directions.

**Why #1:** One clear mental model (past up, future down), zero duplicated meeting lists, and smooth initial anchoring regardless of how many notes a workspace has.

## Decided with Morgan

- **Saved notes only** appear when scrolling up above Coming up (no calendar-only "No notes" rows mixed in).
- **Approach #1** (chunked chronological timeline anchored at Today, replacing the separate bottom "All meetings" list).
- **Recent meetings** (calendar coverage with `Notes` / `No notes`) stays tucked at the bottom below **Open action items** so nothing is lost while staying out of the way.

## Left to the builder (our calls)

- Exact initial chunk size and increment (proposal: 20 notes initially, +20 per "Load older meetings" click, with scroll-position preservation on prepend).
- Exact visual treatment of the pinned top bar (search + filters), the Today / Now anchor boundary, and the floating/sticky "Jump to today" button.
- Exact scroll-anchoring mechanics: align the Coming up / Unsaved anchor to the top of the scroll container once initial past notes mount (using `useLayoutEffect`), abort auto-re-anchoring if the user scrolls manually, and compensate `scrollTop` by the delta in `scrollHeight` when prepending older chunks.
- Ensuring when there are no saved meetings (or `/api/meetings` errors), the `EmptyState` / `LoadError` remains cleanly visible (not hidden offscreen above the fold).
