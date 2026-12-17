"""Pilot validation and sample-sizing instruments."""

from __future__ import annotations

from decimal import Decimal, localcontext
import json
import math
import re
from typing import Any

EXPECTED_ROW_COUNT = 31
MODULE_COUNT = 124
VALID_KINDS = frozenset({"clone", "prior", "syntax", "duplicate"})
NON_DUPLICATE_KINDS = frozenset({"clone", "prior", "syntax"})

_ROW_ID_RE = re.compile(r"\AR[0-9A-F]{5}\Z")
_DUP_LINK_RE = re.compile(r"\AD[0-9]{3}\Z")

_PILOT_TRIALS = 10
_WILSON_Z = 1.2816
_TARGET_SURVIVORS = 30
_TARGET_PROBABILITY = Decimal("0.95")
_SAMPLE_CAP = 120
_DECIMAL_PRECISION = 50

FORMAT = (
    f"Audit all {EXPECTED_ROW_COUNT} rows ({MODULE_COUNT} modules) and return "
    "strict JSON only (no prose, no markdown fences):\n"
    '{"rows":[{"id":"R12345","flags":[]}]}\n'
    "Rules:\n"
    f"- Top-level object has exact key \"rows\" with all {EXPECTED_ROW_COUNT} "
    "expected unique row IDs (R + 5 uppercase hex) once each, in any order.\n"
    "- Each row has exact keys \"id\" and \"flags\" (array of flag objects).\n"
    "- Each flag has exact shape "
    '{"kind":"clone","link":"","reason":"brief"} '
    "with \"kind\" in clone, prior, syntax, duplicate and nonblank string \"reason\".\n"
    "- Non-duplicate kinds (clone, prior, syntax) require \"link\": \"\" "
    "and appear at most once per kind per row.\n"
    "- Duplicate flags require \"link\" matching D + 3 digits (e.g. D001); "
    "each link must appear in 2+ different rows (n-way conflicts allowed), "
    "at most once per row, with no two links sharing identical endpoint row sets.\n"
    "- No extra keys, duplicate keys, unknown IDs, non-JSON numbers, or wrong types."
)


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    obj: dict[str, Any] = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f"Duplicate JSON key: {key!r}")
        obj[key] = value
    return obj


def _reject_constant(token: str) -> Any:
    raise ValueError(f"Non-JSON numeric constant: {token!r}")


def _validate_expected_ids(expected: Any) -> set[str]:
    if not isinstance(expected, list):
        raise ValueError("expected must be a list of 31 unique row IDs")
    if len(expected) != EXPECTED_ROW_COUNT:
        raise ValueError(
            f"expected must contain exactly {EXPECTED_ROW_COUNT} row IDs, "
            f"got {len(expected)}"
        )
    expected_set: set[str] = set()
    for row_id in expected:
        if not isinstance(row_id, str) or not _ROW_ID_RE.match(row_id):
            raise ValueError(f"Invalid expected row ID: {row_id!r}")
        if row_id in expected_set:
            raise ValueError(f"Duplicate ID in expected: {row_id!r}")
        expected_set.add(row_id)
    return expected_set


