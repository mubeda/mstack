# Vendor rules

Read this after the vendor check ran and before you fill a section of the result block. It decides every row: which vendors get one, with which role, state and record, and what the `Recommend` line says. Work through the parts in order, once per job group.

First decide, per group, whether it is a **picked group**: a `code review` group whose `Reviewers` line names at least one of `claude`, `codex` and `antigravity`. That decision comes before model filtering, the Record table, the final checklist and the choice of steps: a picked group follows `## A picked code review` below, and every other group follows the existing rules word for word.

A vendor is the provider of the model that runs. There are four vendor names: `claude`, `codex`, `antigravity`, and `other` for a model of any other provider. `unknown` is no vendor name: it says that a vendor is not known.

## The leader's vendor

The leader is the session that called. Its vendor is the `leader` line of the vendor check, copied into the block's `Leader` line: `claude`, `codex`, `antigravity`, `other` or `unknown`. Never work it out yourself from a model id, from the model you run on or from the client you run in: the script does it, from the host and from the `Leader model` line you passed to it.

Two values give a warning, each once per block:

- The host is `antigravity` and the leader's vendor is `claude`: `the leader runs a Claude model in Antigravity, so its vendor is claude and claude is not offered as a reviewer or a developer`. When a message has no picked group, keep this warning once per block, with no group prefix, as written. When a message has both picked groups and groups that are not picked, write this warning once per group that is not picked, with that group's prefix `<job> (group <number>): `, and never for a picked group. When a message has picked groups only, do not write this warning.
- The leader's vendor is `unknown`: `the leader's vendor is unknown: send the full model id in Leader model`.

No other value gives a warning, `other` included.

## The writers

The writers of a group are the vendors on its `Writers` line. Read the line in two steps.

1. Is the line valid? It is valid when it is a list, separated by commas, in which every member is exactly one of the four vendor names. Then the section's `Writers` line repeats it. In every other case the writers are unknown, and the section says `Writers: unknown`: the line is missing or empty (the warning is rule 4 of `references/result-block.md`), it says `unknown` (no warning), or it holds any other text, also beside a vendor name (the warning `<job> (group <number>): the Writers line is not a list of vendor names, so the writers are unknown`).
2. Which vendors does it name? Every one of `claude`, `codex` and `antigravity` that stands on the line as a member is a named writer, also when the line as a whole is not valid. `Writers: claude, unknown` gives writers unknown and the named writer `claude`.

Examples: `Writers: codex` and `Writers: claude, antigravity` are valid. `Writers: other` is valid too, because `other` is one of the four vendor names: it names no writer among `claude`, `codex` and `antigravity`. `Writers: openai` is not valid, because `openai` is no vendor name.

## Who gets a row: eligibility

For a picked `code review` group (one whose `Reviewers` line names at least one of `claude`, `codex` and `antigravity`), skip this section and follow `## A picked code review` below.

Decide eligibility before you look at what is installed. It depends only on the job, the host, the leader's vendor and the named writers. One rule covers all three vendors (`claude`, `codex`, `antigravity`), where the host's own client vendor is `claude` on `claude-code`, `codex` on `codex` and `antigravity` on `antigravity`:

- For `code review` and `plan review`, a vendor is eligible when it is `claude`, `codex` or `antigravity`, is not the leader's vendor, is not the client the session runs in, and is not a named writer.
- For `developer`, a vendor is eligible when it is `claude`, `codex` or `antigravity`, is not the leader's vendor, and is not the client the session runs in.

While the calling session runs on host `antigravity`, whatever model it runs, `antigravity` is the client the session runs in, so it is never eligible as a `reviewer` or `developer` outside a picked `code review` group (and on a Claude model in Antigravity, both `claude` and `antigravity` are excluded, leaving only `codex`). An eligible vendor gets one row. A vendor that is not eligible gets no row at all, whatever the vendor check printed for it: the check lists every vendor this host can reach, also the leader's own vendor and the writers, so a line of the check for a vendor that is not eligible is left out. `other` and `unknown` are never the Vendor of a `reviewer` or `developer` row and never stand after `Recommend:`.

Rows of one role stand in the order `claude`, `codex`, `antigravity`.

## State and Reason of a reviewer or developer row

Take the State and the Reason from the vendor check's line for that vendor and that job, unchanged, after the three rules of `## Availability` in `SKILL.md` (a run outside the sandbox that was not approved, a check that failed, the agent of a Codex developer in Claude Code): where one of them gives a row its reason, the check's line for that row is not used. "What to install or sign in" says what a reason holds.

