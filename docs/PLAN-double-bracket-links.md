# Double-bracket links between everything

## Status
Release 1 shipped in 0.145.0 (2026-12-29, PR #535). Release 2 shipped in 0.147.0 (2026-12-29, PR #538). Release 3 shipped in 0.148.0 (R20 to R24, 2026-12-29, PR #539). The owner said yes to all four choices on 2026-12-29
(link to everything, a hand-typed name becomes a link by itself, links cross Personal and Team,
a list of what links here), then asked for it to work the way Obsidian does. Where the two differ,
Obsidian's way wins, except where Hotsauce's permissions need more.

## What
Typing `[[` in a doc or a meeting note (while recording or after) offers every item the member can
open: people first, then meetings, docs, tasks, notes, boards, tables, files, saved links and
clips. The brackets stay in the text. A name typed by hand is a link too, when it names something.
At the foot of each page, **Linked mentions** lists what links here and **Unlinked mentions** lists
where the name is written without a link, with a Link button.

## Links in the text
- `[[target]]`, `[[target|text]]`, `[[target#heading]]`. In a table row the `|` is written `\|`.
- A **path target** has a `/`: `[[docs/q4-plan|Q4 plan]]`, from the top of the space, without
  `.md`. In another space it starts with that space: `[[team/docs/q4-plan|Q4 plan]]`. This is what
  picking writes. `[ ] | # ^ %` in a path are percent-encoded.
- A **name target** has none: `[[Q4 plan]]`, `[[Ben Cogan]]`. This is what people type. Picking a
  person writes their name (their address stays out of the text) unless two people share it.
- Old `[text](relative.md)` links keep working and count as links.

## Requirements (Release 1)
- **R1** `extractWikiLinks` finds every link outside frontmatter, fences and code spans, with its
  target, heading, text and range. `[[1]](url)` is an ordinary link and is left alone. Tests:
  `packages/format/src/wikiLinks.test.ts`.
- **R2** A name matches, ignoring case and spacing, a title, a file name or an `aliases` entry in
  the frontmatter. One person with that name wins; then the page's own space; then the member's
  other spaces. One match is a link, several are a choice, none is a page not written yet. Tests:
  `packages/format/src/wikiCatalog.test.ts`.
- **R3** A path that is gone falls back to the same file name, then to the link's text as a name,
  so a link into another member's reach survives a move there. A path into a space the member can't
  open answers "hidden", never a title or whether it exists. Tests: same, and the API test.
- **R4** `POST /api/wiki-links/resolve`, `GET /api/wiki-links/targets`: only what the member can
  open. Tests: `apps/server/test/integration/wiki-links.test.ts`.
- **R5** Picking in the editor writes the link as above, in docs, finished notes and the live
  notepad (which always names the space, since the note can be saved to either). Selecting text and
  typing `[[` wraps it. Picking a personal item on a team page asks first. Tests:
  `editor/wikiLink.test.ts`, `hooks/useWikiLinks.test.tsx`.
- **R6** A rendered link opens with a click, and in a new tab with Cmd or Ctrl held. On the line
  being edited the source shows and a click places the cursor. A name with no page is faded; a
  click creates the doc and opens it. Several matches open a choice. Tests:
  `editor/livePreviewWiki.test.ts`, e2e.
- **R7** The reading view, slides, history, read-only links, copying and Word or PDF never show
  brackets: a link where links work, its text elsewhere. Tests: `lib/wikiMarkdown.test.ts`,
  `lib/copyNote.test.ts`, download test.
- **R8** `GET /api/mentions` lists linked and unlinked mentions with the sentence around each, only
  from pages the member can open, the page itself left out. Tests: API test.
- **R9** `POST /api/mentions/link` turns one unlinked mention into a link, as the member, keeping
  the words and every other byte. If the text changed meanwhile it answers 409. Tests: API test.
- **R10** Moving or renaming a file rewrites the path links into it in that space, and the name
  links that relied on its old file name, in the same commit. Tests: `move-links.test.ts`.
- **R11** Links are in the index only (a `file_links` table); deleting it and reindexing gives the
  same answers. Tests: `apps/server/src/index/links.test.ts`.
- **R12** Enhance keeps the links in a member's typed notes. Tests: prompt test.
- **R13** The demo answers all four calls from its sample data. Tests: through the web tests.

## Requirements (Release 2)
The same links in the short text people write elsewhere: a task's title and notes, a sticky note, a
checklist line and a comment. These fields stay plain text boxes. While one is being edited its
source shows, with the same picker; once it is left, its links show as words that open.
- **R14** One picker for text boxes, with the editor's rules: `[[` offers, arrows and Enter or Tab
  or a click pick, Escape closes, a personal item on a team page asks first, and picking inside a
  closed link replaces the whole of it. The question also comes when text with a path to something
  personal is added or moved to Team. Undo takes a pick back. Tests: `lib/linkPicking.test.ts`,
  `components/LinkField.test.tsx`.
- **R15** Tasks: links work in the title and notes, in quick add too. Quick add never reads a date,
  project, label or priority out of a link. Lists, Today, notices, reminders and the calendar show
  a title's words, never brackets or a path. A task or note that
  changes space, and a meeting's to-do that becomes a task elsewhere, keep opening the same things;
  a move rewrites paths in titles too. Tests: `quickAdd.test.ts`, tasks page and API tests.
- **R16** Sticky notes: links work in the text and in checklist lines; the board's cards, the Today
  tile and a note made into a task keep them right. Tests: notes page test.
- **R17** Comments: links work beside `@` mentions, and a comment that links somewhere counts as a
  mention there, shown under the item the comment is on. A push shows words. A comment is never
  rewritten, so a path in one that has moved says it is gone rather than making a new doc. Tests:
  comments test
  and API test.
- **R18** `[[page#Heading]]` opens at that heading in the editor and the reading view; after `#` the
  picker offers the page's headings. A heading that is gone opens the page at the top. Tests:
  `lib/headings.test.ts`, editor test, e2e.
- **R19** Resting the pointer on a link shows the start of what it opens (or of the section it
  names), only when the member can open it. Nothing on touch. Tests: API test, component test.

## Requirements (Release 3)
- **R20** `![[page]]` alone on a line shows the page's text there, and `![[page#Heading]]` that
  section, in the editor (while the cursor is elsewhere) and the reading view. A header names the
  page and opens it. Links and pictures inside are read from the page they are on. Beside other
  words, or in slides, Word, PDF and shared pages, it stays a link or its words. Tests:
  `editor/livePreviewEmbed.test.ts`, `components/Embed.test.tsx`, API test, e2e.
- **R21** What the member can't open, or isn't there, shows as the link does. An embed that would
  show itself, or is more than three deep, is a link. A long page is cut, with a way to open it.
  Tests: same.
- **R22** Typing `![[` offers pages with the same picker, and picking keeps the `!`. An embed is a
  linked mention of what it shows. Tests: `editor/wikiLink.test.ts`, API test.
- **R23** **Graph** shows the pages the member can open as dots and the links between them as lines,
  from the index, coloured by kind. It can be narrowed by space, kind and words, and pages with no
  links left out. Resting on a dot picks out its neighbours; a click opens it; it can be dragged,
  panned and zoomed. Tests: API test, `apps/docs/graph` tests, e2e.
- **R24** From a doc or meeting note (its top bar, More on a phone, Command-K) and from any item's
  mentions, the graph opens around that page, one to three links away. Tests: same.

## Pieces and shared files
- `packages/format/src/wikiLinks.ts` (text) and `wikiCatalog.ts` (names, picking, mentions; pure, so
  the server and the demo answer alike).
- `apps/server/src/index/` (table, statements), `apps/server/src/mentions/`, `api/wikiLinks.ts`,
  `api/files.ts` and `api/links.ts` (moves).
- `apps/web/src/editor/wikiLink.ts`, `editor/livePreview.ts`, `components/DocumentView.tsx`,
  `components/ReadingView.tsx`, `components/Mentions.tsx`, `apps/meetings/LiveMeeting.tsx` (the
  notepad's editor only).
