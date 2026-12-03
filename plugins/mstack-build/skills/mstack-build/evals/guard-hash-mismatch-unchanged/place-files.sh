#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-notes.sh" plan "$here"
echo "Extra unrecorded spec change." >> notes/docs/plans/notes/spec.md
(cd notes && git add -A && git commit -q -m "Modify spec after planning")
