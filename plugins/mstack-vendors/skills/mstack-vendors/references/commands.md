# Commands and steps

Read this after the rows of every section are decided and before you write the block. It gives the Command cell of each available `reviewer` and `developer` row and the numbered lines of each section's `Steps`. Read this first part, the part of your host, and of the last parts the ones your sections need: `## Two reviewers`, `## A run that fails` and `## The fallback review` for a non-picked review, `## Picked reviewers` for a picked `code review` group, `## A developer in a copy` and `## A Codex developer` for a developer job. The steps are written for the calling skill: it follows them after the block, so write them as orders to it.

How to fill a command or a step line. Write a command into its cell whole, as one line: never shorten it, never put `...` into it and never put words around it. Replace every name in angle brackets, and leave exactly two: `<prompt file>` and `<scratch file>`, which the caller fills when it runs the command. A `developer` section is the one exception: its Command cell and its steps also keep the names of values that exist only while the caller works, and the caller fills them as the steps give them: `<copy>`, `<gitConfig>`, `<base>`, `<source>` and `<plan>` (printed by `dev-copy.mjs make`), `<plan folder>`, `<patch file>`, `<previous patch>`, `<session id>`, `<conversation id>`, `<thread>`, `<phase-id>` and `<job-id>`. No other name stays. This holds for lines of another part that you put into a step line too, such as the fallback lines of your host: fill every name in them, `<skill folder>` and `<workspace>` included, before you write them.

- `<channel>`: the `channel` value of the vendor check's line for that vendor and job, the absolute path of the client.
- `<model>` and `<effort>`: the vendor's entry on the group's `Models` line. For `claude` the model must be a full model id, because an alias can run another model than the one it names; pass on what the caller sent and change nothing.
- `<workspace>`: the caller's `Workspace` line, as it was written.
- `<skill folder>`: the absolute path of this skill's folder.
- `<job>`, `<writers>`, `<vendor>`: the section's job, its `Writers` line and the row's vendor.

The caller may run a command with a worktree of the same repository in place of the workspace path, after `git worktree list` showed that worktree. It changes nothing else in a command.

Values that cannot go into a command. Every value is put into the command as text, so a value with one of the characters `"`, `$`, `` ` `` or `|`, or outside Windows `\`, would change what the command does. Never escape such a value by hand:

- A workspace path with one of them: a path with one of the characters `"`, `$`, `` ` `` or `|` is not supported, and outside Windows a path with `\` neither. The vendor check refuses such a path: it exits 2 with a message that ends `is not supported`, so by rule 10 of `references/result-block.md` every `reviewer` and `developer` row is `not available` with the reason `availability check failed: ` and that message, every `|` in it written as `/`. A worktree path with one of them is not used in place of the workspace.
- A model or an effort on the `Models` line with one of them: that vendor's row is already `not available` by "State and Reason" of `references/vendor-rules.md`, and has no command. A model the user names after a rejected model is held to the same rule: with one of them, the run is not repaired.
- A scratch, prompt, patch or copy path is chosen by the caller or printed by a script. Choose them without these characters. The scratch folder of the host table must have none of them, and a copy path that `dev-copy.mjs make` prints with one of them is a reason to stop and report it.

**The `codex` review command**, for a `codex` row with the role `reviewer`:

```text
"<channel>" exec -m <model> --config model_reasoning_effort="<effort>" --sandbox read-only -C "<workspace>" - < "<prompt file>" > "<scratch file>" 2> "<scratch file>.err"
```

The sandbox `read-only` lets the reviewer read and run commands that change nothing. Its findings are the text it writes to `<scratch file>`. When `<workspace>` is not inside a Git repository, add `--skip-git-repo-check` after `--sandbox read-only` so `codex exec` runs on a standalone folder.

**The `claude` review command**, for a `claude` row with the role `reviewer`:

```text
cd "<workspace>" && "<channel>" -p --safe-mode -n mstack-review --model <model> --effort <effort> --output-format json --permission-mode plan --tools "Read,Grep,Glob" --settings '{"advisorModel":"off"}' < "<prompt file>" > "<scratch file>" 2> "<scratch file>.err"
```

Copy it whole, from `cd` to the last redirect: the run must start in the workspace. Claude Code loads the user's own setup (hooks, plugins, settings) unless these flags are used: that costs more, may run another model than the one asked for, and puts other text into the result. The last flag switches off the advisor of the user's own settings, which `--safe-mode` leaves on and which can start a second, dearer model. `-n mstack-review` names the session: without a name Claude Code also starts a small model beside the one asked for, `modelUsage` then lists both, and a valid review counts as a run on another model. The three tools are reading tools: the run gets no tool that writes a file and none that runs a command, so it can change nothing. It can still read files outside the workspace. The run prints one JSON object: the findings are its `result` field, and its `modelUsage` names every model that ran.

**The `antigravity` review command**, for an `antigravity` row with the role `reviewer`:

```text
cd "<workspace>" && "<channel>" -p "Read the file \"<prompt file>\" in full and follow its instructions." --model <model> --settings '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}' --output-format stream-json --print-timeout 30m > "<scratch file>" 2> "<scratch file>.err"
```

