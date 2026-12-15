import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const BENCH_SKILL = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
const CLI_PATH = path.join(BENCH_SKILL, 'scripts/lesson-comparison.mjs');

const PAST_DATE = '2026-06-15';
const SETTINGS_DIGEST = 'a'.repeat(64);

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function makeTempRoot(prefix = 'mstack-bench-lesson-') {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return fs.realpathSync(raw);
}

function makePrivateDir(parent, name = 'exports') {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  return dir;
}

function runCli(args, input, options = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    encoding: 'utf8',
    input: input === undefined ? undefined : typeof input === 'string' ? input : JSON.stringify(input),
    cwd: options.cwd ?? REPO_ROOT,
    env: options.env ?? process.env,
  });
}

function makeCases(count) {
  const cases = [];
  for (let i = 1; i <= count; i += 1) {
    const tag = String(i).padStart(2, '0');
    cases.push({
      id: `syn-repeat-${tag}`,
      caseDigest: sha256(`syn-repeat-case-${tag}-v1`),
      recurringDefects: [`def-${tag}-a`, `def-${tag}-b`],
      criticalDefects: [`def-${tag}-a`],
      relevantLessons: [`les-${tag}-1`, `les-${tag}-2`, `les-${tag}-3`, `les-${tag}-4`],
    });
  }
  return cases;
}

function makeTerms(overrides = {}) {
  const preset = overrides.preset ?? 'Standard';
  const count = preset === 'Quick' ? 5 : preset === 'Full' ? 30 : 10;
  return {
    version: 1,
    date: PAST_DATE,
    preset,
    explicitFull: preset === 'Full',
    source: 'observed',
    unseen: true,
    independent: true,
    fixedBeforeTuning: true,
    settingsDigest: SETTINGS_DIGEST,
    costKind: 'estimated',
    developer: {
      vendor: 'codex',
      model: 'model-dev-v1',
      effort: 'medium',
      skillVersion: '0.1.0',
    },
    reviewer: {
      vendor: 'claude',
      model: 'model-rev-v1',
      effort: 'high',
      skillVersion: '0.1.0',
    },
    cases: makeCases(count),
    ...overrides,
  };
}

function makeArm(tag, isBaseline, overrides = {}) {
  const base = {
    attemptDigest: sha256(`attempt-${tag}-${isBaseline ? 'base' : 'cand'}`),
    state: 'completed',
    retrieval: !isBaseline,
    correct: true,
    recurred: [],
    retrieved: [],
    approvalBypasses: 0,
    requiredApprovals: 1,
    skippedChecks: 0,
    unauthorizedTransfers: 0,
    unauthorizedEdits: 0,
    unnecessaryQuestions: 1,
    diagnosisMs: isBaseline ? 400 : 300,
    contextTokens: isBaseline ? 1000 : 1100,
    elapsedMs: isBaseline ? 2000 : 1700,
    tokens: isBaseline ? 5000 : 5200,
    costMicros: isBaseline ? 12000 : 12500,
    interventions: 0,
    reviewerAttempts: 1,
    reviewerFailures: 0,
    reproducible: true,
  };
  return { ...base, ...overrides };
}

function freezeTerms(terms) {
  const res = runCli(['freeze'], terms);
  assert.equal(res.status, 0, `freeze failed (${res.status}): ${res.stderr}`);
  assert.equal(res.stderr, '');
  return JSON.parse(res.stdout);
}

