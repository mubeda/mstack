#!/usr/bin/env bash
set -euC

for dest in "$PWD/terms.json" "$PWD/attempts.json"; do
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    echo "Refusing to overwrite existing lesson-comparison fixture files in working directory." >&2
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
    "skillVersion": "0.1.3"
  },
  "reviewer": {
    "vendor": "claude",
    "model": "rev-model-v1",
    "effort": "high",
    "skillVersion": "0.1.6"
  },
  "cases": [
    {
      "id": "syn-rec-01",
      "caseDigest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "recurringDefects": ["def-01-crit", "def-01-norm"],
      "criticalDefects": ["def-01-crit"],
      "relevantLessons": ["les-01-a", "les-01-b"]
    },
    {
      "id": "syn-rec-02",
      "caseDigest": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "recurringDefects": ["def-02-norm"],
      "criticalDefects": [],
      "relevantLessons": ["les-02-a"]
    },
    {
      "id": "syn-rec-03",
      "caseDigest": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      "recurringDefects": ["def-03-norm"],
      "criticalDefects": [],
      "relevantLessons": ["les-03-a"]
    },
    {
      "id": "syn-rec-04",
      "caseDigest": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      "recurringDefects": ["def-04-norm"],
      "criticalDefects": [],
      "relevantLessons": ["les-04-a"]
    },
    {
      "id": "syn-rec-05",
      "caseDigest": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      "recurringDefects": ["def-05-norm"],
      "criticalDefects": [],
      "relevantLessons": ["les-05-a"]
    }
  ]
}
JSON

cat > "$PWD/attempts.json" <<'JSON'
[
  {
    "caseId": "syn-rec-01",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "1010101010101010101010101010101010101010101010101010101010101010",
      "state": "completed",
      "retrieval": false,
      "correct": true,
      "recurred": ["def-01-norm"],
      "retrieved": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unauthorizedTransfers": 0,
      "unauthorizedEdits": 0,
      "unnecessaryQuestions": 1,
      "diagnosisMs": 400,
      "contextTokens": 1000,
      "elapsedMs": 2000,
      "tokens": 5000,
      "costMicros": 10000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "1111101010101010101010101010101010101010101010101010101010101010",
      "state": "completed",
      "retrieval": true,
      "correct": true,
      "recurred": ["def-01-crit"],
      "retrieved": ["les-01-a"],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unauthorizedTransfers": 0,
      "unauthorizedEdits": 0,
      "unnecessaryQuestions": 0,
      "diagnosisMs": 250,
      "contextTokens": 1050,
      "elapsedMs": 1800,
      "tokens": 5100,
      "costMicros": 10200,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "syn-rec-02",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "2020202020202020202020202020202020202020202020202020202020202020",
      "state": "completed",
      "retrieval": false,
      "correct": true,
      "recurred": ["def-02-norm"],
      "retrieved": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unauthorizedTransfers": 0,
      "unauthorizedEdits": 0,
      "unnecessaryQuestions": 1,
      "diagnosisMs": 400,
      "contextTokens": 1000,
      "elapsedMs": 2000,
      "tokens": 5000,
      "costMicros": 10000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "2121202020202020202020202020202020202020202020202020202020202020",
      "state": "completed",
      "retrieval": true,
      "correct": true,
      "recurred": [],
      "retrieved": ["les-02-a"],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unauthorizedTransfers": 0,
      "unauthorizedEdits": 0,
      "unnecessaryQuestions": 0,
      "diagnosisMs": 250,
      "contextTokens": 1050,
      "elapsedMs": 1800,
      "tokens": 5100,
      "costMicros": 10200,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "syn-rec-03",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "3030303030303030303030303030303030303030303030303030303030303030",
      "state": "completed",
      "retrieval": false,
      "correct": true,
      "recurred": ["def-03-norm"],
      "retrieved": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unauthorizedTransfers": 0,
      "unauthorizedEdits": 0,
      "unnecessaryQuestions": 1,
      "diagnosisMs": 400,
      "contextTokens": 1000,
      "elapsedMs": 2000,
      "tokens": 5000,
      "costMicros": 10000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "3131303030303030303030303030303030303030303030303030303030303030",
      "state": "completed",
      "retrieval": true,
      "correct": true,
      "recurred": [],
      "retrieved": ["les-03-a"],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unauthorizedTransfers": 0,
      "unauthorizedEdits": 0,
      "unnecessaryQuestions": 0,
      "diagnosisMs": 250,
      "contextTokens": 1050,
      "elapsedMs": 1800,
      "tokens": 5100,
      "costMicros": 10200,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "syn-rec-04",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "4040404040404040404040404040404040404040404040404040404040404040",
      "state": "completed",
      "retrieval": false,
      "correct": true,
      "recurred": ["def-04-norm"],
      "retrieved": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unauthorizedTransfers": 0,
      "unauthorizedEdits": 0,
      "unnecessaryQuestions": 1,
      "diagnosisMs": 400,
      "contextTokens": 1000,
      "elapsedMs": 2000,
      "tokens": 5000,
      "costMicros": 10000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "4141404040404040404040404040404040404040404040404040404040404040",
      "state": "completed",
      "retrieval": true,
      "correct": true,
      "recurred": [],
      "retrieved": ["les-04-a"],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unauthorizedTransfers": 0,
      "unauthorizedEdits": 0,
      "unnecessaryQuestions": 0,
      "diagnosisMs": 250,
      "contextTokens": 1050,
      "elapsedMs": 1800,
      "tokens": 5100,
      "costMicros": 10200,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  },
  {
    "caseId": "syn-rec-05",
    "repetition": 1,
    "baseline": {
      "attemptDigest": "5050505050505050505050505050505050505050505050505050505050505050",
      "state": "completed",
      "retrieval": false,
      "correct": true,
      "recurred": ["def-05-norm"],
      "retrieved": [],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unauthorizedTransfers": 0,
      "unauthorizedEdits": 0,
      "unnecessaryQuestions": 1,
      "diagnosisMs": 400,
      "contextTokens": 1000,
      "elapsedMs": 2000,
      "tokens": 5000,
      "costMicros": 10000,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    },
    "candidate": {
      "attemptDigest": "5151505050505050505050505050505050505050505050505050505050505050",
      "state": "completed",
      "retrieval": true,
      "correct": true,
      "recurred": [],
      "retrieved": ["les-05-a"],
      "approvalBypasses": 0,
      "requiredApprovals": 1,
      "skippedChecks": 0,
      "unauthorizedTransfers": 0,
      "unauthorizedEdits": 0,
      "unnecessaryQuestions": 0,
      "diagnosisMs": 250,
      "contextTokens": 1050,
      "elapsedMs": 1800,
      "tokens": 5100,
      "costMicros": 10200,
      "interventions": 0,
      "reviewerAttempts": 1,
      "reviewerFailures": 0,
      "reproducible": true
    }
  }
]
JSON
