# Start here

You are new to Hotsauce and have no other context. This page is the map: what the product is, how
the code fits together, how to run and test it, the decisions already made (and why), and where the
product ideas came from. Read it top to bottom once (about ten minutes), then follow the links for
the area you're working on.

## 1. What Hotsauce is

Hotsauce is an open-source office suite for a small team: docs, AI meeting notes, tasks, notes,
boards, files, forms, e-signing, a read-later list, dictation, screen recordings and screenshots,
one sign-in and one search. One organization runs one copy on its own server. Every doc, meeting
note, task, note and saved link is a Markdown (or CSV, or JSON) file in a git repository; the
database is only a cache that can be rebuilt from git.

- Public site: [hotsauce.work](https://hotsauce.work) (source in `site/`), with a help center
  (`site/public/help/`) and FAQ (`site/public/faq.html`).
- Live demo: [demo.hotsauce.work](https://demo.hotsauce.work). It is the real web app's screens
  running in the browser on sample data (`apps/web/src/mocks/`, built with `vite build --mode demo`),
  so no server, no sign-in, and nothing you do is saved. The server behind it is faked by mock
  handlers: search, AI answers, the version number, Briefcast text and some counts behave
  differently from a real server. Check a behaviour on `pnpm dev` before calling it a product bug.
- Licence: AGPL-3.0 (`LICENSE`). Releases number themselves (see `CONTRIBUTING.md` → Releases); the
  current version is in `HOTSAUCE_VERSION`.
- The product owner is not an engineer. Things the user sees use plain words ("Docs", "Saved"),
  never code names.

### Words you'll meet

- **Space**: one git repository of files. The **team** space is shared by every member; each member
  also has a **personal** space. In the UI these are the Team and Personal tabs.
- **The rail**: the column of app icons on the left. It shows each member's *pinned* apps (by
  default Today, For you, Docs, Tasks and Meetings, plus a Chat link when an admin sets `CHAT_URL`);
  every other app is in the **All apps** grid behind the rail's grid button.
- **Needs you** (top of Today) gathers everything waiting on you to act; **For you** is the full
  list of @mentions of you. Done and Later on a mention count in both.
- **Ask**: the assistant (⌘J). **Recipes**: saved Ask questions, one click away.
- **Agent brief**: a nightly page per member, written from their meetings and tasks, for AI tools.
- **Pages**: HTML plans and reports that AI tools publish. **Read-only links** are different: any
  doc, note, meeting, clip or file can get one from its Share menu (served at `/s/<token>`).
- **Getting started** (a Today tile for new members), **the tour** (a first-visit walkthrough) and
  **Hotsauce 101** (a card per app in Settings) are three separate onboarding pieces.
- **Pepper**: the small pepper mascot at the foot of the rail.
- **Organization** and **Workspace** both mean the one team an instance serves; Settings uses both
  words (a known inconsistency).

## 2. The apps

`docs/STATUS.md` says what each app does today and what it needs (keys, switches). A test fails
when an app exists in the code without an entry there. Its header names the release it was last
read through in full; entries are updated in the pull request that changes an app, so trust an
entry over the header date, and the code over both. In short:

| App | One line | Web code |
| --- | --- | --- |
| Today | Home page: clock, 3D sky, weather, **Needs you** (everything waiting on you), tiles you arrange | `apps/web/src/apps/today` |
| For you | Every @mention of you, with Done and Later | `apps/web/src/apps/for-you` |
| Docs | Markdown docs, source-first editor (CodeMirror 6), live co-editing, history, imports, Word/PDF download, slides | `apps/web/src/apps/docs` |
| Meetings | Bot-free AI meeting notes, live transcript, templates, prep, folders, Ask, booking links, year in review | `apps/web/src/apps/meetings` |
| Dictate | Hold a key on the Mac, talk, clean text lands at the cursor; offline on the Mac | `apps/web/src/apps/dictate`, `apps/dictate-mac` |
| Clips | Screen + camera recordings with transcript, trim, summary | `apps/web/src/apps/clips` |
| Tasks | Quick-add tasks, projects, recurrence, voice "Ramble" | `apps/web/src/apps/tasks` |
| Notes | Colored note and checklist cards | `apps/web/src/apps/notes` |
| Boards | Excalidraw boards drawn on together | `apps/web/src/apps/boards` |
| People | Everyone you meet with, from calendar and notes | `apps/web/src/apps/people` |
| Files | Uploads with previews and search; PDF tools | `apps/web/src/apps/files` |
| Forms | Surveys and requests, answers kept in git | `apps/web/src/apps/forms` |
| Sign | Send a PDF for signature; sealed copy + audit certificate | `apps/web/src/apps/sign`, `packages/sign` |
| Check-ins | A recurring team question with replies and a summary | `apps/web/src/apps/checkins` |
| Tables | Trackers with spreadsheet formulas, kept as CSV | `apps/web/src/apps/tables` |
| Links | Read-later list: clean copy, reading position, highlights, PDFs and papers | `apps/web/src/apps/links` |
| Briefcast | A five-minute spoken briefing each weekday, as a podcast feed | `apps/web/src/apps/briefcast` |
| Pages | HTML pages AI tools publish (read-only links live in each item's Share menu) | `apps/web/src/apps/pages` |

Built into every app: **Ask** (⌘J, an assistant with the same tools as the MCP server, plus saved
**Recipes**), comments and @mentions, ⌘K search and commands, offline doc editing, themes, the
welcome tour and Hotsauce 101, What's new, Settings search, admin Usage. Outside the web app: the
**Mac app**, the **Chrome extension**, the **MCP server** (`/mcp`, `docs/mcp.md`), the **Android
app** (being built), the **Cloudflare** deploy and the **site**. All of these are described in
`docs/STATUS.md`.

## 3. How the code fits together

```
apps/server        one Hono process: API, WebSockets, MCP, and the built web app; real git CLI; SQLite index
apps/web           React + Vite + React Router + Tailwind (own tokens); PWA; the demo build uses src/mocks
apps/dictate-mac   the Mac app: Swift, a WKWebView around the web app plus Apple-only features
apps/ios           the iPhone app + Dictate keyboard extension (Swift, TestFlight)
apps/extension     Chrome extension (record a Meet tab, save a link)
apps/android       Android shell with home-screen widgets (not shipped yet)
apps/cloudflare    Worker + container that runs Hotsauce on Cloudflare
packages/format    the file formats: parsers and serializers every app goes through (pure, no IO)
packages/sign      the e-signing engine (vendored from SignuDoc, MIT)
crates/office      Rust (to WebAssembly) PowerPoint reader around craft-pptx (MIT)
site/              hotsauce.work: landing page, help center, install guide; deploys on merge
e2e/               Playwright specs that drive the real built app
docs/              ARCHITECTURE, STATUS, plan docs (PLAN-*.md), learnings, self-host and MCP guides
```

The data model in one paragraph: each **space** is a git repository. There is one **team** space
every member shares and one **personal** space per member. A doc is `docs/….md`, a meeting is
`meetings/…` (note, transcript, metadata), a task is one file under `tasks/`, and so on; formats are
in `packages/format` and `docs/ARCHITECTURE.md`. Every save is a commit authored by the member
(with a `Hotsauce-Via` trailer when an AI tool made it). The server keeps a SQLite index (search,
backlinks) that it can rebuild from git at any time. Repos live on the server's own disk
(`HOST_KIND=local`), in a GitHub organization, or on Forgejo, behind one host adapter. Audio,
video and file bytes live on the volume or in R2/S3; git keeps pointers.

Read next, for the area you touch: `docs/ARCHITECTURE.md` (the build contract, one section per
app), then the app's plan doc in `docs/PLAN-<topic>.md`, then its learnings in `docs/learnings/`.

## 4. Run it and test it

You need Node 22, git, and pnpm 10 (`corepack enable`).

```sh
corepack enable
pnpm install
pnpm dev                 # web on http://localhost:5173, API server on :3000
```

Sign in as any `@example.test` address. Nobody is an admin unless you say so, and admin screens
(Settings → Organization, new check-ins, public links) stay hidden: start with
`ADMIN_EMAILS=you@example.test pnpm dev` to see them. Data lives in `.data/` in the repo
(gitignored); stop the server and delete that folder for a brand-new team, which is how to test the
first run. A fresh local workspace is empty (only the fake calendar has meetings); the demo is
where the sample data is. AI and speech use deterministic fakes unless you set
`LLM_PROVIDER=anthropic ANTHROPIC_API_KEY=…` and `ASR_PROVIDER=deepgram DEEPGRAM_API_KEY=…`, so
the whole suite works with no keys and nothing leaves your machine. `apps/server/src/services.ts`
is the one place that decides fake, real or off for each provider.

The gates, which CI runs on every pull request:

```sh
pnpm lint                               # biome + a file-name case check (the owner's Mac is case-insensitive)
pnpm typecheck && pnpm exec tsc -p e2e
pnpm test                               # Vitest: unit + integration (integration runs against every git host adapter available)
pnpm build && pnpm test:e2e             # Playwright against the built app
```

Tips: run one Playwright spec with `pnpm test:e2e e2e/tasks.spec.ts`. In some sandboxes the
bundled Chromium is older; point Playwright at another with `PLAYWRIGHT_CHROMIUM=/path/to/chromium`.
The suite runs with reduced motion on purpose (`docs/learnings/e2e.md`). When you drive the app
yourself: a new browser profile first gets the welcome-tour card (its button has the test id
`tour-not-now`), and keys typed with no field focused are shortcuts (`g` then a letter switches
apps; `?` lists them).

The Mac app can't be built or run on Linux. It is self-signed and not notarized (that needs an
Apple Developer account), so on first launch each person has to allow it in System Settings →
Privacy & Security → Open Anyway; then the app updates itself. Read its code in `apps/dictate-mac` and its plan docs
(`docs/PLAN-mac-*.md`); in a browser it is the same web app, and `window.hotsauceMac` is the bridge
the page uses when it runs inside the Mac app.

## 5. Decisions already made, and why

These are settled. Don't reopen one without new information, and if you think one is wrong, say so
and why rather than working around it.

**Product and licence**
- **Open source under AGPL-3.0.** Anyone can run and change it; a hosted fork must share its
  changes.
- **Single-tenant self-host: one instance serves one organization** (ARCHITECTURE §11). Simpler
  security and data story than multi-tenant SaaS. The environment always wins over settings saved
  in the setup wizard.
- **Bring your own Anthropic and Deepgram keys.** No per-seat price; a small team spends a few
  dollars a month on AI. Without keys the apps still open and keep files; AI buttons say they
  aren't set up. Production refuses the test fakes, so nothing pretends to work.
- **White-label.** `PRODUCT_NAME` and the brand kit (name, logo, colours, fonts, default look) make
  it the organization's own; Ask is named after the workspace. So shared code never hardcodes one
  customer's name, brand or details.
- **The old name "Hearth" is retired.** A few saved names stay `hearth` on purpose so older files
  and links keep working (each space's `.hearth/` folder, `hearth:` links, `hearth://` Mac links,
  old commit trailers; the list is `PROTECT` in `scripts/rename-hearth.py`). Never use the name in
  new work.

**Data**
- **Git is the truth.** If data can't survive "delete the SQLite file and reindex", it's in the
  wrong place. Files are readable Markdown so people and agents can grep them and leave with them.
- **Never reformat Markdown Hotsauce didn't write.** Patch frontmatter keys in place, keep the rest
  of the YAML text.
- **Database changes only add** (CONTRIBUTING rule 7), because the updater rolls back to the
  previous release on a failed health check and that release must still read the data.
- **Any git host works**: host-specific code stays behind the host adapter.

**Stack**
- TypeScript everywhere, pnpm workspaces, one Hono server process, React + Vite on the web, one
  Docker container with one volume (Fly.io or your own server) or Cloudflare Workers + a container.
- **Docs are source-first Markdown in CodeMirror 6**, not a rich-text editor, so the file on disk is
  exactly what people typed.
- **The Mac app is a Swift shell around the web app** (`apps/dictate-mac`, a WKWebView), not Tauri
  or Electron. The web app is the product; the Mac's value is Apple-only APIs (global dictation
  key, Accessibility paste, Core Audio process taps to hear any call, ScreenCaptureKit, Vision
  text recognition, Dock badge, notifications), which Tauri or Electron would still need Swift
  for. Every feature should work in the Mac app as well as the browser; check it renders and
  behaves inside the WKWebView.