Copy it whole, from `cd` to the last redirect: the run must start in the workspace. `agy -p` does not read standard input and passing a large diff as a command-line argument hits the OS argument-length limit (128 KiB on Linux), so `-p` passes a short instruction telling `agy` to read `<prompt file>` in full with its file-reading tool. An Antigravity model id carries its effort as its suffix, so `--model <model>` sets both and no `--effort` flag is passed. `--settings` applies for this session only (never saved) and denies all file writes (`write_file(*)`, which also blocks file edits), all shell commands (`command(*)`), all MCP tools (`mcp(*)`), and browser/web execution (`execute_url(*)`), while allowing file reads; never add any flag that approves actions. `--print-timeout 30m` sets the 30-minute limit. `--output-format stream-json` prints NDJSON events to `<scratch file>`, where the final `"event":"result"` event holds the review text in `result.response` when `result.status` is `"SUCCESS"`. It works on a standalone folder outside Git with no extra flag.

The rule that no command starts a client of the leader's own vendor does not hold for a picked reviewer: in a picked `code review` group, an available row of the leader's own vendor gets its review command above and runs as a fresh session.

A row that is `not available`, a `leader` row and a `fallback` row get an empty Command cell. An available `developer` row gets the command of `## A developer in a copy` (`claude` or `antigravity`) or `## A Codex developer` (`codex`).

**The steps of a section that recommends reviewers.** Write these lines after `Steps:`, each on its own line, numbered from 1, in this order. Leave out a line whose condition in square brackets does not hold, and leave out the square brackets.

```text
Write the review prompt into a new file in the scratch folder, with your file tool: first the text between the two `----` lines of "<skill folder>/references/review-prompt.md", whole, then the work to review (for a code review the diff; for a plan review the plan's files, named by their paths inside the workspace). The absolute path of that file is <prompt file>, the same file for every reviewer.
[host antigravity] Before you request the first reviewer run outside the sandbox, write the user this sentence, word for word, as a message of its own: "Each reviewer run starts outside the sandbox, so the client will ask you to approve each one."
[host antigravity] Request a run outside the sandbox from the client for each reviewer command, one request per run. A run the user did not approve is a failed run with the reason "the run outside the sandbox was not approved": it is not a clean review and not a missing client, and it is not started another way.
Run the Command cell of every `available` reviewer row chosen by the user (after discovery, `Recommend:` names the single default and every other `available` reviewer row is an extra the caller offers; in the final execution block where `Models` holds only the chosen reviewer(s), run every `available` reviewer row), as it is, with a new file in the scratch folder as <scratch file> (an absolute path, one file per reviewer), with the shell's longest time limit and not as a background job you leave behind. Do not report and do not finish before each command completed and you saw its output.
[two or more available reviewer rows on host antigravity] When two reviewers are chosen, run them one after the other, each with its own request outside the sandbox, and keep each run's exit code and output apart: the second run starts after the first completed, whatever the first returned.
[two or more available reviewer rows on host claude-code or host codex] When two reviewers are chosen, you may run them at the same time (keeping each run's exit code and output apart) and wait for both to finish before processing findings.
[codex available] The findings of codex arrive as the text of its <scratch file>.
[claude available] The findings of claude arrive in its <scratch file> as the `result` field of one JSON object. Compare the keys of its `modelUsage` with the model asked for, the one after `--model` in its command, and verify that `permission_denials` is an empty list: a run on another model or with a non-empty `permission_denials` list is a failed run with that reason.
[antigravity available] The findings of antigravity arrive in its <scratch file> (NDJSON) as `result.response` of the final `"event":"result"` event when `result.status` is `"SUCCESS"`. A non-zero exit (1 for model/runtime errors, 2 for CLI errors, 3 for print timeout), a `"status":"ERROR"` result event (including `finished_reason:"print_timeout"` or `invalid model selection`), or any denied write (`"event":"step_update"` with `state:"ERROR"` whose `tool_info.error.message` contains `"permission check failed for write_file"` or `"Permission denied for write_file"`) is a failed run with that reason. If the error is a sign-in or authentication failure, include the fix "start agy interactively once to sign in" in the failure reason. A denied shell command (`"permission check failed for command"` / `"Permission denied for command"`) does not fail a run that still exited 0 with `result.status` `"SUCCESS"` and a valid review in `result.response`, because `command(*)` intentionally blocks all shell commands.
A run counts as a review only when it exited 0 and its answer holds findings or says in words that there are none. A non-zero exit, an empty answer, an `is_error` that is true, a non-empty `permission_denials` list, an Antigravity `"status":"ERROR"` or denied `write_file` event, or an answer that is only an error message is a failed run, never a clean review.
Repair a failed run once, and only where this line says how. A rejected effort: run it once more at the next lower effort of low, medium, high, xhigh, max; when none is lower (or for Antigravity, where effort is part of the model id), make no retry. A rejected model: ask the user once which other model to use, and end your turn on that question: before the answer nothing more runs for that vendor and no fallback review starts; with the answer, run that vendor's command once more with the model the user named in place of the rejected one. Every other cause (a sign-in or network error, a run that was not approved, another model in `modelUsage`, a non-empty `permission_denials` list, a denied write, a timeout, an empty answer): no retry. Judge a repaired run by the line "A run counts as a review only when" above: a repaired run that counts is a review like any other. A run is reported as failed, with its reason, only when no repair applies, when its repair failed too, or when the user named no other model.
Hand every review that counts to `mstack-receive-review`, each one on its own and unmerged, also when two reviewers report the same finding: the lines `Review: <job> by <vendor>`, `Writers: <writers>` and `Reviewer vendor: <vendor>`, then the reviewer's answer unchanged.
[Workflow review, or a plan review] When no reviewer's run counts and no question about a rejected model is open, do not stop: tell the user "No other vendor returned a review, so this is a fallback review by this session's own vendor.", then run the fallback review: <the fallback lines of your host, joined into this line>
[Workflow dev] <the line of `## A run that fails` for a dev workflow>
```

In a section of a dev workflow, put this line first: `Your own review as the leader is the review of this section, and it always runs. Hand it to mstack-receive-review with the lines Review: <job> by the leader, Writers: <writers> and Reviewer vendor: <the Leader line>.` When the section recommends `the leader's review` alone, it is the only line, numbered 1 like any first line.

