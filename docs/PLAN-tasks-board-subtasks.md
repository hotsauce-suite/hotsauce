# Tasks • Sections, Board, subtasks and quick add

> Status • A shipped in 0.98.0. Section concurrency and live-sync follow-ups shipped in 0.99.1 and verified in two signed-in Haven windows. B implemented in #316; release verification is recorded there. C waits for B live.
> Release each separately after test, review and desktop, phone and Mac checks.

## A • Sections and Board

1. Format and route tests round-trip section in task frontmatter and preserve unrelated YAML and notes. Moving project clears the old section unless given a destination.
2. Persist ordered names including empty sections in Git under .hearth/tasks/ in the owning space. Test a cold reindex, shared team state and isolation of same-named projects. Keep layout choices private per member, space and list on the server.
3. List tests cover No section first, create, rename, reorder and remove. Removal clears membership including completed tasks without deleting tasks.
4. Inbox and project tests cover switching layouts, counts, adding per column, moving by keyboard, reordering cards and columns, phone snapping and reload. Playwright drags across columns and checks order after reload.
5. Quick add and detail select a section. Property tests exercise /Section, multiword names with underscores, paths, dates and ordering.
6. MCP tests cover add, update, clear and filter by section.
7. API and CSV import tests distinguish sections from labels.
8. Mac tests cover View → As List and As Board (Command-Shift-1 and 2), enabled only on supported lists, using the web preference.

## B • One level of subtasks

1. Format and route tests cover parent IDs, reject cycles, deeper nesting and cross-space relationships.
2. List and Board show done/total, remember expansion and support inline completion. Test Tab and Shift-Tab in list and the count in Playwright.
3. Detail tests cover adding, reordering, ticking and opening children.
4. Complete open children with the parent. Undo restores only those changed. Trash the family together. Test mixed initial states.
5. Repeating parents reopen all children for the next occurrence.
6. Date views surface independently dated children and group undated children under a visible parent without duplication.
7. MCP tests cover parent edits and child discovery.
8. Resolve imports in two passes by source.ref within the destination space. Test out-of-order rows, updated tasks, no duplicates and no deletion of absent tasks. CSV rows without stable IDs retain deterministic references.

## C • Quick add

1. Test Date, Priority, Reminders, Labels and Project › Section pickers and typed chips in both edit orders. Last edit wins once. Playwright checks the saved task.
2. Open Ramble inline and preview before adding.
3. Offer only real due-time reminders. Verify timed and untimed tasks.
4. Test an opt-in configurable Control-Option-Space floating Mac panel over another app, signed-out and offline states, Escape cancellation and Enter saving once via the existing API without opening the main window.

## Release checks

Run lint, typecheck, e2e compilation, unit and integration tests, build, Playwright and Swift tests. Check screenshots at desktop and phone widths and run an independent review. Update guides, help, status, MCP docs, README, landing page, demo fixtures, videos, screenshots and learnings. Apply the feature label and verify the automatic release on demo and the installed web and Mac apps.
