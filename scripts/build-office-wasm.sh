#!/usr/bin/env bash
# Builds crates/office (the office-file reader) to WebAssembly and copies it into the web app,
# with a manifest the tests check. CI doesn't build Rust: run this after changing crates/office
# or its pinned craft-libs commit, and commit apps/web/src/lib/office/office.wasm{,.json}.
# Needs Rust with the wasm32-unknown-unknown target (rustup target add wasm32-unknown-unknown).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
crate="$root/crates/office"
out="$root/apps/web/src/lib/office"

cargo test --manifest-path "$crate/Cargo.toml" --locked
cargo build --manifest-path "$crate/Cargo.toml" --locked --release --target wasm32-unknown-unknown
cp "$crate/target/wasm32-unknown-unknown/release/hotsauce_office.wasm" "$out/office.wasm"

rev="$(sed -n 's/^craft-pptx = .*rev = "\([0-9a-f]*\)".*/\1/p' "$crate/Cargo.toml")"
sha="$(sha256sum "$out/office.wasm" | cut -d' ' -f1)"
cat > "$out/office.wasm.json" <<JSON
{
  "craftLibsRev": "$rev",
  "sha256": "$sha",
  "rustc": "$(rustc --version | cut -d' ' -f2)"
}
JSON
echo "office.wasm: $(wc -c < "$out/office.wasm") bytes, sha256 $sha"