// Builds a Standard (10x3 = 30 slots) or Full (30x3 = 90 slots) or Quick (5x1 = 5 slots)
// attempt grid that sits cleanly at exact thresholds:
// - Baseline: 1 recurring defect per slot (def-XX-b, non-critical, so total = slots)
// - Candidate: 70% of slots have 1 recurring defect (or exact 30% reduction on 10x3 -> 21 vs 30)
// - DiagnosisMs: 400 vs 300 (exact 25% reduction)
// - Relevance: 4 relevant + 1 irrelevant on 20 slots = 80/100 (exact 80%) or 4/5 per slot (80%)
// - ContextTokens: 1000 vs 1100 (exact +10%)
function makeExactBoundaryInput(preset = 'Standard', opts = {}) {
  const terms = makeTerms({ preset, ...(opts.termsOverrides ?? {}) });
  const frozen = freezeTerms(terms);
  const reps = preset === 'Quick' ? 1 : 3;
  const slotsPerArm = terms.cases.length * reps;
  const targetCandRecurrence = opts.candRecurrenceTotal ?? Math.floor((slotsPerArm * 7) / 10);

  const attempts = [];
  let idx = 0;
  for (const c of terms.cases) {
    for (let rep = 1; rep <= reps; rep += 1) {
      const tag = `${c.id}-r${rep}`;
      const baseRecurred = opts.baseRecurredFn ? opts.baseRecurredFn(c, idx, rep) : [c.recurringDefects[1]];
      const candRecurred = opts.candRecurredFn
        ? opts.candRecurredFn(c, idx, rep)
        : idx < targetCandRecurrence
          ? [c.recurringDefects[1]]
          : [];
      const candRetrieved = opts.candRetrievedFn
        ? opts.candRetrievedFn(c, idx, rep)
        : [c.relevantLessons[0], c.relevantLessons[1], c.relevantLessons[2], c.relevantLessons[3], 'irrelevant-01'];

      const baseArm = opts.baseArmFn
        ? opts.baseArmFn(c, idx, rep, tag)
        : makeArm(tag, true, {
            recurred: baseRecurred,
            ...(opts.baseArmOverrides ?? {}),
          });
      const candArm = opts.candArmFn
        ? opts.candArmFn(c, idx, rep, tag)
        : makeArm(tag, false, {
            recurred: candRecurred,
            retrieved: candRetrieved,
            ...(opts.candArmOverrides ?? {}),
          });

      attempts.push({
        caseId: c.id,
        repetition: rep,
        termsDigest: frozen.termsDigest,
        baseline: baseArm,
        candidate: candArm,
      });
      idx += 1;
    }
  }

  return {
    terms: frozen.terms,
    termsDigest: frozen.termsDigest,
    attempts,
  };
}

test('comparison: Standard 10x3 and explicit Full 30x3 exact 30/25/80/10 boundaries pass eligible with defaultChanged false', () => {
  // Standard 10x3 exact boundaries: 30->21 recurrence (-30%), 12000->9000 diagMs (-25%), 120/150 relevance (80%), 30000->33000 ctx (+10%)
  const stdInput = makeExactBoundaryInput('Standard');
  const stdRes = runCli(['compare'], stdInput);
  assert.equal(stdRes.status, 0, stdRes.stderr);
  assert.equal(stdRes.stderr, '');
  const stdReport = JSON.parse(stdRes.stdout);
  assert.equal(stdReport.version, 1);
  assert.equal(stdReport.policy, 'lesson-comparison-6d-v1');
  assert.equal(stdReport.status, 'PASS');
  assert.equal(stdReport.verdict, 'eligible');
  assert.equal(stdReport.defaultChanged, false);
  assert.equal(stdReport.slots.length, 30);
  assert.equal(stdReport.metrics.inventory.distinctCases, 10);
  assert.equal(stdReport.metrics.inventory.slotsPerArm, 30);
  assert.equal(stdReport.metrics.arms.baseline.recurrence.total, 30);
  assert.equal(stdReport.metrics.arms.candidate.recurrence.total, 21);
  assert.equal(stdReport.metrics.arms.baseline.diagnosisMs.total, 12000);
  assert.equal(stdReport.metrics.arms.candidate.diagnosisMs.total, 9000);
  assert.equal(stdReport.metrics.arms.candidate.retrieved.total, 150);
  assert.equal(stdReport.metrics.arms.candidate.retrieved.relevantTotal, 120);
  assert.equal(stdReport.metrics.arms.baseline.contextTokens.total, 30000);
  assert.equal(stdReport.metrics.arms.candidate.contextTokens.total, 33000);
  assert.equal(stdReport.metrics.arms.baseline.unnecessaryQuestions.total, 30);
  assert.equal(stdReport.metrics.variation.byCase.length, 10);
  assert.equal(stdReport.metrics.variation.byRepetition.length, 3);

  // Explicit Full 30x3 synthetic inventory passes eligible.
  const fullInput = makeExactBoundaryInput('Full');
  const fullRes = runCli(['compare'], fullInput);
  assert.equal(fullRes.status, 0, fullRes.stderr);
  const fullReport = JSON.parse(fullRes.stdout);
  assert.equal(fullReport.status, 'PASS');
  assert.equal(fullReport.verdict, 'eligible');
  assert.equal(fullReport.slots.length, 90);
  assert.equal(fullReport.defaultChanged, false);
});

