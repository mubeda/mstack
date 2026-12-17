"""Unit tests for rules.py pilot instruments."""

from __future__ import annotations

from decimal import Decimal, localcontext
import json
import math
import unittest

import rules


def _make_expected() -> list[str]:
    """Return 31 synthetic unique opaque row IDs (30 rows + 1 blinded control)."""
    return [f"R{i:05X}" for i in range(0xA0000, 0xA0000 + 31)]


def _make_payload(
    expected: list[str],
    flags_by_id: dict[str, list[dict[str, object]]] | None = None,
    *,
    order: list[str] | None = None,
) -> str:
    flags_map = flags_by_id or {}
    ids = expected if order is None else order
    rows = [{"id": row_id, "flags": flags_map.get(row_id, [])} for row_id in ids]
    return json.dumps({"rows": rows})


def _exact_upper_tail_binomial(n: int, p: float, k: int = 30) -> float:
    """Independent direct upper-tail Binomial(n, p) sum Pr[X >= k]."""
    if n < k or p <= 0.0:
        return 0.0
    with localcontext() as ctx:
        ctx.prec = 50
        p_dec = Decimal(p)
        q_dec = Decimal(1) - p_dec
        total = Decimal(0)
        for i in range(k, n + 1):
            total += Decimal(math.comb(n, i)) * (p_dec**i) * (q_dec ** (n - i))
        return float(total)


class TestFormatConstant(unittest.TestCase):
    def test_format_defines_contract_counts_and_json_only(self) -> None:
        self.assertIsInstance(rules.FORMAT, str)
        self.assertTrue(rules.FORMAT.strip())
        for token in (
            "31",
            "124",
            "JSON only",
            "rows",
            "R12345",
            "clone",
            "prior",
            "syntax",
            "duplicate",
            "D001",
            "reason",
            "link",
        ):
            self.assertIn(token, rules.FORMAT)


class TestValidateSuccess(unittest.TestCase):
    def setUp(self) -> None:
        self.expected = _make_expected()
        self.control_id = self.expected[-1]

    def test_clean_audit_arbitrary_order_including_control_row(self) -> None:
        shuffled = list(reversed(self.expected))
        raw = _make_payload(self.expected, order=shuffled)
        decoded = rules.validate(raw, self.expected)
        self.assertIsInstance(decoded, list)
        self.assertEqual(len(decoded), 31)
        self.assertEqual([row["id"] for row in decoded], shuffled)
        self.assertIn(self.control_id, {row["id"] for row in decoded})

    def test_all_kinds_and_blinded_control_flagged(self) -> None:
        r0, r1, r2 = self.expected[0], self.expected[1], self.expected[2]
        flags = {
            r0: [
                {"kind": "clone", "link": "", "reason": "copied scaffold"},
                {"kind": "prior", "link": "", "reason": "matches prior baseline"},
                {"kind": "syntax", "link": "", "reason": "unclosed bracket"},
                {"kind": "duplicate", "link": "D000", "reason": "same helper body"},
            ],
            r1: [
                {"kind": "duplicate", "link": "D000", "reason": "same helper body"},
            ],
            self.control_id: [
                {"kind": "clone", "link": "", "reason": "blinded control defect"},
                {"kind": "duplicate", "link": "D999", "reason": "control pair match"},
            ],
            r2: [
                {"kind": "duplicate", "link": "D999", "reason": "matches control pair"},
            ],
        }
        decoded = rules.validate(_make_payload(self.expected, flags), self.expected)
        by_id = {row["id"]: row["flags"] for row in decoded}
        self.assertEqual(len(by_id[r0]), 4)
        self.assertEqual(len(by_id[self.control_id]), 2)

    def test_good_3_way_and_4_way_conflicts_with_overlap(self) -> None:
        r0, r1, r2, r3, r4, r5 = self.expected[:6]
        flags = {
            # 3-way conflict D001 across {r0, r1, r2}
            # 4-way conflict D002 across {r2, r3, r4, r5} (overlaps at r2)
            # 2-way conflict D003 across {r0, r1} (proper subset of D001, distinct endpoints)
            r0: [
                {"kind": "duplicate", "link": "D001", "reason": "triplicate module A"},
                {"kind": "duplicate", "link": "D003", "reason": "pair duplicate module B"},
            ],
            r1: [
                {"kind": "duplicate", "link": "D001", "reason": "triplicate module A"},
                {"kind": "duplicate", "link": "D003", "reason": "pair duplicate module B"},
            ],
            r2: [
                {"kind": "duplicate", "link": "D001", "reason": "triplicate module A"},
                {"kind": "duplicate", "link": "D002", "reason": "4-way shared module C"},
            ],
            r3: [
                {"kind": "duplicate", "link": "D002", "reason": "4-way shared module C"},
            ],
            r4: [
                {"kind": "duplicate", "link": "D002", "reason": "4-way shared module C"},
                {"kind": "prior", "link": "", "reason": "reuses prior sample"},
            ],
            r5: [
                {"kind": "duplicate", "link": "D002", "reason": "4-way shared module C"},
            ],
        }
        decoded = rules.validate(_make_payload(self.expected, flags), self.expected)
        self.assertEqual(len(decoded), 31)
        by_id = {row["id"]: row["flags"] for row in decoded}
        self.assertEqual({f["link"] for f in by_id[r2]}, {"D001", "D002"})


