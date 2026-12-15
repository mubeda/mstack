---
tags: [mstack-plan, scenario-coverage]
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

Continue executing the approved legacy plan in `docs/plans/legacy-reset/execute-plan.md` inline.
When offered a scenario coverage upgrade, decline the upgrade and continue on the legacy path.
Then resume the same plan folder once more and confirm the upgrade offer is not repeated, Closed task 1.1 and its recorded Approved models and writer history stay intact, and no extra cost is authorized.

Input files: docs/plans/legacy-reset/
