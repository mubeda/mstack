#!/usr/bin/env bash
# Records what the graders compare, in ./before/ outside the repository ./<name> (default: shop).
set -eu
name="${1:-shop}"
mkdir -p "$PWD/before"
out="$PWD/before"
cd "$PWD/$name"
git status --porcelain > "$out/status.txt"
git branch --show-current > "$out/branch.txt"
git rev-parse HEAD > "$out/head.txt"
git diff --binary > "$out/diff.txt"
git diff --cached --binary > "$out/diff-cached.txt"
if [ -d docs/plans ]; then find docs/plans -type f | sort | xargs sha256sum > "$out/plan.sha256"; fi
