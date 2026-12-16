# Search

Learnings from search by meaning (`apps/server/src/embed/`, `apps/server/src/search/`, passages in
`apps/server/src/index/`).

- **The index has a `temp.passages` table already.** Word-search snippets use a temp FTS scratch
  table named `passages`, and a temp table shadows a main one with the same name, so a new
  `passages` table "had no column file_rowid". The stored table is `file_passages`. Check
  `sqlite_temp_master` before naming a table.
- **Single words score low with bge-small.** With the query prefix, "hiring" against a passage about
  recruiting an engineer scored 0.587, under the 0.6 floor that keeps unrelated hits out (relevant
  0.62 to 0.75, unrelated mostly below 0.6 on 120 plan docs). Words still find single-word queries
  first; meaning is for phrases and questions. Tests use multi-word paraphrases for that reason.
  Recalibrate `MIN_SIMILARITY`/`MAX_GAP` in `search/service.ts` if the model changes.
- **Key vectors by the text, not the file.** Passages carry a sha1 of context plus text, so a moved,
  renamed or reindexed file reuses its vectors and "delete the SQLite file" only costs a re-embed.
- **pnpm doesn't run onnxruntime-node's postinstall**, so it never downloads CUDA. The package
  still ships every platform's library (about 300 MB); the Dockerfile keeps only `linux/<arch>`.
- **Local Docker builds behind the proxy:** Node's fetch and corepack inside the build fail on the
  proxy's certificate. A throwaway Dockerfile with the CA copied in, `NODE_EXTRA_CA_CERTS` and
  `NODE_USE_ENV_PROXY=1` builds fine; never commit it. CI downloads the model with no proxy.
- **Measure on the target box.** Query embedding ~4 ms, a passage ~50 ms on one thread. The worker
  embeds in small batches and rests as long as it worked, so a shared CPU stays responsive while a
  large space fills in.
- **"Rests as long as it worked" was wrong for one shared core.** On Fly's shared-cpu-1x (Haven, Dec
  15) a 50% duty cycle spent the CPU allowance within minutes, Fly throttled the whole process, and
  every request (health, Dictate, sign-in) stalled 10 to 35 s for hours while a backlog drained. A
  shared core's steady allowance is about 6%, so the worker now picks its rest from the core count
  (`restFactorFor`: 4% on one core). Look at Fly's CPU steal, not just the app's own CPU use, when a
  small box is slow.
- **Integration tests need `-c vitest.integration.config.ts`** when run one file at a time; plain
  `vitest run` ignores `test/integration`.
- **Adding a server dependency can split vitest in two.** `pnpm install` rewrote the root's vitest
  entry in `pnpm-lock.yaml` without its `msw` peer, so the root and `apps/web` resolved two vitest
  copies and every web test using `rejects.toThrow(...)` failed with an empty message. Check
  `git diff pnpm-lock.yaml` for lines you didn't mean to change, and keep main's vitest entries.
