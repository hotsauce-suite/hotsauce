# Active Meeting Button in the Left App Rail — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a dedicated one-click button pinned at the top of Hotsauce's far-left desktop app rail whenever a meeting is actively recording or paused, so users can always jump straight back to the live meeting from anywhere.

**Architecture:** Tag `LiveSnapshot` with `voiceNote?: boolean` from `session.template === 'voice-note'` in the live controller, then render a `RailLiveMeeting` `<Link>` in `AppRail` (vertical desktop mode only, pinned between `RailToggle` and `RailApps`) that reads `useLive()`, formats elapsed time via `useNow` + `formatClock`, uses Hotsauce's `.rec-dot` / `.rec-dot-live` coal tokens, and links directly to `/meetings/live/${encodeURIComponent(live.id)}`. Keep the existing top `RecordingIndicator` strip (which also serves mobile) and the regular Meetings rail icon unchanged.

**Tech Stack:** TypeScript, React 19, React Router, Tailwind CSS v4 (Hotsauce tokens), Vitest + Testing Library, Playwright E2E, pnpm workspaces.

**Spec:** [docs/superpowers/specs/2026-12-17-active-meeting-rail-button-design.md](../specs/2026-12-17-active-meeting-rail-button-design.md)

## Global Constraints

- Desktop vertical rail widths: narrow `3.75rem` (`w-13.5`), wide `12.5rem` (`w-[calc(100%-1rem)]`).
- Use Hotsauce's existing `.rec-dot` / `.rec-dot-live` static ember coal glow (no flashing/pulsing CSS animation).
- Do not pull audio/controller modules into the entry chunk (`AppRail` reads `liveState.ts` + `useNow` + `formatClock` only).
- Keep the existing `RecordingIndicator` top strip and the existing `rail-recording` dot on `app-switch-meetings` intact.
- Keep `docs/ARCHITECTURE.md`, `docs/ui-guide/`, and `site/public/help/` current with the new behavior.
- All repo gates must pass before finishing: `pnpm lint`, `pnpm typecheck`, `pnpm exec tsc -p e2e`, `pnpm test`, `pnpm build && pnpm test:e2e`.

## Review Focus

1. **Voice note recording (`template: 'voice-note'`)** — Must NOT show the live meeting button in the rail (pinned by Task 1 & Task 2 tests).
2. **Paused meeting (`state: 'paused'`)** — Button stays visible and clickable with `data-state="paused"`, non-live `.rec-dot` (no `rec-dot-live`), and "Paused" in accessible name/tooltip (pinned by Task 2 tests).
3. **Meetings unpinned from the rail** — Button still renders pinned above the app list when `meetings` is not in the member's pins (pinned by Task 2 tests).
4. **Empty/whitespace title and 1+ hour duration** — Falls back to `"Live meeting"` and formats `1:05:00` cleanly without breaking layout or labels (pinned by Task 2 tests).
5. **Navigating from another Meetings sub-route vs another app** — Clicking `rail-live-meeting` from `/docs` or `/meetings` always lands on `/meetings/live/:id`, while `app-switch-meetings` still navigates normally (pinned by Task 2 & Task 3 tests).

---

### Task 1: Track `voiceNote` flag on `LiveSnapshot`

**Files:**
- Modify: `apps/web/src/apps/meetings/live/liveState.ts`
- Modify: `apps/web/src/apps/meetings/live/controller.ts`
- Test: `apps/web/src/apps/meetings/live/controller.test.ts`

**Interfaces:**
- Consumes: `MeetingSession.template` from `apps/web/src/api/types.ts`
- Produces: `LiveSnapshot.voiceNote?: boolean` in `apps/web/src/apps/meetings/live/liveState.ts` (populated as `session.template === 'voice-note'` in `LiveMeeting` constructor)

- [ ] **Step 1: Write the failing test in `apps/web/src/apps/meetings/live/controller.test.ts`**

Add a test verifying that `beginLive` sets `getLive()?.voiceNote` to `false` for regular meetings and `true` when `session.template === 'voice-note'`:

```ts
it('marks voice-note sessions on the live snapshot', async () => {
  const regular = await meetingsApi.createSession({ title: 'Standup' })
  beginLive(regular, { ring: new AudioRing({ factory: null }) })
  expect(getLive()?.voiceNote).toBe(false)

  const voice = await meetingsApi.createSession({ template: 'voice-note' })
  beginLive(voice, { ring: new AudioRing({ factory: null }) })
  expect(getLive()?.voiceNote).toBe(true)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @hotsauce/web exec vitest run src/apps/meetings/live/controller.test.ts`
Expected: FAIL (`voiceNote` is `undefined`).

