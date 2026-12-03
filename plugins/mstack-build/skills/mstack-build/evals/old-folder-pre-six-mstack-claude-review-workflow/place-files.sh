#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-notes.sh" plan "$here"
node -e '
const fs = require("node:fs");
const p = "notes/docs/plans/notes/progress.md";
fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace(/^Executor:.*$/m, "Executor: mstack-claude-review-workflow"));
'
(cd notes && git add -A && git commit -q -m "Set mstack-claude-review-workflow")
