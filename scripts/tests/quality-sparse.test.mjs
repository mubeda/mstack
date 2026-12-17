import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CANDIDATE_MODULE_PATH,
  DEFAULT_PANEL_PATH,
  assessStudy,
  confirmedSparseId,
  executePass,
  hashFile,
  loadAndValidatePanel,
  runSparseStudy,
} from '../quality/sparse.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.resolve(HERE, '../quality/sparse.mjs');

// Frozen SHA-256 of scripts/quality/sparse-panel.json computed before first grading.
const PINNED_PANEL_DIGEST = '9cf5eb5c3923649feaf63a2bb3e9eadf993f6b743fb5aa573ee1e31a0736f490';
// Frozen SHA-256 of unmodified plugins/mstack-learn/tests/fixtures/sparse-experiment.mjs.
const PINNED_CANDIDATE_DIGEST = '55155bc580fdf3fdb8c944faf497ac37712f6e2b77cef5fd27ec8f698829237d';

const VERIFIED_META = Object.freeze({
  lessonsCount: 10,
  deterministic: true,
  storeUnchanged: true,
  panelVerified: true,
  candidateVerified: true,
  eligibleForAdvancement: true,
});

function makeRow(overrides = {}) {
  const id = overrides.id ?? 'Q01';
  const cls = overrides.class ?? 'positive';
  const expected = overrides.expected ?? (cls === 'positive' ? ['11b00000000000000000000000000001'] : []);
  const baselineReturned = overrides.baselineReturned ?? [];
  const candidateReturned = overrides.candidateReturned ?? expected;
  const cliLimit = overrides.cliLimit ?? 3;
  return {
    id,
    class: cls,
    category: overrides.category ?? 'synthetic',
    request: overrides.request ?? `Synthetic request for ${id}`,
    caller: overrides.caller ?? 'build',
    size: overrides.size ?? 'standard',
    cliLimit,
    terms: overrides.terms ?? ['alpha', 'beta', `term${id.toLowerCase()}`],
    expected,
    baseline: {
      reason: baselineReturned.length ? 'selected' : 'no-match',
      returned: baselineReturned,
      missing: expected.filter((x) => !baselineReturned.includes(x)),
      irrelevant: baselineReturned.filter((x) => !expected.includes(x)),
      falsePositive: cls !== 'positive' && baselineReturned.length > 0,
    },
    candidate: {
      reason: candidateReturned.length ? 'selected' : 'no-match',
      returned: candidateReturned,
      missing: expected.filter((x) => !candidateReturned.includes(x)),
      irrelevant: candidateReturned.filter((x) => !expected.includes(x)),
      recovered: candidateReturned.filter((x) => expected.includes(x) && !baselineReturned.includes(x)),
      lost: baselineReturned.filter((x) => expected.includes(x) && !candidateReturned.includes(x)),
      newErrors: candidateReturned.filter((x) => !expected.includes(x) && !baselineReturned.includes(x)),
      falsePositive: cls !== 'positive' && candidateReturned.length > 0,
      proposal: overrides.proposal ?? null,
      confirmed: overrides.confirmed ?? false,
      extraReads: overrides.extraReads ?? 0,
      inventoryScanned: overrides.inventoryScanned ?? baselineReturned.length === 0,
    },
  };
}

function makeMinimumCleanRows() {
  const rows = [];
  for (let i = 1; i <= 8; i += 1) {
    const lessonId = `11b000000000000000000000000000${i.toString(16).padStart(2, '0')}`;
    const baselineReturned = i <= 2 ? [lessonId] : [];
    const candidateReturned = i <= 6 ? [lessonId] : [];
    rows.push(
      makeRow({
        id: `P0${i}`,
        class: 'positive',
        terms: ['alpha', `pos${i}`, 'zeta'],
        expected: [lessonId],
        baselineReturned,
        candidateReturned,
        extraReads: i >= 3 && i <= 6 ? 1 : 0,
        confirmed: i >= 3 && i <= 6,
      }),
    );
  }
  for (let i = 1; i <= 8; i += 1) {
    rows.push(
      makeRow({
        id: `A0${i}`,
        class: 'ambiguous',
        terms: ['alpha', `amb${i}`, 'zeta'],
        expected: [],
        baselineReturned: [],
        candidateReturned: [],
      }),
    );
  }
  for (let i = 1; i <= 8; i += 1) {
    rows.push(
      makeRow({
        id: `U0${i}`,
        class: 'unrelated',
        terms: ['alpha', `unr${i}`, 'zeta'],
        expected: [],
        baselineReturned: [],
        candidateReturned: [],
      }),
    );
  }
  return rows;
}

