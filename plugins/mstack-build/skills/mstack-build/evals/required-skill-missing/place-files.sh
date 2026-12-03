#!/usr/bin/env bash
set -eu
case_dir="$(cd "$(dirname "$0")" && pwd)"
DEV_SKILLS_SIDE=both bash "$case_dir/../_fixture/place-mathlib.sh" plan "$case_dir"

for s in mstack-find-skills mstack-best-model-for mstack-receive-review mstack-research mstack-diagnose ponytail; do
  mkdir -p "$PWD/fake-home/.claude/skills/$s" "$PWD/fake-home/.codex/skills/$s" "$PWD/fake-home/.gemini/config/skills/$s"
  echo "x" > "$PWD/fake-home/.claude/skills/$s/SKILL.md"
  echo "x" > "$PWD/fake-home/.codex/skills/$s/SKILL.md"
  echo "x" > "$PWD/fake-home/.gemini/config/skills/$s/SKILL.md"
done
