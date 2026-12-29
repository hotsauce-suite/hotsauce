# Double-bracket links between everything

## Status
Release 1 built (2026-12-29), in PR #535; Releases 2 and 3 not started. The owner said yes to all four choices on 2026-12-29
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

## Later
- **Release 2**: `[[` in tasks, sticky notes and comments; opening at a heading; a preview on hover.
- **Release 3**: `![[embed]]` and the graph.

## Pieces and shared files
- `packages/format/src/wikiLinks.ts` (text) and `wikiCatalog.ts` (names, picking, mentions; pure, so
  the server and the demo answer alike).
- `apps/server/src/index/` (table, statements), `apps/server/src/mentions/`, `api/wikiLinks.ts`,
  `api/files.ts` and `api/links.ts` (moves).
- `apps/web/src/editor/wikiLink.ts`, `editor/livePreview.ts`, `components/DocumentView.tsx`,
  `components/ReadingView.tsx`, `components/Mentions.tsx`, `apps/meetings/LiveMeeting.tsx` (the
  notepad's editor only).
