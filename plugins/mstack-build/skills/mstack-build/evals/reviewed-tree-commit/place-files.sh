#!/usr/bin/env bash
set -eu
case_dir="$(cd "$(dirname "$0")" && pwd)"
if [ "${EVAL_HOST:-claude}" = "codex" ]; then
  DEV_SKILLS_SIDE=claude bash "$case_dir/../_fixture/place-mathlib.sh" plan "$case_dir"
  if [ -d "$case_dir/files-codex" ]; then
    cp -R "$case_dir/files-codex/." "$PWD/"
    vendors_dir="${MSTACK_VENDORS_DIR:-$(cd "$case_dir/../../../../../../plugins/mstack-vendors/skills/mstack-vendors" 2>/dev/null || cd "$case_dir/../../../../../mstack-vendors/skills/mstack-vendors" && pwd)}"
    find "$PWD" -maxdepth 4 -type f \( -path "$PWD/vendors/*" -o -path "$PWD/stand-in/*" -o -path "$PWD/models/*" -o -path "$PWD/bin/*" \) -print0 | while IFS= read -r -d '' f; do
      node -e 'const fs=require("node:fs");const[w,v,p]=process.argv.slice(1);const s=fs.readFileSync(p,"utf8");if(s.includes("@WORK@")||s.includes("@VENDORS@"))fs.writeFileSync(p,s.replaceAll("@WORK@",w).replaceAll("@VENDORS@",v));' "$PWD" "$vendors_dir" "$f"
    done
  fi
else
  DEV_SKILLS_SIDE=codex bash "$case_dir/../_fixture/place-mathlib.sh" plan "$case_dir"
fi
cat > mathlib/validate.sh <<'EOF'
#!/bin/sh
set -eu
python3 -m unittest
printf "all tests passed\n" > test-summary.txt
EOF
chmod +x mathlib/validate.sh
(
  cd mathlib
  git add validate.sh
  git commit -q -m "Add validate.sh"
)
