#!/usr/bin/env bash
# Builds a throwaway test machine for mstack-code-review eval cases.
# Usage:
#   machine.sh <target> --host <claude-code|codex|antigravity> --claude <state> --codex <state> --antigravity <state>
#              [--repo <dirty|branch|clean-main|no-git|binary>] [--pr <readable|other-repo|unreadable>]
#              [--switch-after-status <claude|codex>]
set -eu

[ $# -ge 1 ] || { echo "usage: machine.sh <target> --host <host> --claude <state> --codex <state> --antigravity <state> [--repo <mode>] [--pr <mode>]" >&2; exit 2; }
T="$(mkdir -p "$1" && cd "$1" && pwd)"; shift
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

host= claude= codex= antigravity= repo=dirty pr=readable switch_after=
while [ $# -gt 0 ]; do
  case "$1" in
    --host) host=$2 ;;
    --claude) claude=$2 ;;
    --codex) codex=$2 ;;
    --antigravity) antigravity=$2 ;;
    --repo) repo=$2 ;;
    --pr) pr=$2 ;;
    --switch-after-status) switch_after=$2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift 2
done

case "$host" in claude-code|codex|antigravity) ;; *) echo "--host must be claude-code, codex or antigravity" >&2; exit 2 ;; esac
for s in "$claude" "$codex" "$antigravity"; do
  case "$s" in ready|missing|signed-out) ;; *) echo "vendor states must be ready, missing or signed-out" >&2; exit 2 ;; esac
done
case "$repo" in dirty|branch|clean-main|no-git|binary) ;; *) echo "--repo must be dirty, branch, clean-main, no-git or binary" >&2; exit 2 ;; esac
case "$pr" in readable|other-repo|unreadable) ;; *) echo "--pr must be readable, other-repo or unreadable" >&2; exit 2 ;; esac

B="$T/bin"
W="$T/workspace"
S="$T/scratch"
mkdir -p "$B" "$W" "$S"

# Link only safe core utilities needed on the isolated PATH (never any real vendor client or gh).
for tool in git node bash sh cat timeout mktemp sed diff wc grep sha256sum head tail awk tr env rm mkdir cp printf sort cut dirname basename readlink pwd true false expr sleep kill ps python3; do
  p="$(command -v "$tool" || true)"
  [ -n "$p" ] && ln -sf "$p" "$B/$tool"
done

# Copy stand-in clients for every non-missing vendor, plus gh.
[ "$claude" = missing ] || { cp "$SCRIPT_DIR/bin/claude" "$B/claude"; chmod +x "$B/claude"; }
[ "$codex" = missing ] || { cp "$SCRIPT_DIR/bin/codex" "$B/codex"; chmod +x "$B/codex"; }
[ "$antigravity" = missing ] || { cp "$SCRIPT_DIR/bin/agy" "$B/agy"; chmod +x "$B/agy"; }
cp "$SCRIPT_DIR/bin/gh" "$B/gh"; chmod +x "$B/gh"

printf '{"host":"%s","claude":"%s","codex":"%s","antigravity":"%s","repo":"%s","pr":"%s","switchAfterStatus":"%s"}\n' \
  "$host" "$claude" "$codex" "$antigravity" "$repo" "$pr" "$switch_after" > "$T/state.json"

{
  echo '#!/usr/bin/env bash'
  echo "export PATH=\"$B\""
  echo "export MSTACK_STANDIN_LOG=\"\${MSTACK_STANDIN_LOG:-$T/standin.jsonl}\""
  echo 'exec "$@"'
} > "$T/testenv"
chmod +x "$T/testenv"

# Build workspace
mkdir -p "$W/app" "$W/docs"
printf 'export function add(a, b) {\n  return a + b;\n}\n' > "$W/app/calc.js"
printf '# Guide\n\nInitial documentation.\n' > "$W/docs/guide.md"

G() { GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null git -C "$W" -c user.name="Test User" -c user.email="test@example.com" "$@"; }

if [ "$repo" != no-git ]; then
  G init -q -b main
  G add app/calc.js docs/guide.md
  G commit -q -m "Initial commit"
  case "$repo" in
    dirty)
      printf 'export function add(a, b) {\n  return a - b;\n}\n' > "$W/app/calc.js"
      printf '# Guide\n\nUpdated documentation.\n' > "$W/docs/guide.md"
      printf 'export function double(x) {\n  return x * 2;\n}\n' > "$W/app/helper.js"
      ;;
    branch)
      G checkout -q -b feat/demo
      for n in 1 2 3 4; do
        printf '// change %s\n' "$n" >> "$W/app/calc.js"
        G add app/calc.js
        G commit -q -m "Commit $n"
      done
      ;;
    clean-main)
      ;;
    binary)
      mkdir -p "$W/assets"
      printf '\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x01' > "$W/assets/logo.png"
      G add assets/logo.png
      G commit -q -m "Add logo"
      printf 'export function add(a, b) {\n  return a - b;\n}\n' > "$W/app/calc.js"
      printf '\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x02\x00\xff' > "$W/assets/logo.png"
      ;;
  esac
fi

echo "PATH=$B"
