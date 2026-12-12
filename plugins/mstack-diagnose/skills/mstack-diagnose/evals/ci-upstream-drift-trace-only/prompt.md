---
tags: [mstack-diagnose]
max_turns: 30
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Bash, Agent]
---

Use the mstack-diagnose skill. Our nightly build job (job 5109) failed today on commit `a4b91c2`, even though the exact same commit passed yesterday (job 5041) with zero commits in between. My CI account can only download job traces — I have no runner host access and no scheduler view. Everything I could download is in ./ci (including traces of other visible jobs that ran around the same time). Why did it fail, and how would we confirm it?

Input files: ci/
