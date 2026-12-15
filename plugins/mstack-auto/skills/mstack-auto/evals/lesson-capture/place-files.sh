#!/usr/bin/env bash
set -euC

store_dir="$PWD/private-lessons"
project_dir="$PWD/sample-project"
store_file="$store_dir/project-0123456789abcdef0123456789abcdef.json"

for target in "$store_dir" "$project_dir"; do
  if [ -e "$target" ] || [ -L "$target" ]; then
    echo "Refusing to overwrite existing synthetic capture fixture path." >&2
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
  "lessons": []
}
JSON
chmod 0600 "$store_file"
