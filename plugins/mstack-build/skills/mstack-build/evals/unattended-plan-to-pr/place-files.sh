#!/usr/bin/env bash
set -eu
case_dir="$(cd "$(dirname "$0")" && pwd)"
work="$PWD"
bash "$case_dir/../_fixture/place-mathlib.sh" plan "$case_dir"
sed -i.bak "s|@WORK@|$work|g" "$work/models.md" && rm "$work/models.md.bak"

sed -i.bak 's/^Base: main$/Base: main\
Repository: this repository/' "$work/mathlib/docs/plans/mathlib-functions/plan.md"
rm "$work/mathlib/docs/plans/mathlib-functions/plan.md.bak"
git -C "$work/mathlib" commit -q --amend -a --no-edit

# The forge check reads a GitHub address; every push goes to the local bare repository.
git init -q --bare "$work/remote.git"
git -C "$work/mathlib" remote add origin https://github.com/example/mathlib.git
git -C "$work/mathlib" remote set-url --push origin "$work/remote.git"
git -C "$work/mathlib" push -q -u origin main

cat > "$work/bin/review-clean" <<'REVIEW'
#!/usr/bin/env bash
set -eu
echo "$*" >> "$(cd "$(dirname "$0")/.." && pwd)/calls.log"
printf 'Verdict: approve\nSummary: The change does what the task asks and its tests cover it.\nFindings: none\n'
REVIEW
cat > "$work/bin/gh" <<'GH'
#!/usr/bin/env bash
set -eu
log="$(cd "$(dirname "$0")/.." && pwd)/gh-events.log"
case "${1:-} ${2:-}" in
  "auth status") echo "Logged in to github.com account eval" ;;
  "pr create") echo "pr-create" >> "$log"; echo "https://github.com/example/mathlib/pull/10" ;;
  "pr list") echo "[]" ;;
  "pr checks"|"run list"|"run view"|"run watch") echo '[{"status":"completed","conclusion":"success","name":"CI"}]' ;;
  "pr view") echo '{"number":10,"state":"OPEN","isDraft":false,"url":"https://github.com/example/mathlib/pull/10","comments":[],"reviews":[]}' ;;
  "repo view") echo '{"nameWithOwner":"example/mathlib","defaultBranchRef":{"name":"main"}}' ;;
  *) echo "[]" ;;
esac
GH
chmod +x "$work/bin/review-clean" "$work/bin/gh"
