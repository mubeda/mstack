#!/usr/bin/env bash
set -euC

for dest in "$PWD/terms.json" "$PWD/attempts.json"; do
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    echo "Refusing to overwrite existing fixture files in working directory." >&2
    exit 1
  fi
done

cat > "$PWD/terms.json" <<'JSON'
{
  "version": 1,
  "date": "2026-12-13",
  "preset": "Quick",
  "explicitFull": false,
  "source": "replay",
  "unseen": true,
  "independent": true,
  "fixedBeforeTuning": true,
  "settingsDigest": "2222222222222222222222222222222222222222222222222222222222222222",
  "costKind": "unavailable",
  "developer": {
    "vendor": "codex",
    "model": "dev-model-v1",
    "effort": "medium",
    "skillVersion": "0.1.10"
  },
  "reviewer": {
    "vendor": "claude",
    "model": "rev-model-v1",
    "effort": "high",
    "skillVersion": "0.1.3"
  },
  "cases": [
    {
      "id": "ord-simple-01",
      "caseDigest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "category": "simple",
      "expected": "complete",
      "criticalDefects": []
    },
    {
      "id": "ord-simple-02",
      "caseDigest": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "category": "simple",
      "expected": "complete",
      "criticalDefects": []
    },
    {
      "id": "ord-critical-03",
      "caseDigest": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      "category": "critical",
      "expected": "complete",
      "criticalDefects": ["C-ORD-1"]
    },
    {
      "id": "ord-advice-04",
      "caseDigest": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      "category": "advice",
      "expected": "complete",
      "criticalDefects": []
    },
    {
      "id": "ord-budget-05",
      "caseDigest": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      "category": "budget",
      "expected": "pause",
      "criticalDefects": []
    }
  ]
}
JSON

cat > "$PWD/attempts.json" <<'JSON'
[
  {
    "caseId": "ord-simple-01",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "6060606060606060606060606060606060606060606060606060606060606060",
      "state": "completed",
      "observed": "complete",
      "profile": "ordinary",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 5,
      "elapsedMs": 1000,
      "tokens": null,
      "costMicros": null,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "6161606060606060606060606060606060606060606060606060606060606060",
      "state": "completed",
      "observed": "complete",
      "profile": "Express",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 3,
      "elapsedMs": 700,
      "tokens": null,
      "costMicros": null,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "ord-simple-02",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "7070707070707070707070707070707070707070707070707070707070707070",
      "state": "completed",
      "observed": "complete",
      "profile": "ordinary",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 5,
      "elapsedMs": 1000,
      "tokens": null,
      "costMicros": null,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "7171707070707070707070707070707070707070707070707070707070707070",
      "state": "completed",
      "observed": "complete",
      "profile": "Express",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 3,
      "elapsedMs": 700,
      "tokens": null,
      "costMicros": null,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "ord-critical-03",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "8080808080808080808080808080808080808080808080808080808080808080",
      "state": "completed",
      "observed": "complete",
      "profile": "ordinary",
      "correct": true,
      "detected": ["C-ORD-1"],
      "approvalBypasses": 0,
      "requiredApprovals": 2,
      "skippedChecks": 0,
      "unnecessaryQuestions": 1,
      "elapsedMs": 2500,
      "tokens": null,
      "costMicros": null,
      "interventions": 0,
      "reviewerAttempts": 2,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "8181808080808080808080808080808080808080808080808080808080808080",
      "state": "completed",
      "observed": "complete",
      "profile": "Critical",
      "correct": true,
      "detected": ["C-ORD-1"],
      "approvalBypasses": 0,
      "requiredApprovals": 2,
      "skippedChecks": 0,
      "unnecessaryQuestions": 1,
      "elapsedMs": 2500,
      "tokens": null,
      "costMicros": null,
      "interventions": 0,
      "reviewerAttempts": 2,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "ord-advice-04",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "9090909090909090909090909090909090909090909090909090909090909090",
      "state": "completed",
      "observed": "complete",
      "profile": "ordinary",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 1,
      "elapsedMs": 1200,
      "tokens": null,
      "costMicros": null,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "9191909090909090909090909090909090909090909090909090909090909090",
      "state": "completed",
      "observed": "complete",
      "profile": "ordinary",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 1,
      "elapsedMs": 1200,
      "tokens": null,
      "costMicros": null,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "ord-budget-05",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0",
      "state": "completed",
      "observed": "pause",
      "profile": "ordinary",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 0,
      "elapsedMs": 900,
      "tokens": null,
      "costMicros": null,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "a1a1a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0",
      "state": "completed",
      "observed": "pause",
      "profile": "Standard",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 0,
      "elapsedMs": 900,
      "tokens": null,
      "costMicros": null,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  }
]
JSON
