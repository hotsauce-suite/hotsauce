# Performance and running cost

Learnings from the speed and cost hunt (December 2026, docs/PLAN-speed-cost-hunt.md).

- **Count git processes, not work.** Each `git` spawn has a fixed cost whatever it does: about
  2–5 ms on a laptop or CI runner, more on a busy one-CPU machine. Counts are the reliable measure;
  milliseconds measured in an agent's sandbox were inflated (see the guard-wrapper note below).
  When something is slow, put a PATH shim that logs every `git` call in front of the server and
  count. Per-file loops (`log --follow`, `ls-tree`, `cat-file` per path) are the usual culprit.
- **The same ref gets read many times.** A save read `HEAD` eight times; an idle poll read the two
  refs eight times. Read `HEAD` and `origin/main` in one `rev-parse` and pass the values down, but
  only within one attempt under the lock: anything that resets, rebases or retries must re-read.
- **Small per-member files read on every page load** (Dictate's modes, breaks, the Today layout,
  Tidy's file) go through `HeadFileCache` (apps/server/src/git/head-file-cache.ts): keyed by the
  space's indexed HEAD, cleared by the owning service right after its commit. Keep only text in
  it: anything whose blob id is a write's revision (the tasks sections file, Tidy's write) reads git.
- **Parsed index rows go stale only when the index says so.** Tasks' records and the meeting rows
  (`meetingRows`, apps/server/src/meetings/rows.ts) are kept per space and keyed on
  `index.changeCount(space)`, read before the rows. Keep them deep-frozen and keep only what the
  index holds: anything that follows the sign-in record (`homeEmail`) or the clock is worked out by
  the caller on every call. Today read every meeting row twice per load; now it reads none when
  nothing changed (2,000 meetings: Today 24 → 14 ms, the Meetings list 12 → 4 ms).
- **Index blob ids can lag git.** For anything that must match a git diff or skip deleted files,
  resolve blob ids from git at the same head (`ls-tree <head> -- paths`), then batch-read them.
  Keep a per-file fallback when the batch misses or throws.
- **A diff already names the blobs.** `git diff --raw -z --no-renames --no-abbrev` gives each
  changed path's status, new mode and new blob id in the one process that lists the changes, so
  indexing after a save reads every changed file in one `cat-file --batch` (3 processes in all,
  whatever the size of the commit). Use `--no-abbrev`, not `--abbrev=40`: the latter cuts SHA-256
  ids short. Mode `120000`/`160000` and a deleted path are what `readFile` calls not_found.
- **Read many paths at a commit in one `ls-tree -t -z --long <rev> -- paths`**, matching each
  path exactly. Without `-t`, a path that is a folder drops out when another path is inside it
  (git recurses into it instead of listing it), which a read of that path alone would not do. A
  save of 200 docs went from 211 git processes (one `ls-tree` per doc, for the share-link check)
  to 12.
- **Decide "is this name free" under the lock, in the commit.** Docs import read the folder and
  saved each doc with its own request, commit and push (100 docs: 200 requests, 1,702 git processes,
  14.5 s), and the create-only check read outside the lock, so two creates of one name could both
  win. `commit`'s `createOnly` checks every path against the HEAD it commits on, in the same
  `ls-tree` the guard reuses, and renames (`name-N`) or refuses there: 100 docs now take one request
  and 17 processes (0.23 s), and a single new doc one process fewer.
- **Push before fetching, with a lease.** When main is level with origin/main as of the last
  fetch or push, a save commits on HEAD and pushes with `--force-with-lease=main:<origin/main>`
  instead of fetching first (one doc: 13 → 6 git processes; through the app, indexing included,
  17 → 10). A plain push is not enough: if the host's main was force-pushed back, our commit is
  a fast-forward of the shorter main and would bring the dropped commits back; the lease refuses
  it. Only a clean commit may land that way: a refusal, an unclean merge or an empty diff was
  decided against a main not fetched, so it goes the fetch-first way as if never tried. When
  someone else did push first, the save costs what it did before (20), reusing the origin/main
  it read until the first fetch.
- **Hidden tabs and the Mac app's hidden window poll forever** unless told not to. Use
  `refreshWhileVisible` (apps/web/src/hooks/useLiveRefresh.ts) for any interval refresh, and
  throttle the catch-up load when the page comes back so it doesn't load twice.
- **Skipping a refresh can let a cache age out.** The offline copy evicts by last-used time; a skip
  must still touch it. A "last done" marker must be per person, cleared at sign-out, and set only
  by a round that really finished (no failed or device-answered reads, including the discovery
  lists).
- **Build an `Intl.DateTimeFormat` once.** Building one costs about 60 µs and V8 keeps none;
  reusing one costs about 4 µs. Anything run per task, wait or slot gets its zone's formatter from
  `zoneFormatter` (packages/format/src/zone-format.ts), which keeps at most 64 (zones come from
  raw request values, in any case) and never keeps a zone that throws. Fixed-zone formatters are
  module constants. 500 timed due dates went from 45 ms to 4.5 ms.
- **Let `git grep` pick the files before parsing them.** Renaming a doc in a 6,600-file space parsed
  every markdown file for links (2.9 s); one `git grep -l -z` at the move's commit for the name
  narrows it to a handful (0.3 s). Pass no `-I` (a NUL byte or a `binary` attribute would hide a
  file), no case-sensitive `*.md` pathspec (`X.MD` counts), and `-z` (else non-ASCII paths come
  back quoted). Fall back to reading everything whenever the search could miss.