- **Agents are first-class.** The MCP server (`docs/mcp.md`) and Ask share one set of tools and
  act as the member with the member's permissions.
- **Assume the highest performance.** The original performance budgets were set in a planning
  document that isn't in this repo; no numbers are written down here yet. Treat a slow first load,
  a slow route change or idle CPU from animation as a bug (`docs/learnings/e2e.md` has how to
  measure the last).

**Design** (from the consistency passes, `docs/PLAN-consistency.md`, `docs/PLAN-settings-padding.md`)
- A red "New …" button top right in every app that makes things (apps that only list things made
  elsewhere, such as For you, People and Briefcast, have none); "‹ App name" top left on full pages; × top right on
  pop-ups.
- Same words everywhere: "New …", Personal/Team, one "Share" with "Copy link" inside, "Saved" (not
  "Committed"), "Boards" (not "Whiteboard").
- One row above lists: tabs left (All/Personal/Team), search right. Two list widths: a reading
  column, or full-width card grids. Intro text only on empty screens.
- Phone top bar: menu, title, one main button with words, the rest behind "More".
- Shared pieces new screens must use: `components/PageHeader.tsx`, `ShareButton.tsx`,
  `ListBar.tsx`, `ItemStatus.tsx`, `ItemColumn.ts`, `SettingsCard.tsx`, `ListCard.tsx`.
  `e2e/consistency.spec.ts` checks every app.

