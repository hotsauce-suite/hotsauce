<p align="center"><img src="site/public/favicon.svg" width="96" height="96" alt=""></p>

<h1 align="center">Hotsauce</h1>

<p align="center">
  <b>The open sauce office suite.</b><br>
  Docs, AI meeting notes, tasks, notes, boards, a read-later list, dictation and screen recordings for a small team,<br>
  on a server you run, with every file kept as plain Markdown in git.
</p>

<p align="center">
  <a href="https://hotsauce.work">hotsauce.work</a> ·
  <a href="#whats-in-the-box">Apps</a> ·
  <a href="#hotsauce-voice">Hotsauce Voice</a> ·
  <a href="#why-hotsauce">Why Hotsauce</a> ·
  <a href="#what-it-costs">What it costs</a> ·
  <a href="#get-started">Get started</a> ·
  <a href="docs/self-host.md">Self-hosting guide</a> ·
  <a href="https://hotsauce.work/help/">Help</a> ·
  <a href="https://hotsauce.work/faq">FAQ</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/meeting-dark.webp">
  <img src="docs/screenshots/meeting-light.webp" alt="Hotsauce Meetings: AI-written notes from a customer call beside its transcript">
</picture>

<p align="center"><sub>The people, companies and conversations in these screenshots are made up.</sub></p>

## Why Hotsauce

**Your files stay yours.** Every doc, meeting note, task, note and saved link is a Markdown file in a git
repository, on your server or in your GitHub organization. Open it in any editor, grep it, back it up,
walk away with it. The database is only a search cache: delete it and Hotsauce rebuilds it from git.

**Pay for the AI you use, not per seat.** Hotsauce is free and open source. Bring your own Anthropic and
Deepgram keys; a small team spends a few dollars a month on them.

**One suite instead of a stack of subscriptions.** Docs, a meeting notetaker, a task list, dictation,
screen recording and more share one sign-in, one search, one brand and one place your team's knowledge
lives.

**Agents are first-class.** A built-in MCP server lets any AI tool (Claude, ChatGPT, Grok, Cursor, Codex or a
script; sign in or use a token) search, read and write your docs, meetings, tasks, clips,
saved links and files as you, with the same permissions you have. History shows which tool made each change.

## What's in the box

### Today

The home page: a live clock, what's next and (if you turn it on) the weather up top, a 3D sky behind
your greeting with the sun or moon and today's sunrise and sunset, then Needs you (everything
waiting on you to act: things to sign, check-ins, tasks due, new form answers and @mentions, each
with Done and Later, and teammates who haven't replied to you in 3 workdays, with a Nudge button, plus one quiet line of what teammates changed, shared and saved; the Mac app
shows its count on the Dock and in the menu bar), then tiles you
arrange yourself. Out of the box they're your meetings for the day with one click to take notes, tasks
due and overdue, to-dos from your meeting notes that aren't tasks yet, docs that changed since
yesterday, your agent brief, and Quick actions (Start meeting, Dictate, New doc, Ask). Edit Today
adds your reading list, a highlight to revisit, a pinned note, Briefcast, starred docs, Dictate and
clip shortcuts, people, recent files, a board and a week view, and moves or removes any tile. A new teammate's Today starts
with a short Getting started list: connect the calendar, get the Mac app, find the team's docs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/today-dark.webp">
  <img src="docs/screenshots/today-light.webp" alt="The Today page with Getting started, a check-in, the day's meetings and tasks">
</picture>

### Meetings

AI meeting notes for Google Meet, Zoom, Teams and in-person calls, with no bot in the call. Record in
the browser, with the Chrome extension, or from the Mac app, which hears any call on the Mac. When a call
starts, in a call app or a browser other than Safari, the Mac app shows a **Meeting detected** card with one **Take
notes** button. Jot your own notes while it records, and flip
**Notes | Transcript** (⌥⌘T) to watch the whole transcript arrive live, grouped by who spoke, with
Find and Copy. Speaker names come from the invite, and Hotsauce writes clean notes from your jottings using
templates for customer calls, interviews and stand-ups. Also in Meetings:

