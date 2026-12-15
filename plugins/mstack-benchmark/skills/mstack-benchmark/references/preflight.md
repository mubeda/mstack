# Pilot preflight and calibration

Use this optional check **before freezing a fresh evaluation set**. Run it only on request. It answers two questions. Could the pilot baseline meet the existing target even with a perfect candidate? Did the pilot produce the evidence needed to measure it?

Use Node.js 18+ on Claude Code, Codex or Antigravity. After the skill's runtime check, run `node "<skill-folder>/scripts/preflight.mjs" < pilot.json` from the user's working directory. Replace `<skill-folder>` with the installed skill directory, including for a copy or symlink. Read only the supplied aggregate packet. Report the result and stop. Never start a client, freeze a case set or update history. The separate `preflight-prompts` command checks live review prompt files.

## Runnable example

This practice set leaves just enough room for a 20% gain. The second example repeats the historical 27/27 ceiling. It needs 33 detections. Both use illustrative instrumentation.

```bash
(
  set -eu
  CLI="<skill-folder>/scripts/preflight.mjs"
  pilot() {
    node "$CLI" <<JSON
{
  "version": 1,
  "mode": "review",
  "pilot": {
    "disjointFromEvaluation": true,
    "scheduledSlots": 10, "completedSlots": 10, "invalidOutputs": 0,
    "missingResults": 0, "abstentions": 0,
    "ambiguousGradings": 0, "unresolvedClaims": 0,
    "criticalIdTracking": true,
    "timingBasis": "attempt_reviewer_interval_union_sum"
  },
  "cost": {"status": "unknown", "comparableCurrency": null, "required": false},
  "measures": {
    "defectOpportunities": $1, "baselineDetections": $2,
    "cleanControls": 1, "baselineCleanAlerts": 0,
    "baselineTokens": 10000, "baselineElapsedMs": 5000
  }
}
JSON
  }
  pilot 6 5
  status=0
  pilot 27 27 || status=$?
  test "$status" -eq 1
)
```

## Calibrate before collecting evaluation data

1. Use separate practice cases. Keep the intended scoring rules, budgets, repetitions and candidate conditions matched. Keep the evaluation cases unseen. The caller attests to independence. The report labels a positive declaration `declared_unverified`.
2. Check every first response against the intended output schema. Reconcile `scheduledSlots` into mutually exclusive completed, invalid-shape, missing and abstaining slots. Count failed collection as missing. A correctly recorded failed or rejected task outcome for Quality is a completed observation. Never convert missing or abstaining slots into successes.
3. Grade against fixed reference outcomes. Count ambiguous grades and unresolved claims separately. Match critical identities by case, repetition and reference ID across arms, including swaps. Set `criticalIdTracking` true only when that check is available. The CLI checks these declarations and counts. It cannot inspect raw answers or verify the declarations.
4. Use `attempt_reviewer_interval_union_sum` for review. Merge overlapping reviewer intervals within each attempt and sum across attempts. For other modes use `matched` only when both arms use their prescribed common timing basis. Report `unknown`, `mixed` or `attempt_slot_span_ms` when applicable. These cannot clear the check.
5. Treat subscription or quota access without measured incremental prices as unknown cost. Use `cost.status` of `unknown` with `comparableCurrency: null`, or `actual`, `estimated`, `quota` or `subscription` with a boolean for currency comparability. Only actual prices in one currency satisfy `required: true`. Economy and Balanced require these even when the caller sets `required` false. Optional unknown prices remain unknown.

## Input and targets

Use exactly the example's top-level, pilot and cost keys. For preference add the top-level `preference` key. Replace the whole `measures` object according to the table. The mode selects the fixed target. Do not pass raw answers, identities or prices in free text.

Use canonical unsigned decimal integers up to 1,000,000,000,000. Use `null` for unavailable measures, except that opportunity and clean-control counts must be integers. Use zero only for a measured zero. Fields ending in `X2` hold twice the median. Add the two middle observations for even samples, or double the middle one for odd samples. The report uses ordinary units. For example, `baselineMedianElapsedMsX2: 210` means 105 ms and allows a profile median of 73.5 ms.

| Mode | Required measure keys | Pilot calculation |
|---|---|---|
| `review` | As in the example | Count distinct confirmed defects per case and repetition across the team. Require at least 20% more detections. Allow no increase in clean alerts, at most 15% more tokens and 20% more elapsed time. |
| `acceptance` | Use the review keys except `baselineCleanAlerts`. Add `baselineMedianTokensX2` and `baselineMedianElapsedMsX2`. | Require 30% more detections and at most 5% clean alerts. Both baseline totals and medians must be positive. |
| `profile` | `baselineMedianElapsedMsX2`, `baselineMedianTokensX2`, `baselineUnnecessaryQuestions`, `approvalBypasses`, `criticalClassifiedExpress`, `correctnessLosses`, `criticalDetectionLosses` | Reduce simple-task median time and tokens by 30% each and total unnecessary questions by 40%. The last four counts must be zero across the pilot. |
| `lesson` | `baselineRecurrences`, `baselineDiagnosisMs`, `retrievedLessons`, `baselineContextTokens` | Reduce recurrence by 30% and diagnosis time by 25%. Require at least 80% relevance among retrieved lessons and at most 10% more context. |
| `preference` | `baselineMedianDurationMsX2`, `baselineMedianActualCostMicrosX2`, `baselineFailedOrRejected`, `correctnessLosses` | `Speed` reduces median duration by 20%. `Economy` reduces median incremental cost by 20%. `Quality` reduces the failed or rejected rate by 15% relatively at equal denominators. `Balanced` preserves correctness and requires comparable duration, failures and cost. Check paired correctness in every pilot. |

Count each clean control with any false alert once. Use the same number of opportunities and controls in both arms. Report missing measures even if the mode does not need them for its threshold. Leave the actual cost amount null when unpriced.

## Results and rollback

- Exit 0 returns `measurable`. The supplied baseline and declarations permit measurement. This gives no evidence of statistical power, promotion eligibility, run authorization or a default change.
- Exit 1 returns `blocked`. Read the per-measure thresholds and every blocker. Resolve missing grading or instrumentation, use another disjoint practice set or choose a descriptive study. Once collection starts, preserve every observation. Never tune the frozen cases, drop failures or relax a target.
- Exit 2 gives a diagnostic on stderr and no report. Supply one strict UTF-8 JSON object of at most 65,536 bytes, with no BOM, duplicate keys, extra fields or command-line arguments. A missing local parser from `acceptance-comparison.mjs` also stops the check.

Both reports go to stdout. The existing comparison and its guardrails remain authoritative. To roll back, stop requesting the check. It writes no records and requires no migration.
