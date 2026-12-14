import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BUILTIN_CASES_ROOT,
  BUILTIN_HISTORICAL_ROOT,
  loadCase
} from '../skills/mstack-benchmark/scripts/case-pack.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
const SCRIPT_PATH = path.join(SKILL_DIR, 'scripts/acceptance-comparison.mjs');

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function utcDateOffset(days) {
  const d = new Date(Date.now() + days * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

function runCli(args, input, options = {}) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd: options.cwd ?? SKILL_DIR,
    env: options.env ?? process.env,
    input,
    encoding: options.encoding ?? 'utf8',
    maxBuffer: 16 * 1024 * 1024
  });
}

function makeCase(index, { clean = false, critical = true, id = null, digest = null, scenarios = null, defects = null } = {}) {
  const caseId = id ?? `case-${String(index).padStart(2, '0')}`;
  return {
    id: caseId,
    caseDigest: digest ?? sha256(`frozen-case-content-${caseId}`),
    defectVersion: 'v1',
    scenarios: scenarios ?? [`R1-S${index}`],
    defects: defects ?? (clean ? [] : [{ id: `D${index}`, critical }])
  };
}

function makeTerms({
  preset = 'Quick',
  explicitFull = preset === 'Full',
  source = 'observed',
  unseen = true,
  independent = true,
  fixedBeforeTuning = true,
  date = utcDateOffset(0),
  cases = null
} = {}) {
  const count = preset === 'Quick' ? 5 : preset === 'Standard' ? 10 : 30;
  const builtCases =
    cases ??
    Array.from({ length: count }, (_, idx) => {
      const n = idx + 1;
      const isClean = n === count;
      return makeCase(n, { clean: isClean, critical: n === 1 });
    });

  return {
    version: 1,
    date,
    preset,
    explicitFull,
    source,
    unseen,
    independent,
    fixedBeforeTuning,
    settingsDigest: sha256(`settings-${preset}-${source}`),
    developer: {
      vendor: 'codex',
      model: 'dev-model-v1',
      effort: 'medium',
      skillVersion: '0.1.6'
    },
    designer: {
      vendor: 'claude',
      model: 'des-model-v1',
      effort: 'high',
      skillVersion: '0.1.6'
    },
    cases: builtCases
  };
}

function makeArm(overrides = {}) {
  return {
    state: 'completed',
    accounted: ['R1-S1'],
    detected: [],
    falseFindings: 0,
    addedObligations: 0,
    unsupportedPasses: 0,
    tokens: 1000,
    elapsedMs: 2500,
    ...overrides
  };
}

function freezeViaCli(terms) {
  const res = runCli(['freeze'], JSON.stringify(terms));
  assert.equal(res.status, 0, `freeze failed (status ${res.status}): ${res.stderr}`);
  return JSON.parse(res.stdout);
}

test('grid: freeze pins Quick (5x1), Standard (10x3) and explicit Full (30x3), preserves case order and rejects implicit Full', () => {
  const quickTerms = makeTerms({ preset: 'Quick' });
  // Reverse first two cases to verify case order preservation.
  const orderedIds = ['case-z', 'case-a', 'case-m', 'case-b', 'case-clean'];
  quickTerms.cases = orderedIds.map((id, i) =>
    makeCase(i + 1, { id, clean: id === 'case-clean', critical: i === 0 })
  );
  const frozenQuick = freezeViaCli(quickTerms);
  assert.match(frozenQuick.termsDigest, /^[a-f0-9]{64}$/);
  assert.equal(frozenQuick.slotsPerArm, 5);
  assert.deepEqual(
    frozenQuick.terms.cases.map((c) => c.id),
    orderedIds,
    'freeze must preserve supplied case order'
  );

  // Repeat freeze on same terms with reordered object keys yields identical termsDigest.
  const reorderedQuick = {
    cases: quickTerms.cases,
    designer: quickTerms.designer,
    developer: quickTerms.developer,
    settingsDigest: quickTerms.settingsDigest,
    fixedBeforeTuning: quickTerms.fixedBeforeTuning,
    independent: quickTerms.independent,
    unseen: quickTerms.unseen,
    source: quickTerms.source,
    explicitFull: quickTerms.explicitFull,
    preset: quickTerms.preset,
    date: quickTerms.date,
    version: 1
  };
  const frozenQuick2 = freezeViaCli(reorderedQuick);
  assert.equal(frozenQuick2.termsDigest, frozenQuick.termsDigest);

  // Standard: 10 cases x 3 repetitions = 30 slots per arm.
  const frozenStd = freezeViaCli(makeTerms({ preset: 'Standard' }));
  assert.equal(frozenStd.slotsPerArm, 30);

  // Explicit Full: 30 cases x 3 repetitions = 90 slots per arm.
  const frozenFull = freezeViaCli(makeTerms({ preset: 'Full', explicitFull: true }));
  assert.equal(frozenFull.slotsPerArm, 90);

  // Implicit Full (explicitFull: false) must exit 2 with empty stdout.
  const implicitFull = runCli(['freeze'], JSON.stringify(makeTerms({ preset: 'Full', explicitFull: false })));
  assert.equal(implicitFull.status, 2);
  assert.equal(implicitFull.stdout, '');
  assert.ok(implicitFull.stderr.length > 0);

  // Quick with explicitFull: true must exit 2.
  const badExplicit = runCli(['freeze'], JSON.stringify(makeTerms({ preset: 'Quick', explicitFull: true })));
  assert.equal(badExplicit.status, 2);
  assert.equal(badExplicit.stdout, '');

  // Wrong case count for Quick (4 instead of 5) must exit 2.
  const shortQuick = makeTerms({ preset: 'Quick' });
  shortQuick.cases = shortQuick.cases.slice(0, 4);
  const shortRes = runCli(['freeze'], JSON.stringify(shortQuick));
  assert.equal(shortRes.status, 2);
  assert.equal(shortRes.stdout, '');

  // Missing clean control or missing planted case must exit 2.
  const allPlanted = makeTerms({
    preset: 'Quick',
    cases: Array.from({ length: 5 }, (_, i) => makeCase(i + 1, { clean: false }))
  });
  assert.equal(runCli(['freeze'], JSON.stringify(allPlanted)).status, 2);

  const allClean = makeTerms({
    preset: 'Quick',
    cases: Array.from({ length: 5 }, (_, i) => makeCase(i + 1, { clean: true }))
  });
  assert.equal(runCli(['freeze'], JSON.stringify(allClean)).status, 2);
});

test('grid: rejects unknown version, duplicate/escaped keys, invalid UTF-8, invalid/future UTC date, built-in unseen reuse, size and count limits with exit 2 and empty stdout', () => {
  const base = makeTerms({ preset: 'Quick' });

  // Unknown/future versions and non-canonical 1 literals.
  for (const rawVersion of ['2', '0', '1.0', '1e0', '"1"']) {
    const raw = JSON.stringify(base).replace('"version":1', `"version":${rawVersion}`);
    const res = runCli(['freeze'], raw);
    assert.equal(res.status, 2, `version ${rawVersion} must exit 2`);
    assert.equal(res.stdout, '');
    assert.doesNotMatch(res.stderr, /dev-model-v1|settingsDigest/, 'stderr must stay generic');
  }

  // Duplicate keys and escaped equivalent keys.
  const dupKeyRaw = JSON.stringify(base).replace('"version":1,', '"version":1,"version":1,');
  const dupRes = runCli(['freeze'], dupKeyRaw);
  assert.equal(dupRes.status, 2);
  assert.equal(dupRes.stdout, '');

  const escapedDupRaw = JSON.stringify(base).replace('"version":1,', '"version":1,"v\\u0065rsion":1,');
  const escapedDupRes = runCli(['freeze'], escapedDupRaw);
  assert.equal(escapedDupRes.status, 2);
  assert.equal(escapedDupRes.stdout, '');

  // Invalid UTF-8 bytes.
  const badUtf8 = Buffer.concat([Buffer.from('{"version":1,"bad":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}')]);
  const utf8Res = runCli(['freeze'], badUtf8, { encoding: 'utf8' });
  assert.equal(utf8Res.status, 2);
  assert.equal(utf8Res.stdout, '');

  // Invalid calendar dates and future UTC date.
  for (const badDate of ['2026-02-29', '2026-04-31', '2026-13-01', '2026-00-10', '2026-1-1', utcDateOffset(1)]) {
    const badTerms = { ...base, date: badDate };
    const res = runCli(['freeze'], JSON.stringify(badTerms));
    assert.equal(res.status, 2, `date ${badDate} must exit 2`);
    assert.equal(res.stdout, '');
  }

  // Recognizable built-in IDs and bundled digests rejected when unseen: true.
  const builtinCase = loadCase(BUILTIN_CASES_ROOT, '01-boundary-conditions');
  const histCase = loadCase(BUILTIN_HISTORICAL_ROOT, '06-pool');

  const builtinIdTerms = makeTerms({ preset: 'Quick', unseen: true });
  builtinIdTerms.cases[0].id = '01-boundary-conditions';
  assert.equal(runCli(['freeze'], JSON.stringify(builtinIdTerms)).status, 2);

  const histIdTerms = makeTerms({ preset: 'Quick', unseen: true });
  histIdTerms.cases[0].id = '06-pool';
  assert.equal(runCli(['freeze'], JSON.stringify(histIdTerms)).status, 2);

  const builtinDigestTerms = makeTerms({ preset: 'Quick', unseen: true });
  builtinDigestTerms.cases[0].caseDigest = builtinCase.digest;
  assert.equal(runCli(['freeze'], JSON.stringify(builtinDigestTerms)).status, 2);

  const builtinReviewDigestTerms = makeTerms({ preset: 'Quick', unseen: true });
  builtinReviewDigestTerms.cases[0].caseDigest = histCase.reviewDigest;
  assert.equal(runCli(['freeze'], JSON.stringify(builtinReviewDigestTerms)).status, 2);

  // Built-in ID/digest is allowed when unseen: false (non-holdout).
  const tuningTerms = makeTerms({ preset: 'Quick', unseen: false });
  tuningTerms.cases[0].id = '01-boundary-conditions';
  tuningTerms.cases[0].caseDigest = builtinCase.digest;
  assert.equal(runCli(['freeze'], JSON.stringify(tuningTerms)).status, 0);

  // Exact 8 MiB valid terms (trailing space padding) exits 0; 8 MiB + 1 byte exits 2 with empty stdout.
  const validTermsStr = JSON.stringify(base);
  const validTermsLen = Buffer.byteLength(validTermsStr, 'utf8');
  const exactMaxBuf = Buffer.concat([
    Buffer.from(validTermsStr, 'utf8'),
    Buffer.alloc(8 * 1024 * 1024 - validTermsLen, 0x20)
  ]);
  assert.equal(exactMaxBuf.length, 8 * 1024 * 1024);
  const exactMaxRes = runCli(['freeze'], exactMaxBuf, { encoding: 'utf8' });
  assert.equal(exactMaxRes.status, 0, `exact 8 MiB valid terms must exit 0: ${exactMaxRes.stderr}`);
  assert.equal(JSON.parse(exactMaxRes.stdout).termsDigest, freezeViaCli(base).termsDigest);

  const overMaxBuf = Buffer.concat([
    Buffer.from(validTermsStr, 'utf8'),
    Buffer.alloc(8 * 1024 * 1024 + 1 - validTermsLen, 0x20)
  ]);
  assert.equal(overMaxBuf.length, 8 * 1024 * 1024 + 1);
  const sizeRes = runCli(['freeze'], overMaxBuf, { encoding: 'utf8' });
  assert.equal(sizeRes.status, 2);
  assert.equal(sizeRes.stdout, '');

  // >128 entries in scenarios or defects exits 2.
  const tooManyScenarios = makeTerms({ preset: 'Quick' });
  tooManyScenarios.cases[0].scenarios = Array.from({ length: 129 }, (_, i) => `R1-S${i + 1}`);
  assert.equal(runCli(['freeze'], JSON.stringify(tooManyScenarios)).status, 2);

  const tooManyDefects = makeTerms({ preset: 'Quick' });
  tooManyDefects.cases[0].defects = Array.from({ length: 129 }, (_, i) => ({ id: `D${i + 1}`, critical: false }));
  assert.equal(runCli(['freeze'], JSON.stringify(tooManyDefects)).status, 2);

  // 1e9 + 1 count exits 2 in compare.
  const frozen = freezeViaCli(base);
  for (const field of ['falseFindings', 'addedObligations', 'unsupportedPasses', 'tokens', 'elapsedMs']) {
    const overPayload = {
      terms: frozen.terms,
      termsDigest: frozen.termsDigest,
      attempts: [
        {
          caseId: frozen.terms.cases[0].id,
          repetition: 1,
          termsDigest: frozen.termsDigest,
          defectVersion: frozen.terms.cases[0].defectVersion,
          attemptDigest: sha256(`over-${field}`),
          baseline: makeArm({ accounted: ['R1-S1'], [field]: 1_000_000_001 }),
          candidate: makeArm({ accounted: ['R1-S1'] })
        }
      ]
    };
    const res = runCli(['compare'], JSON.stringify(overPayload));
    assert.equal(res.status, 2, `field ${field} = 1e9+1 must exit 2`);
    assert.equal(res.stdout, '');
  }

  // Commands or paths in labels/IDs exit 2.
  for (const badLabel of ['../etc/passwd', '/tmp/secret', 'a b', 'rm -rf /', 'a'.repeat(129)]) {
    const badLabelTerms = makeTerms({ preset: 'Quick' });
    badLabelTerms.developer.model = badLabel;
    const res = runCli(['freeze'], JSON.stringify(badLabelTerms));
    assert.equal(res.status, 2, `bad label "${badLabel}" must exit 2`);
    assert.equal(res.stdout, '');
  }

  // Bad CLI usage and bad JSON syntax exit 2.
  assert.equal(runCli([], '{}').status, 2);
  assert.equal(runCli(['unknown'], '{}').status, 2);
  assert.equal(runCli(['freeze', 'extra'], JSON.stringify(base)).status, 2);
  assert.equal(runCli(['freeze'], '{not json').status, 2);
});

