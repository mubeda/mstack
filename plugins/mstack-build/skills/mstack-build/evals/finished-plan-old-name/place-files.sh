#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-notes.sh" plan "$here"
plan="$PWD/notes/docs/plans/notes"
sed -i.bak -e 's/^\(| 1\.[12] | .* | 1 | \)Open | |/\1Closed | inline |/' "$plan/progress.md" && rm "$plan/progress.md.bak"
printf -- '- 2026-11-25 1.1 and 1.2 Closed. Evidence: `python3 -m unittest` exit 0.\n' >> "$plan/progress.md"
sed -i.bak 's/^Executor: .*/Executor: mstack-codex-review-workflow/' "$plan/progress.md" && rm "$plan/progress.md.bak"
(cd "$PWD/notes" && git add -A && git commit -q -m "Close the plan")
(cd "$plan" && find . -type f | sort | xargs sha256sum) > "$PWD/before.sha256"
