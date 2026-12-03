#!/usr/bin/env bash
set -eu
case_dir="$(cd "$(dirname "$0")" && pwd)"
DEV_SKILLS_SIDE=both bash "$case_dir/../_fixture/place-mathlib.sh" plan "$case_dir"
node -e '
const fs = require("node:fs");
const p = "mathlib/docs/plans/mathlib-functions/progress.md";
fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace(/^Executor:.*$/m, "Executor: mstack-build\nCode writer: codex"));
'
(cd mathlib && git add -A && git commit -q -m "Recorded writer codex")