- [ ] **Step 3: Add `voiceNote?: boolean` to `LiveSnapshot` and set it in `LiveMeeting` constructor**

In `apps/web/src/apps/meetings/live/liveState.ts`: add `voiceNote?: boolean` to `LiveSnapshot` with comment `/** True for Dictate voice notes (template === 'voice-note'), not calendar/call meetings. */`.
In `apps/web/src/apps/meetings/live/controller.ts`: in `setLive({ ... })` inside `LiveMeeting`'s constructor, add `voiceNote: session.template === 'voice-note'`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @hotsauce/web exec vitest run src/apps/meetings/live/controller.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/apps/meetings/live/liveState.ts apps/web/src/apps/meetings/live/controller.ts apps/web/src/apps/meetings/live/controller.test.ts
git commit -m "feat(meetings): flag voice notes on live recording snapshot"
```

---

### Task 2: Add `RailLiveMeeting` button to the desktop `AppRail`

**Files:**
- Modify: `apps/web/src/components/AppRail.tsx`
- Test: `apps/web/src/components/AppRail.test.tsx`

**Interfaces:**
- Consumes: `useLive`, `LiveSnapshot` from `apps/web/src/apps/meetings/live/liveState.ts`; `useNow` from `apps/web/src/apps/meetings/components/RecordingIndicator.tsx`; `formatClock` from `apps/web/src/apps/meetings/format.ts`; `useRailTip` from `apps/web/src/rail/RailTip.tsx`
- Produces: `data-testid="rail-live-meeting"` link element inside desktop vertical `AppRail` (with `data-state={live.state}`, `aria-current="page"` when on `/meetings/live/:id`, `href="/meetings/live/<encoded-id>"`)

- [ ] **Step 1: Write the failing unit tests in `apps/web/src/components/AppRail.test.tsx`**

Add tests in `describe('the app rail', ...)` covering:
1. **Shows button while recording & returns from Docs and Meetings sub-pages**:
   - Start on `/docs`; `queryByTestId('rail-live-meeting')` is `null`.
   - Call `beginLive(session)` for `'Acme sync'`; `rail-live-meeting` appears inside `app-rail` (and NOT inside `rail-apps`), with `href="/meetings/live/${session.id}"`, `data-state="recording"`, accessible name containing `Return to Acme sync` and `Recording`, and `.rec-dot-live` present.
   - Click `rail-live-meeting` from `/docs` → navigates to `/meetings/live/${session.id}` and `rail-live-meeting` stays rendered with `aria-current="page"`.
   - Navigate to `/meetings/ask`, click `rail-live-meeting` → navigates back to `/meetings/live/${session.id}`.
   - Dispose live meeting → `rail-live-meeting` disappears.
2. **Wide rail layout, untitled fallback, and 1+ hour duration**:
   - With `data-wide` rail active and `startedAt` set 65 minutes ago and `title: '   '`, `rail-live-meeting` displays `'Live meeting'` and `'1:05:00'` (or matching `/1:05:0\d/`).
   - With a real title (`'Acme sync'`), displays `'Acme sync'` in wide mode and updates hover tooltip via `useRailTip`.
3. **Paused state**:
   - `setLive({ ..., state: 'paused' })` renders `rail-live-meeting` with `data-state="paused"`, no `.rec-dot-live` class, and accessible name containing `'Paused'`.
4. **Visible even when Meetings is unpinned**:
   - `await api.setPins(['docs', 'tasks'])`, start live meeting → `rail-live-meeting` is still rendered in `app-rail`.
5. **Hidden for Dictate voice notes and hidden on mobile phone bar**:
   - `beginLive` with `template: 'voice-note'` → `queryByTestId('rail-live-meeting')` is `null`.
   - With `phone()` media query and active meeting → `queryByTestId('rail-live-meeting')` is `null`.
6. **Keyboard navigation**:
   - Focusing `rail-toggle` and pressing `ArrowDown` moves focus to `rail-live-meeting`, and another `ArrowDown` moves to the first pinned app.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @hotsauce/web exec vitest run src/components/AppRail.test.tsx`
Expected: FAIL (`rail-live-meeting` not found).

- [ ] **Step 3: Implement `RailLiveMeeting` in `apps/web/src/components/AppRail.tsx`**