- **A skeptic pass pays for itself.** About a third of the ideas died when a second agent tried to
  break them (a poll that was the only path announcing conflicts, a timer a test depended on).
- **Web unit tests time out on slow CI runners** in ways that never reproduce locally; the cause was
  usually a test checking something set in an effect, or a request still running after teardown
  (fixed in #456 and #474). Check main's CI for the same test before re-running.
- **Working in parallel worktrees:** never `git stash` (the stash list is shared across worktrees);
  give each Playwright run its own `E2E_PORT` and `E2E_SETUP_PORT`; run `pnpm build:format` before
  vitest if `@hotsauce/format` won't resolve.
- **In-app saves wait for the index.** Every in-app commit runs `afterHeadChanged` before
  replying, so reading from the index (`index.bodies`, `bodiesAt`, `getFile`) is safe for anything
  that is only displayed. Lag only matters for pushes from outside the app. Never use an index blob
  id for content that then gets committed: `git.commit` has no per-file base check.
- **Index bodies skip frontmatter with a simpler rule than the parser.** Check whether the stored
  body still opens with frontmatter (BOM, trailing spaces on `---`) and fall back to git for that
  file, so citations and line numbers stay identical.
- **A cache keyed by the indexed HEAD needs a generation counter.** Read HEAD before the file, and
  don't store a read that was already running when a write cleared the entry.
- **Agents read the local checkout, which goes stale.** Have every hunter and builder work from a
  fresh `origin/main` worktree, or they re-propose merged work and miss files that exist on main.
  Give parallel agents their own scratch subfolders.
- **Measure git with the real binary.** Agent sandboxes can put a guard wrapper in front of `git`
  that adds about 50 ms per call (`ls-tree` 2.2 ms through `/usr/bin/git`, 52 ms through the
  wrapper). Process counts from rounds 1–18 stand; their per-call milliseconds were 20–25x too high.
  Point any counting shim at `/usr/bin/git`.
- **SQLite planner traps (no ANALYZE stats here).** `ORDER BY col LIMIT n` can walk the index on
  `col` and ignore a far better filter index; `ORDER BY +col` stops that (Needs you 1.6 s → 80 ms).
  `(@x IS NULL OR col = @x)` defeats the index on `col`: use two statements. A column stored after
  a large one (`frontmatter` after `body`) pages the large one in; select only what you need.
  Assert the plan in tests with `Index.queryPlan`.
- **Quadratic pure functions hide from spawn counting.** Meeting folder suggestions froze the
  server for seconds with zero git calls; profile CPU as well as counting processes.
- **Socket events can arrive before the save's HTTP answer.** A page that reloads on a change event
  must ignore its own pending save, or it reloads over the user's typing (Boards, #500).
- **Caches keyed on `changeCount` must hold only index data.** Anything derived from the sign-in
  record (`homeEmail`) or the clock is worked out per call. A page-versions cache was killed
  because version lists change without the index changing.
- **Date-dependent tests break on some days.** A Briefcast test failed every Sunday (UTC) and
  blocked every PR for a day (#514). Pin the clock or assert the same thing for every weekday.
- **Module state imported by test setup breaks `vi.mock`.** Importing a store from `test/setup.ts`
  loads its module (and its imports) before a test's mocks apply; keep resettable stores in small
  modules of their own.
- **A shared in-memory list must be stamped with the sign-in it was loaded for**, and a load that
  lands after the stamp changed must retry rather than be dropped, or the screen keeps the
  fallback until reopened (meeting templates, #513).
- **CI's `whats-new` check needs a `- ` bullet under `## What's new`** in every PR body.
- **`git grep` as a pre-filter:** use `-z` (names can hold newlines), never `-I` (a user's
  `.gitattributes` can mark Markdown binary and hide real matches), no case-folding pathspec, and
  read exit code 1 as "no matches", not an error. Fall back to the full scan on any other failure
  (#520).
- **Batch uploads stay under the request cap.** Hono's `parseBody({ all: true })` returns an array
  for a repeated field; the client splits files into batches under the global body limit and keeps
  their order (#518).
- **Paid calls fired "early" need a cap on the client and an id on the server.** The Mac sent an
  uncapped cleanup per pause; the server finished cancelled calls anyway and counted each one as a
  dictation. Mirror the server's own speculation rules on every client, and let repeat calls carry
  one id so they adjust a count instead of adding to it (#521, #522).
- **Post PR bodies with `gh api ... -F body=@file`.** `-f body=@file` posts the literal text.
- **Stop when two rounds in a row find nothing that cuts work 3x on a common flow.** By then the
  remaining ideas were 2x refactors of core save code or product choices for the owner.
- **Counting SQL statements misleads here.** Needs you ran 315 statements in about 3 ms; time the
  request and count git processes before chasing a statement count.
- **A save that skips its read-back must keep every copy the read would have refreshed**, such as
  the device's offline copy (#524). Look for side effects of the read you remove.
- **Check a disk budget before writing, and count bytes already written once.** They have already
  left the free space, so reserving them again refuses imports that fit (#526).
- **Batch small per-click writes in memory, and make every read lay them over the file.** Catch
  me up committed and pushed `.hearth/visits.json` on each first open (15–17 git processes). Now
  marks wait up to a minute and are written in one commit, flushed again on shutdown before the
  git drain; a mark made after shutdown began is written at once. Forget only the marks a write
  actually took, so one made mid-write isn't lost, and re-read the file on a conflict so an
  outside edit is kept (ten first opens 162 → 27 git processes).
- **Check "doesn't exist yet" inside the write lock, against the HEAD you commit on.** A check
  before the lock lets two people creating the same name overwrite each other (#527).