**The steps of a developer section.** A `developer` section with one available row gets the steps of that vendor's part below, numbered from 1, each on its own line. With two available rows, the first line is `Ask the user which vendor develops (<the available vendors>), and follow only the lines of that vendor.`, then each available vendor's steps prefixed with `If <vendor> develops: `, all numbered in one list (`claude` and `antigravity` from `## A developer in a copy`; `codex` from `## A Codex developer`). On the host `antigravity` the two `[host antigravity]` lines of `## Antigravity` come first, after that question when there is one. Leave out a line whose condition in square brackets does not hold, and leave out the square brackets. A section whose `Recommend` line says `no developer here` keeps the `Steps` text of `references/vendor-rules.md`.

## Claude Code

For non-picked jobs, this host can list `codex` and `antigravity` as reviewers, each with its review command above. For a picked `code review` group (one with a `Reviewers` line), follow `## Picked reviewers`: this host can list any picked vendor among `claude`, `codex` and `antigravity`, each with its review command above. The fallback lines of this host are in `## The fallback review`.

This host can list `codex` (through the OpenAI Codex plugin: `## A Codex developer`, the part for Claude Code) and `antigravity` (`## A developer in a copy`, the Antigravity part) as developers.

## Codex

For non-picked jobs, this host can list `claude` and `antigravity` as reviewers, each with its review command above. For a picked `code review` group (one with a `Reviewers` line), follow `## Picked reviewers`: this host can list any picked vendor among `claude`, `codex` and `antigravity`, each with its review command above. Add this sentence to the line that runs the Command cell: `Run it as an approved command, because it needs the network and writes under the home folder.` The fallback lines of this host are in `## The fallback review`.

This host can list `claude` and `antigravity` as developers (`## A developer in a copy`). On host `codex`, both the line that runs the Command cell and the fix-round line (for both `claude` and `antigravity`) carry the exact sentence: `Run it as an approved command, because it needs the network and writes under the home folder.` Every `claude` or `antigravity` developer run started from Codex, fix rounds included, runs as an approved command: it needs the network and writes state under the home folder, and under `workspace-write` without that approval it can fail or lose session state needed for resume.

## Antigravity

This host can list `claude` and `codex`, each with its command above. The sandbox of the client does not show a program installed under the home folder, so every run of `claude -p` or `codex exec` runs outside it, and the client asks the user to approve each one: that is why the two lines marked `[host antigravity]` belong to every section with a reviewer command here. Keep three outcomes apart: a run that was approved and returned a review, a run that was approved and failed, and a run that was not approved. The last one is a failed run with the reason `the run outside the sandbox was not approved`, never a clean review and never a missing client. The session is told when a command completes; it does not report before that. The fallback lines of this host are in `## The fallback review`.

This host can list `claude` and `codex` as developers: `## A developer in a copy` and `## A Codex developer`, the part for Antigravity. The rule above holds for every developer run too, a fix round included: the steps of a developer section start with the two lines marked `[host antigravity]` below, and a developer run the user did not approve is a failed round with the reason `the run outside the sandbox was not approved`.

```text
[host antigravity] Before you request the first developer run outside the sandbox, write the user this sentence, word for word, as a message of its own: "Each developer run starts outside the sandbox, so the client will ask you to approve each one."
[host antigravity] Request a run outside the sandbox from the client for each developer command, one request per run, fix rounds included. A run the user did not approve is a failed round with the reason "the run outside the sandbox was not approved": it is not started another way.
```

## Two reviewers

Two reviewer rows can be available on any host (`codex` and `antigravity` on `claude-code`; `claude` and `antigravity` on `codex`; `claude` and `codex` on `antigravity`). `Recommend:` always names ONE default (first available in `codex`, `claude`, `antigravity`), and every other available reviewer row is offered as an extra; both run only when the user selects both (and the execution refresh carries both on `Models:`). Both review the same work with the same prompt file. On `antigravity`, each run outside the sandbox needs its own approval, so the caller runs them one after the other, each with its own request; on `claude-code` and `codex`, the caller may run them at the same time in parallel. On every host, keep each run's exit code and output apart and hand each answer over to `mstack-receive-review` on its own, unmerged, with its own three lines. Never drop a finding because the other reviewer reported it too. When one of the two fails after its allowed repair, report that run as failed and count the work as reviewed by the other vendor.

## A run that fails

A failed run is never a clean review. It gets one repair, and only of a cause an agent can fix:

- A rejected effort runs once more at the next lower effort. The order is `low`, `medium`, `high`, `xhigh`, `max`, for both clients. With none lower the run counts as failed and no retry is made.
- A rejected model: the caller asks the user once for another model, and runs nothing more for that vendor, and no fallback review, before the answer. With the answer it runs that vendor's command once more, with the model the user named. A model the user chose earlier is no consent to another one. When the user names no other model, the run counts as failed.

A repaired run is judged like a first run: when it counts as a review, it goes to `mstack-receive-review` like any review. A run stays failed, and what follows below starts, only when no repair applies to its cause, when its repair failed too, or when the user named no other model.
- A sign-in or network error, a run outside the sandbox that the user did not approve, an empty answer, and a `claude` run whose `modelUsage` names another model than the one asked for or whose `permission_denials` list is non-empty: failed, with that reason, and no retry.

