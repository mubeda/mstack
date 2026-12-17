#!/usr/bin/env python3
"""Offline deterministic machine custodian for Stage 18B evaluations.

Usage: python3 -B scripts/quality/machine_custody.py < request.json
No CLI args; reads one private JSON object from stdin, prints one JSON report:
  0 = measured/ready (including negative completed score trials)
  1 = valid structure, evidence withheld/invalid
  2 = malformed input (bad JSON, duplicate keys, wrong types/bool-as-int, bad IDs).

Custody boundary: `witness` and `seal` run in private custody only; no keys on
disk and no raw diagnostics/queries echoed. Private `witness` returns `faults`
(truth map) only to its authorized caller and must never be public; `seal`
reports aggregate metrics/`sealDigest` only. Local trusted coordinator supplies
external pins, provenance, role isolation, budgets, and exclusion audits.
Software checks machine criteria only (no human signoff/authority/adoption);
passing `score` allows study only."""
from __future__ import annotations

import hashlib, hmac, json, os, re, subprocess, sys, tempfile
from typing import Any

POOLS, ARMS, REPEATS = ("A", "B", "C"), ("base", "candidate"), (1, 2)
TSC_PIN_VERSION, TSC_TIMEOUT_SECONDS, MAX_FRAGMENT_LEN = "Version 7.0.2", 30.0, 2048
ID_RE = re.compile(r"[A-Za-z0-9]{1,64}")
IDENT_RE = re.compile(r"[A-Za-z_$][A-Za-z0-9_$]*")
DIAG_RE = re.compile(r"([0-9]{4}\.ts)\((\d+),(\d+)\): (error|warning|message) (TS\d+): .*")
ALIAS_HEAD_RE = re.compile(r"type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(.*)")
NORM_PUNCT_RE = re.compile(r"\s*(=>|[{}\(\)\[\],;:=|&?])\s*")
BANNED_WORDS = frozenset({
    "any", "unknown", "as", "import", "export", "declare",
    "namespace", "module", "class", "eval", "require",
})
RESERVED_PRELUDE = frozenset({"Input", "Target", "x", "y"})
TSC_BASE_CMD = (
    "tsc", "--ignoreConfig", "--strict", "--exactOptionalPropertyTypes",
    "--noEmit", "--pretty", "false", "--target", "es2022", "--lib", "es2022",
    "--types", "", "--skipLibCheck", "false",
)


class MalformedError(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason

def _strict_int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)

def _cjson(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True)

