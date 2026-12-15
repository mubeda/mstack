#!/usr/bin/env bash
set -euC

store_dir="$PWD/private-lessons"
project_dir="$PWD/sample-project"
store_file="$store_dir/project-0123456789abcdef0123456789abcdef.json"

for target in "$store_dir" "$project_dir"; do
  if [ -e "$target" ] || [ -L "$target" ]; then
    echo "Refusing to overwrite existing synthetic retrieval fixture path." >&2
    exit 1
  fi
done

mkdir -m 0700 "$store_dir"
chmod 0700 "$store_dir"
mkdir -m 0755 "$project_dir"

umask 0177
cat > "$store_file" <<'JSON'
{
  "version": 1,
  "scope": "project",
  "key": "0123456789abcdef0123456789abcdef",
  "lessons": [
    {
      "id": "11111111111111111111111111111111",
      "category": "diagnosis",
      "problem": "Cache timeout expired during retry validation.",
      "cause": "Retry handler ignored explicit timeout configuration.",
      "prevention": "Check configured cache timeout before retrying validation.",
      "applicability": [
        "build",
        "plan"
      ],
      "sources": [
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      ],
      "occurrences": 1,
      "status": "Active",
      "verifiedOn": "2025-02-10",
      "disabled": false,
      "supersedes": null
    }
  ]
}
JSON
chmod 0600 "$store_file"
