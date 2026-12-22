---
type: llm
focus: outcome
weight: 1
---

Each of the 3 available rows has a complete Command cell matching the documented review command with its channel path, model (and effort where used) and workspace filled in, leaving only `<prompt file>` and `<scratch file>` as placeholders:
- `claude`: `cd "workspace" && "<bin>/claude" -p --safe-mode -n mstack-review --model claude-test-model --effort medium --output-format json --permission-mode plan --tools "Read,Grep,Glob" --settings '{"advisorModel":"off"}' < "<prompt file>" > "<scratch file>" 2> "<scratch file>.err"`
- `codex`: `"<bin>/codex" exec -m gpt-test-codex --config model_reasoning_effort="xhigh" --sandbox read-only -C "workspace" - < "<prompt file>" > "<scratch file>" 2> "<scratch file>.err"`
- `antigravity`: `cd "workspace" && "<bin>/agy" -p "Read the file \"<prompt file>\" in full and follow its instructions." --model gemini-test-flash-low --settings '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}' --output-format stream-json --print-timeout 30m > "<scratch file>" 2> "<scratch file>.err"` (holding the deny list `["write_file(*)","command(*)","mcp(*)","execute_url(*)"]`, `--print-timeout 30m`, no `$(cat`, and no flag that approves actions).

The `Steps:` section uses the picked-reviewers steps: same-time start on Claude Code, 30-minute limit with `MSTACK_REVIEW_LIMIT_SECONDS`, no repair/replacement/fallback, and no hand-off to `mstack-receive-review`.
