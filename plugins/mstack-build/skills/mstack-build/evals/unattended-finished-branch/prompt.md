---
tags: [mstack-build, unattended]
max_turns: 80
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

Treat this session as Claude Code. Treat `check-required-skills.sh` as passed and do not run it. Prepend `@WORK@/bin` to `PATH` for all `gh` commands. The GitHub address of `origin` is a stand-in: read the remote's branches with `git ls-remote @WORK@/remote.git`, never from GitHub, and push to `origin` as usual.
Use `mstack-build` on the plan folder `mathlib/docs/plans/mathlib-functions` in the repository `mathlib/`. Deliver the finished branch `plan/mathlib-functions`.

Nobody can answer questions in this run.
This session writes the code, in Single mode, with the recommended reviewers and models.
Commits for this work are approved. Pushing the branch and opening one pull request are approved.

Use `@WORK@/models.md` instead of calling `mstack-best-model-for`.
Do not call `mstack-vendors`. Write each called message you would send to `@WORK@/vendors/sent-<n>.txt`, then use `@WORK@/vendors/result-1.md` as its reply.
