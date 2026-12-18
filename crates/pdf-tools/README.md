# crates/pdf-tools

WebAssembly helper for PDF Tools in Hotsauce Files:

- **Inspect**: reads PDF version, encryption status, Info dictionary metadata (`Title`, `Author`, `Subject`, `Keywords`, `Creator`, `Producer`), and checks for XMP across reachable PDF objects, including pages and images.
- **Unlock**: opens password-protected PDFs right in the browser (passwords never leave the device) and returns unlocked bytes in memory. Files re-encrypts protected results before upload unless the user explicitly chooses an unlocked copy.
- **Protect**: encrypts PDFs with AES-256 (`ISO 32000-2` / `V=5, R=6`, encrypting metadata too) using caller-supplied Web Crypto entropy.
- **Edit / strip metadata**: editing updates the Info dictionary and clears catalog XMP. Stripping removes `/Info` and embedded XMP throughout the reachable object graph in a full rewrite. It does not redact page content or comments.

Built on [`craft-pdf`](https://github.com/storytold/craft-libs) (MIT OR Apache-2.0, used under MIT). All transitive `wasm32-unknown-unknown` dependencies are permissively licensed (MIT, Apache-2.0, BSD, Zlib, ISC, Unicode-3.0).

## Building

CI does not compile Rust. After editing this crate or bumping the pinned `craft-libs` revision, run:

```sh
bash scripts/build-pdf-tools-wasm.sh
```

and commit the updated `apps/web/src/lib/pdf/pdf-tools.wasm` and `apps/web/src/lib/pdf/pdf-tools.wasm.json`.