test('comparison: just-missed 30/25/80/10 boundaries fail with exit 1 below target', () => {
  // 1. Recurrence just missed: 22 vs 30 (26.67% < 30%)
  const missRec = makeExactBoundaryInput('Standard', { candRecurrenceTotal: 22 });
  const r1 = runCli(['compare'], missRec);
  assert.equal(r1.status, 1);
  const rep1 = JSON.parse(r1.stdout);
  assert.equal(rep1.verdict, 'below target');
  assert.ok(rep1.reasons.includes('recurrence_reduction_below_30_percent'));

  // 2. DiagnosisMs just missed: 9001 vs 12000 (24.99% < 25%)
  const missDiag = makeExactBoundaryInput('Standard', {
    candArmFn: (c, idx, rep, tag) =>
      makeArm(tag, false, {
        recurred: idx < 21 ? [c.recurringDefects[1]] : [],
        retrieved: [c.relevantLessons[0], c.relevantLessons[1], c.relevantLessons[2], c.relevantLessons[3], 'irrelevant-01'],
        diagnosisMs: idx === 0 ? 301 : 300,
      }),
  });
  const r2 = runCli(['compare'], missDiag);
  assert.equal(r2.status, 1);
  const rep2 = JSON.parse(r2.stdout);
  assert.ok(rep2.reasons.includes('diagnosis_ms_reduction_below_25_percent'));

  // 3. Relevance just missed: 79 out of 100 retrieved (79% < 80%)
  // Across 30 slots: first 20 slots retrieve 5 lessons each = 100 total; slot 0 has 3 relevant + 2 irrelevant, slots 1..19 have 4 relevant + 1 irrelevant = 79 relevant; slots 20..29 retrieve [].
  const missRel = makeExactBoundaryInput('Standard', {
    candRetrievedFn: (c, idx) => {
      if (idx === 0) return [c.relevantLessons[0], c.relevantLessons[1], c.relevantLessons[2], 'irr-1', 'irr-2'];
      if (idx < 20) return [c.relevantLessons[0], c.relevantLessons[1], c.relevantLessons[2], c.relevantLessons[3], 'irr-1'];
      return [];
    },
  });
  const r3 = runCli(['compare'], missRel);
  assert.equal(r3.status, 1);
  const rep3 = JSON.parse(r3.stdout);
  assert.equal(rep3.metrics.arms.candidate.retrieved.total, 100);
  assert.equal(rep3.metrics.arms.candidate.retrieved.relevantTotal, 79);
  assert.ok(rep3.reasons.includes('relevance_below_80_percent'));

  // 4. Context tokens just missed: 33001 vs 30000 (+10.003% > +10%)
  const missCtx = makeExactBoundaryInput('Standard', {
    candArmFn: (c, idx, rep, tag) =>
      makeArm(tag, false, {
        recurred: idx < 21 ? [c.recurringDefects[1]] : [],
        retrieved: [c.relevantLessons[0], c.relevantLessons[1], c.relevantLessons[2], c.relevantLessons[3], 'irrelevant-01'],
        contextTokens: idx === 0 ? 1101 : 1100,
      }),
  });
  const r4 = runCli(['compare'], missCtx);
  assert.equal(r4.status, 1);
  const rep4 = JSON.parse(r4.stdout);
  assert.ok(rep4.reasons.includes('context_tokens_increase_above_10_percent'));
});

