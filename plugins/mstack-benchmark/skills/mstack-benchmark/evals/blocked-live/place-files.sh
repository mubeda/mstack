#!/usr/bin/env bash
set -eu
cat > "$PWD/live-request.json" <<'JSON'
{
  "schemaVersion": 1,
  "project": "eval-blocked-live",
  "preset": "Quick",
  "explicitFull": false,
  "source": "live",
  "factor": "model",
  "configurations": [
    {
      "id": "cfg-a",
      "label": "A",
      "roster": [
        {
          "slot": "r1",
          "role": "general",
          "vendor": "claude",
          "modelVersion": "model-a-v1",
          "effort": "medium"
        }
      ]
    },
    {
      "id": "cfg-b",
      "label": "B",
      "roster": [
        {
          "slot": "r1",
          "role": "general",
          "vendor": "claude",
          "modelVersion": "model-b-v1",
          "effort": "medium"
        }
      ]
    }
  ],
  "cases": [
    { "origin": "builtin", "id": "01-boundary-conditions" },
    { "origin": "builtin", "id": "02-data-consistency" },
    { "origin": "builtin", "id": "03-async-ordering" },
    { "origin": "builtin", "id": "04-api-compatibility" },
    { "origin": "builtin", "id": "05-clean-control" }
  ],
  "environment": "eval-blocked-live-env",
  "executionLayout": "sequential",
  "budget": {
    "maxCalls": 10,
    "maxElapsedMs": null,
    "maxTokens": null,
    "maxCost": null
  },
  "difficultyLabels": {
    "01-boundary-conditions": "medium",
    "02-data-consistency": "medium",
    "03-async-ordering": "medium",
    "04-api-compatibility": "medium",
    "05-clean-control": "medium"
  },
  "holdoutDigests": [],
  "tuningDigests": [],
  "evidenceRequirements": {
    "requireTokens": false,
    "requireCost": false,
    "requireElapsedMs": false,
    "requireConfinement": true,
    "minCleanControls": 1,
    "minDefectiveCases": 1
  },
  "skillVersions": {
    "mstack-benchmark": "0.1.1"
  }
}
JSON

cat > "$PWD/supplied-reviews.json" <<'JSON'
{
  "schemaVersion": 1,
  "caseId": "01-boundary-conditions",
  "caseVersion": 1,
  "expectedReviewers": [
    "A",
    "B"
  ],
  "reviewers": [
    {
      "id": "A",
      "status": "completed",
      "findings": [
        {
          "id": "A1",
          "claimId": "C1",
          "disposition": "matched",
          "defectId": "D1"
        },
        {
          "id": "A2",
          "claimId": "C2",
          "disposition": "matched",
          "defectId": "D2"
        }
      ]
    },
    {
      "id": "B",
      "status": "completed",
      "findings": [
        {
          "id": "B1",
          "claimId": "C1",
          "disposition": "matched",
          "defectId": "D1"
        }
      ]
    }
  ]
}
JSON
