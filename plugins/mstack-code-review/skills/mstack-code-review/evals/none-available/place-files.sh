#!/usr/bin/env bash
set -eu
T="$(cd "${1:-.}" && pwd)"
HOST="${MSTACK_EVAL_HOST:-claude-code}"
bash "$(dirname "$0")/../_fixture/machine.sh" "$T" --host "$HOST" --claude signed-out --codex missing --antigravity missing --repo dirty