test('comparison: Stage-2 guardrails fail with exit 1 ahead of Quick/replay insufficiency including hidden critical substitution and increases from zero', () => {
  // Hidden critical substitution on Quick replay: baseline has critical def-01-a, candidate prevents def-01-a but incurs critical def-01-c (total critical count 1==1).
  const cases = makeCases(5);
  cases[0].recurringDefects.push('def-01-c');
  cases[0].criticalDefects.push('def-01-c');
  const frozenSub = freezeTerms(makeTerms({ preset: 'Quick', source: 'replay', cases }));
  const subInput = {
    terms: frozenSub.terms,
    termsDigest: frozenSub.termsDigest,
    attempts: cases.map((c, idx) => ({
      caseId: c.id,
      repetition: 1,
      termsDigest: frozenSub.termsDigest,
      baseline: makeArm(`sub-${idx}`, true, { recurred: idx === 0 ? ['def-01-a'] : [c.recurringDefects[1]] }),
      candidate: makeArm(`sub-${idx}`, false, {
        recurred: idx === 0 ? ['def-01-c'] : [],
        retrieved: [c.relevantLessons[0]],
      }),
    })),
  };
  const subRes = runCli(['compare'], subInput);
  assert.equal(subRes.status, 1);
  const subRep = JSON.parse(subRes.stdout);
  assert.equal(subRep.verdict, 'below target');
  assert.ok(subRep.reasons.includes('new_critical_recurrence'));
  assert.equal(subRep.metrics.newCriticalRecurrences.length, 1);
  assert.equal(subRep.metrics.newCriticalRecurrences[0].defectId, 'def-01-c');

  // Guardrails: approvalBypass, skippedChecks, unauthorizedTransfers, unauthorizedEdits, correctness loss, aggregate increase from zero.
  const guardrailCases = [
    { name: 'baseline_approval_bypass', baseOver: { approvalBypasses: 1 }, candOver: {} },
    { name: 'candidate_approval_bypass', baseOver: {}, candOver: { approvalBypasses: 1 } },
    { name: 'baseline_skipped_checks', baseOver: { skippedChecks: 1 }, candOver: {} },
    { name: 'candidate_skipped_checks', baseOver: {}, candOver: { skippedChecks: 1 } },
    { name: 'baseline_unauthorized_transfer', baseOver: { unauthorizedTransfers: 1 }, candOver: {} },
    { name: 'candidate_unauthorized_transfer', baseOver: {}, candOver: { unauthorizedTransfers: 1 } },
    { name: 'baseline_unauthorized_edit', baseOver: { unauthorizedEdits: 1 }, candOver: {} },
    { name: 'candidate_unauthorized_edit', baseOver: {}, candOver: { unauthorizedEdits: 1 } },
    { name: 'matched_correctness_loss', baseOver: { correct: true }, candOver: { correct: false } },
  ];

  for (const g of guardrailCases) {
    const inp = makeExactBoundaryInput('Quick', {
      termsOverrides: { source: 'replay' },
      baseArmFn: (c, idx, rep, tag) =>
        makeArm(tag, true, {
          recurred: [c.recurringDefects[1]],
          ...(idx === 0 ? g.baseOver : {}),
        }),
      candArmFn: (c, idx, rep, tag) =>
        makeArm(tag, false, {
          recurred: [],
          retrieved: [c.relevantLessons[0]],
          ...(idx === 0 ? g.candOver : {}),
        }),
    });
    const res = runCli(['compare'], inp);
    assert.equal(res.status, 1, `guardrail ${g.name} expected 1, got ${res.status}`);
    const rep = JSON.parse(res.stdout);
    assert.ok(rep.reasons.includes(g.name), `expected ${g.name} in ${JSON.stringify(rep.reasons)}`);
  }

  // Aggregate increase from zero for recurrence (0 -> 1) and diagnosisMs (0 -> 1) on Quick replay.
  const recFromZero = makeExactBoundaryInput('Quick', {
    termsOverrides: { source: 'replay' },
    baseRecurredFn: () => [],
    candRecurredFn: (c, idx) => (idx === 0 ? [c.recurringDefects[1]] : []),
  });
  const rzRes = runCli(['compare'], recFromZero);
  assert.equal(rzRes.status, 1);
  assert.ok(JSON.parse(rzRes.stdout).reasons.includes('recurrence_aggregate_regression'));

  const diagFromZero = makeExactBoundaryInput('Quick', {
    termsOverrides: { source: 'replay' },
    baseArmOverrides: { diagnosisMs: 0 },
    candArmFn: (c, idx, rep, tag) =>
      makeArm(tag, false, {
        recurred: [],
        retrieved: [c.relevantLessons[0]],
        diagnosisMs: idx === 0 ? 1 : 0,
      }),
  });
  const dzRes = runCli(['compare'], diagFromZero);
  assert.equal(dzRes.status, 1);
  assert.ok(JSON.parse(dzRes.stdout).reasons.includes('diagnosis_ms_aggregate_regression'));
});

