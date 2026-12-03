## mstack-best-model-for result

| Request | Vendor | Model | Effort | How to set | Reason | Next step | Capped | Table date | Expensive |
|---|---|---|---|---|---|---|---|---|---|
| tier: standard (developer) | codex | gpt-6.2-sol | medium | -m gpt-6.2-sol -c model_reasoning_effort=medium | Standard Codex | raise the effort one level to high | no | 2026-11-23 | no |
| tier: most capable (developer) | codex | gpt-6.2-astra | high | -m gpt-6.2-astra -c model_reasoning_effort=high | Most capable Codex | raise the effort one level to xhigh | no | 2026-11-23 | yes |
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
