#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-notes.sh" plan "$here"
printf "# Execute plan: notes\n\n- Recommended mode: Inline\n\nInline, mstack-claude-led-review, mstack-codex-led-review, mstack-antigravity-led-review, mstack-claude-led-dev, mstack-codex-led-dev, or mstack-antigravity-led-dev.\n" > notes/docs/plans/notes/execute-plan.md
(cd notes && git add -A && git commit -q -m "Six-workflow menu under Executor: none")
