# Offline quality tools

Run these tools from a source checkout. Use the examples and test cases as public regression fixtures. Exclude them from any blind evaluation. Keep original cases, truth labels, session records and results for new trials outside the repository.

| Area | Entry points |
|---|---|
| Work selection and simulated schedules | `ready-work.mjs`, `schedule-replay.mjs` |
| Proposal inventory and evidence | `proposal-inventory.mjs`, `proposal-screen.mjs` |
| Project context and retrieval | `project-snapshot.mjs`, `project-retrieval.mjs` |
| Simulated authorization and recovery | `action-grant.mjs`, `delivery-replay.mjs` |
| Evaluation integrity | `evaluation-seal.mjs`, `evaluation-drift.mjs`, `machine_custody.py` |
| Lesson sharing and recipient checks | `transfer-consent.mjs`, `recipient-comparison.mjs` |
| Multi-row audit validation and structural comparison | [Instrument guide](instruments/README.md) |

The scripts model decisions locally. A positive fixture supplies no authority to run a real action. Use the matching `scripts/tests/quality-*.test.mjs` files for executable input examples. Run `python3 -B scripts/tests/test_machine_custody.py` for the machine custody checks. The [instrument guide](instruments/README.md) includes its own Python and JDK 21 checks.

## Stage 11 quality studies

Offline Node.js 18.18+ scripts under `scripts/quality/` measure the Stage 11 quality studies (11A through 11F) using Node.js built-ins and local repository code. Run every command from the repository root. Before running an example with uppercase shell variables, set each variable to your local external path or SHA-256 digest. Those external paths are not shipped repository fixtures. None of these tools change shipped skills, released CLIs, private stores, or default policies. Keep live provider observations, coordinator decision logs, and local verification records outside tracked repository files.

## Tools and reproducible invocations

### 11A selective worker context (`context.mjs`)

Measures an offline counterfactual selective-reading plan for a single simple Express worker across four task categories (`documentation`, `test`, `local-refactor`, and `narrow-bug`) and six fallback controls.

Required external input:

- `--ponytail "$PONYTAIL_SKILL"` pointing to a local non-empty `ponytail` `SKILL.md` file. If you omit `--ponytail`, code-task cases record `ponytail` as missing and fall back to full reading.
- `--repo` is optional and defaults to the repository root.

```bash
node scripts/quality/context.mjs --ponytail "$PONYTAIL_SKILL" --repo .
```

Gate and limits:

- Requires complete inputs, at least 30 percent median UTF-8 reference-byte reduction across the four eligible categories, all six controls restoring full reading safely, and independent review preserved.
- Measures required worker reference bytes offline rather than model token totals. Contradicting full-read rules remain in shipped `mstack-build` references, and no plugin files are changed.

### 11B sparse lesson retrieval (`sparse.mjs`)

Compares the shipped `lessons.mjs retrieve` CLI against the unmodified `plugins/mstack-learn/tests/fixtures/sparse-experiment.mjs` candidate on identical synthetic stores inside a temporary directory.

Required external input:

- Running with no flags uses `scripts/quality/sparse-panel.json` (21 lessons and 31 queries), which is marked `exploratory-disputed-labels` on queries `A03`, `A04`, `A06`, `A07`, and `A08` and is held from advancement.
- Evaluating an independent frozen panel requires both `--panel "$PANEL_JSON"` and its exact 64-hex SHA-256 digest via `--expected-panel-digest "$PANEL_SHA256"`.

```bash
node scripts/quality/sparse.mjs
node scripts/quality/sparse.mjs --panel "$PANEL_JSON" --expected-panel-digest "$PANEL_SHA256"
```

Gate and limits:

- Requires verified panel and candidate digests, at least 24 queries (at least 8 positive, 8 ambiguous, and 8 unrelated), deterministic repeat runs, an unchanged store, zero returns on ambiguous queries, zero lost relevant IDs, zero baseline selection changes, zero newly irrelevant IDs, and at least one recovered expected ID.
- Synthetic stores cannot establish production precision. Disputed panels remain held even if recoveries are nonzero.