Two things change an `available` line. When the group's `Models` line has no entry for the vendor, or the group has no `Models` line, the row is `not available` with the reason `no model was given for <vendor> in the Models line`. When the vendor's model or effort on that line holds one of the characters `"`, `$`, `` ` ``, `\` or `|` (a model or effort has no `\` on any system), the row is `not available` with the reason `the Models entry for <vendor> holds a character that is not supported`, because the value would change the command it goes into. Such a vendor is never recommended.

An entry for `antigravity` in a `Models` line is never ignored with a warning: when `antigravity` is eligible (or picked), its entry fills its command cell; when `antigravity` is not eligible for that group, the unused entry produces no warning. When `antigravity` is eligible and has no entry on `Models`, it is `not available` with `no model was given for antigravity in the Models line` and an empty command cell.

In the rules below, "available" means a row whose State is `available` after this part.

## A picked code review

A `code review` group whose `Reviewers` line names at least one of `claude`, `codex` and `antigravity` follows these rules in place of "Who gets a row: eligibility", "A plan review, or a code review with Workflow review", "A code review with Workflow dev" and "The Record column" below:

1. **Rows.** Write one `reviewer` row per picked name that is one of `claude`, `codex` and `antigravity`, in the order `claude`, `codex`, `antigravity`, the leader's own vendor and `antigravity` included. A vendor named twice gets one row. The eligibility rule, the `Writers` line and the `Workflow` line do not decide the rows of this group.
2. **Invalid names.** Any name on `Reviewers` outside `claude`, `codex` and `antigravity` gets no row and the warning `code review (group <number>): <name> is no vendor name, no row`.
3. **State and Reason.** Take each picked row's State and Reason from the `code review` line of the vendor check (`--picked`), after the rules of `## Availability` in `SKILL.md` (a failed vendor check or an unapproved run outside the sandbox makes every picked row `not available` with that rule's reason) and the `Models` rule above (a picked row without an entry on `Models`, or with an unsupported character, is `not available`). An entry for `antigravity` on `Models` is used and gives no ignored-entry warning.
4. **Record.** A `not available` row gets `-`. An `available` row gets:
   - `same-vendor` when the row's vendor is the leader's vendor (`Leader` line);
   - `cross-vendor` when the leader's vendor is `claude`, `codex`, `antigravity` or `other` and differs from the row's vendor;
   - `writer unknown` when the leader's vendor is `unknown`.
5. **Recommend.** When at least one picked row is available, `Recommend:` names every available row of the group in the order `claude`, `codex`, `antigravity`. When none is available, write `Recommend: no reviewer here`, with no `fallback` row and no warning that no other vendor reviews.
6. **Steps.** The group's `Steps` are the picked steps of `references/commands.md` (`## Picked reviewers`) and no others: no fallback review, no repair of a failed run, no question about a rejected model and no hand-off to `mstack-receive-review`; each reviewer's output is left in its scratch file for the caller. When `Recommend:` says `no reviewer here`, write `Steps: none of the picked reviewers is available here.` and no fallback steps.

## What to install or sign in

A reason says what is missing and how to get it, and the vendor check writes all of it: a reason that starts with `not installed: ` names the missing client and `mstack-setup`, which installs it in Claude Code and Codex and in Antigravity shows the install command for the user to run; one that starts with `not signed in: ` gives the client's own sign-in command, which is a step for the user; one that starts with `channel missing: ` says what the channel needs. Copy the reason as the check printed it and add no command of your own: this skill holds no install command, because `mstack-setup` is the one place that has them.

This skill installs nothing and signs nobody in, in either mode. A reason that starts with `sign-in not confirmed: ` carries no instruction: the check could not tell whether the client is signed in. Neither does `the run outside the sandbox was not approved` or `availability check failed: `.

## A plan review, or a code review with Workflow review

1. Write one `reviewer` row per eligible vendor (in the order `claude`, `codex`, `antigravity`).
2. When one or more of those rows are available, `Recommend:` names ONE vendor — the first available in the order `codex`, `claude`, `antigravity` — on every host (including `antigravity`): `Recommend: codex`, `Recommend: claude` or `Recommend: antigravity`. Every other `available` reviewer row in the table is an extra reviewer that the caller offers for the user to add or take instead. No new field is added to the result block: after the user chooses (the recommended default alone, an extra alone, or multiple reviewers), the caller sends a selection refresh whose `Models` line holds only the chosen reviewer(s), and runs the Command cell of every `available` reviewer row in that execution block.
3. When none is available, also because no vendor is eligible, add one `fallback` row after the reviewer rows: its Vendor is the leader's vendor, its State is `available`, its Reason is empty. Write `Recommend: a fallback review` and the warning `<job> (group <number>): no other vendor reviews`. This is an answer, not a failure: the skill never stops and never reports an error because no other vendor can be reached.