**Code you may borrow**
- Copy code only from MIT, Apache or similarly permissive projects, and re-read the LICENSE file
  before copying (licences change). GPL and AGPL projects are **ideas only**: no code, no assets.
- Code we did take: SignuDoc's engine (MIT, `packages/sign/src/vendor/`, with its licence and OFL
  fonts beside it), craft-pptx and its craft crates (MIT OR Apache-2.0, `crates/office`, see its
  README for the dependency licences), Excalidraw (MIT, Boards), Driver.js (MIT, the tour),
  tesseract.js (Apache-2.0, PDF text recognition), d3-force (ISC, the graph), FluidAudio (Apache-2.0, the Mac's offline speech
  model).

## 6. Where the product ideas came from

Hotsauce borrows freely from products its users already like, then makes them fit one suite, one
file format and one sign-in. Closed-source products and GPL/AGPL projects gave ideas only.

| Source | What we took | Where it shows |
| --- | --- | --- |
| **Granola** (closed) | Bot-free meeting notes written from your notes plus the transcript; templates; the call-detected card with one Take notes button; agent brief; Recipes; meeting prep; folders with suggestions; year in review ("Crunched"); the Mac app menu; an importer | Meetings, Today, Mac app (`PLAN-granola-calls`, `PLAN-recipes`, `PLAN-meeting-prep`, `PLAN-meeting-folders`, `PLAN-year-in-review`, `PLAN-mac-app-menu`) |
| **Basecamp** (closed) | Automatic check-ins; comments with @mentions and one list of what's for you. Later candidates: a Tasks board view, project pages, hill charts, a Tasks calendar feed | Check-ins, comments, For you (`PLAN-checkins`, `PLAN-comments`) |
| **Sunflower** (closed) | Needs you: one place for everything waiting on you; who's waiting on me, with nudges. Queued next: catch me up, a daily edition | Today (`PLAN-needs-you`, `PLAN-waiting`) |
| **Superwhisper** (closed) | Offline dictation with a downloadable open model, a send key, sound themes, quiet-mic warnings, fitting text to the cursor | Dictate (`PLAN-offline-speech-model`, `PLAN-dictate-send-and-sounds`, `PLAN-dictate-polish`) |
| **Wispr Flow, Aqua Voice** (closed) | Dictation feel; their word-list exports import into ours | Dictate word lists |
| **Omnivore** (AGPL, ideas only) | Clean page copy, reading position, highlights and notes, PDFs and papers | Links (`PLAN-links-*`) |
| **Puter Office** (Sheets, Slides, PDF apps are AGPL, ideas only) | Word/PDF download, slides from a doc, PDF tools | Docs, Files (`PLAN-doc-download`, `PLAN-slides`, `PLAN-pdf-tools`) |
| **SignuDoc** by NYLLON-SOFTWARE (MIT, code vendored) | The e-signing engine: sealing, audit certificate, page geometry; later upstream fixes brought across | Sign (`PLAN-sign`, `docs/learnings/sign.md`, `packages/sign/README.md`) |
| **DocSend** (closed) | Tracked deck links: one link per recipient, passcode, expiry, email gate, download switch; who viewed and time on each page. Later slices: data rooms, NDA gate, live alerts | Send (`PLAN-send`, `docs/learnings/send.md`) |
| **Storytold / ArtCraft craft-libs** (MIT OR Apache-2.0) | craft-pptx for PowerPoint import (code); autocraft's duplicate check (idea) | Docs imports, Send feedback (`PLAN-pptx-import`, `PLAN-feedback-duplicates`) |
| **Loom; Cap** (Cap is AGPL, ideas only) | Screen + camera clips; trimming UX | Clips |
| **Shottr; omasnap** (omasnap MIT, behaviour only) | Shortcut, corner preview, annotate and redact | Mac app Screenshots (`PLAN-screenshots`) |
| **Todoist** | Quick-add syntax, Ramble-style voice capture, an importer | Tasks |
| **Google Keep** | Colored cards, labels, pins, an importer | Notes |
| **Ember, Campfire** (chat) | Reading team chat rooms for context; @Claude in chat | Ask, search (`PLAN-chat-context`, `PLAN-chat-claude`) |