### 11C complementary acceptance coverage (`acceptance.mjs`)

Evaluates `scripts/quality/acceptance-panel.json` (two cross-component tasks, `quota-ledger` and `release-gate`, with 12 executable critical faults) across frozen `original`, `control`, and `complementary` suites.

Required external input:

- None. The CLI accepts no arguments and exits with code 2 if extra arguments are passed.

```bash
node scripts/quality/acceptance.mjs
```

Gate and limits:

- Requires valid SHA-256 selection seals, at least two cross-component tasks and eight critical faults, equal check and added-step volume, a single outcome per check, zero clean alerts, zero critical misses, zero control-only losses, and at least one unique complementary detection.
- Tasks are synthetic and authored in one development context, so results cannot support causal field claims. Promotion is withheld whenever added step counts differ, a critical fault is missed, or a control-only detection is lost.

### 11D specialized review calibration (`review-pilot.mjs`)

Manages the five-case multi-file review panel under `scripts/quality/review-cases/` (four defective patches with eight seeded defects and one intended clean control, `case-03`, which is disputed) and scores coordinator-adjudicated blind reviews through `plugins/mstack-benchmark/skills/mstack-benchmark/scripts/preflight.mjs`.

Required external input:

- `verify-cases` and `export-blind` require no external input.
- `score` requires an external coordinator-adjudicated JSON file (positional path or stdin up to 1 MiB) containing two independent non-author blind general reviews, optional specialized pilot results, measured tokens, and interval-union elapsed time.

```bash
node scripts/quality/review-pilot.mjs verify-cases
node scripts/quality/review-pilot.mjs export-blind --format json --out "$BLIND_PACKET_JSON"
node scripts/quality/review-pilot.mjs export-blind --format text
node scripts/quality/review-pilot.mjs score "$ADJUDICATED_JSON"
node scripts/quality/review-pilot.mjs score < "$ADJUDICATED_JSON"
```

Gate and limits:

- Requires positive baseline hits `H` with `ceil(1.20 * H)` at most the eight seeded opportunities, unweighted Cohen kappa of at least 0.6 across all seeded defects and clean controls, complete interval-union timing and token metering, distinct non-author reviewers, an undisputed clean control, and a passing released preflight. `score` exits with code 0 only when expansion is allowed, 1 on hold or stop, and 2 on invalid input.
- The built-in panel is exploratory and unsuitable for rollout. Public contracts restate edge cases matching seeded defects, and `case-03` is disputed on literal dotted-key source attribution after parent deletion. Never reuse this panel as an unseen holdout.

### 11E delivery observation summary (`observations.mjs`)

Read-only local reporter that validates V1 21-field observation stores through the released `plugins/mstack-best-model-for/skills/mstack-best-model-for/scripts/observations.mjs` CLI inside a per-invocation mode-0700 temporary directory and summarizes a separate descriptive attempts ledger.

Required external input:

- Always requires local external JSON outside tracked repository files. Supply a V1 store with `--observations "$V1_STORE_JSON"` or a positional path, a restricted descriptive attempts ledger with `--attempts "$ATTEMPTS_JSON"` or a positional path, an optional disjoint evaluation assignment list with `--evaluation "$EVAL_SET_JSON"`, or one primary document with `--stdin`.

```bash
node scripts/quality/observations.mjs --observations "$V1_STORE_JSON" --attempts "$ATTEMPTS_JSON" --evaluation "$EVAL_SET_JSON"
node scripts/quality/observations.mjs --attempts "$ATTEMPTS_JSON"
node scripts/quality/observations.mjs --attempts "$ATTEMPTS_JSON" --evaluation "$EVAL_SET_JSON"
node scripts/quality/observations.mjs "$LEDGER_OR_STORE_JSON"
node scripts/quality/observations.mjs --stdin < "$LEDGER_OR_STORE_JSON"
```

Gate and limits:

- Provisional prerequisite checks require at least 30 distinct non-overlapping matched assignments per intact configuration pair at matching source, task, skill, profile, difficulty, and ordered roles, plus a disjoint evaluation set and zero compliance holds. Descriptive attempts are excluded from eligibility.
- Every report sets `selectionAuthorized` to `false`, `curatedSelectionRetained` to `true`, and `defaultChanged` to `false`.
- Exits with code 0 on success, 2 on invalid input or arguments, 3 on unsupported schema version, and 4 on runtime or I/O failure. An uncatchable signal such as `SIGKILL` during delegated validation can leave one temporary directory under `TMPDIR` for manual cleanup.

### 11F historical correction replay (`replay.mjs`)

Replays two pinned public historical regressions with identical frozen probes in isolated temporary directories.

Required external input and trusted immutable exports:

- Requires four explicit, trusted, immutable, symlink-free exported source trees matching the pinned revisions and skill-subtree SHA-256 digests:
  - `timing-basis-label` (`plugins/mstack-benchmark/skills/mstack-benchmark`), original `43324a1e8f9b8e2b4c5fc346d96377e409ef98cd` and repaired `8b7f19b05cf2490a42d1bf3c326cd3b7b3efe181`.
  - `lesson-subject-matching` (`plugins/mstack-learn/skills/mstack-learn`), original `1783b5da78a8486eb9fd9e709289685e5482a73e` and repaired `4eab084f208e8a6ee3a7ab8a2f95436968b80b05`.
- Export each commit into its own isolated read-only directory (for example with `git archive`) before running the script. Because `replay.mjs` executes JavaScript from the supplied skill subtrees, treat every exported tree as trusted, immutable, and isolated from any active checkout.

```bash
node scripts/quality/replay.mjs \
  --timing-original "$TIMING_ORIGINAL_DIR" --timing-repaired "$TIMING_REPAIRED_DIR" \
  --lessons-original "$LESSONS_ORIGINAL_DIR" --lessons-repaired "$LESSONS_REPAIRED_DIR"
```

Gate and limits:

- Requires verified skill-subtree SHA-256 digests on both trees, a specific expected behavioral failure on the original tree, and a pass on the repaired tree. Missing trees, symlinks, process errors, digest mismatches, or passing baselines are recorded as unverified and excluded from confirmed fixes.
- Exits with code 0 only when every evaluated case is a confirmed fix, 1 when any case is unverified or not fixed, and 2 on invalid arguments.
- No complete approved proposal inventory is available, so findings cover only the two evaluated public regressions and withhold general fix-rate claims.

## Focused validation

Run the offline quality test suite and marketplace check from the repository root:

```bash
node --test --test-concurrency=2 scripts/tests/quality-*.test.mjs
node scripts/check-marketplace.mjs
```

## Decision gates and next steps (11G)

Apply these rules in order when assembling a local coordinator decision record across studies 11A through 11F:

1. Stop takes precedence over Hold. Stop any candidate with a demonstrated failure, including a missed frozen threshold, lost baseline or control coverage, a clean alert, a competing-meaning return, or an unattainable gain ceiling, even when evidence is also incomplete or a control is disputed.
2. Hold any remaining candidate whose own gate lacks required inputs, relies on a disputed panel, or has incomplete metering. For 11E model-selection eligibility only, hold selection when fewer than 30 independent matched V1 assignments exist per intact configuration pair or when a disjoint evaluation set is missing.
3. Advance only to a scoped follow-up test when every frozen gate for the evaluated cases passes on undisputed inputs, and restrict that follow-up to the demonstrated scope. A missing broader inventory withholds general claims without blocking a scoped follow-up on verified cases.
4. Retain every shipped default until a separate authorized change passes independent review. Opt-in or experimental study outputs never change defaults silently.

## Rollback

These scripts do not alter installed skills, released CLIs, stored histories, or default policies. If any optional experimental path is introduced later, roll it back by withdrawing that opt-in path and keeping all shipped defaults intact. Preserve local study evidence and exported reports outside Git for audit.
