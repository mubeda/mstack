#!/usr/bin/env bash
set -eu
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
