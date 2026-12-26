# Faster CI and fewer junk tests

## Status

- 2026-12-26: slice 1 in hotsauce #456. First run on it: 6.1 min wall (10.7 before, -43%), the
  same ~50 job-minutes. Integration shards 3.1-4.5 min, unit 2.0-2.3 min. The remaining long pole
  was e2e shard 1 (5.8 min, the 121-test consistency spec in one group), now split across shards. Second run: 6.1 min again, e2e shard 5 at 5.7 min (sign, pdf-tools), so browser specs go to 8 runners. Third run: 6.5 min wall with the slowest e2e shard at 4.2 min; one web test (E9) timed out, which with S5 and an appShortcuts test turned out to be assertions racing React effects plus Vitest's 5 s limit on busy runners (fixed: waits for the effect, 15 s limit in CI).
- Not done, for later: the e2e poller syncs every personal space by name with team last
  (outside-edit flakes); e2e sign-in per test could reuse a session; slow waits listed in #456.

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

- C1. Integration runs on 5 runners, unit on 3, browser specs on 8. The required checks keep their
  names (lint, typecheck, unit, integration, e2e, docker).
- C2. Vitest shards are balanced by measured file time: every file runs in exactly one shard, every
  runner computes the same split, a file with no recorded time counts as the median, and the slowest
  shard is within one file of an even split (`scripts/vitest/shard.test.ts`).
- C3. Coverage runs on pushes to main only.
- C4. Tests removed only with proof they duplicate another test (listed in the pull request).
- C5. A passing PR run's wall time drops by at least half against the baseline.