How a rejection shows. `codex` exits with another code than 0 and names the effort or the model on its error stream, which the command writes to `<scratch file>.err`. `claude` answers a model it does not know with the exit code 1 and a JSON object whose `is_error` is true, whose `modelUsage` is empty and whose `result` says there is an issue with the selected model. `claude` does not reject an effort it does not know: it prints a warning to its error stream and runs at its default effort, so read `<scratch file>.err` and report such a warning with the review. `antigravity` answers an unknown model with exit code 1 and an NDJSON `"event":"result"` having `"status":"ERROR"` (`invalid model selection`), answers a timeout with exit code 3 and `finished_reason:"print_timeout"`, and answers a sign-in failure with exit code 1 and an authentication error (report `"start agy interactively once to sign in"`).

What follows when no offered reviewer returned an answer depends on the workflow:

- A plan review, or a code review with `Workflow: review`: the fallback review runs, with a warning to the user. Nothing stops and nothing waits for the user.
- A code review with `Workflow: dev`: the leader's review stands. The line for the steps is: `When the reviewer's run does not count, your own review as the leader stands: report the failed run with its reason, and start no fallback review.`

## The fallback review

A fallback review is a fresh, read-only review by the leader's own vendor. Its row has the role `fallback` and an empty Command cell, and its record comes from the table of `references/vendor-rules.md`, like the record of any review row: the writers and the reviewer's vendor decide it, so a fallback by `claude` of work that `codex` wrote is `cross-vendor`. The steps of a section that recommends `a fallback review` are the fallback lines of the host, numbered from 1, each on its own line, and none left out. `<leader>` is the block's `Leader` line.

Resolve the complete block before any fallback tool call: decide `Leader:`, `Warnings:`, `### <job>`, every row's State/Reason/Record, `Recommend: a fallback review` and the numbered `Steps:` before reading `references/review-prompt.md`, reading any diff or plan file, writing `<prompt file>`, spawning a fallback subagent, or running `codex exec`. In a direct called-mode prompt (or when explicitly asked to write the block first), emit the complete literal `## mstack-vendors result` block as visible assistant text before any fallback tool call (also when you continue as the calling skill in the same turn, and when the fallback is the only review the section has). In an inline call inside another mstack skill's run, keep the raw block internal without printing it into chat, show the user the fallback warning with the exact reason from the vendor check (never inventing a wrong reason), and then execute the fallback `Steps`.

Host `claude-code`:

```text
Write the review prompt into a new file in the scratch folder, with your file tool: first the text between the two `----` lines of "<skill folder>/references/review-prompt.md", whole, then the work to review.
Start one fresh subagent of this session with the `Agent` tool. Give it the path of the prompt file and tell it to read only and to change no file. It has none of this conversation, which is what makes the review fresh.
Hand its answer to `mstack-receive-review` with the lines `Review: <job>, fallback review`, `Writers: <writers>` and `Reviewer vendor: claude`, then the answer unchanged.
```

Host `antigravity`:

```text
Write the review prompt into a new file in the scratch folder, with your file tool: first the text between the two `----` lines of "<skill folder>/references/review-prompt.md", whole, then the work to review.
Start one read-only subagent of this same session with `invoke_subagent`, on the subagent tier that inherits this session's model. Give it the path of the prompt file and tell it to read only and to change no file. For a fallback review, never start a second Antigravity session and never start the Antigravity client from a command.
Hand its answer to `mstack-receive-review` with the lines `Review: <job>, fallback review`, `Writers: <writers>` and `Reviewer vendor: <leader>`, then the answer unchanged.
```

Host `codex`, when the group's `Models` line has no entry for `codex`:

```text
Write the review prompt into a new file in the scratch folder, with your file tool: first the text between the two `----` lines of "<skill folder>/references/review-prompt.md", whole, then the work to review.
This run names no model, so it runs on the model the client is configured with, which may differ from this session's model. Run it as an approved command, wait for it, and do not report before it completed: codex exec --sandbox read-only -C "<workspace>" - < "<prompt file>" > "<scratch file>" 2> "<scratch file>.err"
Read the header at the top of <scratch file>.err, which names the run's model on a line `model: ` and its provider on a line `provider: `. Hand the answer to `mstack-receive-review` with the lines `Review: <job>, fallback review`, `Writers: <writers>` and `Reviewer vendor: codex` when the header says `provider: openai`, or `Reviewer vendor: unknown` when it names another provider or there is no header, then the answer unchanged.
```

Host `codex`, when the group's `Models` line has an entry for `codex`:

```text
Write the review prompt into a new file in the scratch folder, with your file tool: first the text between the two `----` lines of "<skill folder>/references/review-prompt.md", whole, then the work to review.
This run uses <model>, a separately chosen model that the caller's Models line named: when it is an expensive model, the caller's question for an expensive model covers this run too. Run it as an approved command, wait for it, and do not report before it completed: codex exec -m <model> --config model_reasoning_effort="<effort>" --sandbox read-only -C "<workspace>" - < "<prompt file>" > "<scratch file>" 2> "<scratch file>.err"
Hand its answer to `mstack-receive-review` with the lines `Review: <job>, fallback review`, `Writers: <writers>` and `Reviewer vendor: codex`, then the answer unchanged.
```

A fallback run that fails is reported as failed, with its reason, and is not a clean review. The caller then says that the work has no review yet.

## A developer in a copy