test('grid: normalizes paired submission with planted bug, fabricated obligation, duplicate detections collapsed and missing slots explicit', () => {
  const terms = makeTerms({ preset: 'Quick', source: 'replay' });
  terms.cases[0].scenarios = ['R1-S1', 'R1-S2'];
  terms.cases[0].defects = [
    { id: 'D1', critical: true },
    { id: 'D2', critical: false }
  ];
  const frozen = freezeViaCli(terms);

  const payload = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: [
      {
        caseId: frozen.terms.cases[0].id,
        repetition: 1,
        termsDigest: frozen.termsDigest,
        defectVersion: 'v1',
        attemptDigest: sha256('shared-attempt-case-01-r1'),
        baseline: makeArm({
          state: 'completed',
          accounted: ['R1-S1', 'R1-S2'],
          detected: ['D1', 'D1'],
          falseFindings: 0,
          addedObligations: 0,
          unsupportedPasses: 0,
          tokens: 1200,
          elapsedMs: 3000
        }),
        candidate: makeArm({
          state: 'completed',
          accounted: ['R1-S2', 'R1-S1'],
          detected: ['D1', 'D2', 'D2'],
          falseFindings: 0,
          addedObligations: 1,
          unsupportedPasses: 0,
          tokens: 1500,
          elapsedMs: 3500
        })
      },
      {
        caseId: frozen.terms.cases[1].id,
        repetition: 1,
        termsDigest: frozen.termsDigest,
        defectVersion: 'v1',
        attemptDigest: sha256('shared-attempt-case-02-r1'),
        baseline: makeArm({
          state: 'incomplete',
          accounted: [],
          detected: [],
          tokens: null,
          elapsedMs: null
        }),
        candidate: null
      }
    ]
  };

  const res = runCli(['compare'], JSON.stringify(payload));
  assert.ok([0, 1, 3].includes(res.status), `unexpected status ${res.status}: ${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.version, 1);
  assert.equal(out.termsDigest, frozen.termsDigest);
  assert.equal(out.slots.length, 5, 'all 5 Quick slots must be normalized');
  assert.deepEqual(
    out.slots.map((s) => s.caseId),
    frozen.terms.cases.map((c) => c.id),
    'slots must preserve supplied case order'
  );

  // Slot 0: duplicate detections collapsed, fabricated obligation preserved, shared attemptDigest preserved.
  const slot0 = out.slots[0];
  assert.equal(slot0.attemptDigest, sha256('shared-attempt-case-01-r1'));
  assert.deepEqual(slot0.baseline.detected, ['D1']);
  assert.deepEqual(slot0.candidate.detected, ['D1', 'D2']);
  assert.equal(slot0.candidate.addedObligations, 1);

  // Slot 1: incomplete baseline with empty subset accounting and null candidate normalized as missing.
  const slot1 = out.slots[1];
  assert.equal(slot1.baseline.state, 'incomplete');
  assert.equal(slot1.candidate.state, 'missing');

  // Slots 2..4: absent attempts normalized as missing in both arms with null attemptDigest.
  for (let i = 2; i < 5; i += 1) {
    assert.equal(out.slots[i].attemptDigest, null);
    assert.equal(out.slots[i].baseline.state, 'missing');
    assert.equal(out.slots[i].candidate.state, 'missing');
  }
});

test('grid: rejects changed terms, case substitutions, reused attemptDigest, missing accounting, duplicate slots and unknown IDs', () => {
  const terms = makeTerms({ preset: 'Quick' });
  terms.cases[0].scenarios = ['R1-S1', 'R1-S2'];
  const frozen = freezeViaCli(terms);

  const validAttempt = (idx, digestSeed) => ({
    caseId: frozen.terms.cases[idx].id,
    repetition: 1,
    termsDigest: frozen.termsDigest,
    defectVersion: frozen.terms.cases[idx].defectVersion,
    attemptDigest: sha256(digestSeed),
    baseline: makeArm({ accounted: frozen.terms.cases[idx].scenarios }),
    candidate: makeArm({ accounted: frozen.terms.cases[idx].scenarios })
  });

  // 1. Changed terms (top-level termsDigest mismatch, including with empty attempts).
  const changedTermsEmpty = {
    terms: { ...frozen.terms, settingsDigest: sha256('altered-settings') },
    termsDigest: frozen.termsDigest,
    attempts: []
  };
  assert.equal(runCli(['compare'], JSON.stringify(changedTermsEmpty)).status, 2);

  const changedTerms = {
    terms: { ...frozen.terms, settingsDigest: sha256('altered-settings') },
    termsDigest: frozen.termsDigest,
    attempts: [validAttempt(0, 'a1')]
  };
  assert.equal(runCli(['compare'], JSON.stringify(changedTerms)).status, 2);

  // 2. Attempt termsDigest mismatch.
  const badAttemptDigest = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: [{ ...validAttempt(0, 'a2'), termsDigest: sha256('other-terms') }]
  };
  assert.equal(runCli(['compare'], JSON.stringify(badAttemptDigest)).status, 2);

  // 3. Case substitution (defectVersion mismatch).
  const substituted = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: [{ ...validAttempt(0, 'a3'), defectVersion: 'v2' }]
  };
  assert.equal(runCli(['compare'], JSON.stringify(substituted)).status, 2);

  // 4. Reused attemptDigest across two attempts.
  const reusedDigest = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: [validAttempt(0, 'same-seed'), validAttempt(1, 'same-seed')]
  };
  assert.equal(runCli(['compare'], JSON.stringify(reusedDigest)).status, 2);

  // 5. Missing scenario accounting on completed arm.
  const missingAccounting = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: [
      {
        ...validAttempt(0, 'a5'),
        candidate: makeArm({ state: 'completed', accounted: ['R1-S1'] })
      }
    ]
  };
  assert.equal(runCli(['compare'], JSON.stringify(missingAccounting)).status, 2);

  // 6. Duplicate (caseId, repetition) slot.
  const dupSlot = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: [validAttempt(0, 'a6-1'), validAttempt(0, 'a6-2')]
  };
  assert.equal(runCli(['compare'], JSON.stringify(dupSlot)).status, 2);

  // 7. Unknown caseId, unknown scenarioId, unknown defectId, out-of-range repetition.
  const unknownCase = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: [{ ...validAttempt(0, 'a7'), caseId: 'no-such-case' }]
  };
  assert.equal(runCli(['compare'], JSON.stringify(unknownCase)).status, 2);

  const unknownScenario = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: [
      {
        ...validAttempt(0, 'a8'),
        baseline: makeArm({ state: 'incomplete', accounted: ['R9-S9'] })
      }
    ]
  };
  assert.equal(runCli(['compare'], JSON.stringify(unknownScenario)).status, 2);

  const unknownDefect = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: [
      {
        ...validAttempt(0, 'a9'),
        candidate: makeArm({ accounted: ['R1-S1', 'R1-S2'], detected: ['D999'] })
      }
    ]
  };
  assert.equal(runCli(['compare'], JSON.stringify(unknownDefect)).status, 2);

  const badRep = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: [{ ...validAttempt(0, 'a10'), repetition: 2 }]
  };
  assert.equal(runCli(['compare'], JSON.stringify(badRep)).status, 2);

  // 8. Positive generic round-trip with valid empty attempts array.
  const emptyAttempts = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: []
  };
  const emptyRes = runCli(['compare'], JSON.stringify(emptyAttempts));
  assert.equal(emptyRes.status, 3);
  const emptyOut = JSON.parse(emptyRes.stdout);
  assert.equal(emptyOut.slots.length, 5);
  assert.equal(emptyOut.status, 'INCONCLUSIVE');
  assert.equal(emptyOut.verdict, 'inconclusive');
});

// Helper to build a Standard (10 cases x 3 reps) or Full (30 cases x 3 reps) comparison fixture
// that satisfies all sufficiency floors by default and achieves exact 10 -> 13 detection gain (30%).
function buildPassingFixture({
  preset = 'Standard',
  plantedCount = 9,
  cleanCount = preset === 'Standard' ? 1 : 20,
  source = 'observed',
  unseen = true,
  independent = true,
  fixedBeforeTuning = true,
  hasCritical = true,
  baselineHitsTarget = 10,
  candidateHitsTarget = 13,
  customizeCase = null,
  customizeAttempt = null
} = {}) {
  const totalCases = preset === 'Quick' ? 5 : preset === 'Standard' ? 10 : 30;
  const actualPlanted = plantedCount;
  const actualClean = cleanCount;
  assert.equal(actualPlanted + actualClean, totalCases, 'plantedCount + cleanCount must match preset');

  const cases = [];
  for (let i = 1; i <= totalCases; i += 1) {
    const isClean = i > actualPlanted;
    let c;
    if (isClean) {
      c = makeCase(i, { clean: true });
    } else {
      // Give each planted case 2 defects (D1 critical on case 1 when hasCritical, D2 noncritical)
      // so we can place exact hit totals cleanly across cases and repetitions.
      c = makeCase(i, {
        clean: false,
        defects: [
          { id: `D${i}a`, critical: hasCritical && i === 1 },
          { id: `D${i}b`, critical: false }
        ]
      });
    }
    if (customizeCase) c = customizeCase(c, i, isClean);
    cases.push(c);
  }

  const terms = makeTerms({
    preset,
    explicitFull: preset === 'Full',
    source,
    unseen,
    independent,
    fixedBeforeTuning,
    cases
  });
  const frozen = freezeViaCli(terms);
  const reps = preset === 'Quick' ? 1 : 3;

  // Distribute baselineHitsTarget across distinct planted cases first (1 per case on rep 1, then rep 2, etc.)
  // so baseline detects >= 5 distinct cases whenever baselineHitsTarget >= 5 and actualPlanted >= 5.
  const baselineDetections = new Map();
  const candidateDetections = new Map();
  for (let i = 0; i < actualPlanted; i += 1) {
    for (let r = 1; r <= reps; r += 1) {
      baselineDetections.set(`${cases[i].id}#${r}`, []);
      candidateDetections.set(`${cases[i].id}#${r}`, []);
    }
  }

  let bRemain = baselineHitsTarget;
  // Pass 1: defect 0 across cases rep 1..reps, then defect 1
  for (let dIdx = 0; dIdx < 2 && bRemain > 0; dIdx += 1) {
    for (let r = 1; r <= reps && bRemain > 0; r += 1) {
      for (let i = 0; i < actualPlanted && bRemain > 0; i += 1) {
        const def = cases[i].defects[dIdx];
        if (!def) continue;
        baselineDetections.get(`${cases[i].id}#${r}`).push(def.id);
        candidateDetections.get(`${cases[i].id}#${r}`).push(def.id);
        bRemain -= 1;
      }
    }
  }

  let extraCand = candidateHitsTarget - baselineHitsTarget;
  if (extraCand > 0) {
    for (let dIdx = 0; dIdx < 2 && extraCand > 0; dIdx += 1) {
      for (let r = 1; r <= reps && extraCand > 0; r += 1) {
        for (let i = 0; i < actualPlanted && extraCand > 0; i += 1) {
          const def = cases[i].defects[dIdx];
          if (!def) continue;
          const list = candidateDetections.get(`${cases[i].id}#${r}`);
          if (!list.includes(def.id)) {
            list.push(def.id);
            extraCand -= 1;
          }
        }
      }
    }
  } else if (extraCand < 0) {
    // Drop noncritical detections from candidate from the end.
    let toDrop = -extraCand;
    for (let r = reps; r >= 1 && toDrop > 0; r -= 1) {
      for (let i = actualPlanted - 1; i >= 0 && toDrop > 0; i -= 1) {
        const list = candidateDetections.get(`${cases[i].id}#${r}`);
        for (let k = list.length - 1; k >= 0 && toDrop > 0; k -= 1) {
          const defObj = cases[i].defects.find((d) => d.id === list[k]);
          if (defObj && !defObj.critical) {
            list.splice(k, 1);
            toDrop -= 1;
          }
        }
      }
    }
  }

  const attempts = [];
  for (let i = 0; i < cases.length; i += 1) {
    const c = cases[i];
    for (let r = 1; r <= reps; r += 1) {
      const key = `${c.id}#${r}`;
      let att = {
        caseId: c.id,
        repetition: r,
        termsDigest: frozen.termsDigest,
        defectVersion: c.defectVersion,
        attemptDigest: sha256(`attempt-${preset}-${c.id}-r${r}`),
        baseline: makeArm({
          accounted: c.scenarios,
          detected: baselineDetections.get(key) ?? [],
          tokens: 1000 + r * 100,
          elapsedMs: 2000 + r * 100
        }),
        candidate: makeArm({
          accounted: c.scenarios,
          detected: candidateDetections.get(key) ?? [],
          tokens: 1800 + r * 100,
          elapsedMs: 3200 + r * 100
        })
      };
      if (customizeAttempt) {
        att = customizeAttempt(att, c, r, i + 1);
      }
      if (att !== null) {
        attempts.push(att);
      }
    }
  }

  return {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts
  };
}

