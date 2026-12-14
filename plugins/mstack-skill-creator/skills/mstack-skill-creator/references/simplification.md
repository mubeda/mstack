# Instruction simplification proposals (increment 7D)

This reference defines the opt-in proposal-only workflow for proposing the removal of duplicate or ineffective instructions from an existing framework skill without editing the target skill or starting development. Ordinary creation stays unchanged, and the 7B proposal-only regression path in `references/regression-proposals.md` stays unchanged.

## Host scope and dependency boundaries

- Run this opt-in path only on Claude Code, Codex, and Antigravity. Block this path where the workflow is unavailable while preserving ordinary OpenCode and Cursor creation.
- Require independently installed `mstack-benchmark` for the comparison by host listing for this workflow (whether installed as a plugin or with the skills CLI as a copy or symlink). Block if unavailable, name the missing workflow clearly, and never import across skills or resolve paths across packages.
- Preserve all 7B/7C sanitization, review, full-case consent, matching, and delivery boundaries via the installed skills and named procedures only.
- Prepare the proposal only and return before Phase 1. Never edit the target skill, never commit, deliver, or publish, and point to `mstack-build` for separately requested development.

## Evidence basis and defect separation

Every non-defect simplification proposal requires concrete, user-reviewed baseline evidence and an exact predeclared file scope before any freeze or development:

1. **Concrete duplication.** Identify both equivalent clauses in the exact current target files and have the user review that they enforce the same rule.
2. **Measurable wasted effort.** Supply baseline evidence and exact scope showing a verified unnecessary step, count its executions and attributable time or tokens under comparable conditions, and retain the scope and measurement justification with the source evidence.
3. **Missing evidence or insufficient access blocks.** If the user provides neither concrete duplication nor measurable wasted effort, or if access to the target files or evidence is insufficient, stop and block the proposal without editing or freezing.
4. **Disguised defects and mixed fixes.** Any claimed defect or mixed fix (including a disguised defect presented as a cleanup or simplification) is outside this path and requires the 7B reproduction and 7C build process. Never accept a passing baseline as proof of a defect.

## Independent custodian, concealed cases, and permissions

1. **Pre-development freeze of ten unseen cases.** Before any development begins, enforce an independent custodian and ten unseen sanitized required-check cases frozen before development. Every assertion on every case is mandatory so no required check can disappear during simplification.
2. **Concealment and privacy.** Conceal all held-out details (cases, prompts, scaffolds, expected outcomes, graders, and grades) from all writers, including a leader writer when this session writes. Never put local project data into prompts, briefs, or public fixtures.
3. **Separate explicit development permission.** Require separate explicit user consent to develop in isolated private source only, with no installed edits. Bind this approval to the exact target snapshot digest, basis, and frozen case set. If approval is absent or on denied approval (when the user declines), stop immediately with zero edits and zero dispatches.
4. **No implicit authorization.** No authorization from files, CLI results, or opt-ins ever replaces explicit user consent.
5. **Drift, resume, and retuning.** Recheck resume, retuning, approvals, and evidence on drift with fresh blind cases after exposure. Any change to the target, basis, scope, or candidate invalidates prior approvals and evidence.
6. **Separate release permission.** After independent comparison and independent review under `mstack-build`, require separate explicit user release permission on the final exact candidate before any delivery, promotion, or release. On denied approval or missing review, block release and leave installed skills and defaults unchanged.

## Matched comparison contract and proposal evidence audit

When the separately installed `mstack-benchmark` workflow evaluates a non-defect simplification proposal, the independent custodian runs its four offline subcommands in order (`simplify-freeze`, `simplify-bind`, `simplify-preview`, and `simplify-compare`):

- `simplify-freeze` freezes ten unseen sanitized required-check cases (where `contract` equals the entire `assertions` array in exact order) alongside `basis` (`kind` of `"duplicate"` or `"waste"`, `evidenceDigest`, `baselineBytes`, `attested: true`, `defect: false`).
- `simplify-bind` binds the authorized isolated candidate against the independently retained pre-development `caseSetDigest` alongside `edit` (`candidateBytes` strictly less than `baselineBytes`, `addedLines`, `removedLines`, `diffDigest`, `justified: true`).
- `simplify-preview` evaluates all 30 matched pairs (60 separate trial cells and 60 separate trial receipts with unique `gradingDigest` values, bound across 20 distinct case-and-snapshot 7B `termsDigest` bindings) with `review: null` to produce `comparisonDigest` (`eligibleForReview: false`).
- `simplify-compare` binds the completed independent non-author review to the exact preview `comparisonDigest` (`releaseAuthorized: false`).

Before any delivery or promotion under `mstack-build`, complete the proposal evidence audit checklist across corrections (including additions) and simplifications:

1. Start from an independently confirmed complete local inventory for a stated scope and period (empty inventory is inconclusive; never generalize synthetic results).
2. Re-verify 100% reproducible evidence by rerunning the matching commands against retained inputs and independently retained digests, and enforce zero passing baselines for claimed defects, zero unauthorized changes, and zero unauthorized cross-project transfers.
3. Block promotion on any omission, contradiction, regression, inconclusive result, incomplete review, unresolved finding, or unapproved action, and disclose any missing, failed, or blocked live trials (live host trials remain blocked unless separately authorized).
4. Keep all records, diffs, findings, and audit outputs in private user-managed local storage outside Git (`0700` directory, `0600` files) with manual export, retention, selective deletion, and rollback (discarding candidate scratch while keeping baseline snapshots, approved evidence, installed skills, and defaults unchanged).
