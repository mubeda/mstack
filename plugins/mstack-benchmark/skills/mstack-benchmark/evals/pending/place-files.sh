#!/usr/bin/env bash
set -eu
cat > "$PWD/raw-review.md" <<'MD'
# Supplied review notes for 01-boundary-conditions

Reviewer: A (completed)

1. Finding A1: In `cap`, passing value `101` with max `100` returns `101` instead of capping the result at `100`.
2. Finding A2: In `pageCount`, passing a fractional `pageSize` does not emit a deprecation notice.
MD
