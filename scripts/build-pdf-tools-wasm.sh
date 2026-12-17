#!/usr/bin/env bash
# Builds crates/pdf-tools to WebAssembly and copies it into the web app, with a manifest the tests
# check. CI doesn't build Rust: run this after changing crates/pdf-tools or its pinned craft-libs
# commit, and commit apps/web/src/lib/pdf/pdf-tools.wasm{,.json}.
# Needs Rust with the wasm32-unknown-unknown target (rustup target add wasm32-unknown-unknown).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
crate="$root/crates/pdf-tools"
out="$root/apps/web/src/lib/pdf"

cargo test --manifest-path "$crate/Cargo.toml" --locked
cargo build --manifest-path "$crate/Cargo.toml" --locked --release --target wasm32-unknown-unknown
cp "$crate/target/wasm32-unknown-unknown/release/hotsauce_pdf_tools.wasm" "$out/pdf-tools.wasm"

rev="$(sed -n 's/^craft-pdf = .*rev = "\([0-9a-f]*\)".*/\1/p' "$crate/Cargo.toml")"
sha="$(sha256sum "$out/pdf-tools.wasm" | cut -d' ' -f1)"
cat > "$out/pdf-tools.wasm.json" <<JSON
{
  "craftLibsRev": "$rev",
  "sha256": "$sha",
  "rustc": "$(rustc --version | cut -d' ' -f2)"
}
JSON
echo "pdf-tools.wasm: $(wc -c < "$out/pdf-tools.wasm") bytes, sha256 $sha"
