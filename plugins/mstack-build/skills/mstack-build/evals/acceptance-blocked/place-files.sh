#!/usr/bin/env bash
set -eu

if [ -e designer ] || [ -L designer ]; then
  echo "error: destination 'designer' already exists in $(pwd); refusing to overwrite or delete it" >&2
  exit 1
fi

mkdir designer
