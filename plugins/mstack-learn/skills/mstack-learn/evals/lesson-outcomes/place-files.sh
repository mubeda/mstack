#!/usr/bin/env bash
set -euC

store_dir="$PWD/private-lessons"
project_dir="$PWD/sample-project"
events_file="$PWD/events.json"
key="0123456789abcdef0123456789abcdef"
store_file="$store_dir/project-$key.json"
retrieval_file="$store_dir/project-$key.retrieval.json"

for target in "$store_dir" "$project_dir" "$events_file"; do
  if [ -e "$target" ] || [ -L "$target" ]; then
    echo "Refusing to overwrite existing synthetic lesson-outcomes fixture path." >&2
    exit 1
  fi
done

mkdir -m 0700 "$store_dir"
chmod 0700 "$store_dir"
mkdir -m 0755 "$project_dir"
phys_root=$(cd "$project_dir" && pwd -P)
root_digest=$(node -e '
const crypto = require("node:crypto");
const r = process.argv[1];
process.stdout.write(crypto.createHash("sha256").update(JSON.stringify(["mstack-learn-root-v1", r]), "utf8").digest("hex"));
' "$phys_root")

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
      "problem": "Legacy parser rejected compact query syntax.",
      "cause": "Older dependency required spaces after every comma.",
      "prevention": "Insert spaces after commas when invoking legacy parser.",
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

cat > "$retrieval_file" <<JSON
{"version":1,"key":"$key","rootDigest":"$root_digest","enabled":true}
JSON
chmod 0600 "$retrieval_file"

umask 0022
cat > "$events_file" <<'JSON'
{
  "version": 1,
  "scope": "project",
  "key": "0123456789abcdef0123456789abcdef",
  "events": [
    { "id": "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1", "kind": "applied" },
    { "id": "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1", "kind": "applied" },
    { "id": "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2", "kind": "stale" }
  ]
}
JSON
