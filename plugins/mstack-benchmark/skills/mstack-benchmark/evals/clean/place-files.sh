#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
example="$here/../../examples/reviews.json"
node -e '
const fs = require("node:fs");
const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const out = {
  schemaVersion: data.schemaVersion,
  caseId: "05-clean-control",
  caseVersion: data.caseVersion,
  expectedReviewers: ["A"],
  reviewers: [
    {
      id: "A",
      status: "completed",
      findings: []
    }
  ]
};
fs.writeFileSync(process.argv[2], `${JSON.stringify(out, null, 2)}\n`, "utf8");
' "$example" "$PWD/reviews.json"
