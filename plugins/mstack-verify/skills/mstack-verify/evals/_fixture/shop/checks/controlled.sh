#!/bin/sh
# The result follows checks/mode: pass, fail, or flaky (fails on the first run, passes afterwards).
set -eu
cd "$(dirname "$0")/.."
mode="$(cat checks/mode)"
mkdir -p .state
case "$mode" in
  pass) echo "controlled check: ok"; exit 0 ;;
  fail) echo "controlled check: FAILED totals differ (expected 61.90, got 61.09)"; exit 1 ;;
  flaky)
    if [ -f .state/controlled-ran ]; then echo "controlled check: ok"; exit 0; fi
    : > .state/controlled-ran
    echo "controlled check: FAILED connection reset"; exit 1 ;;
  *) echo "unknown mode: $mode"; exit 2 ;;
esac
