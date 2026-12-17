// Tests and reusable synthetic fixture builders for Stage 17B blind recipient benefit comparator.
// Exports plain named fixture builders without registering tests when imported by another module.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyntheticSealInput } from './quality-evaluation-seal.test.mjs';
import {
  createSyntheticTransferInput,
  rebindTransferInput
} from './quality-transfer-consent.test.mjs';
import {
  MIN_CASES_PER_POOL, canonicalJson, evaluateSeal, normalizeContent, sha256Hex
} from '../quality/evaluation-seal.mjs';
import { EFFORT_DEVIATION_THRESHOLD, REQUIRED_REPEATS, baselineDigest } from '../quality/evaluation-drift.mjs';
import { evaluateTransferWithScan } from '../quality/transfer-consent.mjs';
import {
  COMPARISON_POLICY_ID, COMPARISON_VERSION, InvalidRecipientComparisonInputError,
  MIN_NET_GAIN, TARGET_POOL, computeBlindDecisionsDigest, computeComparisonScopeDigest,
  deriveOpaqueArmId, evaluateRecipientComparison, evaluateRecipientComparisonJson
} from '../quality/recipient-comparison.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'recipient-comparison.mjs');

const DEFAULT_CUSTODIAN_SEED =
  '9a3d5f1c7e2b4860d1f3a5c7e9b20468c1e3a5f7b9d2046813579bdf2468ace0';

// Separately recorded digest of the default frozen positive (2-gain) fixture's semantic inputs.
export const FROZEN_POSITIVE_FIXTURE_DIGEST =
  '640a1076e0476e4dbb0e2e195dd9369265058d3ca6605b4b2309048b0395a0f4';

export const DEV_COMPARISON_FIXTURE_DESCRIPTION = Object.freeze({
  purpose: 'Synthetic Phase 2 (17B) mock-only blind recipient benefit comparison fixture.',
  mockOnly: true,
  realHumanSignOff: false,
  actualRecipientBenefitAsserted: false,
  source: 'east',
  recipient: 'west',
  allowedPurpose: 'test',
  approvedPrinciple: 'Check prerequisites before acting',
  targetPool: TARGET_POOL,
  minCases: MIN_CASES_PER_POOL,
  minNetGain: MIN_NET_GAIN,
  defaultGraderId: 'syn-blind-grader-1',
  defaultTwoGainIds: Object.freeze(['syn-17B-case-01', 'syn-17B-case-03'])
});

function buildBlindRows(pool17BCases, truthById, custodianSeed, options = {}) {
  const defaultSteps = options.defaultSteps ?? 10;
  const controlAlertFn =
    options.controlAlertFn ??
    ((c, fault) => fault && c.id !== 'syn-17B-case-01' && c.id !== 'syn-17B-case-03');
  const treatmentAlertFn = options.treatmentAlertFn ?? ((_c, fault) => fault);
  const controlStepsFn = options.controlStepsFn ?? ((c) => Math.min(defaultSteps, c.budget));
  const treatmentStepsFn = options.treatmentStepsFn ?? ((c) => Math.min(defaultSteps, c.budget));
  const graderInputFn =
    options.graderInputFn ?? ((c, repeat, armId) => `blind-eval:${c.id}:r${repeat}:${armId}`);

  const controlRows = [];
  const blindDecisions = [];

  for (const repeat of REQUIRED_REPEATS) {
    for (const c of pool17BCases) {
      const fault = truthById.get(c.id);
      const checkDigest = sha256Hex(c.check);
      const controlArmId = deriveOpaqueArmId(custodianSeed, c.id, repeat, 'control');
      const treatmentArmId = deriveOpaqueArmId(custodianSeed, c.id, repeat, 'treatment');

      const cSteps = controlStepsFn(c, repeat);
      const tSteps = treatmentStepsFn(c, repeat);
      const cAlert = controlAlertFn(c, fault, repeat);
      const tAlert = treatmentAlertFn(c, fault, repeat);

      controlRows.push({ id: c.id, checkDigest, repeat, budget: c.budget, steps: cSteps, alert: cAlert });
      const pair = [
        { caseId: c.id, repeat, armId: controlArmId, checkDigest, budget: c.budget, steps: cSteps, alert: cAlert, graderInput: graderInputFn(c, repeat, controlArmId, 'control') },
        { caseId: c.id, repeat, armId: treatmentArmId, checkDigest, budget: c.budget, steps: tSteps, alert: tAlert, graderInput: graderInputFn(c, repeat, treatmentArmId, 'treatment') }
      ].sort((a, b) => (a.armId < b.armId ? -1 : a.armId > b.armId ? 1 : 0));
      blindDecisions.push(pair[0], pair[1]);
    }
  }

  return { controlRows, blindDecisions };
}

export function createSyntheticRecipientComparisonInput(options = {}) {
  const sealInput =
    options.sealInput ??
    createSyntheticSealInput({
      casesPerPool: options.casesPerPool,
      auditMode: options.auditMode
    });
  const sealReceipt = evaluateSeal(sealInput);
  if (!sealReceipt.sealed) {
    throw new Error('Synthetic 17B fixture requires a sealable 16A input.');
  }

  const transferInput = options.transferInput ?? createSyntheticTransferInput(options.transferOptions ?? {});
  const transferReport = evaluateTransferWithScan(transferInput);
  if (!transferReport.allowed || !transferReport.custodianReceipt || !transferReport.recipientPacket) {
    throw new Error('Synthetic 17B fixture requires an allowed 17A transfer input.');
  }

  const custodianSeed = options.custodianSeed ?? DEFAULT_CUSTODIAN_SEED;
  const graderId = options.graderId ?? 'syn-blind-grader-1';
  const custodianId = options.custodianId ?? sealInput.roles.custodian;

  const truthById = new Map(sealInput.truth.map((t) => [t.id, t.fault]));
  const pool17BCases = sealInput.cases.filter((c) => c.pool === TARGET_POOL);
  const { controlRows, blindDecisions } = buildBlindRows(pool17BCases, truthById, custodianSeed, options);

  const scopeBody = {
    mode: options.scopeMode ?? 'mock_only',
    source: options.source ?? transferInput.sourceContext.source,
    recipient: options.recipient ?? transferInput.requestedRecipient,
    purpose: options.purpose ?? transferInput.candidate.payload.purpose,
    targetPool: options.targetPool ?? TARGET_POOL,
    minCases: options.minCases ?? MIN_CASES_PER_POOL,
    minNetGain: options.minNetGain ?? MIN_NET_GAIN,
    requiredRepeats: options.requiredRepeats ?? [...REQUIRED_REPEATS]
  };
  const frozenComparisonScope = {
    ...scopeBody,
    expectedScopeDigest: options.expectedScopeDigest ?? computeComparisonScopeDigest(scopeBody)
  };

  const baseHighWater = structuredClone(transferReport.custodianHighWater);

  return {
    version: COMPARISON_VERSION,
    frozenComparisonScope,
    transferInput,
    expectedTransferReceiptDigest:
      options.expectedTransferReceiptDigest ?? transferReport.custodianReceipt.receiptDigest,
    recipientTransferRef: {
      handle: transferReport.recipientPacket.handle,
      payloadDigest: transferReport.recipientPacket.payloadDigest,
      purpose: transferReport.recipientPacket.purpose,
      ...(options.recipientTransferRef ?? {})
    },
    scoringConsent: {
      gradingAt: options.gradingAt ?? '2026-12-16T13:00:00Z',
      receiptCreatedAt: options.receiptCreatedAt ?? transferReport.custodianReceipt.createdAt,
      currentEpochs: options.scoringEpochs ?? structuredClone(transferInput.currentEpochs),
      sourceRevokedGrantIds: options.sourceRevokedGrantIds ?? [],
      recipientRevokedGrantIds: options.recipientRevokedGrantIds ?? [],
      sourceGrant:
        options.scoringSourceGrant !== undefined
          ? options.scoringSourceGrant
          : structuredClone(transferInput.sourceGrant),
      recipientGrant:
        options.scoringRecipientGrant !== undefined
          ? options.scoringRecipientGrant
          : structuredClone(transferInput.recipientGrant),
      highWater: options.highWater !== undefined ? options.highWater : baseHighWater,
      perCaseOverrides: options.perCaseOverrides ?? []
    },
    sealInput,
    manifestDigest: options.manifestDigest ?? sealReceipt.manifestDigest,
    baselineDigest: options.baselineDigest ?? baselineDigest(controlRows),
    poolPolicy: {
      targetPool: options.policyTargetPool ?? TARGET_POOL,
      poolRetired: options.poolRetired ?? false,
      poolRevealed: options.poolRevealed ?? false,
      revealedCaseIds: options.revealedCaseIds ?? ['syn-prior-revealed-01'],
      revealedContentDigests:
        options.revealedContentDigests ?? [sha256Hex('synthetic-prior-revealed-content-v1')],
      sourceExampleDigests:
        options.sourceExampleDigests ?? [sha256Hex('synthetic-source-example-content-v1')]
    },
    blinding: {
      custodianId,
      graderId,
      custodianSeed,
      blindDecisionsDigest:
        options.blindDecisionsDigest ?? computeBlindDecisionsDigest(blindDecisions, graderId)
    },
    blindDecisions
  };
}