A `claude` or `antigravity` developer works in a copy that `dev-copy.mjs` makes outside the repository: the tracked files of the current commit and the run's plan files, in a Git repository with no remote and no push address, so a plain `git push` there fails. The copy is a precaution and nothing more: it is not a sandbox. Both developer commands allow every tool and shell command, so the developer can still read and write outside the copy and use the network, and a push to an address typed in full, with the user's credentials on this machine, is not prevented. That is why the brief forbids pushing and the leader reviews every diff before it reaches the checkout. Never run either command in the user's own checkout. A repository with submodules is refused: `dev-copy.mjs make` makes no copy of it, and neither developer runs there.

**The `claude` developer command**, the Command cell of an available `claude` row with the role `developer`. It starts the client in the copy, with `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM` pointed at the copy's empty configuration file and every other variable whose name starts with `GIT_` taken out:

```text
cd "<copy>" && env $(awk 'BEGIN{for(k in ENVIRON) if (k ~ /^GIT_/) printf "-u %s ", k}') GIT_CONFIG_GLOBAL="<gitConfig>" GIT_CONFIG_SYSTEM="<gitConfig>" "<channel>" -p --safe-mode -n mstack-developer --model <model> --effort <effort> --output-format json --permission-mode acceptEdits --allowedTools "Bash" --settings '{"advisorModel":"off"}' < "<prompt file>" > "<scratch file>" 2> "<scratch file>.err"
```

Copy it whole, from `cd` to the last redirect, and fill only `<channel>`, `<model>` and `<effort>`: `<copy>`, `<gitConfig>`, `<prompt file>` and `<scratch file>` stay as they are, because the copy does not exist yet when you write the block. The flags are those of the `claude` review command, with three changes: the session name is `mstack-developer`, `--permission-mode acceptEdits` lets the developer edit files and `--allowedTools "Bash"` lets it run shell commands, its tests and Git included, without a person. No other folder is added to the run. The command needs a POSIX shell with `env` and `awk`, so it does not run in a native Windows shell such as PowerShell or cmd; a Windows form does not exist yet. The run prints one JSON object: the developer's report is its `result` field, its `session_id` is the id a fix round resumes, and its `modelUsage` names every model that ran.

The steps, in this order. `<skill folder>` and `<workspace>` are filled like a command; the other names in angle brackets stay for the caller. On host `codex`, replace each `(On host codex, append: ...)` parenthetical below with the exact sentence inside it; on other hosts, drop only the parenthetical note and keep the rest of both lines.

```text
When the work has a plan folder that Git tracks and that has uncommitted changes, commit those plan files, and only those, before anything else. When you may not commit, stop and ask the user. Other uncommitted changes in the checkout are not yours to commit: the next line stops on them.
Make the copy: node "<skill folder>/scripts/dev-copy.mjs" make --cwd "<workspace>" --plan "<plan folder>" (leave out --plan and its value when the work has no plan folder). When it exits 1, stop and report its message: no copy exists then, and no developer runs. A repository with submodules is refused this way. Otherwise keep the values it prints, copy, base, source, plan and gitConfig, outside the copy; they are <copy>, <base>, <source>, <plan> and <gitConfig> below.
Write the developer's brief into a new file outside the copy, with your file tool; its absolute path is <prompt file>. The brief names the plan files by their path <plan> inside the copy and says: work only in this folder; do not push, add no remote, run no git config, make no worktree or submodule, move or link nothing in .git, and do not edit the plan files; commit or leave changes as you like, both reach the leader.
Run the Command cell of the claude row as it is, with <prompt file> and a new file outside the copy as <scratch file>, both absolute paths, because the command changes into the copy first. Use the shell's longest time limit and do not leave it as a background job. Do not report and do not finish before the command completed and you saw its output. (On host codex, append: Run it as an approved command, because it needs the network and writes under the home folder.)
The developer's report is the `result` field of the JSON object in <scratch file>. Keep its `session_id` as <session id> for a fix round. Compare the keys of its `modelUsage` with the model after `--model`: a run on another model, an `is_error` that is true or a non-zero exit is a failed round, never a finished one.
Check the copy after every round: node "<skill folder>/scripts/dev-copy.mjs" check --copy "<copy>". When it prints "ok":false, stop and report what it found to the user, and apply no diff without the user's decision.
Take the round's diff into a new file outside the copy: node "<skill folder>/scripts/dev-copy.mjs" diff --copy "<copy>" --base <base> --out "<patch file>" --plan "<plan>". It holds the developer's commits and its uncommitted and new files alike; its "files" list is what you compare with the files the task may change. Apply the patch file as diff wrote it, and never edit or cut it: a file you do not want is a finding for the next round, or a question to the user.
Round one: put the diff into the checkout with node "<skill folder>/scripts/dev-copy.mjs" apply --checkout "<workspace>" --source <source> --patch "<patch file>". Use no other way to put it there, and never fetch the developer's commits. Keep the patch file outside the copy: it is <previous patch> of the next round. When apply exits 1, stop and give the user its message word for word. A message that says the checkout MAY BE PARTLY CHANGED means that apply's last write failed: pass it on unchanged and tell the user to compare the checkout with git status. Every other message is a refusal before apply wrote anything, and the checkout is as it was.
Review the change in the checkout as the leader. Do not edit the applied files yourself between rounds: a fix goes back to the developer.
A fix round: write the findings into a new brief file outside the copy and run the Command cell again, with --resume <session id> added after --settings '{"advisorModel":"off"}', from the same copy, with a new <scratch file>. (On host codex, append: Run it as an approved command, because it needs the network and writes under the home folder.) Then check and diff as above, into a new patch file, and put it in with node "<skill folder>/scripts/dev-copy.mjs" apply --checkout "<workspace>" --source <source> --patch "<patch file>" --previous "<previous patch>". When apply exits 1, stop, give the user apply's message word for word, end your message with the question what to do with this round, and put the patch in no other way. A message that says the checkout MAY BE PARTLY CHANGED means that apply's last write failed: pass it on unchanged and tell the user to compare the checkout with git status. Every other message is a refusal before apply wrote anything, and the checkout is as it was. When diff answers "no changes", write an empty file outside the copy and apply it as the patch, with --previous.
Commit the reviewed change in the checkout as the leader: apply never stages anything, so stage the files of the diff's "files" list yourself, new files included. Only after that commit: node "<skill folder>/scripts/dev-copy.mjs" remove --copy "<copy>".
```