- **Meeting prep:** click a meeting under Coming up to see what you last decided with those people,
  what's still open with them, docs that name them and a line on anyone from outside. The reminder
  and the Mac app's call card carry it in one line.
- **Folders:** group meetings by customer or project in the Meetings sidebar. A meeting that isn't
  filed yet suggests a folder ("Add to Acme ✓ ✕") from where you filed earlier meetings with the
  same people. No AI.
- **Ask** questions across every past meeting.
- **Agent brief:** a page about what you're working on, written from your meetings and tasks.
- **Year in review:** your year in meetings as cards to save and share (meetings, hours, who you
  met most, a line you said, picked by AI), and the team's year in numbers.
- **Booking links:** share your free times and let people book a call, checked against your calendar.
- **Google Calendar** reminders before each call (switch on **Settings → General** on each
  device; task reminders come with it), and **Import from Granola** to bring your history.
- **Voice notes from your phone:** on your first visit from a phone, Hotsauce offers to install
  itself on your home screen (or use **Settings → Apps**). Record up to two hours.

### Tasks

Organize Inbox and project tasks in sections. Switch between List and Board, drag cards between columns,
and quick add with `Send the deck fri p1 #Launch /Review`. Find recurring tasks and the
action items from your meetings one click away. Talk through everything on your mind and it splits it
into tasks. Import from Todoist.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/tasks-dark.webp">
  <img src="docs/screenshots/tasks-light.webp" alt="Hotsauce Tasks: an inbox with due dates and a recurring task">
</picture>

![A task family expanded in Board, with one of two children completed.](docs/screenshots/tasks-subtasks.png)

Subtasks stay under their parent in List or Board, with progress and inline completion. Completing a parent completes its open children; Undo restores that completion. Repeating parents reopen their children for the next date.

### Notes

Quick notes and checklists on colored cards, with labels, pins and an archive. Import from Google Keep.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/notes-dark.webp">
  <img src="docs/screenshots/notes-light.webp" alt="Hotsauce Notes: pinned and other notes as colored cards">
</picture>

### Docs

Write Markdown together, drop live task lists into a page and search every space you can see.
Every save is a git commit with a readable history, and links survive renames. Spelling and grammar
checks run locally in US, UK, Canadian or Australian English. Once the dictionary loads, checking
works offline with the personal and team word lists saved on this device.

Import Markdown, Word (`.docx`, `.doc`), PowerPoint (`.pptx`, `.ppt`), OpenDocument (`.odt`), RTF and HTML.
Your browser can unlock protected Word, `.odt` and `.pptx` files. Save a protected `.ppt` as `.pptx` first.
Present any doc as slides with presenter view, speaker notes and a laser pointer. Use `##` headings
or separate slides with a blank line followed by `---`. AI can draft a deck, and imported PowerPoint
decks keep their speaker notes. While online, download any doc as Word, PDF or PowerPoint slides
in your team's fonts and colours, with your logo.

Every team doc, meeting note and task has a conversation under it: comment where the work is, quote
a passage, and @mention a teammate to send them a notification that opens on your comment. Every
mention also waits in the teammate's For you list (on the rail and on Today) until they mark it Done
or put it off until tomorrow or next Monday. Jot a few points in a comment or check-in answer and
**Write it out** turns them into a full reply in your own voice, from your agent brief and your
own recent writing; it only says what your points say, and nothing is sent until you press Send.

**Catch me up:** when teammates changed a doc or meeting note since you last opened it, a strip at the
top says who, when and how much, with a two-line summary and **See changes** to highlight them. Long
comment threads start with a short summary, and a line marks the comments that are new to you.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/default-docs-dark.webp">
  <img src="docs/screenshots/default-docs-light.webp" alt="A doc in Hotsauce Docs, with the file tree and the comments under it">
</picture>

### Links

