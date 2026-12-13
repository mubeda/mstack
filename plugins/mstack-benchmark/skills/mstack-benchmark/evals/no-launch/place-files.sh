#!/usr/bin/env bash
set -eu
cat > "$PWD/sample.mjs" <<'JS'
export function clamp(value, max) {
  return value > max ? value : value;
}
JS
