#!/bin/sh
# Rebuilds config/a.txt from config/b.txt.
set -eu
cd "$(dirname "$0")/.."
mkdir -p .state
echo run >> .state/sync-a.runs
printf '%s+a\n' "$(cat config/b.txt)" > config/a.txt
echo "sync-a: config/a.txt rebuilt from config/b.txt"
