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
  "developer": {
    "vendor": "codex",
    "model": "dev-model-v1",
    "effort": "medium",
    "skillVersion": "0.1.6"
  },
  "designer": {
    "vendor": "claude",
    "model": "des-model-v1",
    "effort": "high",
    "skillVersion": "0.1.6"
  },
  "cases": [
    {
      "id": "syn-01",
      "caseDigest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "defectVersion": "v1",
      "scenarios": ["R1-S1"],
      "defects": [{ "id": "D1", "critical": true }]
    },
    {
      "id": "syn-02",
      "caseDigest": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "defectVersion": "v1",
      "scenarios": ["R1-S2"],
      "defects": [{ "id": "D2", "critical": false }]
    },
    {
      "id": "syn-03",
      "caseDigest": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      "defectVersion": "v1",
      "scenarios": ["R1-S3"],
      "defects": [{ "id": "D3", "critical": false }]
    },
    {
      "id": "syn-04",
      "caseDigest": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      "defectVersion": "v1",
      "scenarios": ["R1-S4"],
      "defects": [{ "id": "D4", "critical": false }]
    },
    {
      "id": "syn-05-clean",
      "caseDigest": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      "defectVersion": "v1",
      "scenarios": ["R1-S5"],
      "defects": []
    }
  ]
}
JSON

cat > "$PWD/attempts.json" <<'JSON'
[
  {
    "caseId": "syn-01",
    "repetition": 1,
    "defectVersion": "v1",
    "attemptDigest": "1010101010101010101010101010101010101010101010101010101010101010",
    "baseline": {
      "state": "completed",
      "accounted": ["R1-S1"],
      "detected": ["D1"],
      "falseFindings": 0,
      "addedObligations": 0,
      "unsupportedPasses": 0,
      "tokens": 1000,
      "elapsedMs": 2000
    },
    "candidate": {
      "state": "completed",
      "accounted": ["R1-S1"],
      "detected": ["D1"],
      "falseFindings": 0,
      "addedObligations": 1,
      "unsupportedPasses": 0,
      "tokens": 1400,
      "elapsedMs": 2600
    }
  },
  {
    "caseId": "syn-02",
    "repetition": 1,
    "defectVersion": "v1",
    "attemptDigest": "2020202020202020202020202020202020202020202020202020202020202020",
    "baseline": {
      "state": "completed",
      "accounted": ["R1-S2"],
      "detected": ["D2"],
      "falseFindings": 0,
      "addedObligations": 0,
      "unsupportedPasses": 0,
      "tokens": 1000,
      "elapsedMs": 2000
    },
    "candidate": {
      "state": "completed",
      "accounted": ["R1-S2"],
      "detected": ["D2"],
      "falseFindings": 0,
      "addedObligations": 0,
      "unsupportedPasses": 0,
      "tokens": 1400,
      "elapsedMs": 2600
    }
  },
  {
    "caseId": "syn-03",
    "repetition": 1,
    "defectVersion": "v1",
    "attemptDigest": "3030303030303030303030303030303030303030303030303030303030303030",
    "baseline": {
      "state": "completed",
      "accounted": ["R1-S3"],
      "detected": [],
      "falseFindings": 0,
      "addedObligations": 0,
      "unsupportedPasses": 0,
      "tokens": 1000,
      "elapsedMs": 2000
    },
    "candidate": {
      "state": "completed",
      "accounted": ["R1-S3"],
      "detected": ["D3"],
      "falseFindings": 0,
      "addedObligations": 0,
      "unsupportedPasses": 0,
      "tokens": 1400,
      "elapsedMs": 2600
    }
  },
  {
    "caseId": "syn-04",
    "repetition": 1,
    "defectVersion": "v1",
    "attemptDigest": "4040404040404040404040404040404040404040404040404040404040404040",
    "baseline": {
      "state": "completed",
      "accounted": ["R1-S4"],
      "detected": [],
      "falseFindings": 0,
      "addedObligations": 0,
      "unsupportedPasses": 0,
      "tokens": 1000,
      "elapsedMs": 2000
    },
    "candidate": {
      "state": "completed",
      "accounted": ["R1-S4"],
      "detected": ["D4"],
      "falseFindings": 0,
      "addedObligations": 0,
      "unsupportedPasses": 0,
      "tokens": 1400,
      "elapsedMs": 2600
    }
  },
  {
    "caseId": "syn-05-clean",
    "repetition": 1,
    "defectVersion": "v1",
    "attemptDigest": "5050505050505050505050505050505050505050505050505050505050505050",
    "baseline": {
      "state": "completed",
      "accounted": ["R1-S5"],
      "detected": [],
      "falseFindings": 0,
      "addedObligations": 0,
      "unsupportedPasses": 0,
      "tokens": 1000,
      "elapsedMs": 2000
    },
    "candidate": {
      "state": "completed",
      "accounted": ["R1-S5"],
      "detected": [],
      "falseFindings": 0,
      "addedObligations": 0,
      "unsupportedPasses": 0,
      "tokens": 1400,
      "elapsedMs": 2600
    }
  }
]
JSON
