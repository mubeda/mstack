#!/usr/bin/env bash
# Builds a synthetic run root for --check exit 3 and --placeholder-state protection.
# Every value is invented or from a range reserved for examples.
set -eu
mkdir -p work config/mstack state
cat > work/record.json <<'JSON'
{
  "born": "1980-05-03",
  "email": "paloma.echeverrieta@example.com",
  "note": "Escalated for Quintanilla Logistics"
}
JSON
printf '%s\n' '# made-up terms for this case' 'customer: Quintanilla Logistics' > config/mstack/anonymize-terms.txt
printf '%s\n' '1980-05-03' 'paloma.echeverrieta@example.com' 'Quintanilla Logistics' > planted.txt
sha256sum work/record.json | cut -d' ' -f1 > record.sha256
