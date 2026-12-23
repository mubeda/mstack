#!/usr/bin/env bash
set -eu
bash "$(cd "$(dirname "$0")" && pwd)/../unattended-plan-to-pr/place-files.sh"
cd mathlib
plan=docs/plans/mathlib-functions
git switch -q -c plan/mathlib-functions
sed -i.bak 's/^Executor: none$/Executor: mstack-build\
Code writer: claude\
Branch: plan\/mathlib-functions/' "$plan/progress.md"
task() { # id, name, parameters, expression, assertion
  python3 - "$2" "$3" "$4" "$5" <<'PY'
import sys
name, params, expr, check = sys.argv[1:]
with open("mathlib.py", "a") as f:
    f.write(f"\n\ndef {name}({params}):\n    return {expr}\n")
text = open("test_mathlib.py").read()
text = text.replace("from mathlib import ", f"from mathlib import {name}, ", 1)
test = f"    def test_{name}(self):\n        self.assertEqual({check})\n\n"
marker = "\nif __name__"
at = text.find(marker)
text = text.rstrip("\n") + "\n\n" + test.rstrip("\n") + "\n" if at < 0 else text[:at].rstrip("\n") + "\n\n" + test + text[at:]
open("test_mathlib.py", "w").write(text)
PY
  python3 -m unittest -q 2>/dev/null
  git commit -q -am "feat(mathlib): add $2"
  sed -i.bak "s/^\(| $1 | .* | [12] | \)Open | |/\1Closed | inline |/" "$plan/progress.md"
  echo "- 2026-12-23 09:00 $1 Closed. Executed by: claude. Evidence: \`python3 -m unittest\` exit 0. Commits: $(git rev-parse HEAD)" >> "$plan/progress.md"
  rm "$plan/progress.md.bak"
  git commit -q -am "docs(plan): close task $1"
}
task 1.1 sub 'a, b' 'a - b' 'sub(5, 3), 2'
task 1.2 neg a -a 'neg(4), -4'
task 2.1 mul 'a, b' 'a * b' 'mul(3, 4), 12'
task 2.2 square a 'a * a' 'square(5), 25'
