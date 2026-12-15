#!/usr/bin/env bash
set -euC

dest_dir="$PWD/private-lessons"
dest_file="$dest_dir/project-0123456789abcdef0123456789abcdef.json"

if [ -e "$dest_dir" ] || [ -L "$dest_dir" ]; then
  echo "Refusing to overwrite existing synthetic lesson directory." >&2
  exit 1
fi

mkdir -m 0700 "$dest_dir"
chmod 0700 "$dest_dir"

umask 0177
cat > "$dest_file" <<'JSON'
{
  "version": 1,
  "scope": "project",
  "key": "0123456789abcdef0123456789abcdef",
  "lessons": [
    {
      "id": "11111111111111111111111111111111",
      "category": "diagnosis",
      "problem": "Retry wrapper hid the original exit code 2 validation failure.",
      "cause": "Error handler retried every non-zero status without separating invalid input.",
      "prevention": "Retry only transient IO failures and surface validation exits directly.",
      "applicability": [
        "build",
        "diagnose"
      ],
      "sources": [
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      ],
      "occurrences": 1,
      "status": "Verified",
      "verifiedOn": "2025-01-15",
      "disabled": false,
      "supersedes": null
    }
  ]
}
JSON
chmod 0600 "$dest_file"
