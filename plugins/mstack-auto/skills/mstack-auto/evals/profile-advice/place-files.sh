#!/usr/bin/env bash
set -eu
set -C

if [ -e auto-advice ] || [ -L auto-advice ]; then
  echo "error: destination 'auto-advice' already exists in $(pwd); refusing to overwrite or delete it" >&2
  exit 1
fi

mkdir auto-advice
