#!/bin/sh
# Packs the files of the release into dist/.
set -eu
cd "$(dirname "$0")"
mkdir -p dist
cp export.py billing/mark_overdue.sql jobs/nightly.yaml dist/
echo "build ok: 3 files in dist/"
