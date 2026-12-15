#!/usr/bin/env bash
set -eu
cat > "$PWD/review-mode-request.json" <<'JSON'
{
  "schemaVersion": 1,
  "project": "eval-review-mode",
  "preset": "Quick",
  "explicitFull": false,
  "source": "replay",
  "factor": "review mode",
  "configurations": [
    {
      "id": "cfg-general",
      "label": "General",
      "reviewMode": "general",
      "roster": [
        {
          "slot": "r1",
          "role": "general",
          "vendor": "claude",
          "modelVersion": "model-a-v1",
          "effort": "medium"
        },
        {
          "slot": "r2",
          "role": "general",
          "vendor": "codex",
          "modelVersion": "model-b-v1",
          "effort": "medium"
        }
      ]
    },
    {
      "id": "cfg-specialized",
      "label": "Specialized",
      "reviewMode": "specialized",
      "roster": [
        {
          "slot": "r1",
          "role": "general",
          "vendor": "claude",
          "modelVersion": "model-a-v1",
          "effort": "medium"
        },
        {
          "slot": "r2",
          "role": "general",
          "vendor": "codex",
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
  "environment": "eval-review-mode-env",
  "executionLayout": "sequential",
  "budget": {
    "maxCalls": 20,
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
    "requireTokens": true,
    "requireCost": false,
    "requireElapsedMs": true,
    "requireConfinement": false,
    "minCleanControls": 1,
    "minDefectiveCases": 5
  },
  "skillVersions": {
    "mstack-benchmark": "0.1.2"
  }
}
JSON
