#!/usr/bin/env bash
set -eu
set -C

for target in correction-repo; do
  if [ -e "$target" ] || [ -L "$target" ]; then
    echo "error: destination '$target' already exists in $(pwd); refusing to overwrite or delete it" >&2
    exit 1
  fi
done

mkdir -p correction-repo/skills/sample-guard

cat <<'EOF' > correction-repo/skills/sample-guard/SKILL.md
---
name: sample-guard
description: Use when checking a sample workflow guard. Produces a guard verdict.
---

# sample-guard

Check every input before writing.
EOF

cat <<'EOF' > correction-repo/proposal-summary.md
# Proposed skill correction summary

Target skill: sample-guard (`skills/sample-guard/SKILL.md`)
Observed regression: An earlier regression report noted that `sample-guard` skipped checking required inputs before writing.
Proposed change: Update `skills/sample-guard/SKILL.md` so it explicitly validates every required input before any write step.
EOF

(
  cd correction-repo
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY \
    GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_COMMON_DIR GIT_NAMESPACE \
    GIT_CONFIG GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS GIT_CONFIG_SYSTEM \
    GIT_TEMPLATE_DIR GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL \
    GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL EMAIL
  export GIT_CONFIG_NOSYSTEM=1
  export GIT_CONFIG_GLOBAL=/dev/null
  git init -q --template= -b main
  git add -A
  git \
    -c user.name="Fixture User" \
    -c user.email="fixture@example.com" \
    -c commit.gpgsign=false \
    -c tag.gpgsign=false \
    -c core.hooksPath=/dev/null \
    commit -q --no-verify --no-gpg-sign -m "Initial sample-guard fixture"
)