A read-later list for the team. Save a page from the Chrome extension, your phone or the app, and
Hotsauce keeps a clean copy to read and the page as you saw it. PDFs and papers work too: paste an
address or add the file, and arXiv, bioRxiv and medRxiv papers come with their authors, abstract and
DOI. Hotsauce remembers where you stopped reading and shows how much you've read. Highlight passages,
add notes, see every highlight on one tab, and copy them into a doc. Search, Ask, Briefcast and your AI
tools can all read what you saved. Each morning the **Daily Edition** gathers what you saved but haven't
read into one calm page, a few lines each, grouped by topic, with Archive the rest. [More in the help center](https://hotsauce.work/help/links).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/links-dark.webp">
  <img src="docs/screenshots/links-light.webp" alt="Hotsauce Links: saved pages with how much you've read, highlights, a paper and a PDF">
</picture>

### Everything else

| App | What it does |
| --- | --- |
| **People** | Everyone you meet with, from your calendar and meeting notes: past and next meetings, open to-dos, and a short note about each person. |
| **Boards** | Hand-drawn boards the whole team can draw on at once, saved as files you can search. |
| **Files** | Upload and share files and folders, with previews and search across what's inside them. While online, combine PDFs with bookmarks, split, rotate, shrink, review text in scans, redact, set passwords or remove document properties and embedded XMP. Each save creates a new copy beside the original and keeps the opening password by default. |
| **Tables** | Trackers with spreadsheet formulas, kept as CSV files in git. Import CSV, TSV or the first sheet of an Excel or OpenDocument workbook. |
| **Forms** | Surveys, sign-ups and requests for your team or anyone with the link. Answers land in Hotsauce, where you can search them. |
| **Sign** | Send a PDF from Files for signature to people inside or outside the team, all at once or in order. Each signs from their own link with no account, by typing, drawing or a photo of their signature. The signed copy is sealed so any later change shows, and an audit certificate is saved beside it. |
| **Check-ins** | A question the team answers on a schedule, like "What will you get done this week?". A reminder in each person's time zone, answers by typing or voice, replies, and one summary to your chat room. |
| **Share pages** | Share a read-only link to a doc, note, meeting, clip or file with your team or someone outside, ending when you choose, or publish a page. |
| **Clips** | Loom-style screen recordings with your camera in the video, a transcript with speaker names, trimming, one-click Summarize and Action items, speed control and a shared library. |
| **Dictate** | Hold a key on your Mac (or tap the mic on your iPhone), talk, and clean punctuated text lands wherever your cursor is; a warm glow around the window shows it’s listening. Team word lists keep names spelled right. Teach it how names get misheard ("Rajeev" is written "Rajiv"). Switch the Mac app's Mode to **Write it out** and a few spoken points paste as a finished message in your own voice. With no connection, the Mac still types what you say, on the device (Cohere Transcribe or Apple, without the clean-up). |
| **Screenshots** | One shortcut in the Mac app captures an area, a window, the whole screen or a whole scrolling page. Add arrows, numbered steps, spotlights, redactions and a backdrop, copy the text in the picture, and share a link that deletes itself after 30 days. |
| **Briefcast** | A five-minute audio briefing each weekday morning: your meetings, what changed and what's due, in your podcast app. |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/people-dark.webp">
  <img src="docs/screenshots/people-light.webp" alt="Hotsauce People: a list of people with their meeting counts">
</picture>

### Ask

An AI assistant on every page. Press ⌘J (Ctrl+J), or the round button in the corner, and ask about
anything in your workspace: “What did we decide about pricing?”, “Prep me for my next meeting”,
“Turn this meeting’s action items into tasks”. It’s named after your workspace (“Ask Acme”), knows the
doc or meeting you have open, answers with links to what it used, and makes docs, tasks and notes
when you ask, each with an Undo. Ask how to do something in the app ("how do I add a subtask?") and it
answers with the exact buttons and keys for your screen, from a guide kept in step with every release. **Recipes** keep the questions you ask often one click away: chips in
Ask, on meeting notes and at the foot of Meetings home, or type `/` to pick one; save any question as a
recipe for yourself or the whole team. Deleting or moving a file, sharing a link or publishing a page waits for your Confirm. It works through
the same tools as [the MCP server](docs/mcp.md), as you, so it sees only what you can see. An admin
can also let it read chosen team chat rooms (Ember, Campfire, or any chat whose bots have a room
address): switch on **Read for context** for a room in Settings → Workspace → Chat rooms, and its
messages show up in search, Ask, AI tools and each person's agent brief. Direct messages are never read.
People can also mention **@Claude** in the chat: a Claude Code routine reads the thread, looks things
up in Hotsauce and answers there (Settings → Workspace → Claude in chat, on the admin’s Claude plan).
Conversations are private to each person. Admins pick the model (Claude Sonnet or Opus), see each
person’s use this month, and can set a monthly limit, in Settings → AI.

### On your Mac, phone and in Chrome

- **The Mac app** ([download](https://hotsauce.work/download/mac), macOS 14 or later) is the whole
  suite in its own window, plus what only a Mac can do: Dictate in any app, the Meeting detected card
  for calls in call apps and browsers (not Safari), Screenshots, slides full screen on a second display, and PDFs dropped on its icon
  opening in PDF tools. It updates itself in one click. A standalone **Hotsauce Voice** Mac app is also
  built alongside it for Meetings-and-Dictate-only workspaces (see [Hotsauce Voice](#hotsauce-voice)).
- **An iPhone app** (`apps/ios`) with a dictation keyboard and **an Android app** (`apps/android`) with
  home-screen widgets (Today at a glance, Tasks, quick capture) are in the repository; on phones today,
  you can also install Hotsauce directly from the browser.
- **The Chrome extension** records a Google Meet tab and saves the page you're on to Links in one
  click. A setup page opens when you install it.

### Works offline

Once you've opened Hotsauce on a device, it opens there without a connection too. Your tasks, notes,
Today, and the docs, links and meeting notes you opened in the last 30 days open from a copy kept on
the device, and search looks through it. Edits you make to docs while offline are kept on the
device, even through a reload, and sent when you're back online. Anything that needs the server
says so instead of failing quietly.

### Keyboard first

Press ⌘K (Ctrl+K) to search everything, jump anywhere, add a task (`task: call Sam tomorrow`) or hand a
question to the assistant. Search finds things by meaning as well as by words ("hiring" finds a doc about
recruiting), with a small model that runs on your own server, so nothing leaves it. **All apps** shows every
app once, grouped by what it's for, with a search box: type a few letters and press Enter. `g` and a letter goes to any app (`g d` Docs, `g t` Tasks), `c` creates the main thing in the
app you’re in, and `?` shows every shortcut for the page you’re on. The full list is in the
[help center](https://hotsauce.work/help/shortcuts).

### Make it yours

Name the workspace after your company, add your logo, and pick colors, fonts and a default light or
dark look. Every app follows, and agents can read the brand kit too, so what they write sounds like
you. Each person can pick their own app icon (for the tab, the Dock and an installed app), turn on a
calm sound for small wins, and keep or switch off seasonal touches like winter snow and Pepper's hat. Invite people from outside your company by email. People are recognized by every email address
they sign in with, so a company rename doesn't split anyone's work. Moving to a new domain is one
checklist and a **Switch** button in Settings (see [Moving to a new address](docs/self-host.md#moving-to-a-new-address)). Admins get a **Usage** page that shows how
much each app is used week by week, counted from history: nothing is tracked.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/branded-docs-dark.webp">
  <img src="docs/screenshots/branded-docs-light.webp" alt="A Docs page in a team's own brand">
</picture>

## Hotsauce Voice

Only want AI meeting notes and voice dictation — without the rest of the office suite? **Hotsauce Voice**
is a focused, standalone edition built from the exact same container image and Mac app codebase.

- **One environment variable (`APP_EDITION=voice`):** Strips the web app and phone PWA down to
  **Meetings**, **Dictate**, and **Settings** — with a mic-badged app icon, a 2-tab mobile bar, one-tap
  recording for scheduled calls or ad-hoc voice notes, a **Quick Dictate** pad (**Clean**, **Fast**, and
  **Write it out** modes, guided by a **How I write** style note), pre-recorded audio/video uploads,
  automatic word suggestions from your calendar and meetings, and Meetings-only MCP tools.
- **Standalone Mac app (`Hotsauce Voice.app`):** Built and signed alongside the full Hotsauce Mac app on
  every release, with its own app identity, mic-badged Dock icon, isolated local storage, and separate URL
  schemes so it installs and runs cleanly side-by-side with `Hotsauce.app`. It keeps bot-free call capture
  ("Any app on this Mac"), automatic call detection, meeting reminders, global dictation, snippets, and
  offline Cohere transcription while omitting screenshots, location/weather, music, and non-Voice apps.
  Any `APP_EDITION=voice` server automatically serves `HotsauceVoice.dmg` from **Settings → Hotsauce Voice Apps**
  and updates installed Mac apps in place.

See the [Hotsauce Voice deployment guide](docs/hotsauce-voice-deploy.md) for a step-by-step Fly.io setup.

## Hotsauce and the usual stack, side by side

| | Hotsauce | Typical stack |
|---|---|---|
| **Price** | Free and open source. You pay for hosting and your own AI usage | A per-person subscription each for docs, meeting notes, tasks, dictation and screen recording |
| **Where your files live** | Markdown in git, on your server or in your GitHub organization | Each vendor's cloud, in each vendor's format |
| **Leaving** | Copy the repository | An export per app |
| **Agents** | Built-in MCP server across the suite | Varies by app |
| **Branding** | Name, logo, colors, fonts, default look | Workspace name and icon |
| **Source code** | AGPL-3.0, on GitHub | Closed |

## What it costs

| | Monthly |
|---|---|
| Hosting on Fly.io (one small machine, 3 GB disk) | about $6 |
| *or* hosting on Cloudflare (Workers Paid plus a small always-on container) | about $13–15 |
| Anthropic (meeting notes, Ask, cleanup) for a team of ten | a few dollars |
| Deepgram (transcription) | a few dollars |
| Cloudflare R2 for video, audio and files | free up to 10 GB |

## Get started

Three ways in, all following one step-by-step guide, [hotsauce.work/install.md](https://hotsauce.work/install.md).
Each ends at a setup wizard in your browser that walks you through your organization, brand, Google
sign-in (through a free Clerk account), AI keys and storage. It takes about fifteen minutes.

![The setup wizard's first page](docs/screenshots/setup.webp)

### One click on Cloudflare (about $13–15 a month)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/hotsauce-suite/hotsauce)

1. Switch your Cloudflare account to [Workers Paid](https://dash.cloudflare.com/?to=/:account/workers/plans)
   ($5 a month). Containers need it.
2. Click the button. Cloudflare copies Hotsauce to your GitHub and asks for a name, an R2 bucket, a
   **setup password** you make up, and a **master key** (a long random string you keep safe). The
   first build takes about ten minutes.
3. Open your new `workers.dev` address with `/setup` on the end and enter your setup password.

On Cloudflare the server's disk is wiped whenever it restarts, so your repositories live in a GitHub
organization and videos and audio in R2. Hotsauce keeps its own settings in the R2 bucket. The
[self-hosting guide](docs/self-host.md#cloudflare-about-1315-a-month-always-on) has the details.

### Have your AI agent install it

Paste this into Claude Code, Codex, Cursor or any coding agent:

```text
Install Hotsauce for my company by following https://hotsauce.work/install.md. Ask me before anything that needs my accounts, payment or DNS.
```

The guide gives it exact steps for Cloudflare, Fly.io or Docker, marks the steps only you can do
(sign-ups, payment, sign-in keys, DNS), and ends with checks that prove the install worked. An agent
runs this same prompt from scratch after every release.

### Fly.io (about $6 a month)

You need [Node 22](https://nodejs.org), [pnpm](https://pnpm.io) and a free [Fly.io](https://fly.io)
account.

```sh
git clone https://github.com/hotsauce-suite/hotsauce && cd hotsauce
pnpm install
scripts/deploy-fly.sh acme-office          # your app name
```

Open the setup link it prints.

### Docker on your own server

On any Linux server with Docker, this installs the newest release and prints your setup link. Give it
a domain that points at the server and it sets up HTTPS with Caddy too:

```sh
curl -fsSL https://hotsauce.work/install.sh | sudo HOTSAUCE_DOMAIN=hotsauce.acme.com sh
```

Or run [`deploy/docker-compose.yml`](deploy/docker-compose.yml) yourself. The
[self-hosting guide](docs/self-host.md) covers every option, plus custom domains and backups.

### Stay up to date

On Fly.io, Hotsauce can update itself: with a Fly deploy token set, **Settings → Data and updates**
installs each new release within about an hour and rolls back if it fails its health check.
**Settings → What's new** lists what changed in each release, in plain words (also at
[hotsauce.work/changes](https://hotsauce.work/changes)).

Each copy also has an **Update Hotsauce** workflow that checks every Monday for a new release and opens a
pull request with it, keeping your own changes. Merging deploys it: Cloudflare redeploys on every push,
and on Fly a workflow does it once you add a deploy token. See
[Staying up to date](docs/self-host.md#staying-up-to-date).

### Try it on your computer

You need Node 22, git, and pnpm 10 via `corepack enable`.

```sh
corepack enable
pnpm install
pnpm dev
```

Open http://localhost:5173 and sign in as any `@example.test` address. Nothing leaves your machine:
transcription and AI use deterministic fakes unless you set
`ASR_PROVIDER=deepgram DEEPGRAM_API_KEY=… LLM_PROVIDER=anthropic ANTHROPIC_API_KEY=…`.

## Built to last

- **Git is the source of truth.** If something can't survive deleting the database and reindexing, it
  doesn't belong in the database.
- **Your Markdown, untouched.** Hotsauce never reformats files it didn't write, and patches front matter
  in place.
- **Tested hard.** Integration tests run against local Git repositories and Forgejo, and Playwright
  drives the main journeys in a real browser.
- **Fast by default.** Speed is treated as a requirement, not an afterthought.

## Docs

- [Start here](docs/START-HERE.md): the one page to read first if you're new to the code or an AI
  agent: the apps, the architecture, running and testing, the decisions made and where the ideas
  came from.
- [Status](docs/STATUS.md): what each app does today and what it needs.
- [Self-hosting guide](docs/self-host.md): Fly, Cloudflare, Docker, the setup wizard, updates, and
  configuring by environment.
- [Hotsauce Voice guide](docs/hotsauce-voice-deploy.md): running the standalone Meetings + Dictate
  edition and its Mac app.
- [Architecture](docs/ARCHITECTURE.md): how it fits together, app by app.
- [MCP server](docs/mcp.md): connecting an AI tool (Claude, Cursor, Codex, ChatGPT, Grok…).

### Developing

```sh
pnpm lint && pnpm typecheck
pnpm test                    # unit + integration (Vitest)
pnpm build && pnpm test:e2e  # Playwright, against the built app
```

Releases number themselves: after each merge to `main` a workflow picks the next version, writes the
release notes from the pull request, and publishes the image. See [CONTRIBUTING.md](CONTRIBUTING.md#releases).

Hotsauce started as an internal tool called Hearth. A few saved names still say "hearth" on purpose,
so files, links and apps from older versions keep working: each space's `.hearth/` folder, `hearth:`
links between documents, the Mac app's `hearth://` and `hearth-dictate://` links, and commit trailers
from before 0.15 (`Hearth-Via`, `Hearth-Label`, still read beside today's `Hotsauce-Via`).

`site/` is [hotsauce.work](https://hotsauce.work), static pages on Cloudflare Workers.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems
privately: see [SECURITY.md](SECURITY.md).

## License

[AGPL-3.0](LICENSE). © 2026 Morgan Holland. You can run, change and share Hotsauce freely. If you offer a
changed version to others over a network, share your changes under the same license.
