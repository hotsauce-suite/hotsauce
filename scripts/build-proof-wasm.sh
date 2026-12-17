#!/usr/bin/env bash
# Rebuilds apps/web/src/lib/proof/proof.wasm and its sha256 manifest from crates/proof.
# Clones storytold/craft-i18n at the pinned revision so SCOWL English dictionaries
# (en-US, en-GB, en-CA, en-AU) and modern English supplements are embedded offline.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CRATE="$ROOT/crates/proof"
OUT_DIR="$ROOT/apps/web/src/lib/proof"
WASM_OUT="$OUT_DIR/proof.wasm"
MANIFEST="$OUT_DIR/proof.wasm.json"

CRAFT_I18N_REV="c239f934ace90b7939afaceb23b472ceeafd6b8a"
I18N_CACHE="${CRAFT_I18N_DIR:-/tmp/hotsauce-craft-i18n-$CRAFT_I18N_REV}"

if [ ! -d "$I18N_CACHE/language-data" ]; then
  rm -rf "$I18N_CACHE"
  git clone --depth 1 https://github.com/storytold/craft-i18n.git "$I18N_CACHE"
  git -C "$I18N_CACHE" fetch --depth 1 origin "$CRAFT_I18N_REV"
  git -C "$I18N_CACHE" checkout --quiet "$CRAFT_I18N_REV"
fi

export CRAFT_I18N_DIR="$I18N_CACHE"
export CRAFT_I18N_REQUIRED=1

cargo test --manifest-path "$CRATE/Cargo.toml"
cargo build --manifest-path "$CRATE/Cargo.toml" --target wasm32-unknown-unknown --release

mkdir -p "$OUT_DIR"
cp "$CRATE/target/wasm32-unknown-unknown/release/hotsauce_proof.wasm" "$WASM_OUT"

if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz --strip-debug "$WASM_OUT" -o "$WASM_OUT"
fi

SHA="$(sha256sum "$WASM_OUT" | awk '{print $1}')"
BYTES="$(wc -c < "$WASM_OUT" | tr -d ' ')"

cat > "$MANIFEST" <<EOF
{
  "sha256": "$SHA",
  "bytes": $BYTES
}
EOF

echo "Built $WASM_OUT ($BYTES bytes, sha256=$SHA)"
