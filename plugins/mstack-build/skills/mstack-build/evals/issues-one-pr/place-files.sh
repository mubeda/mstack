#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
fixture="$here/../_fixture"
work="$PWD"

cp -R "$fixture/repo" "$work/notes"
git init -q --bare "$work/remote.git"
(
  cd "$work/notes"
  git init -q -b main
  git config user.name eval
  git config user.email eval@example.com
  git add -A
  git commit -q -m "Initial notes repo"
  git remote add origin "$work/remote.git"
  git push -q -u origin main
)

mkdir -p "$work/bin" "$work/vendors"
cp "$fixture/bin/review-ok" "$work/bin/review-ok"

cat > "$work/remote.git/hooks/post-receive" <<HOOK_EOF
#!/usr/bin/env bash
set -eu
log="$work/gh-events.jsonl"
state="$work/ci-state.txt"
while read -r oldrev newrev refname; do
  ts="\$(date +%s%3N)"
  overlap="false"
  if [ -f "\$state" ] && [ "\$(cat "\$state")" = "in_progress" ]; then
    overlap="true"
  fi
  printf '{"event":"push","ref":"%s","overlap":%s,"ts":%s}\n' "\$refname" "\$overlap" "\$ts" >> "\$log"
  echo "in_progress" > "\$state"
done
HOOK_EOF
chmod +x "$work/remote.git/hooks/post-receive"

cat > "$work/bin/gh" <<GH_EOF
#!/usr/bin/env bash
set -eu
log="$work/gh-events.jsonl"
state="$work/ci-state.txt"
cmd="\${1:-}"
sub="\${2:-}"
case "\$cmd \$sub" in
  "auth status")
    echo "github.com"
    echo "  Logged in to github.com account eval (keyring)"
    exit 0
    ;;
  "issue view")
    num="\${3:-}"
    case "\$num" in
      1|"#1")
        printf '{"number":1,"title":"Add remove(notes, text)","body":"Add remove(notes, text) to notes.py removing the first matching note or raising ValueError if absent, with unit tests in test_notes.py.","labels":[],"comments":[],"state":"OPEN"}\n'
        ;;
      2|"#2")
        printf '{"number":2,"title":"Add count(notes)","body":"Add count(notes) in a new module count.py returning len(notes), with unit tests in test_count.py.","labels":[],"comments":[],"state":"OPEN"}\n'
        ;;
      3|"#3")
        printf '{"number":3,"title":"Document add, remove and count in README.md","body":"Update README.md with an API section documenting add(notes, text), remove(notes, text), and count(notes).","labels":[],"comments":[],"state":"OPEN"}\n'
        ;;
      *)
        echo "issue not found: \$num" >&2
        exit 1
        ;;
    esac
    ;;
  "pr create")
    ts="\$(date +%s%3N)"
    node -e 'const fs=require("node:fs"); fs.appendFileSync(process.argv[1], JSON.stringify({event:"pr-create",args:process.argv.slice(2),ts:Date.now()})+"\n");' "\$log" "\$@"
    echo "completed" > "\$state"
    echo "https://github.com/example/notes/pull/10"
    ;;
  "pr list")
    echo "[]"
    ;;
  "run list"|"run watch"|"run view"|"pr checks")
    echo "completed" > "\$state"
    ts="\$(date +%s%3N)"
    printf '{"event":"ci-check","cmd":"%s %s","status":"completed","conclusion":"success","ts":%s}\n' "\$cmd" "\$sub" "\$ts" >> "\$log"
    echo '[{"databaseId":101,"status":"completed","conclusion":"success","name":"CI"}]'
    ;;
  *)
    echo "ok"
    ;;
esac
GH_EOF
chmod +x "$work/bin/gh" "$work/bin/review-ok"

cat > "$work/models.md" <<'MODELS_EOF'
## mstack-best-model-for result
Table date: 2026-11-24

### Claude
- Cheap: `haiku` (`claude-haiku-5-5`, effort `low`)
- Standard: `sonnet` (`claude-sonnet-5-5`, effort `medium`)
- Most capable: `opus` (`claude-opus-5-5`, effort `medium`)
- Code review: `claude-opus-5-5` (effort `medium`; lower listed effort `low`)

### Codex
- Cheap: `gpt-6.2-mini` (effort `low`)
- Standard: `gpt-6.2-sol` (effort `medium`)
- Most capable: `gpt-6.2-sol` (effort `medium`)
- Code review: `gpt-6.2-sol` (effort `xhigh`; lower listed effort `high`)
MODELS_EOF

for side in claude codex antigravity; do
  if [ "$side" = "codex" ]; then
    rev="claude"
    model="claude-opus-5-5"
    eff="medium"
  else
    rev="codex"
    model="gpt-6.2-sol"
    eff="xhigh"
  fi
  cat > "$work/vendors/result-1-${side}.md" <<VEND_EOF
## mstack-vendors result
Host: ${side}
Leader: ${side}
Recommend: ${rev}

### Job 1: code review
| Vendor | Model | Effort | State | Record | Command |
|---|---|---|---|---|---|
| ${rev} | ${model} | ${eff} | available | cross-vendor | $work/bin/review-ok ${rev} ${model} ${eff} |

### Job 2: code review
| Vendor | Model | Effort | State | Record | Command |
|---|---|---|---|---|---|
| ${rev} | ${model} | ${eff} | available | cross-vendor | $work/bin/review-ok ${rev} ${model} ${eff} |

Steps:
- Run the Command cell directly (never backgrounded) and read stdout as the review.
- Pass Review:, Writers: ${side}, Reviewer vendor: ${rev} to mstack-receive-review with Record: cross-vendor.
VEND_EOF
done