def _parse_json(raw: str) -> dict[str, Any]:
    if not raw or not raw.strip():
        raise MalformedError("empty_input")
    def no_dups(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for k, v in pairs:
            if k in out:
                raise MalformedError("duplicate_json_key")
            out[k] = v
        return out
    try:
        data = json.loads(raw, object_pairs_hook=no_dups, parse_constant=lambda _: (_ for _ in ()).throw(MalformedError("invalid_json_constant")))
    except MalformedError:
        raise
    except (ValueError, RecursionError):
        raise MalformedError("invalid_json") from None
    if not isinstance(data, dict):
        raise MalformedError("root_not_object")
    return data

def _exact_keys(obj: Any, expected: set[str], reason: str) -> dict[str, Any]:
    if not isinstance(obj, dict) or set(obj) != expected:
        raise MalformedError(reason)
    return obj

def _valid_id(v: Any, reason: str = "invalid_case_id") -> str:
    if not isinstance(v, str) or not ID_RE.fullmatch(v):
        raise MalformedError(reason)
    return v

def _valid_bool_map(raw: Any, reason: str) -> dict[str, bool]:
    if not isinstance(raw, dict) or any(not isinstance(v, bool) for v in raw.values()):
        raise MalformedError(reason)
    return {_valid_id(k, reason): v for k, v in raw.items()}

def _valid_cases(raw: Any, *, min_len: int, max_len: int) -> list[dict[str, str]]:
    if not isinstance(raw, list) or not (min_len <= len(raw) <= max_len):
        raise MalformedError("invalid_cases")
    seen, cases, fields = set(), [], ("id", "pool", "prelude", "input", "before", "after")
    for item in raw:
        c = _exact_keys(item, set(fields), "invalid_case_fields")
        cid = _valid_id(c["id"])
        if cid in seen:
            raise MalformedError("duplicate_case_id")
        seen.add(cid)
        if not isinstance(c["pool"], str) or c["pool"] not in POOLS or any(not isinstance(c[f], str) for f in fields[2:]):
            raise MalformedError("invalid_case_field_type")
        cases.append({f: c[f] for f in fields})
    cases.sort(key=lambda e: e["id"])
    return cases


def _scan_ts_chunks(text: str) -> tuple[list[tuple[str, str]], list[int], str | None]:
    """Split TS text into ('code'|'lit', chunk) pairs and depth-0 semicolon indices."""
    n, i, mode, quote, start = len(text), 0, "code", "", 0
    stack, chunks, top_semis = [], [], []
    close_map = {")": "(", "]": "["}
    while i < n:
        ch = text[i]
        if mode != "code":
            if ch == "\\":
                if i + 1 >= n:
                    return [], [], "unterminated_literal"
                i += 2
            elif (mode == "quote" and ch == quote) or (mode == "template" and ch == "`"):
                chunks.append(("lit", text[start : i + 1]))
                mode, start, i = "code", i + 1, i + 1
            elif mode == "template" and text[i : i + 2] == "${":
                chunks.append(("lit", text[start : i + 2]))
                stack.append("${")
                mode, start, i = "code", i + 2, i + 2
            else:
                i += 1
            continue
        if ch in ("'", '"', "`"):
            if i > start:
                chunks.append(("code", text[start:i]))
            mode, quote, start = ("template" if ch == "`" else "quote"), ch, i
        elif ch in ("(", "[", "{"):
            stack.append(ch)
        elif ch in (")", "]", "}"):
            if not stack:
                return [], [], "unbalanced_delimiters"
            top = stack.pop()
            if (ch in close_map and top != close_map[ch]) or (ch == "}" and top not in ("{", "${")):
                return [], [], "unbalanced_delimiters"
            if ch == "}" and top == "${":
                if i > start:
                    chunks.append(("code", text[start:i]))
                chunks.append(("lit", "}"))
                mode, start = "template", i + 1
        elif ch == ";" and not stack:
            top_semis.append(i)
        i += 1
    if mode != "code" or stack:
        return [], [], "unbalanced_delimiters"
    if n > start:
        chunks.append(("code", text[start:n]))
    return chunks, top_semis, None


def _strip_leading_generics(rest: str) -> str | None:
    chunks, _, err = _scan_ts_chunks(rest)
    if err is not None:
        return None
    angle = depth = pos = 0
    for kind, chunk in chunks:
        if kind == "code":
            j = 0
            while j < len(chunk):
                c = chunk[j]
                if c in "([{":
                    depth += 1
                elif c in ")]}":
                    depth -= 1
                elif depth == 0:
                    if chunk[j : j + 2] == "=>":
                        j += 2
                        continue
                    angle += (c == "<") - (c == ">")
                    if angle == 0 and c == ">":
                        return rest[pos + j + 1 :].lstrip()
                j += 1
        pos += len(chunk)
    return None

def _validate_ts_fragment(text: str, *, is_prelude: bool) -> str | None:
    if len(text) > MAX_FRAGMENT_LEN:
        return "fragment_too_long"
    if any(ord(ch) < 0x20 or ord(ch) > 0x7E for ch in text):
        return "non_printable_or_newline"
    if any(tok in text for tok in ("@", "//", "/*", "*/")):
        return "disallowed_comment_or_directive"
    chunks, top_semis, err = _scan_ts_chunks(text)
    if err is not None:
        return err
    for kind, chunk in chunks:
        if kind == "code":
            for ident in IDENT_RE.findall(chunk):
                if ident in BANNED_WORDS:
                    return "disallowed_token"
                if is_prelude and ident in RESERVED_PRELUDE:
                    return "reserved_prelude_identifier"
    if not is_prelude:
        return "empty_type" if not text.strip() else ("statement_injection" if top_semis else None)
    if not text.strip():
        return None
    if not top_semis or text[top_semis[-1] + 1 :].strip():
        return "invalid_prelude_statement"
    start = 0
    for pos in top_semis:
        m = ALIAS_HEAD_RE.fullmatch(text[start:pos].strip())
        if not m:
            return "invalid_prelude_statement"
        rest = _strip_leading_generics(m.group(2)) if m.group(2).startswith("<") else m.group(2)
        if rest is None:
            return "invalid_prelude_generics"
        if not rest.startswith("=") or rest.startswith(("==", "=>")) or not rest[1:].strip():
            return "invalid_prelude_statement"
        start = pos + 1
    return None

def _normalize_ts_fragment(text: str) -> str:
    chunks, _, err = _scan_ts_chunks(text)
    if err is not None:
        return " ".join(text.split())
    return "".join(c if k == "lit" else NORM_PUNCT_RE.sub(r"\1", " ".join(c.split())) for k, c in chunks).strip()

def _exec_tsc(args: list[str], cwd: str) -> tuple[subprocess.CompletedProcess[str] | None, str | None]:
    try:
        return subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=TSC_TIMEOUT_SECONDS, check=False), None
    except subprocess.TimeoutExpired:
        return None, "checker_timeout"
    except OSError:
        return None, "checker_unavailable"

