# Plan: Recipes (saved asks)

## Status

2026-12-08: building on the recommended answers (thread "Build Recipes for one-click asks"; the
idea is #2 on the Granola ideas list the owner said yes to).

## What it is

A recipe is a saved question for Ask (⌘J): a name and the words to ask. One click runs it with the
page you're on attached, so "Draft a follow-up email" run from a meeting note is about that meeting.

## Decisions

- **Runs in Ask (⌘J)**, never the meeting's own "Ask about this meeting" bar: Ask has the tools
  (tasks, calendar, docs) that recipes like "My open to-dos" need.
- **Files**, like meeting templates: `.hearth/recipes/<id>.md` in the team space (everyone's) or a
  personal space (yours). Frontmatter `name`, optional `meeting: true` (shown on meeting notes),
  optional `hidden: true`; the body is the question. A personal recipe with a team or starter
  recipe's id replaces it for that member; team replaces a starter.
- **Starter set**, built in: My open to-dos, Prep my day, Draft a follow-up email (meeting), What
  did we decide about… (meeting). Removing a starter writes a `hidden: true` file in the member's
  personal space, so it can come back.
- **A blank**: a question ending in "…" (or "...") fills Ask's box and waits for the member to
  finish it; any other runs on one click.
- **Where they show**: chips in Ask when the conversation is empty; on a meeting note, the
  `meeting` recipes as chips above the note's ask bar; a bar pinned to the foot of Meetings home
  with every chip and a box that asks Ask. `/` at the start of Ask's box or the note's ask bar lists
  recipes (arrows, Enter, Escape).
- **Making one**: "Save as recipe" under any question in Ask (name it, Just me or Whole team, show
  on meeting notes). Ask's Recipes view lists them to edit or remove. Anyone may edit team recipes,
  as with team templates.
- **Run by address**: `?recipe=<id>` on any page opens Ask and runs it (the Mac menus use this).
- **Mac app**: the page tells the app its recipes (`hotsauceRecipes` handler); the menu bar menu
  and the Dock menu have a Recipes submenu that opens the app and runs one.

## Requirements

Each maps to a test, named in brackets when built.

- R1. A recipe file parses to `{ id, name, prompt, meeting, hidden }`; a missing name falls back to
  the id; an empty body is not a recipe. Serializing and parsing round-trips. [format recipes.test]
- R2. `fill` is true exactly when the question ends in "…" or "...". [format recipes.test]
- R3. The list merges starter → team → personal by id, later wins; hidden ones are left out;
  sorted starters first, then by name. [server recipes.test]
- R4. Saving writes `.hearth/recipes/<id>.md` in the chosen space with a slug id from the name;
  a name already used gets `-2`. Editing keeps the id. [server recipes.test]
- R5. Removing a team or personal recipe deletes its file; removing a starter writes a hidden file
  in the personal space, and removing a changed starter hides it in the space that changed it, so
  the starter doesn't come back. Removing a team recipe asks once more ("Remove for everyone").
  [server recipes.test, AssistantPanel.test]
- R6. `/api/recipes` GET, POST, PUT `/:space/:id`, DELETE `/:space/:id`; bad input is a 400.
  [server api recipes.test]
- R7. Ask shows the chips when empty; a chip runs its question with the page attached; a blank
  fills the box. [AssistantPanel.test]
- R8. `/` at the start of Ask's box lists recipes filtered by what follows; Enter runs the
  highlighted one; Escape closes the list. [AssistantPanel.test]
- R9. Save as recipe under a question creates it; Recipes view edits and removes. [AssistantPanel.test]
- R10. A meeting note shows the `meeting` recipes above its ask bar, and `/` there (and on Ask
  across meetings) lists every recipe; each opens Ask with the note attached. [ChatPanel.test]
- R11. Meetings home has the ask bar at its foot: chips, and typing then Enter asks Ask.
  [MeetingsHome.test]
- R12. `?recipe=<id>` opens Ask and runs that recipe, then leaves the address. [components/recipes/recipes.test]
- R13. The page posts `{ recipes: [{ id, name }] }` to the Mac app; the app reads it strictly and
  its Recipes submenu opens `/today?recipe=<id>`. [RecipesBridgeTests.swift, components/recipes/recipes.test]
- R14. The demo (demo.hotsauce.work) has the starter recipes. [mocks]
- R15. One browser journey: a chip on Meetings home runs in Ask; Save as recipe for the team; it
  shows as a chip and runs from /. [e2e recipes.spec]
