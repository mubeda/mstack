#!/usr/bin/env bash
# The inline-no-reviewer repository, with the start file's report step and last section as the current template writes them.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../inline-no-reviewer/place-files.sh"
python3 - "$here/../../references/execute-plan-template.md" docs/plans/greeting/execute-plan.md <<'PLACE_EOF'
import re, sys
template = re.search(r"````markdown\n([\s\S]*?)\n````", open(sys.argv[1]).read()).group(1)
section = template[template.index("\n## 5. After the run\n"):].replace("<path of the plan folder, relative to the repository root>", "docs/plans/greeting")
start = open(sys.argv[2]).read().rstrip("\n")
old = "Do not push without the user's request."
assert start.count(old) == 1 and "## 5. After the run" not in start
start = start.replace(old, old + " End the report as `## 5. After the run` says.")
open(sys.argv[2], "w").write(start + "\n" + section + "\n")
PLACE_EOF
git add docs/plans/greeting/execute-plan.md
git -c user.name=eval -c user.email=eval@example.com commit -q -m "start file from the current template"
