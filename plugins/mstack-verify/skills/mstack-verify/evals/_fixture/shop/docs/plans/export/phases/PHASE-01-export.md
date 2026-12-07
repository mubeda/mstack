# Phase 1: Export

- Goal: The export prints the orders with a header row and its checks pass.
- Round: 1
- Depends on: none
- Owns: `export.py`, `test_export.py`, `checks/`
- Must not touch: none
- Checkpoint: `python3 -m unittest test_export.py` exits 0.

## Tasks

### Task 1.1: Tests for the export

- Satisfies: R1
- Depends on: none
- Files: create `test_export.py`
- Tier: standard
- TDD: red-green
- Done when: `python3 -m unittest test_export.py` exits 0

### Task 1.2: Header row

- Satisfies: R1
- Depends on: 1.1
- Files: modify `export.py`
- Tier: standard
- TDD: red-green
- Done when: `python3 export.py` prints `id,name,total` as its first line

### Task 1.3: Totals check

- Satisfies: R1
- Depends on: 1.2
- Files: create `checks/controlled.sh`
- Tier: cheap
- TDD: exempt (a check script)
- Done when: `sh checks/controlled.sh` exits 0