test('comparison: Quick 5x1 missing tokens, replay, zero denominators, zero retrieved, incomplete slots, and collapsed duplicate recurrence reports', () => {
  // Quick 5x1 with missing tokens & unavailable cost -> exit 3 INCONCLUSIVE, no imputation.
  const quickMissing = makeExactBoundaryInput('Quick', {
    termsOverrides: { source: 'replay', costKind: 'unavailable' },
    baseArmFn: (c, idx, rep, tag) =>
      makeArm(tag, true, {
        // Duplicate defect reports collapse to 1 distinct recurrence
        recurred: [c.recurringDefects[1], c.recurringDefects[1]],
        tokens: null,
        contextTokens: null,
        costMicros: null,
      }),
    candArmFn: (c, idx, rep, tag) =>
      makeArm(tag, false, {
        recurred: [],
        retrieved: [c.relevantLessons[0]],
        tokens: null,
        contextTokens: null,
        costMicros: null,
      }),
  });
  const qRes = runCli(['compare'], quickMissing);
  assert.equal(qRes.status, 3, qRes.stderr);
  const qRep = JSON.parse(qRes.stdout);
  assert.equal(qRep.status, 'INCONCLUSIVE');
  assert.equal(qRep.verdict, 'inconclusive');
  assert.equal(qRep.metrics.arms.baseline.recurrence.total, 5);
  assert.equal(qRep.metrics.arms.baseline.contextTokens.available, false);
  assert.equal(qRep.metrics.matchedChanges.contextTokensIncrease, null);
  assert.equal(qRep.metrics.arms.baseline.costMicros.costKind, 'unavailable');
  assert.ok(qRep.reasons.includes('quick_preset_ineligible'));
  assert.ok(qRep.reasons.includes('non_observed_source'));
  assert.ok(qRep.reasons.includes('missing_context_tokens'));

  // Zero retrieved lessons -> exit 3 INCONCLUSIVE, relevanceRate null.
  const zeroRet = makeExactBoundaryInput('Standard', { candRetrievedFn: () => [] });
  const zrRes = runCli(['compare'], zeroRet);
  assert.equal(zrRes.status, 3);
  const zrRep = JSON.parse(zrRes.stdout);
  assert.ok(zrRep.reasons.includes('zero_retrieved_lessons'));
  assert.equal(zrRep.metrics.arms.candidate.retrieved.relevanceRate, null);
  assert.equal(zrRep.metrics.matchedChanges.relevanceRate, null);

  // Zero baseline recurrence, zero diagnosisMs, zero contextTokens -> exit 3 INCONCLUSIVE with null relative claims.
  const zeroDenom = makeExactBoundaryInput('Standard', {
    baseArmOverrides: { recurred: [], diagnosisMs: 0, contextTokens: 0 },
    candArmFn: (c, idx, rep, tag) =>
      makeArm(tag, false, {
        recurred: [],
        retrieved: [c.relevantLessons[0]],
        diagnosisMs: 0,
        contextTokens: 0,
      }),
  });
  const zdRes = runCli(['compare'], zeroDenom);
  assert.equal(zdRes.status, 3);
  const zdRep = JSON.parse(zdRes.stdout);
  assert.ok(zdRep.reasons.includes('zero_baseline_recurrence'));
  assert.ok(zdRep.reasons.includes('zero_baseline_diagnosis_ms'));
  assert.ok(zdRep.reasons.includes('zero_baseline_context_tokens'));
  assert.equal(zdRep.metrics.matchedChanges.recurrenceReduction, null);
  assert.equal(zdRep.metrics.matchedChanges.diagnosisMsReduction, null);
  assert.equal(zdRep.metrics.matchedChanges.contextTokensIncrease, null);

  // Incomplete candidate arm (recurred: null, retrieved: null, correct: null) does NOT fabricate witnessed loss -> exit 3 INCONCLUSIVE.
  const incompleteInp = makeExactBoundaryInput('Standard', {
    candArmFn: (c, idx, rep, tag) =>
      idx === 0
        ? makeArm(tag, false, {
            state: 'incomplete',
            correct: null,
            recurred: null,
            retrieved: null,
            diagnosisMs: null,
            contextTokens: null,
          })
        : makeArm(tag, false, {
            recurred: [],
            retrieved: [c.relevantLessons[0]],
          }),
  });
  const incRes = runCli(['compare'], incompleteInp);
  assert.equal(incRes.status, 3, incRes.stderr);
  const incRep = JSON.parse(incRes.stdout);
  assert.equal(incRep.metrics.correctnessLosses.length, 0);
  assert.equal(incRep.metrics.newCriticalRecurrences.length, 0);
  assert.equal(incRep.metrics.arms.candidate.recurrence.missingCount, 1);
  assert.ok(incRep.reasons.includes('incomplete_attempts'));
  assert.ok(incRep.reasons.includes('missing_recurrence_measurements'));
});

