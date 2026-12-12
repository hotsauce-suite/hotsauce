# Tasks

- Inbox is a mixed query. A shared task assigned to the viewer can appear beside personal tasks. Check the owning space before suggesting section names or handling drops.
- Keep section names in the space even when the last card moves away. Test it by clearing the index and rebuilding from Git.
- A rename touches multiple Markdown files. Compare every affected blob under the Git writer lock and commit the catalog and tasks together. A sequence of individual edits can leave a half-renamed list.
- The Mac View menu lives in MainMenu.swift. Check the web view’s origin and route before dispatching a layout event.
- Guarding only the tasks discovered before a rename misses a concurrent create or move into an existing section. Read membership from one Git commit and guard the whole tasks tree at write time; the index can still be catching up.
- Empty section edits touch only `.hearth/tasks/`, so a listener restricted to `tasks/` never sees them. Test two authenticated clients with empty columns and no intervening task edits.

- Family writes must guard the entire immutable tasks tree: a parent/blob guard alone misses a newly attached child. Store precise completion deltas so Undo preserves prior completed children and later notes. Keep dated children independent while deduplicating parent payloads in date views.

- A cross-space move has two writers: guarding only the parent blob misses a child attached during the source removal. Recheck membership from a guarded task-tree snapshot on every retry. A failed move may remove its temporary destination copy only with both a blob guard and a tree guard; preserve a copy that someone edited or used as a parent.
