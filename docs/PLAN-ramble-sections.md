# Plan: Ramble files tasks into sections, and a one-tap Ramble button on Tasks

**Status:** built Dec 23, 2026 (hotsauce #454). Every requirement has a passing test; the Tasks loop video was re-recorded with the one-tap button.

A teammate asked to log tasks by talking into the Tasks page. Ramble already turns a spoken list
into tasks, but it was hidden inside the Add task form and ignored sections. Morgan approved both
parts on Dec 23 ("yes").

## Decisions (Morgan, Dec 23)

1. Ramble files a task into a section when the speaker names one of the list's sections.
2. A one-tap mic **Ramble** button sits next to **Add task** on every Tasks list that has one
   (Today, Inbox, Upcoming, All, each project), on the web and in the Mac app (which shows the
   same page).
3. Ramble opened inside a project adds tasks to that project unless a line names another, the way
   typed quick add does.
4. Only sections that already exist are used. A name that matches none is left off, so a misheard
   word never makes a new section. The review list still shows every task before it is added.

## Requirements (each maps to a test)

1. `POST /api/tasks/ramble` takes an optional `space` and `project`; the prompt then lists that
   list's sections in `<sections>`, and says to add `/Name` only for one of them.
   *(ramble.test: prompt lists sections)*
2. A proposed task keeps a section only when it matches one of the list's sections (any case,
   spaces or underscores) and the task is in that list's project; the name is written as the list
   spells it. Otherwise the section is dropped and the task kept. *(ramble.test: knownSection)*
3. A space the member can't see is refused, as for `/sections`. *(integration: ramble with sections)*
4. The Ramble review shows a section as a chip and keeps it on the line it adds.
   *(Ramble.test R4-R6)*
5. Ramble inside a project adds unnamed lines to that project. *(Ramble.test R4-R6)*
6. The Tasks page shows a Ramble button beside Add task; one tap starts listening.
   *(Ramble.test R4-R6)*

## Out of scope

Making new sections by voice; Ramble on Today/Upcoming choosing a section (those lists have none).