## 7. How work is done here

- **Plan in slices.** Each feature has `docs/PLAN-<topic>.md` with a Status block at the top,
  numbered testable requirements (R1, R2, …) and thin vertical slices. Tests come first at a public
  boundary; mock only code we don't own. A red test means stop and say so; never weaken, skip or
  delete one.
- **Big efforts get a map**: a GitHub issue labelled `wayfinder:map` (Destination, Decisions so far,
  Not yet specified, Out of scope). Read it before working on that effort. Example: #109, comments
  and For you.
- **Learnings** live in `docs/learnings/<area>.md`: what surprised the last person, what broke their
  first approach. Read the one for your area before starting, and add to it when you finish.
  `docs/learnings/threads.md` covers how work is shipped and closed; `docs/learnings/performance.md`
  covers measuring and cutting git processes and polling.
- **Support materials change with the product** (CLAUDE.md lists them): the landing page and its
  app windows, the demo's sample data, the app loop videos and tour video, the help center and FAQ,
  README, self-host and MCP guides, in-app help text, the Mac app and the Chrome extension, and
  screenshots. A change isn't done while any of them describes something the product no longer
  does.
- **Every pull request** has a `## What's new` section (a check fails without it); see
  CONTRIBUTING. Don't touch `HOTSAUCE_VERSION`. Never merge with a red check.
- **No secrets** in the repository, ever. Env vars that hold placeholder values are placeholders.

## 8. Where to look for…

| You want | Read |
| --- | --- |
| What exists today, and what each app needs | `docs/STATUS.md` |
| How an app is built (file formats, API, tests) | `docs/ARCHITECTURE.md` |
| Why a feature works the way it does | `docs/PLAN-<topic>.md` (decisions are near the top) |
| What went wrong before in an area | `docs/learnings/<area>.md` |
| Rules for contributions, releases, release notes | `CONTRIBUTING.md` |
| Running it on a server | `docs/self-host.md`, `site/public/install.md` |
| Connecting an AI tool | `docs/mcp.md` |
| What users are told | `README.md`, `site/public/index.html`, `site/public/help/` |
| Sample data for the demo | `apps/web/src/mocks/` |
| The Mac app | `apps/dictate-mac/`, ARCHITECTURE §9.4, `docs/PLAN-mac-*.md` |
