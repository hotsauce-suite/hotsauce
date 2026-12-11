# Plan: teach Ask how to use the app (the UI guide)

## Status

- Built in PR #290 (2026-12-11): the guide (24 files), the checks (G1-G10), `how_to` (G11), Ask's
  prompt and screen line (G12, G13), the team copy (G14) and the browser checks (G15). Built on the
  recommended answers to the six questions below.
- Gaps the guide reports rather than hides, for follow-up: meeting notes have no Delete button, and
  docs, files, tables, forms and tasks have no Trash screen (Ask restores them).

## Why

Ask can read and change everything in the workspace, but nobody ever told it how the app's own
screens work. When a member asks "how do I delete a meeting note?", it guesses at buttons that may
not exist. Connected AI tools (Claude, ChatGPT) have the same gap.

## Decisions (recommended, pending the owner's answers)

1. **One guide, in the repository.** `docs/ui-guide/`, one Markdown file per app plus an overview,
   shipped inside every release (the guide test copies it into
   `apps/server/src/ui-guide/guide.generated.ts`, so the server build needs no extra step). Generic: no
   organization's details.
2. **Ask and AI tools look it up.** A read-only MCP tool, `how_to`, returns the sections that match
   a question. Ask gets it through the same in-process MCP server as every other tool, so outside
   AI tools get it too. Ask's instructions say to call it before giving steps, and never to guess a
   button.
3. **A copy in the team space.** On start-up the server writes the whole guide to
   `docs/hotsauce-ui-guide.md` in the team space when it differs, under a note that edits there are
   replaced by the next release whose guide differs (the file ends with a mark naming the guide it
   holds). Members can search and read it like any doc.
4. **The help center stays as it is.** hotsauce.work/help keeps its hand-written pages. The guide
   is the step-by-step reference; each guide file links its help page.
5. **Ask knows the screen.** The web app sends the screen the member is on (the app and the view,
   say "Tasks, Upcoming"), with or without an open item, so "how do I delete this?" is answered for
   that screen.
6. **A test keeps it current.** It fails when the code and the guide disagree (requirements G6 to
   G10 below).

## Requirements

Each has a test named after it.

- **G1** The guide has one file for every app in `APPS` (apps/web/src/apps/registry.ts), plus
  Pages, Ask, Settings, the Mac app, the Chrome extension, the phone shortcuts and an overview.
- **G2** Each app file says where the app is, and has a section for each of create, rename, move,
  delete, restore and share that the app supports, or says plainly that it can't.
- **G3** Headings are phrased the way members ask ("Delete a meeting note"), and the most common
  tasks come first in each file.
- **G4** The overview has Troubleshooting (where deleted things go, undo, file history, "I can't
  find it") and "When Ask does it for you" (Confirm for delete, move, share and publish; what Ask
  can't do).
- **G5** Keyboard shortcuts are written as `{key:<catalog id>}` and rendered from the keyboard
  catalog, as ⌘ on a Mac and Ctrl elsewhere, so a changed key can't go stale.
- **G6** Every shortcut in the keyboard catalog appears in the guide, and every `{key:…}` names a
  catalog id.
- **G7** Every top-level route in apps/web/src/router.tsx that a member can open appears in the
  guide.
- **G8** Every menu item with a literal label in the web app (`<MenuItem>…</MenuItem>`) appears in
  the guide in bold, unless listed with a reason in `docs/ui-guide/not-covered.json`.
- **G9** Every Mac app menu item (MainMenu.swift and the menu bar and Dock menus) appears in the
  Mac app's file.
- **G10** Every bold label in the guide exists as text somewhere in the app's source (web, Mac app,
  extension), so the guide can't name a button that was removed or renamed.
- **G11** `how_to` returns the best-matching sections for a question, with the platform's keys,
  and is read-only.
- **G12** Ask's instructions tell it to use `how_to` for any "how do I" question and to give the
  steps from it.
- **G13** The web app sends the current screen with every Ask question, and the server puts it in
  front of the question.
- **G14** The server writes the team-space copy when it differs, and never otherwise.
- **G15** The top tasks are checked in a real browser following the guide's own words (Playwright).

## Slices

1. Plan, 20 "how do I" questions, and Ask's answers before the change.
2. `how_to`, the key tokens, the Ask instructions and the screen context (G5, G11 to G13).
3. The guide, app by app (G1 to G4).
4. The coverage test (G6 to G10), CONTRIBUTING and the support-materials rule.
5. The team-space copy (G14) and the browser checks (G15).
6. Ask's answers after the change, on the results page.

## The 20 questions

1. How do I delete a meeting note?
2. How do I move a doc from my personal space to the team space?
3. How do I share a read-only link to a doc with someone outside the company?
4. I deleted a doc by mistake. How do I get it back?
5. How do I rename a doc?
6. How do I see an older version of a doc and bring it back?
7. How do I undo something you (Ask) just changed?
8. Where do deleted notes go?
9. How do I put a meeting note in a folder?
10. How do I present a doc as slides?
11. How do I download a doc as a PDF?
12. What's the shortcut to make a task due tomorrow?
13. How do I make a new whiteboard?
14. How do I upload a PDF to Files?
15. How do I send a PDF for someone to sign?
16. How do I record my screen?
17. How do I share a whiteboard with the team?
18. How do I turn on notifications?
19. How do I dictate on my Mac?
20. How do I delete this? (asked with a task open)
