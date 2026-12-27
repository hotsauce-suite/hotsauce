# Performance and running cost

Learnings from the speed and cost hunt (December 2026, docs/PLAN-speed-cost-hunt.md).

- **Count git processes, not work.** Each `git` spawn costs 60–90 ms on a small machine, whatever
  it does. 200 `cat-file` calls took 14.9 s; one `cat-file --batch` for the same blobs took 70 ms.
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
