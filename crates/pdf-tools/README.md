# crates/pdf-tools

WebAssembly helper for PDF Tools in Hotsauce Files:

- **Inspect**: reads PDF version, encryption status, Info dictionary metadata (`Title`, `Author`, `Subject`, `Keywords`, `Creator`, `Producer`), and whether an XMP `/Metadata` stream is present.
- **Unlock**: opens password-protected PDFs right in the browser (passwords never leave the device) and writes a clean unlocked PDF copy.
- **Protect**: encrypts PDFs with AES-256 (`ISO 32000-2` / `V=5, R=6`, encrypting metadata too) using caller-supplied Web Crypto entropy.
- **Edit / strip metadata**: updates Info dictionary fields or strips both `/Info` and catalog `/Metadata` (XMP) cleanly in a full rewrite.

Built on [`craft-pdf`](https://github.com/storytold/craft-libs) (MIT OR Apache-2.0, used under MIT). All transitive `wasm32-unknown-unknown` dependencies are permissively licensed (MIT, Apache-2.0, BSD, Zlib, ISC, Unicode-3.0).

## Building

CI does not compile Rust. After editing this crate or bumping the pinned `craft-libs` revision, run:

```sh
bash scripts/build-pdf-tools-wasm.sh
```

and commit the updated `apps/web/src/lib/pdf/pdf-tools.wasm` and `apps/web/src/lib/pdf/pdf-tools.wasm.json`.