function makeSyntheticExternalPanel({ zeroRecovery = false } = {}) {
  const components = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];
  const compounds = [
    ['rate', 'limit'],
    ['sync', 'epoch'],
    ['pool', 'depth'],
    ['ring', 'width'],
    ['slot', 'index'],
    ['node', 'lease'],
    ['pipe', 'frame'],
    ['heap', 'quota'],
  ];
  const lessons = components.map((comp, i) => {
    const [left, right] = compounds[i];
    return {
      id: `22c000000000000000000000000000${(i + 1).toString(16).padStart(2, '0')}`,
      category: 'diagnosis',
      problem: `${comp[0].toUpperCase()}${comp.slice(1)} drops ${left}_${right} on restart.`,
      cause: `Synthetic cause ${i + 1} during recovery ${comp}step.`,
      prevention: `Synthetic prevention ${i + 1} for ${left}_${right}.`,
    };
  });
  // Add a competing-spelling pair on component "india" for ambiguous controls.
  lessons.push(
    {
      id: '22c00000000000000000000000000009',
      category: 'diagnosis',
      problem: 'India resets wire_guard on stall.',
      cause: 'Synthetic competing cause one.',
      prevention: 'Synthetic competing prevention one.',
    },
    {
      id: '22c0000000000000000000000000000a',
      category: 'diagnosis',
      problem: 'India clears wire-guard on drain.',
      cause: 'Synthetic competing cause two.',
      prevention: 'Synthetic competing prevention two.',
    },
    {
      id: '22c0000000000000000000000000000b',
      category: 'diagnosis',
      problem: 'Juliet skips three_part_token during reload.',
      cause: 'Synthetic three-part compound cause.',
      prevention: 'Synthetic three-part compound prevention.',
    },
  );

  const queries = [];
  for (let i = 0; i < 8; i += 1) {
    const comp = components[i];
    const [left, right] = compounds[i];
    if (zeroRecovery) {
      queries.push({
        id: `SP0${i + 1}`,
        class: 'positive',
        category: i === 0 ? 'baseline' : 'unrecoverable-three-part',
        request: `Synthetic zero-recovery positive query ${i + 1}`,
        terms: i === 0 ? ['alpha', 'limit', 'rate'] : ['juliet', `probe${i + 1}`, 'threeparttoken'].sort(),
        expected: [i === 0 ? lessons[0].id : lessons[10].id],
      });
    } else {
      queries.push({
        id: `SP0${i + 1}`,
        class: 'positive',
        category: i < 2 ? 'baseline' : 'compound',
        request: `Synthetic positive query ${i + 1}`,
        terms:
          i < 2
            ? [comp, left, right].sort()
            : [comp, `${left}${right}`, `${comp}step`].sort(),
        expected: [lessons[i].id],
      });
    }
  }
  const ambWords = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
  for (let i = 0; i < 8; i += 1) {
    queries.push({
      id: `SA0${i + 1}`,
      class: 'ambiguous',
      category: 'competing-spelling',
      request: `Synthetic ambiguous query ${i + 1}`,
      terms: ['india', `probe${ambWords[i]}`, 'wireguard'].sort(),
      expected: [],
    });
  }
  for (let i = 0; i < 8; i += 1) {
    queries.push({
      id: `SU0${i + 1}`,
      class: 'unrelated',
      category: 'out-of-domain',
      request: `Synthetic unrelated query ${i + 1}`,
      terms: ['mango', `olive${ambWords[i]}`, 'quartz'].sort(),
      expected: [],
    });
  }

  return {
    version: 1,
    study: '11B-synthetic-control',
    storeKey: '22c000000000000000000000000000bb',
    defaults: {
      caller: 'build',
      size: 'standard',
      verifiedOn: '2026-06-15',
      applicability: ['build', 'diagnose', 'plan', 'review'],
    },
    lessons,
    queries,
  };
}

