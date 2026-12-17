#!/usr/bin/env python3
"""Tests for scripts/quality/machine_custody.py (Stage 18B offline custodian)."""

from __future__ import annotations

import copy
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]
CUSTODY_SCRIPT = REPO_ROOT / "scripts" / "quality" / "machine_custody.py"
QUALITY_DIR = REPO_ROOT / "scripts" / "quality"


def run_cli(payload: str | dict, args: list[str] | None = None) -> tuple[int, dict, str]:
    """Invoke machine_custody.py via stdin with no shell and parse its JSON stdout."""
    raw = payload if isinstance(payload, str) else json.dumps(payload)
    cmd = [sys.executable, "-B", str(CUSTODY_SCRIPT), *(args or [])]
    proc = subprocess.run(
        cmd,
        input=raw,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert "Traceback" not in proc.stderr, f"Unexpected traceback in stderr: {proc.stderr}"
    assert "Traceback" not in proc.stdout, f"Unexpected traceback in stdout: {proc.stdout}"
    data = json.loads(proc.stdout)
    return proc.returncode, data, proc.stdout


def make_synthetic_cases() -> tuple[list[dict], dict[str, bool]]:
    """Build 90 short unique synthetic TypeScript cases: 30 per pool, 15 fault / 15 clean."""
    cases: list[dict] = []
    expected_faults: dict[str, bool] = {}
    for pool in ("A", "B", "C"):
        for idx in range(30):
            cid = f"{pool}{idx:02d}"
            is_fault = idx < 15
            field = f"p{pool}{idx}"
            cases.append(
                {
                    "id": cid,
                    "pool": pool,
                    "prelude": "",
                    "input": f"{{ {field}: {idx} }}",
                    "before": f"{{ {field}: number }}",
                    "after": f"{{ {field}: string }}" if is_fault else f"{{ {field}: number }}",
                }
            )
            expected_faults[cid] = is_fault
    return cases, expected_faults


def make_synthetic_seal(
    cases: list[dict] | None = None,
    expected_faults: dict[str, bool] | None = None,
) -> tuple[dict, dict[str, bool]]:
    """Build a valid 90-case seal payload with 1 disagreement per pool (kappa > 0.85)."""
    if cases is None or expected_faults is None:
        cases, expected_faults = make_synthetic_cases()
    label0 = dict(expected_faults)
    label1 = dict(expected_faults)
    resolutions: dict[str, bool] = {}
    # Flip 1 fault in label0 and 1 clean in label1 per pool => 28/30 agreement, kappa ~0.867
    for pool in ("A", "B", "C"):
        c0 = f"{pool}00"
        c1 = f"{pool}15"
        label0[c0] = not expected_faults[c0]
        label1[c1] = not expected_faults[c1]
        resolutions[c0] = expected_faults[c0]
        resolutions[c1] = expected_faults[c1]
    req = {
        "op": "seal",
        "cases": cases,
        "labels": [label0, label1],
        "resolutions": resolutions,
        "audits": [[], []],
    }
    return req, expected_faults


def make_observations(
    cases: list[dict],
    base_tp_by_pool: dict[str, int] | None = None,
    cand_tp_by_pool: dict[str, int] | None = None,
    base_tokens: int = 1000,
    cand_tokens: int = 1000,
) -> list[dict]:
    """Build 12 valid observation cells with controllable TP counts per pool."""
    base_tp = base_tp_by_pool or {"A": 8, "B": 8, "C": 8}
    cand_tp = cand_tp_by_pool or {"A": 10, "B": 10, "C": 10}
    by_pool: dict[str, list[str]] = {"A": [], "B": [], "C": []}
    for c in cases:
        by_pool[c["pool"]].append(c["id"])
    for p in by_pool:
        by_pool[p].sort()

    observations: list[dict] = []
    for pool in ("A", "B", "C"):
        ids = by_pool[pool]
        # ids[0:15] are faults, ids[15:30] are clean
        for repeat in (1, 2):
            base_ans = {cid: (i < base_tp[pool]) for i, cid in enumerate(ids)}
            cand_ans = {cid: (i < cand_tp[pool]) for i, cid in enumerate(ids)}
            observations.append(
                {
                    "pool": pool,
                    "arm": "base",
                    "repeat": repeat,
                    "tokens": base_tokens,
                    "answers": base_ans,
                }
            )
            observations.append(
                {
                    "pool": pool,
                    "arm": "candidate",
                    "repeat": repeat,
                    "tokens": cand_tokens,
                    "answers": cand_ans,
                }
            )
    return observations


class TestMachineCustody(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.base_cases, cls.base_faults = make_synthetic_cases()
        cls.base_seal, _ = make_synthetic_seal(
            copy.deepcopy(cls.base_cases), dict(cls.base_faults)
        )
        cls.base_seal_digest: str | None = None
        if CUSTODY_SCRIPT.exists():
            rc, data, _ = run_cli(cls.base_seal)
            if rc == 0 and data.get("status") == "ready":
                cls.base_seal_digest = data["sealDigest"]

    # --- 1. Malformed inputs (exit 2, no tracebacks) ---

    def test_malformed_cli_args_and_json(self) -> None:
        rc, data, _ = run_cli({"op": "witness", "cases": []}, args=["--extra"])
        self.assertEqual(rc, 2)
        self.assertEqual(data["status"], "malformed")

        for raw in (
            "",
            "{not json",
            "[]",
            '{"op":"witness","op":"witness","cases":[]}',
            '{"op":"witness","cases":[{"id":"A1","id":"A1","pool":"A","prelude":"","input":"1","before":"1","after":"1"}]}',
            '{"op":"witness","cases":[],"extra":1}',
            '{"op":"unknown"}',
            '{"op":"witness","cases":[{"id":"A1","pool":"A","prelude":"","input":NaN,"before":"1","after":"1"}]}',
        ):
            rc, data, _ = run_cli(raw)
            self.assertEqual(rc, 2, f"Expected exit 2 for {raw}")
            self.assertEqual(data["status"], "malformed")

    def test_malformed_bool_as_number_and_bad_ids(self) -> None:
        # Bool as repeat and bool as tokens must be rejected as exit 2
        obs = make_observations(self.base_cases)
        bad_repeat = copy.deepcopy(obs)
        bad_repeat[0]["repeat"] = True  # bool is subclass of int in Python
        rc, data, _ = run_cli(
            {
                "op": "score",
                "seal": self.base_seal,
                "sealDigest": self.base_seal_digest or ("0" * 64),
                "observations": bad_repeat,
            }
        )
        self.assertEqual(rc, 2)
        self.assertEqual(data["status"], "malformed")

        bad_tokens = copy.deepcopy(obs)
        bad_tokens[0]["tokens"] = True
        rc, data, _ = run_cli(
            {
                "op": "score",
                "seal": self.base_seal,
                "sealDigest": self.base_seal_digest or ("0" * 64),
                "observations": bad_tokens,
            }
        )
        self.assertEqual(rc, 2)
        self.assertEqual(data["status"], "malformed")

        # Invalid non-alphanumeric ID and duplicate case ID
        rc, data, _ = run_cli(
            {
                "op": "witness",
                "cases": [
                    {
                        "id": "M-001",
                        "pool": "A",
                        "prelude": "",
                        "input": "1",
                        "before": "number",
                        "after": "string",
                    }
                ],
            }
        )
        self.assertEqual(rc, 2)
        self.assertEqual(data["status"], "malformed")

        rc, data, _ = run_cli(
            {
                "op": "witness",
                "cases": [
                    {"id": "M1", "pool": "A", "prelude": "", "input": "1", "before": "number", "after": "number"},
                    {"id": "M1", "pool": "A", "prelude": "", "input": "2", "before": "number", "after": "number"},
                ],
            }
        )
        self.assertEqual(rc, 2)
        self.assertEqual(data["status"], "malformed")

        # Trailing newline in IDs must be rejected everywhere (case, label, resolution, audit, answer)
        rc, data, _ = run_cli(
            {
                "op": "witness",
                "cases": [
                    {"id": "A0\n", "pool": "A", "prelude": "", "input": "1", "before": "number", "after": "string"},
                ],
            }
        )
        self.assertEqual(rc, 2)
        self.assertEqual(data["status"], "malformed")

        bad_audit = copy.deepcopy(self.base_seal)
        bad_audit["audits"] = [["A00\n"], []]
        rc, data, _ = run_cli(bad_audit)
        self.assertEqual(rc, 2)
        self.assertEqual(data["status"], "malformed")

        bad_label = copy.deepcopy(self.base_seal)
        bad_label["labels"][0]["A00\n"] = True
        rc, data, _ = run_cli(bad_label)
        self.assertEqual(rc, 2)
        self.assertEqual(data["status"], "malformed")

        bad_ans = copy.deepcopy(obs)
        bad_ans[0]["answers"]["A00\n"] = True
        rc, data, _ = run_cli(
            {
                "op": "score",
                "seal": self.base_seal,
                "sealDigest": self.base_seal_digest or ("0" * 64),
                "observations": bad_ans,
            }
        )
        self.assertEqual(rc, 2)
        self.assertEqual(data["status"], "malformed")

    # --- 2. Witness (real tsc 7.0.2, safety, isolation, order parity) ---

    def test_witness_valid_rich_types_and_order_parity(self) -> None:
        cases = [
            {
                "id": "M001",
                "pool": "A",
                "prelude": "type Tag = `id-${number}`; type Box<T> = { readonly v: T; n?: -1 };",
                "input": "{ v: `id-${1}`; n: -1; fn: (a: number) => string }",
                "before": "Box<Tag>",
                "after": "{ -readonly [K in keyof Box<Tag>]-?: string }",
            },
            {
                "id": "m001",  # case-sensitive ID distinct from M001
                "pool": "B",
                "prelude": "",
                "input": '{ kind: "any"; x: number; y: string }',
                "before": '{ kind: "any"; x: number; y: string }',
                "after": '{ kind: "any" | "class"; x: number; y: string }',
            },
            {
                "id": "M003",
                "pool": "C",
                "prelude": "type Opt = { a?: number };",
                "input": "{ a: undefined }",
                "before": "{ a?: number | undefined }",
                "after": "Opt",  # exactOptionalPropertyTypes makes this a fault!
            },
        ]
        tmp_before = set(os.listdir(tempfile.gettempdir()))
        rc1, d1, out1 = run_cli({"op": "witness", "cases": cases})
        rc2, d2, out2 = run_cli({"op": "witness", "cases": list(reversed(cases))})
        tmp_after = set(os.listdir(tempfile.gettempdir()))

        self.assertEqual(rc1, 0)
        self.assertEqual(rc2, 0)
        self.assertEqual(out1, out2)
        self.assertEqual(d1["status"], "measured")
        self.assertEqual(d1["faults"], {"M001": True, "M003": True, "m001": False})
        # Ensure no raw queries or diagnostics leaked
        self.assertNotIn("TS2322", out1)
        self.assertNotIn("exactOptionalPropertyTypes", out1)
        self.assertNotIn("Box", out1)
        # Ensure no temp directories left behind
        leftovers = [n for n in (tmp_after - tmp_before) if n.startswith("custody_")]
        self.assertEqual(leftovers, [])

    def test_witness_isolation_invalid_cases_and_triage_remaining(self) -> None:
        cases = [
            # Valid fault
            {"id": "V1", "pool": "A", "prelude": "", "input": "{ a: 1 }", "before": "{ a: number }", "after": "{ a: string }"},
            # Valid clean
            {"id": "V2", "pool": "A", "prelude": "", "input": "{ a: 1 }", "before": "{ a: number }", "after": "{ a: number }"},
            # Banned word 'any'
            {"id": "B1", "pool": "A", "prelude": "", "input": "any", "before": "number", "after": "string"},
            # Statement injection in input
            {"id": "B2", "pool": "A", "prelude": "", "input": "number; const z = 1", "before": "number", "after": "string"},
            # Reserved identifier Input in prelude
            {"id": "B3", "pool": "A", "prelude": "type Input = string;", "input": "number", "before": "number", "after": "string"},
            # Directive / comment / @ / newline
            {"id": "B4", "pool": "A", "prelude": "/// <reference types='node' />", "input": "1", "before": "number", "after": "string"},
            {"id": "B5", "pool": "A", "prelude": "", "input": "1\nconst evil = 1", "before": "number", "after": "string"},
            {"id": "B6", "pool": "A", "prelude": "type A = number; const bad = 1;", "input": "A", "before": "number", "after": "string"},
            # Baseline fails to compile
            {"id": "B7", "pool": "A", "prelude": "", "input": "{ a: 1 }", "before": "{ a: string }", "after": "{ a: string }"},
            # Off-line syntax error in after (tests TS 7.0.2 syntax-error suppression does not corrupt V1!)
            {"id": "B8", "pool": "A", "prelude": "", "input": "{ a: 1 }", "before": "{ a: number }", "after": "{ a: }"},
        ]
        rc, data, out = run_cli({"op": "witness", "cases": cases})
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        # Valid cases MUST still be accurately triaged (V1 MUST be True despite B8 syntax error!)
        self.assertEqual(data["faults"], {"V1": True, "V2": False})
        for bad_id in ("B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8"):
            self.assertIn(bad_id, data["invalid"], f"Expected {bad_id} in invalid")
            self.assertNotIn(bad_id, data["faults"])
        # No raw user strings or raw TS diagnostics echoed
        self.assertNotIn("evil", out)
        self.assertNotIn("TS1110", out)
        self.assertNotIn("TS2322", out)
        self.assertNotIn("reference", out)

    def test_witness_checker_failures_withhold(self) -> None:
        sys.path.insert(0, str(QUALITY_DIR))
        try:
            import machine_custody as mc
        finally:
            sys.path.pop(0)

        sample = {
            "op": "witness",
            "cases": [
                {"id": "M1", "pool": "A", "prelude": "", "input": "{ a: 1 }", "before": "{ a: number }", "after": "{ a: string }"}
            ],
        }
        # 1. Version mismatch
        fake_ver = subprocess.CompletedProcess(["tsc", "--version"], 0, "Version 5.9.0\n", "")
        with mock.patch("subprocess.run", return_value=fake_ver):
            rc, data = mc.handle_request(sample)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertEqual(data["reason"], "checker_version_mismatch")

        # 2. Forward vs reversed disagreement
        ver_ok = subprocess.CompletedProcess(["tsc", "--version"], 0, "Version 7.0.2\n", "")
        p_fwd = subprocess.CompletedProcess(
            ["tsc"], 1, "0001.ts(6,7): error TS2322: Type mismatch.\n", ""
        )
        p_rev = subprocess.CompletedProcess(["tsc"], 0, "", "")
        with mock.patch("subprocess.run", side_effect=[ver_ok, p_fwd, p_rev]):
            rc, data = mc.handle_request(sample)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertEqual(data["reason"], "checker_disagreement")

        # 3. Timeout
        with mock.patch(
            "subprocess.run",
            side_effect=[ver_ok, subprocess.TimeoutExpired(["tsc"], 30)],
        ):
            rc, data = mc.handle_request(sample)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertEqual(data["reason"], "checker_timeout")

        # 4. Parser mismatch (unparsed global error)
        p_bad = subprocess.CompletedProcess(["tsc"], 1, "error TS5023: Unknown option.\n", "")
        with mock.patch("subprocess.run", side_effect=[ver_ok, p_bad, p_bad]):
            rc, data = mc.handle_request(sample)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertEqual(data["reason"], "checker_parser_mismatch")

        # 5. Non-executable tsc (PermissionError) must withhold via main() (exit 1, not 2)
        import io
        buf = io.StringIO()
        with (
            mock.patch("sys.stdin", io.StringIO(json.dumps(sample))),
            mock.patch("sys.stdout", buf),
            mock.patch("subprocess.run", side_effect=[ver_ok, PermissionError("non-executable tsc")]),
        ):
            rc = mc.main([])
        data = json.loads(buf.getvalue())
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertEqual(data["reason"], "checker_unavailable")

        # 6. Temp file write OSError (e.g. ENOSPC) must withhold (exit 1, not 2)
        with (
            mock.patch("subprocess.run", return_value=ver_ok),
            mock.patch("builtins.open", side_effect=OSError("disk full")),
        ):
            rc, data = mc.handle_request(sample)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertEqual(data["reason"], "checker_unavailable")

        # 7. Temp directory creation OSError must withhold (exit 1, not 2)
        with mock.patch("tempfile.TemporaryDirectory", side_effect=OSError("unwritable temp")):
            rc, data = mc.handle_request(sample)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertEqual(data["reason"], "checker_unavailable")

    # --- 3. Seal (real tsc 7.0.2, kappa, audits, duplicates, order invariance) ---

    def test_seal_ready_and_order_invariance(self) -> None:
        rc1, d1, out1 = run_cli(self.base_seal)
        self.assertEqual(rc1, 0)
        self.assertEqual(d1["status"], "ready")
        self.assertRegex(d1["sealDigest"], r"^[0-9a-f]{64}$")
        self.assertEqual(d1["caseCount"], 90)
        self.assertNotIn("faults", d1)
        self.assertNotIn("pA0", out1)  # No source text echoed

        # Reorder cases, swap rater roles in labels, reorder dict keys
        reordered = copy.deepcopy(self.base_seal)
        reordered["cases"] = list(reversed(reordered["cases"]))
        reordered["labels"] = [
            dict(reversed(list(reordered["labels"][1].items()))),
            dict(reversed(list(reordered["labels"][0].items()))),
        ]
        reordered["resolutions"] = dict(reversed(list(reordered["resolutions"].items())))
        rc2, d2, out2 = run_cli(reordered)
        self.assertEqual(rc2, 0)
        self.assertEqual(d1["sealDigest"], d2["sealDigest"])
        self.assertEqual(out1, out2)

    def test_seal_withholds_on_kappa_audit_duplicate_and_resolutions(self) -> None:
        # 1. Low kappa (< 0.6) in pool A: flip 7 labels in label0 => 23/30 agreement, kappa ~0.533
        low_kappa = copy.deepcopy(self.base_seal)
        for i in range(7):
            cid = f"A{i:02d}"
            low_kappa["labels"][0][cid] = not self.base_faults[cid]
            low_kappa["resolutions"][cid] = self.base_faults[cid]
        rc, data, _ = run_cli(low_kappa)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertIn("kappa_below_threshold", data["reasons"])
        self.assertNotIn("sealDigest", data)

        # 2. Undefined kappa (both raters all True in pool B => p_e == 1.0)
        undef_kappa = copy.deepcopy(self.base_seal)
        for i in range(30):
            cid = f"B{i:02d}"
            undef_kappa["labels"][0][cid] = True
            undef_kappa["labels"][1][cid] = True
            if not self.base_faults[cid]:
                undef_kappa["resolutions"][cid] = False
            else:
                undef_kappa["resolutions"].pop(cid, None)
        rc, data, _ = run_cli(undef_kappa)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertIn("kappa_undefined", data["reasons"])

        # 3. Audit flag present
        audited = copy.deepcopy(self.base_seal)
        audited["audits"] = [[], ["A00"]]
        rc, data, _ = run_cli(audited)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertIn("audit_flagged", data["reasons"])

        # 4. Duplicate normalized task (whitespace-only difference)
        dup_task = copy.deepcopy(self.base_seal)
        dup_task["cases"][1]["input"] = "  {  pA0 :  0 }  "
        dup_task["cases"][1]["before"] = "{pA0:number}"
        dup_task["cases"][1]["after"] = "{ pA0:  string }"
        rc, data, _ = run_cli(dup_task)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertIn("duplicate_task", data["reasons"])

        # 5. Extra resolution on a case where both labels agree with witness
        extra_res = copy.deepcopy(self.base_seal)
        extra_res["resolutions"]["A05"] = True
        rc, data, _ = run_cli(extra_res)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertIn("resolution_mismatch", data["reasons"])

        # 6. Incomplete labels (missing one ID)
        missing_lbl = copy.deepcopy(self.base_seal)
        del missing_lbl["labels"][0]["C29"]
        rc, data, _ = run_cli(missing_lbl)
        self.assertEqual(rc, 1)
        self.assertEqual(data["status"], "withheld")
        self.assertIn("incomplete_or_extra_labels", data["reasons"])

        # 7. Distinct literal whitespace & case are NOT duplicates (seal stays ready!)
        distinct_lit = copy.deepcopy(self.base_seal)
        distinct_lit["cases"][0]["input"] = '{ k: "a  b" }'
        distinct_lit["cases"][0]["before"] = '{ k: string }'
        distinct_lit["cases"][0]["after"] = '{ k: number }'
        distinct_lit["cases"][1]["input"] = '{ k: "a b" }'
        distinct_lit["cases"][1]["before"] = '{ k: string }'
        distinct_lit["cases"][1]["after"] = '{ k: number }'
        distinct_lit["cases"][2]["input"] = '{ k: "A b" }'
        distinct_lit["cases"][2]["before"] = '{ k: string }'
        distinct_lit["cases"][2]["after"] = '{ k: number }'
        rc, data, _ = run_cli(distinct_lit)
        self.assertEqual(rc, 0)
        self.assertEqual(data["status"], "ready")

    # --- 4. Score (positive, negative, thresholds, withheld, order invariance) ---

    def test_score_positive_inclusive_token_bounds_and_order_invariance(self) -> None:
        self.assertIsNotNone(self.base_seal_digest)
        obs = make_observations(self.base_cases, base_tokens=100, cand_tokens=110)
        # Set pool B repeat 2 to lower inclusive boundary 90
        for item in obs:
            if item["pool"] == "B" and item["arm"] == "candidate" and item["repeat"] == 2:
                item["tokens"] = 90
        req = {
            "op": "score",
            "seal": self.base_seal,
            "sealDigest": self.base_seal_digest,
            "observations": obs,
        }
        rc1, d1, out1 = run_cli(req)
        self.assertEqual(rc1, 0)
        self.assertEqual(d1["status"], "measured")
        self.assertTrue(d1["passed"])
        self.assertEqual(d1["decision"], "allow_study_only")
        self.assertEqual(d1["reasons"], [])
        self.assertEqual(d1["cells"]["A"]["base"]["1"]["tp"], 8)
        self.assertEqual(d1["cells"]["A"]["candidate"]["1"]["tp"], 10)
        self.assertEqual(d1["cells"]["A"]["candidate"]["1"]["cleanAlerts"], 0)
        self.assertEqual(d1["comparisons"]["A"]["1"]["gained"], ["A08", "A09"])
        self.assertEqual(d1["comparisons"]["A"]["1"]["lost"], [])
        self.assertEqual(d1["comparisons"]["A"]["1"]["net"], 2)
        self.assertTrue(d1["comparisons"]["B"]["2"]["tokenParity"]["withinBand"])
        self.assertNotIn("pA0", out1)

        # Reorder observations, cases, labels, and answer keys -> exact identical output
        reordered = copy.deepcopy(req)
        reordered["observations"] = list(reversed(reordered["observations"]))
        for item in reordered["observations"]:
            item["answers"] = dict(reversed(list(item["answers"].items())))
        reordered["seal"]["cases"] = list(reversed(reordered["seal"]["cases"]))
        reordered["seal"]["labels"] = [
            reordered["seal"]["labels"][1],
            reordered["seal"]["labels"][0],
        ]
        rc2, _, out2 = run_cli(reordered)
        self.assertEqual(rc2, 0)
        self.assertEqual(out1, out2)

    def test_score_negative_cases_still_exit_zero(self) -> None:
        self.assertIsNotNone(self.base_seal_digest)

        # 1. Negative even with large aggregate gain (+5, +5, +1 => +11 total, but C net < 2)
        obs_agg = make_observations(
            self.base_cases,
            base_tp_by_pool={"A": 5, "B": 5, "C": 5},
            cand_tp_by_pool={"A": 10, "B": 10, "C": 6},
        )
        rc, d, _ = run_cli(
            {
                "op": "score",
                "seal": self.base_seal,
                "sealDigest": self.base_seal_digest,
                "observations": obs_agg,
            }
        )
        self.assertEqual(rc, 0)
        self.assertEqual(d["status"], "measured")
        self.assertFalse(d["passed"])
        self.assertEqual(d["decision"], "negative")
        self.assertIn("insufficient_net_gain", d["reasons"])

        # 2. Clean alert in candidate arm OR base arm -> negative
        for bad_arm in ("candidate", "base"):
            obs_alert = make_observations(self.base_cases)
            for item in obs_alert:
                if item["pool"] == "A" and item["arm"] == bad_arm:
                    item["answers"]["A15"] = True  # A15 is clean
            rc, d, _ = run_cli(
                {
                    "op": "score",
                    "seal": self.base_seal,
                    "sealDigest": self.base_seal_digest,
                    "observations": obs_alert,
                }
            )
            self.assertEqual(rc, 0)
            self.assertFalse(d["passed"])
            self.assertIn("clean_alert", d["reasons"])
            self.assertEqual(d["cells"]["A"][bad_arm]["1"]["cleanAlerts"], 1)

        # 3. Critical lost fault even when net >= 2 (gain 3, lose 1 => net +2, still negative!)
        obs_lost = make_observations(
            self.base_cases,
            base_tp_by_pool={"A": 8, "B": 8, "C": 8},
            cand_tp_by_pool={"A": 11, "B": 10, "C": 10},
        )
        for item in obs_lost:
            if item["pool"] == "A" and item["arm"] == "candidate":
                item["answers"]["A00"] = False  # lost a fault detected by base!
        rc, d, _ = run_cli(
            {
                "op": "score",
                "seal": self.base_seal,
                "sealDigest": self.base_seal_digest,
                "observations": obs_lost,
            }
        )
        self.assertEqual(rc, 0)
        self.assertFalse(d["passed"])
        self.assertIn("lost_fault", d["reasons"])
        self.assertEqual(d["comparisons"]["A"]["1"]["lost"], ["A00"])
        self.assertEqual(d["comparisons"]["A"]["1"]["gained"], ["A08", "A09", "A10"])
        self.assertEqual(d["comparisons"]["A"]["1"]["net"], 2)

        # 4. Repeat instability in base arm OR candidate arm -> negative
        for bad_arm in ("base", "candidate"):
            obs_instab = make_observations(self.base_cases)
            for item in obs_instab:
                if item["pool"] == "C" and item["arm"] == bad_arm and item["repeat"] == 2:
                    item["answers"]["C00"] = False  # differs from repeat 1
            rc, d, _ = run_cli(
                {
                    "op": "score",
                    "seal": self.base_seal,
                    "sealDigest": self.base_seal_digest,
                    "observations": obs_instab,
                }
            )
            self.assertEqual(rc, 0)
            self.assertFalse(d["passed"])
            self.assertIn("repeat_instability", d["reasons"])
            self.assertFalse(d["stability"]["C"][bad_arm]["stable"])
            self.assertEqual(d["stability"]["C"][bad_arm]["unstableIds"], ["C00"])

    def test_score_withholds_on_pin_parity_and_missing_data(self) -> None:
        self.assertIsNotNone(self.base_seal_digest)

        # 1. External pin mismatch -> exit 1
        obs = make_observations(self.base_cases)
        rc, d, _ = run_cli(
            {
                "op": "score",
                "seal": self.base_seal,
                "sealDigest": "0" * 64,
                "observations": obs,
            }
        )
        self.assertEqual(rc, 1)
        self.assertEqual(d["status"], "withheld")
        self.assertIn("seal_digest_mismatch", d["reasons"])

        # 2. Token parity outside +-10% in ONE pool/repeat (no pooling across pools!)
        obs_parity = make_observations(self.base_cases, base_tokens=100, cand_tokens=100)
        for item in obs_parity:
            if item["pool"] == "A" and item["arm"] == "candidate" and item["repeat"] == 1:
                item["tokens"] = 111
            if item["pool"] == "B" and item["arm"] == "candidate" and item["repeat"] == 1:
                item["tokens"] = 89  # averages to 100 across A+B, must STILL withhold!
        rc, d, _ = run_cli(
            {
                "op": "score",
                "seal": self.base_seal,
                "sealDigest": self.base_seal_digest,
                "observations": obs_parity,
            }
        )
        self.assertEqual(rc, 1)
        self.assertEqual(d["status"], "withheld")
        self.assertIn("token_parity_failed", d["reasons"])

        # 3. Interrupted run: missing cell (only 11 observations) -> exit 1
        obs_missing_cell = make_observations(self.base_cases)[:-1]
        rc, d, _ = run_cli(
            {
                "op": "score",
                "seal": self.base_seal,
                "sealDigest": self.base_seal_digest,
                "observations": obs_missing_cell,
            }
        )
        self.assertEqual(rc, 1)
        self.assertEqual(d["status"], "withheld")
        self.assertIn("missing_cells", d["reasons"])

        # 4. Missing single answer (do not treat missing as False/zero!) -> exit 1
        obs_missing_ans = make_observations(self.base_cases)
        del obs_missing_ans[0]["answers"]["A29"]
        rc, d, _ = run_cli(
            {
                "op": "score",
                "seal": self.base_seal,
                "sealDigest": self.base_seal_digest,
                "observations": obs_missing_ans,
            }
        )
        self.assertEqual(rc, 1)
        self.assertEqual(d["status"], "withheld")
        self.assertIn("incomplete_or_extra_answers", d["reasons"])

        # 5. Duplicate cell with invalid tokens/answers: order must not alter reasons
        obs_dup = make_observations(self.base_cases)
        obs_dup.append({"pool": "A", "arm": "base", "repeat": 1, "tokens": 0, "answers": {}})
        expected_reasons = ["duplicate_cell", "incomplete_or_extra_answers", "non_positive_tokens"]
        rc_fwd, d_fwd, out_fwd = run_cli(
            {
                "op": "score",
                "seal": self.base_seal,
                "sealDigest": self.base_seal_digest,
                "observations": obs_dup,
            }
        )
        rc_rev, d_rev, out_rev = run_cli(
            {
                "op": "score",
                "seal": self.base_seal,
                "sealDigest": self.base_seal_digest,
                "observations": list(reversed(obs_dup)),
            }
        )
        self.assertEqual(rc_fwd, 1)
        self.assertEqual(rc_rev, 1)
        self.assertEqual(d_fwd["reasons"], expected_reasons)
        self.assertEqual(d_rev["reasons"], expected_reasons)
        self.assertEqual(out_fwd, out_rev)

        # 6. Score withholds when the re-evaluated seal itself is withheld
        bad_seal = copy.deepcopy(self.base_seal)
        bad_seal["audits"] = [["A00"], []]
        rc, d, _ = run_cli(
            {
                "op": "score",
                "seal": bad_seal,
                "sealDigest": self.base_seal_digest,
                "observations": obs,
            }
        )
        self.assertEqual(rc, 1)
        self.assertEqual(d["status"], "withheld")
        self.assertEqual(d["reasons"], ["seal_withheld"])
        self.assertIn("audit_flagged", d["sealReasons"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
