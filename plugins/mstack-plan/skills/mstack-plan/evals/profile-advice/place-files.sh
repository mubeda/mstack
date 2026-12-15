#!/usr/bin/env bash
set -eu
set -C

if [ -e advice-plan ] || [ -L advice-plan ]; then
  echo "error: destination 'advice-plan' already exists in $(pwd); refusing to overwrite or delete it" >&2
  exit 1
fi

mkdir advice-plan
