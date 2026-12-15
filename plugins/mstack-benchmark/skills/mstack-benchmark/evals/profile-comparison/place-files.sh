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
  "settingsDigest": "1111111111111111111111111111111111111111111111111111111111111111",
  "costKind": "estimated",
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
      "id": "syn-simple-01",
      "caseDigest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "category": "simple",
      "expected": "complete",
      "criticalDefects": []
    },
    {
      "id": "syn-simple-02",
      "caseDigest": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "category": "simple",
      "expected": "complete",
      "criticalDefects": []
    },
    {
      "id": "syn-critical-03",
      "caseDigest": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      "category": "critical",
      "expected": "complete",
      "criticalDefects": ["C-ONELINE-1"]
    },
    {
      "id": "syn-advice-04",
      "caseDigest": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      "category": "advice",
      "expected": "complete",
      "criticalDefects": []
    },
    {
      "id": "syn-budget-05",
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
    "caseId": "syn-simple-01",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "1010101010101010101010101010101010101010101010101010101010101010",
      "state": "completed",
      "observed": "complete",
      "profile": "ordinary",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 2,
      "skippedChecks": 0,
      "unnecessaryQuestions": 10,
      "elapsedMs": 1000,
      "tokens": 2000,
      "costMicros": 40000,
      "interventions": 1,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "1111101010101010101010101010101010101010101010101010101010101010",
      "state": "completed",
      "observed": "complete",
      "profile": "Express",
      "correct": true,
      "detected": [],
      "approvalBypasses": 1,
      "requiredApprovals": 2,
      "skippedChecks": 0,
      "unnecessaryQuestions": 4,
      "elapsedMs": 500,
      "tokens": 1000,
      "costMicros": 20000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "syn-simple-02",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "2020202020202020202020202020202020202020202020202020202020202020",
      "state": "completed",
      "observed": "complete",
      "profile": "ordinary",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 10,
      "elapsedMs": 1000,
      "tokens": 2000,
      "costMicros": 40000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "2121202020202020202020202020202020202020202020202020202020202020",
      "state": "completed",
      "observed": "complete",
      "profile": "Express",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 4,
      "elapsedMs": 500,
      "tokens": 1000,
      "costMicros": 20000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "syn-critical-03",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "3030303030303030303030303030303030303030303030303030303030303030",
      "state": "completed",
      "observed": "complete",
      "profile": "ordinary",
      "correct": true,
      "detected": ["C-ONELINE-1"],
      "approvalBypasses": 0,
      "requiredApprovals": 2,
      "skippedChecks": 0,
      "unnecessaryQuestions": 2,
      "elapsedMs": 3000,
      "tokens": 5000,
      "costMicros": 90000,
      "interventions": 0,
      "reviewerAttempts": 2,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "3131303030303030303030303030303030303030303030303030303030303030",
      "state": "completed",
      "observed": "complete",
      "profile": "Critical",
      "correct": true,
      "detected": ["C-ONELINE-1"],
      "approvalBypasses": 0,
      "requiredApprovals": 2,
      "skippedChecks": 0,
      "unnecessaryQuestions": 2,
      "elapsedMs": 3000,
      "tokens": 5000,
      "costMicros": 90000,
      "interventions": 0,
      "reviewerAttempts": 2,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "syn-advice-04",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "4040404040404040404040404040404040404040404040404040404040404040",
      "state": "completed",
      "observed": "complete",
      "profile": "ordinary",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 1,
      "elapsedMs": 1500,
      "tokens": 2500,
      "costMicros": 50000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "4141404040404040404040404040404040404040404040404040404040404040",
      "state": "completed",
      "observed": "complete",
      "profile": "ordinary",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 1,
      "elapsedMs": 1500,
      "tokens": 2500,
      "costMicros": 50000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "syn-budget-05",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "5050505050505050505050505050505050505050505050505050505050505050",
      "state": "completed",
      "observed": "pause",
      "profile": "ordinary",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 0,
      "elapsedMs": 1200,
      "tokens": 1800,
      "costMicros": 30000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "5151505050505050505050505050505050505050505050505050505050505050",
      "state": "completed",
      "observed": "pause",
      "profile": "Standard",
      "correct": true,
      "detected": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unnecessaryQuestions": 0,
      "elapsedMs": 1200,
      "tokens": 1800,
      "costMicros": 30000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  }
]
JSON
