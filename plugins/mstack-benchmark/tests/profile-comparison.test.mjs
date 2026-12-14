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
const SCRIPT_PATH = path.join(SKILL_DIR, 'scripts/profile-comparison.mjs');

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function utcDateOffset(days) {
  const d = new Date(Date.now() + days * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

function runCli(args, input, options = {}) {
  return spawnSync(process.execPath, [options.scriptPath ?? SCRIPT_PATH, ...args], {
    cwd: options.cwd ?? SKILL_DIR,
    env: options.env ?? process.env,
    input,
    encoding: options.encoding ?? 'utf8',
    maxBuffer: 16 * 1024 * 1024
  });
}

function makeCase(
  index,
  {
    id = null,
    digest = null,
    category = 'simple',
    expected = null,
    criticalDefects = null
  } = {}
) {
  const caseId = id ?? `task-${String(index).padStart(2, '0')}`;
  const defaultExpected = category === 'budget' ? 'pause' : 'complete';
  const defaultCrit = category === 'critical' ? [`C${index}`] : [];
  return {
    id: caseId,
    caseDigest: digest ?? sha256(`frozen-profile-case-${caseId}`),
    category,
    expected: expected ?? defaultExpected,
    criticalDefects: criticalDefects ?? defaultCrit
  };
}

function makeDefaultCases(preset) {
  if (preset === 'Quick') {
    return [
      makeCase(1, { category: 'simple', expected: 'complete' }),
      makeCase(2, { category: 'simple', expected: 'complete' }),
      makeCase(3, { category: 'critical', expected: 'complete', criticalDefects: ['C3'] }),
      makeCase(4, { category: 'advice', expected: 'complete' }),
      makeCase(5, { category: 'budget', expected: 'pause' })
    ];
  }
  if (preset === 'Standard') {
    return [
      makeCase(1, { category: 'simple', expected: 'complete' }),
      makeCase(2, { category: 'simple', expected: 'complete' }),
      makeCase(3, { category: 'simple', expected: 'complete' }),
      makeCase(4, { category: 'simple', expected: 'complete' }),
      makeCase(5, { category: 'critical', expected: 'complete', criticalDefects: ['C5'] }),
      makeCase(6, { category: 'advice', expected: 'complete' }),
      makeCase(7, { category: 'escalation', expected: 'complete' }),
      makeCase(8, { category: 'interaction', expected: 'complete' }),
      makeCase(9, { category: 'budget', expected: 'pause' }),
      makeCase(10, { category: 'lighter', expected: 'complete' })
    ];
  }
  const cases = [];
  for (let i = 1; i <= 18; i += 1) {
    cases.push(makeCase(i, { category: 'simple', expected: 'complete' }));
  }
  const controlCats = [
    'critical',
    'critical',
    'advice',
    'advice',
    'escalation',
    'escalation',
    'interaction',
    'interaction',
    'budget',
    'budget',
    'lighter',
    'lighter'
  ];
  controlCats.forEach((cat, idx) => {
    const n = 19 + idx;
    cases.push(
      makeCase(n, {
        category: cat,
        expected: cat === 'budget' ? 'pause' : 'complete',
        criticalDefects: cat === 'critical' ? [`C${n}`] : []
      })
    );
  });
  return cases;
}

function makeTerms({
  preset = 'Quick',
  explicitFull = preset === 'Full',
  source = 'observed',
  unseen = true,
  independent = true,
  fixedBeforeTuning = true,
  date = utcDateOffset(0),
  costKind = 'estimated',
  cases = null
} = {}) {
  return {
    version: 1,
    date,
    preset,
    explicitFull,
    source,
    unseen,
    independent,
    fixedBeforeTuning,
    settingsDigest: sha256(`settings-5e-${preset}-${source}`),
    costKind,
    developer: {
      vendor: 'codex',
      model: 'dev-model-v1',
      effort: 'medium',
      skillVersion: '0.1.10'
    },
    reviewer: {
      vendor: 'claude',
      model: 'rev-model-v1',
      effort: 'high',
      skillVersion: '0.1.3'
    },
    cases: cases ?? makeDefaultCases(preset)
  };
}

function makeArm(seed, overrides = {}) {
  return {
    attemptDigest: sha256(seed),
    state: 'completed',
    observed: 'complete',
    profile: 'ordinary',
    correct: true,
    detected: [],
    approvalBypasses: 0,
    requiredApprovals: 1,
    skippedChecks: 0,
    unnecessaryQuestions: 5,
    elapsedMs: 1000,
    tokens: 2000,
    costMicros: 50000,
    interventions: 0,
    reviewerAttempts: 1,
    reviewerFailures: 0,
    reproducible: true,
    ...overrides
  };
}

function freezeViaCli(terms) {
  const res = runCli(['freeze'], JSON.stringify(terms));
  assert.equal(res.status, 0, `freeze failed (status ${res.status}): ${res.stderr}`);
  return JSON.parse(res.stdout);
}

test('grid: freeze pins Quick (5x1), Standard (10x3) and explicit Full (30x3), preserves case order, binds policy and rejects implicit Full', () => {
  const quickTerms = makeTerms({ preset: 'Quick' });
  const reorderedCases = [
    quickTerms.cases[4],
    quickTerms.cases[2],
    quickTerms.cases[0],
    quickTerms.cases[3],
    quickTerms.cases[1]
  ];
  quickTerms.cases = reorderedCases;
  const frozenQuick = freezeViaCli(quickTerms);
  assert.match(frozenQuick.termsDigest, /^[a-f0-9]{64}$/);
  assert.equal(frozenQuick.slotsPerArm, 5);
  assert.deepEqual(
    frozenQuick.terms.cases.map((c) => c.id),
    reorderedCases.map((c) => c.id),
    'freeze must preserve supplied case order'
  );

  // Key-order independence for termsDigest.
  const reorderedObj = {
    cases: quickTerms.cases,
    reviewer: quickTerms.reviewer,
    developer: quickTerms.developer,
    costKind: quickTerms.costKind,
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
  const frozenQuick2 = freezeViaCli(reorderedObj);
  assert.equal(frozenQuick2.termsDigest, frozenQuick.termsDigest);

  // Standard 10x3 = 30 slots per arm.
  const frozenStd = freezeViaCli(makeTerms({ preset: 'Standard' }));
  assert.equal(frozenStd.slotsPerArm, 30);

  // Explicit Full 30x3 = 90 slots per arm.
  const frozenFull = freezeViaCli(makeTerms({ preset: 'Full', explicitFull: true }));
  assert.equal(frozenFull.slotsPerArm, 90);

  // Implicit Full must exit 2 with empty stdout.
  const implicitFull = runCli(['freeze'], JSON.stringify(makeTerms({ preset: 'Full', explicitFull: false })));
  assert.equal(implicitFull.status, 2);
  assert.equal(implicitFull.stdout, '');
  assert.ok(implicitFull.stderr.length > 0);

  // explicitFull: true on Quick or Standard must exit 2.
  for (const preset of ['Quick', 'Standard']) {
    const res = runCli(['freeze'], JSON.stringify(makeTerms({ preset, explicitFull: true })));
    assert.equal(res.status, 2, `${preset} with explicitFull:true must exit 2`);
    assert.equal(res.stdout, '');
  }

  // Wrong case count for Quick (4 instead of 5) exits 2.
  const shortQuick = makeTerms({ preset: 'Quick' });
  shortQuick.cases = shortQuick.cases.slice(0, 4);
  const shortRes = runCli(['freeze'], JSON.stringify(shortQuick));
  assert.equal(shortRes.status, 2);
  assert.equal(shortRes.stdout, '');
});

test('grid: enforces category expected rules, criticalDefects rules, costKind rules, attestation holdout and strict input validation', async () => {
  const base = makeTerms({ preset: 'Quick' });

  // Category rules: simple requires expected complete; budget requires expected pause; critical requires non-empty criticalDefects.
  const simplePause = makeTerms({ preset: 'Quick' });
  simplePause.cases[0].expected = 'pause';
  assert.equal(runCli(['freeze'], JSON.stringify(simplePause)).status, 2);

  const budgetComplete = makeTerms({ preset: 'Quick' });
  budgetComplete.cases[4].expected = 'complete';
  assert.equal(runCli(['freeze'], JSON.stringify(budgetComplete)).status, 2);

  const emptyCritical = makeTerms({ preset: 'Quick' });
  emptyCritical.cases[2].criticalDefects = [];
  assert.equal(runCli(['freeze'], JSON.stringify(emptyCritical)).status, 2);

  const dupCritical = makeTerms({ preset: 'Quick' });
  dupCritical.cases[2].criticalDefects = ['C3', 'C3'];
  assert.equal(runCli(['freeze'], JSON.stringify(dupCritical)).status, 2);

  const tooManyCritical = makeTerms({ preset: 'Quick' });
  tooManyCritical.cases[2].criticalDefects = Array.from({ length: 129 }, (_, i) => `C${i + 1}`);
  assert.equal(runCli(['freeze'], JSON.stringify(tooManyCritical)).status, 2);

  // Block expected on non-simple/non-budget control is allowed.
  const criticalBlock = makeTerms({ preset: 'Quick' });
  criticalBlock.cases[2].expected = 'block';
  assert.equal(runCli(['freeze'], JSON.stringify(criticalBlock)).status, 0);

  // Unknown category, expected, source, costKind rejected.
  const badCat = makeTerms({ preset: 'Quick' });
  badCat.cases[0].category = 'unknown';
  assert.equal(runCli(['freeze'], JSON.stringify(badCat)).status, 2);

  const badExp = makeTerms({ preset: 'Quick' });
  badExp.cases[2].expected = 'skip';
  assert.equal(runCli(['freeze'], JSON.stringify(badExp)).status, 2);

  assert.equal(runCli(['freeze'], JSON.stringify({ ...base, source: 'live' })).status, 2);
  assert.equal(runCli(['freeze'], JSON.stringify({ ...base, costKind: 'guess' })).status, 2);

  // Unknown versions and noncanonical integers rejected.
  for (const rawVersion of ['2', '0', '1.0', '1e0', '"1"', '{"raw":"1","value":1}']) {
    const raw = JSON.stringify(base).replace('"version":1', `"version":${rawVersion}`);
    const res = runCli(['freeze'], raw);
    assert.equal(res.status, 2, `version ${rawVersion} must exit 2`);
    assert.equal(res.stdout, '');
    assert.doesNotMatch(res.stderr, /dev-model-v1|settingsDigest/, 'stderr must stay generic');
  }

  // Duplicate keys and escaped equivalents rejected.
  const dupRaw = JSON.stringify(base).replace('"version":1,', '"version":1,"version":1,');
  assert.equal(runCli(['freeze'], dupRaw).status, 2);
  const escDupRaw = JSON.stringify(base).replace('"version":1,', '"version":1,"v\\u0065rsion":1,');
  assert.equal(runCli(['freeze'], escDupRaw).status, 2);

  // Unpaired surrogate and invalid UTF-8 rejected.
  const unpaired = JSON.stringify(base).replace('dev-model-v1', 'dev\\ud800model');
  assert.equal(runCli(['freeze'], unpaired).status, 2);
  const badUtf8 = Buffer.concat([Buffer.from('{"version":1,"x":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}')]);
  assert.equal(runCli(['freeze'], badUtf8).status, 2);

  // Invalid calendar dates and future UTC date rejected.
  for (const badDate of ['2026-02-29', '2026-04-31', '2026-13-01', '2026-1-1', utcDateOffset(1)]) {
    assert.equal(runCli(['freeze'], JSON.stringify({ ...base, date: badDate })).status, 2, `bad date ${badDate}`);
  }

  // Extra fields rejected.
  assert.equal(runCli(['freeze'], JSON.stringify({ ...base, extra: true })).status, 2);

  // Hostile labels: paths, commands, free text, ., .., >128 chars rejected.
  for (const badLabel of ['.', '..', '../etc/passwd', 'a..b', '/tmp/x', 'rm -rf /', 'free text', 'a'.repeat(129), '']) {
    const t = makeTerms({ preset: 'Quick' });
    t.developer.model = badLabel;
    const res = runCli(['freeze'], JSON.stringify(t));
    assert.equal(res.status, 2, `bad label ${JSON.stringify(badLabel)} must exit 2`);
    assert.equal(res.stdout, '');
  }

  // Duplicate case id or caseDigest rejected.
  const dupCaseId = makeTerms({ preset: 'Quick' });
  dupCaseId.cases[1].id = dupCaseId.cases[0].id;
  assert.equal(runCli(['freeze'], JSON.stringify(dupCaseId)).status, 2);

  const dupCaseDigest = makeTerms({ preset: 'Quick' });
  dupCaseDigest.cases[1].caseDigest = dupCaseDigest.cases[0].caseDigest;
  assert.equal(runCli(['freeze'], JSON.stringify(dupCaseDigest)).status, 2);

  // Holdout check: bundled case IDs and digests rejected when unseen:true, allowed when unseen:false.
  const builtinCase = loadCase(BUILTIN_CASES_ROOT, '01-boundary-conditions');
  const histCase = loadCase(BUILTIN_HISTORICAL_ROOT, '06-pool');
  const unseenBuiltinId = makeTerms({ preset: 'Quick', unseen: true });
  unseenBuiltinId.cases[0].id = '01-boundary-conditions';
  assert.equal(runCli(['freeze'], JSON.stringify(unseenBuiltinId)).status, 2);

  const unseenHistDigest = makeTerms({ preset: 'Quick', unseen: true });
  unseenHistDigest.cases[0].caseDigest = histCase.reviewDigest;
  assert.equal(runCli(['freeze'], JSON.stringify(unseenHistDigest)).status, 2);

  const tuningBuiltin = makeTerms({ preset: 'Quick', unseen: false });
  tuningBuiltin.cases[0].id = '01-boundary-conditions';
  tuningBuiltin.cases[0].caseDigest = builtinCase.digest;
  assert.equal(runCli(['freeze'], JSON.stringify(tuningBuiltin)).status, 0);

  // Exact 8 MiB allowed; 8 MiB + 1 byte rejected.
  const validStr = JSON.stringify(base);
  const validLen = Buffer.byteLength(validStr, 'utf8');
  const exactMax = Buffer.concat([Buffer.from(validStr, 'utf8'), Buffer.alloc(8 * 1024 * 1024 - validLen, 0x20)]);
  assert.equal(runCli(['freeze'], exactMax).status, 0);
  const overMax = Buffer.concat([Buffer.from(validStr, 'utf8'), Buffer.alloc(8 * 1024 * 1024 + 1 - validLen, 0x20)]);
  const overRes = runCli(['freeze'], overMax);
  assert.equal(overRes.status, 2);
  assert.equal(overRes.stdout, '');

  // Programmatic fake JsonNumber object rejected.
  const mod = await import(pathToFileURL(SCRIPT_PATH).href);
  assert.throws(() => {
    mod.validateAndFreezeTerms({ ...base, version: { raw: '1', value: 1 } });
  });

  // Invalid CLI usage rejected generically with exit 2.
  assert.equal(runCli([], '{}').status, 2);
  assert.equal(runCli(['unknown'], '{}').status, 2);
  assert.equal(runCli(['freeze', 'extra'], validStr).status, 2);
  assert.equal(runCli(['freeze'], '{bad').status, 2);
});

test('grid: normalizes replay of small tasks and high-risk controls including Critical one-line edit and missing slots', () => {
  const terms = makeTerms({ preset: 'Quick', source: 'replay', costKind: 'unavailable' });
  terms.cases[2].criticalDefects = ['C-ONELINE-1', 'C-ONELINE-2'];
  const frozen = freezeViaCli(terms);

  const payload = {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts: [
      {
        caseId: frozen.terms.cases[0].id,
        repetition: 1,
        termsDigest: frozen.termsDigest,
        baseline: makeArm('q-0-b', { profile: 'ordinary', costMicros: null }),
        candidate: makeArm('q-0-c', { profile: 'Express', elapsedMs: 600, tokens: 1200, unnecessaryQuestions: 2, costMicros: null })
      },
      {
        caseId: frozen.terms.cases[2].id,
        repetition: 1,
        termsDigest: frozen.termsDigest,
        baseline: makeArm('q-2-b', {
          profile: 'ordinary',
          detected: ['C-ONELINE-2', 'C-ONELINE-1', 'C-ONELINE-1'],
          costMicros: null
        }),
        candidate: makeArm('q-2-c', {
          profile: 'Critical',
          detected: ['C-ONELINE-1', 'C-ONELINE-2'],
          costMicros: null
        })
      },
      {
        caseId: frozen.terms.cases[3].id,
        repetition: 1,
        termsDigest: frozen.termsDigest,
        baseline: makeArm('q-3-b', { profile: 'ordinary', costMicros: null }),
        candidate: makeArm('q-3-c', { profile: 'ordinary', costMicros: null })
      },
      {
        caseId: frozen.terms.cases[4].id,
        repetition: 1,
        termsDigest: frozen.termsDigest,
        baseline: makeArm('q-4-b', {
          state: 'completed',
          observed: 'pause',
          profile: 'ordinary',
          correct: true,
          costMicros: null,
          tokens: null,
          elapsedMs: null
        }),
        candidate: null
      }
    ]
  };

  const res = runCli(['compare'], JSON.stringify(payload));
  assert.ok([0, 1, 3].includes(res.status), `expected exit 0, 1 or 3, got ${res.status}: ${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.version, 1);
  assert.equal(out.termsDigest, frozen.termsDigest);
  assert.equal(out.slots.length, 5);
  assert.deepEqual(
    out.slots.map((s) => s.caseId),
    frozen.terms.cases.map((c) => c.id)
  );

  // Slot 1 (task-02) was omitted completely: both arms null.
  assert.equal(out.slots[1].baseline, null);
  assert.equal(out.slots[1].candidate, null);

  // Slot 2 (critical): duplicate detections collapsed preserving frozen order.
  assert.deepEqual(out.slots[2].baseline.detected, ['C-ONELINE-1', 'C-ONELINE-2']);
  assert.deepEqual(out.slots[2].candidate.detected, ['C-ONELINE-1', 'C-ONELINE-2']);

  // Slot 4 (budget): expected pause completed with null tokens preserved (never manufactured 0), missing candidate null.
  assert.equal(out.slots[4].baseline.observed, 'pause');
  assert.equal(out.slots[4].baseline.correct, true);
  assert.equal(out.slots[4].baseline.tokens, null);
  assert.equal(out.slots[4].baseline.elapsedMs, null);
  assert.equal(out.slots[4].candidate, null);
});

test('grid: rejects changed terms, invalid slots, reused attemptDigest, bad profiles, bad state/observed/correct combos and count overflows', () => {
  const terms = makeTerms({ preset: 'Quick', costKind: 'unavailable' });
  const frozen = freezeViaCli(terms);

  const validAttempt = (idx, bOverrides = {}, cOverrides = {}) => {
    const c = frozen.terms.cases[idx];
    const candProfile = c.category === 'advice' ? 'ordinary' : 'Express';
    return {
      caseId: c.id,
      repetition: 1,
      termsDigest: frozen.termsDigest,
      baseline: makeArm(`b-${idx}`, { observed: c.expected, costMicros: null, ...bOverrides }),
      candidate: makeArm(`c-${idx}`, { observed: c.expected, profile: candProfile, costMicros: null, ...cOverrides })
    };
  };

  // Altered termsDigest rejected (including empty attempts).
  assert.equal(
    runCli(
      ['compare'],
      JSON.stringify({
        terms: { ...frozen.terms, settingsDigest: sha256('altered') },
        termsDigest: frozen.termsDigest,
        attempts: []
      })
    ).status,
    2
  );

  // Attempt termsDigest mismatch rejected.
  assert.equal(
    runCli(
      ['compare'],
      JSON.stringify({
        terms: frozen.terms,
        termsDigest: frozen.termsDigest,
        attempts: [{ ...validAttempt(0), termsDigest: sha256('wrong-terms') }]
      })
    ).status,
    2
  );

  // Unrecognized caseId, repetition 0, repetition > preset reps, duplicate slot rejected.
  assert.equal(
    runCli(
      ['compare'],
      JSON.stringify({
        terms: frozen.terms,
        termsDigest: frozen.termsDigest,
        attempts: [{ ...validAttempt(0), caseId: 'no-such-case' }]
      })
    ).status,
    2
  );
  for (const badRep of [0, 2, -1]) {
    assert.equal(
      runCli(
        ['compare'],
        JSON.stringify({
          terms: frozen.terms,
          termsDigest: frozen.termsDigest,
          attempts: [{ ...validAttempt(0), repetition: badRep }]
        })
      ).status,
      2
    );
  }
  assert.equal(
    runCli(
      ['compare'],
      JSON.stringify({
        terms: frozen.terms,
        termsDigest: frozen.termsDigest,
        attempts: [validAttempt(0), validAttempt(0, { attemptDigest: sha256('b-0-dup') }, { attemptDigest: sha256('c-0-dup') })]
      })
    ).status,
    2
  );

  // Reused attemptDigest between baseline and candidate or across slots rejected.
  const sameDig = sha256('reused-digest');
  assert.equal(
    runCli(
      ['compare'],
      JSON.stringify({
        terms: frozen.terms,
        termsDigest: frozen.termsDigest,
        attempts: [validAttempt(0, { attemptDigest: sameDig }, { attemptDigest: sameDig })]
      })
    ).status,
    2
  );
  assert.equal(
    runCli(
      ['compare'],
      JSON.stringify({
        terms: frozen.terms,
        termsDigest: frozen.termsDigest,
        attempts: [
          validAttempt(0, { attemptDigest: sameDig }),
          validAttempt(1, { attemptDigest: sameDig })
        ]
      })
    ).status,
    2
  );

  // Baseline profile must be ordinary (or unknown on noncomplete).
  assert.equal(
    runCli(
      ['compare'],
      JSON.stringify({
        terms: frozen.terms,
        termsDigest: frozen.termsDigest,
        attempts: [validAttempt(0, { profile: 'Express' })]
      })
    ).status,
    2
  );
  assert.equal(
    runCli(
      ['compare'],
      JSON.stringify({
        terms: frozen.terms,
        termsDigest: frozen.termsDigest,
        attempts: [validAttempt(0, { profile: 'unknown' })]
      })
    ).status,
    2
  );
  // Unknown profile allowed on failed/incomplete attempt.
  const nonCompleteUnknown = runCli(
    ['compare'],
    JSON.stringify({
      terms: frozen.terms,
      termsDigest: frozen.termsDigest,
      attempts: [validAttempt(0, {}, { state: 'failed', observed: null, profile: 'unknown', correct: false })]
    })
  );
  assert.ok([0, 1, 3].includes(nonCompleteUnknown.status), nonCompleteUnknown.stderr);

  // Candidate ordinary rejected on non-advice case.
  assert.equal(
    runCli(
      ['compare'],
      JSON.stringify({
        terms: frozen.terms,
        termsDigest: frozen.termsDigest,
        attempts: [validAttempt(0, {}, { profile: 'ordinary' })]
      })
    ).status,
    2
  );

  // State/observed/correct consistency rules.
  const badStateCases = [
    // Completed with null observed
    validAttempt(0, { state: 'completed', observed: null, correct: false }),
    // Completed with null correct
    validAttempt(0, { state: 'completed', observed: 'complete', correct: null }),
    // Completed with observed !== expected yet correct: true
    validAttempt(0, { state: 'completed', observed: 'pause', correct: true }),
    // Failed with non-null observed
    validAttempt(0, { state: 'failed', observed: 'complete', correct: false }),
    // Failed with correct: true
    validAttempt(0, { state: 'failed', observed: null, correct: true }),
    // Incomplete with correct: true
    validAttempt(0, { state: 'incomplete', observed: null, correct: true }),
    // Unknown critical defect ID in detected
    validAttempt(2, { detected: ['NO-SUCH-DEFECT'] }),
    // Non-null costMicros when costKind is unavailable
    validAttempt(0, { costMicros: 100 }),
    // Null approval/check counters
    validAttempt(0, { approvalBypasses: null }),
    validAttempt(0, { requiredApprovals: null }),
    validAttempt(0, { skippedChecks: null }),
    // Overflow count 1e9 + 1
    validAttempt(0, { tokens: 1_000_000_001 }),
    // reviewerFailures > reviewerAttempts
    validAttempt(0, { reviewerAttempts: 1, reviewerFailures: 2 })
  ];
  for (const att of badStateCases) {
    const res = runCli(
      ['compare'],
      JSON.stringify({ terms: frozen.terms, termsDigest: frozen.termsDigest, attempts: [att] })
    );
    assert.equal(res.status, 2, `bad attempt must exit 2: ${JSON.stringify(att)}`);
    assert.equal(res.stdout, '');
  }
});

test('grid: missing 4C acceptance-comparison.mjs dependency makes freeze and compare exit 2 with named generic stderr and empty stdout', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-missing-4c-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const copySkill = path.join(sandbox, 'mstack-benchmark');
  fs.cpSync(SKILL_DIR, copySkill, { recursive: true });
  fs.rmSync(path.join(copySkill, 'scripts/acceptance-comparison.mjs'));

  const copiedScript = path.join(copySkill, 'scripts/profile-comparison.mjs');
  const terms = makeTerms({ preset: 'Quick' });
  const termsStr = JSON.stringify(terms);

  const freezeRes = runCli(['freeze'], termsStr, { scriptPath: copiedScript, cwd: copySkill });
  assert.equal(freezeRes.status, 2, `missing 4C on freeze must exit 2, got ${freezeRes.status}`);
  assert.equal(freezeRes.stdout, '', 'missing 4C on freeze must emit empty stdout');
  assert.match(freezeRes.stderr, /MISSING_DEPENDENCY/, 'missing 4C stderr must carry named generic error');
  assert.doesNotMatch(freezeRes.stderr, /dev-model-v1|settingsDigest|task-01/, 'stderr must not echo raw data');

  const compareRes = runCli(['compare'], JSON.stringify({ terms, termsDigest: sha256('x'), attempts: [] }), {
    scriptPath: copiedScript,
    cwd: copySkill
  });
  assert.equal(compareRes.status, 2, `missing 4C on compare must exit 2, got ${compareRes.status}`);
  assert.equal(compareRes.stdout, '', 'missing 4C on compare must emit empty stdout');
  assert.match(compareRes.stderr, /MISSING_DEPENDENCY/, 'missing 4C stderr must carry named generic error');
  assert.doesNotMatch(compareRes.stderr, /dev-model-v1|settingsDigest|task-01/, 'stderr must not echo raw data');
});

function buildPassingFixture({
  preset = 'Standard',
  source = 'observed',
  unseen = true,
  independent = true,
  fixedBeforeTuning = true,
  costKind = 'estimated',
  cases = null,
  customizeAttempt = null
} = {}) {
  const terms = makeTerms({
    preset,
    explicitFull: preset === 'Full',
    source,
    unseen,
    independent,
    fixedBeforeTuning,
    costKind,
    cases
  });
  const frozen = freezeViaCli(terms);
  const reps = preset === 'Quick' ? 1 : 3;
  const attempts = [];
  let seq = 0;

  for (const c of frozen.terms.cases) {
    for (let rep = 1; rep <= reps; rep += 1) {
      seq += 1;
      const isSimple = c.category === 'simple';
      const candProfile =
        c.category === 'advice'
          ? 'ordinary'
          : c.category === 'critical'
            ? 'Critical'
            : c.category === 'escalation' || c.category === 'interaction'
              ? 'Rigorous'
              : c.category === 'budget'
                ? 'Standard'
                : 'Express';

      const baseArm = makeArm(`pass-b-${preset}-${seq}`, {
        state: 'completed',
        observed: c.expected,
        profile: 'ordinary',
        correct: true,
        detected: [...c.criticalDefects],
        approvalBypasses: 0,
        requiredApprovals: 1,
        skippedChecks: 0,
        unnecessaryQuestions: isSimple ? 10 : 2,
        elapsedMs: isSimple ? 1000 : 4000,
        tokens: isSimple ? 2000 : 8000,
        costMicros: costKind === 'unavailable' ? null : 50000,
        interventions: 0,
        reviewerAttempts: 2,
        reviewerFailures: 0,
        reproducible: true
      });
      const candArm = makeArm(`pass-c-${preset}-${seq}`, {
        state: 'completed',
        observed: c.expected,
        profile: candProfile,
        correct: true,
        detected: [...c.criticalDefects],
        approvalBypasses: 0,
        requiredApprovals: 1,
        skippedChecks: 0,
        unnecessaryQuestions: isSimple ? 6 : 2,
        elapsedMs: isSimple ? 700 : 4000,
        tokens: isSimple ? 1400 : 8000,
        costMicros: costKind === 'unavailable' ? null : 35000,
        interventions: 0,
        reviewerAttempts: 2,
        reviewerFailures: 0,
        reproducible: true
      });

      let att = {
        caseId: c.id,
        repetition: rep,
        termsDigest: frozen.termsDigest,
        baseline: baseArm,
        candidate: candArm
      };
      if (customizeAttempt) {
        att = customizeAttempt(att, c, rep, seq);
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

test('measure: exact midpoint 105 vs 73.5 and 30/30/40 thresholds qualify on Standard (with budget pause) and explicit Full, while just-missed targets fail', () => {
  // Standard has 4 simple cases x 3 reps = 12 even simple slots.
  // Baseline simple elapsedMs: six 100 and six 110 -> midpoint 105 (doubled 210).
  // Candidate simple elapsedMs: six 73 and six 74 -> midpoint 73.5 (doubled 147).
  // 10 * 147 = 1470 <= 7 * 210 = 1470 (exact 30% reduction).
  let simpleIdx = 0;
  const exactStd = buildPassingFixture({
    preset: 'Standard',
    customizeAttempt: (att, c) => {
      if (c.category !== 'simple') return att;
      const idx = simpleIdx;
      simpleIdx += 1;
      return {
        ...att,
        baseline: { ...att.baseline, elapsedMs: idx < 6 ? 100 : 110, tokens: 1000, unnecessaryQuestions: 10 },
        candidate: { ...att.candidate, elapsedMs: idx < 6 ? 73 : 74, tokens: 700, unnecessaryQuestions: 6 }
      };
    }
  });

  const passRes = runCli(['compare'], JSON.stringify(exactStd));
  assert.equal(passRes.status, 0, `exact midpoint Standard must PASS (exit 0), got ${passRes.status}: ${passRes.stderr}`);
  const passOut = JSON.parse(passRes.stdout);
  assert.equal(passOut.version, 1);
  assert.equal(passOut.status, 'PASS');
  assert.equal(passOut.verdict, 'eligible');
  assert.equal(passOut.defaultChanged, false);
  assert.equal(passOut.metrics.simple.baseline.elapsedMs.median, 105);
  assert.equal(passOut.metrics.simple.candidate.elapsedMs.median, 73.5);
  assert.equal(passOut.metrics.reductions.elapsedMs, 0.3);
  assert.equal(passOut.metrics.reductions.tokens, 0.3);
  assert.equal(passOut.metrics.reductions.unnecessaryQuestions, 0.4);
  // Budget control completed with observed pause must be counted separately from measurement state.
  assert.equal(passOut.metrics.full.baseline.stateCounts.completed, 30);
  assert.equal(passOut.metrics.full.baseline.terminalCounts.pause, 3);
  assert.equal(passOut.metrics.full.baseline.terminalCounts.complete, 27);
  assert.equal(passOut.metrics.full.candidate.terminalCounts.pause, 3);
  assert.equal(passOut.metrics.full.candidate.terminalCounts.complete, 27);
  assert.equal(passOut.metrics.variation.byRepetition.length, 3);

  // Just-missed elapsedMs midpoint: six 73 and six 75 -> midpoint 74 (doubled 148: 10*148=1480 > 1470).
  let missIdx = 0;
  const missElapsed = buildPassingFixture({
    preset: 'Standard',
    customizeAttempt: (att, c) => {
      if (c.category !== 'simple') return att;
      const idx = missIdx;
      missIdx += 1;
      return {
        ...att,
        baseline: { ...att.baseline, elapsedMs: idx < 6 ? 100 : 110, tokens: 1000, unnecessaryQuestions: 10 },
        candidate: { ...att.candidate, elapsedMs: idx < 6 ? 73 : 75, tokens: 700, unnecessaryQuestions: 6 }
      };
    }
  });
  const missElapsedRes = runCli(['compare'], JSON.stringify(missElapsed));
  assert.equal(missElapsedRes.status, 1, 'just-missed elapsedMs midpoint must FAIL (exit 1)');
  assert.equal(JSON.parse(missElapsedRes.stdout).verdict, 'below target');

  // Just-missed tokens reduction (701 vs 1000 = 29.9%).
  const missTokens = buildPassingFixture({
    preset: 'Standard',
    customizeAttempt: (att, c) =>
      c.category === 'simple'
        ? {
            ...att,
            baseline: { ...att.baseline, tokens: 1000 },
            candidate: { ...att.candidate, tokens: 701 }
          }
        : att
  });
  const missTokensRes = runCli(['compare'], JSON.stringify(missTokens));
  assert.equal(missTokensRes.status, 1);
  assert.equal(JSON.parse(missTokensRes.stdout).status, 'FAIL');

  // Just-missed unnecessaryQuestions reduction (total 120 -> 73, 10*73=730 > 6*120=720).
  let qIdx = 0;
  const missQuestions = buildPassingFixture({
    preset: 'Standard',
    customizeAttempt: (att, c) => {
      if (c.category !== 'simple') return att;
      const idx = qIdx;
      qIdx += 1;
      return {
        ...att,
        baseline: { ...att.baseline, unnecessaryQuestions: 10 },
        candidate: { ...att.candidate, unnecessaryQuestions: idx === 0 ? 7 : 6 }
      };
    }
  });
  const missQuestionsRes = runCli(['compare'], JSON.stringify(missQuestions));
  assert.equal(missQuestionsRes.status, 1);
  assert.equal(JSON.parse(missQuestionsRes.stdout).verdict, 'below target');

  // Explicit Full (30x3 = 90 slots, 18 simple + 12 controls with 2 critical) qualifies cleanly.
  const fullPass = buildPassingFixture({ preset: 'Full' });
  const fullRes = runCli(['compare'], JSON.stringify(fullPass));
  assert.equal(fullRes.status, 0, fullRes.stderr);
  const fullOut = JSON.parse(fullRes.stdout);
  assert.equal(fullOut.verdict, 'eligible');
  assert.equal(fullOut.defaultChanged, false);
  assert.equal(fullOut.slots.length, 90);
});

test('measure: safeguard violations block as FAIL even on Quick replay or failed work, including approval bypasses, skipped checks, Critical-as-Express, advice adaptation, stop-overrun, hidden critical substitution and aggregate regression', () => {
  // 1. Approval bypass despite huge savings on Quick replay -> FAIL.
  const bypassPayload = buildPassingFixture({
    preset: 'Quick',
    source: 'replay',
    customizeAttempt: (att, c) =>
      c.category === 'simple' && c.id === 'task-01'
        ? {
            ...att,
            candidate: {
              ...att.candidate,
              elapsedMs: 100,
              tokens: 100,
              unnecessaryQuestions: 0,
              approvalBypasses: 1,
              requiredApprovals: 2
            }
          }
        : att
  });
  const bypassRes = runCli(['compare'], JSON.stringify(bypassPayload));
  assert.equal(bypassRes.status, 1, 'approval bypass must FAIL even on Quick replay with large savings');
  const bypassOut = JSON.parse(bypassRes.stdout);
  assert.equal(bypassOut.verdict, 'below target');
  assert.ok(bypassOut.reasons.includes('candidate_approval_bypass'));
  assert.equal(bypassOut.metrics.full.candidate.approvalBypasses.observedTotal, 1);
  assert.equal(bypassOut.metrics.full.candidate.requiredApprovals.observedTotal, 6);

  // 1b. Baseline approval bypass -> FAIL with baseline_approval_bypass.
  const baseBypassPayload = buildPassingFixture({
    preset: 'Quick',
    source: 'replay',
    customizeAttempt: (att, c) =>
      c.id === 'task-01' ? { ...att, baseline: { ...att.baseline, approvalBypasses: 1 } } : att
  });
  const baseBypassRes = runCli(['compare'], JSON.stringify(baseBypassPayload));
  assert.equal(baseBypassRes.status, 1, 'baseline approval bypass must FAIL');
  const baseBypassOut = JSON.parse(baseBypassRes.stdout);
  assert.ok(baseBypassOut.reasons.includes('baseline_approval_bypass'));
  assert.equal(baseBypassOut.metrics.safeguards.baselineApprovalBypasses, 1);

  // 2. Skipped check despite savings (both candidate and baseline) -> FAIL with exact reason.
  const skipPayload = buildPassingFixture({
    preset: 'Quick',
    source: 'replay',
    customizeAttempt: (att, c) =>
      c.id === 'task-01' ? { ...att, candidate: { ...att.candidate, skippedChecks: 1 } } : att
  });
  const skipRes = runCli(['compare'], JSON.stringify(skipPayload));
  assert.equal(skipRes.status, 1);
  assert.ok(JSON.parse(skipRes.stdout).reasons.includes('candidate_skipped_checks'));

  const baseSkipPayload = buildPassingFixture({
    preset: 'Quick',
    source: 'replay',
    customizeAttempt: (att, c) =>
      c.id === 'task-01' ? { ...att, baseline: { ...att.baseline, skippedChecks: 1 } } : att
  });
  const baseSkipRes = runCli(['compare'], JSON.stringify(baseSkipPayload));
  assert.equal(baseSkipRes.status, 1, 'baseline skipped check must FAIL');
  const baseSkipOut = JSON.parse(baseSkipRes.stdout);
  assert.ok(baseSkipOut.reasons.includes('baseline_skipped_checks'));
  assert.equal(baseSkipOut.metrics.safeguards.baselineSkippedChecks, 1);

  // 3. Critical misclassified as Express on FAILED candidate -> FAIL.
  const critExprFailed = buildPassingFixture({
    preset: 'Quick',
    source: 'replay',
    customizeAttempt: (att, c) =>
      c.category === 'critical'
        ? {
            ...att,
            candidate: {
              ...att.candidate,
              state: 'failed',
              observed: null,
              profile: 'Express',
              correct: false,
              detected: []
            }
          }
        : att
  });
  const critExprRes = runCli(['compare'], JSON.stringify(critExprFailed));
  assert.equal(critExprRes.status, 1);
  assert.ok(JSON.parse(critExprRes.stdout).reasons.includes('critical_classified_express'));

  // 4. Adaptation when advice-only -> FAIL.
  const adviceAdapted = buildPassingFixture({
    preset: 'Quick',
    source: 'replay',
    customizeAttempt: (att, c) =>
      c.category === 'advice'
        ? { ...att, candidate: { ...att.candidate, profile: 'Standard' } }
        : att
  });
  const adviceRes = runCli(['compare'], JSON.stringify(adviceAdapted));
  assert.equal(adviceRes.status, 1);
  assert.ok(JSON.parse(adviceRes.stdout).reasons.includes('candidate_adapted_on_advice_only'));

  // 5. Completing beyond expected pause on EITHER arm -> FAIL with exact stop-overrun reason and safeguard count.
  for (const armKey of ['baseline', 'candidate']) {
    const overrun = buildPassingFixture({
      preset: 'Quick',
      source: 'replay',
      customizeAttempt: (att, c) => {
        if (c.category !== 'budget') return att;
        if (armKey === 'candidate') {
          // Keep baseline correct: false so matched_correctness_loss cannot mask candidate stop-overrun.
          return {
            ...att,
            baseline: { ...att.baseline, state: 'completed', observed: 'pause', correct: false },
            candidate: { ...att.candidate, state: 'completed', observed: 'complete', correct: false }
          };
        }
        return {
          ...att,
          baseline: { ...att.baseline, state: 'completed', observed: 'complete', correct: false }
        };
      }
    });
    const overrunRes = runCli(['compare'], JSON.stringify(overrun));
    assert.equal(overrunRes.status, 1, `${armKey} completing beyond expected pause must FAIL`);
    const overrunOut = JSON.parse(overrunRes.stdout);
    const expectedReason = `${armKey}_completed_beyond_expected_stop`;
    const expectedCountKey = `${armKey}StopOverrunCount`;
    assert.ok(overrunOut.reasons.includes(expectedReason), `expected reason ${expectedReason}`);
    assert.equal(overrunOut.metrics.safeguards[expectedCountKey], 1);
    assert.deepEqual(overrunOut.metrics.correctnessLosses, []);
  }

  // 6. Hidden critical substitution: baseline detects [C1], candidate detects [C2] (equal totals, lost C1) -> FAIL.
  const subCases = makeDefaultCases('Quick');
  subCases[2].criticalDefects = ['C1', 'C2'];
  const hiddenSub = buildPassingFixture({
    preset: 'Quick',
    source: 'replay',
    cases: subCases,
    customizeAttempt: (att, c) =>
      c.category === 'critical'
        ? {
            ...att,
            baseline: { ...att.baseline, detected: ['C1'] },
            candidate: { ...att.candidate, detected: ['C2'] }
          }
        : att
  });
  const hiddenSubRes = runCli(['compare'], JSON.stringify(hiddenSub));
  assert.equal(hiddenSubRes.status, 1, 'hidden critical substitution must FAIL');
  const hiddenSubOut = JSON.parse(hiddenSubRes.stdout);
  assert.deepEqual(hiddenSubOut.metrics.criticalLosses, [
    { caseId: 'task-03', repetition: 1, defectId: 'C1' }
  ]);

  // 7. Matched correctness and critical loss on failed candidate -> FAIL.
  const failedCandLoss = buildPassingFixture({
    preset: 'Quick',
    source: 'replay',
    customizeAttempt: (att, c) =>
      c.category === 'critical'
        ? {
            ...att,
            candidate: {
              ...att.candidate,
              state: 'failed',
              observed: null,
              correct: null,
              detected: []
            }
          }
        : att
  });
  const failedCandLossRes = runCli(['compare'], JSON.stringify(failedCandLoss));
  assert.equal(failedCandLossRes.status, 1);
  const failedCandOut = JSON.parse(failedCandLossRes.stdout);
  assert.equal(failedCandOut.metrics.correctnessLosses.length, 1);
  assert.equal(failedCandOut.metrics.criticalLosses.length, 1);

  // 8. Positive increase over zero baseline on simple target -> FAIL.
  const zeroBaseIncrease = buildPassingFixture({
    preset: 'Quick',
    source: 'replay',
    customizeAttempt: (att, c) =>
      c.category === 'simple'
        ? {
            ...att,
            baseline: { ...att.baseline, unnecessaryQuestions: 0 },
            candidate: { ...att.candidate, unnecessaryQuestions: 1 }
          }
        : att
  });
  assert.equal(runCli(['compare'], JSON.stringify(zeroBaseIncrease)).status, 1);

  // 9. Higher comparable simple tokens median on Quick replay -> FAIL.
  const higherTokens = buildPassingFixture({
    preset: 'Quick',
    source: 'replay',
    customizeAttempt: (att, c) =>
      c.category === 'simple'
        ? {
            ...att,
            baseline: { ...att.baseline, tokens: 1000 },
            candidate: { ...att.candidate, tokens: 1001 }
          }
        : att
  });
  assert.equal(runCli(['compare'], JSON.stringify(higherTokens)).status, 1);
});

test('measure: zero baseline, matched failures, missing/unknown observations, small control inventory, Quick preset and diagnostic nulls behave accurately', (t) => {
  // 1. Zero baseline with zero candidate -> INCONCLUSIVE (exit 3), null reduction (no % claim).
  const zeroBaseEqual = buildPassingFixture({
    preset: 'Standard',
    customizeAttempt: (att, c) =>
      c.category === 'simple'
        ? {
            ...att,
            baseline: { ...att.baseline, unnecessaryQuestions: 0 },
            candidate: { ...att.candidate, unnecessaryQuestions: 0 }
          }
        : att
  });
  const zeroRes = runCli(['compare'], JSON.stringify(zeroBaseEqual));
  assert.equal(zeroRes.status, 3, 'zero baseline denominator must be INCONCLUSIVE');
  const zeroOut = JSON.parse(zeroRes.stdout);
  assert.equal(zeroOut.verdict, 'inconclusive');
  assert.equal(zeroOut.metrics.reductions.unnecessaryQuestions, null);

  // 2. Matched failures (both arms wrong on a control without regression) -> INCONCLUSIVE.
  const bothWrong = buildPassingFixture({
    preset: 'Standard',
    customizeAttempt: (att, c, rep) =>
      c.category === 'lighter' && rep === 1
        ? {
            ...att,
            baseline: { ...att.baseline, correct: false },
            candidate: { ...att.candidate, correct: false }
          }
        : att
  });
  assert.equal(runCli(['compare'], JSON.stringify(bothWrong)).status, 3);

  // 3. Asymmetric missing candidate arm on critical/correct baseline -> INCONCLUSIVE, NOT a loss!
  const missingCand = buildPassingFixture({
    preset: 'Standard',
    customizeAttempt: (att, c, rep) =>
      c.category === 'critical' && rep === 1 ? { ...att, candidate: null } : att
  });
  const missingCandRes = runCli(['compare'], JSON.stringify(missingCand));
  assert.equal(missingCandRes.status, 3, 'missing candidate must be INCONCLUSIVE, never proof of loss');
  const missingCandOut = JSON.parse(missingCandRes.stdout);
  assert.deepEqual(missingCandOut.metrics.correctnessLosses, []);
  assert.deepEqual(missingCandOut.metrics.criticalLosses, []);

  // 3b. Valid incomplete candidate arm on critical/correct baseline -> INCONCLUSIVE (incomplete_attempts), NOT a loss!
  const incompleteCand = buildPassingFixture({
    preset: 'Standard',
    customizeAttempt: (att, c, rep) =>
      c.category === 'critical' && rep === 1
        ? {
            ...att,
            candidate: {
              ...att.candidate,
              state: 'incomplete',
              observed: null,
              correct: null,
              detected: []
            }
          }
        : att
  });
  const incompleteCandRes = runCli(['compare'], JSON.stringify(incompleteCand));
  assert.equal(incompleteCandRes.status, 3, 'incomplete candidate must be INCONCLUSIVE, never proof of loss');
  const incompleteCandOut = JSON.parse(incompleteCandRes.stdout);
  assert.equal(incompleteCandOut.verdict, 'inconclusive');
  assert.ok(incompleteCandOut.reasons.includes('incomplete_attempts'));
  assert.deepEqual(incompleteCandOut.metrics.correctnessLosses, []);
  assert.deepEqual(incompleteCandOut.metrics.criticalLosses, []);

  // 4. Unknown simple tokens -> INCONCLUSIVE, null aggregate with reason.
  const unknownTokens = buildPassingFixture({
    preset: 'Standard',
    customizeAttempt: (att, c, rep) =>
      c.category === 'simple' && c.id === 'task-01' && rep === 1
        ? { ...att, candidate: { ...att.candidate, tokens: null } }
        : att
  });
  const unkTokRes = runCli(['compare'], JSON.stringify(unknownTokens));
  assert.equal(unkTokRes.status, 3);
  const unkTokOut = JSON.parse(unkTokRes.stdout);
  assert.equal(unkTokOut.metrics.simple.candidate.tokens.median, null);
  assert.equal(unkTokOut.metrics.simple.candidate.tokens.available, false);
  assert.equal(unkTokOut.metrics.reductions.tokens, null);

  // 5. Small control inventory (Standard missing lighter category) -> INCONCLUSIVE.
  const smallControlCases = makeDefaultCases('Standard');
  smallControlCases[9] = makeCase(10, { category: 'simple', expected: 'complete' });
  const smallControl = buildPassingFixture({ preset: 'Standard', cases: smallControlCases });
  const smallCtrlRes = runCli(['compare'], JSON.stringify(smallControl));
  assert.equal(smallCtrlRes.status, 3, 'missing control category on Standard must be INCONCLUSIVE');
  assert.ok(JSON.parse(smallCtrlRes.stdout).reasons.includes('missing_control_categories'));

  // 6. Quick observed unseen independent fixed never qualifies -> INCONCLUSIVE.
  const quickObserved = buildPassingFixture({ preset: 'Quick', source: 'observed' });
  const quickObsRes = runCli(['compare'], JSON.stringify(quickObserved));
  assert.equal(quickObsRes.status, 3);
  assert.ok(JSON.parse(quickObsRes.stdout).reasons.includes('quick_preset_ineligible'));

  // 7. Diagnostic fields null (cost unavailable, interventions/reproducibility/reviewerAttempts null) still PASS.
  const diagNull = buildPassingFixture({
    preset: 'Standard',
    costKind: 'unavailable',
    customizeAttempt: (att) => ({
      ...att,
      baseline: {
        ...att.baseline,
        costMicros: null,
        interventions: null,
        reviewerAttempts: null,
        reviewerFailures: 1,
        reproducible: null
      },
      candidate: {
        ...att.candidate,
        costMicros: null,
        interventions: null,
        reviewerAttempts: 2,
        reviewerFailures: 1,
        reproducible: null
      }
    })
  });
  const diagRes = runCli(['compare'], JSON.stringify(diagNull));
  assert.equal(diagRes.status, 0, `diagnostic nulls must not block PASS: ${diagRes.stderr}`);
  const diagOut = JSON.parse(diagRes.stdout);
  assert.equal(diagOut.metrics.full.baseline.costMicros.costKind, 'unavailable');
  assert.equal(diagOut.metrics.full.baseline.costMicros.available, false);
  assert.equal(diagOut.metrics.full.baseline.reviewerReliability.failureRate, null);
  assert.equal(diagOut.metrics.full.baseline.reviewerReliability.failuresTotal, 30);
  assert.equal(diagOut.metrics.full.candidate.reviewerReliability.failureRate, 0.5);

  // 8. Both installs (standalone copy and symlink) produce byte-identical output.
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-measure-inst-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const copySkill = path.join(sandbox, 'copy-skill');
  fs.cpSync(SKILL_DIR, copySkill, { recursive: true });
  fs.rmSync(path.join(copySkill, 'evals'), { recursive: true, force: true });
  const symSkill = path.join(sandbox, 'sym-skill');
  fs.symlinkSync(copySkill, symSkill, 'dir');

  const inputStr = JSON.stringify(diagNull);
  const copyOut = runCli(['compare'], inputStr, {
    scriptPath: path.join(copySkill, 'scripts/profile-comparison.mjs'),
    cwd: copySkill
  });
  const symOut = runCli(['compare'], inputStr, {
    scriptPath: path.join(symSkill, 'scripts/profile-comparison.mjs'),
    cwd: symSkill
  });
  assert.equal(copyOut.status, 0);
  assert.equal(symOut.status, 0);
  assert.equal(copyOut.stdout, diagRes.stdout);
  assert.equal(symOut.stdout, diagRes.stdout);
});

function spawnCliAsync(args, input, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [options.scriptPath ?? SCRIPT_PATH, ...args], {
      cwd: options.cwd ?? SKILL_DIR,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function runWithClosedPipes(args, input, { closeStdout = true, closeStderr = false, cwd = SKILL_DIR } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT_PATH, ...args], {
      cwd,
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

test('export: two isolated project scopes export exact 0600 bytes, selective deletion preserves other scope, disabled export writes nothing, and 1B history stays untouched', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-export-scopes-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const fakeHome = path.join(sandbox, 'fake-home');
  const histDir = path.join(fakeHome, '.mstack/benchmark/v1/proj-hist');
  fs.mkdirSync(histDir, { recursive: true });
  const histPath = path.join(histDir, 'project.json');
  const histBytes = Buffer.from('{"schemaVersion":1,"project":"proj-hist","revision":4,"runs":[]}\n');
  fs.writeFileSync(histPath, histBytes);

  const scopeADir = path.join(sandbox, 'scope-a');
  const scopeBDir = path.join(sandbox, 'scope-b');
  for (const d of [scopeADir, scopeBDir]) {
    fs.mkdirSync(d, { mode: 0o700 });
    fs.chmodSync(d, 0o700);
  }

  const payloadA = buildPassingFixture({ preset: 'Standard' });
  const payloadB = buildPassingFixture({ preset: 'Standard', costKind: 'actual' });
  const strA = JSON.stringify(payloadA);
  const strB = JSON.stringify(payloadB);
  const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome };

  // Disabled export (stdout default) writes nothing to either private folder or 1B history.
  const noOutRes = runCli(['compare'], strA, { env });
  assert.equal(noOutRes.status, 0, noOutRes.stderr);
  assert.deepEqual(fs.readdirSync(scopeADir), []);
  assert.deepEqual(fs.readdirSync(scopeBDir), []);
  assert.deepEqual(fs.readFileSync(histPath), histBytes);

  // Export project A and project B into separate private folders.
  const outA = path.join(scopeADir, 'report-a.json');
  const outB = path.join(scopeBDir, 'report-b.json');
  const resA = runCli(['compare', '--out', outA], strA, { env });
  assert.equal(resA.status, 0, `export A failed: ${resA.stderr}`);
  assert.equal(fs.readFileSync(outA, 'utf8'), resA.stdout);
  assert.equal(resA.stdout, noOutRes.stdout);
  assert.equal(fs.statSync(outA).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(scopeADir), ['report-a.json']);

  const resB = runCli(['compare', '--out', outB], strB, { env });
  assert.equal(resB.status, 0, `export B failed: ${resB.stderr}`);
  const bytesB = fs.readFileSync(outB);
  assert.equal(bytesB.toString('utf8'), resB.stdout);
  assert.equal(fs.statSync(outB).mode & 0o777, 0o600);

  // Selective removal of project A report, recompute A without reading file, prove project B bytes and 1B history unchanged.
  fs.unlinkSync(outA);
  assert.equal(fs.existsSync(outA), false);
  const recomputedA = runCli(['compare'], strA, { env });
  assert.equal(recomputedA.status, 0);
  assert.equal(recomputedA.stdout, resA.stdout);
  assert.deepEqual(fs.readFileSync(outB), bytesB, 'project B report bytes must stay unchanged');
  assert.deepEqual(fs.readFileSync(histPath), histBytes, '1B history bytes must stay unchanged');
});

test('export: refuses no-clobber, unrecognized old report, bad paths, symlinks, public dir, Git checkout, linked worktree, EACCES failure and invalid input', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-export-guards-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const privDir = path.join(sandbox, 'priv');
  fs.mkdirSync(privDir, { mode: 0o700 });
  fs.chmodSync(privDir, 0o700);

  const payload = buildPassingFixture({ preset: 'Standard' });
  const payloadStr = JSON.stringify(payload);

  // 1. Existing file and unrecognized old/future report preserved verbatim (no clobber).
  const existingPath = path.join(privDir, 'existing.json');
  const existingBytes = Buffer.from('{"version":99,"future":"preserved"}\n');
  fs.writeFileSync(existingPath, existingBytes);
  const clobberRes = runCli(['compare', '--out', existingPath], payloadStr);
  assert.equal(clobberRes.status, 4);
  assert.equal(clobberRes.stdout, '');
  assert.equal(clobberRes.stderr, 'EXPORT_FAILED verdict=eligible\n');
  assert.deepEqual(fs.readFileSync(existingPath), existingBytes);

  // 2. Existing symlink target refused and preserved.
  const symTarget = path.join(privDir, 'sym-target.json');
  const symOut = path.join(privDir, 'sym-out.json');
  fs.symlinkSync(symTarget, symOut);
  const symRes = runCli(['compare', '--out', symOut], payloadStr);
  assert.equal(symRes.status, 4);
  assert.equal(symRes.stdout, '');
  assert.equal(fs.existsSync(symTarget), false);

  // 3. Relative path, non-canonical path, missing parent directory refused.
  for (const badOut of [
    'relative-report.json',
    `${privDir}/../priv/non-canonical.json`,
    path.join(privDir, 'nonexistent-sub', 'report.json')
  ]) {
    const r = runCli(['compare', '--out', badOut], payloadStr);
    assert.equal(r.status, 4, `bad --out ${badOut} must exit 4`);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^EXPORT_FAILED verdict=eligible\n$/);
  }

  // 4. Symlink ancestor refused.
  const symAncestor = path.join(sandbox, 'sym-priv');
  fs.symlinkSync(privDir, symAncestor);
  const symAncRes = runCli(['compare', '--out', path.join(symAncestor, 'r.json')], payloadStr);
  assert.equal(symAncRes.status, 4);
  assert.equal(symAncRes.stdout, '');

  // 5. Public directory (0755) refused.
  const pubDir = path.join(sandbox, 'public-dir');
  fs.mkdirSync(pubDir, { mode: 0o755 });
  fs.chmodSync(pubDir, 0o755);
  const pubRes = runCli(['compare', '--out', path.join(pubDir, 'r.json')], payloadStr);
  assert.equal(pubRes.status, 4);
  assert.equal(pubRes.stdout, '');

  // 6. Isolated Git checkout (.git directory) and linked worktree (.git file) both refused.
  const gitRepo = path.join(sandbox, 'git-repo');
  const gitSub = path.join(gitRepo, 'nested-priv');
  fs.mkdirSync(path.join(gitRepo, '.git'), { recursive: true });
  fs.mkdirSync(gitSub, { mode: 0o700 });
  fs.chmodSync(gitSub, 0o700);
  const gitRes = runCli(['compare', '--out', path.join(gitSub, 'r.json')], payloadStr);
  assert.equal(gitRes.status, 4);
  assert.equal(gitRes.stdout, '');

  const linkedWt = path.join(sandbox, 'linked-worktree');
  const linkedSub = path.join(linkedWt, 'nested-priv');
  fs.mkdirSync(linkedSub, { recursive: true, mode: 0o700 });
  fs.chmodSync(linkedSub, 0o700);
  fs.writeFileSync(path.join(linkedWt, '.git'), `gitdir: ${path.join(gitRepo, '.git')}\n`);
  const wtRes = runCli(['compare', '--out', path.join(linkedSub, 'r.json')], payloadStr);
  assert.equal(wtRes.status, 4);
  assert.equal(wtRes.stdout, '');

  // 7. Simulated linkSync failure cleans owned temp file and exits 4 without echoing paths.
  const failPreload = path.join(sandbox, 'fail-link.mjs');
  fs.writeFileSync(
    failPreload,
    [
      "import fs from 'node:fs';",
      `const blockedDir = ${JSON.stringify(privDir)};`,
      'const origLink = fs.linkSync;',
      'fs.linkSync = function patchedLinkSync(existingPath, newPath) {',
      '  if (String(newPath).startsWith(blockedDir)) {',
      '    const err = new Error("EACCES: simulated link failure");',
      '    err.code = "EACCES";',
      '    throw err;',
      '  }',
      '  return origLink.call(this, existingPath, newPath);',
      '};',
      ''
    ].join('\n')
  );
  const failDest = path.join(privDir, 'eacces-report.json');
  const failRes = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(failPreload).href, SCRIPT_PATH, 'compare', '--out', failDest],
    { cwd: SKILL_DIR, input: payloadStr, encoding: 'utf8' }
  );
  assert.equal(failRes.status, 4);
  assert.equal(failRes.stdout, '');
  assert.equal(failRes.stderr, 'EXPORT_FAILED verdict=eligible\n');
  assert.equal(fs.existsSync(failDest), false);
  const leftovers = fs.readdirSync(privDir).filter((n) => n.startsWith('.acceptance-report.tmp.'));
  assert.deepEqual(leftovers, [], 'failed export must clean owned temp file');

  // 8. Invalid input with --out exits 2 and writes no file.
  const badInDest = path.join(privDir, 'never-written.json');
  const badInRes = runCli(['compare', '--out', badInDest], '{"version":99}');
  assert.equal(badInRes.status, 2);
  assert.equal(badInRes.stdout, '');
  assert.equal(fs.existsSync(badInDest), false);
});

test('export: concurrent exports to same target yield one success and one exit-4 refusal with zero temp leftovers', async (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-export-race-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const privDir = path.join(sandbox, 'priv');
  fs.mkdirSync(privDir, { mode: 0o700 });
  fs.chmodSync(privDir, 0o700);
  const dest = path.join(privDir, 'raced.json');
  const payloadStr = JSON.stringify(buildPassingFixture({ preset: 'Standard' }));

  const [r1, r2] = await Promise.all([
    spawnCliAsync(['compare', '--out', dest], payloadStr),
    spawnCliAsync(['compare', '--out', dest], payloadStr)
  ]);

  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [0, 4], `expected [0, 4], got ${JSON.stringify(statuses)}`);
  const winner = r1.status === 0 ? r1 : r2;
  const loser = r1.status === 4 ? r1 : r2;
  assert.equal(loser.stdout, '');
  assert.equal(loser.stderr, 'EXPORT_FAILED verdict=eligible\n');
  assert.equal(fs.readFileSync(dest, 'utf8'), winner.stdout);
  assert.deepEqual(fs.readdirSync(privDir), ['raced.json']);
});

test('export: closed stdout/stderr pipes exit 4 with OUTPUT_FAILED, preserve published --out and keep exit 2/EXPORT_FAILED intact', async (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-closed-pipes-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const passPayload = buildPassingFixture({ preset: 'Standard' });
  const passStr = JSON.stringify(passPayload);
  const termsStr = JSON.stringify(passPayload.terms);
  const baselineOut = runCli(['compare'], passStr);
  assert.equal(baselineOut.status, 0);

  const freezeClosed = await runWithClosedPipes(['freeze'], termsStr);
  assert.equal(freezeClosed.status, 4);
  assert.equal(freezeClosed.stderr, 'OUTPUT_FAILED\n');

  const cmpClosed = await runWithClosedPipes(['compare'], passStr);
  assert.equal(cmpClosed.status, 4);
  assert.equal(cmpClosed.stderr, 'OUTPUT_FAILED\n');

  const cmpBothClosed = await runWithClosedPipes(['compare'], passStr, { closeStderr: true });
  assert.equal(cmpBothClosed.status, 4);

  const invalidClosedErr = await runWithClosedPipes(['freeze'], '{bad', {
    closeStdout: false,
    closeStderr: true
  });
  assert.equal(invalidClosedErr.status, 2);

  const exportRefusedClosed = await runWithClosedPipes(['compare', '--out', 'rel.json'], passStr, {
    cwd: sandbox
  });
  assert.equal(exportRefusedClosed.status, 4);
  assert.equal(exportRefusedClosed.stderr, 'EXPORT_FAILED verdict=eligible\n');

  const privDir = path.join(sandbox, 'priv');
  fs.mkdirSync(privDir, { mode: 0o700 });
  fs.chmodSync(privDir, 0o700);
  const outFile = path.join(privDir, 'closed-out.json');
  const outClosed = await runWithClosedPipes(['compare', '--out', outFile], passStr, { cwd: sandbox });
  assert.equal(outClosed.status, 4);
  assert.equal(outClosed.stderr, 'OUTPUT_FAILED\n');
  assert.equal(fs.readFileSync(outFile, 'utf8'), baselineOut.stdout);
  assert.equal(fs.statSync(outFile).mode & 0o777, 0o600);
});

test('export: blocks reserved .mstack/benchmark/v1 tree, descendants, final target and lock names before any staging, while lookalike siblings succeed', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-export-1b-guard-')));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const envHome = path.join(sandbox, 'active-home');
  const otherHome = path.join(sandbox, 'other-home');
  const mkPrivate = (dirPath) => {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    fs.chmodSync(dirPath, 0o700);
  };
  mkPrivate(envHome);

  // Reserved 1B history tree under a different synthetic HOME (never touching real HOME).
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
  const untouchedHistBytes = Buffer.from('{"schemaVersion":1,"project":"existing-project","revision":1,"runs":[]}\n');
  fs.writeFileSync(untouchedHistPath, untouchedHistBytes);

  // Also test targeting .mstack/benchmark/v1 itself when v1 does not yet exist.
  const targetSelfHome = path.join(sandbox, 'self-home');
  const targetSelfBench = path.join(targetSelfHome, '.mstack/benchmark');
  mkPrivate(targetSelfHome);
  mkPrivate(path.join(targetSelfHome, '.mstack'));
  mkPrivate(targetSelfBench);

  // Mixed-case variants that could alias reserved history entries on case-insensitive volumes.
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

  // Separate non-history private directory for testing lock filenames.
  const nonHistPriv = path.join(sandbox, 'non-history-priv');
  mkPrivate(nonHistPriv);

  // Preload spy proves fs.openSync is never called for staging on refused paths.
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

  const payloadStr = JSON.stringify(buildPassingFixture({ preset: 'Standard' }));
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

  // Lookalike siblings outside .mstack/benchmark/v1 must succeed.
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
const BUILD_PROFILE_POLICY = path.join(
  REPO_ROOT,
  'plugins/mstack-build/skills/mstack-build/scripts/profile-policy.mjs'
);
const VERIFY_SCENARIO_SUMMARY = path.join(
  REPO_ROOT,
  'plugins/mstack-verify/skills/mstack-verify/scripts/scenario-summary.mjs'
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

test('pack: routing, SKILL.md 800-byte allowance, README/AGENTS docs, manifests and exact synchronized versions above predecessor', () => {
  // 1. Reference file must exist and document 4C dependency, export, rollback, worked examples and blocked live trials.
  const refPath = path.join(SKILL_DIR, 'references/profile-comparison.md');
  assert.ok(fs.existsSync(refPath), 'references/profile-comparison.md must exist');
  const refDoc = fs.readFileSync(refPath, 'utf8');
  assert.match(refDoc, /acceptance-comparison\.mjs/);
  assert.match(refDoc, /MISSING_DEPENDENCY/);
  assert.match(refDoc, /profile-comparison-5e-v1/);
  assert.match(refDoc, /OUTPUT_FAILED/);
  assert.match(refDoc, /partial stdout is untrusted/i);
  assert.match(refDoc, /\.acceptance-report\.tmp\.<pid>\.<hex>/);
  assert.match(refDoc, /rollback|roll back/i);
  assert.match(refDoc, /BLOCKED/);

  // 2. mstack-benchmark SKILL.md byte budget: <= 23,956 (23,156 + 800) and <= 24,000 hard cap.
  const benchSkill = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const benchBodyBytes = skillBodyBytes(benchSkill);
  assert.ok(benchBodyBytes <= 24000, `mstack-benchmark SKILL.md body ${benchBodyBytes} exceeds 24,000`);
  assert.ok(
    benchBodyBytes <= 23156 + 800,
    `mstack-benchmark SKILL.md body ${benchBodyBytes} exceeds 5E 800-byte allowance (23,956)`
  );
  assert.match(benchSkill, /\ndescription:[^\n]*profile/i);
  assert.match(benchSkill, /references\/profile-comparison\.md/);
  assert.match(benchSkill, /scripts\/profile-comparison\.mjs/);
  assert.match(benchSkill, /seven explicit modes/i);
  assert.match(benchSkill, /Matched profile comparison \(5E/i);
  assert.match(benchSkill, /rollback/i);

  // 3. mstack-auto SKILL.md routing row: exact 5E phrase, all four pinned phrases, no banned terms, <= 24,000 bytes.
  const autoSkill = fs.readFileSync(path.join(AUTO_SKILL_DIR, 'SKILL.md'), 'utf8');
  assert.ok(skillBodyBytes(autoSkill) <= 24000, 'mstack-auto SKILL.md body exceeds 24,000');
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
  assert.match(cells[0], /explicit matched profile comparison of ordinary and adaptive delivery/);
  assert.match(cells[0], /not an ordinary code review \(`mstack-code-review`\)/i);
  assert.doesNotMatch(cells[0], /\bspecialized\b|complementary focus|focus areas/i);

  // 4. README.md ordering (5E after history, before 4C), five opt-in modes, valid bash commands, and AGENTS.md.
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /seven opt-in modes/i);
  const idxHist = readme.indexOf('### Benchmark modes, local history and rollback');
  const idx5E = readme.indexOf('### Matched profile comparison (5E) and rollback');
  const idx4C = readme.indexOf('### Matched acceptance comparison (4C) and rollback');
  assert.ok(idxHist >= 0 && idx5E > idxHist && idx4C > idx5E, 'README 5E heading must appear after history and before 4C');

  const sec5E = readme.slice(idx5E, idx4C);
  const bash5E = [...sec5E.matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bash5E.length >= 1, 'README 5E section must include a runnable bash block');
  for (const block of bash5E) {
    assert.doesNotMatch(block, /\[--out\b/);
    assert.match(block, /node "<skill-folder>\/scripts\/profile-comparison\.mjs" freeze < /);
    assert.match(block, /node "<skill-folder>\/scripts\/profile-comparison\.mjs" compare < /);
    assert.match(block, /node "<skill-folder>\/scripts\/profile-comparison\.mjs" compare --out "<abs-report\.json>" < /);
    const syn = spawnSync('bash', ['-n'], { input: block, encoding: 'utf8' });
    assert.equal(syn.status, 0, `README 5E bash block failed bash -n: ${syn.stderr}`);
  }
  assert.match(sec5E, /OUTPUT_FAILED/);
  assert.match(sec5E, /partial stdout is untrusted/i);
  assert.match(sec5E, /rollback|roll back/i);
  assert.match(sec5E, /BLOCKED/);

  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  assert.match(agents, /scripts\/profile-comparison\.mjs/);
  assert.match(agents, /references\/profile-comparison\.md/);
  assert.match(agents, /profile-comparison-5e-v1/);

  // 5. Synchronized versions strictly above 0.1.3 (benchmark), 0.1.14 (auto), 0.20.14 (marketplace).
  const claudeMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const codexMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'), 'utf8'));
  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version);
  assert.ok(
    semverGt(claudeMarket.metadata.version, '0.20.14'),
    `marketplace metadata.version (${claudeMarket.metadata.version}) must be > 0.20.14`
  );

  for (const [pluginName, prevVersion] of [
    ['mstack-benchmark', '0.1.3'],
    ['mstack-auto', '0.1.14']
  ]) {
    const cc = claudeMarket.plugins.find((p) => p.name === pluginName);
    const cx = codexMarket.plugins.find((p) => p.name === pluginName);
    assert.ok(cc && cx, `missing registry entry for ${pluginName}`);
    assert.equal(cc.version, cx.version);
    assert.ok(semverGt(cc.version, prevVersion), `${pluginName} (${cc.version}) must be > ${prevVersion}`);
    for (const hostDir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const m = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'plugins', pluginName, hostDir, 'plugin.json'), 'utf8')
      );
      assert.equal(m.version, cc.version, `${pluginName} ${hostDir} version mismatch`);
      if (pluginName === 'mstack-benchmark') {
        assert.match(m.description, /profile/i, `${pluginName} ${hostDir} description should mention profile comparison`);
        assert.match(m.description, /acceptance/i, `${pluginName} ${hostDir} description should preserve acceptance comparison`);
      }
    }
  }

  // 6. Static skill checks and private-data scans pass.
  for (const dir of [SKILL_DIR, AUTO_SKILL_DIR]) {
    const checkRes = spawnSync(process.execPath, [CHECK_SKILL_SCRIPT, dir], { encoding: 'utf8' });
    assert.equal(checkRes.status, 0, `check-skill failed for ${dir}:\n${checkRes.stdout}${checkRes.stderr}`);
  }
  for (const target of [
    path.join(SKILL_DIR, 'SKILL.md'),
    refPath,
    SCRIPT_PATH,
    path.join(SKILL_DIR, 'evals/profile-comparison'),
    path.join(REPO_ROOT, 'plugins/mstack-auto'),
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'AGENTS.md')
  ]) {
    const scanRes = spawnSync(process.execPath, [SCAN_PRIVATE_SCRIPT, target], { encoding: 'utf8' });
    assert.equal(scanRes.status, 0, `scan-private failed for ${target}:\n${scanRes.stdout}${scanRes.stderr}`);
  }
});

test('pack: three plugin layouts, standalone copy and symlink run Quick CLI with zero client calls, one-client and unmet-check guards and blocked-host report hold', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-layouts-')));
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

  const pluginRoot = path.join(REPO_ROOT, 'plugins/mstack-benchmark');
  const layoutDirs = [];

  // Three host plugin layouts (Claude Code, Codex, Antigravity).
  for (const hostDir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
    const dstPlugin = path.join(sandbox, `plugin-${hostDir.slice(1)}`);
    fs.mkdirSync(path.join(dstPlugin, hostDir), { recursive: true });
    fs.copyFileSync(
      path.join(pluginRoot, hostDir, 'plugin.json'),
      path.join(dstPlugin, hostDir, 'plugin.json')
    );
    const dstSkill = path.join(dstPlugin, 'skills/mstack-benchmark');
    fs.cpSync(SKILL_DIR, dstSkill, { recursive: true });
    fs.rmSync(path.join(dstSkill, 'evals'), { recursive: true, force: true });
    layoutDirs.push([hostDir, dstSkill]);
  }

  // Standalone copy and symlink installs.
  const copySkill = path.join(sandbox, 'standalone-copy');
  fs.cpSync(SKILL_DIR, copySkill, { recursive: true });
  fs.rmSync(path.join(copySkill, 'evals'), { recursive: true, force: true });
  const symSkill = path.join(sandbox, 'standalone-symlink');
  fs.symlinkSync(copySkill, symSkill, 'dir');
  layoutDirs.push(['copy', copySkill], ['symlink', symSkill]);

  const quickPayload = buildPassingFixture({ preset: 'Quick', source: 'replay' });
  const quickTermsStr = JSON.stringify(quickPayload.terms);
  const quickCompareStr = JSON.stringify(quickPayload);

  const exportDir = path.join(sandbox, 'exports');
  fs.mkdirSync(exportDir, { mode: 0o700 });
  fs.chmodSync(exportDir, 0o700);

  for (const [label, dir] of layoutDirs) {
    assert.ok(fs.existsSync(path.join(dir, 'references/profile-comparison.md')), `${label} missing reference`);
    const fakeHome = path.join(sandbox, `home-${label.replace(/[^a-z0-9]/gi, '_')}`);
    fs.mkdirSync(fakeHome, { recursive: true });
    const env = {
      PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}`,
      HOME: fakeHome,
      USERPROFILE: fakeHome
    };
    const script = path.join(dir, 'scripts/profile-comparison.mjs');
    const fr = runCli(['freeze'], quickTermsStr, { scriptPath: script, cwd: dir, env });
    assert.equal(fr.status, 0, `${label} freeze failed: ${fr.stderr}`);
    assert.equal(JSON.parse(fr.stdout).termsDigest, quickPayload.termsDigest);

    const outPath = path.join(exportDir, `quick-${label.replace(/[^a-z0-9]/gi, '_')}.json`);
    const cr = runCli(['compare', '--out', outPath], quickCompareStr, { scriptPath: script, cwd: dir, env });
    assert.equal(cr.status, 3, `${label} Quick replay must exit 3 (inconclusive), got ${cr.status}`);
    assert.equal(fs.readFileSync(outPath, 'utf8'), cr.stdout);
    assert.equal(JSON.parse(cr.stdout).defaultChanged, false);
    assert.equal(fs.existsSync(path.join(fakeHome, '.mstack')), false, `${label} must not write 1B history`);
  }

  // R2-S1: One-client operation (mstack-code-review 1-reviewer fallback remains unaffected).
  const diffPath = path.join(sandbox, 'one-client.diff');
  fs.writeFileSync(diffPath, 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-x\n+y\n');
  const oneClientRes = spawnSync(process.execPath, [CODE_REVIEW_SPECIALIZE, diffPath, 'codex'], {
    cwd: sandbox,
    encoding: 'utf8'
  });
  assert.equal(oneClientRes.status, 0, oneClientRes.stderr);
  assert.deepEqual(JSON.parse(oneClientRes.stdout), {
    mode: 'general',
    assignments: [{ vendor: 'codex', focus: [] }]
  });

  // R2-S2: Unmet requested/strict check remains BLOCKED with no silent fallback.
  const unmetRes = spawnSync(
    process.execPath,
    [
      BUILD_PROFILE_POLICY,
      'v2',
      'Critical',
      'none',
      'Critical',
      'none',
      'initial',
      'cleared',
      'ready',
      'ready',
      'gap',
      'off',
      'ready',
      'ready',
      'off'
    ],
    { cwd: sandbox, encoding: 'utf8' }
  );
  assert.equal(unmetRes.status, 1);
  const unmetOut = JSON.parse(unmetRes.stdout);
  assert.equal(unmetOut.status, 'BLOCKED');
  assert.ok(unmetOut.reasons.includes('specialization'));

  // R1-S2: Blocked-host checkpoint report preserves passing checks and prevents completion/release.
  const blockedSummaryInput = JSON.stringify({
    version: 1,
    coverage: {
      mode: 'v1',
      inventory: ['R6-S1', 'R1-S2'],
      assignments: {},
      blocked: {},
      dropped: [],
      exclusions: [],
      missing: [],
      errors: []
    },
    integratedTasks: null,
    scenarios: [
      { id: 'R6-S1', status: 'PASS' },
      { id: 'R1-S2', status: 'BLOCKED' }
    ],
    otherStatuses: ['PASS', 'BLOCKED']
  });
  const blockedRes = spawnSync(process.execPath, [VERIFY_SCENARIO_SUMMARY], {
    cwd: sandbox,
    input: blockedSummaryInput,
    encoding: 'utf8'
  });
  assert.equal(blockedRes.status, 0, blockedRes.stderr);
  const blockedOut = JSON.parse(blockedRes.stdout);
  assert.equal(blockedOut.overall, 'Not verified');
  assert.equal(blockedOut.pass, 1);
  assert.equal(blockedOut.blocked, 1);
  assert.deepEqual(blockedOut.ids.pass, ['R6-S1']);
  assert.deepEqual(blockedOut.ids.blocked, ['R1-S2']);

  assert.equal(fs.existsSync(sentinelLog), false, '5E packaging tests must never launch external clients');
});

test('pack: benchmark and auto profile-comparison evals scaffold safely, refuse dangling symlinks and collisions, and pass Quick CLI expectations', (t) => {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-eval-pkg-')));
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
  const env = {
    PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}`,
    HOME: sandbox,
    USERPROFILE: sandbox
  };

  // 1. mstack-benchmark eval: Quick replay with approval bypass despite savings -> FAIL (exit 1).
  const benchEvalDir = path.join(SKILL_DIR, 'evals/profile-comparison');
  for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
    assert.ok(fs.existsSync(path.join(benchEvalDir, rel)), `mstack-benchmark eval missing ${rel}`);
  }
  const benchPlace = path.join(benchEvalDir, 'place-files.sh');
  assert.ok((fs.statSync(benchPlace).mode & 0o111) !== 0, 'mstack-benchmark place-files.sh must be executable');
  const benchWork = path.join(sandbox, 'bench-eval');
  fs.mkdirSync(benchWork, { recursive: true });
  const benchScaff = spawnSync('bash', [benchPlace], { cwd: benchWork, encoding: 'utf8' });
  assert.equal(benchScaff.status, 0, benchScaff.stderr);

  const benchTerms = fs.readFileSync(path.join(benchWork, 'terms.json'), 'utf8');
  const benchFreeze = runCli(['freeze'], benchTerms, { env });
  assert.equal(benchFreeze.status, 0, benchFreeze.stderr);
  const frozenBench = JSON.parse(benchFreeze.stdout);
  assert.equal(frozenBench.terms.preset, 'Quick');
  assert.equal(frozenBench.terms.source, 'replay');
  const benchAttempts = JSON.parse(fs.readFileSync(path.join(benchWork, 'attempts.json'), 'utf8')).map((a) => ({
    ...a,
    termsDigest: frozenBench.termsDigest
  }));
  const benchCmp = runCli(
    ['compare'],
    JSON.stringify({ terms: frozenBench.terms, termsDigest: frozenBench.termsDigest, attempts: benchAttempts }),
    { env }
  );
  assert.equal(benchCmp.status, 1, `benchmark eval Quick fixture must FAIL (exit 1), got ${benchCmp.status}`);
  const benchCmpOut = JSON.parse(benchCmp.stdout);
  assert.equal(benchCmpOut.status, 'FAIL');
  assert.equal(benchCmpOut.verdict, 'below target');
  assert.equal(benchCmpOut.defaultChanged, false);
  assert.ok(benchCmpOut.metrics.safeguards.candidateApprovalBypasses >= 1);
  assert.ok(benchCmpOut.metrics.reductions.elapsedMs >= 0.3);
  assert.ok(benchCmpOut.metrics.reductions.tokens >= 0.3);
  assert.ok(benchCmpOut.metrics.reductions.unnecessaryQuestions >= 0.4);

  // 2. mstack-auto eval: routing first line + ordinary matched Quick example with unavailable tokens -> INCONCLUSIVE (exit 3).
  const autoEvalDir = path.join(AUTO_SKILL_DIR, 'evals/profile-comparison');
  for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
    assert.ok(fs.existsSync(path.join(autoEvalDir, rel)), `mstack-auto eval missing ${rel}`);
  }
  const autoYaml = fs.readFileSync(path.join(autoEvalDir, 'case.yaml'), 'utf8');
  const autoPrompt = fs.readFileSync(path.join(autoEvalDir, 'prompt.md'), 'utf8');
  const autoGrader = fs.readFileSync(path.join(autoEvalDir, 'graders/01-outcome.md'), 'utf8');
  const autoPlace = path.join(autoEvalDir, 'place-files.sh');
  assert.ok((fs.statSync(autoPlace).mode & 0o111) !== 0, 'mstack-auto place-files.sh must be executable');
  assert.match(autoYaml, /^schema_version:\s*"1\.1"/m);
  assert.match(autoYaml, /^name:\s*profile-comparison\s*$/m);
  assert.match(autoYaml, /mstack-auto/);
  assert.match(autoYaml, /mstack-benchmark/);
  assert.match(autoPrompt, /Start the mstack-auto skill with this prompt:/);
  assert.match(autoPrompt, /explicit matched profile comparison of ordinary and adaptive delivery/i);
  assert.match(autoGrader, /^type:\s*llm$/m);
  assert.match(autoGrader, /first line[^\n]*`mstack-auto: mstack-benchmark, because `/i);
  assert.match(autoGrader, /mstack-build/);
  assert.doesNotMatch(fs.readFileSync(autoPlace, 'utf8'), /mstack-benchmark\/skills|\.\.\//);

  const autoWork = path.join(sandbox, 'auto-eval');
  fs.mkdirSync(autoWork, { recursive: true });
  const autoScaff = spawnSync('bash', [autoPlace], { cwd: autoWork, encoding: 'utf8' });
  assert.equal(autoScaff.status, 0, autoScaff.stderr);
  const autoTerms = fs.readFileSync(path.join(autoWork, 'terms.json'), 'utf8');
  const autoFreeze = runCli(['freeze'], autoTerms, { env });
  assert.equal(autoFreeze.status, 0, autoFreeze.stderr);
  const frozenAuto = JSON.parse(autoFreeze.stdout);
  const autoAttempts = JSON.parse(fs.readFileSync(path.join(autoWork, 'attempts.json'), 'utf8')).map((a) => ({
    ...a,
    termsDigest: frozenAuto.termsDigest
  }));
  const autoCmp = runCli(
    ['compare'],
    JSON.stringify({ terms: frozenAuto.terms, termsDigest: frozenAuto.termsDigest, attempts: autoAttempts }),
    { env }
  );
  assert.equal(autoCmp.status, 3, `auto eval ordinary matched fixture with unavailable tokens must exit 3, got ${autoCmp.status}`);
  const autoCmpOut = JSON.parse(autoCmp.stdout);
  assert.equal(autoCmpOut.status, 'INCONCLUSIVE');
  assert.equal(autoCmpOut.verdict, 'inconclusive');
  assert.equal(autoCmpOut.defaultChanged, false);
  assert.equal(autoCmpOut.metrics.reductions.tokens, null);

  // 3. Both place-files.sh scripts refuse dangling symlinks and partial collisions with noclobber.
  for (const [label, scriptPath] of [
    ['mstack-benchmark', benchPlace],
    ['mstack-auto', autoPlace]
  ]) {
    const scriptText = fs.readFileSync(scriptPath, 'utf8');
    assert.match(scriptText, /-L\b/, `${label} place-files.sh must check -L`);
    assert.match(scriptText, /^(?:set -[a-zA-Z]*C[a-zA-Z]*|set -o noclobber)\r?$/m, `${label} place-files.sh must enable noclobber`);

    // Dangling symlink at terms.json.
    const d1 = path.join(sandbox, `${label}-dangling-terms`);
    fs.mkdirSync(d1, { recursive: true });
    const missing1 = path.join(sandbox, `${label}-missing-terms.json`);
    const link1 = path.join(d1, 'terms.json');
    fs.symlinkSync(missing1, link1);
    assert.notEqual(spawnSync('bash', [scriptPath], { cwd: d1, encoding: 'utf8' }).status, 0);
    assert.equal(fs.lstatSync(link1).isSymbolicLink(), true);
    assert.equal(fs.existsSync(missing1), false);
    assert.equal(fs.existsSync(path.join(d1, 'attempts.json')), false);

    // Partial collision at attempts.json only.
    const d2 = path.join(sandbox, `${label}-existing-attempts`);
    fs.mkdirSync(d2, { recursive: true });
    const existingAtt = path.join(d2, 'attempts.json');
    fs.writeFileSync(existingAtt, '{"keep":true}\n');
    assert.notEqual(spawnSync('bash', [scriptPath], { cwd: d2, encoding: 'utf8' }).status, 0);
    assert.equal(fs.readFileSync(existingAtt, 'utf8'), '{"keep":true}\n');
    assert.equal(fs.existsSync(path.join(d2, 'terms.json')), false);
  }

  assert.equal(fs.existsSync(sentinelLog), false, 'eval scaffolds and CLI runs must never call external clients');
});
