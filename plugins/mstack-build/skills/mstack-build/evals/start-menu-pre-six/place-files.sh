#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-notes.sh" plan "$here"
printf "# Execute plan: notes\n\n- Recommended mode: Inline\n\nInline, mstack-codex-review-workflow, mstack-claude-review-workflow, or mstack-claude-pm-codex-dev.\n" > notes/docs/plans/notes/execute-plan.md
(cd notes && git add -A && git commit -q -m "Pre-six menu under Executor: none")