## A code review with Workflow dev

In a dev workflow another vendor's developer wrote the code and the leader always reviews it.

1. Write one `leader` row first: its Vendor is the leader's vendor, its State is `available`, its Reason is empty.
2. Then write one `reviewer` row per eligible vendor (in the order `claude`, `codex`, `antigravity`).
3. When one or more reviewer rows are available, write `Recommend: the leader's review + <vendor>` with the first available in the order `codex`, `claude`, `antigravity`. This holds also when the writers are unknown. When two or more are available, add one warning per additional available reviewer: `code review (group <number>): <the other vendor> is available as a second reviewer too`.
4. When no reviewer row is available, write `Recommend: the leader's review`, with no warning about it and no `fallback` row: the leader's review is the review.
5. When the leader's vendor is `claude`, `codex` or `antigravity` and stands on the group's `Writers` line as a member, add the warning `code review (group <number>): a dev workflow needs a developer of another vendor`.

## A developer job

1. Write one `developer` row per eligible vendor (in the order `claude`, `codex`, `antigravity`).
2. When at least one is available, `Recommend:` lists the available ones in the order `claude`, `codex`, `antigravity`. The order is no preference: the caller asks the user which vendor develops.
3. When none is available, also because no vendor is eligible, write `Recommend: no developer here` and `Steps: no other vendor can develop from this session. Use a review workflow instead: this session writes the code and its review follows the code review rules.` This is an answer, not a failure of the skill: only the caller decides whether its own work can go on without a developer.

## The Record column

For a picked `code review` group, skip this section and use rule 4 of `## A picked code review` (the `Writers` table below does not apply to a picked group).

A `developer` row and every row whose State is `not available` get `-`.