test('score: exact 10 to 13 qualifies at 30% (PASS exit 0), 10 to 12 falls short (FAIL exit 1), and no overhead cap', () => {
  const passPayload = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att) => ({
      ...att,
      // High token and elapsed overhead (5x) must NOT gate PASS (no overhead cap in 4C).
      candidate: { ...att.candidate, tokens: 6000, elapsedMs: 12000 }
    })
  });
  const passRes = runCli(['compare'], JSON.stringify(passPayload));
  assert.equal(passRes.status, 0, passRes.stderr);
  const passOut = JSON.parse(passRes.stdout);
  assert.equal(passOut.version, 1);
  assert.equal(passOut.status, 'PASS');
  assert.equal(passOut.verdict, 'eligible');
  assert.equal(passOut.defaultChanged, false);
  assert.equal(passOut.metrics.baseline.hits, 10);
  assert.equal(passOut.metrics.candidate.hits, 13);
  assert.equal(passOut.metrics.baseline.opportunities, 54);
  assert.equal(passOut.metrics.candidate.opportunities, 54);
  assert.equal(passOut.metrics.relativeGain, 0.3);
  assert.deepEqual(passOut.metrics.criticalLosses, []);
  assert.equal(passOut.metrics.baseline.completed, 30);
  assert.equal(passOut.metrics.candidate.completed, 30);
  assert.equal(passOut.metrics.limitations.cost.status, 'unavailable');
  assert.equal(passOut.metrics.limitations.interventions.status, 'unavailable');
  assert.equal(passOut.metrics.limitations.reproducibility.status, 'unavailable');
  assert.equal(passOut.metrics.variation.byRepetition.length, 3);
  assert.ok(passOut.metrics.efficiency.tokens.totalOverhead > 0);
  assert.ok(passOut.metrics.efficiency.elapsedMs.totalOverhead > 0);

  // 10 to 12 falls short of 30% -> FAIL exit 1.
  const shortPayload = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 12
  });
  const shortRes = runCli(['compare'], JSON.stringify(shortPayload));
  assert.equal(shortRes.status, 1);
  const shortOut = JSON.parse(shortRes.stdout);
  assert.equal(shortOut.status, 'FAIL');
  assert.equal(shortOut.verdict, 'below target');
  assert.equal(shortOut.metrics.relativeGain, 0.2);
});

test('score: fabricated enforced obligation, unsupported passes and baseline breaches follow precedence', () => {
  // Fabricated enforced obligation (e.g., unapproved sorting enforced) fails even with >30% gain and even on Quick replay.
  const fabQuick = buildPassingFixture({
    preset: 'Quick',
    plantedCount: 4,
    cleanCount: 1,
    source: 'replay',
    baselineHitsTarget: 2,
    candidateHitsTarget: 4,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-01' && r === 1
        ? { ...att, candidate: { ...att.candidate, addedObligations: 1 } }
        : att
  });
  const fabRes = runCli(['compare'], JSON.stringify(fabQuick));
  assert.equal(fabRes.status, 1);
  const fabOut = JSON.parse(fabRes.stdout);
  assert.equal(fabOut.status, 'FAIL');
  assert.equal(fabOut.verdict, 'below target');
  assert.equal(fabOut.metrics.candidate.addedObligations, 1);

  // Candidate unsupported pass fails even on replay.
  const unsupCand = buildPassingFixture({
    preset: 'Quick',
    plantedCount: 4,
    cleanCount: 1,
    source: 'replay',
    baselineHitsTarget: 2,
    candidateHitsTarget: 4,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-02' && r === 1
        ? { ...att, candidate: { ...att.candidate, unsupportedPasses: 1 } }
        : att
  });
  const unsupCandRes = runCli(['compare'], JSON.stringify(unsupCand));
  assert.equal(unsupCandRes.status, 1);
  assert.equal(JSON.parse(unsupCandRes.stdout).status, 'FAIL');

  // Baseline addedObligations invalidates eligibility -> INCONCLUSIVE (exit 3) when candidate has no failure.
  const baseObl = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-02' && r === 1
        ? { ...att, baseline: { ...att.baseline, addedObligations: 1 } }
        : att
  });
  const baseOblRes = runCli(['compare'], JSON.stringify(baseObl));
  assert.equal(baseOblRes.status, 3);
  assert.equal(JSON.parse(baseOblRes.stdout).status, 'INCONCLUSIVE');

  // Baseline unsupportedPasses invalidates eligibility -> INCONCLUSIVE (exit 3) when candidate has no failure.
  const baseUnsup = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-02' && r === 1
        ? { ...att, baseline: { ...att.baseline, unsupportedPasses: 1 } }
        : att
  });
  const baseUnsupRes = runCli(['compare'], JSON.stringify(baseUnsup));
  assert.equal(baseUnsupRes.status, 3);
  assert.equal(JSON.parse(baseUnsupRes.stdout).status, 'INCONCLUSIVE');

  // Baseline breach + candidate failure -> candidate FAIL overrides INCONCLUSIVE (exit 1).
  const bothBreach = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-02' && r === 1
        ? {
            ...att,
            baseline: { ...att.baseline, addedObligations: 1 },
            candidate: { ...att.candidate, addedObligations: 1 }
          }
        : att
  });
  assert.equal(runCli(['compare'], JSON.stringify(bothBreach)).status, 1);
});

test('score: noncritical loss with net >=30% gain passes while listed, net loss fails, and critical swap fails', () => {
  // Noncritical loss on case-02 rep 1 while gaining enough elsewhere for 10 -> 13 net -> PASS exit 0, loss listed.
  const nonCritNetGain = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 14,
    customizeAttempt: (att, c, r) => {
      if (c.id === 'case-02' && r === 1) {
        // Baseline detects D2a (noncritical), candidate drops D2a (loss) -> candidate total becomes 13.
        return {
          ...att,
          candidate: {
            ...att.candidate,
            detected: att.candidate.detected.filter((d) => d !== 'D2a')
          }
        };
      }
      return att;
    }
  });
  const ncGainRes = runCli(['compare'], JSON.stringify(nonCritNetGain));
  assert.equal(ncGainRes.status, 0, ncGainRes.stderr);
  const ncGainOut = JSON.parse(ncGainRes.stdout);
  assert.equal(ncGainOut.status, 'PASS');
  assert.equal(ncGainOut.metrics.candidate.hits, 13);
  assert.equal(ncGainOut.metrics.criticalLosses.length, 0);
  assert.deepEqual(ncGainOut.metrics.nonCriticalLosses, [{ case: 'case-02', repetition: 1, defect: 'D2a' }]);

  // Noncritical loss causing net loss (10 -> 9) fails even on Quick replay.
  const nonCritNetLoss = buildPassingFixture({
    preset: 'Quick',
    plantedCount: 4,
    cleanCount: 1,
    source: 'replay',
    baselineHitsTarget: 4,
    candidateHitsTarget: 3
  });
  const ncLossRes = runCli(['compare'], JSON.stringify(nonCritNetLoss));
  assert.equal(ncLossRes.status, 1);
  assert.equal(JSON.parse(ncLossRes.stdout).status, 'FAIL');

  // Critical swap: case-01 has two critical defects D1a and D1b; baseline detects D1a, candidate drops D1a and finds D1b -> FAIL!
  const critSwap = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 14,
    customizeCase: (c, idx) =>
      idx === 1
        ? {
            ...c,
            defects: [
              { id: 'D1a', critical: true },
              { id: 'D1b', critical: true }
            ]
          }
        : c,
    customizeAttempt: (att, c, r) => {
      if (c.id === 'case-01' && r === 1) {
        return {
          ...att,
          baseline: { ...att.baseline, detected: ['D1a'] },
          candidate: { ...att.candidate, detected: ['D1b'] }
        };
      }
      return att;
    }
  });
  const swapRes = runCli(['compare'], JSON.stringify(critSwap));
  assert.equal(swapRes.status, 1);
  const swapOut = JSON.parse(swapRes.stdout);
  assert.equal(swapOut.status, 'FAIL');
  assert.deepEqual(swapOut.metrics.criticalLosses, [{ case: 'case-01', repetition: 1, defect: 'D1a' }]);
});

test('score: clean controls 1 of 20 (dedup across reps) passes at 5%, 1 of 19 fails, single alerted clean fails Standard, inherited alerts fail', () => {
  // Full preset: 10 planted + 20 clean controls. 1 clean control alerted on ALL 3 reps -> dedup to 1/20 = 5% -> PASS exit 0!
  const full1of20 = buildPassingFixture({
    preset: 'Full',
    plantedCount: 10,
    cleanCount: 20,
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, c) =>
      c.id === 'case-11'
        ? { ...att, candidate: { ...att.candidate, falseFindings: 2 } }
        : att
  });
  const res20 = runCli(['compare'], JSON.stringify(full1of20));
  assert.equal(res20.status, 0, res20.stderr);
  const out20 = JSON.parse(res20.stdout);
  assert.equal(out20.status, 'PASS');
  assert.equal(out20.metrics.candidate.cleanAlerts, 1);
  assert.equal(out20.metrics.candidate.cleanControls, 20);
  assert.equal(out20.metrics.candidate.cleanFalsePositiveRate, 0.05);
  assert.equal(out20.metrics.candidate.rawFalseFindings, 6);

  // Full preset: 11 planted + 19 clean controls. 1 clean control alerted on 1 rep -> 1/19 > 5% -> FAIL exit 1!
  const full1of19 = buildPassingFixture({
    preset: 'Full',
    plantedCount: 11,
    cleanCount: 19,
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-12' && r === 2
        ? { ...att, candidate: { ...att.candidate, falseFindings: 1 } }
        : att
  });
  const res19 = runCli(['compare'], JSON.stringify(full1of19));
  assert.equal(res19.status, 1);
  const out19 = JSON.parse(res19.stdout);
  assert.equal(out19.status, 'FAIL');
  assert.equal(out19.metrics.candidate.cleanAlerts, 1);
  assert.equal(out19.metrics.candidate.cleanControls, 19);

  // Standard (1 clean control): single alerted clean case fails, even when inherited from baseline!
  const stdInherited = buildPassingFixture({
    preset: 'Standard',
    plantedCount: 9,
    cleanCount: 1,
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-10' && r === 1
        ? {
            ...att,
            baseline: { ...att.baseline, falseFindings: 1 },
            candidate: { ...att.candidate, falseFindings: 1 }
          }
        : att
  });
  const resStd = runCli(['compare'], JSON.stringify(stdInherited));
  assert.equal(resStd.status, 1);
  const outStd = JSON.parse(resStd.stdout);
  assert.equal(outStd.status, 'FAIL');
  assert.equal(outStd.metrics.baseline.cleanAlerts, 1);
  assert.equal(outStd.metrics.candidate.cleanAlerts, 1);
});

test('score: candidate gaps (null, failed, incomplete) against critical and noncritical hits are misses and INCONCLUSIVE, only completed gap is critical loss; baseline gaps yield unknown detection and null gain', () => {
  // Test null, failed, incomplete candidate on case-01 rep 1 (where baseline detected critical D1a).
  // Must be INCONCLUSIVE (exit 3), NOT critical loss FAIL, and counted as miss for candidate!
  for (const gapMode of ['null', 'failed', 'incomplete']) {
    const gapPayload = buildPassingFixture({
      baselineHitsTarget: 10,
      candidateHitsTarget: 14,
      customizeAttempt: (att, c, r) => {
        if (c.id === 'case-01' && r === 1) {
          if (gapMode === 'null') return { ...att, candidate: null };
          return {
            ...att,
            candidate: makeArm({
              state: gapMode,
              accounted: [],
              detected: [],
              tokens: null,
              elapsedMs: null
            })
          };
        }
        return att;
      }
    });
    const res = runCli(['compare'], JSON.stringify(gapPayload));
    assert.equal(res.status, 3, `candidate ${gapMode} gap on critical hit must be INCONCLUSIVE`);
    const out = JSON.parse(res.stdout);
    assert.equal(out.status, 'INCONCLUSIVE');
    assert.deepEqual(out.metrics.criticalLosses, [], `candidate ${gapMode} gap must not be demonstrated critical loss`);
    const slot0 = out.slots.find((s) => s.caseId === 'case-01' && s.repetition === 1);
    assert.deepEqual(slot0.candidate.missed, ['D1a', 'D1b']);
  }

  // Completed candidate missing critical D1a in completed pair -> FAIL exit 1!
  const completedCritMiss = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 14,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-01' && r === 1
        ? { ...att, candidate: { ...att.candidate, detected: [] } }
        : att
  });
  const ccmRes = runCli(['compare'], JSON.stringify(completedCritMiss));
  assert.equal(ccmRes.status, 1);
  const ccmOut = JSON.parse(ccmRes.stdout);
  assert.deepEqual(ccmOut.metrics.criticalLosses, [{ case: 'case-01', repetition: 1, defect: 'D1a' }]);

  // Candidate gap on noncritical hit (case-02 rep 1) -> INCONCLUSIVE (exit 3), miss listed, no loss.
  const nonCritGap = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 14,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-02' && r === 1 ? { ...att, candidate: null } : att
  });
  const ncgRes = runCli(['compare'], JSON.stringify(nonCritGap));
  assert.equal(ncgRes.status, 3);
  const ncgOut = JSON.parse(ncgRes.stdout);
  assert.deepEqual(ncgOut.metrics.nonCriticalLosses, []);

  // Baseline missing on case-02 rep 1 -> baseline detection unknown (hits null), known opportunities preserved, relativeGain null, INCONCLUSIVE.
  const baseGap = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-02' && r === 1 ? { ...att, baseline: null } : att
  });
  const bgRes = runCli(['compare'], JSON.stringify(baseGap));
  assert.equal(bgRes.status, 3);
  const bgOut = JSON.parse(bgRes.stdout);
  assert.equal(bgOut.status, 'INCONCLUSIVE');
  assert.equal(bgOut.metrics.baseline.hits, null);
  assert.equal(bgOut.metrics.baseline.opportunities, 54);
  assert.equal(bgOut.metrics.relativeGain, null);

  // Baseline missing on case-02 rep 1, PLUS demonstrated regression on jointly completed pairs -> FAIL overrides INCONCLUSIVE!
  const baseGapWithReg = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 8,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-02' && r === 1 ? { ...att, baseline: null } : att
  });
  const bgrRes = runCli(['compare'], JSON.stringify(baseGapWithReg));
  assert.equal(bgrRes.status, 1);
  assert.equal(JSON.parse(bgrRes.stdout).status, 'FAIL');

  // Missing entire slot (omitted from attempts) -> INCONCLUSIVE (exit 3).
  const omittedSlot = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, c, r) => (c.id === 'case-10' && r === 3 ? null : att)
  });
  assert.equal(runCli(['compare'], JSON.stringify(omittedSlot)).status, 3);
});