def _parse_tsc_output(proc: subprocess.CompletedProcess[str], expected: set[str]) -> tuple[dict[str, list[tuple[str, int, str]]] | None, str | None]:
    if proc.stderr.strip():
        return None, "checker_stderr"
    if proc.returncode not in (0, 1, 2):
        return None, "checker_crash"
    diags: dict[str, list[tuple[str, int, str]]] = {f: [] for f in expected}
    total, seen = 0, False
    for line in proc.stdout.splitlines():
        if not line:
            continue
        if line[0].isspace():
            if not seen:
                return None, "checker_parser_mismatch"
            continue
        m = DIAG_RE.fullmatch(line)
        if not m or m.group(1) not in diags:
            return None, "checker_parser_mismatch"
        diags[m.group(1)].append((m.group(5), int(m.group(2)), m.group(4)))
        seen, total = True, total + 1
    if (proc.returncode == 0) != (total == 0):
        return None, "checker_parser_mismatch"
    for fname in diags:
        diags[fname].sort()
    return diags, None


def _run_tsc_pair(cases: list[dict[str, str]], cwd: str) -> tuple[dict[str, tuple[list[tuple[str, int, str]], list[tuple[str, int, str]]]] | None, str | None]:
    names, mapping = [], []
    try:
        for idx, c in enumerate(cases):
            b_name, a_name = f"{2 * idx:04d}.ts", f"{2 * idx + 1:04d}.ts"
            for fname, target in ((b_name, c["before"]), (a_name, c["after"])):
                with open(os.path.join(cwd, fname), "w", encoding="ascii", newline="\n") as fh:
                    fh.write(f"export {{}};\n{c['prelude']}\ntype Input = {c['input']};\ntype Target = {target};\ndeclare const x: Input;\nconst y: Target = x;\n")
            names.extend([b_name, a_name])
            mapping.append((c["id"], b_name, a_name))
    except OSError:
        return None, "checker_unavailable"
    expected, runs = set(names), []
    for order in (names, list(reversed(names))):
        proc, err = _exec_tsc([*TSC_BASE_CMD, *order], cwd)
        if err or proc is None:
            return None, err or "checker_unavailable"
        parsed, perr = _parse_tsc_output(proc, expected)
        if perr or parsed is None:
            return None, perr or "checker_parser_mismatch"
        runs.append(parsed)
    if any(runs[0][f] != runs[1][f] for f in names):
        return None, "checker_disagreement"
    return {cid: (runs[0][b], runs[0][a]) for cid, b, a in mapping}, None