Every other row is a review and gets its record from the table below, which is the recording rule of `mstack-receive-review`. Read it with these two lines: the `Writers` line is the group's `Writers` line as the caller sent it, and the `Reviewer vendor` line is the row's Vendor cell (in a `leader` or `fallback` row that is the leader's vendor, so it can be `other` or `unknown`). Check the rows from the top and take the first one that matches.

| Row | When | Record |
|---|---|---|
| 1 | The `Writers` line is anything but a list, separated by commas, in which every member is exactly one of the four vendor names. So it matches when the line is missing or empty, when a member is empty (as after a comma at the end), and when a member is `unknown` or any other text, also beside a vendor name | `writer unknown` |
| 2 | The `Reviewer vendor` line is anything but exactly one of `claude`, `codex` and `antigravity`. So it matches when the line is missing or empty, and when it holds `other`, `unknown`, two names or any other text | `reviewer unknown` |
| 3 | The reviewer's vendor is one of the writers | `same-vendor` |
| 4 | Every other case | `cross-vendor` |

Row 1 comes first: with writers unknown every review row of the section says `writer unknown`, the `leader` row included, also when the leader's vendor is unknown too. The record of a `leader` or `fallback` row comes from the table like any other: it is `same-vendor` only when the leader's vendor is one of the writers, and it is never `cross-vendor` when the leader's vendor is `other` or `unknown`.

One exception. On the host `codex`, the `fallback` row counts its `Reviewer vendor` line as `unknown` when the group's `Models` line has no entry for `codex`, because that review then runs on the model the client is configured with, which this skill cannot know before the run. With an entry for `codex` the row follows the table as it stands. The exception holds for the block only: after the run, the hand-over to `mstack-receive-review` takes its `Reviewer vendor` line from the run's own header, as the fallback lines of `references/commands.md` say.

## Before you write the block

Go through the message once more and check each of these, because each is easy to miss:

1. The `Leader` line is the vendor check's `leader` line, and the check got the `Leader model` line when the message has one.
2. Each section's `Writers` line comes from the group's own `Writers` line, read as "The writers" says. A line that is there is never reported as missing.
3. In a group that is not a picked group, no `reviewer` or `developer` row has the leader's vendor as its Vendor, and no `reviewer` row has a named writer of its group, also when the vendor check listed that vendor as available. A `leader` or `fallback` row has the leader's vendor, as "A plan review" and "A code review with Workflow dev" say. In a picked group, the rows are exactly the valid vendors on its `Reviewers` line in the order `claude`, `codex`, `antigravity`, with no `fallback` row and its Record from "A picked code review".
4. Every `Models` line was read: an eligible vendor without an entry is `not available` with an empty command cell, and an entry for `antigravity` never produces an ignored-entry warning.
5. Every warning a rule above gives is on the `Warnings` line, and nothing else is.
6. A `leader` row is the first row of its table, and a `fallback` row is the last.
7. No Command cell and no step holds a name in angle brackets other than `<prompt file>` and `<scratch file>`, or in a `developer` section the run-time names that the first part of `references/commands.md` lists, and a vendor without an entry on the `Models` line has no command.
8. The three rules of `## Availability` in `SKILL.md` were applied before the check's lines: after a run outside the sandbox that was not approved no reason says `not installed`, after a failed check no `reviewer` or `developer` row is `available`, and a reason holds no `|`.

## Command and Steps

A `leader` or `fallback` row never has a command: its Command cell is always empty. So is the cell of a row that is `not available`.

The Command cell of an available `reviewer` or `developer` row and the `Steps` of every section are filled as `## Commands and steps` in `SKILL.md` says, after every row is decided: `references/commands.md` gives a developer's command and steps in its parts `## A developer in a copy` (`claude` and `antigravity`) and `## A Codex developer` (`codex`). A `developer` section that says `Recommend: no developer here` takes the `Steps` text of "A developer job" above, and its rows have no command.

## The answer in user mode

A person asked which vendors they can use here. Nobody passed a called message, so there are no writers and no models.

1. The host is this session's host (the host table of `SKILL.md`), and the workspace is the repository the session works in. Run the vendor check with `--picked` as step 2 and `## Availability` of `SKILL.md` say; leave out `--leader-model` unless the host is Antigravity and the session knows the full id of its model.
2. Show one table. Keep one row per vendor the check prints without `--picked` that is not this session's own vendor (`codex` and `antigravity` on `claude-code`; `claude` and `antigravity` on `codex`; `claude` and `codex` on `antigravity`, omitting `claude` on `antigravity` when the leader is `claude`; after a run outside the sandbox that was not approved, the check lists no vendor, so those rows are `claude` and `codex`, without the session's own vendor). Then add one row for each vendor that only `--picked` printed (on `claude-code`: `claude`; on `codex`: `codex`; on `antigravity`: `antigravity`, and if the leader is `claude`, `claude` as well), with the state and reason of its `code review` line followed by `as a reviewer you pick in mstack-code-review`, and `-` for Plan review and Developer. Each vendor has at most one row. A leader that is `other` or `unknown` changes no row.

   ```text
   | Vendor | Code review | Plan review | Developer |
   |---|---|---|---|
   | <vendor> | <cell> | <cell> | <cell> |
   ```

   A cell is `available`, or `not available: ` and the reason (with `as a reviewer you pick in mstack-code-review` on the Code review cell of a `--picked`-only row, and `-` for its Plan review and Developer cells). The reason is the row's reason as the part "State and Reason" gives it, without the `Models` rule; it holds no `|`. Write the reason out in every cell, also when three cells of a row have the same one: a cell never says "same reason" or points at another cell.
3. Under the table, say in plain words what to do for each thing that is missing. For a client or a plugin that is not installed, name `mstack-setup`, and say that the user can run it: in Claude Code and Codex it installs the client or plugin (and shows how to install `agy`), and in Antigravity it shows the install command for the user to run. Give no install command for a client yourself. For a sign-in, give the sign-in command as a step for the user. After a run outside the sandbox that was not approved, say that nothing is known about the clients until that run is approved. When the leader's vendor in Antigravity is `claude`, say in one sentence that `claude` is only available as a reviewer you pick in `mstack-code-review` because the session itself runs a Claude model.
4. Add one sentence: a vendor reviews only work it did not write in the other mstack workflows (while `mstack-code-review` lets you pick any available vendor, the session's own and Antigravity included), and when no other vendor can be reached, the review is a fallback review by this session's own vendor, so the mstack skills still work.
5. Install nothing and sign in nothing, also when the user's question asks for it: name `mstack-setup`. Give no command that starts a review or a developer run, because no model was passed. Write no result block.