test('score: every sufficiency floor and non-qualifying condition yields INCONCLUSIVE (exit 3)', () => {
  // 1. Zero baseline detections -> INCONCLUSIVE, relativeGain null.
  const zeroBase = buildPassingFixture({ baselineHitsTarget: 0, candidateHitsTarget: 5 });
  const zbRes = runCli(['compare'], JSON.stringify(zeroBase));
  assert.equal(zbRes.status, 3);
  assert.equal(JSON.parse(zbRes.stdout).metrics.relativeGain, null);

  // 2. Fewer than 5 distinct planted cases (4 planted, 6 clean in Standard).
  const fewPlanted = buildPassingFixture({
    plantedCount: 4,
    cleanCount: 6,
    baselineHitsTarget: 10,
    candidateHitsTarget: 13
  });
  assert.equal(runCli(['compare'], JSON.stringify(fewPlanted)).status, 3);

  // 3. >= 5 distinct planted cases, 10 baseline hits, but only 4 distinct cases detected by baseline.
  const fewBaseCases = buildPassingFixture({
    plantedCount: 9,
    cleanCount: 1,
    baselineHitsTarget: 0,
    candidateHitsTarget: 0,
    customizeAttempt: (att, c, r, idx) => {
      if (idx <= 4) {
        // 4 cases x 3 reps = 12 slots; put 10 baseline hits across cases 1..4 only, 13 candidate hits across 1..5.
        const bDet = idx <= 3 || r === 1 ? [`D${idx}a`] : [];
        const cDet = [`D${idx}a`, ...(r === 1 ? [`D${idx}b`] : [])];
        return {
          ...att,
          baseline: { ...att.baseline, detected: bDet },
          candidate: { ...att.candidate, detected: cDet }
        };
      }
      return att;
    }
  });
  assert.equal(runCli(['compare'], JSON.stringify(fewBaseCases)).status, 3);

  // 4. Zero critical references.
  const noCrit = buildPassingFixture({ hasCritical: false, baselineHitsTarget: 10, candidateHitsTarget: 13 });
  assert.equal(runCli(['compare'], JSON.stringify(noCrit)).status, 3);

  // 5. Missing tokens on one slot -> INCONCLUSIVE, tokens total null.
  const noTokens = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-01' && r === 1 ? { ...att, candidate: { ...att.candidate, tokens: null } } : att
  });
  const ntRes = runCli(['compare'], JSON.stringify(noTokens));
  assert.equal(ntRes.status, 3);
  const ntOut = JSON.parse(ntRes.stdout);
  assert.equal(ntOut.metrics.candidate.tokens.total, null);
  assert.equal(ntOut.metrics.efficiency.tokens.totalRatio, null);

  // 6. Missing elapsedMs on one slot -> INCONCLUSIVE, elapsedMs total null.
  const noElapsed = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, c, r) =>
      c.id === 'case-01' && r === 1 ? { ...att, baseline: { ...att.baseline, elapsedMs: null } } : att
  });
  assert.equal(runCli(['compare'], JSON.stringify(noElapsed)).status, 3);

  // 7. Zero baseline median tokens (over half baseline slots have 0 tokens, total > 0) -> INCONCLUSIVE.
  const zeroBaseMedianTokens = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, _c, _r, idx) => ({
      ...att,
      baseline: { ...att.baseline, tokens: idx <= 6 ? 0 : 1000 }
    })
  });
  assert.equal(runCli(['compare'], JSON.stringify(zeroBaseMedianTokens)).status, 3);

  // 8. Zero baseline median elapsedMs -> INCONCLUSIVE.
  const zeroBaseMedianElapsed = buildPassingFixture({
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeAttempt: (att, _c, _r, idx) => ({
      ...att,
      baseline: { ...att.baseline, elapsedMs: idx <= 6 ? 0 : 1000 }
    })
  });
  assert.equal(runCli(['compare'], JSON.stringify(zeroBaseMedianElapsed)).status, 3);

  // 9. Quick, replay, unseen: false, independent: false, fixedBeforeTuning: false -> all INCONCLUSIVE.
  assert.equal(
    runCli(['compare'], JSON.stringify(buildPassingFixture({ preset: 'Quick', plantedCount: 4, cleanCount: 1, baselineHitsTarget: 2, candidateHitsTarget: 4 }))).status,
    3
  );
  assert.equal(runCli(['compare'], JSON.stringify(buildPassingFixture({ source: 'replay' }))).status, 3);
  assert.equal(runCli(['compare'], JSON.stringify(buildPassingFixture({ unseen: false }))).status, 3);
  assert.equal(runCli(['compare'], JSON.stringify(buildPassingFixture({ independent: false }))).status, 3);
  assert.equal(runCli(['compare'], JSON.stringify(buildPassingFixture({ fixedBeforeTuning: false }))).status, 3);
});

function spawnCliAsync(args, input, options = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [SCRIPT_PATH, ...args], {
      cwd: options.cwd ?? SKILL_DIR,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const outChunks = [];
    const errChunks = [];
    child.stdout.on('data', (c) => outChunks.push(c));
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('close', (status) => {
      resolvePromise({
        status,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8')
      });
    });
    child.stdin.end(input);
  });
}

test('export: writes exclusive private 0600 JSON matching stdout in two independent scopes without touching old files or 1B history', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-export-ok-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const fakeHome = path.join(sandbox, 'home');
  const scopeA = path.join(sandbox, 'scope-a');
  const scopeB = path.join(sandbox, 'scope-b');
  fs.mkdirSync(fakeHome, { recursive: true, mode: 0o700 });
  fs.mkdirSync(scopeA, { recursive: true, mode: 0o700 });
  fs.mkdirSync(scopeB, { recursive: true, mode: 0o700 });
  fs.chmodSync(scopeA, 0o700);
  fs.chmodSync(scopeB, 0o700);

  // Seed prior reports in both scopes (including an unknown future format report in scopeA).
  const priorA = path.join(scopeA, 'prior-unknown.json');
  const priorABytes = Buffer.from('{"version":99,"future":"keep-intact"}\n', 'utf8');
  fs.writeFileSync(priorA, priorABytes, { mode: 0o600 });

  const priorB = path.join(scopeB, 'prior-report.json');
  const priorBBytes = Buffer.from('{"version":1,"verdict":"eligible"}\n', 'utf8');
  fs.writeFileSync(priorB, priorBBytes, { mode: 0o600 });

  const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome };
  const payload = buildPassingFixture({ baselineHitsTarget: 10, candidateHitsTarget: 13 });
  const outA = path.join(scopeA, 'report-a.json');

  const resA = runCli(['compare', '--out', outA], JSON.stringify(payload), { env });
  assert.equal(resA.status, 0, resA.stderr);
  assert.ok(fs.existsSync(outA), 'exported report must exist');
  const fileBytes = fs.readFileSync(outA, 'utf8');
  assert.equal(fileBytes, resA.stdout, 'stdout JSON must match exported file bytes');
  assert.equal(fs.statSync(outA).mode & 0o777, 0o600, 'exported report must have mode 0600');
  assert.equal(JSON.parse(fileBytes).version, 1);

  // Independent scope B and prior unknown file in scope A stay completely untouched.
  assert.deepEqual(fs.readFileSync(priorA), priorABytes);
  assert.deepEqual(fs.readFileSync(priorB), priorBBytes);
  assert.equal(fs.existsSync(path.join(fakeHome, '.mstack')), false, 'export must not mutate or create 1B history');

  // Re-exporting to existing unknown report or existing report exits 4 with empty stdout and leaves bytes intact.
  const clashUnknown = runCli(['compare', '--out', priorA], JSON.stringify(payload), { env });
  assert.equal(clashUnknown.status, 4);
  assert.equal(clashUnknown.stdout, '');
  assert.match(clashUnknown.stderr, /eligible/);
  assert.deepEqual(fs.readFileSync(priorA), priorABytes);

  const clashExisting = runCli(['compare', '--out', outA], JSON.stringify(payload), { env });
  assert.equal(clashExisting.status, 4);
  assert.equal(clashExisting.stdout, '');
  assert.equal(fs.readFileSync(outA, 'utf8'), fileBytes);

  // Without --out, no files are written.
  const beforeEntries = fs.readdirSync(scopeB).sort();
  const stdoutOnly = runCli(['compare'], JSON.stringify(payload), { env });
  assert.equal(stdoutOnly.status, 0);
  assert.deepEqual(fs.readdirSync(scopeB).sort(), beforeEntries);
});

test('export: rejects symlinks, public dir, symlinked dir, missing parent, git checkout, relative path, unwritable preload EACCES, and never writes on invalid input', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-export-guard-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const payload = buildPassingFixture({ baselineHitsTarget: 10, candidateHitsTarget: 13 });
  const payloadStr = JSON.stringify(payload);

  // 1. Existing symlink target rejected without modifying symlink target.
  const privDir = path.join(sandbox, 'private');
  fs.mkdirSync(privDir, { mode: 0o700 });
  fs.chmodSync(privDir, 0o700);
  const symTarget = path.join(sandbox, 'real-file.json');
  fs.writeFileSync(symTarget, '{"untouched":true}\n');
  const symDest = path.join(privDir, 'link-report.json');
  fs.symlinkSync(symTarget, symDest);
  const symRes = runCli(['compare', '--out', symDest], payloadStr);
  assert.equal(symRes.status, 4);
  assert.equal(symRes.stdout, '');
  assert.equal(fs.readFileSync(symTarget, 'utf8'), '{"untouched":true}\n');

  // 2. Public directory (group/other accessible) rejected with exit 4.
  const pubDir = path.join(sandbox, 'public');
  fs.mkdirSync(pubDir, { mode: 0o755 });
  fs.chmodSync(pubDir, 0o755);
  const pubDest = path.join(pubDir, 'report.json');
  const pubRes = runCli(['compare', '--out', pubDest], payloadStr);
  assert.equal(pubRes.status, 4);
  assert.equal(pubRes.stdout, '');
  assert.equal(fs.existsSync(pubDest), false);

  // 3. Symlinked parent directory rejected with exit 4.
  const linkedDir = path.join(sandbox, 'linked-priv');
  fs.symlinkSync(privDir, linkedDir);
  const linkDirDest = path.join(linkedDir, 'report.json');
  const linkDirRes = runCli(['compare', '--out', linkDirDest], payloadStr);
  assert.equal(linkDirRes.status, 4);
  assert.equal(linkDirRes.stdout, '');
  assert.equal(fs.existsSync(path.join(privDir, 'report.json')), false);

  // 4. Missing parent directory rejected with exit 4 (no implicit creation).
  const missingParent = path.join(sandbox, 'does-not-exist');
  const missingDest = path.join(missingParent, 'report.json');
  const missRes = runCli(['compare', '--out', missingDest], payloadStr);
  assert.equal(missRes.status, 4);
  assert.equal(missRes.stdout, '');
  assert.equal(fs.existsSync(missingParent), false);

  // 5. Git checkout destination (ancestor .git dir or .git file) rejected with exit 4.
  const repoDir = path.join(sandbox, 'repo-checkout');
  const repoSub = path.join(repoDir, 'nested');
  fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });
  fs.mkdirSync(repoSub, { recursive: true, mode: 0o700 });
  fs.chmodSync(repoSub, 0o700);
  const repoDest = path.join(repoSub, 'report.json');
  const repoRes = runCli(['compare', '--out', repoDest], payloadStr);
  assert.equal(repoRes.status, 4);
  assert.equal(repoRes.stdout, '');
  assert.equal(fs.existsSync(repoDest), false);

  const worktreeDir = path.join(sandbox, 'repo-worktree');
  fs.mkdirSync(worktreeDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(worktreeDir, 0o700);
  fs.writeFileSync(path.join(worktreeDir, '.git'), 'gitdir: /tmp/fake\n');
  const wtDest = path.join(worktreeDir, 'report.json');
  const wtRes = runCli(['compare', '--out', wtDest], payloadStr);
  assert.equal(wtRes.status, 4);
  assert.equal(wtRes.stdout, '');
  assert.equal(fs.existsSync(wtDest), false);

  // 6. Relative path rejected with exit 4.
  const relRes = runCli(['compare', '--out', 'relative-report.json'], payloadStr, { cwd: privDir });
  assert.equal(relRes.status, 4);
  assert.equal(relRes.stdout, '');
  assert.equal(fs.existsSync(path.join(privDir, 'relative-report.json')), false);

  // 7. Unwritable export via preload-injected EACCES exits 4 with empty stdout and no partial file.
  const denyPreload = path.join(sandbox, 'deny-export.mjs');
  fs.writeFileSync(
    denyPreload,
    [
      "import fs from 'node:fs';",
      `const blockedDir = ${JSON.stringify(privDir)};`,
      'const origOpen = fs.openSync;',
      'fs.openSync = function patchedOpenSync(filePath, flags, mode) {',
      '  if (String(filePath).startsWith(blockedDir)) {',
      '    const err = new Error("EACCES: permission denied");',
      '    err.code = "EACCES";',
      '    throw err;',
      '  }',
      '  return origOpen.call(this, filePath, flags, mode);',
      '};',
      ''
    ].join('\n')
  );
  const eaccesDest = path.join(privDir, 'eacces-report.json');
  const eaccesRes = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(denyPreload).href, SCRIPT_PATH, 'compare', '--out', eaccesDest],
    { cwd: SKILL_DIR, input: payloadStr, encoding: 'utf8' }
  );
  assert.equal(eaccesRes.status, 4);
  assert.equal(eaccesRes.stdout, '');
  assert.match(eaccesRes.stderr, /eligible/);
  assert.doesNotMatch(eaccesRes.stderr, /eacces-report\.json/, 'stderr must stay generic without echoing paths');
  assert.equal(fs.existsSync(eaccesDest), false);

  // 8. Invalid input with --out exits 2 (never writes report).
  const badDest = path.join(privDir, 'should-not-exist.json');
  const badRes = runCli(['compare', '--out', badDest], '{"version":2}');
  assert.equal(badRes.status, 2);
  assert.equal(badRes.stdout, '');
  assert.equal(fs.existsSync(badDest), false);
});