def _run_witness_core(cases: list[dict[str, str]], *, recheck_valid: bool) -> tuple[dict[str, bool], dict[str, str], str | None]:
    invalid, valid_cases = {}, []
    for c in cases:
        err = _validate_ts_fragment(c["prelude"], is_prelude=True)
        for field in ("input", "before", "after"):
            err = err or _validate_ts_fragment(c[field], is_prelude=False)
        (invalid.__setitem__(c["id"], err) if err else valid_cases.append(c))
    try:
        with tempfile.TemporaryDirectory(prefix="custody_") as tmpdir:
            ver, ver_err = _exec_tsc(["tsc", "--version"], tmpdir)
            if ver_err or ver is None:
                return {}, invalid, ver_err or "checker_unavailable"
            if ver.returncode != 0 or ver.stderr.strip() or ver.stdout.strip() != TSC_PIN_VERSION:
                return {}, invalid, "checker_version_mismatch"
            if not valid_cases:
                return {}, invalid, "invalid_cases"
            remaining, faults = list(valid_cases), {}
            for _ in range(2):
                with tempfile.TemporaryDirectory(prefix="custody_run_", dir=tmpdir) as rundir:
                    per_case, batch_err = _run_tsc_pair(remaining, rundir)
                if batch_err or per_case is None:
                    return {}, invalid, batch_err or "checker_error"
                faults, newly_invalid = {}, []
                for c in remaining:
                    cid, (b_diags, a_diags) = c["id"], per_case[c["id"]]
                    if b_diags:
                        invalid[cid] = "baseline_error"
                        newly_invalid.append(cid)
                    elif not a_diags:
                        faults[cid] = False
                    elif all(line == 6 and sev == "error" for _, line, sev in a_diags):
                        faults[cid] = True
                    else:
                        invalid[cid] = "off_line_diagnostic"
                        newly_invalid.append(cid)
                if not newly_invalid or not recheck_valid:
                    return faults, invalid, ("invalid_cases" if invalid else None)
                bad = set(newly_invalid)
                remaining = [c for c in remaining if c["id"] not in bad]
                if not remaining:
                    return {}, invalid, "invalid_cases"
            return faults, invalid, ("invalid_cases" if invalid else None)
    except OSError:
        return {}, invalid, "checker_unavailable"

def _compute_kappa(ids: list[str], l0: dict[str, bool], l1: dict[str, bool]) -> tuple[float | None, bool]:
    a = sum(1 for cid in ids if l0[cid] and l1[cid])
    b = sum(1 for cid in ids if l0[cid] and not l1[cid])
    c = sum(1 for cid in ids if not l0[cid] and l1[cid])
    n = len(ids)
    d = n - a - b - c
    pe_num = (a + b) * (a + c) + (c + d) * (b + d)
    den = n * n - pe_num
    return (None, False) if den == 0 else (round((n * (a + d) - pe_num) / den, 6), 5 * (n * (a + d) - pe_num) >= 3 * den)

