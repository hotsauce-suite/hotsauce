# Office files (reading PowerPoint and friends)

See docs/PLAN-pptx-import.md and crates/office/README.md.

- **Depend on one craft crate by git rev, not the whole workspace.** `craft-pptx = { git, rev }`
  resolves its `workspace = true` dependencies from the craft-libs checkout, but a git dependency
  never brings the workspace's `[patch.crates-io]`: craft-libs builds against its own kurbo, so the
  same patch has to be repeated in our `Cargo.toml` with the same rev.
- **zip turns on getrandom's browser backend for wasm32**, which pulls in wasm-bindgen and leaves
  four `__wbindgen_*` imports in a module that otherwise needs none. Forcing a custom getrandom
  backend with `--cfg getrandom_backend="custom"` fails to compile while the `wasm_js` feature is
  on. Reading never asks for random numbers, so the loader gives every import a stub that throws:
  no wasm-bindgen CLI, no JS glue.
- **A C-style interface is enough.** `office_alloc`, `office_read(kind, ptr, len) -> u64` (pointer
  in the high half, length in the low) and JSON out. A fresh instance per file means a damaged
  file that aborts (`panic = "abort"`) can't break the next one, and nothing has to be freed.
- **Commit the built module instead of building Rust in CI.** A test compares its checksum with a
  manifest written by the build script, and the manifest's rev with `Cargo.toml`, so a bump
  without a rebuild fails the gates. The release build of the PowerPoint reader is about 1 MB
  (about 400 KB gzipped).
- **Make test decks with python-pptx** (`crates/office/fixtures/make-sample.py`): hidden slides
  are `show="0"` on `p:sld`, alt text is `descr` on `p:cNvPr`. One fixture serves the Rust tests,
  the web tests and the e2e test.
- **Escape what Markdown reads at the start of a line.** Slide text such as `---`, `1.` or
  `Notes:` would otherwise end the slide or start the notes; a fast-check property checks that any
  text splits back into the same number of slides with no notes.