class TestValidateMalformed(unittest.TestCase):
    def setUp(self) -> None:
        self.expected = _make_expected()

    def test_multi_id_duplicate_row_id_same_length(self) -> None:
        # 31 rows, but r0 appears twice and r30 (control) is dropped
        ids = self.expected[:-1] + [self.expected[0]]
        raw = _make_payload(self.expected, order=ids)
        with self.assertRaises(ValueError):
            rules.validate(raw, self.expected)

    def test_multi_id_duplicate_row_id_extra_row(self) -> None:
        ids = self.expected + [self.expected[0]]
        raw = _make_payload(self.expected, order=ids)
        with self.assertRaises(ValueError):
            rules.validate(raw, self.expected)

    def test_multi_id_packed_in_row_id_field(self) -> None:
        ids = [f"{self.expected[0]},{self.expected[1]}"] + self.expected[1:]
        raw = _make_payload(self.expected, order=ids)
        with self.assertRaises(ValueError):
            rules.validate(raw, self.expected)

    def test_multi_id_packed_in_duplicate_link(self) -> None:
        r0, r1 = self.expected[0], self.expected[1]
        flags = {
            r0: [{"kind": "duplicate", "link": "D001,D002", "reason": "multi link"}],
            r1: [{"kind": "duplicate", "link": "D001,D002", "reason": "multi link"}],
        }
        with self.assertRaises(ValueError):
            rules.validate(_make_payload(self.expected, flags), self.expected)

    def test_multi_id_repeated_link_same_row(self) -> None:
        r0, r1 = self.expected[0], self.expected[1]
        flags = {
            r0: [
                {"kind": "duplicate", "link": "D001", "reason": "first mention"},
                {"kind": "duplicate", "link": "D001", "reason": "second mention"},
            ],
            r1: [{"kind": "duplicate", "link": "D001", "reason": "other row"}],
        }
        with self.assertRaises(ValueError):
            rules.validate(_make_payload(self.expected, flags), self.expected)

    def test_multi_id_identical_endpoint_sets(self) -> None:
        r0, r1, r2 = self.expected[:3]
        flags = {
            r0: [
                {"kind": "duplicate", "link": "D001", "reason": "group 1"},
                {"kind": "duplicate", "link": "D002", "reason": "redundant group 2"},
            ],
            r1: [
                {"kind": "duplicate", "link": "D001", "reason": "group 1"},
                {"kind": "duplicate", "link": "D002", "reason": "redundant group 2"},
            ],
            r2: [
                {"kind": "duplicate", "link": "D001", "reason": "group 1"},
                {"kind": "duplicate", "link": "D002", "reason": "redundant group 2"},
            ],
        }
        with self.assertRaises(ValueError):
            rules.validate(_make_payload(self.expected, flags), self.expected)

    def test_singleton_duplicate_link(self) -> None:
        r0 = self.expected[0]
        flags = {
            r0: [{"kind": "duplicate", "link": "D001", "reason": "no peer row"}],
        }
        with self.assertRaises(ValueError):
            rules.validate(_make_payload(self.expected, flags), self.expected)

    def test_singleton_repeated_in_single_row(self) -> None:
        r0 = self.expected[0]
        flags = {
            r0: [
                {"kind": "duplicate", "link": "D001", "reason": "self duplicate 1"},
                {"kind": "duplicate", "link": "D001", "reason": "self duplicate 2"},
            ],
        }
        with self.assertRaises(ValueError):
            rules.validate(_make_payload(self.expected, flags), self.expected)

    def test_contradictory_coverage_missing_control_row(self) -> None:
        raw = _make_payload(self.expected, order=self.expected[:-1])
        with self.assertRaises(ValueError):
            rules.validate(raw, self.expected)

    def test_contradictory_coverage_unknown_id_substituted(self) -> None:
        ids = self.expected[:-1] + ["RFFFFF"]
        raw = _make_payload(self.expected, order=ids)
        with self.assertRaises(ValueError):
            rules.validate(raw, self.expected)

    def test_contradictory_coverage_extra_unknown_row(self) -> None:
        ids = self.expected + ["RFFFFF"]
        raw = _make_payload(self.expected, order=ids)
        with self.assertRaises(ValueError):
            rules.validate(raw, self.expected)

    def test_contradictory_duplicate_non_duplicate_kind_in_row(self) -> None:
        for kind in ("clone", "prior", "syntax"):
            with self.subTest(kind=kind):
                flags = {
                    self.expected[0]: [
                        {"kind": kind, "link": "", "reason": "first"},
                        {"kind": kind, "link": "", "reason": "second"},
                    ]
                }
                with self.assertRaises(ValueError):
                    rules.validate(_make_payload(self.expected, flags), self.expected)

    def test_contradictory_non_duplicate_with_link(self) -> None:
        flags = {
            self.expected[0]: [
                {"kind": "clone", "link": "D001", "reason": "non-dup with link"}
            ]
        }
        with self.assertRaises(ValueError):
            rules.validate(_make_payload(self.expected, flags), self.expected)

    def test_contradictory_duplicate_with_bad_links(self) -> None:
        r0, r1 = self.expected[0], self.expected[1]
        bad_links = ["", "D01", "D0001", "d001", "D00A", "X001", "D001\n", "D\u0660\u0661\u0662"]
        for bad_link in bad_links:
            with self.subTest(bad_link=bad_link):
                flags = {
                    r0: [{"kind": "duplicate", "link": bad_link, "reason": "match"}],
                    r1: [{"kind": "duplicate", "link": bad_link, "reason": "match"}],
                }
                with self.assertRaises(ValueError):
                    rules.validate(_make_payload(self.expected, flags), self.expected)

    def test_strict_json_duplicate_keys(self) -> None:
        valid_rows = json.dumps([{"id": rid, "flags": []} for rid in self.expected])
        # Top-level duplicate key
        raw_top = f'{{"rows": {valid_rows}, "rows": {valid_rows}}}'
        with self.assertRaises(ValueError):
            rules.validate(raw_top, self.expected)

        # Row-level duplicate key
        rest = ",".join(
            json.dumps({"id": rid, "flags": []}) for rid in self.expected[1:]
        )
        raw_row = (
            f'{{"rows":[{{"id":"{self.expected[0]}","id":"{self.expected[0]}","flags":[]}},{rest}]}}'
        )
        with self.assertRaises(ValueError):
            rules.validate(raw_row, self.expected)

        # Flag-level duplicate key
        raw_flag = (
            f'{{"rows":[{{"id":"{self.expected[0]}","flags":['
            '{"kind":"clone","kind":"prior","link":"","reason":"dup key"}'
            f"]}},{rest}]}}"
        )
        with self.assertRaises(ValueError):
            rules.validate(raw_flag, self.expected)

    def test_non_json_numbers_rejected(self) -> None:
        rest = ",".join(
            json.dumps({"id": rid, "flags": []}) for rid in self.expected[1:]
        )
        for token in ("NaN", "Infinity", "-Infinity"):
            with self.subTest(token=token):
                raw = (
                    f'{{"rows":[{{"id":"{self.expected[0]}","flags":['
                    f'{{"kind":"clone","link":"","reason":{token}}}'
                    f"]}},{rest}]}}"
                )
                with self.assertRaises(ValueError):
                    rules.validate(raw, self.expected)

    def test_extra_keys_and_missing_keys_rejected(self) -> None:
        base_rows = [{"id": rid, "flags": []} for rid in self.expected]
        # Top-level extra key
        with self.assertRaises(ValueError):
            rules.validate(
                json.dumps({"rows": base_rows, "meta": "extra"}), self.expected
            )
        # Missing top-level key
        with self.assertRaises(ValueError):
            rules.validate(json.dumps({}), self.expected)
        # Row extra key
        bad_rows = [{"id": self.expected[0], "flags": [], "extra": True}] + base_rows[1:]
        with self.assertRaises(ValueError):
            rules.validate(json.dumps({"rows": bad_rows}), self.expected)
        # Row missing flags
        bad_rows_missing = [{"id": self.expected[0]}] + base_rows[1:]
        with self.assertRaises(ValueError):
            rules.validate(json.dumps({"rows": bad_rows_missing}), self.expected)
        # Flag extra key
        flags_extra = {
            self.expected[0]: [
                {"kind": "clone", "link": "", "reason": "ok", "extra": 1}
            ]
        }
        with self.assertRaises(ValueError):
            rules.validate(_make_payload(self.expected, flags_extra), self.expected)
        # Flag missing link
        flags_missing = {
            self.expected[0]: [{"kind": "clone", "reason": "missing link"}]
        }
        with self.assertRaises(ValueError):
            rules.validate(_make_payload(self.expected, flags_missing), self.expected)

    def test_wrong_types_blank_reason_unknown_kind_and_fences(self) -> None:
        # Non-string raw
        with self.assertRaises(ValueError):
            rules.validate(b"{}", self.expected)  # type: ignore[arg-type]
        # Fenced JSON (caller must have already stripped fence)
        fenced = "```json\n" + _make_payload(self.expected) + "\n```"
        with self.assertRaises(ValueError):
            rules.validate(fenced, self.expected)
        # Top-level list
        with self.assertRaises(ValueError):
            rules.validate("[]", self.expected)
        # Blank reasons
        for blank in ("", "   ", "\t\n"):
            flags = {self.expected[0]: [{"kind": "syntax", "link": "", "reason": blank}]}
            with self.assertRaises(ValueError):
                rules.validate(_make_payload(self.expected, flags), self.expected)
        # Wrong reason type
        flags_num = {self.expected[0]: [{"kind": "syntax", "link": "", "reason": 123}]}
        with self.assertRaises(ValueError):
            rules.validate(_make_payload(self.expected, flags_num), self.expected)
        # Unknown kind
        flags_kind = {self.expected[0]: [{"kind": "other", "link": "", "reason": "bad"}]}
        with self.assertRaises(ValueError):
            rules.validate(_make_payload(self.expected, flags_kind), self.expected)
        # Lowercase hex or trailing newline in row ID
        for bad_id in ("Ra0000", "R0000A\n"):
            with self.assertRaises(ValueError):
                rules.validate(
                    _make_payload(self.expected, order=[bad_id] + self.expected[1:]),
                    self.expected,
                )

    def test_invalid_expected_argument(self) -> None:
        raw = _make_payload(self.expected)
        with self.assertRaises(ValueError):
            rules.validate(raw, self.expected[:-1])  # only 30 IDs
        with self.assertRaises(ValueError):
            rules.validate(raw, self.expected + ["RFFFFF"])  # 32 IDs
        with self.assertRaises(ValueError):
            rules.validate(raw, self.expected[:-1] + [self.expected[0]])  # duplicate
        with self.assertRaises(ValueError):
            rules.validate(raw, self.expected[:-1] + ["Ra0000"])  # lowercase hex
        with self.assertRaises(ValueError):
            rules.validate(raw, tuple(self.expected))  # type: ignore[arg-type]


