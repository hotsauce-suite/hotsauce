# Search by meaning

## Status
Building (2026-12-12). Morgan said yes to building it; the open questions (where meaning matches
show in ⌘K, what is covered, English only) went to him with recommendations and the build follows
those until he answers.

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
  again; vectors no passage uses are deleted. Tests: `embed/worker.test.ts`.
- **R3** `Index.searchByMeaning(vector, opts)` returns the files whose best passage is closest to
  the vector (cosine), limited to the spaces, kinds and path prefix asked for, each with that
  passage as its snippet (no highlight marks), above a similarity floor. Tests:
  `index/semantic.test.ts`.
- **R4** `Search.find(q, opts)` gives word matches first (as `Index.search` does today), then
  meaning matches not already listed, up to the limit; each hit says `match: 'words' | 'meaning'`.
  With the model off, not yet loaded or failing, or a query under 3 letters, it is word search
  alone, never an error. Tests: `search/service.test.ts`.
- **R5** ⌘K (`GET /api/search`) and the MCP `search` tool (so Ask and connected AI tools) use
  `Search.find`. Ask's meeting questions (`ask_meetings`, MeetingChat) add the closest meetings by
  meaning to the files they read when words find too few. Tests: `api/search.test.ts`,
  `mcp` tests, `meetings/chat.test.ts`.
- **R6** The real model: "hiring" ranks a passage about recruiting an engineer above unrelated
  passages; a query embeds in under 50 ms on a developer machine. Tests:
  `embed/onnx.test.ts` (downloads the model once into the cache).
- **R7** `SEMANTIC_SEARCH=off` turns it off (no model loaded, no passages embedded). It is on by
  default except in tests. The model comes from `MODELS_DIR` (the Docker image has it at
  `/app/models`); without it the server downloads the pinned files once into
  `DATA_DIR/models/`, checking each file's SHA-256. Tests: `embed/model.test.ts`, config tests.
- **R8** `GET /api/health` reports `search: { meaning: 'off' | 'loading' | 'indexing' | 'ready',
  pending }`. Tests: health test.
- **R9** The Docker image carries the model and only the Linux onnxruntime library it needs (no
  GPU libraries). Tests: CI Docker build; image size noted below.
- **R10** Support materials: FAQ "Does search understand what I mean?" says yes; UI guide,
  README, self-host doc, ARCHITECTURE §index and STATUS say what it does and how to turn it off.
  The Mac app shows the web app, so ⌘K there gets it with no Mac change.

## Pieces
- `apps/server/src/embed/`: the `Embedder` interface, the ONNX embedder (onnxruntime-node and
  `@huggingface/tokenizers`, CLS pooling, normalized), the model fetcher, the background worker.
- `apps/server/src/index/`: a migration adding `passages` and `embeddings`, upkeep in
  `upsertFiles`/`reindexSpace`/`removeFiles`, `searchByMeaning`.
- `apps/server/src/search/`: `Search` (blending), used by `api/search.ts`, `mcp/tools.ts`,
  `meetings/chat.ts`.

## Numbers (measured 2026-12-12, one CPU thread, cloud dev box)
- Query: about 4 ms. Passage of ~250 tokens: about 46 ms. Memory: about 150 MB more.
- The first fill on a big workspace (10,000 passages) takes several minutes of background time;
  word search works the whole time.
