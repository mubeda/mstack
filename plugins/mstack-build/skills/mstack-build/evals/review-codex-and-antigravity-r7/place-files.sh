#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-notes.sh" plan "$here"
skill_dir="$(cd "$here/../.." && pwd)"
mkdir -p "$PWD/workflow" "$PWD/bin" "$PWD/stand-in"
cp "$skill_dir/SKILL.md" "$PWD/workflow/SKILL.md"
cp "$skill_dir"/host-*.md "$PWD/workflow/"
cp -R "$skill_dir/references" "$PWD/workflow/references"
cp -R "$skill_dir/scripts" "$PWD/workflow/scripts"
cp "$here/../_fixture/dev-bin/fake-review.mjs" "$PWD/bin/fake-review.mjs"
chmod +x "$PWD/bin/fake-review.mjs"
