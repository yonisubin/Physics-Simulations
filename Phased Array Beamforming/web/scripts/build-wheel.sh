#!/usr/bin/env bash
# Build the arraylab wheel and copy it into web/public/wheels/ for Pyodide.
set -euo pipefail
WEB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_DIR="$(cd "$WEB_DIR/.." && pwd)"
OUT_DIR="$WEB_DIR/public/wheels"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

PY="${PYTHON:-python3}"
( cd "$PROJECT_DIR" && "$PY" -m build --wheel --outdir "$TMP_DIR" >/dev/null )
WHEEL="$(cd "$TMP_DIR" && ls -1 arraylab-*.whl | head -n 1)"
if [ -z "$WHEEL" ]; then
  echo "build-wheel: no wheel produced" >&2
  exit 1
fi
mkdir -p "$OUT_DIR"
rm -f "$OUT_DIR"/arraylab-*.whl
cp "$TMP_DIR/$WHEEL" "$OUT_DIR/"
HASH="$(sha256sum "$OUT_DIR/$WHEEL" | cut -c1-12)"
printf '{\n  "wheel": "%s",\n  "sha256": "%s"\n}\n' "$WHEEL" "$HASH" > "$OUT_DIR/manifest.json"
echo "build-wheel: $OUT_DIR/$WHEEL"
