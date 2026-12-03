## mstack-best-model-for result

| Request | Vendor | Model | Effort | How to set | Reason | Next step | Capped | Table date | Expensive |
|---|---|---|---|---|---|---|---|---|---|
| tier: cheap | claude | haiku | low | subagent: model haiku, effort low; headless: --model claude-haiku-5-5 --effort low | Cheap | raise to medium | no | 2026-11-23 | no |
| tier: standard | claude | gpt-6.2-sol | medium | subagent: model gpt-6.2-sol, effort medium | Standard | raise to high | no | 2026-11-23 | no |
| tier: most capable | claude | gpt-6.2-astra | medium | subagent: model gpt-6.2-astra, effort medium | Most capable | raise to high | no | 2026-11-23 | yes |
| tier: cheap | codex | gpt-6-luna | low | -m gpt-6-luna -c model_reasoning_effort=low | Cheap | raise to medium | no | 2026-11-23 | no |
| tier: standard | codex | gpt-6.2-sol | medium | -m gpt-6.2-sol -c model_reasoning_effort=medium | Standard | raise to high | no | 2026-11-23 | no |
| tier: most capable | codex | gpt-6.2-astra | medium | -m gpt-6.2-astra -c model_reasoning_effort=medium | Most capable | raise to high | no | 2026-11-23 | yes |
| tier: cheap | antigravity | flash | - | subagent: invoke_subagent flash | Cheap | pro | no | 2026-11-23 | no |
| tier: standard | antigravity | gpt-6.2-sol | medium | subagent: model gpt-6.2-sol, effort medium | Standard | raise to high | no | 2026-11-23 | no |
| tier: most capable | antigravity | gpt-6.2-astra | medium | subagent: model gpt-6.2-astra, effort medium | Most capable | raise to high | no | 2026-11-23 | yes |
| task: code review | codex | gpt-6.2-sol | xhigh | -m gpt-6.2-sol -c model_reasoning_effort=xhigh | Review | max | no | 2026-11-23 | no |
| task: code review | claude | opus | medium | subagent: model opus, effort medium; headless: --model claude-opus-5-5 --effort medium | Review | high | no | 2026-11-23 | no |
