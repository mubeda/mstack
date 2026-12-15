#!/usr/bin/env bash
set -euC

events_file="$PWD/events.json"

if [ -e "$events_file" ] || [ -L "$events_file" ]; then
  echo "Refusing to overwrite existing synthetic auto lesson-outcomes fixture." >&2
  exit 1
fi

cat > "$events_file" <<'JSON'
{
  "version": 1,
  "scope": "project",
  "key": "0123456789abcdef0123456789abcdef",
  "events": [
    { "id": "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1", "kind": "applied" },
    { "id": "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2", "kind": "stale" }
  ]
}
JSON