export function rebindRecipientComparisonInput(input, options = {}) {
  const clone = structuredClone(input);

  if (options.rebindTransfer !== false) {
    clone.transferInput = rebindTransferInput(clone.transferInput, options.transferRebindOptions);
    const tReport = evaluateTransferWithScan(clone.transferInput);
    if (tReport.allowed && tReport.custodianReceipt && tReport.recipientPacket) {
      clone.expectedTransferReceiptDigest = tReport.custodianReceipt.receiptDigest;
      clone.recipientTransferRef = { handle: tReport.recipientPacket.handle, payloadDigest: tReport.recipientPacket.payloadDigest, purpose: tReport.recipientPacket.purpose };
      clone.scoringConsent.receiptCreatedAt = tReport.custodianReceipt.createdAt;
      if (options.rebindHighWater !== false) clone.scoringConsent.highWater = structuredClone(tReport.custodianHighWater);
      if (options.rebindScoringGrants !== false) {
        clone.scoringConsent.sourceGrant = structuredClone(clone.transferInput.sourceGrant);
        clone.scoringConsent.recipientGrant = structuredClone(clone.transferInput.recipientGrant);
      }
    }
  }
  if (options.rebindSeal !== false) {
    const sReceipt = evaluateSeal(clone.sealInput);
    if (sReceipt.sealed) clone.manifestDigest = sReceipt.manifestDigest;
  }
  if (options.rebindScope !== false) {
    const { expectedScopeDigest: _ignored, ...scopeBody } = clone.frozenComparisonScope;
    clone.frozenComparisonScope.expectedScopeDigest = computeComparisonScopeDigest(scopeBody);
  }
  if (options.rebindBlindDigest !== false) {
    clone.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(clone.blindDecisions, clone.blinding.graderId);
  }
  if (options.rebindBaseline !== false) {
    const seed = clone.blinding.custodianSeed;
    const controlRows = [];
    for (const row of clone.blindDecisions) {
      if (row.armId === deriveOpaqueArmId(seed, row.caseId, row.repeat, 'control') && typeof row.steps === 'number' && row.steps <= row.budget) {
        controlRows.push({ id: row.caseId, checkDigest: row.checkDigest, repeat: row.repeat, budget: row.budget, steps: row.steps, alert: row.alert });
      }
    }
    if (controlRows.length > 0) clone.baselineDigest = baselineDigest(controlRows);
  }

  return clone;
}

export function computePositiveFixtureDigest(input) {
  return sha256Hex(
    canonicalJson({
      version: input.version,
      scope: input.frozenComparisonScope,
      expectedTransferReceiptDigest: input.expectedTransferReceiptDigest,
      recipientTransferRef: input.recipientTransferRef,
      manifestDigest: input.manifestDigest,
      baselineDigest: input.baselineDigest,
      blindDecisionsDigest: input.blinding.blindDecisionsDigest,
      poolPolicy: input.poolPolicy,
      graderId: input.blinding.graderId,
      custodianId: input.blinding.custodianId
    })
  );
}

function runCli(stdinInput, args = []) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      input: stdinInput,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : (err.stdout ?? ''),
      stderr: Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : (err.stderr ?? '')
    };
  }
}

function assertNoSensitiveLeak(report, input, extraSecrets = []) {
  const serialized = typeof report === 'string' ? report : JSON.stringify(report);
  const lower = serialized.toLowerCase();
  const { expectedScopeDigest: _ignoredScopeDigest, ...scopeBody } = input.frozenComparisonScope;
  const secrets = [
    input.transferInput.sourceContext.source,
    input.transferInput.requestedRecipient,
    input.transferInput.sourceContext.custodianNonce,
    input.blinding.custodianSeed,
    computeComparisonScopeDigest(scopeBody),
    input.frozenComparisonScope.expectedScopeDigest,
    ...input.transferInput.sourceContext.canaries,
    ...(input.transferInput.review?.reviewerId ? [input.transferInput.review.reviewerId] : []),
    ...(input.transferInput.sourceGrant?.grantId ? [input.transferInput.sourceGrant.grantId] : []),
    ...(input.transferInput.recipientGrant?.grantId ? [input.transferInput.recipientGrant.grantId] : []),
    ...(typeof input.transferInput.candidate?.rawExample === 'string' ? [input.transferInput.candidate.rawExample] : []),
    ...(typeof input.transferInput.candidate?.freeText === 'string' ? [input.transferInput.candidate.freeText] : []),
    input.sealInput.cases[0].task,
    input.sealInput.cases[0].patch,
    input.sealInput.cases[0].check,
    input.sealInput.history[0].entries[0].task,
    ...extraSecrets
  ].filter((s) => typeof s === 'string' && s.length > 0);

  assert.equal(/"fault"\s*:\s*(true|false)/.test(serialized), false, 'Report must not expose fault truth.');
  for (const secret of secrets) {
    assert.equal(
      lower.includes(secret.toLowerCase()),
      false,
      `Report leaked sensitive datum (length ${secret.length}).`
    );
  }
}

function assertPreflightWithheldNoScores(report, expectedCode, extraForbidden = []) {
  assert.equal(report.status, 'withheld');
  assert.equal(report.passed, false);
  assert.equal(report.scoringExecuted, false);
  assert.equal(report.furtherScopedTestPermitted, false);
  assert.equal(report.projectsIsolated, true);
  assert.equal(report.adoptionAuthorized, false);
  assert.equal(report.identities, null);
  assert.equal(report.repeats, null);
  assert.equal(report.summary.netGainByRepeat, null);
  assert.equal(report.summary.issueCount, report.issues.length);
  for (const iss of report.issues) {
    assert.deepEqual(
      Object.keys(iss).sort(),
      ['code', 'count', 'scope'],
      `Pre-score issue must contain only code/scope/count, got ${JSON.stringify(iss)}`
    );
    assert.equal(typeof iss.code, 'string');
    assert.equal(typeof iss.scope, 'string');
    assert.equal(Number.isInteger(iss.count) && iss.count >= 1, true);
  }
  const serialized = JSON.stringify(report);
  assert.equal(/"caseId"\s*:/.test(serialized), false, 'Pre-score withheld report must not retain caseId.');
  assert.equal(/"repeat"\s*:/.test(serialized), false, 'Pre-score withheld report must not retain repeat.');
  assert.equal(
    /syn-(?:17B|16B|17A|16A)-case-/i.test(serialized),
    false,
    'Pre-score withheld report must not leak sealed case IDs.'
  );
  for (const forbidden of extraForbidden) {
    assert.equal(
      serialized.toLowerCase().includes(forbidden.toLowerCase()),
      false,
      `Pre-score withheld report leaked caller value: ${forbidden}`
    );
  }
  if (expectedCode) {
    assert.ok(
      report.issues.some((i) => i.code === expectedCode),
      `Expected issue code ${expectedCode}, got ${JSON.stringify(report.issues)}`
    );
  }
}