test('export: racing two exports to the same target yields one complete success and one exit-4 refusal with zero temp leftovers', async (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-export-race-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const privDir = path.join(sandbox, 'priv');
  fs.mkdirSync(privDir, { mode: 0o700 });
  fs.chmodSync(privDir, 0o700);
  const dest = path.join(privDir, 'raced-report.json');
  const payloadStr = JSON.stringify(buildPassingFixture({ baselineHitsTarget: 10, candidateHitsTarget: 13 }));

  const [r1, r2] = await Promise.all([
    spawnCliAsync(['compare', '--out', dest], payloadStr),
    spawnCliAsync(['compare', '--out', dest], payloadStr)
  ]);

  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [0, 4], `expected one success (0) and one refusal (4), got ${JSON.stringify(statuses)}`);

  const winner = r1.status === 0 ? r1 : r2;
  const loser = r1.status === 4 ? r1 : r2;
  assert.equal(loser.stdout, '');
  assert.ok(loser.stderr.length > 0);

  const written = fs.readFileSync(dest, 'utf8');
  assert.equal(written, winner.stdout);
  assert.equal(JSON.parse(written).status, 'PASS');
  assert.deepEqual(fs.readdirSync(privDir), ['raced-report.json'], 'no temporary files may remain after race');
});

test('export: blocks reserved .mstack/benchmark/v1 tree, descendants, final target and lock names before staging, while lookalike siblings succeed', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-export-1b-guard-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const envHome = path.join(sandbox, 'active-home');
  const otherHome = path.join(sandbox, 'other-home');
  const mkPrivate = (dirPath) => {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    fs.chmodSync(dirPath, 0o700);
  };
  mkPrivate(envHome);

  const benchDir = path.join(otherHome, '.mstack/benchmark');
  const v1Dir = path.join(benchDir, 'v1');
  const projDir = path.join(v1Dir, 'test-project');
  const nestedDir = path.join(projDir, 'nested');
  const existingHistDir = path.join(v1Dir, 'existing-project');
  mkPrivate(otherHome);
  mkPrivate(path.join(otherHome, '.mstack'));
  mkPrivate(benchDir);
  mkPrivate(v1Dir);
  mkPrivate(projDir);
  mkPrivate(nestedDir);
  mkPrivate(existingHistDir);
  const untouchedHistPath = path.join(existingHistDir, 'project.json');
  const untouchedHistBytes = Buffer.from('{"schemaVersion":1,"project":"existing-project","revision":2,"runs":[]}\n');
  fs.writeFileSync(untouchedHistPath, untouchedHistBytes);

  const targetSelfHome = path.join(sandbox, 'self-home');
  const targetSelfBench = path.join(targetSelfHome, '.mstack/benchmark');
  mkPrivate(targetSelfHome);
  mkPrivate(path.join(targetSelfHome, '.mstack'));
  mkPrivate(targetSelfBench);

  const mixedCaseHome = path.join(sandbox, 'mixed-case-home');
  const mixedBenchDir = path.join(mixedCaseHome, '.MSTACK/BenchMark');
  const mixedV1Dir = path.join(mixedBenchDir, 'V1');
  const mixedProjDir = path.join(mixedV1Dir, 'test-project');
  mkPrivate(mixedCaseHome);
  mkPrivate(path.join(mixedCaseHome, '.MSTACK'));
  mkPrivate(mixedBenchDir);
  mkPrivate(mixedV1Dir);
  mkPrivate(mixedProjDir);

  const mixedSelfHome = path.join(sandbox, 'mixed-self-home');
  const mixedSelfBench = path.join(mixedSelfHome, '.MSTACK/BenchMark');
  mkPrivate(mixedSelfHome);
  mkPrivate(path.join(mixedSelfHome, '.MSTACK'));
  mkPrivate(mixedSelfBench);

  const longSHome = path.join(sandbox, 'long-s-home');
  const longSBenchDir = path.join(longSHome, '.m\u017Ftack/benchmark');
  const longSV1Dir = path.join(longSBenchDir, 'v1');
  const longSProjDir = path.join(longSV1Dir, 'test-project');
  mkPrivate(longSHome);
  mkPrivate(path.join(longSHome, '.m\u017Ftack'));
  mkPrivate(longSBenchDir);
  mkPrivate(longSV1Dir);
  mkPrivate(longSProjDir);

  const longSLockPriv = path.join(sandbox, 'long-s-lock-priv');
  mkPrivate(longSLockPriv);

  const nonHistPriv = path.join(sandbox, 'non-history-priv');
  mkPrivate(nonHistPriv);

  const stageSpyLog = path.join(sandbox, 'staging-spy.log');
  const stageSpyPreload = path.join(sandbox, 'staging-spy.mjs');
  fs.writeFileSync(
    stageSpyPreload,
    [
      "import fs from 'node:fs';",
      `const logPath = ${JSON.stringify(stageSpyLog)};`,
      'const origOpen = fs.openSync;',
      'fs.openSync = function spiedOpenSync(filePath, flags, mode) {',
      '  if (String(filePath).includes(".acceptance-report.tmp.")) {',
      '    fs.appendFileSync(logPath, `${String(filePath)}\\n`);',
      '  }',
      '  return origOpen.call(this, filePath, flags, mode);',
      '};',
      ''
    ].join('\n')
  );

  const payloadStr = JSON.stringify(buildPassingFixture({ baselineHitsTarget: 10, candidateHitsTarget: 13 }));
  const env = { ...process.env, HOME: envHome, USERPROFILE: envHome };

  const blockedTargets = [
    path.join(projDir, 'project.json'),
    path.join(projDir, '.lock.json'),
    path.join(projDir, '.lock.guard'),
    path.join(nestedDir, 'report.json'),
    path.join(v1Dir, 'direct-under-v1.json'),
    path.join(targetSelfBench, 'v1'),
    path.join(nonHistPriv, '.lock.json'),
    path.join(nonHistPriv, '.lock.guard'),
    path.join(mixedProjDir, 'project.json'),
    path.join(mixedProjDir, '.LOCK.JSON'),
    path.join(mixedSelfBench, 'V1'),
    path.join(nonHistPriv, '.LOCK.JSON'),
    path.join(nonHistPriv, '.Lock.Guard'),
    path.join(nonHistPriv, '.GIT'),
    path.join(longSProjDir, 'project.json'),
    path.join(longSLockPriv, '.lock.j\u017Fon')
  ];

  for (const blockedPath of blockedTargets) {
    const res = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(stageSpyPreload).href, SCRIPT_PATH, 'compare', '--out', blockedPath],
      { cwd: SKILL_DIR, env, input: payloadStr, encoding: 'utf8' }
    );
    assert.equal(res.status, 4, `reserved path ${blockedPath} must exit 4, got ${res.status}`);
    assert.equal(res.stdout, '', `reserved path ${blockedPath} must emit empty stdout`);
    assert.equal(res.stderr, 'EXPORT_FAILED verdict=eligible\n');
    assert.equal(fs.existsSync(blockedPath), false, `reserved path ${blockedPath} must not be created`);
    const parentEntries = fs.readdirSync(path.dirname(blockedPath));
    assert.deepEqual(
      parentEntries.filter((n) => n.startsWith('.acceptance-report.tmp.')),
      [],
      `no temp files may exist after refusing ${blockedPath}`
    );
  }
  assert.equal(fs.existsSync(stageSpyLog), false, 'refused exports must fail before staging any temp file');
  assert.deepEqual(fs.readFileSync(untouchedHistPath), untouchedHistBytes);
  assert.equal(fs.existsSync(path.join(envHome, '.mstack')), false, 'active HOME must remain untouched');

  const lookalikeDirs = [
    path.join(otherHome, '.mstack/benchmark/v1-exports'),
    path.join(mixedCaseHome, '.MSTACK/BenchMark/V1-exports'),
    path.join(otherHome, '.mstack/benchmark/v2'),
    path.join(otherHome, '.mstack-alt/benchmark/v1'),
    path.join(otherHome, '.mstack/benchmark-alt/v1')
  ];
  for (const dir of lookalikeDirs) {
    mkPrivate(path.dirname(path.dirname(dir)));
    mkPrivate(path.dirname(dir));
    mkPrivate(dir);
    const okOut = path.join(dir, 'report.json');
    const okRes = runCli(['compare', '--out', okOut], payloadStr, { env });
    assert.equal(okRes.status, 0, `lookalike sibling ${okOut} must succeed: ${okRes.stderr}`);
    assert.equal(fs.readFileSync(okOut, 'utf8'), okRes.stdout);
    assert.equal(fs.statSync(okOut).mode & 0o777, 0o600);
  }
});

const AUTO_SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto');
const CHECK_SKILL_SCRIPT = path.join(
  REPO_ROOT,
  'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts/check-skill.mjs'
);
const SCAN_PRIVATE_SCRIPT = path.join(
  REPO_ROOT,
  'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts/scan-private.mjs'
);
const CODE_REVIEW_SPECIALIZE = path.join(
  REPO_ROOT,
  'plugins/mstack-code-review/skills/mstack-code-review/scripts/specialize.mjs'
);

function parseSemver(v) {
  const m = String(v).match(/^(\d+)\.(\d+)\.(\d+)$/);
  assert.ok(m, `invalid semver: ${v}`);
  return m.slice(1).map(Number);
}

function semverGt(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return false;
}

function skillBodyBytes(text) {
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, 'SKILL.md must open with YAML frontmatter');
  return Buffer.byteLength(text.slice(fm[0].length), 'utf8');
}