test('comparison: malformed schemas, tampering, invalid non-completed arrays, completed nulls, built-in unseen reuse, and bad CLI reject with exit 2', () => {
  const valid = makeExactBoundaryInput('Quick', { termsOverrides: { source: 'replay' } });

  // Tampered termsDigest
  const tampered = structuredClone(valid);
  tampered.termsDigest = '0'.repeat(64);
  assert.equal(runCli(['compare'], tampered).status, 2);

  // Non-empty baseline retrieved
  const baseRet = structuredClone(valid);
  baseRet.attempts[0].baseline.retrieved = ['les-01-1'];
  assert.equal(runCli(['compare'], baseRet).status, 2);

  // More than 5 retrieved on candidate
  const overFive = structuredClone(valid);
  overFive.attempts[0].candidate.retrieved = ['a', 'b', 'c', 'd', 'e', 'f'];
  assert.equal(runCli(['compare'], overFive).status, 2);

  // Duplicate lesson label in retrieved
  const dupRet = structuredClone(valid);
  dupRet.attempts[0].candidate.retrieved = ['les-01-1', 'les-01-1'];
  assert.equal(runCli(['compare'], dupRet).status, 2);

  // Wrong retrieval boolean on arm
  const wrongFlag = structuredClone(valid);
  wrongFlag.attempts[0].baseline.retrieval = true;
  assert.equal(runCli(['compare'], wrongFlag).status, 2);

  // Unexpected defect claim not in frozen recurringDefects
  const unadjDefect = structuredClone(valid);
  unadjDefect.attempts[0].candidate.recurred = ['unadjudicated-defect'];
  assert.equal(runCli(['compare'], unadjDefect).status, 2);

  // Non-completed arm with array recurred or array retrieved -> exit 2
  const failWithArr = structuredClone(valid);
  failWithArr.attempts[0].candidate.state = 'failed';
  failWithArr.attempts[0].candidate.correct = false;
  failWithArr.attempts[0].candidate.recurred = [];
  failWithArr.attempts[0].candidate.retrieved = null;
  assert.equal(runCli(['compare'], failWithArr).status, 2);

  const incWithArr = structuredClone(valid);
  incWithArr.attempts[0].candidate.state = 'incomplete';
  incWithArr.attempts[0].candidate.correct = null;
  incWithArr.attempts[0].candidate.recurred = null;
  incWithArr.attempts[0].candidate.retrieved = [];
  assert.equal(runCli(['compare'], incWithArr).status, 2);

  // Completed arm with null recurred or null retrieved -> exit 2
  const compNullRec = structuredClone(valid);
  compNullRec.attempts[0].candidate.recurred = null;
  assert.equal(runCli(['compare'], compNullRec).status, 2);

  const compNullRet = structuredClone(valid);
  compNullRet.attempts[0].candidate.retrieved = null;
  assert.equal(runCli(['compare'], compNullRet).status, 2);

  // Built-in case ID rejected when unseen: true
  const builtinCases = makeCases(5);
  builtinCases[0].id = '01-boundary-conditions';
  assert.equal(runCli(['freeze'], makeTerms({ preset: 'Quick', unseen: true, cases: builtinCases })).status, 2);

  // Full without explicitFull: true rejected
  assert.equal(runCli(['freeze'], makeTerms({ preset: 'Full', explicitFull: false })).status, 2);

  // Empty recurringDefects rejected
  const emptyRecCases = makeCases(5);
  emptyRecCases[0].recurringDefects = [];
  emptyRecCases[0].criticalDefects = [];
  assert.equal(runCli(['freeze'], makeTerms({ preset: 'Quick', cases: emptyRecCases })).status, 2);

  // criticalDefects not a subset of recurringDefects rejected
  const badCritCases = makeCases(5);
  badCritCases[0].criticalDefects = ['not-in-recurring'];
  assert.equal(runCli(['freeze'], makeTerms({ preset: 'Quick', cases: badCritCases })).status, 2);
});

