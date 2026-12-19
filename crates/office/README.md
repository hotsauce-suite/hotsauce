# hotsauce-office

Reads office files into plain JSON for the web app (and Files search on the server) and writes
branded PowerPoint (`.pptx`) decks from Hotsauce slides Docs. Built on crates from
[storytold/craft-libs](https://github.com/storytold/craft-libs) (MIT OR Apache-2.0, used under
MIT and pinned to one commit in `Cargo.toml`):

- Presentations: `.pptx` / `.ppsx` / `.potx` (read + write, including password-protected read) via
  `craft-pptx` and `craft-offcrypto`. Legacy `.ppt` / `.pps` / `.pot` use `craft-ppt-binary`.
  Convert encrypted legacy decks to `.pptx` first.
- Documents: `.docx` (including password-protected) via `craft-docx`, legacy `.doc` (including
  password-protected) via `craft-doc-binary`, `.rtf` via `craft-rtf`, and `.odt` / `.fodt`
  (including password-protected) via `craft-odf`, normalized through `craft-flow`.
- Spreadsheets: `.xlsx` / `.xlsm` / `.xlsb` (including password-protected) via `craft-xlsx`,
  legacy `.xls` (including password-protected) via `craft-xls`, and `.ods` / `.ots` / `.fods`
  (including password-protected) via `craft-ods` and `craft-odf`. The reader returns one sheet
  for Tables and Files search. Prefer the first visible worksheet for Excel and the first sheet for
  OpenDocument. Files search reads ordinary `.xlsx` files separately, across sheets.

- `cargo test` runs the reader and writer tests against the fixtures and generated round-trips.
- `scripts/build-office-wasm.sh` builds it to WebAssembly and copies it to
  `apps/web/src/lib/office/office.wasm` with a manifest. CI doesn't build Rust: run the script and
  commit both files after any change here. A web test checks the module against the manifest.
- Adding a format: check its dependencies' licences first
  (`cargo metadata --filter-platform wasm32-unknown-unknown`): copy only MIT/Apache-style code.

Third-party code compiled in (all checked 2026-12-17 for `wasm32-unknown-unknown`): craft-* crates
(MIT OR Apache-2.0, Copyright (c) 2026 ArtCraft Team and the craft-libs contributors); zip,
quick-xml, simd-adler32, zmij, generic-array, color_quant, fax, tiff, slab (MIT); zlib-rs (Zlib);
moxcms, pxfm (BSD-3-Clause OR Apache-2.0); encoding_rs ((Apache-2.0 OR MIT) AND BSD-3-Clause);
flate2, miniz_oxide, kurbo, serde, serde_json, chrono, indexmap, image, aes, sha1, sha2, md-5,
md4, hmac, zeroize and the rest (MIT OR Apache-2.0, or more permissive).