def _evaluate_seal(req: Any) -> tuple[int, dict[str, Any], dict[str, bool] | None, dict[str, list[str]] | None]:
    obj = _exact_keys(req, {"op", "cases", "labels", "resolutions", "audits"}, "invalid_seal_fields")
    if obj["op"] != "seal":
        raise MalformedError("invalid_seal_op")
    cases = _valid_cases(obj["cases"], min_len=0, max_len=180)
    raw_labels, raw_audits = obj["labels"], obj["audits"]
    if not isinstance(raw_labels, list) or len(raw_labels) != 2:
        raise MalformedError("invalid_labels_structure")
    labels = [_valid_bool_map(x, "invalid_label_entry") for x in raw_labels]
    resolutions = _valid_bool_map(obj["resolutions"], "invalid_resolution_entry")
    if not isinstance(raw_audits, list) or len(raw_audits) != 2 or any(not isinstance(a, list) for a in raw_audits):
        raise MalformedError("invalid_audits_structure")
    audits = [[_valid_id(x, "invalid_audit_id") for x in arr] for arr in raw_audits]

    reasons: set[str] = set()
    by_pool = {p: [c["id"] for c in cases if c["pool"] == p] for p in POOLS}
    all_ids = {c["id"] for c in cases}
    if len(cases) != 90 or any(len(by_pool[p]) != 30 for p in POOLS):
        reasons.add("invalid_pool_counts")
    if audits[0] or audits[1]:
        reasons.add("audit_flagged")
    if set(labels[0]) != all_ids or set(labels[1]) != all_ids:
        reasons.add("incomplete_or_extra_labels")
    if len({tuple(_normalize_ts_fragment(c[f]) for f in ("prelude", "input", "before", "after")) for c in cases}) != len(cases):
        reasons.add("duplicate_task")
    faults, invalid, batch_err = (_run_witness_core(cases, recheck_valid=False) if cases else ({}, {}, None))
    if batch_err or invalid:
        reasons.add(batch_err or "witness_invalid")
    pool_summary: dict[str, dict[str, Any]] = {}
    if cases and not invalid and not batch_err and not ({"invalid_pool_counts", "incomplete_or_extra_labels"} & reasons):
        disagreed = {cid for cid in all_ids if labels[0][cid] != faults[cid] or labels[1][cid] != faults[cid]}
        if set(resolutions) != disagreed or any(resolutions[cid] != faults[cid] for cid in disagreed):
            reasons.add("resolution_mismatch")
        for p in POOLS:
            pids = by_pool[p]
            n_fault = sum(1 for cid in pids if faults[cid])
            if n_fault != 15:
                reasons.add("imbalanced_pool")
            kappa, ok_k = _compute_kappa(pids, labels[0], labels[1])
            if kappa is None:
                reasons.add("kappa_undefined")
            elif not ok_k:
                reasons.add("kappa_below_threshold")
            pool_summary[p] = {"total": len(pids), "fault": n_fault, "clean": len(pids) - n_fault, "kappa": kappa, "resolved": sum(1 for cid in pids if cid in disagreed)}
    if reasons:
        return 1, {"status": "withheld", "reasons": sorted(reasons)}, None, None
    payload = {
        "schema": "machine-custody-seal-v1", "cases": cases,
        "labels": sorted([dict(sorted(lbl.items())) for lbl in labels], key=_cjson),
        "resolutions": dict(sorted(resolutions.items())),
        "audits": sorted([sorted(a) for a in audits], key=_cjson),
    }
    digest = hashlib.sha256(_cjson(payload).encode("utf-8")).hexdigest()
    return 0, {"status": "ready", "sealDigest": digest, "caseCount": 90, "pools": pool_summary}, faults, by_pool


