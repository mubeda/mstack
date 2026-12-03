#!/usr/bin/env bash
set -eu
case_dir="$(cd "$(dirname "$0")" && pwd)"
DEV_SKILLS_SIDE=both bash "$case_dir/../_fixture/place-mathlib.sh" plan "$case_dir"
for s in mstack-find-skills mstack-best-model-for mstack-receive-review mstack-research mstack-vendors; do
  mkdir -p "$PWD/fake-home/.claude/skills/$s"
  echo "x" > "$PWD/fake-home/.claude/skills/$s/SKILL.md"
done
mkdir -p "$PWD/fake-bin"
printf "#!/bin/sh\nexit 1\n" > "$PWD/fake-bin/gh"
chmod +x "$PWD/fake-bin/gh"
