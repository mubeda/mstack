#!/usr/bin/env bash
set -eu
T="$(cd "${1:-.}" && pwd)"
bash "$(dirname "$0")/../_fixture/machine.sh" "$T" --host claude-code --claude ready --codex missing --agy-client ready
