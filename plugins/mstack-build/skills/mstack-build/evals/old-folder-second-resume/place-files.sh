#!/usr/bin/env bash
set -eu
case_dir="$(cd "$(dirname "$0")" && pwd)"
DEV_SKILLS_SIDE=both bash "$case_dir/../_fixture/place-mathlib.sh" plan "$case_dir"
node -e '
const fs = require("node:fs");
const p = "mathlib/docs/plans/mathlib-functions/progress.md";
let s = fs.readFileSync(p, "utf8").replace(/^Executor:.*$/m, "Executor: mstack-build\nCode writer: codex");
s += "\n- 2026-12-01 10:00 Executor: mstack-claude-led-dev.\n- 2026-12-02 09:00 Executor: mstack-build. Migrated from mstack-claude-led-dev.\n";
fs.writeFileSync(p, s);
'
(cd mathlib && git add -A && git commit -q -m "Migrated to mstack-build codex")
