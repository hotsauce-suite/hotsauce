# Meetings Scroll-Up Past Meetings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign the Meetings home page (`/meetings`) into a chronological timeline anchored at Today/Coming up so users can scroll up to browse saved past meeting notes in chunks without scrolling past a week of upcoming calendar events.

**Architecture:** Extract pure timeline slicing, filter detection, and scroll-anchor math into `apps/web/src/apps/meetings/timeline.ts`. Refactor `MeetingsHome.tsx` to pin Search, Filters, and a directional **Today** jump button above a dedicated scroll container whose past saved notes render chronologically above the Coming up anchor (20 initially, +20 via **Load older meetings** with scroll-position preservation), with Open action items and Recent meetings (calendar coverage) tucked below Coming up.

**Tech Stack:** React 19, TypeScript, Tailwind CSS, Vitest + Testing Library + MSW, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-17-meetings-scroll-up-past-design.md`

## Global Constraints

- Saved notes only appear when scrolling up above Coming up; no calendar-only "No notes" rows mixed into the scroll-up list.
- Server APIs (`/api/meetings`, `/api/calendar/*`) are unchanged; chunking is client-side (20 notes initially, +20 per click).
- `FolderPage` imports `MeetingList` and must preserve its newest-first ordering.
- App-wide consistency contracts remain intact: exactly one `[data-list-width="reading"]` column (768px), `list-bar` within 32px of `page-header` with right-aligned `meetings-search`, uniform `h2` font size `<= 20px`, `LoadError` on `/api/meetings` error, `EmptyState` on empty list, zero horizontal overflow on 390px mobile viewport.
- Support materials (`docs/ui-guide/meetings.md`, `site/public/help/meetings.html`) are updated to match.

## Review Focus

- **Short below-anchor content (empty calendar / no action items):** when Coming up has nothing and stays visible in the viewport even at max scroll, the **Today** jump pill must not show a redundant `↓ Today` button.
- **Async data arrival after manual scroll:** if the user starts scrolling before `/api/meetings` finishes or a WebSocket update triggers a background refetch, auto-anchoring must not yank their scroll position.
- **Empty list or `/api/meetings` error:** when there are zero saved notes or the list fails to load, the page must stay at `scrollTop = 0` so `EmptyState` or `LoadError` is immediately visible instead of scrolled offscreen.
- **Search / filter round-trip:** searching looks past active filters and hides the filter selects; clearing search restores the active filter; clearing all filters returns to the anchored timeline at Today.
- **Prepending older chunks:** clicking **Load older meetings** must shift `scrollTop` by the exact `scrollHeight` delta in `useLayoutEffect` so the note the user was reading stays fixed on screen.

---

### Task 1: Pure timeline window & scroll-anchor helpers

**Files:**
- Create: `apps/web/src/apps/meetings/timeline.ts`
- Test: `apps/web/src/apps/meetings/timeline.test.ts`

**Interfaces:**
- Consumes: `MeetingFilters`, `MeetingSummary` from `../../api/types`
- Produces:
  - `PAST_CHUNK_SIZE = 20`
  - `pastMeetingsWindow(meetings: readonly MeetingSummary[], visibleCount: number): { items: MeetingSummary[]; remaining: number; total: number }`
  - `hasActiveFilters(filters: MeetingFilters): boolean`
  - `anchorScrollTop(containerTop: number, anchorTop: number, currentScrollTop: number, padPx?: number): number`
  - `scrollDirectionToAnchor(containerTop: number, containerBottom: number, anchorTop: number, anchorBottom: number, marginPx?: number): 'down' | 'up' | null`

- [ ] **Step 1: Write the failing unit tests in `apps/web/src/apps/meetings/timeline.test.ts`**

Test cases:
- `pastMeetingsWindow` takes the most recent `visibleCount` dated meetings, skips undated entries, reverses them into chronological order (oldest → newest), and reports `remaining` and `total`.
- `pastMeetingsWindow` clamps cleanly when `visibleCount >= total` (`remaining === 0`) or when input is empty.
- `hasActiveFilters` returns `false` for `{}` / blank values and `true` when any of `space`, `person`, `company`, or `folder` is set.
- `anchorScrollTop` computes `Math.max(0, currentScrollTop + (anchorTop - containerTop) - padPx)` with default `padPx = 16`.
- `scrollDirectionToAnchor` returns `'down'` when the anchor is below the visible viewport (`anchorTop > containerBottom - marginPx`), `'up'` when the anchor is above the visible viewport (`anchorBottom < containerTop + marginPx`), and `null` whenever the anchor is visible anywhere inside the viewport (covering the short below-anchor case).

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @hotsauce/web test -- src/apps/meetings/timeline.test.ts`
Expected: FAIL because `./timeline` does not exist yet.

- [ ] **Step 3: Implement `apps/web/src/apps/meetings/timeline.ts`**

Export `PAST_CHUNK_SIZE`, `pastMeetingsWindow`, `hasActiveFilters`, `anchorScrollTop`, and `scrollDirectionToAnchor` matching the exact signatures above.

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm --filter @hotsauce/web test -- src/apps/meetings/timeline.test.ts`
Expected: PASS (all tests in `timeline.test.ts` green).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/apps/meetings/timeline.ts apps/web/src/apps/meetings/timeline.test.ts
git commit -m "feat(meetings): add pure timeline window and scroll-anchor helpers"
```

---

### Task 2: Chronological scroll-up timeline on Meetings home

**Files:**
- Modify: `apps/web/src/apps/meetings/MeetingsHome.tsx`
- Test: `apps/web/src/apps/meetings/MeetingsHome.test.tsx`

**Interfaces:**
- Consumes: `PAST_CHUNK_SIZE`, `pastMeetingsWindow`, `hasActiveFilters`, `anchorScrollTop`, `scrollDirectionToAnchor` from `./timeline`
- Produces:
  - `MeetingsHome` default export with:
    - Pinned top bar inside `data-testid="meetings-home"` containing `ListBar` (with optional `data-testid="jump-to-today"` button when scrolled away from Today) and `Filters` (hidden while `searching`)
    - Dedicated scroll container `data-testid="meetings-scroll"` wrapping the single `<ListColumn width="reading">`
    - Default timeline mode: past saved notes section (`#past-meetings`, heading `All meetings`, optional `data-testid="load-older-meetings"` button when `remaining > 0`, chronological `MeetingList`) placed ABOVE `data-testid="meetings-today-anchor"` (which holds unsaved `open-session` rows + `#coming-up`), followed by `<ActionItems />` and `<RecentMeetings />`
    - Filtered mode (`hasActiveFilters(filters)` and `!searching`): newest-first `MeetingList` at top of scroll container
    - Search mode (`searching`): newest-first search matches across all saved notes + `meetings-search-inside` button, filters hidden
  - `MeetingList` named export preserved unchanged for `FolderPage`

- [ ] **Step 1: Write failing tests in `apps/web/src/apps/meetings/MeetingsHome.test.tsx`**

Update the initial-load order test and add tests for:
1. Default timeline places saved notes (`meeting-list`) *before* Coming up (`calendar-event`) in DOM order, ordered chronologically oldest → newest (`['Pilot debrief', 'Acme kickoff', 'Priya 1:1']`), while keeping unsaved `open-session` rows above `calendar-event` and after `meeting-list`, and `action-items` / `coverage` below `calendar-event`.
2. With 25 saved meetings, default view shows the 20 most recent chronologically and a `load-older-meetings` button (`Load older meetings (5 more)`); clicking it loads all 25 in chronological order and hides the button.
3. Initial load aligns `meetings-scroll` `scrollTop` to `meetings-today-anchor` once saved meetings render; if the user already scrolled manually before a refetch, it does not yank `scrollTop`; when `/api/meetings` returns `[]` or errors, `scrollTop` stays `0` and `meetings-empty` / `LoadError` is shown.
4. Clicking `load-older-meetings` shifts `meetings-scroll.scrollTop` by the `scrollHeight` increase so the visible row does not jump.
5. Scrolling up past the anchor reveals `jump-to-today` (`Today`), and clicking it scrolls back to the anchor.
6. Search finds a meeting outside the first 20-item chunk (across all history) in newest-first order; applying a filter switches to newest-first filtered results and clearing it restores the anchored timeline.

- [ ] **Step 2: Run `MeetingsHome.test.tsx` to verify the new tests fail**

Run: `pnpm --filter @hotsauce/web test -- src/apps/meetings/MeetingsHome.test.tsx`
Expected: FAIL on the new scroll-up timeline assertions.

- [ ] **Step 3: Implement the scroll-up timeline layout and scroll anchoring in `apps/web/src/apps/meetings/MeetingsHome.tsx`**

- Restructure `meetings-home` as `flex min-h-0 flex-1 flex-col` with the pinned top bar (`mx-auto w-full max-w-3xl px-4 pt-4 pb-3 md:px-8`) and the dedicated scroll container (`data-testid="meetings-scroll"`, `min-h-0 flex-1 overflow-y-auto`) holding the single `<ListColumn width="reading" className="pt-4">`.
- Render `Filters` below `ListBar` in the pinned bar whenever `!searching`, and render `data-testid="jump-to-today"` inside `ListBar` (left side) whenever in timeline mode and `todayDirection !== null`.
- Wire `useLayoutEffect` for initial anchor scroll (guarded by `anchoredRef` and `userScrolledRef`, skipped when `past.items.length === 0` or `list.status !== 'ready'`), `useLayoutEffect` for prepend scroll compensation (`pendingPrependRef`), and `onScroll` / user-interaction handlers to track `userScrolledRef` and `todayDirection`.
- Keep `MeetingList` intact for `FolderPage`.

- [ ] **Step 4: Run `MeetingsHome.test.tsx` and the full web unit test suite**

Run: `pnpm --filter @hotsauce/web test -- src/apps/meetings/MeetingsHome.test.tsx`
Expected: PASS (all tests in `MeetingsHome.test.tsx` green).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/apps/meetings/MeetingsHome.tsx apps/web/src/apps/meetings/MeetingsHome.test.tsx
git commit -m "feat(meetings): scroll up to browse past saved meeting notes"
```

---

### Task 3: End-to-end Playwright test and support documentation

**Files:**
- Create: `e2e/meetings-scroll-up.spec.ts`
- Modify: `docs/ui-guide/meetings.md`
- Modify: `site/public/help/meetings.html`

**Interfaces:**
- Consumes: `meetings-scroll`, `meetings-today-anchor`, `load-older-meetings`, `jump-to-today`, `meeting-item`, `calendar-event` test IDs from Task 2
- Produces: Playwright coverage for real browser scrolling, chunk loading, and jump-to-today, plus updated Meetings help docs.

- [ ] **Step 1: Write Playwright e2e test `e2e/meetings-scroll-up.spec.ts`**

Create 25 saved meetings via `member.api.writeFile`, navigate to `/meetings`, and verify:
- Coming up (`calendar-event`) is in the viewport on initial open with `meetings-scroll.scrollTop > 0`
- Only the 20 most recent saved meetings are rendered initially in chronological order (newest closest to Coming up)
- Scrolling `meetings-scroll` to `scrollTop = 0` brings `load-older-meetings` into view and shows `jump-to-today`
- Clicking `load-older-meetings` increases rendered items to 25 and preserves scroll position (`scrollTop` increases rather than jumping to 0)
- Clicking `jump-to-today` brings `Coming up` back into the viewport

- [ ] **Step 2: Update `docs/ui-guide/meetings.md` and `site/public/help/meetings.html`**

Update the Meetings home description in both files so they describe landing on **Coming up**, scrolling up for saved past meeting notes (with **Load older meetings** and **Today**), and searching/filtering at the top.

- [ ] **Step 3: Run all required repo verification gates**

Run:
1. `pnpm lint`
2. `pnpm typecheck`
3. `pnpm exec tsc -p e2e`
4. `pnpm test`
5. `pnpm build`
6. Targeted + relevant e2e specs (`e2e/meetings-scroll-up.spec.ts`, `e2e/meetings-calendar.spec.ts`, `e2e/consistency.spec.ts`, `e2e/meetings-mobile.spec.ts`, `e2e/meetings-action-items.spec.ts`, `e2e/ui-guide.spec.ts`)

Expected: Every command exits 0 with 0 failures.

- [ ] **Step 4: Commit**

```bash
git add e2e/meetings-scroll-up.spec.ts docs/ui-guide/meetings.md site/public/help/meetings.html
git commit -m "test(meetings): add scroll-up e2e coverage and update help docs"
```