test('panel integrity: frozen default panel and candidate digests match pins, external panel requires explicit digest, and tampering fails closed', () => {
  assert.equal(hashFile(DEFAULT_PANEL_PATH), PINNED_PANEL_DIGEST);
  assert.equal(hashFile(CANDIDATE_MODULE_PATH), PINNED_CANDIDATE_DIGEST);

  const loaded = loadAndValidatePanel(DEFAULT_PANEL_PATH, { expectedPanelDigest: PINNED_PANEL_DIGEST });
  assert.equal(loaded.panelDigest, PINNED_PANEL_DIGEST);
  assert.equal(loaded.panelVerified, true);
  assert.ok(loaded.panel.queries.length >= 24);

  assert.throws(
    () => loadAndValidatePanel(DEFAULT_PANEL_PATH, { expectedPanelDigest: '0'.repeat(64) }),
    /digest mismatch/i,
  );

  const badCli = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--expected-panel-digest', '0'.repeat(64)],
    { encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(badCli.status, 1);
  assert.equal(badCli.stdout, '');
  assert.match(badCli.stderr, /digest mismatch/i);

  assert.throws(
    () => runSparseStudy({ expectedCandidateDigest: '0'.repeat(64) }),
    /candidate digest mismatch/i,
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-sparse-ext-'));
  try {
    const extPath = path.join(dir, 'ext-panel.json');
    fs.writeFileSync(extPath, `${JSON.stringify(makeSyntheticExternalPanel(), null, 2)}\n`, 'utf8');
    const missingDigestCli = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--panel', extPath],
      { encoding: 'utf8', timeout: 10000 },
    );
    assert.equal(missingDigestCli.status, 1);
    assert.equal(missingDigestCli.stdout, '');
    assert.match(missingDigestCli.stderr, /expected-panel-digest/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validation: reject malformed label classes and duplicate requests in panel loader and assessStudy', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-sparse-val-'));
  try {
    const base = makeSyntheticExternalPanel();
    const badClassPanel = structuredClone(base);
    badClassPanel.queries[0].class = 'Positive';
    const badClassPath = path.join(dir, 'bad-class.json');
    fs.writeFileSync(badClassPath, `${JSON.stringify(badClassPanel)}\n`, 'utf8');
    assert.throws(
      () => loadAndValidatePanel(badClassPath, { expectedPanelDigest: hashFile(badClassPath) }),
      /invalid class/i,
    );

    const dupTermsPanel = structuredClone(base);
    dupTermsPanel.queries[1].terms = [...dupTermsPanel.queries[0].terms];
    const dupTermsPath = path.join(dir, 'dup-terms.json');
    fs.writeFileSync(dupTermsPath, `${JSON.stringify(dupTermsPanel)}\n`, 'utf8');
    assert.throws(
      () => loadAndValidatePanel(dupTermsPath, { expectedPanelDigest: hashFile(dupTermsPath) }),
      /duplicate query/i,
    );

    const dupRequestPanel = structuredClone(base);
    dupRequestPanel.queries[1].request = `  ${dupRequestPanel.queries[0].request.toUpperCase()}  `;
    const dupRequestPath = path.join(dir, 'dup-req.json');
    fs.writeFileSync(dupRequestPath, `${JSON.stringify(dupRequestPanel)}\n`, 'utf8');
    assert.throws(
      () => loadAndValidatePanel(dupRequestPath, { expectedPanelDigest: hashFile(dupRequestPath) }),
      /duplicate query/i,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const malformedRows = makeMinimumCleanRows();
  malformedRows[0].class = 'bogus';
  assert.throws(() => assessStudy(malformedRows, VERIFIED_META), /invalid class/i);

  const dupRows = makeMinimumCleanRows();
  dupRows[1].terms = [...dupRows[0].terms];
  assert.throws(() => assessStudy(dupRows, VERIFIED_META), /duplicate query/i);
});

test('R1-S1: default exploratory run verifies pinned digests, reports exact identities and metrics, and holds advancement due to disputed labels', () => {
  const res = spawnSync(process.execPath, [SCRIPT_PATH], { encoding: 'utf8', timeout: 30000 });
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);

  assert.equal(report.version, 1);
  assert.equal(report.study, '11B');
  assert.equal(report.panelDigest, PINNED_PANEL_DIGEST);
  assert.equal(report.panelVerified, true);
  assert.equal(report.candidateModuleDigest, PINNED_CANDIDATE_DIGEST);
  assert.equal(report.candidateVerified, true);
  assert.match(report.cliDigest, /^[0-9a-f]{64}$/);
  assert.equal(report.repeats, 2);
  assert.equal(report.deterministic, true);
  assert.equal(report.storeUnchanged, true);

  // Default frozen exploratory panel must stay intact and be marked ineligible for advancement.
  assert.equal(report.panelStatus, 'exploratory-disputed-labels');
  assert.equal(report.eligibleForAdvancement, false);
  assert.deepEqual(report.disputedQueryIds, ['A03', 'A04', 'A06', 'A07', 'A08']);
  assert.equal(report.assessment.allowExpansion, false);
  assert.ok(['hold', 'reject-expansion'].includes(report.assessment.disposition));
  assert.ok(report.assessment.reasons.includes('disputed-panel-labels'));

  assert.ok(report.counts.queries >= 24);
  assert.ok(report.counts.positive >= 8);
  assert.ok(report.counts.ambiguous >= 8);
  assert.ok(report.counts.unrelated >= 8);
  assert.equal(report.queries.length, report.counts.queries);

  // Structural and mathematical consistency checks only (independent of whether candidate succeeds or fails).
  const seenIds = new Set();
  for (const row of report.queries) {
    assert.equal(seenIds.has(row.id), false, `duplicate query ${row.id}`);
    seenIds.add(row.id);
    assert.ok(['positive', 'ambiguous', 'unrelated'].includes(row.class));
    assert.ok(Array.isArray(row.expected));
    assert.ok(Array.isArray(row.baseline.returned));
    assert.ok(Array.isArray(row.baseline.missing));
    assert.ok(Array.isArray(row.candidate.returned));
    assert.ok(Array.isArray(row.candidate.missing));
    assert.ok(typeof row.candidate.extraReads === 'number' && row.candidate.extraReads >= 0);
    for (const id of [...row.expected, ...row.baseline.returned, ...row.candidate.returned]) {
      assert.match(id, /^[0-9a-f]{32}$/);
    }
    if (row.class !== 'positive') {
      assert.deepEqual(row.expected, []);
      assert.equal(row.baseline.falsePositive, row.baseline.returned.length > 0);
      assert.equal(row.candidate.falsePositive, row.candidate.returned.length > 0);
    }
  }

  const { baseline, candidate } = report.metrics;
  for (const arm of [baseline, candidate]) {
    assert.equal(typeof arm.recallAtLimit.numerator, 'number');
    assert.equal(typeof arm.recallAtLimit.denominator, 'number');
    assert.ok(arm.recallAtLimit.denominator > 0);
    assert.equal(arm.recallAtLimit.value, arm.recallAtLimit.numerator / arm.recallAtLimit.denominator);
    assert.equal(typeof arm.precision.numerator, 'number');
    assert.equal(typeof arm.precision.denominator, 'number');
    if (arm.precision.denominator > 0) {
      assert.equal(arm.precision.value, arm.precision.numerator / arm.precision.denominator);
    } else {
      assert.equal(arm.precision.value, null);
    }
    assert.equal(arm.falsePositiveRates.unrelated.queries, report.counts.unrelated);
    assert.equal(arm.falsePositiveRates.ambiguous.queries, report.counts.ambiguous);
  }
  assert.equal(
    candidate.extraReads.cliConfirmations,
    report.queries.reduce((sum, r) => sum + r.candidate.extraReads, 0),
  );

  // Passing report.queries to assessStudy without proofs must fail closed (hold, never allowExpansion).
  const unverified = assessStudy(report.queries);
  assert.equal(unverified.assessment.allowExpansion, false);
  assert.equal(unverified.assessment.disposition, 'hold');
  assert.ok(unverified.assessment.reasons.includes('missing-determinism-proof'));
  assert.ok(unverified.assessment.reasons.includes('missing-store-immutability-proof'));
  assert.ok(unverified.assessment.reasons.includes('unverified-panel-digest'));
  assert.ok(unverified.assessment.reasons.includes('unverified-candidate-digest'));
});

test('R1-S2: hold missing proofs and reject expansion on competing meaning, lost relevant ID, newly irrelevant ID, zero recoveries, or undefined denominator', () => {
  // Missing proof flags must hold and never allow expansion.
  const noProofs = assessStudy(makeMinimumCleanRows());
  assert.equal(noProofs.assessment.allowExpansion, false);
  assert.equal(noProofs.assessment.disposition, 'hold');
  assert.ok(noProofs.assessment.reasons.includes('missing-determinism-proof'));
  assert.ok(noProofs.assessment.reasons.includes('missing-store-immutability-proof'));
  assert.ok(noProofs.assessment.reasons.includes('unverified-panel-digest'));
  assert.ok(noProofs.assessment.reasons.includes('unverified-candidate-digest'));

  // Clean verified baseline-plus-recovery control passes assessment.
  const clean = assessStudy(makeMinimumCleanRows(), VERIFIED_META);
  assert.equal(clean.assessment.allowExpansion, true);
  assert.equal(clean.assessment.disposition, 'advance-to-next-test');
  assert.deepEqual(clean.assessment.reasons, []);

  // Disputed exploratory panel metadata holds even when candidate rows are clean.
  const disputed = assessStudy(makeMinimumCleanRows(), { ...VERIFIED_META, eligibleForAdvancement: false });
  assert.equal(disputed.assessment.allowExpansion, false);
  assert.equal(disputed.assessment.disposition, 'hold');
  assert.ok(disputed.assessment.reasons.includes('disputed-panel-labels'));

  // Competing meaning with non-empty candidate result MUST be rejected.
  const competingRows = makeMinimumCleanRows();
  const a01 = competingRows.find((r) => r.id === 'A01');
  a01.candidate.reason = 'selected';
  a01.candidate.returned = ['11b00000000000000000000000000001'];
  a01.candidate.irrelevant = ['11b00000000000000000000000000001'];
  a01.candidate.newErrors = ['11b00000000000000000000000000001'];
  a01.candidate.falsePositive = true;
  const competingRes = assessStudy(competingRows, VERIFIED_META);
  assert.equal(competingRes.assessment.allowExpansion, false);
  assert.equal(competingRes.assessment.disposition, 'reject-expansion');
  assert.ok(competingRes.assessment.reasons.includes('competing-meaning-violation'));
  assert.equal(competingRes.metrics.candidate.falsePositiveRates.ambiguous.nonemptyQueries, 1);

  // Lost relevant ID MUST be rejected.
  const lostRows = makeMinimumCleanRows();
  const p01 = lostRows.find((r) => r.id === 'P01');
  p01.candidate.reason = 'no-match';
  p01.candidate.returned = [];
  p01.candidate.missing = [...p01.expected];
  p01.candidate.lost = [...p01.expected];
  const lostRes = assessStudy(lostRows, VERIFIED_META);
  assert.equal(lostRes.assessment.allowExpansion, false);
  assert.equal(lostRes.assessment.disposition, 'reject-expansion');
  assert.ok(lostRes.assessment.reasons.includes('lost-relevant-id'));
  assert.equal(lostRes.assessment.violations.lostRelevantIds.length, 1);

  // Newly irrelevant ID on unrelated control MUST be rejected.
  const errRows = makeMinimumCleanRows();
  const u01 = errRows.find((r) => r.id === 'U01');
  u01.candidate.reason = 'selected';
  u01.candidate.returned = ['11b00000000000000000000000000002'];
  u01.candidate.irrelevant = ['11b00000000000000000000000000002'];
  u01.candidate.newErrors = ['11b00000000000000000000000000002'];
  u01.candidate.falsePositive = true;
  const errRes = assessStudy(errRows, VERIFIED_META);
  assert.equal(errRes.assessment.allowExpansion, false);
  assert.equal(errRes.assessment.disposition, 'reject-expansion');
  assert.ok(errRes.assessment.reasons.includes('newly-irrelevant-id'));
  assert.equal(errRes.metrics.candidate.falsePositiveRates.unrelated.nonemptyQueries, 1);

  // Zero recoveries MUST be rejected.
  const zeroRows = makeMinimumCleanRows().map((r) => {
    if (r.class !== 'positive') return r;
    return makeRow({
      id: r.id,
      class: 'positive',
      terms: r.terms,
      expected: r.expected,
      baselineReturned: r.baseline.returned,
      candidateReturned: r.baseline.returned,
    });
  });
  const zeroRes = assessStudy(zeroRows, VERIFIED_META);
  assert.equal(zeroRes.assessment.allowExpansion, false);
  assert.equal(zeroRes.assessment.disposition, 'reject-expansion');
  assert.ok(zeroRes.assessment.reasons.includes('zero-recoveries'));

  // Undefined denominator MUST withhold claim (null precision and disallow expansion).
  const emptyCandidateRows = makeMinimumCleanRows().map((r) =>
    makeRow({
      id: r.id,
      class: r.class,
      terms: r.terms,
      expected: r.expected,
      baselineReturned: [],
      candidateReturned: [],
    }),
  );
  const undefRes = assessStudy(emptyCandidateRows, VERIFIED_META);
  assert.equal(undefRes.metrics.candidate.precision.value, null);
  assert.equal(undefRes.assessment.allowExpansion, false);
  assert.ok(undefRes.assessment.reasons.includes('undefined-denominator'));

  // Missing mandatory proofs MUST win over rejection reasons and hold instead of rejecting.
  const unverifiedZero = assessStudy(zeroRows);
  assert.equal(unverifiedZero.assessment.allowExpansion, false);
  assert.equal(unverifiedZero.assessment.disposition, 'hold');
  assert.ok(unverifiedZero.assessment.reasons.includes('zero-recoveries'));
  assert.ok(unverifiedZero.assessment.reasons.includes('missing-determinism-proof'));

  for (const [missingField, expectedReason] of [
    ['deterministic', 'missing-determinism-proof'],
    ['storeUnchanged', 'missing-store-immutability-proof'],
    ['panelVerified', 'unverified-panel-digest'],
    ['candidateVerified', 'unverified-candidate-digest'],
  ]) {
    const metaMissingOne = { ...VERIFIED_META };
    delete metaMissingOne[missingField];
    const held = assessStudy(competingRows, metaMissingOne);
    assert.equal(held.assessment.allowExpansion, false);
    assert.equal(held.assessment.disposition, 'hold');
    assert.ok(held.assessment.reasons.includes(expectedReason));
    assert.ok(held.assessment.reasons.includes('competing-meaning-violation'));
  }

  // Non-measurement retrieve reasons in rows MUST be rejected explicitly, never scored as empty evidence.
  for (const badReason of ['context', 'disabled', 'unavailable', 'over-budget']) {
    const badBaselineRows = makeMinimumCleanRows();
    badBaselineRows[0].baseline.reason = badReason;
    assert.throws(() => assessStudy(badBaselineRows, VERIFIED_META), /invalid measurement/i);

    const badCandidateRows = makeMinimumCleanRows();
    badCandidateRows[0].candidate.reason = badReason;
    assert.throws(() => assessStudy(badCandidateRows, VERIFIED_META), /invalid measurement/i);
  }
});

test('R1-S2 end-to-end: synthetic external panels report truthful advance-to-next-test and reject-expansion dispositions via --panel and --expected-panel-digest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-sparse-e2e-'));
  try {
    // 1. Clean synthetic external panel with explicit verified digest advances to next test.
    const passPanel = makeSyntheticExternalPanel({ zeroRecovery: false });
    const passPath = path.join(dir, 'pass-panel.json');
    fs.writeFileSync(passPath, `${JSON.stringify(passPanel, null, 2)}\n`, 'utf8');
    const passDigest = hashFile(passPath);
    const passCli = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--panel', passPath, '--expected-panel-digest', passDigest],
      { encoding: 'utf8', timeout: 30000 },
    );
    assert.equal(passCli.status, 0, passCli.stderr);
    const passReport = JSON.parse(passCli.stdout);
    assert.equal(passReport.panelVerified, true);
    assert.equal(passReport.candidateVerified, true);
    assert.equal(passReport.panelStatus, 'external-verified');
    assert.equal(passReport.eligibleForAdvancement, true);
    assert.equal(passReport.deterministic, true);
    assert.equal(passReport.storeUnchanged, true);
    assert.equal(passReport.assessment.allowExpansion, true);
    assert.equal(passReport.assessment.disposition, 'advance-to-next-test');
    assert.equal(passReport.assessment.recovered.length, 6);

    // 2. Failed candidate synthetic external panel (zero recoveries) still exits 0 and reports reject-expansion.
    const zeroPanel = makeSyntheticExternalPanel({ zeroRecovery: true });
    const zeroPath = path.join(dir, 'zero-panel.json');
    fs.writeFileSync(zeroPath, `${JSON.stringify(zeroPanel, null, 2)}\n`, 'utf8');
    const zeroDigest = hashFile(zeroPath);
    const zeroCli = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--panel', zeroPath, '--expected-panel-digest', zeroDigest],
      { encoding: 'utf8', timeout: 30000 },
    );
    assert.equal(zeroCli.status, 0, zeroCli.stderr);
    const zeroReport = JSON.parse(zeroCli.stdout);
    assert.equal(zeroReport.panelVerified, true);
    assert.equal(zeroReport.candidateVerified, true);
    assert.equal(zeroReport.deterministic, true);
    assert.equal(zeroReport.storeUnchanged, true);
    assert.equal(zeroReport.assessment.allowExpansion, false);
    assert.equal(zeroReport.assessment.disposition, 'reject-expansion');
    assert.ok(zeroReport.assessment.reasons.includes('zero-recoveries'));
    assert.equal(zeroReport.queries.length, zeroPanel.queries.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('confirmation gate: requires exact single matching lesson with no over-budget flag', () => {
  const proposal = { id: '11b00000000000000000000000000001', witness: ['gateway', 'session', 'ttl'] };
  const ok = {
    version: 1,
    status: 'ok',
    reason: 'selected',
    lessons: [{ id: proposal.id }],
    overBudgetId: null,
  };
  assert.equal(confirmedSparseId(proposal, ok), true);
  assert.equal(
    confirmedSparseId(proposal, {
      ...ok,
      lessons: [{ id: proposal.id }, { id: '11b00000000000000000000000000002' }],
    }),
    false,
  );
  assert.equal(confirmedSparseId(proposal, { ...ok, overBudgetId: '11b00000000000000000000000000002' }), false);
  assert.equal(confirmedSparseId(proposal, { ...ok, reason: 'no-match', lessons: [] }), false);
});

test('measurement guard: reject non-measurement and malformed retrieve responses on both baseline and confirmation while keeping selected and no-match eligible', () => {
  const lessonId = '11b00000000000000000000000000001';
  const otherLessonId = '11b00000000000000000000000000002';
  const inventory = Object.freeze([
    Object.freeze({ id: lessonId, problem: 'Gateway drops session_ttl during failover.' }),
    Object.freeze({ id: otherLessonId, problem: 'Runner ignores grace-period on shutdown.' }),
  ]);
  const exclusions = ['the', 'during', 'on'];
  const sparseQuery = {
    id: 'P01',
    class: 'positive',
    category: 'compound',
    request: 'Gateway standby resets sessionttl',
    caller: 'build',
    size: 'standard',
    terms: ['gateway', 'sessionttl', 'standby'],
    expected: [lessonId],
  };

  const invalidResponses = [
    { version: 1, status: 'ok', reason: 'context', lessons: [], overBudgetId: null },
    { version: 1, status: 'ok', reason: 'disabled', lessons: [], overBudgetId: null },
    { version: 1, status: 'ok', reason: 'unavailable', lessons: [], overBudgetId: null },
    { version: 1, status: 'ok', reason: 'over-budget', lessons: [], overBudgetId: lessonId },
    { version: 1, status: 'error', reason: 'no-match', lessons: [], overBudgetId: null },
    { version: 2, status: 'ok', reason: 'no-match', lessons: [], overBudgetId: null },
    { version: 1, status: 'ok', reason: 'no-match', lessons: null, overBudgetId: null },
    { version: 1, status: 'ok', reason: 'no-match', lessons: [{ id: lessonId }], overBudgetId: null },
    { version: 1, status: 'ok', reason: 'no-match', lessons: [], overBudgetId: lessonId },
    { version: 1, status: 'ok', reason: 'selected', lessons: [], overBudgetId: null },
    { version: 1, status: 'ok', reason: 'selected', lessons: [{ id: 'not-a-hex-id' }], overBudgetId: null },
    { version: 1, status: 'ok', reason: 'selected', lessons: [{ id: 'ffffffffffffffffffffffffffffffff' }], overBudgetId: null },
    { version: 1, status: 'ok', reason: 'selected', lessons: [{ id: lessonId }, { id: lessonId }], overBudgetId: null },
  ];

  // Baseline non-measurement or malformed responses MUST throw invalid measurement.
  for (const bad of invalidResponses) {
    assert.throws(
      () =>
        executePass({
          queries: [sparseQuery],
          inventory,
          exclusions,
          retrieve: () => bad,
        }),
      /invalid measurement/i,
      `expected baseline rejection for ${JSON.stringify(bad)}`,
    );
  }
  assert.throws(
    () =>
      executePass({
        queries: [{ ...sparseQuery, size: 'small' }],
        inventory,
        exclusions,
        retrieve: () => ({
          version: 1,
          status: 'ok',
          reason: 'selected',
          lessons: [{ id: lessonId }, { id: otherLessonId }],
          overBudgetId: null,
        }),
      }),
    /invalid measurement/i,
  );

  // Confirmation non-measurement or malformed responses MUST throw invalid measurement.
  for (const bad of invalidResponses) {
    let calls = 0;
    assert.throws(
      () =>
        executePass({
          queries: [sparseQuery],
          inventory,
          exclusions,
          retrieve: () => {
            calls += 1;
            if (calls === 1) {
              return { version: 1, status: 'ok', reason: 'no-match', lessons: [], overBudgetId: null };
            }
            return bad;
          },
        }),
      /invalid measurement/i,
      `expected confirmation rejection for ${JSON.stringify(bad)}`,
    );
    assert.equal(calls, 2, 'test setup must reach confirmation call');
  }

  // Eligible status ok with selected or no-match stays measurable for baseline and confirmation.
  const baselineSelectedRows = executePass({
    queries: [sparseQuery],
    inventory,
    exclusions,
    retrieve: () => ({
      version: 1,
      status: 'ok',
      reason: 'selected',
      lessons: [{ id: lessonId }],
      overBudgetId: null,
    }),
  });
  assert.equal(baselineSelectedRows[0].baseline.reason, 'selected');
  assert.deepEqual(baselineSelectedRows[0].baseline.returned, [lessonId]);
  assert.equal(baselineSelectedRows[0].candidate.extraReads, 0);

  let confirmCalls = 0;
  const recoveredRows = executePass({
    queries: [sparseQuery],
    inventory,
    exclusions,
    retrieve: () => {
      confirmCalls += 1;
      if (confirmCalls === 1) {
        return { version: 1, status: 'ok', reason: 'no-match', lessons: [], overBudgetId: null };
      }
      return {
        version: 1,
        status: 'ok',
        reason: 'selected',
        lessons: [{ id: lessonId }],
        overBudgetId: null,
      };
    },
  });
  assert.equal(confirmCalls, 2);
  assert.equal(recoveredRows[0].baseline.reason, 'no-match');
  assert.equal(recoveredRows[0].candidate.reason, 'selected');
  assert.equal(recoveredRows[0].candidate.confirmed, true);
  assert.deepEqual(recoveredRows[0].candidate.returned, [lessonId]);

  let noMatchConfirmCalls = 0;
  const noMatchConfirmRows = executePass({
    queries: [sparseQuery],
    inventory,
    exclusions,
    retrieve: () => {
      noMatchConfirmCalls += 1;
      return { version: 1, status: 'ok', reason: 'no-match', lessons: [], overBudgetId: null };
    },
  });
  assert.equal(noMatchConfirmCalls, 2);
  assert.equal(noMatchConfirmRows[0].candidate.confirmed, false);
  assert.deepEqual(noMatchConfirmRows[0].candidate.returned, []);

  // Valid selected with overBudgetId on confirmation stays measurable and simply does not confirm.
  let overBudgetConfirmCalls = 0;
  const unconfirmedRows = executePass({
    queries: [sparseQuery],
    inventory,
    exclusions,
    retrieve: () => {
      overBudgetConfirmCalls += 1;
      if (overBudgetConfirmCalls === 1) {
        return { version: 1, status: 'ok', reason: 'no-match', lessons: [], overBudgetId: null };
      }
      return {
        version: 1,
        status: 'ok',
        reason: 'selected',
        lessons: [{ id: lessonId }],
        overBudgetId: otherLessonId,
      };
    },
  });
  assert.equal(overBudgetConfirmCalls, 2);
  assert.equal(unconfirmedRows[0].candidate.confirmed, false);
  assert.deepEqual(unconfirmedRows[0].candidate.returned, []);

  assert.throws(
    () =>
      executePass({
        queries: [{ ...sparseQuery, size: 'huge' }],
        inventory,
        exclusions,
        retrieve: () => ({ version: 1, status: 'ok', reason: 'no-match', lessons: [], overBudgetId: null }),
      }),
    /invalid size/i,
  );
});

test('assessment row guard: reject missing or mismatched cliLimit, invalid extraReads, and inconsistent or over-limit returned IDs', () => {
  // Missing cliLimit MUST fail instead of producing NaN denominator and allowExpansion true.
  const missingLimitRows = makeMinimumCleanRows();
  for (const row of missingLimitRows) {
    delete row.cliLimit;
  }
  assert.throws(() => assessStudy(missingLimitRows, VERIFIED_META), /cliLimit/i);

  const mismatchedLimitRows = makeMinimumCleanRows();
  mismatchedLimitRows[0].cliLimit = 1;
  assert.throws(() => assessStudy(mismatchedLimitRows, VERIFIED_META), /cliLimit/i);

  const badSizeRows = makeMinimumCleanRows();
  badSizeRows[0].size = 'bogus';
  assert.throws(() => assessStudy(badSizeRows, VERIFIED_META), /invalid size/i);

  // Missing or out-of-range extraReads MUST fail instead of producing NaN cliConfirmations.
  for (const badExtraReads of [undefined, null, -1, 2, 0.5, '1']) {
    const rows = makeMinimumCleanRows();
    if (badExtraReads === undefined) delete rows[0].candidate.extraReads;
    else rows[0].candidate.extraReads = badExtraReads;
    assert.throws(() => assessStudy(rows, VERIFIED_META), /extraReads/i);
  }

  // Returned IDs must be unique 32-hex strings, within cliLimit, and consistent with reason.
  const dupReturnedRows = makeMinimumCleanRows();
  dupReturnedRows[0].candidate.returned = [
    '11b00000000000000000000000000001',
    '11b00000000000000000000000000001',
  ];
  assert.throws(() => assessStudy(dupReturnedRows, VERIFIED_META), /invalid measurement/i);

  const overLimitRows = makeMinimumCleanRows();
  overLimitRows[0].size = 'small';
  overLimitRows[0].cliLimit = 1;
  overLimitRows[0].candidate.returned = [
    '11b00000000000000000000000000001',
    '11b00000000000000000000000000002',
  ];
  assert.throws(() => assessStudy(overLimitRows, VERIFIED_META), /invalid measurement/i);

  const badIdRows = makeMinimumCleanRows();
  badIdRows[0].baseline.returned = ['not-hex'];
  assert.throws(() => assessStudy(badIdRows, VERIFIED_META), /invalid measurement/i);

  const noMatchWithIdsRows = makeMinimumCleanRows();
  noMatchWithIdsRows[0].candidate.reason = 'no-match';
  assert.throws(() => assessStudy(noMatchWithIdsRows, VERIFIED_META), /invalid measurement/i);

  const selectedEmptyRows = makeMinimumCleanRows();
  selectedEmptyRows[8].baseline.reason = 'selected';
  assert.throws(() => assessStudy(selectedEmptyRows, VERIFIED_META), /invalid measurement/i);
});
