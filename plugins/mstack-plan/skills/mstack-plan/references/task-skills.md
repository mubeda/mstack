# Skills for the approved outline

Read this in Phase 4 after the user approves the outline.

Name the skills for every phase and task with one call:

1. Load `mstack-find-skills` in called mode. Say that `mstack-plan` is calling, and give every task of the approved outline as a work item (its ID, goal and files). When the repository holds skill folders of its own that are not installed (for example `plugins/*/skills/`), add the line `Also read: <those folders>`.
2. Read its result block. Each task's Skills line takes the skills of that task's section, with their reasons. A skill every task in a phase needs goes on the phase instead.
3. When the block lists candidates for gaps, ask the user in one round which to install. For the ones accepted, load `mstack-find-skills` in user mode with one `Install: <source>@<skill>` line per accepted candidate, the source copied unchanged from the block (an `owner/repo` or a web address); it asks how to install, without searching again, and reports each candidate. A skill it reports as installed goes into the plan with the note "installed <yyyy-mm-dd>, loads in a new session". A skill for which it only showed a command for the user to run (the Antigravity plugin route) is recorded as "not installed: the user runs <the command shown>", and its task runs without that specialist until the user has installed it.
4. A gap the user skips, or a search that did not run, is recorded in `plan.md` › Decisions, so the executor knows the task runs without a specialist.
