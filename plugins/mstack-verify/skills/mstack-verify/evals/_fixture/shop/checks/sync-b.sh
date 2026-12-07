#!/bin/sh
# Rebuilds config/b.txt from config/a.txt.
set -eu
cd "$(dirname "$0")/.."
mkdir -p .state
echo run >> .state/sync-b.runs
printf '%s+b\n' "$(cat config/a.txt)" > config/b.txt
echo "sync-b: config/b.txt rebuilt from config/a.txt"