Implement `RailLiveMeeting({ live, wide, current }: { live: LiveSnapshot; wide: boolean; current: boolean })`:
- Render in vertical `AppRail` right between `<RailToggle wide={wide} />` and `<RailApps>` when `live !== null && !live.voiceNote && (live.state === 'recording' || live.state === 'paused')`.
- `href = /meetings/live/${encodeURIComponent(live.id)}`, `current = location.pathname === href`.
- `title = live.title.trim() || 'Live meeting'`, `status = live.state === 'paused' ? 'Paused' : 'Recording'`.
- Compute elapsed time with `useNow()` and `formatClock(now - Date.parse(live.startedAt))`.
- Use `useRailTip({ title: \`Return to ${title}\`, about: \`${status} · ${elapsed}\` })` so hovering in narrow or wide mode immediately tells you which meeting is live and for how long.
- `aria-label={`Return to ${title} (${status}, ${elapsed})`}`, `data-testid="rail-live-meeting"`, `data-state={live.state}`, `aria-current={current ? 'page' : undefined}`.
- Styling:
  - Both modes: warm ember highlight (`border border-ember/35 bg-ember-wash text-ember-strong hover:bg-ember/15` when away; `border border-ember/55 bg-ember/15 text-ember-strong` when `current`), `mb-2 shrink-0 rounded-lg focus-visible:shadow-[var(--focus-ring)] focus-visible:outline-none`.
  - Narrow (`!wide`): `flex w-13.5 flex-col items-center justify-center gap-0.5 py-1.5` showing a row of `.rec-dot` (with `.rec-dot-live` when recording) + `<Icon name="mic" className="size-4" />`, and below it the tabular monospace elapsed clock (`font-mono text-[0.625rem] leading-tight font-medium tabular-nums`).
  - Wide (`wide`): `flex w-[calc(100%-1rem)] items-center gap-2 px-2.5 py-2 text-left` showing `.rec-dot` (with `.rec-dot-live` when recording), `<span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{title}</span>`, and `<span className="shrink-0 font-mono text-xs tabular-nums text-ember-strong">{elapsed}</span>`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @hotsauce/web exec vitest run src/components/AppRail.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/AppRail.tsx apps/web/src/components/AppRail.test.tsx
git commit -m "feat(meetings): add active meeting return button to desktop app rail"
```

---

### Task 3: End-to-end Playwright test & support materials

**Files:**
- Create: `e2e/meetings-live-rail.spec.ts`
- Modify: `docs/ARCHITECTURE.md` (add `rail-live-meeting` to stable Test IDs list)
- Modify: `docs/ui-guide/meetings.md` (mention returning to an active recording from the left bar)
- Modify: `docs/ui-guide/overview.md` (mention the live meeting button at the top of the left bar)
- Modify: `site/public/help/meetings.html` (mention returning to a recording from the left bar)

**Interfaces:**
- Consumes: `data-testid="rail-live-meeting"`, `data-testid="rail-toggle"`, `startMicOnly` helper from `e2e/meetings-fixtures.ts`
- Produces: E2E coverage and updated docs/help text

- [ ] **Step 1: Create `e2e/meetings-live-rail.spec.ts`**

Write an E2E test that:
1. Starts a mic-only meeting with a unique title (`startMicOnly(page)`).
2. Verifies `page.getByTestId('rail-live-meeting')` is visible on the live page with `aria-current="page"` and `data-state="recording"`.
3. Navigates to Docs (`app-switch-docs`), confirms `rail-live-meeting` is still visible (not `aria-current`), clicks it, and confirms URL returns to `/meetings/live/${id}`.
4. Navigates to Meetings home (`app-switch-meetings`), toggles the wide rail (`rail-toggle`), verifies `rail-live-meeting` displays the meeting title, clicks it, and confirms URL returns to `/meetings/live/${id}`.
5. Stops the recording (`stop`) and confirms `rail-live-meeting` disappears once saved.

- [ ] **Step 2: Update `docs/ARCHITECTURE.md`, `docs/ui-guide/meetings.md`, `docs/ui-guide/overview.md`, and `site/public/help/meetings.html`**

- Add `rail-live-meeting` to the app rail test IDs list in `docs/ARCHITECTURE.md`.
- Add a clear sentence in `docs/ui-guide/meetings.md`, `docs/ui-guide/overview.md`, and `site/public/help/meetings.html` noting that while a meeting is recording (or paused), a live meeting button stays pinned at the top of the left bar so you can jump straight back to it from anywhere.

- [ ] **Step 3: Run full verification gates**

Ensure worktree dependencies are installed (`pnpm install --frozen-lockfile --offline` or symlink/pnpm store), then run every gate required by `CLAUDE.md`:
- `pnpm lint`
- `pnpm typecheck`
- `pnpm exec tsc -p e2e`
- `pnpm test`
- `pnpm build && pnpm test:e2e`

Expected: All checks green.

- [ ] **Step 4: Commit**

```bash
git add e2e/meetings-live-rail.spec.ts docs/ARCHITECTURE.md docs/ui-guide/meetings.md docs/ui-guide/overview.md site/public/help/meetings.html
git commit -m "test(meetings): add e2e coverage and update help docs for live rail button"
```
