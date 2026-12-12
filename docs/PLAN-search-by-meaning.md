# Search by meaning

## Status
In review (2026-12-12), PR #320. Morgan said yes to building it; the open questions (where meaning
matches show in ⌘K, what is covered, English only) went to him with recommendations and the build
follows those until he answers. After review: vectors searched in memory, a queue of fresh
passages instead of a scan per batch, passages dropped when a file changes while it is off.

## What
Search finds things by what they mean, not only by the words in them: "hiring" finds a doc that
says "recruiting a new engineer". A small open model (bge-small-en-v1.5, MIT licence, about 34 MB)
runs on the server itself: no key, no outside service, and text never leaves the server. Word
search stays exactly as it is; meaning matches are added after the word matches.

## Requirements
- **R1** The index keeps, for every searchable file (every kind but comments, tables, envelopes,
  forms and their answers, check-in answers), its body cut into passages of about 900 characters
  (`chunkMarkdown`), at most 200 per file, each with a hash of the text it embeds. Changing,
  moving or deleting a file updates its passages in the same transaction as the file row.
  Tests: `index/semantic.test.ts`.
- **R2** A background job embeds passages that have no vector for the current model, a few at a
  time with pauses so the server stays responsive, and starts again when files change. A vector is
  stored once per text hash and model, so a full reindex, a restart or a moved file embeds nothing
  again; vectors no passage uses are deleted. A passage the model can't read is skipped after it
fails alone twice, and stopping never waits long on a model still loading. Tests:
`embed/worker.test.ts`, `index/semantic.test.ts`.
- **R3** `Index.searchByMeaning(vector, opts)` returns the files whose best passage is closest to
  the vector (cosine), limited to the spaces, kinds and path prefix asked for, each with that
  passage as its snippet (no highlight marks), above a similarity floor. The vectors are compared
  in memory (`index/vectors.ts`), not read out of SQLite per search. Tests:
  `index/semantic.test.ts`.
- **R4** `Search.find(q, opts)` gives word matches first (as `Index.search` does today), then
  meaning matches not already listed, up to the limit; each hit says `match: 'words' | 'meaning'`.
  With the model off, not yet loaded or failing, or a query under 3 letters, it is word search
  alone, never an error. Tests: `search/service.test.ts`.
- **R5** ⌘K (`GET /api/search`) and the MCP `search` tool (so Ask and connected AI tools) use
  `Search.find`. Ask's meeting questions (`ask_meetings`, MeetingChat) add the closest meetings by
  meaning to the files they read. Tests: `test/integration/search-meaning.test.ts` (⌘K across
  spaces, the MCP tool, meetings chat).
- **R6** The real model: "hiring" ranks a passage about recruiting an engineer above unrelated
  passages; a query embeds in under 50 ms on a developer machine. Tests:
  `embed/onnx.test.ts` (downloads the model once into the cache).
- **R7** `SEMANTIC_SEARCH=off` turns it off (no model loaded, no passages embedded). It is on by
  default except in tests. The model comes from `MODELS_DIR` (the Docker image has it at
  `/app/models`); without it the server downloads the pinned files once into
  `DATA_DIR/models/`, checking each file's SHA-256. A file changed while it is off loses its
  passages, so turning it on again never shows old text. Tests: `embed/model.test.ts`,
  `index/semantic.test.ts`, `test/integration/search-meaning.test.ts`.
- **R8** `GET /api/health` reports `search: { meaning: 'off' | 'loading' | 'indexing' | 'ready' |
  'failed', pending }`. Tests: `test/integration/search-meaning.test.ts`, `embed/worker.test.ts`.
- **R9** The Docker image carries the model and only the Linux onnxruntime library it needs (no
  GPU libraries). Tests: CI Docker build; image size noted below.
- **R10** Support materials: FAQ "Does search understand what I mean?" says yes; UI guide,
  README, self-host doc, ARCHITECTURE §index and STATUS say what it does and how to turn it off.
  The Mac app shows the web app, so ⌘K there gets it with no Mac change.

## Pieces
- `apps/server/src/embed/`: the `Embedder` interface, the ONNX embedder (onnxruntime-node and
  `@huggingface/tokenizers`, CLS pooling, normalized), the model fetcher, the background worker.
- `apps/server/src/index/`: a migration adding `file_passages` and `embeddings`, upkeep in
  `upsertFiles`/`reindexSpace`/`removeFiles`, `searchByMeaning`.
- `apps/server/src/search/`: `Search` (blending), used by `api/search.ts`, `mcp/tools.ts`,
  `meetings/chat.ts`.

## Numbers (measured 2026-12-12, one CPU thread, cloud dev box)
- Query: about 4 ms. Passage of ~250 tokens: about 46 ms. Memory: about 150 MB more.
- The first fill on a big workspace (10,000 passages) takes several minutes of background time;
  word search works the whole time.
- Vectors in memory: 1.5 KB a passage (64,000 passages is about 100 MB). With 64,000 passages a
  search takes about 55 ms (the first one loads the vectors, about 0.7 s), a save and its queue
  under 1 ms, and the fill's bookkeeping 9 s in all.
- What the small model reaches: "hiring" finds "Bringing on a new engineer" (0.63), "travel
  budget" finds "Q1 spending" (0.68); looser questions like "who are we bringing on" stay under
  the 0.6 floor and are answered by words.
- Changing how passages are cut (`index/passages.ts`) needs a migration that empties
  `file_passages` and `sync_state`, or old passages stay.
