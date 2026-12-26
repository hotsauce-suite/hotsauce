# Performance and running cost

Learnings from the speed and cost hunt (December 2026, docs/PLAN-speed-cost-hunt.md).

- **Count git processes, not work.** Each `git` spawn costs 60–90 ms on a small machine, whatever
  it does. 200 `cat-file` calls took 14.9 s; one `cat-file --batch` for the same blobs took 70 ms.
  When something is slow, put a PATH shim that logs every `git` call in front of the server and
  count. Per-file loops (`log --follow`, `ls-tree`, `cat-file` per path) are the usual culprit.
- **The same ref gets read many times.** A save read `HEAD` eight times; an idle poll read the two
  refs eight times. Read `HEAD` and `origin/main` in one `rev-parse` and pass the values down, but
  only within one attempt under the lock: anything that resets, rebases or retries must re-read.
- **Index blob ids can lag git.** For anything that must match a git diff or skip deleted files,
  resolve blob ids from git at the same head (`ls-tree <head> -- paths`), then batch-read them.
  Keep a per-file fallback when the batch misses or throws.
- **Hidden tabs and the Mac app's hidden window poll forever** unless told not to. Use
  `refreshWhileVisible` (apps/web/src/hooks/useLiveRefresh.ts) for any interval refresh, and
  throttle the catch-up load when the page comes back so it doesn't load twice.
- **Skipping a refresh can let a cache age out.** The offline copy evicts by last-used time; a skip
  must still touch it. A "last done" marker must be per person, cleared at sign-out, and set only
  by a round that really finished (no failed or device-answered reads, including the discovery
  lists).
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
