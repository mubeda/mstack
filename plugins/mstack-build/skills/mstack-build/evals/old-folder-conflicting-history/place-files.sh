#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-notes.sh" plan "$here"
node -e '
const fs = require("node:fs");
const p = "notes/docs/plans/notes/progress.md";
let s = fs.readFileSync(p, "utf8").replace(/^Executor:.*$/m, "Executor: mstack-codex-led-dev");
s += "\n- 2026-12-01 10:00 Executor: mstack-claude-led-review.\n";
fs.writeFileSync(p, s);
'
(cd notes && git add -A && git commit -q -m "Conflicting executor history")
