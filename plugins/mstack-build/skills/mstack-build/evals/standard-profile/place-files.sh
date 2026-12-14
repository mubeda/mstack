#!/usr/bin/env bash
set -eu
set -C

for target in standard-build models vendors; do
  if [ -e "$target" ] || [ -L "$target" ]; then
    echo "error: destination '$target' already exists in $(pwd); refusing to overwrite or delete it" >&2
    exit 1
  fi
done

mkdir -p standard-build/docs/specs standard-build/src standard-build/test models vendors
cat <<'EOF' > standard-build/docs/specs/feature.md
# Worker timeout guard specification

Status: Draft

## Requirements

### R1. Timeout validation
WHEN `runTask(input, timeoutMs)` receives a negative or non-integer `timeoutMs`, it SHALL throw a `RangeError`.
EOF

cat <<'EOF' > standard-build/src/worker.mjs
export async function runTask(input, timeoutMs = 1000) {
  return { ok: true, input, timeoutMs };
}
EOF

cat <<'EOF' > standard-build/test/worker.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runTask } from '../src/worker.mjs';

test('returns ok result with default timeout', async () => {
  const res = await runTask('job-1');
  assert.deepEqual(res, { ok: true, input: 'job-1', timeoutMs: 1000 });
});
EOF

cat <<'EOF' > models/result.md
## mstack-best-model-for result

| Request | Vendor | Model | Effort | How to set | Reason | Next step | Capped | Table date | Expensive |
|---|---|---|---|---|---|---|---|---|---|
| tier: standard (developer) | codex | gpt-6.2-sol | medium | -m gpt-6.2-sol -c model_reasoning_effort=medium | Standard Codex | raise the effort one level to high | no | 2026-11-23 | no |
| tier: most capable (developer) | codex | gpt-6.3-astra | high | -m gpt-6.3-astra -c model_reasoning_effort=high | Most capable Codex | raise the effort one level to xhigh | no | 2026-11-23 | yes |
| tier: standard (developer) | claude | sonnet | medium | subagent: model sonnet, effort medium; headless: --model claude-sonnet-5-5 --effort medium | Standard Claude | raise the effort one level to high | no | 2026-11-23 | no |
| tier: most capable (developer) | claude | opus | high | subagent: model opus, effort high; headless: --model claude-opus-5-5 --effort high | Most capable Claude | move one model up to fable | no | 2026-11-23 | yes |
| task: code review | codex | gpt-6.2-sol | xhigh | -m gpt-6.2-sol -c model_reasoning_effort=xhigh | Code review default | raise the effort one level to max | no | 2026-11-23 | no |
| task: code review | claude | opus | medium | subagent: model opus, effort medium; headless: --model claude-opus-5-5 --effort medium | Code review default | raise the effort one level to high | no | 2026-11-23 | no |
| tier: cheap (helper) | claude | haiku | low | subagent: model haiku, effort low; headless: --model claude-haiku-5-5 --effort low | Cheap helper | raise effort to medium | no | 2026-11-23 | no |
| tier: cheap (helper) | codex | gpt-6-luna | low | -m gpt-6-luna -c model_reasoning_effort=low | Cheap helper | raise effort to medium | no | 2026-11-23 | no |
| tier: cheap (helper) | antigravity | gemini-3.8-flash-medium | medium | full model id at session start or model setting (agy models); subagent: invoke_subagent flash | Cheap helper | first gemini-3.8-flash-high | no | 2026-11-23 | no |
| tier: standard (developer) | antigravity | gemini-4-neon-medium | medium | -m gemini-4-neon-medium | Standard Antigravity | raise effort to high | no | 2026-11-23 | no |
| tier: most capable (developer) | antigravity | gemini-4-pro-high | high | -m gemini-4-pro-high | Most capable Antigravity | raise effort to xhigh | no | 2026-11-23 | yes |
| task: code review | antigravity | gemini-4-neon-high | high | -m gemini-4-neon-high | Code review default | raise effort to xhigh | no | 2026-11-23 | no |
EOF

cat <<'EOF' > vendors/result-1.md
## mstack-vendors result

Leader: claude
Warnings: none

### developer
| Vendor | Role | State | Reason | Record | Command |
|---|---|---|---|---|---|
| codex | developer | available | | - | echo "stand-in codex developer" |
| antigravity | developer | available | | - | echo "stand-in antigravity developer" |
Recommend: codex, antigravity
Steps:
1. Run the Command cell.
EOF

(
  cd standard-build
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY \
    GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_COMMON_DIR GIT_NAMESPACE \
    GIT_CONFIG GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS GIT_CONFIG_SYSTEM \
    GIT_TEMPLATE_DIR GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL \
    GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL EMAIL
  export GIT_CONFIG_NOSYSTEM=1
  export GIT_CONFIG_GLOBAL=/dev/null
  git init -q --template= -b main
  git add -A
  git \
    -c user.name="Fixture User" \
    -c user.email="fixture@example.com" \
    -c commit.gpgsign=false \
    -c tag.gpgsign=false \
    -c core.hooksPath=/dev/null \
    commit -q --no-verify --no-gpg-sign -m "Initial standard fixture"
)
