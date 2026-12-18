# Rename a meeting while it records

## Status
Built Dec 18 2026. Server, web live page, Mac app (same web page; its window title follows the tab), demo data, UI guide and help page.

## Why
A meeting started from New meeting, or by the Mac app right after its sound check, is called "10:02 AM Meeting" and there was no way to name it until it was saved. The title on the live page was plain text.

## Requirements
1. Clicking the live page's title turns it into a text box with the title selected; Enter or clicking away keeps the new name, Escape keeps the old one, a blank name changes nothing. (web `LiveMeeting.test.tsx`)
2. The new name shows at once in the page header, the browser tab and the Mac app's window title, and the server holds it. (web `LiveMeeting.test.tsx`)
3. `PUT /api/meetings/sessions/:id/title` renames an open meeting for its owner only: 403 for others, 400 for a blank or over-200-character title, 409 once stopped or while Stop is saving. Whitespace collapses to single spaces. (server `sessions.test.ts`, integration `meetings.test.ts`)
4. The saved note's title, file name and commit message use the new name, and the name survives a server restart. (server `sessions.test.ts`, integration `meetings.test.ts`)
5. Stop sends the title shown on the page when it was renamed there, so a rename that never reached the server (offline) still lands. (web `LiveMeeting.test.tsx`, server `sessions.test.ts`)
6. Once the meeting has stopped, the title is plain text again. (component `editable` follows Stop)

## Mac app
The Mac app shows this same web page, so the title is clickable there too. Its window title already follows the page's tab title ("● Recording · <name>"), so it updates with no Swift change.

## Out of scope
Renaming a saved meeting (its note page already does that). Renaming from a second tab shows there after a reload. A rename made while offline lives on the page until Stop sends it; reloading the page first, or the server saving an abandoned meeting, keeps the old name.