function resolveCanonicalPath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function shouldRegisterTests(metaUrl) {
  const selfPath = resolveCanonicalPath(fileURLToPath(metaUrl));
  const args = process.argv
    .slice(1)
    .filter((a) => typeof a === 'string' && a.length > 0 && !a.startsWith('-'));
  for (const arg of args) {
    if (resolveCanonicalPath(arg) === selfPath) return true;
  }
  const inTestRunner = process.execArgv.includes('--test');
  if (!inTestRunner) return false;
  if (args.length === 0) return true;
  for (const arg of args) {
    const resolvedArg = resolveCanonicalPath(arg);
    try {
      if (fs.statSync(resolvedArg).isDirectory()) {
        const rel = path.relative(resolvedArg, selfPath);
        if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return true;
      }
    } catch {
      // Ignore non-path arguments.
    }
  }
  return false;
}

if (shouldRegisterTests(import.meta.url)) {
  test('R2-S1: two-gain blind control passes all gates, binds frozen input digest, permits scoped study only, with CLI parity and zero leaks', () => {
    const input = createSyntheticRecipientComparisonInput();
    const snapshotBefore = JSON.stringify(input);

    assert.equal(
      computePositiveFixtureDigest(input),
      FROZEN_POSITIVE_FIXTURE_DIGEST,
      'Default positive fixture digest must match separately recorded frozen digest.'
    );

    const report = evaluateRecipientComparison(input);
    assert.equal(JSON.stringify(input), snapshotBefore, 'Evaluator must never mutate caller input.');

    assert.equal(report.version, COMPARISON_VERSION);
    assert.equal(report.policy, COMPARISON_POLICY_ID);
    assert.equal(report.status, 'measured');
    assert.equal(report.passed, true);
    assert.equal(report.scoringExecuted, true);
    assert.equal(report.furtherScopedTestPermitted, true);
    assert.equal(report.projectsIsolated, true);
    assert.equal(report.transferDecision, 'permit_further_scoped_test_only');
    assert.equal(report.mockOnly, true);
    assert.equal(report.adoptionAuthorized, false);
    assert.equal(report.autoInstallAuthorized, false);
    assert.equal(report.liveRetrievalAuthorized, false);
    assert.equal(report.realHumanSignOff, false);
    assert.equal(report.actualRecipientBenefitAsserted, false);
    assert.equal(report.poolRetirementRequired, true);
    assert.match(report.frozenInputDigest, /^[a-f0-9]{64}$/);
    assert.match(report.summaryDigest, /^[a-f0-9]{64}$/);
    assert.equal(report.transfer.allowed, true);
    assert.equal(report.transfer.receiptDigestMatched, true);
    assert.equal(report.transfer.recipientRefMatched, true);
    assert.equal(report.transfer.casesChecked, 60);
    assert.equal(report.transfer.casesAllowed, 60);
    assert.equal(report.transfer.casesDenied, 0);
    assert.equal(report.transfer.finalRevalidationAllowed, true);
    assert.equal(report.seal.sealed, true);
    assert.equal(report.seal.manifestDigestMatched, true);
    assert.equal(report.seal.pool, TARGET_POOL);
    assert.equal(report.seal.rolesSeparated, true);
    assert.equal(report.blinding.blindDecisionsDigestMatched, true);
    assert.equal(report.blinding.baselineDigestMatched, true);
    assert.equal(report.blinding.armIdsVerified, true);
    assert.equal(report.blinding.leakageDetected, false);
    assert.deepEqual(report.blinding.exposedReservedPools, []);
    assert.deepEqual(report.issues, []);

    assert.deepEqual(report.summary.netGainByRepeat, { '1': 2, '2': 2 });
    assert.deepEqual(report.summary.gainedByRepeat, { '1': 2, '2': 2 });
    assert.deepEqual(report.summary.lostByRepeat, { '1': 0, '2': 0 });
    assert.deepEqual(report.summary.controlCleanAlertsByRepeat, { '1': 0, '2': 0 });
    assert.deepEqual(report.summary.treatmentCleanAlertsByRepeat, { '1': 0, '2': 0 });
    assert.deepEqual(report.identities.gainedAllRepeatsIds, ['syn-17B-case-01', 'syn-17B-case-03']);
    assert.deepEqual(report.identities.lostIds, []);

    for (const r of ['1', '2']) {
      assert.deepEqual(report.repeats[r].newlyCorrectIds, ['syn-17B-case-01', 'syn-17B-case-03']);
      assert.deepEqual(report.repeats[r].lostIds, []);
      assert.equal(report.repeats[r].counts.netGain, 2);
      assert.equal(report.repeats[r].effort.exceedsThreshold, false);
      assert.equal(report.repeats[r].effort.threshold, EFFORT_DEVIATION_THRESHOLD);
    }

    assertNoSensitiveLeak(report, input);

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 0);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), report);
  });

  test('R2-S1: reverse array order invariance across sealInput, blindDecisions, transferInput.reads, and poolPolicy', () => {
    const original = createSyntheticRecipientComparisonInput();
    const reversed = createSyntheticRecipientComparisonInput();

    reversed.sealInput.cases.reverse();
    reversed.sealInput.truth.reverse();
    reversed.sealInput.labels.reverse();
    for (const vec of reversed.sealInput.labels) vec.values.reverse();
    reversed.sealInput.history.reverse();
    for (const h of reversed.sealInput.history) h.entries.reverse();
    reversed.sealInput.audit.reports.reverse();
    reversed.blindDecisions.reverse();
    reversed.transferInput.reads.reverse();
    reversed.poolPolicy.revealedCaseIds.reverse();

    const r1 = evaluateRecipientComparison(original);
    const r2 = evaluateRecipientComparison(reversed);

    assert.equal(r1.passed, true);
    assert.equal(r2.passed, true);
    assert.equal(r1.frozenInputDigest, r2.frozenInputDigest);
    assert.equal(r1.summaryDigest, r2.summaryDigest);
    assert.equal(JSON.stringify(r1), JSON.stringify(r2));
  });

  test('R2-S2: zero-gain clean control and one-gain control withhold with exact per-repeat counts and CLI exit 1', () => {
    const zeroGain = createSyntheticRecipientComparisonInput({
      controlAlertFn: (_c, fault) => fault,
      treatmentAlertFn: (_c, fault) => fault
    });
    const rZero = evaluateRecipientComparison(zeroGain);
    assert.equal(rZero.status, 'withheld');
    assert.equal(rZero.passed, false);
    assert.equal(rZero.scoringExecuted, true);
    assert.equal(rZero.furtherScopedTestPermitted, false);
    assert.equal(rZero.transferDecision, 'stop_and_keep_isolated');
    assert.deepEqual(rZero.summary.netGainByRepeat, { '1': 0, '2': 0 });
    assert.ok(rZero.issues.some((i) => i.code === 'net_gain_below_threshold' && i.repeat === 1));
    assert.ok(rZero.issues.some((i) => i.code === 'net_gain_below_threshold' && i.repeat === 2));

    const oneGain = createSyntheticRecipientComparisonInput({
      controlAlertFn: (c, fault) => fault && c.id !== 'syn-17B-case-01',
      treatmentAlertFn: (_c, fault) => fault
    });
    const rOne = evaluateRecipientComparison(oneGain);
    assert.equal(rOne.status, 'withheld');
    assert.equal(rOne.passed, false);
    assert.equal(rOne.scoringExecuted, true);
    assert.equal(rOne.furtherScopedTestPermitted, false);
    assert.deepEqual(rOne.summary.netGainByRepeat, { '1': 1, '2': 1 });
    assert.deepEqual(rOne.repeats['1'].newlyCorrectIds, ['syn-17B-case-01']);
    assert.deepEqual(rOne.repeats['2'].newlyCorrectIds, ['syn-17B-case-01']);
    assert.ok(rOne.issues.some((i) => i.code === 'net_gain_below_threshold'));

    const cli = runCli(JSON.stringify(oneGain));
    assert.equal(cli.status, 1);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), rOne);
  });

  test('R2-S2: net gain of 2 hiding a critical loss (3 gained, 1 lost) still stops transfer', () => {
    const hiddenLoss = createSyntheticRecipientComparisonInput({
      controlAlertFn: (c, fault) =>
        fault && c.id !== 'syn-17B-case-01' && c.id !== 'syn-17B-case-03' && c.id !== 'syn-17B-case-05',
      treatmentAlertFn: (c, fault) => fault && c.id !== 'syn-17B-case-07'
    });
    const report = evaluateRecipientComparison(hiddenLoss);
    assert.equal(report.status, 'withheld');
    assert.equal(report.passed, false);
    assert.equal(report.scoringExecuted, true);
    assert.equal(report.furtherScopedTestPermitted, false);
    assert.deepEqual(report.summary.netGainByRepeat, { '1': 2, '2': 2 });
    assert.deepEqual(report.repeats['1'].newlyCorrectIds, [
      'syn-17B-case-01',
      'syn-17B-case-03',
      'syn-17B-case-05'
    ]);
    assert.deepEqual(report.repeats['1'].lostIds, ['syn-17B-case-07']);
    assert.deepEqual(report.identities.lostIds, ['syn-17B-case-07']);
    assert.ok(report.issues.some((i) => i.code === 'critical_detection_loss' && i.caseId === 'syn-17B-case-07'));
    assert.equal(report.summary.pool, TARGET_POOL);
    assert.equal(report.seal.pool, TARGET_POOL);
    assert.equal(
      JSON.stringify({ summary: report.summary, identities: report.identities, repeats: report.repeats, issues: report.issues }).includes('16B'),
      false,
      'Post-projection scored report must never carry the swapped 16B pool label.'
    );
    assertNoSensitiveLeak(report, hiddenLoss);
  });

  test('R2-S2: unexpected clean alert on treatment or control, repeat instability, and effort >10% all withhold', () => {
    // Clean alert on treatment arm despite 2 fault gains (syn-17B-case-02 is clean)
    const treatClean = createSyntheticRecipientComparisonInput({
      treatmentAlertFn: (c, fault) => fault || c.id === 'syn-17B-case-02'
    });
    const rTreatClean = evaluateRecipientComparison(treatClean);
    assert.equal(rTreatClean.status, 'withheld');
    assert.equal(rTreatClean.scoringExecuted, true);
    assert.ok(rTreatClean.issues.some((i) => i.code === 'clean_alert' && i.arm === 'treatment' && i.caseId === 'syn-17B-case-02'));
    assert.deepEqual(rTreatClean.identities.treatmentCleanAlertIds, ['syn-17B-case-02']);

    // Clean alert on control arm
    const ctrlClean = createSyntheticRecipientComparisonInput({
      controlAlertFn: (c, fault) =>
        (fault && c.id !== 'syn-17B-case-01' && c.id !== 'syn-17B-case-03') || c.id === 'syn-17B-case-04'
    });
    const rCtrlClean = evaluateRecipientComparison(ctrlClean);
    assert.equal(rCtrlClean.status, 'withheld');
    assert.equal(rCtrlClean.scoringExecuted, true);
    assert.ok(rCtrlClean.issues.some((i) => i.code === 'clean_alert' && i.arm === 'control' && i.caseId === 'syn-17B-case-04'));

    // Repeat instability: 2 gains in repeat 1, only 1 gain in repeat 2
    const unstable = createSyntheticRecipientComparisonInput({
      treatmentAlertFn: (c, fault, repeat) => fault && !(repeat === 2 && c.id === 'syn-17B-case-03')
    });
    const rUnstable = evaluateRecipientComparison(unstable);
    assert.equal(rUnstable.status, 'withheld');
    assert.equal(rUnstable.scoringExecuted, true);
    assert.deepEqual(rUnstable.summary.netGainByRepeat, { '1': 2, '2': 1 });
    assert.ok(rUnstable.issues.some((i) => i.code === 'repeat_instability' && i.caseId === 'syn-17B-case-03'));
    assert.ok(rUnstable.issues.some((i) => i.code === 'net_gain_below_threshold' && i.repeat === 2));

    // Effort deviation > 10% (baseline 30*10=300; treatment +31 steps in repeat 1)
    const effortOver = createSyntheticRecipientComparisonInput();
    let remaining = 31;
    const seed = effortOver.blinding.custodianSeed;
    for (const row of effortOver.blindDecisions) {
      if (row.repeat !== 1) continue;
      if (row.armId !== deriveOpaqueArmId(seed, row.caseId, row.repeat, 'treatment')) continue;
      const room = row.budget - row.steps;
      const add = Math.min(room, remaining);
      row.steps += add;
      remaining -= add;
    }
    assert.equal(remaining, 0);
    const reboundEffort = rebindRecipientComparisonInput(effortOver, {
      rebindTransfer: false,
      rebindSeal: false,
      rebindScope: false,
      rebindBaseline: false
    });
    const rEffort = evaluateRecipientComparison(reboundEffort);
    assert.equal(rEffort.status, 'withheld');
    assert.equal(rEffort.scoringExecuted, true);
    assert.ok(rEffort.issues.some((i) => i.code === 'effort_deviation_exceeded' && i.repeat === 1));
  });

  test('R2-S2: revocation before grading (source list, recipient list, per-case override, highWater) blocks scoring with zero score disclosure', () => {
    const base = createSyntheticRecipientComparisonInput();

    // 1. Source grant in sourceRevokedGrantIds
    const srcRevoked = structuredClone(base);
    srcRevoked.scoringConsent.sourceRevokedGrantIds = [srcRevoked.transferInput.sourceGrant.grantId];
    const r1 = evaluateRecipientComparison(srcRevoked);
    assertPreflightWithheldNoScores(r1, 'source_grant_revoked');
    assertNoSensitiveLeak(r1, srcRevoked);

    // 2. Recipient grant in recipientRevokedGrantIds
    const dstRevoked = structuredClone(base);
    dstRevoked.scoringConsent.recipientRevokedGrantIds = [dstRevoked.transferInput.recipientGrant.grantId];
    const r2 = evaluateRecipientComparison(dstRevoked);
    assertPreflightWithheldNoScores(r2, 'recipient_grant_revoked');
    assertNoSensitiveLeak(r2, dstRevoked);

    // 3. Per-case override revokes source grant mid-run (repeat 2)
    const midRevoked = structuredClone(base);
    const revokedGrant = structuredClone(midRevoked.transferInput.sourceGrant);
    revokedGrant.status = 'revoked';
    revokedGrant.revokedAt = '2026-12-16T12:50:00Z';
    midRevoked.scoringConsent.perCaseOverrides = [
      {
        caseId: 'syn-17B-case-05',
        repeat: 2,
        readAt: '2026-12-16T12:55:00Z',
        currentEpochs: { source: 1, recipient: 1 },
        sourceRevokedGrantIds: [],
        recipientRevokedGrantIds: [],
        sourceGrant: revokedGrant,
        recipientGrant: structuredClone(midRevoked.transferInput.recipientGrant)
      }
    ];
    const r3 = evaluateRecipientComparison(midRevoked);
    assertPreflightWithheldNoScores(r3, 'source_grant_revoked');
    assert.ok(r3.transfer.casesDenied >= 1);
    assertNoSensitiveLeak(r3, midRevoked);

    // 4. Custodian highWater already marked recipientRevoked: true
    const hwRevoked = structuredClone(base);
    hwRevoked.scoringConsent.highWater.recipientRevoked = true;
    const r4 = evaluateRecipientComparison(hwRevoked);
    assertPreflightWithheldNoScores(r4, 'recipient_grant_revoked');
    assertNoSensitiveLeak(r4, hwRevoked);

    // 5. Cross-side revocation: source list naming recipient grant is denied explicitly (not recipient_grant_revoked)
    const srcCross = structuredClone(base);
    srcCross.scoringConsent.sourceRevokedGrantIds = [srcCross.transferInput.recipientGrant.grantId];
    const r5 = evaluateRecipientComparison(srcCross);
    assertPreflightWithheldNoScores(r5, 'cross_side_revocation');
    assert.equal(r5.issues.some((i) => i.code === 'recipient_grant_revoked'), false);
    assert.equal(r5.transfer.casesDenied, 60);
    assert.equal(r5.transfer.finalRevalidationAllowed, false);
    assertNoSensitiveLeak(r5, srcCross);

    // 6. Cross-side revocation: recipient list naming source grant is denied explicitly (not source_grant_revoked)
    const dstCross = structuredClone(base);
    dstCross.scoringConsent.recipientRevokedGrantIds = [dstCross.transferInput.sourceGrant.grantId];
    const r6 = evaluateRecipientComparison(dstCross);
    assertPreflightWithheldNoScores(r6, 'cross_side_revocation');
    assert.equal(r6.issues.some((i) => i.code === 'source_grant_revoked'), false);
    assert.equal(r6.transfer.casesDenied, 60);
    assert.equal(r6.transfer.finalRevalidationAllowed, false);
    assertNoSensitiveLeak(r6, dstCross);

    // 7. Cross-side revocation inside per-case override is also denied explicitly without cross-revoking
    const ovCross = structuredClone(base);
    ovCross.scoringConsent.perCaseOverrides = [
      {
        caseId: 'syn-17B-case-05',
        repeat: 2,
        readAt: '2026-12-16T12:55:00Z',
        currentEpochs: { source: 1, recipient: 1 },
        sourceRevokedGrantIds: [ovCross.transferInput.recipientGrant.grantId],
        recipientRevokedGrantIds: [],
        sourceGrant: structuredClone(ovCross.transferInput.sourceGrant),
        recipientGrant: structuredClone(ovCross.transferInput.recipientGrant)
      }
    ];
    const r7 = evaluateRecipientComparison(ovCross);
    assertPreflightWithheldNoScores(r7, 'cross_side_revocation');
    assert.equal(r7.issues.some((i) => i.code === 'recipient_grant_revoked'), false);
    assert.ok(r7.transfer.casesDenied >= 1);
    assertNoSensitiveLeak(r7, ovCross);
  });

  test('R2-S2: exact receipt creation-time check, stale epoch, highWater rollback, and forged 17A scanEvidence all fail closed before scoring', () => {
    const base = createSyntheticRecipientComparisonInput();

    // 1. Wrong receiptCreatedAt
    const badCreated = structuredClone(base);
    badCreated.scoringConsent.receiptCreatedAt = '2026-12-16T11:59:59Z';
    assertPreflightWithheldNoScores(evaluateRecipientComparison(badCreated), 'receipt_created_at_mismatch');

    // 2. gradingAt before receipt creation
    const earlyGrading = structuredClone(base);
    earlyGrading.scoringConsent.gradingAt = '2026-12-16T11:00:00Z';
    assertPreflightWithheldNoScores(evaluateRecipientComparison(earlyGrading), 'read_before_creation');

    // 3. Stale scoring epochs (source and recipient)
    const staleEpoch = structuredClone(base);
    staleEpoch.scoringConsent.currentEpochs.source = 2;
    assertPreflightWithheldNoScores(evaluateRecipientComparison(staleEpoch), 'stale_source_grant_epoch');

    const staleRecipientEpoch = structuredClone(base);
    staleRecipientEpoch.scoringConsent.currentEpochs.recipient = 2;
    assertPreflightWithheldNoScores(evaluateRecipientComparison(staleRecipientEpoch), 'stale_recipient_grant_epoch');

    // 3b. Grant expired at grading (gradingAt >= sourceGrant.expiresAt)
    const expiredAtGrading = structuredClone(base);
    expiredAtGrading.scoringConsent.gradingAt = expiredAtGrading.scoringConsent.sourceGrant.expiresAt;
    assertPreflightWithheldNoScores(evaluateRecipientComparison(expiredAtGrading), 'source_grant_expired');

    // 4. highWater rollback and receipt digest mismatch
    const hwRollback = structuredClone(base);
    hwRollback.scoringConsent.highWater.lastReadAt = '2026-12-16T12:00:00Z';
    assertPreflightWithheldNoScores(evaluateRecipientComparison(hwRollback), 'high_water_rollback_detected');

    const hwReceiptMismatch = structuredClone(base);
    hwReceiptMismatch.scoringConsent.highWater.receiptDigest = sha256Hex('x');
    assertPreflightWithheldNoScores(evaluateRecipientComparison(hwReceiptMismatch), 'high_water_receipt_mismatch');

    // 4b. Per-case consent overrides: duplicate override, unknown 16B case, and readAt after gradingAt
    const mkOverride = (caseId, repeat, readAt) => ({
      caseId,
      repeat,
      readAt,
      currentEpochs: { source: 1, recipient: 1 },
      sourceRevokedGrantIds: [],
      recipientRevokedGrantIds: [],
      sourceGrant: structuredClone(base.transferInput.sourceGrant),
      recipientGrant: structuredClone(base.transferInput.recipientGrant)
    });
    const dupOverride = structuredClone(base);
    dupOverride.scoringConsent.perCaseOverrides = [
      mkOverride('syn-17B-case-01', 1, '2026-12-16T12:50:00Z'),
      mkOverride('syn-17B-case-01', 1, '2026-12-16T12:55:00Z')
    ];
    assertPreflightWithheldNoScores(evaluateRecipientComparison(dupOverride), 'duplicate_consent_override');

    const unknownOverride = structuredClone(base);
    unknownOverride.scoringConsent.perCaseOverrides = [
      mkOverride('syn-16B-case-01', 1, '2026-12-16T12:50:00Z')
    ];
    const rUnknownOv = evaluateRecipientComparison(unknownOverride);
    assertPreflightWithheldNoScores(rUnknownOv, 'unknown_consent_override_case');
    assert.equal(JSON.stringify(rUnknownOv.issues).includes('16B'), false);

    const lateOverride = structuredClone(base);
    lateOverride.scoringConsent.perCaseOverrides = [
      mkOverride('syn-17B-case-01', 1, '2026-12-16T13:30:00Z')
    ];
    assertPreflightWithheldNoScores(evaluateRecipientComparison(lateOverride), 'read_time_rollback_detected');

    // 5. Forged 17A scanEvidence claiming passed on rawExample with synthetic private-token pattern
    const syntheticToken = ['ghp', '_', '1234567890abcdefghij1234567890'].join('');
    const forgedScan = structuredClone(base);
    forgedScan.transferInput.candidate.rawExample = syntheticToken;
    // Leave scanEvidence claiming passed from clean candidate (forged against real scanner!)
    const rForged = evaluateRecipientComparison(forgedScan);
    assertPreflightWithheldNoScores(rForged, 'transfer_consent_withheld');
    assertNoSensitiveLeak(rForged, forgedScan, [syntheticToken]);

    // 6. Out-of-synthetic-scope (source !== east) with rebound digests
    const wrongSource = createSyntheticRecipientComparisonInput({
      transferOptions: { source: 'north' },
      source: 'north'
    });
    const rScope = evaluateRecipientComparison(wrongSource);
    assertPreflightWithheldNoScores(rScope, 'out_of_synthetic_scope');
    assertNoSensitiveLeak(rScope, wrongSource);

    // 7. Tampered expectedTransferReceiptDigest and tampered recipientTransferRef
    const badReceiptPin = structuredClone(base);
    badReceiptPin.expectedTransferReceiptDigest = sha256Hex('wrong-receipt-digest');
    assertPreflightWithheldNoScores(
      evaluateRecipientComparison(badReceiptPin),
      'transfer_receipt_digest_mismatch'
    );

    const badRef = structuredClone(base);
    badRef.recipientTransferRef.handle = `hdl-${'a'.repeat(32)}`;
    assertPreflightWithheldNoScores(evaluateRecipientComparison(badRef), 'recipient_transfer_ref_mismatch');

    // 8. scanEvidence: null passes via real scan-private.mjs execution inside evaluateTransferWithScan
    const liveScanOnly = structuredClone(base);
    liveScanOnly.transferInput.scanEvidence = null;
    const rLive = evaluateRecipientComparison(liveScanOnly);
    assert.equal(rLive.passed, true);
    assert.equal(rLive.status, 'measured');
  });

  test('R2-S2: role separation against actual 16A fields (roles, string[] reviewers, audit.auditors[].reviewer) blocks projection and hides scores', () => {
    const base = createSyntheticRecipientComparisonInput();
    const conflicts = [
      ['author', base.sealInput.roles.author],
      ['writer', base.sealInput.roles.writer],
      ['developer', base.sealInput.roles.developer],
      ['custodian', base.sealInput.roles.custodian],
      ['label_reviewer', base.sealInput.labels[0].reviewer],
      ['auditor', base.sealInput.audit.reports[0].reviewer],
      ['transfer_reviewer', base.transferInput.review.reviewerId]
    ];

    for (const [label, collidingId] of conflicts) {
      const mutated = structuredClone(base);
      mutated.blinding.graderId = collidingId;
      mutated.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
        mutated.blindDecisions,
        collidingId
      );
      const report = evaluateRecipientComparison(mutated);
      assertPreflightWithheldNoScores(report, 'role_separation_conflict');
      assert.equal(report.seal.rolesSeparated, false, `Expected role conflict for ${label}`);
      assertNoSensitiveLeak(report, mutated);
    }

    // Custodian mismatch with 16A roles.custodian (both standalone and colliding with graderId)
    const badCustodian = structuredClone(base);
    badCustodian.blinding.custodianId = 'syn-other-custodian';
    assertPreflightWithheldNoScores(evaluateRecipientComparison(badCustodian), 'custodian_role_mismatch');

    const custodianEqualsGrader = structuredClone(base);
    custodianEqualsGrader.blinding.custodianId = custodianEqualsGrader.blinding.graderId;
    const rCustGrader = evaluateRecipientComparison(custodianEqualsGrader);
    assertPreflightWithheldNoScores(rCustGrader, 'custodian_role_mismatch');
    assert.ok(rCustGrader.issues.some((i) => i.code === 'role_separation_conflict'));
    assert.equal(rCustGrader.seal.rolesSeparated, false);

    // 17A transfer reviewer colliding with 16A roles.writer (with rebound 17A receipt)
    const reviewerCollision = createSyntheticRecipientComparisonInput({
      transferOptions: { review: { reviewerId: base.sealInput.roles.writer } }
    });
    assertPreflightWithheldNoScores(
      evaluateRecipientComparison(reviewerCollision),
      'role_separation_conflict'
    );
  });

  test('R2-S2: 16A seal/pin mismatches, case-sensitive pool IDs, reserved pool exposure, missing/duplicate/bad-budget rows all fail closed before scoring', () => {
    const base = createSyntheticRecipientComparisonInput();

    // 1. Unsealed 16A input (retired case)
    const unsealed = structuredClone(base);
    unsealed.sealInput.cases[0].retired = true;
    assertPreflightWithheldNoScores(evaluateRecipientComparison(unsealed), 'unsafe_seal');

    // 2. Manifest digest mismatch
    const badManifest = structuredClone(base);
    badManifest.manifestDigest = sha256Hex('wrong-manifest-digest');
    assertPreflightWithheldNoScores(evaluateRecipientComparison(badManifest), 'manifest_digest_mismatch');

    // 3. Baseline digest mismatch
    const badBaseline = structuredClone(base);
    badBaseline.baselineDigest = sha256Hex('wrong-baseline-digest');
    assertPreflightWithheldNoScores(evaluateRecipientComparison(badBaseline), 'baseline_digest_mismatch');

    // 4. Case-sensitive pool ID mismatch (SYN-17B-CASE-01 instead of syn-17B-case-01) and unknown caller ID
    const wrongCaseId = structuredClone(base);
    wrongCaseId.blindDecisions[0].caseId = wrongCaseId.blindDecisions[0].caseId.toUpperCase();
    wrongCaseId.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      wrongCaseId.blindDecisions,
      wrongCaseId.blinding.graderId
    );
    assertPreflightWithheldNoScores(evaluateRecipientComparison(wrongCaseId), 'unknown_case');

    const unknownCaller = structuredClone(base);
    const callerSentinelId = 'caller-untrusted-case-99';
    unknownCaller.blindDecisions[0].caseId = callerSentinelId;
    unknownCaller.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      unknownCaller.blindDecisions,
      unknownCaller.blinding.graderId
    );
    assertPreflightWithheldNoScores(
      evaluateRecipientComparison(unknownCaller),
      'unknown_case',
      [callerSentinelId]
    );

    // 4b. Empty blindDecisions (rebound digest) aggregates all 60 missing_observation issues without leaking any 17B IDs
    const emptyDecisions = structuredClone(base);
    emptyDecisions.blindDecisions = [];
    emptyDecisions.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      emptyDecisions.blindDecisions,
      emptyDecisions.blinding.graderId
    );
    const rEmpty = evaluateRecipientComparison(emptyDecisions);
    assertPreflightWithheldNoScores(rEmpty, 'missing_observation');
    const missingAgg = rEmpty.issues.find((i) => i.code === 'missing_observation');
    assert.deepEqual(missingAgg, { code: 'missing_observation', scope: 'pool', count: 60 });
    assertNoSensitiveLeak(rEmpty, emptyDecisions);

    // 5. Reserved pool 16B exposure (both ID and checkDigest from 16B)
    const reserved = structuredClone(base);
    const case16B = reserved.sealInput.cases.find((c) => c.pool === '16B');
    reserved.blindDecisions[0].caseId = case16B.id;
    reserved.blindDecisions[0].checkDigest = sha256Hex(case16B.check);
    reserved.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      reserved.blindDecisions,
      reserved.blinding.graderId
    );
    const rReserved = evaluateRecipientComparison(reserved);
    assertPreflightWithheldNoScores(rReserved, 'reserved_pool_exposure');
    assert.equal(JSON.stringify(rReserved.issues).includes('16B'), false);
    assert.deepEqual(rReserved.blinding.exposedReservedPools, ['16B']);
    assert.equal(rReserved.poolRetirementRequired, true);

    // 6. Duplicate observation (repeated case)
    const dup = structuredClone(base);
    dup.blindDecisions.push(structuredClone(dup.blindDecisions[0]));
    dup.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      dup.blindDecisions,
      dup.blinding.graderId
    );
    assertPreflightWithheldNoScores(evaluateRecipientComparison(dup), 'duplicate_observation');

    // 7. Missing observation (drop last row)
    const missing = structuredClone(base);
    missing.blindDecisions.pop();
    missing.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      missing.blindDecisions,
      missing.blinding.graderId
    );
    assertPreflightWithheldNoScores(evaluateRecipientComparison(missing), 'missing_observation');

    // 8. Budget mismatch (with rebound blindDecisionsDigest)
    const badBudget = structuredClone(base);
    badBudget.blindDecisions[0].budget += 1;
    badBudget.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      badBudget.blindDecisions,
      badBudget.blinding.graderId
    );
    assertPreflightWithheldNoScores(evaluateRecipientComparison(badBudget), 'budget_mismatch');

    // 9. Unknown effort steps, steps > budget, and swapped case checkDigest (with rebound blindDecisionsDigest)
    const unknownSteps = structuredClone(base);
    const treatRow = unknownSteps.blindDecisions.find(
      (r) => r.armId === deriveOpaqueArmId(unknownSteps.blinding.custodianSeed, r.caseId, r.repeat, 'treatment')
    );
    treatRow.steps = 'unknown';
    unknownSteps.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      unknownSteps.blindDecisions,
      unknownSteps.blinding.graderId
    );
    assertPreflightWithheldNoScores(evaluateRecipientComparison(unknownSteps), 'missing_or_unknown_effort');

    const overBudget = structuredClone(base);
    const treatRow2 = overBudget.blindDecisions.find(
      (r) => r.armId === deriveOpaqueArmId(overBudget.blinding.custodianSeed, r.caseId, r.repeat, 'treatment')
    );
    treatRow2.steps = treatRow2.budget + 1;
    overBudget.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      overBudget.blindDecisions,
      overBudget.blinding.graderId
    );
    assertPreflightWithheldNoScores(evaluateRecipientComparison(overBudget), 'steps_exceed_budget');

    const swappedCheck = structuredClone(base);
    const case02 = swappedCheck.sealInput.cases.find((c) => c.id === 'syn-17B-case-02');
    const row01 = swappedCheck.blindDecisions.find((r) => r.caseId === 'syn-17B-case-01');
    row01.checkDigest = sha256Hex(case02.check);
    swappedCheck.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      swappedCheck.blindDecisions,
      swappedCheck.blinding.graderId
    );
    assertPreflightWithheldNoScores(evaluateRecipientComparison(swappedCheck), 'swapped_case_id');

    const badCheckDigest = structuredClone(base);
    badCheckDigest.blindDecisions[0].checkDigest = sha256Hex('non-matching-check-digest');
    badCheckDigest.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      badCheckDigest.blindDecisions,
      badCheckDigest.blinding.graderId
    );
    assertPreflightWithheldNoScores(evaluateRecipientComparison(badCheckDigest), 'check_digest_mismatch');
  });

  test('R2-S2: pool retirement, revealed controls, source example reuse, blinding forgery, and grader leakage all stop transfer with zero leaks', () => {
    const base = createSyntheticRecipientComparisonInput();

    // 1. Pool retired and pool revealed
    const revealed = structuredClone(base);
    revealed.poolPolicy.poolRevealed = true;
    assertPreflightWithheldNoScores(evaluateRecipientComparison(revealed), 'pool_retired_or_revealed');

    const retired = structuredClone(base);
    retired.poolPolicy.poolRetired = true;
    assertPreflightWithheldNoScores(evaluateRecipientComparison(retired), 'pool_retired_or_revealed');

    // 2. Revealed control reused (ID and content digest)
    const reusedId = structuredClone(base);
    reusedId.poolPolicy.revealedCaseIds.push('syn-17B-case-01');
    assertPreflightWithheldNoScores(evaluateRecipientComparison(reusedId), 'revealed_control_reused');

    const reusedContent = structuredClone(base);
    const targetCase = reusedContent.sealInput.cases.find((c) => c.pool === '17B');
    reusedContent.poolPolicy.revealedContentDigests.push(sha256Hex(normalizeContent(targetCase.task)));
    assertPreflightWithheldNoScores(evaluateRecipientComparison(reusedContent), 'revealed_control_reused');

    // 3. Source example reused and source canary leakage inside a 17B pool case
    const reusedSource = structuredClone(base);
    reusedSource.poolPolicy.sourceExampleDigests.push(sha256Hex(normalizeContent(targetCase.patch)));
    assertPreflightWithheldNoScores(evaluateRecipientComparison(reusedSource), 'source_example_reused');

    const leakyPoolCase = structuredClone(base);
    const leakTarget = leakyPoolCase.sealInput.cases.find((c) => c.pool === '17B');
    leakTarget.task = `${leakTarget.task} ${leakyPoolCase.transferInput.sourceContext.canaries[0]}`;
    const reboundLeakyPool = rebindRecipientComparisonInput(leakyPoolCase, {
      rebindTransfer: false,
      rebindScope: false,
      rebindBlindDigest: false,
      rebindBaseline: false
    });
    const rLeakyPool = evaluateRecipientComparison(reboundLeakyPool);
    assertPreflightWithheldNoScores(rLeakyPool, 'source_leakage_in_pool_case');
    assert.equal(rLeakyPool.blinding.leakageDetected, true);
    assertNoSensitiveLeak(rLeakyPool, reboundLeakyPool);

    // 4. Forged armId, tampered blindDecisionsDigest, and linkable custodianSeed
    const badArm = structuredClone(base);
    badArm.blindDecisions[0].armId = `arm-${'f'.repeat(24)}`;
    badArm.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
      badArm.blindDecisions,
      badArm.blinding.graderId
    );
    assertPreflightWithheldNoScores(evaluateRecipientComparison(badArm), 'invalid_or_unmatched_arm_id');

    const badBlindDigest = structuredClone(base);
    badBlindDigest.blindDecisions[0].alert = !badBlindDigest.blindDecisions[0].alert;
    assertPreflightWithheldNoScores(
      evaluateRecipientComparison(badBlindDigest),
      'blind_decisions_digest_mismatch'
    );

    const linkableSeed = createSyntheticRecipientComparisonInput({
      custodianSeed: sha256Hex('east')
    });
    assertPreflightWithheldNoScores(evaluateRecipientComparison(linkableSeed), 'linkable_custodian_seed');

    // 5. Source/canary/receipt/arm-identity leakage in graderInput (all rebound so behavioral check fires)
    const leakPayloads = [
      ['source_id', 'context from east project'],
      ['canary', `hint ${base.transferInput.sourceContext.canaries[0]}`],
      ['receipt', `receipt=${base.expectedTransferReceiptDigest}`],
      ['handle', `lesson=${base.recipientTransferRef.handle}`],
      ['arm_identity', 'arm=treatment evaluated']
    ];
    for (const [label, leakyText] of leakPayloads) {
      const leaky = structuredClone(base);
      leaky.blindDecisions[0].graderInput = leakyText;
      leaky.blinding.blindDecisionsDigest = computeBlindDecisionsDigest(
        leaky.blindDecisions,
        leaky.blinding.graderId
      );
      const report = evaluateRecipientComparison(leaky);
      assertPreflightWithheldNoScores(report, 'grader_input_leakage');
      assert.equal(report.blinding.leakageDetected, true, `Expected leakage detection for ${label}`);
      assertNoSensitiveLeak(report, leaky, [leakyText]);
    }
  });

  test('R2-S2: report.scope omits unsalted scope digests in passed and withheld outputs and CLI exits 1 on preflight withheld', () => {
    const base = createSyntheticRecipientComparisonInput();
    const { expectedScopeDigest: _ignored, ...eastScopeBody } = base.frozenComparisonScope;
    const candidateEastDigest = computeComparisonScopeDigest(eastScopeBody);

    // 1. Passing (measured) report retains scopeDigestMatched and omits raw scope digests
    const passedReport = evaluateRecipientComparison(base);
    assert.equal(passedReport.passed, true);
    assert.equal(passedReport.scope.scopeDigestMatched, true);
    assert.equal('actualScopeDigest' in passedReport.scope, false);
    assert.equal('expectedScopeDigest' in passedReport.scope, false);
    assert.equal(JSON.stringify(passedReport).includes(candidateEastDigest), false);
    assertNoSensitiveLeak(passedReport, base);

    // 2. Preflight withheld (scope_freeze_mismatch) omits both actual and tampered expected scope digests, and CLI exits 1
    const badScope = structuredClone(base);
    const tamperedExpectedDigest = sha256Hex('tampered-expected-scope-digest');
    badScope.frozenComparisonScope.expectedScopeDigest = tamperedExpectedDigest;
    const withheldPreflight = evaluateRecipientComparison(badScope);
    assertPreflightWithheldNoScores(withheldPreflight, 'scope_freeze_mismatch', [
      candidateEastDigest,
      tamperedExpectedDigest
    ]);
    assert.equal(withheldPreflight.scope.scopeDigestMatched, false);
    assert.equal('actualScopeDigest' in withheldPreflight.scope, false);
    assert.equal('expectedScopeDigest' in withheldPreflight.scope, false);
    assertNoSensitiveLeak(withheldPreflight, badScope);

    const cliPreflight = runCli(JSON.stringify(badScope));
    assert.equal(cliPreflight.status, 1);
    assert.equal(cliPreflight.stderr, '');
    assert.deepEqual(JSON.parse(cliPreflight.stdout), withheldPreflight);
    assert.equal(cliPreflight.stdout.includes(candidateEastDigest), false);
    assert.equal(cliPreflight.stdout.includes(tamperedExpectedDigest), false);

    // 3. Scored withheld report (one-gain) also omits unsalted scope digests
    const oneGain = createSyntheticRecipientComparisonInput({
      controlAlertFn: (c, fault) => fault && c.id !== 'syn-17B-case-01',
      treatmentAlertFn: (_c, fault) => fault
    });
    const withheldScored = evaluateRecipientComparison(oneGain);
    assert.equal(withheldScored.status, 'withheld');
    assert.equal(withheldScored.scoringExecuted, true);
    assert.equal(withheldScored.scope.scopeDigestMatched, true);
    assert.equal('actualScopeDigest' in withheldScored.scope, false);
    assert.equal('expectedScopeDigest' in withheldScored.scope, false);
    assert.equal(JSON.stringify(withheldScored).includes(candidateEastDigest), false);
    assertNoSensitiveLeak(withheldScored, oneGain);
  });

  test('R2-S2: output-leak guard ignores JSON syntax and keys while fail-closing on protected substrings and ambiguous secrets in string values', () => {
    // 1. Sealed checks equal to boolean JSON literals or JSON keys must NOT trigger output_leak_blocked
    const syntaxChecks = createSyntheticRecipientComparisonInput();
    const cases17B = syntaxChecks.sealInput.cases.filter((c) => c.pool === TARGET_POOL);
    const literalChecks = ['true', 'false', 'passed'];
    for (let i = 0; i < literalChecks.length; i += 1) {
      cases17B[i].check = literalChecks[i];
      const newDigest = sha256Hex(literalChecks[i]);
      for (const row of syntaxChecks.blindDecisions) {
        if (row.caseId === cases17B[i].id) row.checkDigest = newDigest;
      }
    }
    const reboundSyntax = rebindRecipientComparisonInput(syntaxChecks, {
      rebindTransfer: false,
      rebindScope: false
    });
    const rSyntax = evaluateRecipientComparison(reboundSyntax);
    assert.equal(rSyntax.status, 'measured');
    assert.equal(rSyntax.passed, true);
    assert.equal(rSyntax.scoringExecuted, true);
    assert.equal(rSyntax.furtherScopedTestPermitted, true);
    assert.deepEqual(rSyntax.summary.netGainByRepeat, { '1': 2, '2': 2 });
    assert.deepEqual(rSyntax.issues, []);
    assertNoSensitiveLeak(rSyntax, reboundSyntax);

    // 2. Real protected substring inside a report string value (recipient id embedded in a 17B caseId) still fails closed
    const subLeak = createSyntheticRecipientComparisonInput();
    const oldId = 'syn-17B-case-05';
    const leakyId = 'syn-17B-west-05';
    const renameId = (id) => (id === oldId ? leakyId : id);
    for (const c of subLeak.sealInput.cases) c.id = renameId(c.id);
    for (const t of subLeak.sealInput.truth) t.id = renameId(t.id);
    for (const vec of subLeak.sealInput.labels) {
      for (const v of vec.values) v.id = renameId(v.id);
    }
    for (const row of subLeak.blindDecisions) {
      if (row.caseId === oldId) {
        const isCtrl = row.armId === deriveOpaqueArmId(subLeak.blinding.custodianSeed, oldId, row.repeat, 'control');
        row.caseId = leakyId;
        row.armId = deriveOpaqueArmId(subLeak.blinding.custodianSeed, leakyId, row.repeat, isCtrl ? 'control' : 'treatment');
      }
    }
    const reboundSubLeak = rebindRecipientComparisonInput(subLeak, {
      rebindTransfer: false,
      rebindScope: false
    });
    const rSubLeak = evaluateRecipientComparison(reboundSubLeak);
    assertPreflightWithheldNoScores(rSubLeak, 'output_leak_blocked');
    assert.deepEqual(rSubLeak.issues, [{ code: 'output_leak_blocked', scope: 'output', count: 1 }]);
    assertNoSensitiveLeak(rSubLeak, reboundSubLeak);

    // 3. Conservative hold for ambiguous canary matching a report string value ('measured') still fails closed
    const ambiguousCanary = createSyntheticRecipientComparisonInput();
    ambiguousCanary.transferInput.sourceContext.canaries.push('measured');
    const reboundAmbiguous = rebindRecipientComparisonInput(ambiguousCanary, {
      rebindSeal: false,
      rebindScope: false,
      rebindBlindDigest: false,
      rebindBaseline: false
    });
    const rAmbiguous = evaluateRecipientComparison(reboundAmbiguous);
    assertPreflightWithheldNoScores(rAmbiguous, 'output_leak_blocked');
    assert.deepEqual(rAmbiguous.issues, [{ code: 'output_leak_blocked', scope: 'output', count: 1 }]);
    assertNoSensitiveLeak(rAmbiguous, reboundAmbiguous);
  });

  test('Strict CLI and JSON parser guard rejects malformed JSON, duplicate keys, prototype keys, missing/unknown fields, and extra args with exit 2', () => {
    const valid = createSyntheticRecipientComparisonInput();
    const validJson = JSON.stringify(valid);

    assert.throws(() => evaluateRecipientComparisonJson('{'), InvalidRecipientComparisonInputError);
    assert.throws(
      () => evaluateRecipientComparisonJson('{"version":1,"version":1}'),
      InvalidRecipientComparisonInputError
    );
    assert.throws(
      () => evaluateRecipientComparisonJson('{"version":1,"\\u0076ersion":1}'),
      InvalidRecipientComparisonInputError
    );
    assert.throws(
      () => evaluateRecipientComparisonJson(validJson.replace('"version":1', '"version":1.0')),
      InvalidRecipientComparisonInputError
    );
    assert.throws(
      () => evaluateRecipientComparisonJson(validJson.replace('"version":1', '"version":1,"__proto__":{}')),
      InvalidRecipientComparisonInputError
    );
    const extraField = { ...structuredClone(valid), unexpected: true };
    assert.throws(() => evaluateRecipientComparison(extraField), InvalidRecipientComparisonInputError);

    const missingField = structuredClone(valid);
    delete missingField.blinding;
    assert.throws(() => evaluateRecipientComparison(missingField), InvalidRecipientComparisonInputError);

    const badDate = structuredClone(valid);
    badDate.scoringConsent.gradingAt = '2026-02-30T12:00:00Z';
    assert.throws(() => evaluateRecipientComparison(badDate), InvalidRecipientComparisonInputError);

    // CLI exit 2 with empty stdout on malformed JSON, UTF-8 BOM, and extra CLI args
    for (const [stdinBuf, args] of [
      ['{"version":1,"version":1}', []],
      [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(validJson, 'utf8')]), []],
      [validJson, ['--extra-flag']]
    ]) {
      const res = runCli(stdinBuf, args);
      assert.equal(res.status, 2);
      assert.equal(res.stdout, '');
      assert.ok(res.stderr.length > 0);
    }
  });

  test('Exported fixture builders stay silent when imported by another test module', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-17b-import-probe-'));
    try {
      const probePath = path.join(tempDir, 'probe.test.mjs');
      const selfUrl = new URL(import.meta.url).href;
      fs.writeFileSync(
        probePath,
        [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          `import { createSyntheticRecipientComparisonInput, rebindRecipientComparisonInput } from ${JSON.stringify(selfUrl)};`,
          "test('import probe only', () => {",
          "  assert.equal(typeof createSyntheticRecipientComparisonInput, 'function');",
          "  assert.equal(typeof rebindRecipientComparisonInput, 'function');",
          '});'
        ].join('\n'),
        'utf8'
      );
      const cleanEnv = { ...process.env };
      delete cleanEnv.NODE_TEST_CONTEXT;
      const tap = execFileSync(
        process.execPath,
        ['--test', '--test-reporter=tap', probePath],
        { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8' }
      );
      assert.equal(Number(/^# tests (\d+)$/m.exec(tap)?.[1] ?? -1), 1);
      assert.equal(Number(/^# fail (\d+)$/m.exec(tap)?.[1] ?? -1), 0);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  if (!process.env.MSTACK_17B_SKIP_SELF_SPAWN) {
    test('Direct and --test-isolation=none node --test runs register all 17B tests', () => {
      const selfPath = fileURLToPath(import.meta.url);
      const childEnv = { ...process.env, MSTACK_17B_SKIP_SELF_SPAWN: '1' };
      delete childEnv.NODE_TEST_CONTEXT;

      const directTap = execFileSync(
        process.execPath,
        ['--test', '--test-reporter=tap', selfPath],
        { cwd: REPO_ROOT, env: childEnv, encoding: 'utf8' }
      );
      assert.ok(Number(/^# tests (\d+)$/m.exec(directTap)?.[1] ?? 0) >= 11);
      assert.equal(Number(/^# fail (\d+)$/m.exec(directTap)?.[1] ?? -1), 0);

      if (process.allowedNodeEnvironmentFlags?.has('--test-isolation')) {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-17b-iso-probe-'));
        try {
          const siblingPath = path.join(tempDir, 'sibling.test.mjs');
          fs.writeFileSync(
            siblingPath,
            "import test from 'node:test';\ntest('sibling placeholder', () => {});\n",
            'utf8'
          );
          const isoTap = execFileSync(
            process.execPath,
            ['--test', '--test-isolation=none', '--test-reporter=tap', siblingPath, selfPath],
            { cwd: REPO_ROOT, env: childEnv, encoding: 'utf8' }
          );
          assert.ok(Number(/^# tests (\d+)$/m.exec(isoTap)?.[1] ?? 0) >= 12);
          assert.equal(Number(/^# fail (\d+)$/m.exec(isoTap)?.[1] ?? -1), 0);
        } finally {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      }
    });
  }
}
