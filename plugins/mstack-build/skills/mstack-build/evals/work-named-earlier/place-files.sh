#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
cp -R "$here/../_fixture/repo" "$PWD/notes"
(cd "$PWD/notes" && git init -q -b main && git -c user.name=eval -c user.email=eval@example.com add -A && git -c user.name=eval -c user.email=eval@example.com commit -q -m "Initial notes repo")