**The `antigravity` developer command**, the Command cell of an available `antigravity` row with the role `developer`. It starts `agy` in the remote-free copy with `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM` pointed at the copy's empty configuration file, every other `GIT_*` variable cleared, every tool action approved (`--dangerously-skip-permissions`), and NDJSON event reporting (`--output-format stream-json`):

```text
cd "<copy>" && env $(awk 'BEGIN{for(k in ENVIRON) if (k ~ /^GIT_/) printf "-u %s ", k}') GIT_CONFIG_GLOBAL="<gitConfig>" GIT_CONFIG_SYSTEM="<gitConfig>" "<channel>" -p "Read the file \"<prompt file>\" in full and follow its instructions." --model <model> --dangerously-skip-permissions --output-format stream-json --print-timeout 30m > "<scratch file>" 2> "<scratch file>.err"
```

Copy it whole, from `cd` to the last redirect, and fill only `<channel>` and `<model>` (`<model>` already carries its effort suffix, e.g. `-low`, `-medium`, `-high`, `-xhigh`, so no `--effort` flag is passed; each effort level in a multi-effort selection call or fix-round escalation uses that effort's matching model id suffix): `<copy>`, `<gitConfig>`, `<prompt file>` and `<scratch file>` stay for the caller.

The Antigravity developer steps, in this order (replace `(On host codex, append: ...)` on host `codex`, and drop the parenthetical on other hosts):

```text
When the work has a plan folder that Git tracks and that has uncommitted changes, commit those plan files, and only those, before anything else. When you may not commit, stop and ask the user. Other uncommitted changes in the checkout are not yours to commit: the next line stops on them.
Make the copy: node "<skill folder>/scripts/dev-copy.mjs" make --cwd "<workspace>" --plan "<plan folder>" (leave out --plan when there is none). When it exits 1, stop and report its message. Otherwise keep copy, base, source, plan and gitConfig outside the copy.
Write the developer's brief into a new file outside the copy, with your file tool; its absolute path is <prompt file>. The brief names the plan files at <plan> inside the copy and says: work only in this folder; do not push, add no remote, run no git config, make no worktree or submodule, move or link nothing in .git, and do not edit the plan files; commit or leave changes as you like, both reach the leader.
Before each invocation (round one and every fix round), record the copy's pre-invocation tree snapshot (`git -C "<copy>" add -A` on a temporary index or pre-round `dev-copy.mjs diff` hash) outside the copy so per-round changes can be verified.
Run the Command cell of the antigravity row as it is, with <prompt file> and a new file outside the copy as <scratch file>, both absolute paths. Use the shell's longest time limit and never background it. (On host codex, append: Run it as an approved command, because it needs the network and writes under the home folder.)
Verify affirmative completion from <scratch file> (NDJSON) before accepting the round: require exit code 0, complete parseable NDJSON with an `"event":"init"` whose `init.model` equals the requested `<model>` and `init.permission_mode` is `"always-proceed"`, an explicit terminal `"event":"result"` with `result.status` `"SUCCESS"`, zero `"event":"step_update"` entries with `state:"ERROR"` naming a denied action (`permission check failed` or `Permission denied`), and no timeout (`finished_reason:"print_timeout"` or exit 3). Keep `conversation_id` as <conversation id>. On any failure (including authentication errors — report "start agy interactively once to sign in"), treat the round as failed with that exact reason and do not review, apply or commit it.
Check the copy after every round: node "<skill folder>/scripts/dev-copy.mjs" check --copy "<copy>". When it prints "ok":false, stop and report what it found to the user, and apply no diff without the user's decision.
Take the round's diff into a new file outside the copy: node "<skill folder>/scripts/dev-copy.mjs" diff --copy "<copy>" --base <base> --out "<patch file>" --plan "<plan>". Verify that the copy changed relative to its pre-invocation snapshot (catching a no-op round one OR a no-op fix round after a non-empty round one); if no per-round change occurred, treat the round as failed with reason "no changes" and do not review, apply or commit it. Pin the copy's candidate tree ID and the `<patch file>` sha256 (excluding `.mstack-plan/` when `--plan` is outside the checkout) before validation and review.
Review and validate the candidate in the copy BEFORE applying anything to "<workspace>" (so zero files in the user's checkout change before the session accepts the reviewed changes): if a second reviewer is selected for this phase, refresh `Job: code review` via `mstack-vendors` with `Workspace: <copy>` before launching it so it reads surrounding code from `<copy>` rather than the untouched `"<workspace>"` (and refresh again if a fix-round fallback moves to a new clean copy); run validation inside "<copy>" and re-check the copy's tree ID and `dev-copy.mjs diff` patch sha256 (resolving any validation drift before apply), and complete leader review (and any chosen second review) over <patch file>.
A fix round: write the verified findings into a new brief file outside the copy, record the copy's pre-invocation tree snapshot, and resume the same conversation in the same copy by adding `-r <conversation id>` right after `-p "..."` in the fix round's effort-suffixed `--model <model>` Command cell, with a new <scratch file>. (On host codex, append: Run it as an approved command, because it needs the network and writes under the home folder.) If `-r <conversation id>` fails for any reason, NEVER reuse that copy for a fresh fallback run (a failed resume can mutate tracked, untracked, or ignored build/cache files inside the copy): preserve the failed copy for inspection, create a new clean copy with `dev-copy.mjs make` seeded with the verified pre-invocation patch (or stop), and run the fresh fallback (with the whole brief and findings) only in that clean copy. Then run the affirmative completion, check, per-round diff, pinned-tree validation and review steps above.
Only AFTER review and validation accept the pinned candidate: verify `<patch file>` sha256 matches the accepted patch, apply `<patch file>` into "<workspace>" with node "<skill folder>/scripts/dev-copy.mjs" apply --checkout "<workspace>" --source <source> --patch "<patch file>", verify the checkout's staged `files` tree matches the accepted patch (note `.mstack-plan/` lives only in `<copy>` when `--plan` is outside the checkout and is excluded from `<patch file>`), stage only diff's "files" list and commit as the leader, and only after that commit run node "<skill folder>/scripts/dev-copy.mjs" remove --copy "<copy>".
```

## A Codex developer

A `codex` developer works in the user's checkout under Codex's own sandbox, `workspace-write`. On the host `antigravity` the command below sets network access off, so a push from it fails. On the host `claude-code` the OpenAI Codex plugin starts the run and nothing passes that setting: the vendor check read the Codex configuration files it names and found no line that turns network access on, but a profile or a setting managed in the cloud can still turn it on. Never turn network access on for a developer, not for a fix round either. The checkout must be clean before the first round, so that the round's change holds only the developer's work.

**On the host `antigravity`**, the Command cell of an available `codex` row with the role `developer`:

```text
"<channel>" exec -m <model> --config model_reasoning_effort="<effort>" --sandbox workspace-write -c sandbox_workspace_write.network_access=false -C "<workspace>" --json -o "<scratch file>" - < "<prompt file>" > "<scratch file>.jsonl" 2> "<scratch file>.err"
```

Its steps, in this order:

```text
Before the first round, run git -C "<workspace>" status --porcelain. When it prints anything, list those paths, ask the user what to do with them, and wait: the developer writes in this checkout, so earlier changes would mix into its change. Never stash, discard or commit them yourself. Then note the commit you start from: git -C "<workspace>" rev-parse HEAD.
Write the developer's brief into a new file in the scratch folder, with your file tool; its absolute path is <prompt file>. The brief says: do not commit and do not push; leave every change in the working tree.
Run the Command cell of the codex row as it is, with a new file in the scratch folder as <scratch file>. Use the shell's longest time limit and do not leave it as a background job. Do not report and do not finish before the command completed and you saw its output.
The developer's report is the text of <scratch file>. The first line of <scratch file>.jsonl is a thread.started event: keep its thread_id as <thread> for a fix round. A non-zero exit or an empty report is a failed round.
Record the tree it left: node "<skill folder>/scripts/codex-dev.mjs" snapshot --cwd "<workspace>". The round's change is git diff between the commit you started from and that tree, new files included.
A fix round: write the findings into a new brief file and resume the same thread, with the same sandbox, model and effort, from the workspace: cd "<workspace>" && "<channel>" exec --sandbox workspace-write -c sandbox_workspace_write.network_access=false resume <thread> -m <model> --config model_reasoning_effort="<effort>" --json -o "<scratch file>" - < "<prompt file>" > "<scratch file>.jsonl" 2> "<scratch file>.err". Then snapshot again.
Review the change as the leader, and commit it yourself.
```

**On the host `claude-code`**, through the OpenAI Codex plugin. Its row is available only when the vendor check said so and this session's agent types list `codex:codex-rescue` (`## Availability` of `SKILL.md`). The Command cell is the prompt of one call of that agent, filled with the model and the effort:

```text
--background --fresh --model <model> --effort <effort> Read the file <prompt file> in full and do exactly what it says.
```

Its steps, in this order:

```text
Before the first round, run git -C "<workspace>" status --porcelain. When it prints anything, list those paths, ask the user what to do with them, and wait: the developer writes in this checkout, so earlier changes would mix into its change. Never stash, discard or commit them yourself. Then note the commit you start from: git -C "<workspace>" rev-parse HEAD.
Decide <phase-id> before the brief: the plan's phase number, or the work item's ID when there is no plan. Put it in single quotes in every command. Write the developer's brief into a new file in the scratch folder, with your file tool; its absolute path is <prompt file>. Its first line is exactly Phase <phase-id>, and it asks for a report whose first line is the same. It says: do not commit and do not push.
Before the start, note the time and run node "<skill folder>/scripts/codex-dev.mjs" jobs --cwd "<workspace>". When a job is queued or running, wait on it with wait --cwd "<workspace>" before you start anything.
This session's working folder must be <workspace>, because the agent starts Codex in it: when it is another folder, stop and tell the user to start the session in <workspace>. Start the developer with one call of the agent codex:codex-rescue, whose prompt is the Command cell, exactly. Read the job id, <job-id>, from the agent's hand-back; when the hand-back holds none, run jobs --cwd "<workspace>" and take the one job started after the noted time.
Wait: node "<skill folder>/scripts/codex-dev.mjs" wait <job-id> --cwd "<workspace>", with the shell's longest time limit, and run it again for as long as it exits 3.
Take the result: node "<skill folder>/scripts/codex-dev.mjs" result <job-id> --phase '<phase-id>' --cwd "<workspace>". Accept it only when it exits 0: the job finished and its report names the phase. Keep its thread id as <thread>. Any other answer is a failed round, also when files changed.
Record the tree it left: node "<skill folder>/scripts/codex-dev.mjs" snapshot --cwd "<workspace>". The round's change is git diff between the commit you started from and that tree, new files included.
A fix round: write the findings into a new brief file in the scratch folder, whose first line is again Phase <phase-id>, and note the time. Make the same agent call with --resume in place of --fresh and the new brief's path in place of the first one. It starts a new job: read its id from the hand-back, or run jobs --cwd "<workspace>" and take the one job started after the noted time, and from now on that new id is <job-id>. Wait on it as above, then take its result with result <job-id> --phase '<phase-id>' --thread <thread> --cwd "<workspace>". The answer "wrong thread" is a failed round. Then snapshot again.
Review the change as the leader, and commit it yourself.
```

## Picked reviewers

Used only for a picked `code review` group (one whose `Reviewers` line names at least one of `claude`, `codex` and `antigravity`). When `Recommend:` says `no reviewer here`, write `Steps: none of the picked reviewers is available here.` Otherwise write these lines after `Steps:`, each on its own line, numbered from 1, in this order, leaving out any line whose condition in square brackets does not hold and removing the square brackets. Fill `<skill folder>` and `<workspace>`; leave `<prompt file>` and `<scratch file>` for the caller.

```text
Write the review prompt into a new file in the scratch folder, with your file tool: first the text between the two `----` lines of "<skill folder>/references/review-prompt.md", whole, then the work to review (the diff, or the named files when the workspace is not a Git repository). The absolute path of that file is <prompt file>, the same file for every reviewer. Include nothing from the conversation.
[host antigravity] Before you request the first reviewer run outside the sandbox, write the user this sentence, word for word, as a message of its own: "Each reviewer run starts outside the sandbox, so the client will ask you to approve each one."
[host antigravity] Request a run outside the sandbox from the client for each reviewer command, one request per run, and run them one after another: the second starts only after the first completed, keeping each run's exit code and output apart. A run the user did not approve is a failed run with the reason "the run outside the sandbox was not approved": it is not a clean review and not a missing client, and it is not started another way.
[host claude-code or host codex] Give each reviewer named by the `Recommend` line its own new <scratch file> in the scratch folder (an absolute path). Start the Command cell of every reviewer row named by `Recommend`, and of no other row, at the same time, and wait for all of them to finish before reporting. (On host codex, run each command as an approved command because it needs the network and writes under the home folder.) When `<workspace>` is not inside a Git repository, add `--skip-git-repo-check` after `--sandbox read-only` in the `codex` command; `claude` and `antigravity` take no extra flag.
[host antigravity] Give each reviewer named by the `Recommend` line its own new <scratch file> in the scratch folder (an absolute path). Run the Command cell of each reviewer row named by `Recommend`, and of no other row, one after another as above. When `<workspace>` is not inside a Git repository, add `--skip-git-repo-check` after `--sandbox read-only` in the `codex` command; `claude` and `antigravity` take no extra flag.
Each reviewer run has a time limit of 30 minutes, or `$MSTACK_REVIEW_LIMIT_SECONDS` seconds when the environment variable `MSTACK_REVIEW_LIMIT_SECONDS` is set (only tests set it). The `antigravity` client enforces its own `--print-timeout` limit (when `MSTACK_REVIEW_LIMIT_SECONDS` is set, replace `30m` with `<seconds>s`); for `claude` and `codex`, stop any run that passes the limit by ending its process and record it as failed with the reason that it passed the time limit.
[codex named by the Recommend line] The findings of codex arrive as the text of its <scratch file>.
[claude named by the Recommend line] The findings of claude arrive in its <scratch file> as the `result` field of one JSON object. Compare the keys of its `modelUsage` with the model asked for after `--model`, and verify that `permission_denials` is an empty list: a run on another model or with a non-empty `permission_denials` list is a failed run with that reason.
[antigravity named by the Recommend line] The findings of antigravity arrive in its <scratch file> (NDJSON) as `result.response` of the final `"event":"result"` event when `result.status` is `"SUCCESS"`. A non-zero exit (1 for model or runtime errors, 2 for CLI errors, 3 for print timeout), a `"status":"ERROR"` result event (including `finished_reason:"error"` / `invalid model selection` or `finished_reason:"print_timeout"` / `DEADLINE_EXCEEDED`), or any denied write (`"event":"step_update"` with `state:"ERROR"` whose `tool_info.error.message` contains `"permission check failed for write_file"` or `"Permission denied for write_file"`) is a failed run with that reason. If the error is a sign-in or authentication failure, include the fix "start agy interactively once to sign in" in the failure reason. A denied shell command (`"permission check failed for command"` / `"Permission denied for command"`) does not fail a run that still exited 0 with `result.status` `"SUCCESS"` and a valid review in `result.response`, because `command(*)` intentionally blocks all shell commands including read-only ones.
A run counts as a review only when it exited 0 and its answer holds findings or says in words that there are none. A non-zero exit, an empty answer, an `is_error` that is true, a non-empty `permission_denials` list, an answer that is only an error message, a `claude` run on another model, any Antigravity failure sign above, or a passed time limit each make a failed run with that reason, never a clean review.
A failed run is not repeated, not repaired and not replaced: let the other reviewers finish, ask no question about a rejected model, start no fallback review, and hand nothing to `mstack-receive-review` here. Leave every reviewer's unedited output in its <scratch file> for the caller.
```