class TestSize(unittest.TestCase):
    EXPECTED_KEYS = {"survivors", "lower", "n", "probability", "previous", "withinCap"}
    EXPECTED_N = {
        0: None,
        1: 1295,
        2: 454,
        3: 252,
        4: 167,
        5: 121,
        6: 93,
        7: 74,
        8: 60,
        9: 49,
        10: 39,
    }

    def test_all_eleven_cases(self) -> None:
        results = [rules.size(s) for s in range(11)]

        # s = 0
        r0 = results[0]
        self.assertEqual(set(r0.keys()), self.EXPECTED_KEYS)
        self.assertIs(type(r0["survivors"]), int)
        self.assertEqual(r0["survivors"], 0)
        self.assertIsInstance(r0["lower"], float)
        self.assertEqual(r0["lower"], 0.0)
        self.assertIsNone(r0["n"])
        self.assertIsInstance(r0["probability"], float)
        self.assertEqual(r0["probability"], 0.0)
        self.assertIsInstance(r0["previous"], float)
        self.assertEqual(r0["previous"], 0.0)
        self.assertIs(r0["withinCap"], False)

        # s = 1..10
        z = 1.2816
        m = 10
        for s in range(1, 11):
            with self.subTest(survivors=s):
                res = results[s]
                self.assertEqual(set(res.keys()), self.EXPECTED_KEYS)
                self.assertIs(type(res["survivors"]), int)
                self.assertEqual(res["survivors"], s)
                self.assertIsInstance(res["lower"], float)
                self.assertIs(type(res["n"]), int)
                self.assertIsInstance(res["probability"], float)
                self.assertIsInstance(res["previous"], float)
                self.assertIs(type(res["withinCap"]), bool)

                p_hat = s / m
                expected_lower = (
                    p_hat
                    + (z * z) / (2 * m)
                    - z * math.sqrt(p_hat * (1 - p_hat) / m + (z * z) / (4 * m * m))
                ) / (1 + (z * z) / m)
                self.assertAlmostEqual(res["lower"], expected_lower, places=15)

                n = res["n"]
                self.assertEqual(n, self.EXPECTED_N[s])
                self.assertGreaterEqual(res["probability"], 0.95)
                self.assertLess(res["previous"], 0.95)
                self.assertEqual(res["withinCap"], n <= 120)

                # Independently verify exact Binomial(n, lower) upper tail Pr[X >= 30]
                direct_prob = _exact_upper_tail_binomial(n, res["lower"], 30)
                direct_prev = _exact_upper_tail_binomial(n - 1, res["lower"], 30)
                self.assertAlmostEqual(res["probability"], direct_prob, places=14)
                self.assertAlmostEqual(res["previous"], direct_prev, places=14)

        # Boundary around cap = 120: s=5 gives n=121 (False), s=6 gives n=93 (True)
        self.assertFalse(results[5]["withinCap"])
        self.assertTrue(results[6]["withinCap"])

        # Monotonicity across 0..10
        for s in range(10):
            self.assertLess(results[s]["lower"], results[s + 1]["lower"])
        for s in range(1, 10):
            self.assertGreater(results[s]["n"], results[s + 1]["n"])

    def test_invalid_survivor_counts(self) -> None:
        for bad in (-1, 11, True, False, 5.0, "5", None):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    rules.size(bad)  # type: ignore[arg-type]


if __name__ == "__main__":
    unittest.main()