def validate(raw: str, expected: list[str]) -> list[dict[str, Any]]:
    """Validate an untrusted JSON audit response against the 31-row contract."""
    expected_set = _validate_expected_ids(expected)

    if not isinstance(raw, str):
        raise ValueError("raw response must be a string")

    try:
        parsed = json.loads(
            raw,
            object_pairs_hook=_reject_duplicate_keys,
            parse_constant=_reject_constant,
        )
    except (json.JSONDecodeError, RecursionError) as exc:
        raise ValueError(f"Invalid JSON: {exc}") from exc

    if not isinstance(parsed, dict):
        raise ValueError("Top-level JSON value must be an object")
    if set(parsed.keys()) != {"rows"}:
        raise ValueError("Top-level object must contain exact key 'rows'")

    rows = parsed["rows"]
    if not isinstance(rows, list):
        raise ValueError("'rows' must be a list")

    seen_ids: set[str] = set()
    link_endpoints: dict[str, set[str]] = {}

    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Each row must be an object")
        if set(row.keys()) != {"id", "flags"}:
            raise ValueError("Each row must have exact keys 'id' and 'flags'")

        row_id = row["id"]
        if not isinstance(row_id, str) or not _ROW_ID_RE.match(row_id):
            raise ValueError(f"Invalid row ID: {row_id!r}")
        if row_id not in expected_set:
            raise ValueError(f"Unknown row ID: {row_id!r}")
        if row_id in seen_ids:
            raise ValueError(f"Duplicate row ID in response: {row_id!r}")
        seen_ids.add(row_id)

        flags = row["flags"]
        if not isinstance(flags, list):
            raise ValueError(f"'flags' for row {row_id} must be a list")

        seen_nondup_kinds: set[str] = set()
        seen_dup_links: set[str] = set()

        for flag in flags:
            if not isinstance(flag, dict):
                raise ValueError(f"Each flag in row {row_id} must be an object")
            if set(flag.keys()) != {"kind", "link", "reason"}:
                raise ValueError(
                    f"Each flag in row {row_id} must have exact keys "
                    "'kind', 'link', and 'reason'"
                )

            kind = flag["kind"]
            link = flag["link"]
            reason = flag["reason"]

            if not isinstance(kind, str) or kind not in VALID_KINDS:
                raise ValueError(f"Invalid flag kind in row {row_id}: {kind!r}")
            if not isinstance(link, str):
                raise ValueError(f"Flag link in row {row_id} must be a string")
            if not isinstance(reason, str) or not reason.strip():
                raise ValueError(
                    f"Flag reason in row {row_id} must be a nonblank string"
                )

            if kind == "duplicate":
                if not _DUP_LINK_RE.match(link):
                    raise ValueError(
                        f"Invalid duplicate link in row {row_id}: {link!r}"
                    )
                if link in seen_dup_links:
                    raise ValueError(
                        f"Repeated duplicate link {link!r} in row {row_id}"
                    )
                seen_dup_links.add(link)
                link_endpoints.setdefault(link, set()).add(row_id)
            else:
                if link != "":
                    raise ValueError(
                        f"Non-duplicate flag {kind!r} in row {row_id} "
                        f"must have empty link, got {link!r}"
                    )
                if kind in seen_nondup_kinds:
                    raise ValueError(
                        f"Duplicate non-duplicate flag kind {kind!r} in row {row_id}"
                    )
                seen_nondup_kinds.add(kind)

    if seen_ids != expected_set:
        missing = sorted(expected_set - seen_ids)
        raise ValueError(f"Missing expected row IDs: {missing}")

    seen_endpoint_sets: dict[frozenset[str], str] = {}
    for link, endpoints in link_endpoints.items():
        if len(endpoints) < 2:
            raise ValueError(
                f"Duplicate link {link!r} must appear in at least 2 different rows"
            )
        endpoint_key = frozenset(endpoints)
        if endpoint_key in seen_endpoint_sets:
            other = seen_endpoint_sets[endpoint_key]
            raise ValueError(
                f"Duplicate links {other!r} and {link!r} have identical endpoints"
            )
        seen_endpoint_sets[endpoint_key] = link

    return rows


def _wilson_lower(
    survivors: int,
    trials: int = _PILOT_TRIALS,
    z: float = _WILSON_Z,
) -> float:
    if survivors == 0:
        return 0.0
    p_hat = survivors / trials
    z2 = z * z
    center = p_hat + z2 / (2.0 * trials)
    margin = z * math.sqrt((p_hat * (1.0 - p_hat) + z2 / (4.0 * trials)) / trials)
    return max(0.0, (center - margin) / (1.0 + z2 / trials))


def _binomial_survival(n: int, p: float, k: int = _TARGET_SURVIVORS) -> Decimal:
    if n < k or p <= 0.0:
        return Decimal(0)
    if p >= 1.0:
        return Decimal(1)
    with localcontext() as ctx:
        ctx.prec = _DECIMAL_PRECISION
        p_dec = Decimal(p)
        q_dec = Decimal(1) - p_dec
        lower_tail = Decimal(0)
        for i in range(k):
            lower_tail += Decimal(math.comb(n, i)) * (p_dec**i) * (q_dec ** (n - i))
        return Decimal(1) - lower_tail


def size(s: int) -> dict[str, Any]:
    """Compute exact Binomial(n, lower) sample size for 0..10 pilot survivors."""
    if isinstance(s, bool) or not isinstance(s, int):
        raise ValueError("s must be an integer in 0..10")
    if s < 0 or s > _PILOT_TRIALS:
        raise ValueError("s must be an integer in 0..10")

    lower = _wilson_lower(s)
    if s == 0:
        return {
            "survivors": 0,
            "lower": 0.0,
            "n": None,
            "probability": 0.0,
            "previous": 0.0,
            "withinCap": False,
        }

    low = _TARGET_SURVIVORS
    high = _TARGET_SURVIVORS
    while _binomial_survival(high, lower) < _TARGET_PROBABILITY:
        low = high + 1
        high *= 2

    while low < high:
        mid = (low + high) // 2
        if _binomial_survival(mid, lower) >= _TARGET_PROBABILITY:
            high = mid
        else:
            low = mid + 1

    n = low
    probability = float(_binomial_survival(n, lower))
    previous = float(_binomial_survival(n - 1, lower))

    return {
        "survivors": s,
        "lower": lower,
        "n": n,
        "probability": probability,
        "previous": previous,
        "withinCap": n <= _SAMPLE_CAP,
    }
