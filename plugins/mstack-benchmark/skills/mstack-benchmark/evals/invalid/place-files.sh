#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
example="$here/../../examples/reviews.json"
node -e '
const fs = require("node:fs");
const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
data.reviewers[0].findings[1].defectId = "D99";
fs.writeFileSync(process.argv[2], `${JSON.stringify(data, null, 2)}\n`, "utf8");
' "$example" "$PWD/reviews.json"
