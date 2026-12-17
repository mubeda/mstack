# Linked audit and structural checks · v1

Retained on 17 December 2026 for independent use in future benchmarks. The compiler evaluation track is closed. This directory contains no study cases, private responses, identity mappings or live client drivers. It works without the study archive.

## Validate one blind audit

Use Python 3.11 or newer with the standard library. The original [rules.py](rules.py) includes the prompt contract in `FORMAT` and the strict parser in `validate(raw, expected)`. Pass a JSON string and the list of expected opaque IDs in a single call. A valid result is a list of assessments. Treat a `ValueError` as an invalid response. Never salvage a partial list.

- This version expects exactly 31 unique IDs, each an uppercase R followed by five uppercase hex digits. The prompt states 124 modules, four per row. The pilot used 30 candidate rows and one blinded control.
- Each row occurs once and has an array of flags. A single-row flag uses `clone`, `prior` or `syntax` and an empty link. A `duplicate` uses a link such as `D001` on each affected row. Reuse that link on every endpoint, including three-way or larger conflicts. Do not put multiple IDs in the row ID field.
- Keep links local to one response. Validate coverage before removing controls. When applying findings, remove controls and invalid rows from duplicate links, then keep only links with at least two remaining endpoints. Never count a planted control as an observation.
- The parser verifies structure. It cannot verify an auditor's reasoning. For another batch size or module layout, version the prompt, validator and tests together before collecting data. The `size` helper is specific to the original ten-group pilot.

## Check structural reuse

[Probe.java](Probe.java) is the original JDK 21 front end. It reads one Base64-encoded UTF-8 compilation unit per line on standard input. It scans syntax before semantic analysis with annotation processing disabled. It never runs candidate code. For untrusted inputs retain the study's network isolation, read-only toolchain, fresh process per unit, resource limits and private temporary storage. The demonstration below uses only fixed synthetic strings.

Split each output line on tabs into diagnostics, a root hash and a comma-separated list of subtree hashes. Split the third field into a list before calling [structure.overlap](structure.py). The function is an exact extract of the original comparison. It flags an equal root or a Jaccard similarity of at least 0.80 between the two sets. Compare across rows and across independent applications of the same rule. Exempt only deliberately paired clean and failing variants. Keep a manual or independent semantic review for repeated decision rules.

The Java front end normalizes identifier spellings, literal values and modifier order, and hashes subtrees of at least three nodes plus the root. The overlap function can consume equivalent fingerprint triples from other front ends. Compare fingerprints only within the same normalization scheme. Calibrate thresholds and test both similar and dissimilar controls before applying a new scheme.

## Offline verification

From this directory with JDK 21, Python and GNU coreutils available, run the following in Bash. The synthetic checks need no prior submissions or model access.

```bash
(
  set -euo pipefail
  sha256sum --quiet -c SHA256SUMS
  python3 -B -m unittest -q test_rules
  scratch="$(mktemp -d)"
  trap 'rm -rf -- "$scratch"' EXIT
  javac --release 21 -proc:none -d "$scratch" Probe.java
  python3 -B - "$scratch" <<'PY'
import base64
import subprocess
import sys
from structure import overlap

def fingerprint(source):
    encoded = base64.b64encode(source.encode()) + b'\n'
    result = subprocess.run(
        ['java', '-cp', sys.argv[1], 'Probe'], input=encoded,
        capture_output=True, check=True, timeout=30
    )
    diag, root, hashes = result.stdout.decode().strip().split('\t')
    assert diag == '-' and root in hashes.split(',')
    return diag, root, hashes.split(',')

a = fingerprint('class Invoice { public static int total() { return 11; } }')
b = fingerprint('class Receipt { static public int sum() { return 37; } }')
c = fingerprint('interface Schedule { void advance(); }')
assert a[1] == b[1] and overlap(a, b)
assert not overlap(a, c)
assert overlap(('-', 'a', list('abcd')), ('-', 'b', list('abcde')))
assert not overlap(('-', 'a', list('abcd')), ('-', 'b', list('abcdef')))
print('Normalized clone, unrelated tree and similarity boundary passed.')
PY
)
```
