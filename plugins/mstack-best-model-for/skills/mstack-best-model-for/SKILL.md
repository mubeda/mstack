---
name: mstack-best-model-for
description: Use when the user asks which model and effort to use for a task on Claude Code, Codex or Antigravity, explicitly opts into empirical model selection under Balanced, Quality, Speed or Economy, requests empirical model advice beside a permitted choice, wants to compare or qualify comparable model evidence, or asks to record, inspect, export or delete local model outcome observations. Also handles called model and effort requests by exact tier or task with caller limits. Ordinary requests and called mode use the curated table.
---

# mstack-best-model-for

Answers which model and effort fit a task, for Claude, Codex or Antigravity, one vendor or several at once, from one table: `references/model-table.md`. Every other mstack skill that starts a subagent, a lane or a reviewer takes its model choices from here, so a change to the table reaches all of them.

| Role | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Question tool | AskUserQuestion | a numbered question in chat, then wait | ask_question |

## Two modes

- **User mode**: the user invoked the skill directly.
  - **Explicit empirical model selection first**: if the user explicitly opts into empirical model selection under `Balanced`, `Quality`, `Speed`, or `Economy` (or omits the preference to use `Balanced`), follow `references/model-preferences.md` and `scripts/observations.mjs` (`select`) once before empirical advice, evidence qualification, observation management, or ordinary curated questions. Never infer empirical selection from preference words alone, saved data, an execution profile, or prior evidence. If the task, vendor, or explicitly approved second configuration is missing, ask once in one question with your question tool and stop without assuming values or touching observation storage. Reuse `references/model-advice.md` for `references/model-table.md` resolution, `never` and `max effort` limits, exact model/vendor/effort/tier binding, current vendor eligibility (from `mstack-vendors` or a verified current result for applicable jobs, or user-confirmed authorized availability outside those job types, falling back without reading storage if unknown), mapping, and disclosure limits. Require four distinct explicit user approvals before store access: selection opt-in, expensive or premium model approval on both sides (preserving `mstack-build`'s separate expensive-model question after role selection), proposed policy and per-side budget states (`off` confirmed or current `mstack-build` 5D `FIT`; standalone active limits without a matching 5D result pause as `unknown`), and observation store access including side-specific aggregate mandatory and critical failure disclosure. Recheck constraints, approvals, eligibility, and budgets on resume. Keep the stale-table warning when `references/model-table.md` is more than three months old. Selection is a recommendation only with no execution and no implicit grant for use. When no approved evidence was evaluated (`evidence: null`, pre-CLI stop, gate failure, exact-choice lock, `no model fits`, `wait`, `pause`, or `approval pending`), state the status, reason, effective preference, budget state, eligibility, and explicitly that no observation evidence was used and why; never fabricate dates, digests, or counts, and never name a forbidden alternative or recommend an unapproved model. When approved evidence was evaluated (`selected` or evidence-based `fallback`), present the reason, effective preference, budget state, eligibility, traceable evidence summary, and eligible non-selected alternative before the unchanged ten-column result block containing only the selected row (or `no model fits`, or no active row on `wait`, `pause`, or `approval pending`).
  - **Explicit empirical advice**: otherwise, if the user explicitly asks for empirical model advice or a comparable empirical alternative beside the permitted current choice (including a combined request asking for both comparable evidence and model advice), follow `references/model-advice.md` and `scripts/observations.mjs` (`advise`) once before evidence inspection, observation management, or ordinary curated questions, with no double invocation of `references/model-evidence.md`. If the task, vendor, or explicitly approved second configuration is missing, ask once in one question with your question tool and stop without assuming values or touching observation storage. Resolve `references/model-table.md`, effective limits, explicit model, effort, vendor, and exact tier choices, vendor eligibility, and policy gates before any consented evidence access; keep the permitted choice active and never substitute or execute an alternative. For applicable jobs covered by `mstack-vendors`, obtain current vendor eligibility for the exact job, host, role, and workspace from `mstack-vendors` by installed skill name or a verified current result for that exact context (optional for 8C advice and required for 8D selection, with no mandatory dependency for ordinary selection, no copied rules, and no invented vendor commands); for tasks outside `mstack-vendors` job types, require user-confirmed authorized availability; never assume availability from `references/model-table.md` or CLI flags. If eligibility is unknown, unverified, or `mstack-vendors` is unavailable, suppress empirical advice, explain why, and preserve only the permitted curated fallback or `no model fits` without reading observation storage. Require separate explicit user approval naming the exact query, exact policy, current project-local mapping, exact project, canonical private directory outside Git, trusted expected store digest (without requiring a full read), permission for project-wide aggregate exclusions and pair IDs for the two configurations in scope, and confirmation of evidence completeness and independence; never infer consent from previous records, files, flags, or model requests. Present a short advisory or fallback reason and optional authorized evidence details before the unchanged ten-column result block containing the active row only (or `no model fits` when baseline fails).
  - **Explicit model evidence qualification**: otherwise, for inspection only, if the user explicitly asks to compare or qualify comparable model evidence, inspect evidence bands, or check why evidence expired for a project without recommending or selecting models, follow `references/model-evidence.md` and `scripts/observations.mjs` (`qualify`) before observation management or asking for a task or vendor, and stop there. Require separate explicit user approval naming the exact query, current project-local mapping, exact project, canonical private directory outside Git, expected store digest (from the latest approved 8A mutation receipt or trusted user-supplied SHA-256 without requiring a full read), and authorization to count aggregate exclusions over the entire project and reveal pair IDs only for the two exact configurations in scope; never infer consent from prior 8A operations, files, recommendations or benchmark access. Never load observation storage for ordinary model recommendations, and never select or recommend a model from qualification output.
  - **Explicit observation management**: otherwise, if the user explicitly asks to record, inspect, export or delete local model outcome observations (including plain record inspection), follow `references/observations.md` and `scripts/observations.mjs` before asking for a task or vendor, and stop there unless the user also requested model advice. Require separate explicit user approval for every local operation naming the exact project, canonical private directory outside Git, and exact sanitized record, record ID or export scope; never infer consent from conversation content, files or benchmark access. Never load observation storage for ordinary model recommendations, and never read unrelated benchmark run history.
  - **Curated model advice**: otherwise, never load observation storage for ordinary model recommendations. If the task or the vendor is missing, ask for both in one question with your question tool and wait. Do nothing else until the answer arrives. Ask nothing when the message gives both, for example by naming the host the model runs in ("in Antigravity"). The vendor is one of the values under "Vendors".
- **Called mode**: another skill loaded this one and said which skill is calling. Called mode never enters empirical model selection, never enters empirical advice, evidence qualification, or observation management, and never reads or writes observation storage. Ask nothing, ever. Answer every request in the message (a request with no vendor gets a row for Claude and one for Codex). When called inline mid-run inside another skill's workflow, resolve every row internally and go straight to the calling skill's next step (its next tool call or question) without printing the `## mstack-best-model-for result` block into chat — emit only the stale-table warning if triggered. When the incoming prompt itself is addressed directly to `mstack-best-model-for` in called mode (for example starting with `Called by:`, saying another skill is calling `mstack-best-model-for` in called mode, or explicitly asking for the result block), print the result block as this skill's last output; if a calling skill continues, go on in the same message and never end the turn on the block.

A called message gives, per request: a vendor (one of the values under "Vendors"), a tier (`cheap`, `standard`, `most capable`) or a task description, and optional limits `never: <models>` and `max effort: <level>`.

## Vendors

| Vendor in the request | Rows in the answer |
|---|---|
| `claude`, `codex` or `antigravity` | one row, for that vendor |
| `both`, or no vendor | two rows: `claude` and `codex`, never a third |
| `all` | three rows: `claude`, `codex` and `antigravity` |
| any other value | one row with that value as Vendor and `no model fits` (see "Limits") |

`both` keeps its two rows because callers written before Antigravity was added read exactly two.

## Pick the row

Read `references/model-table.md` before you answer. Then, for each request:

1. A model the user names keeps its identity: one row per named model, with the effort its id carries, and never another model in its place. When the name carries no effort, take the effort of the row that fits the task. Write in Reason which model the table would have chosen. Only the spelling follows the block's rules: the Claude Model cell shows the alias, and a headless full id goes in How to set. A limit wins over a name: a named model that `never` excludes gets `no model fits`, with the named model and the limit in Reason, and no other model in its place.
2. A tier named by the caller picks that tier's row. Tier names are exact: never map `standard` to a task row.
3. Otherwise take the task row that fits the description best.
4. Otherwise take "general starting point, or unsure", and write in Reason that it is the default because no row fits.

An Antigravity cell holds a model id that ends in its effort (`<family>-<effort>`): write the whole id in Model and its suffix in Effort. Model and Effort always agree: when a limit changes the effort, rewrite the id's suffix too.

Where a cell gives two models, take the first and name the second in Reason. Where it gives an effort range, take the lower end and name the higher one in Next step.

Never answer with the model you are running on because it is the session's model. The table decides.

## Limits

Apply the caller's limits to the row's choice, in this order:

1. `never`: an entry that is a family name (for example the Antigravity family without its effort suffix) excludes every id of that family, and an entry that is a full id excludes only that id. If the chosen model is excluded, walk the vendor's capability order in `references/model-table.md` downward from it and take the first model not excluded. If none is below it, walk upward. If every model is excluded, the answer is `no model fits`.
2. `max effort`: if the effort is above the limit, lower it to the limit. Levels rise as `low`, `medium`, `high`, `xhigh`, `max`. For Antigravity the effort is the suffix of the model id, so lowering it replaces the suffix inside the same family and gives another id. Check every Antigravity candidate against the family's line under "Efforts each model accepts", also when its effort equals the limit: take the effort only when the line lists it, otherwise the family's nearest lower listed effort. When the family lists none at or below the limit, walk the capability order down to the first family that does, and take its highest listed effort at or below the limit. When no family does, the answer is `no model fits`. Never return an id that those lines do not hold.
3. Check the final candidate against both limits, also after an effort change or a family change: an id that `never` excludes is never returned, and a candidate that fails either limit goes back through steps 1 and 2 until one passes both or none is left.
4. Mark Capped `yes` when any step changed the table's choice, else `no`.

For `no model fits`, write `no model fits` in the Model column, leave Effort and How to set empty, put the limits in Reason, and name in Next step the limit that prevented a fit: "relax a `never` limit" when `never` excluded every candidate, "raise `max effort`" when the cap or the effort lines left none. Return no model for that request.

A vendor the table does not hold also gets `no model fits`: leave Effort and How to set empty, write "vendor <name> is not in the table" in Reason and "ask for claude, codex, antigravity, both or all" in Next step. Never answer it with another vendor's model, in the block or beside it.

## Result block

In user mode and direct called-mode requests, this block is the last thing this skill writes (in an inline call from another skill, compute the same rows internally without printing the block into chat, see Two modes). Fill Next step in every row with the one action from "When a result falls short" in the table file that fits this row (usually: raise the effort one level, or move one model up). An Antigravity row is the exception: its Next step names two choices in order. The first is the same family at the next listed effort above the row's own, the adjacent one in `low`, `medium`, `high`, `xhigh` (`medium` gives `high`, never `xhigh`). The second is the next family up in the capability order, at the row's own effort, or at the nearest lower effort that family lists. When the row already has the family's highest listed effort, leave out the first choice. When the family is the last in the capability order, leave out the second. Write in Next step which choice is left out and why, and for a named model that is no step in the order (a family the table lists but does not step through), name only the first choice. Never leave Next step empty.

```text
## mstack-best-model-for result

| Request | Vendor | Model | Effort | How to set | Reason | Next step | Capped | Table date | Expensive |
|---|---|---|---|---|---|---|---|---|---|
| <tier or task, as asked> | claude | <model> | <effort> | <the setting from "How to set it"> | <one line> | <one action> | yes/no | <Last verified date> | yes/no |
```

Write one block for all requests: one header, then every row of every request, never one block per request. Keep the rows in the order of the requests, and the rows of one request together, in the order the vendors were named. Write the header line exactly as shown. Callers read the first nine columns by their place, so `Expensive` stays the tenth and last, and no column changes its name or order.

Expensive is `yes` when the row's model, or for a Gemini id its family without the effort suffix, is listed under "Expensive models" in the table file. It is `no` for every other model and for `no model fits`.

How to set gives the exact setting for that vendor:

- Claude: for a subagent the `model` and `effort` parameters with the alias, and for a headless run the full model id from the table's `Claude headless id` column, never the alias. Model always holds the alias alone; name the full id in How to set, in every Claude row that has one.
- Codex: the `-m` and `-c model_reasoning_effort=` flags.
- Antigravity: the cell text given under "Antigravity" in "How to set it" in the table file, copied exactly, with the one tier that section gives for the row. For a named model that no tier holds, give the first part of that text and write `subagent: no tier holds this model` instead of the second.

In user mode, add one line after the block on what the Capped and Next step columns mean when either is not obvious.

Every visible block shows the table date. In every mode (including quiet inline calls), when the table date is more than three months old, say in one line that model names may have changed and the user should check the sources listed in the table file.