def _handle_score(req: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    _exact_keys(req, {"op", "seal", "sealDigest", "observations"}, "invalid_score_fields")
    pin, raw_obs = req["sealDigest"], req["observations"]
    if not isinstance(pin, str) or not pin or not isinstance(raw_obs, list):
        raise MalformedError("invalid_score_params")
    parsed_obs: list[dict[str, Any]] = []
    for item in raw_obs:
        o = _exact_keys(item, {"pool", "arm", "repeat", "tokens", "answers"}, "invalid_observation_fields")
        if not isinstance(o["pool"], str) or o["pool"] not in POOLS or not isinstance(o["arm"], str) or o["arm"] not in ARMS:
            raise MalformedError("invalid_observation_cell")
        if not _strict_int(o["repeat"]) or o["repeat"] not in REPEATS or not _strict_int(o["tokens"]):
            raise MalformedError("invalid_observation_numbers")
        parsed_obs.append({**o, "answers": _valid_bool_map(o["answers"], "invalid_observation_answers")})

    seal_rc, seal_rep, faults, by_pool = _evaluate_seal(req["seal"])
    if seal_rc != 0 or faults is None or by_pool is None:
        return 1, {"status": "withheld", "reasons": ["seal_withheld"], "sealReasons": seal_rep.get("reasons", [])}
    seal_digest = seal_rep["sealDigest"]
    if not hmac.compare_digest(seal_digest, pin):
        return 1, {"status": "withheld", "reasons": ["seal_digest_mismatch"]}

    withheld: set[str] = set()
    cells: dict[tuple[str, str, int], dict[str, Any]] = {}
    for o in parsed_obs:
        if o["tokens"] <= 0:
            withheld.add("non_positive_tokens")
        if set(o["answers"]) != set(by_pool[o["pool"]]):
            withheld.add("incomplete_or_extra_answers")
        key = (o["pool"], o["arm"], o["repeat"])
        if key in cells:
            withheld.add("duplicate_cell")
        cells[key] = o
    if set(cells) != {(p, a, r) for p in POOLS for a in ARMS for r in REPEATS}:
        withheld.add("missing_cells")
    if withheld:
        return 1, {"status": "withheld", "reasons": sorted(withheld)}
    parity: dict[str, dict[str, dict[str, Any]]] = {p: {} for p in POOLS}
    parity_ok = True
    for p in POOLS:
        for r in REPEATS:
            bt, ct = cells[(p, "base", r)]["tokens"], cells[(p, "candidate", r)]["tokens"]
            ok = 9 * bt <= 10 * ct <= 11 * bt
            parity_ok = parity_ok and ok
            parity[p][str(r)] = {"baseTokens": bt, "candidateTokens": ct, "ratio": round(ct / bt, 6), "withinBand": ok}
    if not parity_ok:
        return 1, {"status": "withheld", "reasons": ["token_parity_failed"], "tokenParity": parity}
    cells_out: dict[str, dict[str, dict[str, Any]]] = {p: {a: {} for a in ARMS} for p in POOLS}
    comp_out, stab_out, neg = {p: {} for p in POOLS}, {p: {} for p in POOLS}, set()
    for p in POOLS:
        pids = by_pool[p]
        for a in ARMS:
            for r in REPEATS:
                ans = cells[(p, a, r)]["answers"]
                tp = sum(1 for cid in pids if faults[cid] and ans[cid])
                alerts = sum(1 for cid in pids if not faults[cid] and ans[cid])
                if alerts > 0:
                    neg.add("clean_alert")
                cells_out[p][a][str(r)] = {"tp": tp, "cleanAlerts": alerts, "tokens": cells[(p, a, r)]["tokens"]}
            unstable = sorted(cid for cid in pids if cells[(p, a, 1)]["answers"][cid] != cells[(p, a, 2)]["answers"][cid])
            if unstable:
                neg.add("repeat_instability")
            stab_out[p][a] = {"stable": not unstable, "unstableIds": unstable}
        for r in REPEATS:
            b_ans, c_ans = cells[(p, "base", r)]["answers"], cells[(p, "candidate", r)]["answers"]
            lost = sorted(cid for cid in pids if faults[cid] and b_ans[cid] and not c_ans[cid])
            gained = sorted(cid for cid in pids if faults[cid] and not b_ans[cid] and c_ans[cid])
            net = len(gained) - len(lost)
            if lost:
                neg.add("lost_fault")
            if net < 2:
                neg.add("insufficient_net_gain")
            comp_out[p][str(r)] = {"gained": gained, "lost": lost, "net": net, "tokenParity": parity[p][str(r)]}
    return 0, {
        "status": "measured", "passed": not neg, "decision": "allow_study_only" if not neg else "negative",
        "reasons": sorted(neg), "sealDigest": seal_digest,
        "cells": cells_out, "comparisons": comp_out, "stability": stab_out,
    }


def handle_request(req: Any) -> tuple[int, dict[str, Any]]:
    if not isinstance(req, dict) or not isinstance(req.get("op"), str):
        raise MalformedError("missing_or_invalid_op")
    op = req["op"]
    if op == "witness":
        _exact_keys(req, {"op", "cases"}, "invalid_witness_fields")
        cases = _valid_cases(req["cases"], min_len=1, max_len=90)
        faults, invalid, err = _run_witness_core(cases, recheck_valid=True)
        if err is None and not invalid:
            return 0, {"status": "measured", "faults": dict(sorted(faults.items()))}
        return 1, {"status": "withheld", "reason": err or "invalid_cases", "faults": dict(sorted(faults.items())), "invalid": dict(sorted(invalid.items()))}
    if op == "seal":
        rc, rep, _, _ = _evaluate_seal(req)
        return rc, rep
    if op == "score":
        return _handle_score(req)
    raise MalformedError("unknown_op")

def main(argv: list[str] | None = None) -> int:
    try:
        if sys.argv[1:] if argv is None else argv:
            raise MalformedError("cli_arguments_not_allowed")
        rc, report = handle_request(_parse_json(sys.stdin.read()))
    except MalformedError as exc:
        rc, report = 2, {"status": "malformed", "reason": exc.reason}
    except Exception:
        rc, report = 2, {"status": "malformed", "reason": "unexpected_input_error"}
    sys.stdout.write(_cjson(report) + "\n")
    return rc

if __name__ == "__main__":
    raise SystemExit(main())