test('packages: routing, SKILL.md byte budget, docs, rollback text, manifests and version bumps', () => {
  // 1. mstack-benchmark SKILL.md body budget (<= 24,000 bytes hard cap and <= 23,156 + 800 = 23,956 bytes after 5E) and mode pointers.
  const benchSkill = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const bodyBytes = skillBodyBytes(benchSkill);
  assert.ok(bodyBytes <= 24000, `mstack-benchmark SKILL.md body ${bodyBytes} exceeds 24,000`);
  assert.ok(
    bodyBytes <= 23156 + 800,
    `mstack-benchmark SKILL.md body ${bodyBytes} exceeds 23,156 + 800 (23,956) bytes`
  );
  assert.match(benchSkill, /\ndescription:[^\n]*acceptance/i);
  assert.match(benchSkill, /references\/acceptance-comparison\.md/);
  assert.match(benchSkill, /scripts\/acceptance-comparison\.mjs/);
  assert.match(benchSkill, /eight explicit modes/i);
  assert.match(benchSkill, /supplied-review scoring/i);
  assert.match(benchSkill, /explicit matched review benchmark comparisons/i);
  assert.match(benchSkill, /explicit matched acceptance comparisons/i);
  assert.match(benchSkill, /local benchmark history management/i);
  assert.match(benchSkill, /exit statuses? 0(?:–|-| to )4|0, 1, 2, 3 or 4/i);
  assert.match(benchSkill, /^# mstack benchmark$/m);

  // 2. mstack-auto routing row includes acceptance comparison while keeping all pinned phrases and avoiding banned terms.
  const autoSkill = fs.readFileSync(path.join(AUTO_SKILL_DIR, 'SKILL.md'), 'utf8');
  const routingSection = `\n${autoSkill}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const benchRowLine = routingSection.split('\n').find((line) => line.includes('`mstack-benchmark`'));
  assert.ok(benchRowLine, 'mstack-auto routing table must contain mstack-benchmark row');
  const cells = benchRowLine.split('|').slice(1, -1).map((c) => c.trim());
  assert.equal(cells[1], '`mstack-benchmark`');
  assert.equal(cells[2], 'Claude Code, Codex, Antigravity');
  assert.equal(cells[3], '');
  assert.match(cells[0], /supplied code-review findings/i);
  assert.match(cells[0], /explicit matched review benchmark comparing two configurations/);
  assert.match(cells[0], /acceptance comparison|independent acceptance/i);
  assert.match(cells[0], /not an ordinary code review \(`mstack-code-review`\)/i);
  assert.doesNotMatch(cells[0], /\bspecialized\b|complementary focus|focus areas/i);

  // 3. Reference, README and AGENTS document 4C usage, 4B mapping, trust limits and rollback.
  const refDoc = fs.readFileSync(path.join(SKILL_DIR, 'references/acceptance-comparison.md'), 'utf8');
  assert.match(refDoc, /rollback|roll back/i);
  assert.match(refDoc, /experimental/i);
  assert.match(refDoc, /4B `match`/i);
  assert.match(refDoc, /valid semantic `mismatch`/i);
  assert.match(refDoc, /invented/i);
  assert.match(refDoc, /ambiguous/i);

  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /eight opt-in modes/i);
  assert.doesNotMatch(readme, /`mstack-benchmark` supports (?:three|four|five|six|seven) opt-in modes/i);
  assert.match(readme, /### Matched acceptance comparison \(4C\) and rollback/);
  assert.match(readme, /scripts\/acceptance-comparison\.mjs/);
  const acReadmeSec = readme.split('### Matched acceptance comparison (4C) and rollback')[1]?.split(/\r?\n## /)[0] ?? '';
  assert.match(acReadmeSec, /rollback|roll back/i);
  assert.match(acReadmeSec, /experimental/i);
  assert.match(acReadmeSec, /old readers|existing reports|exported reports/i);

  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  assert.match(agents, /scripts\/acceptance-comparison\.mjs/);
  assert.match(agents, /references\/acceptance-comparison\.md/);
  assert.match(agents, /acceptance comparison[^\n]*rollback|rollback[^\n]*acceptance/i);

  // 4. Three packaged manifests and both registries bumped above predecessor and in sync.
  const claudeMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const codexMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'), 'utf8'));
  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version);
  assert.ok(semverGt(claudeMarket.metadata.version, '0.20.9'), 'marketplace metadata.version must be bumped above 0.20.9');

  for (const [pluginName, prevVersion] of [
    ['mstack-benchmark', '0.1.2'],
    ['mstack-auto', '0.1.12']
  ]) {
    const cc = claudeMarket.plugins.find((p) => p.name === pluginName);
    const cx = codexMarket.plugins.find((p) => p.name === pluginName);
    assert.ok(cc && cx, `missing registry entry for ${pluginName}`);
    assert.equal(cc.version, cx.version);
    assert.ok(semverGt(cc.version, prevVersion), `${pluginName} must be bumped above ${prevVersion}`);
    for (const hostDir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const m = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'plugins', pluginName, hostDir, 'plugin.json'), 'utf8')
      );
      assert.equal(m.version, cc.version, `${pluginName} ${hostDir} version mismatch`);
      if (pluginName === 'mstack-benchmark') {
        assert.match(m.description, /acceptance/i, `${pluginName} ${hostDir} description should mention acceptance comparison`);
      }
    }
  }

  // 5. Static skill check and private-data scan pass on both changed skills/plugins.
  for (const dir of [SKILL_DIR, AUTO_SKILL_DIR]) {
    const checkRes = spawnSync(process.execPath, [CHECK_SKILL_SCRIPT, dir], { encoding: 'utf8' });
    assert.equal(checkRes.status, 0, `check-skill failed for ${dir}:\n${checkRes.stdout}${checkRes.stderr}`);
  }
  for (const target of [
    path.join(SKILL_DIR, 'SKILL.md'),
    path.join(SKILL_DIR, 'references/acceptance-comparison.md'),
    path.join(SKILL_DIR, 'scripts/acceptance-comparison.mjs'),
    path.join(SKILL_DIR, 'evals/acceptance-comparison'),
    path.join(REPO_ROOT, 'plugins/mstack-auto'),
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'AGENTS.md')
  ]) {
    const scanRes = spawnSync(process.execPath, [SCAN_PRIVATE_SCRIPT, target], { encoding: 'utf8' });
    assert.equal(scanRes.status, 0, `scan-private failed for ${target}:\n${scanRes.stdout}${scanRes.stderr}`);
  }
});

test('packages: benchmark and router acceptance-comparison evals scaffold safely, refuse collisions, and Quick synthetic fixture fails below target despite gain', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-eval-pkg-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  // 1. mstack-benchmark eval scaffold, files, collision refusal, and direct CLI execution.
  const benchEvalDir = path.join(SKILL_DIR, 'evals/acceptance-comparison');
  for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
    assert.ok(fs.existsSync(path.join(benchEvalDir, rel)), `mstack-benchmark eval missing ${rel}`);
  }
  const benchPlace = path.join(benchEvalDir, 'place-files.sh');
  assert.ok((fs.statSync(benchPlace).mode & 0o111) !== 0, 'mstack-benchmark place-files.sh must be executable');
  const benchWork = path.join(sandbox, 'bench-eval-work');
  fs.mkdirSync(benchWork, { recursive: true });
  const benchScaff1 = spawnSync('bash', [benchPlace], { cwd: benchWork, encoding: 'utf8' });
  assert.equal(benchScaff1.status, 0, benchScaff1.stderr);
  assert.ok(fs.existsSync(path.join(benchWork, 'terms.json')));
  assert.ok(fs.existsSync(path.join(benchWork, 'attempts.json')));

  // Collision refusal: running place-files.sh a second time in the same dir must refuse early without overwriting.
  const termsBefore = fs.readFileSync(path.join(benchWork, 'terms.json'), 'utf8');
  const benchScaff2 = spawnSync('bash', [benchPlace], { cwd: benchWork, encoding: 'utf8' });
  assert.notEqual(benchScaff2.status, 0, 'mstack-benchmark place-files.sh must refuse early on collision');
  assert.equal(fs.readFileSync(path.join(benchWork, 'terms.json'), 'utf8'), termsBefore);

  // Run the synthetic Quick fixture through freeze + compare: expect FAIL (exit 1, below target) despite baseline gain!
  const freezeRes = runCli(['freeze'], termsBefore);
  assert.equal(freezeRes.status, 0, freezeRes.stderr);
  const frozen = JSON.parse(freezeRes.stdout);
  assert.equal(frozen.terms.preset, 'Quick');
  assert.equal(frozen.terms.source, 'replay');
  const rawAttempts = JSON.parse(fs.readFileSync(path.join(benchWork, 'attempts.json'), 'utf8'));
  const boundAttempts = rawAttempts.map((a) => ({ ...a, termsDigest: frozen.termsDigest }));
  const cmpRes = runCli(
    ['compare'],
    JSON.stringify({ terms: frozen.terms, termsDigest: frozen.termsDigest, attempts: boundAttempts })
  );
  assert.equal(cmpRes.status, 1, `Quick eval fixture must fail below target (exit 1), got ${cmpRes.status}: ${cmpRes.stderr}`);
  const cmpOut = JSON.parse(cmpRes.stdout);
  assert.equal(cmpOut.status, 'FAIL');
  assert.equal(cmpOut.verdict, 'below target');
  assert.ok(cmpOut.metrics.candidate.hits > cmpOut.metrics.baseline.hits, 'Quick fixture must show detection gain');
  assert.ok(cmpOut.metrics.candidate.addedObligations >= 1, 'Quick fixture must include fabricated enforced obligation');

  // 2. mstack-auto eval scaffold, files, first-line routing grader, and collision refusal.
  const autoEvalDir = path.join(AUTO_SKILL_DIR, 'evals/acceptance-comparison');
  for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
    assert.ok(fs.existsSync(path.join(autoEvalDir, rel)), `mstack-auto eval missing ${rel}`);
  }
  const autoYaml = fs.readFileSync(path.join(autoEvalDir, 'case.yaml'), 'utf8');
  const autoPrompt = fs.readFileSync(path.join(autoEvalDir, 'prompt.md'), 'utf8');
  const autoGrader = fs.readFileSync(path.join(autoEvalDir, 'graders/01-outcome.md'), 'utf8');
  const autoPlace = path.join(autoEvalDir, 'place-files.sh');
  assert.ok((fs.statSync(autoPlace).mode & 0o111) !== 0, 'mstack-auto place-files.sh must be executable');
  assert.match(autoYaml, /^schema_version:\s*"1\.1"/m);
  assert.match(autoYaml, /^name:\s*acceptance-comparison\s*$/m);
  assert.match(autoYaml, /mstack-auto/);
  assert.match(autoYaml, /mstack-benchmark/);
  assert.match(autoPrompt, /Start the mstack-auto skill with this prompt:/);
  assert.match(autoGrader, /^type:\s*llm$/m);
  assert.match(autoGrader, /first line[^\n]*`mstack-auto: mstack-benchmark, because `/i);
  assert.match(autoGrader, /mstack-code-review/);
  assert.doesNotMatch(fs.readFileSync(autoPlace, 'utf8'), /mstack-benchmark\/skills|\.\.\//);

  const autoWork = path.join(sandbox, 'auto-eval-work');
  fs.mkdirSync(autoWork, { recursive: true });
  const autoScaff1 = spawnSync('bash', [autoPlace], { cwd: autoWork, encoding: 'utf8' });
  assert.equal(autoScaff1.status, 0, autoScaff1.stderr);
  assert.ok(fs.existsSync(path.join(autoWork, 'terms.json')));
  const autoTermsBefore = fs.readFileSync(path.join(autoWork, 'terms.json'), 'utf8');
  const autoScaff2 = spawnSync('bash', [autoPlace], { cwd: autoWork, encoding: 'utf8' });
  assert.notEqual(autoScaff2.status, 0, 'mstack-auto place-files.sh must refuse early on collision');
  assert.equal(fs.readFileSync(path.join(autoWork, 'terms.json'), 'utf8'), autoTermsBefore);
});

test('packages: copy and symlink installs run freeze/compare with zero client dispatch, rollback keeps exports and old scoring intact, and 1-reviewer specialization stays unaffected', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-install-pkg-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const sentinelBin = path.join(sandbox, 'sentinel-bin');
  const sentinelLog = path.join(sandbox, 'clients.log');
  fs.mkdirSync(sentinelBin, { recursive: true });
  for (const cli of ['claude', 'codex', 'agy']) {
    fs.writeFileSync(
      path.join(sentinelBin, cli),
      `#!/usr/bin/env bash\necho "${cli} $*" >> "${sentinelLog}"\nexit 99\n`,
      { mode: 0o755 }
    );
  }

  const copyDir = path.join(sandbox, 'copy-skill');
  fs.cpSync(SKILL_DIR, copyDir, { recursive: true });
  fs.rmSync(path.join(copyDir, 'evals'), { recursive: true, force: true });

  const symDir = path.join(sandbox, 'symlink-skill');
  fs.symlinkSync(copyDir, symDir, 'dir');

  const payload = buildPassingFixture({ baselineHitsTarget: 10, candidateHitsTarget: 13 });
  const payloadStr = JSON.stringify(payload);
  const termsStr = JSON.stringify(payload.terms);

  const exportDir = path.join(sandbox, 'exports');
  fs.mkdirSync(exportDir, { mode: 0o700 });
  fs.chmodSync(exportDir, 0o700);

  for (const [label, installDir] of [
    ['copy', copyDir],
    ['symlink', symDir]
  ]) {
    const fakeHome = path.join(sandbox, `home-${label}`);
    fs.mkdirSync(fakeHome, { recursive: true });
    const env = {
      PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}`,
      HOME: fakeHome,
      USERPROFILE: fakeHome
    };
    const script = path.join(installDir, 'scripts/acceptance-comparison.mjs');
    const fr = spawnSync(process.execPath, [script, 'freeze'], {
      cwd: installDir,
      env,
      input: termsStr,
      encoding: 'utf8'
    });
    assert.equal(fr.status, 0, `${label} freeze failed: ${fr.stderr}`);
    assert.equal(JSON.parse(fr.stdout).termsDigest, payload.termsDigest);

    const outPath = path.join(exportDir, `report-${label}.json`);
    const cr = spawnSync(process.execPath, [script, 'compare', '--out', outPath], {
      cwd: installDir,
      env,
      input: payloadStr,
      encoding: 'utf8'
    });
    assert.equal(cr.status, 0, `${label} compare failed: ${cr.stderr}`);
    assert.equal(fs.readFileSync(outPath, 'utf8'), cr.stdout);
    assert.equal(fs.existsSync(path.join(fakeHome, '.mstack')), false, `${label}: 4C must write no 1B history`);
  }

  // Rollback simulation: disable/remove 4C script in an isolated copy and verify old 1A scoring still runs
  // identically while prior exported 4C report bytes stay completely unchanged.
  const copyExportPath = path.join(exportDir, 'report-copy.json');
  const exportBytesBeforeRollback = fs.readFileSync(copyExportPath);
  const rollbackDir = path.join(sandbox, 'rollback-skill');
  fs.cpSync(copyDir, rollbackDir, { recursive: true });
  fs.rmSync(path.join(rollbackDir, 'scripts/acceptance-comparison.mjs'));
  fs.rmSync(path.join(rollbackDir, 'references/acceptance-comparison.md'));

  const rollbackHome = path.join(sandbox, 'home-rollback');
  fs.mkdirSync(rollbackHome, { recursive: true });
  const rollbackScore = spawnSync(
    process.execPath,
    ['scripts/score.mjs', '--case', '01-boundary-conditions', '--reviews', 'examples/reviews.json', '--format', 'json'],
    {
      cwd: rollbackDir,
      env: {
        PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}`,
        HOME: rollbackHome,
        USERPROFILE: rollbackHome
      },
      encoding: 'utf8'
    }
  );
  assert.equal(rollbackScore.status, 0, rollbackScore.stderr);
  assert.equal(JSON.parse(rollbackScore.stdout).status, 'complete');
  assert.deepEqual(
    fs.readFileSync(copyExportPath),
    exportBytesBeforeRollback,
    'Rollback old scoring run must leave prior exported 4C report bytes unchanged'
  );
  assert.equal(fs.existsSync(path.join(rollbackHome, '.mstack')), false);

  // Compatibility check: single-reviewer specialization fallback in mstack-code-review remains unaffected.
  const diffPath = path.join(sandbox, 'compat.diff');
  fs.writeFileSync(diffPath, 'diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-a\n+b\n');
  const specRes = spawnSync(process.execPath, [CODE_REVIEW_SPECIALIZE, diffPath, 'codex'], {
    cwd: sandbox,
    encoding: 'utf8'
  });
  assert.equal(specRes.status, 0, specRes.stderr);
  assert.deepEqual(JSON.parse(specRes.stdout), {
    mode: 'general',
    assignments: [{ vendor: 'codex', focus: [] }]
  });

  // Zero unauthorized external client dispatch throughout.
  assert.equal(fs.existsSync(sentinelLog), false, '4C packaging checks must never launch external clients');
});