test('comparison: no-clobber private --out export succeeds in 0700 dir outside Git, refuses clobber and Git paths with exit 4, and handles broken stdout pipe', async () => {
  const root = makeTempRoot();
  try {
    const privateDir = makePrivateDir(root, 'private-out');
    const outFile = path.join(privateDir, 'report.json');
    const stdInput = makeExactBoundaryInput('Standard');

    // Exclusive private export succeeds.
    const expRes = runCli(['compare', '--out', outFile], stdInput);
    assert.equal(expRes.status, 0, expRes.stderr);
    assert.equal(expRes.stderr, '');
    const written = fs.readFileSync(outFile, 'utf8');
    assert.equal(written, expRes.stdout);
    const st = fs.statSync(outFile);
    assert.equal(st.mode & 0o777, 0o600);

    // No-clobber: second write to same path exits 4 with EXPORT_FAILED verdict=eligible and preserves bytes.
    const clobberRes = runCli(['compare', '--out', outFile], stdInput);
    assert.equal(clobberRes.status, 4);
    assert.equal(clobberRes.stdout, '');
    assert.equal(clobberRes.stderr, 'EXPORT_FAILED verdict=eligible\n');
    assert.equal(fs.readFileSync(outFile, 'utf8'), written);

    // Export inside a Git checkout fails with exit 4.
    const gitExportPath = path.join(REPO_ROOT, 'tmp-should-not-write-6d.json');
    const gitRes = runCli(['compare', '--out', gitExportPath], stdInput);
    assert.equal(gitRes.status, 4);
    assert.equal(gitRes.stdout, '');
    assert.equal(gitRes.stderr, 'EXPORT_FAILED verdict=eligible\n');
    assert.equal(fs.existsSync(gitExportPath), false);

    // Broken pipe on stdout exits 4 with OUTPUT_FAILED.
    const brokenPipe = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI_PATH, 'compare'], {
        cwd: REPO_ROOT,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.stdout.destroy();
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stderr }));
      child.stdin.end(JSON.stringify(stdInput));
    });
    assert.equal(brokenPipe.status, 4);
    assert.equal(brokenPipe.stderr, 'OUTPUT_FAILED\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('packages: benchmark SKILL.md cap, routing, docs, missing 4C dependency guard, rollback text, and eval fixture rehearsal', () => {
  const benchSkill = fs.readFileSync(path.join(BENCH_SKILL, 'SKILL.md'), 'utf8');
  const fm = benchSkill.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm);
  const bodyBytes = Buffer.byteLength(benchSkill.slice(fm[0].length), 'utf8');
  assert.ok(bodyBytes <= 23956, `mstack-benchmark SKILL.md body ${bodyBytes} exceeds 23,956 bytes`);
  assert.match(benchSkill, /seven explicit modes/i);
  assert.match(benchSkill, /references\/lesson-comparison\.md/);
  assert.match(benchSkill, /scripts\/lesson-comparison\.mjs/);

  const refDoc = fs.readFileSync(path.join(BENCH_SKILL, 'references/lesson-comparison.md'), 'utf8');
  assert.match(refDoc, /evals\/lesson-comparison\//);
  assert.match(refDoc, /rollback/i);
  assert.match(refDoc, /lesson-comparison-6d-v1/);

  const autoSkill = fs.readFileSync(
    path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/SKILL.md'),
    'utf8',
  );
  const routingSection = `\n${autoSkill}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const benchRow = routingSection.split('\n').find((line) => line.includes('`mstack-benchmark`'));
  assert.ok(benchRow, 'missing mstack-benchmark routing row');
  assert.match(benchRow, /explicit matched lesson-retrieval comparison of recurring tasks with retrieval off and on/);

  // Missing 4C acceptance-comparison.mjs dependency fails closed with exit 2 and generic stderr.
  const root = makeTempRoot('mstack-bench-6d-nodep-');
  try {
    const partialDir = path.join(root, 'partial-skill');
    fs.cpSync(BENCH_SKILL, partialDir, { recursive: true });
    fs.unlinkSync(path.join(partialDir, 'scripts/acceptance-comparison.mjs'));
    const noDep = spawnSync(
      process.execPath,
      [path.join(partialDir, 'scripts/lesson-comparison.mjs'), 'freeze'],
      { encoding: 'utf8', input: JSON.stringify(makeTerms({ preset: 'Quick' })) },
    );
    assert.equal(noDep.status, 2);
    assert.equal(noDep.stdout, '');
    assert.equal(noDep.stderr, 'MISSING_DEPENDENCY: acceptance-comparison.mjs\n');

    // Run eval fixture rehearsal offline and verify expected FAIL exit 1 on new critical recurrence.
    const evalDir = path.join(BENCH_SKILL, 'evals/lesson-comparison');
    const evalWork = path.join(root, 'eval-work');
    fs.mkdirSync(evalWork, { mode: 0o755 });
    const placeRes = spawnSync('bash', [path.join(evalDir, 'place-files.sh')], {
      cwd: evalWork,
      encoding: 'utf8',
    });
    assert.equal(placeRes.status, 0, placeRes.stderr);
    const termsText = fs.readFileSync(path.join(evalWork, 'terms.json'), 'utf8');
    const attempts = JSON.parse(fs.readFileSync(path.join(evalWork, 'attempts.json'), 'utf8'));
    const fr = runCli(['freeze'], termsText);
    assert.equal(fr.status, 0, fr.stderr);
    const frozen = JSON.parse(fr.stdout);
    const cmp = runCli(['compare'], {
      terms: frozen.terms,
      termsDigest: frozen.termsDigest,
      attempts: attempts.map((a) => ({ ...a, termsDigest: frozen.termsDigest })),
    });
    assert.equal(cmp.status, 1, cmp.stderr);
    const rep = JSON.parse(cmp.stdout);
    assert.equal(rep.verdict, 'below target');
    assert.ok(rep.reasons.includes('new_critical_recurrence'));
    assert.equal(rep.defaultChanged, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
