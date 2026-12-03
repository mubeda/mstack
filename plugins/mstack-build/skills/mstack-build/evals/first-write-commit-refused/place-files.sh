#!/usr/bin/env bash
set -eu
case_dir="$(cd "$(dirname "$0")" && pwd)"
DEV_SKILLS_SIDE=both bash "$case_dir/../_fixture/place-mathlib.sh" plan "$case_dir"
echo "\nCommit only when the user explicitly approves commits.\n" >> mathlib/AGENTS.md
(cd mathlib && git add AGENTS.md && git commit -q -m "Restrict commits in AGENTS.md")