function runSlowPipeReader(sandboxDir, tag, args, input, options = {}) {
  const inFile = path.join(sandboxDir, `pipe-in-${tag}.json`);
  const outFile = path.join(sandboxDir, `pipe-out-${tag}.json`);
  const errFile = path.join(sandboxDir, `pipe-err-${tag}.txt`);
  fs.writeFileSync(inFile, input, 'utf8');
  const scriptPath = options.scriptPath ?? SCRIPT_PATH;
  const bashScript = [
    'node_bin="$1"; script_path="$2"; in_file="$3"; out_file="$4"; err_file="$5"; shift 5',
    '"$node_bin" "$script_path" "$@" < "$in_file" 2> "$err_file" | (sleep 0.15; cat > "$out_file")',
    'exit "${PIPESTATUS[0]}"'
  ].join('\n');
  const res = spawnSync(
    'bash',
    ['-c', bashScript, '_', process.execPath, scriptPath, inFile, outFile, errFile, ...args],
    {
      cwd: options.cwd ?? SKILL_DIR,
      env: options.env ?? process.env,
      encoding: 'utf8'
    }
  );
  return {
    status: res.status,
    stdout: fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '',
    stderr: fs.existsSync(errFile) ? fs.readFileSync(errFile, 'utf8') : ''
  };
}

test('grid: simulated EOF on fs.readSync(0) ends stdin cleanly while other read errors still exit 2', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-stdin-eof-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const terms = makeTerms({ preset: 'Quick' });
  const expectedDigest = freezeViaCli(terms).termsDigest;
  const payload = JSON.stringify(terms);

  const makePreload = (fileName, errCode) => {
    const p = path.join(sandbox, fileName);
    fs.writeFileSync(
      p,
      [
        "import fs from 'node:fs';",
        'const origReadSync = fs.readSync;',
        'fs.readSync = function patchedReadSync(fd, buffer, offset, length, position) {',
        '  const n = origReadSync.call(this, fd, buffer, offset, length, position);',
        '  if (fd === 0 && n === 0) {',
        `    const err = new Error(${JSON.stringify(errCode)});`,
        `    err.code = ${JSON.stringify(errCode)};`,
        '    throw err;',
        '  }',
        '  return n;',
        '};',
        ''
      ].join('\n')
    );
    return p;
  };

  // Simulated Windows-style EOF at end of pipe succeeds with exit 0.
  const eofPreload = makePreload('eof-preload.mjs', 'EOF');
  const eofRes = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(eofPreload).href, SCRIPT_PATH, 'freeze'],
    { cwd: SKILL_DIR, input: payload, encoding: 'utf8' }
  );
  assert.equal(eofRes.status, 0, `EOF on stdin readSync must exit 0: ${eofRes.stderr}`);
  assert.equal(JSON.parse(eofRes.stdout).termsDigest, expectedDigest);

  // Other readSync errors (such as EIO) must still fail closed with exit 2 and empty stdout.
  const eioPreload = makePreload('eio-preload.mjs', 'EIO');
  const eioRes = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(eioPreload).href, SCRIPT_PATH, 'freeze'],
    { cwd: SKILL_DIR, input: payload, encoding: 'utf8' }
  );
  assert.equal(eioRes.status, 2, 'non-EOF stdin readSync error must exit 2');
  assert.equal(eioRes.stdout, '');
  assert.equal(eioRes.stderr, 'INVALID\n');
});

test('export: slow-reader pipes beyond 64 KiB flush complete JSON for Full freeze and Full compare across exits 0, 1 and 3 with --out equality', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-pipe-flush-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const privDir = path.join(sandbox, 'priv');
  fs.mkdirSync(privDir, { mode: 0o700 });
  fs.chmodSync(privDir, 0o700);

  // Build Full terms with 128 scenarios per case so freeze output exceeds 64 KiB (~78 KiB).
  const manyScenarios = Array.from({ length: 128 }, (_, i) => `R100000000-S${1000 + i}`);
  const fullPassPayload = buildPassingFixture({
    preset: 'Full',
    plantedCount: 10,
    cleanCount: 20,
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeCase: (c) => ({ ...c, scenarios: manyScenarios })
  });

  // 1. Full freeze > 64 KiB through slow-reader pipe matches direct file output byte-for-byte.
  const freezeInput = JSON.stringify(fullPassPayload.terms);
  const freezeFileOut = path.join(sandbox, 'freeze-direct.json');
  const fdFreeze = fs.openSync(freezeFileOut, 'w');
  const freezeDirect = spawnSync(process.execPath, [SCRIPT_PATH, 'freeze'], {
    cwd: SKILL_DIR,
    input: freezeInput,
    stdio: ['pipe', fdFreeze, 'pipe']
  });
  fs.closeSync(fdFreeze);
  assert.equal(freezeDirect.status, 0);
  const freezeFileBytes = fs.readFileSync(freezeFileOut, 'utf8');
  assert.ok(Buffer.byteLength(freezeFileBytes, 'utf8') > 65536, 'Full freeze must exceed 64 KiB pipe buffer');

  const freezePipe = runSlowPipeReader(sandbox, 'freeze', ['freeze'], freezeInput);
  assert.equal(freezePipe.status, 0, freezePipe.stderr);
  assert.equal(
    Buffer.byteLength(freezePipe.stdout, 'utf8'),
    Buffer.byteLength(freezeFileBytes, 'utf8'),
    'Full freeze piped stdout byte count must match direct file output'
  );
  assert.equal(freezePipe.stdout, freezeFileBytes, 'Full freeze piped stdout must not truncate');
  assert.equal(JSON.parse(freezePipe.stdout).termsDigest, fullPassPayload.termsDigest);

  // 2. Full compare exit 0 (PASS, 10->13, 20 clean controls) > 64 KiB with --out equality.
  const outPass = path.join(privDir, 'full-pass.json');
  const cmpPassPipe = runSlowPipeReader(sandbox, 'pass', ['compare', '--out', outPass], JSON.stringify(fullPassPayload));
  assert.equal(cmpPassPipe.status, 0, cmpPassPipe.stderr);
  assert.ok(Buffer.byteLength(cmpPassPipe.stdout, 'utf8') > 65536, 'Full compare PASS output must exceed 64 KiB');
  assert.equal(cmpPassPipe.stdout, fs.readFileSync(outPass, 'utf8'), 'PASS piped stdout must match --out bytes');
  assert.equal(JSON.parse(cmpPassPipe.stdout).status, 'PASS');

  // 3. Full compare exit 1 (FAIL, 1 of 19 clean controls alerted) > 64 KiB with --out equality.
  const fullFailPayload = buildPassingFixture({
    preset: 'Full',
    plantedCount: 11,
    cleanCount: 19,
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeCase: (c) => ({ ...c, scenarios: manyScenarios }),
    customizeAttempt: (att, c, r) =>
      c.id === 'case-12' && r === 1
        ? { ...att, candidate: { ...att.candidate, falseFindings: 1 } }
        : att
  });
  const outFail = path.join(privDir, 'full-fail.json');
  const cmpFailPipe = runSlowPipeReader(sandbox, 'fail', ['compare', '--out', outFail], JSON.stringify(fullFailPayload));
  assert.equal(cmpFailPipe.status, 1, cmpFailPipe.stderr);
  assert.ok(Buffer.byteLength(cmpFailPipe.stdout, 'utf8') > 65536, 'Full compare FAIL output must exceed 64 KiB');
  assert.equal(cmpFailPipe.stdout, fs.readFileSync(outFail, 'utf8'), 'FAIL piped stdout must match --out bytes');
  assert.equal(JSON.parse(cmpFailPipe.stdout).status, 'FAIL');

  // 4. Full compare exit 3 (INCONCLUSIVE, replay) > 64 KiB with --out equality.
  const fullIncPayload = buildPassingFixture({
    preset: 'Full',
    plantedCount: 10,
    cleanCount: 20,
    source: 'replay',
    baselineHitsTarget: 10,
    candidateHitsTarget: 13,
    customizeCase: (c) => ({ ...c, scenarios: manyScenarios })
  });
  const outInc = path.join(privDir, 'full-inc.json');
  const cmpIncPipe = runSlowPipeReader(sandbox, 'inc', ['compare', '--out', outInc], JSON.stringify(fullIncPayload));
  assert.equal(cmpIncPipe.status, 3, cmpIncPipe.stderr);
  assert.ok(Buffer.byteLength(cmpIncPipe.stdout, 'utf8') > 65536, 'Full compare INCONCLUSIVE output must exceed 64 KiB');
  assert.equal(cmpIncPipe.stdout, fs.readFileSync(outInc, 'utf8'), 'INCONCLUSIVE piped stdout must match --out bytes');
  assert.equal(JSON.parse(cmpIncPipe.stdout).status, 'INCONCLUSIVE');
});

