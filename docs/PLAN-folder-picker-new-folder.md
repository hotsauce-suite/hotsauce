# Plan: New folder in the folder picker

**Status:** shipped Dec 20, 2026 (hotsauce #431). Web and the Mac app (which shows the web app) get it in
the same release.

Feedback: the folder picker behind **Share to team…** and **Move to…** can only choose a folder
that already exists. To share or move into a new folder you had to cancel, make the folder in the
sidebar, and start again.

Shared files: `apps/web/src/components/FolderPicker.tsx` only (both callers get it). No server
change: `POST /api/spaces/:space/folder` already makes a folder.

## Requirements (each maps to a test in `FolderPicker.test.tsx`)

- F1. The picker has a **New folder** button. Typing a name and pressing Enter (or Create) makes
  the folder inside the folder currently shown, using the same slug rules as the sidebar.
- F2. The picker then opens the new folder, so the confirm button (Move here / Share to this
  folder) goes straight into it.
- F3. An empty name shows "Type a name for the folder." and makes nothing.
- F4. A name already used in the folder shown (any letter case) shows "There's already something
  called "…" here." and makes nothing. Create waits for the folder's listing to load.
- F5. Escape in the name box closes the box, not the picker.
- F6. New folder works inside a folder that can't be chosen itself (the folder a doc is already in),
  since a new folder there is exactly where the doc should go.
- F7. Pressing Enter twice makes one folder. Focus returns to the dialog when the name box closes.
