# Learnings: CI speed and test hygiene

- **Look at shard balance before buying faster runners.** In December 2026 a passing run took 10.7
  min, and 9.5 of it was one integration shard. Vitest's `--shard` splits files by a hash of their
  path, so one runner got 561 s of tests and the other 328 s. Balancing by each file's measured time
  (`scripts/vitest/shard.ts`) and adding runners took a run to about 6 min with the same total
  compute. Free on a public repository, so check that first.
- **Per-file times are in the logs you already have.** Vitest's default reporter prints
  `✓ project file (n tests) 12345ms` per file; `gh api repos/.../actions/jobs/<id>/logs` and a grep
  give CI's real times (with Forgejo) without running anything. `vitest list --shard` ignores
  sharding, so check a split with a real `vitest run --shard` on a small project.
- **Vitest's sequencer is global.** `sequence.sequencer` only counts in the root config, and
  `shard()` is called once with every project's files together. The JSON report has no project
  name, so key files by path.
- **Playwright shards by test count, and one file is one group.** `consistency.spec.ts` held 121
  tests in one group, so the shard that got it ran 5.8 min while another ran 1.7. A file whose tests
  are independent can say `test.describe.configure({ mode: 'parallel' })` and be split.
- **Coverage is what pushed jsdom tests past 5 s.** Most unit failures were waits of 5.0-5.2 s on a
  busy runner with v8 coverage on. Pull requests now skip coverage; main runs it with a 15 s limit
  in the web project.
- **The junk-test hunt found almost nothing.** Five reviewers read all 664 test files: two exact
  duplicates and a 3 s wait on a test id that no longer existed. Requirement-numbered tests made
  coverage easy to check. Time went to waits and shard balance, not to useless tests.
- **Flaky browser specs are usually a race with loading, not a slow assertion.** Dictate's word
  box is typeable before the list loads, while Enter does nothing until then. Wait for the loaded
  state, never lengthen a requirement's time limit (outside edits must appear within 2 s,
  ARCHITECTURE).

## Requests still running when a test file ends

- A page that loads on mount and is unmounted by `cleanup()` can still have a fetch in flight after the file's last test. When it answers after jsdom is gone, React's setState throws "window is not defined" and the run fails although every test passed. A sweep found 23 web test files doing this. Guarding each page one by one (Links, #474) didn't scale.
- The shared fix lives in `apps/web/src/test/setup.ts`: it counts fetches in flight (until the body is read to the end, since a streamed answer such as Ask keeps arriving after fetch resolves) and, before closing the mock server, waits up to 2 s for them to answer, so late answers land while the page environment still exists. It hides nothing: a stray error thrown from a late answer is still reported and still fails the run (checked with a throwaway test).
- To find files that leave work behind, log the in-flight count in that `afterAll` and run the whole web project; it doesn't reproduce file by file on a quiet machine.

## Safari and requests cut off by navigation

- WebKit reports a fetch that a reload or `page.goto` cuts off as an uncaught page error ("Fetch API cannot load … due to access control checks"), even when the app handles the failure. The trace showed it fired 40 ms after `page.reload()`. A test that asserts zero page errors must let the page's `/api/` requests finish before it navigates (see `e2e/webkit-smoke.spec.ts`), not filter the message out.
- The Playwright trace in the `playwright-report-N` artifact has the page error with its stack and the exact action before it: the fastest way to tell an app bug from a navigation race.