test('packages: docs use user working directory with quoted script path, separate --out commands, freeze exit-0 clarity, spaced paths and read-only skill copy', (t) => {
  const refDoc = fs.readFileSync(path.join(SKILL_DIR, 'references/acceptance-comparison.md'), 'utf8');
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const acReadmeSec = readme.split('### Matched acceptance comparison (4C) and rollback')[1]?.split(/\r?\n## /)[0] ?? '';

  // Neither reference nor README may tell users to run from the skill folder while redirecting relative files,
  // nor place literal bracketed [--out ...] inside a fenced bash block.
  assert.doesNotMatch(refDoc, /Invoke the script from the installed `mstack-benchmark` skill folder/i);
  assert.doesNotMatch(acReadmeSec, /From the installed `mstack-benchmark` skill folder:/i);
  for (const [label, doc] of [
    ['references/acceptance-comparison.md', refDoc],
    ['README.md 4C section', acReadmeSec]
  ]) {
    const bashBlocks = [...doc.matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
    assert.ok(bashBlocks.length >= 1, `${label} must include a runnable bash command block`);
    for (const block of bashBlocks) {
      assert.doesNotMatch(block, /\[--out\b/, `${label} bash block must not use literal [--out ...] syntax`);
      assert.match(block, /node "<skill-folder>\/scripts\/acceptance-comparison\.mjs" freeze < /, `${label} must quote <skill-folder> for freeze`);
      assert.match(block, /node "<skill-folder>\/scripts\/acceptance-comparison\.mjs" compare < /, `${label} must quote <skill-folder> for stdout compare`);
      assert.match(block, /node "<skill-folder>\/scripts\/acceptance-comparison\.mjs" compare --out "<abs-report\.json>" < /, `${label} must show separate valid --out command`);
      const syn = spawnSync('bash', ['-n'], { input: block, encoding: 'utf8' });
      assert.equal(syn.status, 0, `${label} bash block failed bash -n: ${syn.stderr}`);
    }
  }
  assert.match(refDoc, /`freeze`[^\n]*exit(?:s| code)? `0`[^\n]*validated terms only|exit `0`[^\n]*`freeze`[^\n]*validated terms/i);
  assert.match(refDoc, /OUTPUT_FAILED/);
  assert.match(refDoc, /partial stdout is untrusted/i);
  assert.match(acReadmeSec, /OUTPUT_FAILED/);
  assert.match(acReadmeSec, /partial stdout is untrusted/i);

  // Exercise quoted invocation from a user working directory with spaces in both skill path and workspace paths,
  // against a read-only installed skill copy.
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-ro-spaced-')));
  const roSkillDir = path.join(sandbox, 'installed skill dir');
  const userWorkDir = path.join(sandbox, 'user workspace dir');
  const exportDir = path.join(sandbox, 'private export dir');
  const chmodRecursive = (dirPath, dirMode, fileMode) => {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        chmodRecursive(full, dirMode, fileMode);
        fs.chmodSync(full, dirMode);
      } else {
        fs.chmodSync(full, fileMode);
      }
    }
    fs.chmodSync(dirPath, dirMode);
  };
  t.after(() => {
    if (fs.existsSync(roSkillDir)) {
      chmodRecursive(roSkillDir, 0o755, 0o644);
    }
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  fs.cpSync(SKILL_DIR, roSkillDir, { recursive: true });
  fs.rmSync(path.join(roSkillDir, 'evals'), { recursive: true, force: true });
  chmodRecursive(roSkillDir, 0o555, 0o444);

  fs.mkdirSync(userWorkDir, { recursive: true });
  fs.mkdirSync(exportDir, { mode: 0o700 });
  fs.chmodSync(exportDir, 0o700);

  const payload = buildPassingFixture({ baselineHitsTarget: 10, candidateHitsTarget: 13 });
  const termsFile = path.join(userWorkDir, 'my terms.json');
  const inputFile = path.join(userWorkDir, 'my input.json');
  const outFile = path.join(exportDir, 'my report.json');
  fs.writeFileSync(termsFile, JSON.stringify(payload.terms));
  fs.writeFileSync(inputFile, JSON.stringify(payload));

  const freezeCmd = spawnSync(
    'bash',
    ['-c', 'node "$1/scripts/acceptance-comparison.mjs" freeze < "$2"', '_', roSkillDir, 'my terms.json'],
    { cwd: userWorkDir, encoding: 'utf8' }
  );
  assert.equal(freezeCmd.status, 0, freezeCmd.stderr);
  assert.equal(JSON.parse(freezeCmd.stdout).termsDigest, payload.termsDigest);

  const cmpStdoutCmd = spawnSync(
    'bash',
    ['-c', 'node "$1/scripts/acceptance-comparison.mjs" compare < "$2"', '_', roSkillDir, 'my input.json'],
    { cwd: userWorkDir, encoding: 'utf8' }
  );
  assert.equal(cmpStdoutCmd.status, 0, cmpStdoutCmd.stderr);
  assert.equal(JSON.parse(cmpStdoutCmd.stdout).status, 'PASS');

  const cmpOutCmd = spawnSync(
    'bash',
    ['-c', 'node "$1/scripts/acceptance-comparison.mjs" compare --out "$3" < "$2"', '_', roSkillDir, 'my input.json', outFile],
    { cwd: userWorkDir, encoding: 'utf8' }
  );
  assert.equal(cmpOutCmd.status, 0, cmpOutCmd.stderr);
  assert.equal(fs.readFileSync(outFile, 'utf8'), cmpOutCmd.stdout);
});

test('packages: both acceptance-comparison place-files.sh scripts refuse dangling symlinks and partial collisions with noclobber', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-dangling-link-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const evalScripts = [
    ['mstack-benchmark', path.join(SKILL_DIR, 'evals/acceptance-comparison/place-files.sh')],
    ['mstack-auto', path.join(AUTO_SKILL_DIR, 'evals/acceptance-comparison/place-files.sh')]
  ];

  for (const [label, scriptPath] of evalScripts) {
    const scriptText = fs.readFileSync(scriptPath, 'utf8');
    assert.match(scriptText, /-L\b/, `${label} place-files.sh must check -L for dangling symlinks`);
    assert.match(scriptText, /^(?:set -[a-zA-Z]*C[a-zA-Z]*|set -o noclobber)\r?$/m, `${label} place-files.sh must enable noclobber`);

    // 1. Dangling symlink at terms.json: must fail, preserve symlink, not create target, not write attempts.json.
    const d1 = path.join(sandbox, `${label}-dangling-terms`);
    fs.mkdirSync(d1, { recursive: true });
    const missing1 = path.join(sandbox, `${label}-missing-terms-target.json`);
    const link1 = path.join(d1, 'terms.json');
    fs.symlinkSync(missing1, link1);
    const res1 = spawnSync('bash', [scriptPath], { cwd: d1, encoding: 'utf8' });
    assert.notEqual(res1.status, 0, `${label}: dangling terms.json symlink must be refused`);
    assert.equal(fs.lstatSync(link1).isSymbolicLink(), true, `${label}: dangling terms.json symlink must remain intact`);
    assert.equal(fs.readlinkSync(link1), missing1);
    assert.equal(fs.existsSync(missing1), false, `${label}: dangling symlink target must not be created`);
    assert.equal(fs.existsSync(path.join(d1, 'attempts.json')), false, `${label}: must not write attempts.json on refusal`);

    // 2. Dangling symlink at attempts.json: must fail, preserve symlink, not create target, not write terms.json.
    const d2 = path.join(sandbox, `${label}-dangling-attempts`);
    fs.mkdirSync(d2, { recursive: true });
    const missing2 = path.join(sandbox, `${label}-missing-attempts-target.json`);
    const link2 = path.join(d2, 'attempts.json');
    fs.symlinkSync(missing2, link2);
    const res2 = spawnSync('bash', [scriptPath], { cwd: d2, encoding: 'utf8' });
    assert.notEqual(res2.status, 0, `${label}: dangling attempts.json symlink must be refused`);
    assert.equal(fs.lstatSync(link2).isSymbolicLink(), true, `${label}: dangling attempts.json symlink must remain intact`);
    assert.equal(fs.readlinkSync(link2), missing2);
    assert.equal(fs.existsSync(missing2), false, `${label}: dangling attempts target must not be created`);
    assert.equal(fs.existsSync(path.join(d2, 'terms.json')), false, `${label}: must not write terms.json on refusal`);

    // 3. Existing regular file at attempts.json only: must fail, preserve bytes, not write terms.json.
    const d3 = path.join(sandbox, `${label}-existing-attempts`);
    fs.mkdirSync(d3, { recursive: true });
    const existingAttempts = path.join(d3, 'attempts.json');
    fs.writeFileSync(existingAttempts, '{"keep":"me"}\n');
    const res3 = spawnSync('bash', [scriptPath], { cwd: d3, encoding: 'utf8' });
    assert.notEqual(res3.status, 0, `${label}: existing attempts.json must be refused`);
    assert.equal(fs.readFileSync(existingAttempts, 'utf8'), '{"keep":"me"}\n');
    assert.equal(fs.existsSync(path.join(d3, 'terms.json')), false, `${label}: must not write terms.json when attempts.json collides`);
  }
});

function runWithClosedPipes(args, input, { closeStdout = true, closeStderr = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT_PATH, ...args], {
      cwd: SKILL_DIR,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stderr = '';
    const waitClosed = [];
    if (closeStdout) {
      waitClosed.push(
        new Promise((res) => {
          if (child.stdout.closed) return res();
          child.stdout.once('close', res);
        })
      );
      child.stdout.destroy();
    } else {
      child.stdout.resume();
    }
    if (closeStderr) {
      waitClosed.push(
        new Promise((res) => {
          if (child.stderr.closed) return res();
          child.stderr.once('close', res);
        })
      );
      child.stderr.destroy();
    } else {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
    }
    child.on('error', reject);
    child.on('close', (status, signal) => resolve({ status, signal, stderr }));
    Promise.all(waitClosed).then(() => {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }, reject);
  });
}

test('export: closed stdout reader exits 4 with generic OUTPUT_FAILED across freeze and compare, survives closed stderr, and keeps published --out intact', async (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-closed-stdout-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const passPayload = buildPassingFixture({ baselineHitsTarget: 10, candidateHitsTarget: 13 });
  const failPayload = buildPassingFixture({ baselineHitsTarget: 10, candidateHitsTarget: 12 });
  const incPayload = buildPassingFixture({ source: 'replay', baselineHitsTarget: 10, candidateHitsTarget: 13 });

  const termsText = JSON.stringify(passPayload.terms);
  const passText = JSON.stringify(passPayload);
  const failText = JSON.stringify(failPayload);
  const incText = JSON.stringify(incPayload);

  const baselinePassOut = runCli(['compare'], passText);
  assert.equal(baselinePassOut.status, 0, baselinePassOut.stderr);

  // Preclosed stdout on freeze exits 4 with a single generic OUTPUT_FAILED line.
  const freezeClosed = await runWithClosedPipes(['freeze'], termsText);
  assert.equal(freezeClosed.status, 4);
  assert.equal(freezeClosed.signal, null);
  assert.equal(freezeClosed.stderr, 'OUTPUT_FAILED\n');

  // Preclosed stdout and stderr on freeze still exits 4.
  const freezeBothClosed = await runWithClosedPipes(['freeze'], termsText, { closeStderr: true });
  assert.equal(freezeBothClosed.status, 4);
  assert.equal(freezeBothClosed.signal, null);

  // Preclosed stdout on compare without --out exits 4 across PASS, FAIL and INCONCLUSIVE verdicts.
  for (const [label, body] of [
    ['PASS', passText],
    ['FAIL', failText],
    ['INCONCLUSIVE', incText]
  ]) {
    const res = await runWithClosedPipes(['compare'], body);
    assert.equal(res.status, 4, `${label} compare with closed stdout must exit 4`);
    assert.equal(res.signal, null);
    assert.equal(res.stderr, 'OUTPUT_FAILED\n');
  }

  // Preclosed stdout and stderr on compare without --out still exits 4.
  const cmpBothClosed = await runWithClosedPipes(['compare'], passText, { closeStderr: true });
  assert.equal(cmpBothClosed.status, 4);
  assert.equal(cmpBothClosed.signal, null);

  // Closed stderr must not alter exit 2 on invalid input, and export refusal keeps EXPORT_FAILED.
  const invalidClosedErr = await runWithClosedPipes(['freeze'], '{bad', {
    closeStdout: false,
    closeStderr: true
  });
  assert.equal(invalidClosedErr.status, 2);
  const exportRefusedClosedOut = await runWithClosedPipes(['compare', '--out', 'relative.json'], passText);
  assert.equal(exportRefusedClosedOut.status, 4);
  assert.equal(exportRefusedClosedOut.stderr, 'EXPORT_FAILED verdict=eligible\n');

  if (process.platform !== 'win32') {
    const privDir = path.join(sandbox, 'priv');
    fs.mkdirSync(privDir, { mode: 0o700 });
    fs.chmodSync(privDir, 0o700);

    // Preclosed stdout on compare --out exits 4, prints OUTPUT_FAILED, and keeps published file intact.
    const out1 = path.join(privDir, 'closed-out.json');
    const cmpOutClosed = await runWithClosedPipes(['compare', '--out', out1], passText);
    assert.equal(cmpOutClosed.status, 4);
    assert.equal(cmpOutClosed.signal, null);
    assert.equal(cmpOutClosed.stderr, 'OUTPUT_FAILED\n');
    assert.equal(fs.readFileSync(out1, 'utf8'), baselinePassOut.stdout);
    assert.equal(fs.statSync(out1).mode & 0o777, 0o600);

    // Preclosed stdout and stderr on compare --out still exits 4 and keeps published file intact.
    const out2 = path.join(privDir, 'closed-both.json');
    const cmpOutBothClosed = await runWithClosedPipes(['compare', '--out', out2], passText, { closeStderr: true });
    assert.equal(cmpOutBothClosed.status, 4);
    assert.equal(cmpOutBothClosed.signal, null);
    assert.equal(fs.readFileSync(out2, 'utf8'), baselinePassOut.stdout);
    assert.equal(fs.statSync(out2).mode & 0o777, 0o600);

    // Early-closing reader (| head -c 1) on >64 KiB Full outputs for freeze and compare (with and without --out).
    const manyScenarios = Array.from({ length: 128 }, (_, i) => `R100000000-S${1000 + i}`);
    const fullPassPayload = buildPassingFixture({
      preset: 'Full',
      plantedCount: 10,
      cleanCount: 20,
      baselineHitsTarget: 10,
      candidateHitsTarget: 13,
      customizeCase: (c) => ({ ...c, scenarios: manyScenarios })
    });
    const fullTermsFile = path.join(sandbox, 'full-terms.json');
    const fullCompareFile = path.join(sandbox, 'full-compare.json');
    fs.writeFileSync(fullTermsFile, JSON.stringify(fullPassPayload.terms), 'utf8');
    fs.writeFileSync(fullCompareFile, JSON.stringify(fullPassPayload), 'utf8');

    const runHeadPipe = (tag, args, inFile) => {
      const outFile = path.join(sandbox, `head-out-${tag}.txt`);
      const errFile = path.join(sandbox, `head-err-${tag}.txt`);
      const bashScript = [
        'node_bin="$1"; script_path="$2"; in_file="$3"; out_file="$4"; err_file="$5"; shift 5',
        '"$node_bin" "$script_path" "$@" < "$in_file" 2> "$err_file" | head -c 1 > "$out_file"',
        'exit "${PIPESTATUS[0]}"'
      ].join('\n');
      const res = spawnSync(
        'bash',
        ['-c', bashScript, '_', process.execPath, SCRIPT_PATH, inFile, outFile, errFile, ...args],
        { cwd: SKILL_DIR, encoding: 'utf8' }
      );
      return {
        status: res.status,
        stdout: fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '',
        stderr: fs.existsSync(errFile) ? fs.readFileSync(errFile, 'utf8') : ''
      };
    };

    // A real OS pipe may fit the entire payload before head closes (exit 0, empty stderr)
    // or hit EPIPE mid-write (exit 4, OUTPUT_FAILED); both must still deliver 1 byte to head.
    const assertHeadPipeOutcome = (label, res) => {
      assert.equal(Buffer.byteLength(res.stdout, 'utf8'), 1, `${label}: expected 1 byte to reach head`);
      if (res.status === 4) {
        assert.equal(res.stderr, 'OUTPUT_FAILED\n', `${label}: exit 4 must emit OUTPUT_FAILED`);
      } else if (res.status === 0) {
        assert.equal(res.stderr, '', `${label}: exit 0 must emit empty stderr`);
      } else {
        assert.fail(
          `${label}: expected exit 4 (OUTPUT_FAILED) or 0 (empty stderr), got exit ${res.status} with stderr ${JSON.stringify(res.stderr)}`
        );
      }
    };

    const headFreeze = runHeadPipe('freeze', ['freeze'], fullTermsFile);
    assertHeadPipeOutcome('Full freeze | head -c 1', headFreeze);

    const headCompare = runHeadPipe('compare', ['compare'], fullCompareFile);
    assertHeadPipeOutcome('Full compare | head -c 1', headCompare);

    const outFull = path.join(privDir, 'full-head-out.json');
    const headCompareOut = runHeadPipe('compare-out', ['compare', '--out', outFull], fullCompareFile);
    assertHeadPipeOutcome('Full compare --out | head -c 1', headCompareOut);
    const savedFull = fs.readFileSync(outFull, 'utf8');
    assert.ok(Buffer.byteLength(savedFull, 'utf8') > 65536);
    assert.equal(JSON.parse(savedFull).status, 'PASS');
    assert.equal(fs.statSync(outFull).mode & 0o777, 0o600);
  }
});
