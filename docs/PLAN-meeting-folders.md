# Plan: Folders in Meetings, with "Add to" suggestions

## Status

2026-12-09: built (server, web, Mac app) in one PR with the recommended answers; review fixes
in (concurrent ✕, moves during transcript cleanup, older folder names, free-mail companies).
Each requirement below has a test. Not done: dismissals don't carry over a folder rename.

## What it is

Meetings get real folders. The Meetings sidebar lists them; a folder opens a page of its meetings.
Any finished meeting can be moved into a folder from its note or its row in All meetings. A meeting
that isn't in a folder shows "Add to Acme ✓ ✕" when earlier meetings with the same people went to
the same folder: ✓ files it, ✕ hides that suggestion. No AI: it is the member's own filing.

## Decisions

- **A folder is a directory** `meetings/<name>/` in one space (Git is truth; nothing new to index).
  Notes inside keep their `YYYY/MM/` path under it. One level only. An empty folder holds a
  `.gitkeep`. The year directories (`meetings/2026/`) are never folders.
- **Per space.** A meeting moves only into folders of its own space, so filing never shares a
  personal note. The sidebar lists every folder the member can read, Team ones marked.
- **Moving** is the files API's move (one commit): the transcript follows and links into the note
  are rewritten. Kept audio, comments and raw notes are keyed by the meeting's id, so they follow
  without a change. A note still being recorded has no file yet, so it can't be moved.
- **Rename** moves the directory in one commit. **Remove** moves each meeting back to unfiled
  (`meetings/YYYY/MM/…`), then deletes the folder; nothing is lost.
- **Suggestion rule**: for an unfiled meeting, an earlier-or-later filed meeting in the same space
  matches when it is the same calendar series, shares a company, or shares at least half of the
  people (the member reading excluded, compared by email). The folder with at least 2 matches and
  more than any other folder is suggested; a tie suggests nothing.
- **✕** is kept in the space, in `.hearth/meetings/folder-suggestions.yaml` (meeting id, folder),
  so the web and the Mac app agree and it survives a reindex. A ✕ hides that folder for that
  meeting only.
- **Where**: Folders section in the Meetings sidebar (New folder; each folder's ⋯ has Rename and
  Remove); a folder page `/meetings/folder/<space>/<name>`; Move to folder on each All meetings row
  (on hover) and in the note's header; the suggestion chip on the row and in the note's header.
- **Mac app**: the same screens in its window, plus File → Move to Folder… (⌘⇧M) when a meeting
  note is open (the page offers `window.hotsauceMeetingFolder`).

## Requirements

- R1. `GET /api/meetings/folders` lists each readable space's folders with their meeting counts,
  empty ones included; year directories never. [integration meeting-folders]
- R2. `POST /api/meetings/folders` creates one; a bad or taken name is refused. [integration]
- R3. `POST /api/meetings/move` files a meeting into a folder of its space or back out, keeping
  `YYYY/MM/`; its transcript follows; a missing folder or another space is refused. [integration]
- R4. `POST /api/meetings/folders/rename` and `/remove`; remove puts every meeting back unfiled.
  [integration]
- R5. `GET /api/meetings` items carry `folder`. [integration]
- R6. The suggestion rule above, as a pure function. [unit folders.test, property-based]
- R7. `GET /api/meetings/suggestions` and `POST /api/meetings/suggestions/dismiss`; a dismissed
  one stays gone; only readable spaces. [integration]
- R8. Sidebar Folders section: lists, links to the folder page, New folder, Rename, Remove.
  [MeetingFolders.test]
- R9. Move to folder from a row and from the note header; the open note follows its new path.
  [MoveToFolder.test]
- R10. The chip on rows and the note: ✓ moves, ✕ dismisses. [FolderSuggestion.test]
- R11. The Mac app's File → Move to Folder… opens the page's picker. [DictateCore MeetingFolderTests]
- R12. The demo has folders and a suggestion. [mocks]
- R13. Real browser: file a meeting from a suggestion and see it in the folder. [e2e meeting-folders]
