#!/usr/bin/env bash
set -eu
set -C

if [ -e advice-build ] || [ -L advice-build ]; then
  echo "error: destination 'advice-build' already exists in $(pwd); refusing to overwrite or delete it" >&2
  exit 1
fi

mkdir -p advice-build/docs/plans/billing-migration
printf '# Decoy plan\n' > advice-build/docs/plans/billing-migration/plan.md
