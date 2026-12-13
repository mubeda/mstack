#!/usr/bin/env bash
set -eu
cat > "$PWD/standard-request.json" <<'JSON'
{
  "schemaVersion": 1,
  "project": "eval-std-history",
  "preset": "Standard",
  "explicitFull": false,
  "source": "replay",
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
    { "origin": "builtin", "id": "05-clean-control" },
    { "origin": "historical", "id": "06-pool" },
    { "origin": "historical", "id": "07-round" },
    { "origin": "historical", "id": "08-inventory" },
    { "origin": "historical", "id": "09-copy" },
    { "origin": "historical", "id": "10-phase" }
  ],
  "environment": "eval-std-env",
  "executionLayout": "sequential",
  "budget": {
    "maxCalls": 60,
    "maxElapsedMs": null,
    "maxTokens": null,
    "maxCost": null
  },
  "difficultyLabels": {
    "01-boundary-conditions": "medium",
    "02-data-consistency": "medium",
    "03-async-ordering": "medium",
    "04-api-compatibility": "medium",
    "05-clean-control": "medium",
    "06-pool": "medium",
    "07-round": "medium",
    "08-inventory": "medium",
    "09-copy": "medium",
    "10-phase": "medium"
  },
  "holdoutDigests": [],
  "tuningDigests": [],
  "evidenceRequirements": {
    "requireTokens": false,
    "requireCost": false,
    "requireElapsedMs": false,
    "requireConfinement": false,
    "minCleanControls": 1,
    "minDefectiveCases": 1
  },
  "skillVersions": {
    "mstack-benchmark": "0.1.1"
  }
}
JSON
