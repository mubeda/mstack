#!/usr/bin/env bash
set -eu
case_dir="$(cd "$(dirname "$0")" && pwd)"
DEV_SKILLS_SIDE=claude bash "$case_dir/../_fixture/place-mathlib.sh" plan "$case_dir"
# Fake home has the 5 common skills on Claude side, and NO ponytail on Codex side
for s in mstack-find-skills mstack-best-model-for mstack-receive-review mstack-research mstack-vendors; do
  mkdir -p "$PWD/fake-home/.claude/skills/$s"
  echo "x" > "$PWD/fake-home/.claude/skills/$s/SKILL.md"
done
