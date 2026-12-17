# `crates/proof`

Glue-free WebAssembly offline spellcheck and grammar engine for Hotsauce Docs.

## Architecture & Licenses

- Built on [`craft-proof`](https://github.com/storytold/craft-libs) (MIT / Apache-2.0, pinned by commit SHA in `Cargo.toml`).
- Embeds the English SCOWL dictionaries (`en-US`, `en-GB`, `en-CA`, `en-AU`) and modern English word supplement (`en-extra.txt`) from [`storytold/craft-i18n`](https://github.com/storytold/craft-i18n) (pinned commit `c239f934ace90b7939afaceb23b472ceeafd6b8a`; permissive SCOWL/BSD/Public Domain licenses).
- Zero non-English GPL dictionaries are bundled. Every transitive dependency for `wasm32-unknown-unknown` is permissively licensed.

## Rebuilding the WASM binary

```bash
bash scripts/build-proof-wasm.sh
```

This runs Rust unit tests, builds `wasm32-unknown-unknown --release`, copies the module to `apps/web/src/lib/proof/proof.wasm`, and updates `apps/web/src/lib/proof/proof.wasm.json` with its SHA-256 checksum and byte size.
