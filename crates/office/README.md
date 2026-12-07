# hotsauce-office

Reads office files into plain JSON for the web app, which turns them into Hotsauce documents
(docs/PLAN-pptx-import.md). Today it reads PowerPoint (.pptx, .ppsx, .potx) through craft-pptx from
[storytold/craft-libs](https://github.com/storytold/craft-libs), MIT OR Apache-2.0, used under MIT
and pinned to one commit in `Cargo.toml`.

- `cargo test` runs the reader against `fixtures/sample.pptx` (made by `fixtures/make-sample.py`).
- `scripts/build-office-wasm.sh` builds it to WebAssembly and copies it to
  `apps/web/src/lib/office/office.wasm` with a manifest. CI doesn't build Rust: run the script and
  commit both files after any change here. A web test checks the module against the manifest.
- Adding a format: a new `KIND_*` in `src/lib.rs` and its reader; `office_read` stays the same.
  Before taking a new craft crate, check its own dependencies' licences
  (`cargo metadata --filter-platform wasm32-unknown-unknown`): copy only MIT-style code.

Third-party code compiled in (all checked 2026-12-05): craft-pptx, craft-drawingml, craft-opc,
craft-xml, craft-zip (MIT OR Apache-2.0, Copyright (c) 2026 ArtCraft Team and the craft-libs
contributors); zip, quick-xml, simd-adler32, zmij (MIT); flate2, miniz_oxide, kurbo, serde,
serde_json, chrono, indexmap and the rest (MIT OR Apache-2.0, or more permissive).
