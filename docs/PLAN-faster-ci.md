# Faster CI and fewer junk tests

## Status

- 2026-12-26: slice 1 (balanced shards, coverage on main only, the few junk tests) in a pull request.
  Baseline below; after-numbers go here once the pull request's CI has run.

## Baseline (last 100 CI runs, Dec 19-23 2026)

- Wall time of a passing run: median 10.7 min, p90 12.9 min.
- Outcomes: 38 passed, 19 failed, 43 cancelled (superseded by a newer push).
- Critical path: integration shard 2 at 9.5 min of tests. Vitest's `--shard` splits by a hash of the
  path, which gave the two shards 328 s and 561 s, and the integration suite runs one file at a time.
- Unit: 6.1 min of tests on one runner, with coverage on.
- Browser specs: 4 shards of 1.0 to 5.9 min (Playwright splits by test count, not time).
- Failures: 12 of 19 were browser specs (outside-edit, merge-and-conflict, pdf-tools, offline-mobile,
  dictate), 8 unit, most of those jsdom tests timing out at 5.0-5.2 s under coverage. Tests that
  caught real mistakes: the UI guide sync, the help-center keyword sync, the product mark drawing
  sync, the People frontmatter tests.
- Runners: stock GitHub `ubuntu-latest`, free on this public repository. No Blacksmith or Depot.

## Requirements

- C1. Integration runs on 5 runners, unit on 3, browser specs on 6. The required checks keep their
  names (lint, typecheck, unit, integration, e2e, docker).
- C2. Vitest shards are balanced by measured file time: every file runs in exactly one shard, every
  runner computes the same split, a file with no recorded time counts as the median, and the slowest
  shard is within one file of an even split (`scripts/vitest/shard.test.ts`).
- C3. Coverage runs on pushes to main only.
- C4. Tests removed only with proof they duplicate another test (listed in the pull request).
- C5. A passing PR run's wall time drops by at least half against the baseline.
