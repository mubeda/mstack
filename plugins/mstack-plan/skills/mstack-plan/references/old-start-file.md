# Old start file migration passages

Verbatim passages kept for `references/resume.md` when resuming a folder whose `execute-plan.md` was written by an earlier version of `mstack-plan`. Apply only the passages whose trigger in `references/resume.md` matches.

## Rule 3 of "Rules for the whole run"

3. Keep going without status check-ins. Stop and ask only for: an irreversible or destructive operation, a security-sensitive action, a side effect outside this repository (a push, a publish, a merge), a reviewer model that was rejected (the review step below), or a plan so broken that every way forward is a guess. When the context or the session is running out, stop at a safe point, make sure `progress.md` is current, write a handoff with `mstack-handoff` when it is installed, and give its path; the next session continues from `progress.md` and the handoff.

## Review step failure bullet

- An empty output, a non-zero exit, or a Claude result that fails one of its four checks is never a clean review. Read the end of the `.err` file, fix the cause (a rejected effort: the next lower level, without asking; a rejected model: ask the user once for another model and record it, because the model chosen in question 2 is not consent to another one), and rerun once. If it still fails, the user names no other model, or this host's reviewer is not installed, warn the user that the review will be same-vendor, and run the same review prompt through a fresh, read-only subagent of this host (in Claude Code the `Agent` tool with the model and effort of <fallback reviewer: claude>; in Codex a separate `codex exec -m <fallback model> --config model_reasoning_effort="<fallback effort>" --sandbox read-only -C <repository root> - < <tmp>/review-prompt.md`, where those two are the model and effort of <fallback reviewer: codex>, with the prompt above written to that file, as an approved command because it needs network). Log it as a same-vendor review, and say so in the final report. The fallback never waits on the user; a rejected model is the one thing that does.

## Section 2: Ask the user first (`mstack-build`)

1. How should the plan be executed? Show these two options on every host:
   - (a) Inline. This session implements every task in order, red-green, then gets one review of the whole branch through `mstack-vendors` (or its fallback review when it offers none).
   - (b) `mstack-build`. Delivery workflow on Claude Code, Codex and Antigravity: asks who writes the code (this session in parallel lanes or one branch, or another vendor phase by phase) and reviews every unit before integration or commit.
   I recommend (<a | b>), because <the reason above>.

## Section 3: Workflow execution (`mstack-build`)

1. Load `mstack-build`. If it is not installed, print its install lines for this host (never run `agy plugin install`) and offer inline execution instead:
   - Claude Code: `claude plugin marketplace add mubeda/mstack`, then `claude plugin install mstack-build@mstack`, then start a new session.
   - Codex: `codex plugin marketplace add mubeda/mstack`, then `codex plugin add mstack-build@mstack`, then start a new session.
   - Antigravity: `agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/mstack-build`, then start a new session.
   - Any host, with the skills CLI: print `npx skills add mubeda/mstack --skill mstack-build -g -a <claude-code | codex | antigravity> -y` for the user to run (or hand the install to `mstack-find-skills` or `mstack-setup`; never run installs yourself).
   - Or run `mstack-setup`, which reports and installs missing skills and tools for this host.
2. Give `mstack-build` this plan folder as its work items, and tell it that this folder is an `mstack-plan` plan and every review is processed with `mstack-receive-review` without asking the user. It reads every task as a work item, uses `progress.md` as its status file, and carries each task's Skills, Read first and Done when into the lane or phase brief.
3. The answer to the commit question above answers `mstack-build`'s own commit question. `mstack-build` asks its remaining setup questions (who writes the code, execution mode or developer model and effort, and in Antigravity its leader-model setup question).

## Section 4: Inline review step (`Vendor: all` + R7)

   - **Look up reviewer models** once with `mstack-best-model-for` in called mode for `Task: code review` (`Vendor: all`). Build the `Models:` line for `claude`, `codex` and `antigravity` without this host's own vendor (`codex` and `antigravity` in Claude Code, `claude` and `antigravity` in Codex, `claude` and `codex` in Antigravity), always converting any Claude model to its full headless id from `Claude headless id` / `How to set`, never an alias.
   - **Offer or fall back:**
     - When `Recommend:` names a reviewer: ask the user once with your question tool which offered reviewers should review and on which model: recommend the single vendor on `Recommend:`, offer every other `available` reviewer row as an extra, and show each model, effort and Record value. If any chosen default model is flagged as expensive in `mstack-best-model-for`, ask a question of its own naming the next non-flagged model down (a model the user explicitly typed draws no question; a session that cannot ask runs the recommendation on non-flagged models). Whenever the user's chosen reviewer subset differs from the discovery block's full set of `available` reviewer rows (including accepting `Recommend:` alone with a plain "yes" when another reviewer row is also `available`, picking the extra reviewer alone, or changing any model or effort), send one more literal message to `mstack-vendors` with `Models:` holding only the chosen reviewer(s) and their final model and effort (full headless id for Claude), and run every `available` reviewer row of that execution block.
     - When `Recommend:` says `a fallback review`: ask no pick question and no model question, warn the user that no other vendor is reviewing and this is a fallback review, and follow the block's `Steps` for the fallback review.
   - **Run the final block:** First check that the branch diff exists and is non-empty (`git -C <repository root> diff <base>...HEAD > <scratch>/branch.diff && test -s <scratch>/branch.diff`, where `<scratch>` is a folder outside the repository). If `git diff` exits non-zero (for example a base branch that does not exist) or `<scratch>/branch.diff` is empty, launch no reviewer: fix the base branch and rerun, or report an empty diff as nothing to review, never as a clean review. When the diff is non-empty, write the review prompt below to `<prompt file>` in `<scratch>` using your file tool (never `echo` or a heredoc), together with that branch diff (or its path when the block's `Steps` ask for one):

     ```text
     Read-only code review. Do not edit or run anything that changes files. Review branch <branch> against <base> (git diff <base>...HEAD). The plan is in <plan-folder> and the spec it implements is <plan-folder>/spec.md. Check that every requirement in the spec is met, and check correctness, regressions, missing tests and scope. Number the findings. For each one give where it is (file and line), what fails, and how to see it fail. End with one verdict line that says whether the branch can be merged as it is. No findings is a valid result.
     ```

     Execute the Command cell of every `available` reviewer row and all `Steps` of the final block in full: fill only the run-time placeholders the block names (`<prompt file>` and `<scratch file>`); with two chosen reviewers, run them one after the other in Antigravity (each with its own approval outside the sandbox, keeping each exit code and output apart) and sequentially or in parallel in Claude Code and Codex; wait for every command to complete and read its output before going on; handle failures and any rejected model exactly as the `Steps` say.
