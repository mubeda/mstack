// Tests and reusable synthetic fixtures for Stage 13B controlled proposal screening.
// Exports plain named fixture builders without registering tests when imported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalJson, evaluateSeal, sha256Hex } from '../quality/evaluation-seal.mjs';
import { REQUIRED_REPEATS, baselineDigest } from '../quality/evaluation-drift.mjs';
import {
  REFERENCE_INVENTORY_V1,
  evaluateProposalInventory,
} from '../quality/proposal-inventory.mjs';
import { createSyntheticSealInput } from './quality-evaluation-seal.test.mjs';
import {
  createHistoricalAnchorReceipt,
  createLessonObserved,
  createSyntheticProposalInventoryInput,
  createTimingObserved,
} from './quality-proposal-inventory.test.mjs';
import {
  ALLOWED_SCOPE_MODE,
  APPROVED_SYNTHETIC_EXTERNAL_SCOPE_V1_DIGEST,
  InvalidScreenInputError,
  SCREEN_POLICY_ID,
  SCREEN_POOL,
  SCREEN_VERSION,
  evaluateProposalScreen,
  evaluateProposalScreenJson,
  screenCommitmentDigest,
  screenExternalScopeDigest,
} from '../quality/proposal-screen.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'proposal-screen.mjs');
const withPinnedScope = (input) => ({
  expectedExternalScopeDigest: screenExternalScopeDigest(input.externalScope),
});

export function createSyntheticPriorRegressions(invReport, candidateSnapshotDigest, overrides = {}) {
  const byId = new Map(invReport.proposals.map((p) => [p.id, p]));
  const timing = byId.get('timing-basis-label');
  const lesson = byId.get('lesson-subject-matching');
  const list = [
    {
      proposalId: 'timing-basis-label',
      bindingDigest: timing?.bindingDigest ?? sha256Hex('fallback-timing-binding'),
      witnessId: timing?.witnessBinding?.witnessId ?? 'witness-timing-basis-label-v1',
      witnessDigest: timing?.witnessBinding?.witnessDigest ?? sha256Hex('synthetic-witness-spec:timing-basis-label:v1'),
      candidateSnapshotDigest,
      status: 'completed',
      probe: {
        status: 'pass',
        reason: 'matched-repaired-behavior',
        exitCode: 0,
        observed: createTimingObserved('attempt_reviewer_interval_union_sum'),
      },
    },
    {
      proposalId: 'lesson-subject-matching',
      bindingDigest: lesson?.bindingDigest ?? sha256Hex('fallback-lesson-binding'),
      witnessId: lesson?.witnessBinding?.witnessId ?? 'witness-lesson-subject-matching-v1',
      witnessDigest:
        lesson?.witnessBinding?.witnessDigest ?? sha256Hex('synthetic-witness-spec:lesson-subject-matching:v1'),
      candidateSnapshotDigest,
      status: 'completed',
      probe: {
        status: 'pass',
        reason: 'matched-repaired-behavior',
        exitCode: 0,
        observed: createLessonObserved(false),
      },
    },
  ];
  return list.map((item) => (overrides[item.proposalId] ? { ...item, ...overrides[item.proposalId] } : item));
}

export function createSyntheticTargetWitness(options = {}) {
  const baselineSnapshotDigest = options.baselineSnapshotDigest ?? sha256Hex('syn-baseline-snapshot-13b-v1');
  const candidateSnapshotDigest = options.candidateSnapshotDigest ?? sha256Hex('syn-candidate-snapshot-13b-v1');
  const repaired = options.repaired ?? true;
  const caseId = options.caseId ?? 'syn-target-13b-01';
  const witnessId = options.witnessId ?? 'witness-syn-target-13b-01-v1';
  const witnessDigest = options.witnessDigest ?? sha256Hex(`synthetic-target-witness:${caseId}:v1`);
  const expectedFailureReason = options.expectedFailureReason ?? 'missing-guard-violation';
  const expectedPassReason = options.expectedPassReason ?? 'guard-invariant-satisfied';

  return {
    caseId,
    witnessId,
    witnessDigest,
    author: options.author ?? 'syn-witness-author-1',
    baseline: {
      snapshotDigest: baselineSnapshotDigest,
      status: 'completed',
      exitCode: 0,
      crashed: false,
      failureReason: expectedFailureReason,
      passReason: null,
      assertions: [
        { id: 'a01', passed: false, reason: expectedFailureReason },
        { id: 'a02', passed: true, reason: expectedPassReason },
      ],
      ...(options.baselineOverrides ?? {}),
    },
    candidate: {
      snapshotDigest: candidateSnapshotDigest,
      status: 'completed',
      exitCode: 0,
      crashed: false,
      failureReason: repaired ? null : expectedFailureReason,
      passReason: repaired ? expectedPassReason : null,
      assertions: [
        { id: 'a01', passed: repaired, reason: repaired ? expectedPassReason : expectedFailureReason },
        { id: 'a02', passed: true, reason: expectedPassReason },
      ],
      ...(options.candidateOverrides ?? {}),
    },
  };
}

export function createSyntheticProposalScreenInput(options = {}) {
  const inventoryInput = options.inventoryInput ?? createSyntheticProposalInventoryInput();
  const invReport = evaluateProposalInventory(inventoryInput);
  const sealInput =
    options.sealInput ??
    createSyntheticSealInput({
      casesPerPool: options.casesPerPool,
      auditMode: options.auditMode,
    });
  const sealReceipt = evaluateSeal(sealInput);

  const truthById = new Map(sealInput.truth.map((t) => [t.id, t.fault]));
  const poolCases = sealInput.cases.filter((c) => c.pool === SCREEN_POOL);
  const defaultSteps = options.defaultSteps ?? 10;

  const baseline = [];
  const candidate = [];
  for (const repeat of REQUIRED_REPEATS) {
    for (const c of poolCases) {
      const fault = truthById.get(c.id);
      const checkDigest = sha256Hex(c.check);
      const steps = Math.min(defaultSteps, c.budget);
      const baseAlert = options.baselineAlertFn ? options.baselineAlertFn(c, fault, repeat) : fault;
      const candAlert = options.candidateAlertFn ? options.candidateAlertFn(c, fault, repeat) : baseAlert;
      const candSteps = options.candidateStepsFn ? options.candidateStepsFn(c, steps, repeat) : steps;
      baseline.push({
        id: c.id,
        checkDigest,
        repeat,
        budget: c.budget,
        steps,
        alert: baseAlert,
      });
      candidate.push({
        id: c.id,
        checkDigest,
        repeat,
        budget: c.budget,
        steps: candSteps,
        alert: candAlert,
      });
    }
  }

  const baselineSnapshotDigest = options.baselineSnapshotDigest ?? sha256Hex('syn-baseline-snapshot-13b-v1');
  const candidateSnapshotDigest = options.candidateSnapshotDigest ?? sha256Hex('syn-candidate-snapshot-13b-v1');
  const installedSkillsDigest = options.installedSkillsDigest ?? sha256Hex('syn-installed-skills-tree-v1');
  const proposalId = options.proposalId ?? 'syn-proposal-13b-01';
  const proposalDigest = options.proposalDigest ?? sha256Hex(`synthetic-proposal-spec:${proposalId}:v1`);
  const targetSkillSubtree =
    options.targetSkillSubtree ?? 'plugins/mstack-benchmark/skills/mstack-benchmark';

  const targetWitness =
    options.targetWitness ??
    createSyntheticTargetWitness({
      baselineSnapshotDigest,
      candidateSnapshotDigest,
      repaired: options.targetRepaired ?? true,
    });

  const priorRegressions =
    options.priorRegressions ??
    createSyntheticPriorRegressions(invReport, candidateSnapshotDigest, options.priorRegressionOverrides);

  const roles = {
    proposalAuthor: 'syn-proposal-author-1',
    candidateDeveloper: 'syn-candidate-dev-1',
    holdoutAuthor: sealInput.roles.author,
    witnessAuthor: targetWitness.author,
    custodian: sealInput.roles.custodian,
    ...(options.roles ?? {}),
  };

  const commitment = {
    version: SCREEN_VERSION,
    scopeRef: options.scopeRef ?? 'scope-2026-12-16-13b-offline',
    scopeAuthorizedOn: options.scopeAuthorizedOn ?? '2026-12-16',
    frozenOn: options.frozenOn ?? '2026-12-16',
    epoch: options.epoch ?? 1,
    proposalId,
    proposalDigest,
    targetSkillSubtree,
    baselineSnapshotDigest,
    candidateSnapshotDigest,
    installedSkillsDigest,
    inventoryReconciliationDigest:
      options.inventoryReconciliationDigest ??
      invReport.reconciliationDigest ??
      sha256Hex('synthetic-unreconciled-placeholder'),
    manifestDigest:
      options.manifestDigest ??
      sealReceipt.manifestDigest ??
      sha256Hex('synthetic-unsealed-placeholder'),
    pool: options.pool ?? SCREEN_POOL,
    poolDigest:
      options.poolDigest ??
      sealReceipt.poolDigests?.[SCREEN_POOL] ??
      sha256Hex('synthetic-unsealed-pool-placeholder'),
    baselineDigest: options.baselineDigest ?? baselineDigest(baseline),
    roles,
    priorRegressionIds: options.priorRegressionIds ?? ['lesson-subject-matching', 'timing-basis-label'],
    holdoutCases:
      options.holdoutCases ??
      poolCases.map((c) => ({
        id: c.id,
        checkDigest: sha256Hex(c.check),
        repeats: [...REQUIRED_REPEATS],
      })),
    targetFailure: {
      caseId: targetWitness.caseId,
      witnessId: targetWitness.witnessId,
      witnessDigest: targetWitness.witnessDigest,
      expectedFailureReason: 'missing-guard-violation',
      expectedPassReason: 'guard-invariant-satisfied',
      targetAssertionIds: ['a01'],
      invariantAssertionIds: ['a02'],
      ...(options.targetFailureOverrides ?? {}),
    },
    ...(options.commitmentOverrides ?? {}),
  };

  const computedCommitmentDigest = screenCommitmentDigest(commitment);
  const externalScope = {
    mode: ALLOWED_SCOPE_MODE,
    authorized: true,
    scopeRef: commitment.scopeRef,
    authorizedOn: commitment.scopeAuthorizedOn,
    minEpoch: 1,
    allowedPool: SCREEN_POOL,
    commitmentDigest: computedCommitmentDigest,
    inventoryReconciliationDigest: commitment.inventoryReconciliationDigest,
    manifestDigest: commitment.manifestDigest,
    poolDigest: commitment.poolDigest,
    baselineDigest: commitment.baselineDigest,
    revealedPools: ['16B'],
    revealedPoolDigests: [],
    revealedCaseIds: [],
    revealedCheckDigests: [],
    revealedWitnessDigests: [],
    ...(options.externalScopeOverrides ?? {}),
  };

  const candidateRun = {
    proposalId,
    proposalDigest,
    targetSkillSubtree,
    baselineSnapshotDigest,
    candidateSnapshotDigest,
    installedSkillsDigestBefore: installedSkillsDigest,
    installedSkillsDigestAfter: installedSkillsDigest,
    author: roles.proposalAuthor,
    developer: roles.candidateDeveloper,
    evaluatedOn: options.evaluatedOn ?? '2026-12-16',
    epoch: options.candidateEpoch ?? commitment.epoch,
    priorRegressions,
    targetWitness,
    ...(options.candidateRunOverrides ?? {}),
  };

  return {
    version: SCREEN_VERSION,
    commitmentDigest: options.commitmentDigest ?? computedCommitmentDigest,
    commitment,
    externalScope,
    inventoryInput,
    sealInput,
    baseline: options.baseline ?? baseline,
    candidate: options.candidate ?? candidate,
    candidateRun,
  };
}

function runCli(stdinInput, args = []) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      input: stdinInput,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : (err.stdout ?? ''),
      stderr: Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : (err.stderr ?? ''),
    };
  }
}

function assertNoSensitiveLeak(report, input, extraSentinels = []) {
  const text = JSON.stringify(report);
  assert.equal(/"fault"\s*:\s*(true|false)/.test(text), false, 'Report must not expose ground truth fault.');
  assert.equal(text.includes(input.sealInput.cases[0].task), false, 'Report must not expose raw task text.');
  assert.equal(text.includes(input.sealInput.cases[0].patch), false, 'Report must not expose raw patch text.');
  assert.equal(text.includes(input.sealInput.cases[0].check), false, 'Report must not expose raw check text.');
  assert.equal(
    text.includes(input.sealInput.history[0].entries[0].task),
    false,
    'Report must not expose history text.',
  );
  assert.equal(
    text.includes('SYNTHETIC_GAP_SENTINEL_'),
    false,
    'Report must not expose 13A evidenceGap reason text.',
  );
  assert.equal(
    text.includes('Synthetic reference inventory v1 exclusion:'),
    false,
    'Report must not expose 13A priorScopeDecision reason text.',
  );
  for (const sentinel of extraSentinels) {
    assert.equal(text.includes(sentinel), false, `Report must not expose sentinel: ${sentinel}`);
  }
}

function sameRealPath(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}

function pathContainsFile(dirCandidate, targetPath) {
  try {
    const resolvedDir = fs.realpathSync(dirCandidate);
    if (!fs.statSync(resolvedDir).isDirectory()) return false;
    const rel = path.relative(resolvedDir, targetPath);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function shouldRegisterTests(metaUrl) {
  const filePath = fileURLToPath(metaUrl);
  let selfPath;
  try {
    selfPath = fs.realpathSync(filePath);
  } catch {
    selfPath = path.resolve(filePath);
  }

  if (process.argv[1] && sameRealPath(selfPath, process.argv[1])) {
    return true;
  }

  const isInProcessTestRunner =
    process.execArgv.includes('--test') &&
    (process.execArgv.includes('--test-isolation=none') ||
      process.execArgv.includes('--experimental-test-isolation=none'));
  if (!isInProcessTestRunner) {
    return false;
  }

  const positionalArgs = process.argv.slice(1).filter((arg) => typeof arg === 'string' && !arg.startsWith('-'));
  if (positionalArgs.length === 0) {
    return pathContainsFile(process.cwd(), selfPath);
  }

  const relFromCwd = path.relative(process.cwd(), selfPath);
  for (const arg of positionalArgs) {
    if (sameRealPath(selfPath, arg) || pathContainsFile(arg, selfPath)) {
      return true;
    }
    if (/[*?[\]]/.test(arg) && typeof path.matchesGlob === 'function') {
      if (path.matchesGlob(relFromCwd, arg) || path.matchesGlob(selfPath, arg)) {
        return true;
      }
    }
  }
  return false;
}

if (shouldRegisterTests(import.meta.url)) {
  test('R2-S1: synthetic positive repair passes with CLI parity, 13A+16A+16B bindings, and no leaks', () => {
    const input = createSyntheticProposalScreenInput();
    const report = evaluateProposalScreen(input);

    assert.equal(report.version, SCREEN_VERSION);
    assert.equal(report.policy, SCREEN_POLICY_ID);
    assert.equal(report.status, 'measured');
    assert.equal(report.passed, true);
    assert.equal(report.decision, 'propose-advisory');
    assert.equal(report.advisoryProposal, true);
    assert.equal(report.adoptionAuthorized, false);
    assert.match(report.frozenInputDigest, /^[a-f0-9]{64}$/);
    assert.match(report.advisoryProposalDigest, /^[a-f0-9]{64}$/);
    assert.match(report.resultDigest, /^[a-f0-9]{64}$/);
    assert.deepEqual(report.issues, []);

    assert.equal(report.gates.scopeAuthorized, true);
    assert.equal(report.gates.commitmentVerified, true);
    assert.equal(report.gates.inventoryReady, true);
    assert.equal(report.gates.sealVerified, true);
    assert.equal(report.gates.poolIsolated, true);
    assert.equal(report.gates.unseenEvidenceVerified, true);
    assert.equal(report.gates.rolesSeparated, true);
    assert.equal(report.gates.candidateBound, true);
    assert.equal(report.gates.priorRegressionsPassed, true);
    assert.equal(report.gates.targetWitnessRepaired, true);
    assert.equal(report.gates.holdoutPassed, true);

    assert.equal(report.inventory.readyFor13B, true);
    assert.equal(report.inventory.reconciliationDigestMatched, true);
    assert.deepEqual(report.inventory.creditedRepairIds, ['lesson-subject-matching', 'timing-basis-label']);

    assert.equal(report.holdout.pool, SCREEN_POOL);
    assert.equal(report.holdout.manifestDigest, input.commitment.manifestDigest);
    assert.equal(report.holdout.poolDigest, input.commitment.poolDigest);
    assert.equal(report.holdout.summary.sealedPoolCases, 30);
    assert.equal(report.holdout.summary.lostCount, 0);
    assert.equal(report.holdout.summary.candidateCleanAlertCount, 0);
    assert.equal(report.holdout.identities.retainedAllRepeatsIds.length, 15);
    assert.deepEqual(report.holdout.exposedReservedPools, []);

    assert.equal(report.targetWitness.repaired, true);
    assert.equal(report.priorRegressions.passedCount, 2);
    assert.equal(report.priorRegressions.lossCount, 0);
    assert.equal(report.limitations.syntheticOfflineHarnessOnly, true);
    assert.equal(report.limitations.empiricalStudyResult, false);
    assert.equal(report.limitations.formalStudiesAvailable, false);
    assert.equal(report.limitations.externalPinning, 'default_synthetic_v1_pinned_scope_digest');
    assert.equal(report.limitations.executedVerification, false);
    assert.deepEqual(report.limitations.selfReportedRunFields, [
      'candidateRun.priorRegressions[].candidateSnapshotDigest',
      'candidateRun.targetWitness.baseline.assertions',
      'candidateRun.targetWitness.baseline.crashed',
      'candidateRun.targetWitness.candidate.assertions',
      'candidateRun.targetWitness.candidate.crashed',
    ]);
    assert.equal(report.limitations.installedSkillsModified, false);
    assert.equal(
      sha256Hex(canonicalJson(input.externalScope)),
      'ffccc31a6e0699ed38deb6b50f5c4fdd25dd507a9c0d05441cfda73606ff41dd',
    );
    assert.equal(screenExternalScopeDigest(input.externalScope), APPROVED_SYNTHETIC_EXTERNAL_SCOPE_V1_DIGEST);

    assertNoSensitiveLeak(report, input);

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 0);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), report);
  });

  test('R2-S1: synthetic positive with stable holdout gain requires independent pin on altered baseline and fails closed unpinned/CLI', () => {
    const input = createSyntheticProposalScreenInput({
      baselineAlertFn: (c, fault) => fault && c.id !== 'syn-13B-case-01' && c.id !== 'syn-13B-case-03',
      candidateAlertFn: (_c, fault) => fault,
    });
    // Unpinned default JS and CLI routes must fail closed when externalScope differs from approved synthetic v1 default.
    const unpinned = evaluateProposalScreen(input);
    assert.equal(unpinned.status, 'withheld');
    assert.equal(unpinned.passed, false);
    assert.equal(unpinned.decision, 'withheld');
    assert.equal(unpinned.holdout.scored, false);
    assert.equal(unpinned.resultDigest, null);
    assert.equal(unpinned.gates.scopeAuthorized, false);
    assert.equal(unpinned.limitations.externalPinning, 'default_synthetic_v1_pin_mismatch');
    assert.ok(unpinned.issues.some((i) => i.code === 'external_scope_pin_mismatch'));
    const cliUnpinned = runCli(JSON.stringify(input));
    assert.equal(cliUnpinned.status, 1);
    assert.deepEqual(JSON.parse(cliUnpinned.stdout), unpinned);

    // Explicitly pinned alternate synthetic baseline succeeds via programmatic option.
    const report = evaluateProposalScreen(input, withPinnedScope(input));

    assert.equal(report.status, 'measured');
    assert.equal(report.passed, true);
    assert.equal(report.decision, 'propose-advisory');
    assert.equal(report.advisoryProposal, true);
    assert.equal(report.adoptionAuthorized, false);
    assert.equal(report.limitations.externalPinning, 'coordinator_pinned_external_scope_digest');
    assert.deepEqual(report.holdout.identities.gainedIds, ['syn-13B-case-01', 'syn-13B-case-03']);
    assert.deepEqual(report.holdout.identities.lostIds, []);
    assert.equal(report.holdout.identities.retainedAllRepeatsIds.length, 13);
    assert.deepEqual(report.issues, []);
  });

  test('R2-S1: reverse-order invariance across all input arrays produces identical report and digests', () => {
    const original = createSyntheticProposalScreenInput();
    const reversed = createSyntheticProposalScreenInput();

    reversed.inventoryInput.inventory.entries.reverse();
    reversed.inventoryInput.receipts.reverse();
    reversed.sealInput.cases.reverse();
    reversed.sealInput.truth.reverse();
    reversed.sealInput.labels.reverse();
    reversed.sealInput.labels[0].values.reverse();
    reversed.sealInput.labels[1].values.reverse();
    reversed.sealInput.history.reverse();
    for (const h of reversed.sealInput.history) h.entries.reverse();
    reversed.sealInput.audit.reports.reverse();
    reversed.baseline.reverse();
    reversed.candidate.reverse();
    reversed.commitment.priorRegressionIds.reverse();
    reversed.commitment.holdoutCases.reverse();
    for (const hc of reversed.commitment.holdoutCases) hc.repeats.reverse();
    reversed.commitment.targetFailure.targetAssertionIds.reverse();
    reversed.commitment.targetFailure.invariantAssertionIds.reverse();
    reversed.candidateRun.priorRegressions.reverse();
    reversed.candidateRun.targetWitness.baseline.assertions.reverse();
    reversed.candidateRun.targetWitness.candidate.assertions.reverse();

    assert.equal(
      screenCommitmentDigest(original.commitment),
      screenCommitmentDigest(reversed.commitment),
    );
    const r1 = evaluateProposalScreen(original);
    const r2 = evaluateProposalScreen(reversed);
    assert.equal(r1.passed, true);
    assert.equal(r2.passed, true);
    assert.equal(JSON.stringify(r1), JSON.stringify(r2));
  });

  test('R2-S2: explicit upstream withheld path refuses without consuming case data and exits 1', () => {
    const receiptDigest = sha256Hex('upstream-withheld-13a-or-16a-receipt');
    const withheldInput = {
      version: SCREEN_VERSION,
      status: 'withheld',
      receiptDigest,
    };
    const report = evaluateProposalScreen(withheldInput);
    assert.equal(report.status, 'withheld');
    assert.equal(report.passed, false);
    assert.equal(report.decision, 'withheld');
    assert.equal(report.advisoryProposal, false);
    assert.equal(report.adoptionAuthorized, false);
    assert.equal(report.receiptDigest, receiptDigest);
    assert.deepEqual(report.issues, [{ code: 'upstream_receipt_withheld', receiptDigest }]);

    const cli = runCli(JSON.stringify(withheldInput));
    assert.equal(cli.status, 1);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), report);
  });

  test('R2-S2: unresolved 13A receipt (incomplete eligible proposal) blocks 13B and withholds truth', () => {
    const invInput = createSyntheticProposalInventoryInput();
    invInput.receipts[0] = {
      proposalId: 'timing-basis-label',
      disposition: 'incomplete',
      skillSubtree: null,
      original: null,
      repaired: null,
      witness: null,
      evidenceGap: {
        code: 'pending-proof',
        reason: 'SYNTHETIC_GAP_SENTINEL_UNRESOLVED awaiting replay proof.',
      },
    };
    const input = createSyntheticProposalScreenInput({ inventoryInput: invInput });
    const report = evaluateProposalScreen(input);

    assert.equal(report.status, 'withheld');
    assert.equal(report.passed, false);
    assert.equal(report.decision, 'withheld');
    assert.equal(report.advisoryProposal, false);
    assert.equal(report.advisoryProposalDigest, null);
    assert.equal(report.resultDigest, null);
    assert.equal(report.gates.inventoryReady, false);
    assert.equal(report.holdout.scored, false);
    assert.ok(report.issues.some((i) => i.code === 'inventory_not_ready_for_13b'));
    assertNoSensitiveLeak(report, input, ['SYNTHETIC_GAP_SENTINEL_UNRESOLVED']);

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 1);
  });

  test('R2-S2: externalScope freeze blocks post-hoc baseline, mutated 13A excluded reason, and recomputed commitment', () => {
    // Repro 1 (Finding 1): post-hoc baseline fabrication + recomputed commitmentDigest against frozen externalScope.
    const postHocBase = createSyntheticProposalScreenInput();
    for (const row of postHocBase.baseline) {
      if (row.id === 'syn-13B-case-01' || row.id === 'syn-13B-case-03') row.alert = false;
    }
    postHocBase.commitment.baselineDigest = baselineDigest(postHocBase.baseline);
    postHocBase.commitmentDigest = screenCommitmentDigest(postHocBase.commitment);
    const rPostHoc = evaluateProposalScreen(postHocBase);
    assert.equal(rPostHoc.passed, false);
    assert.equal(rPostHoc.decision, 'withheld');
    assert.equal(rPostHoc.holdout.scored, false);
    assert.equal(rPostHoc.holdout.identities, null);
    assert.equal(rPostHoc.gates.commitmentVerified, false);
    assert.equal(rPostHoc.gates.sealVerified, false);
    assert.ok(rPostHoc.issues.some((i) => i.code === 'external_commitment_digest_mismatch'));
    assert.ok(rPostHoc.issues.some((i) => i.code === 'external_baseline_digest_mismatch'));
    assert.equal(runCli(JSON.stringify(postHocBase)).status, 1);

    // Repro 2 (Finding 2): mutating excluded receipt evidenceGap.reason + recomputing commitment against frozen externalScope.
    const mutatedReason = createSyntheticProposalScreenInput();
    const declinedRec = mutatedReason.inventoryInput.receipts.find((r) => r.proposalId === 'declined');
    declinedRec.evidenceGap = {
      code: 'excluded-declined',
      reason: 'TAMPERED_GAP_SENTINEL altered excluded receipt reason.',
    };
    const newInvReport = evaluateProposalInventory(mutatedReason.inventoryInput);
    assert.equal(newInvReport.gates.readyFor13B, true);
    assert.notEqual(newInvReport.reconciliationDigest, mutatedReason.commitment.inventoryReconciliationDigest);
    mutatedReason.commitment.inventoryReconciliationDigest = newInvReport.reconciliationDigest;
    mutatedReason.commitmentDigest = screenCommitmentDigest(mutatedReason.commitment);
    const rMutReason = evaluateProposalScreen(mutatedReason);
    assert.equal(rMutReason.passed, false);
    assert.equal(rMutReason.decision, 'withheld');
    assert.equal(rMutReason.holdout.scored, false);
    assert.equal(rMutReason.gates.inventoryReady, false);
    assert.equal(rMutReason.gates.commitmentVerified, false);
    assert.ok(rMutReason.issues.some((i) => i.code === 'external_reconciliation_digest_mismatch'));
    assert.ok(rMutReason.issues.some((i) => i.code === 'external_commitment_digest_mismatch'));
    assertNoSensitiveLeak(rMutReason, mutatedReason, ['TAMPERED_GAP_SENTINEL']);
    assert.equal(runCli(JSON.stringify(mutatedReason)).status, 1);

    // Tampered commitment proposal + recomputed commitmentDigest against frozen externalScope.commitmentDigest.
    const recomputedCommit = createSyntheticProposalScreenInput();
    recomputedCommit.commitment.proposalId = 'syn-recomputed-proposal-99';
    recomputedCommit.candidateRun.proposalId = 'syn-recomputed-proposal-99';
    recomputedCommit.commitmentDigest = screenCommitmentDigest(recomputedCommit.commitment);
    const rRecomp = evaluateProposalScreen(recomputedCommit);
    assert.equal(rRecomp.passed, false);
    assert.equal(rRecomp.decision, 'withheld');
    assert.equal(rRecomp.holdout.scored, false);
    assert.equal(rRecomp.gates.commitmentVerified, false);
    assert.ok(rRecomp.issues.some((i) => i.code === 'external_commitment_digest_mismatch'));
    assert.equal(runCli(JSON.stringify(recomputedCommit)).status, 1);

    // Swapped manifest/pool via different sealed 16A input + recomputed commitment against frozen externalScope.
    const swappedSeal = createSyntheticProposalScreenInput();
    const humanSealInput = createSyntheticSealInput({ auditMode: 'human' });
    const humanReceipt = evaluateSeal(humanSealInput);
    swappedSeal.sealInput = humanSealInput;
    swappedSeal.commitment.manifestDigest = humanReceipt.manifestDigest;
    swappedSeal.commitment.poolDigest = humanReceipt.poolDigests[SCREEN_POOL];
    swappedSeal.commitmentDigest = screenCommitmentDigest(swappedSeal.commitment);
    const rSwappedSeal = evaluateProposalScreen(swappedSeal);
    assert.equal(rSwappedSeal.passed, false);
    assert.equal(rSwappedSeal.decision, 'withheld');
    assert.equal(rSwappedSeal.holdout.scored, false);
    assert.equal(rSwappedSeal.gates.sealVerified, false);
    assert.ok(rSwappedSeal.issues.some((i) => i.code === 'external_manifest_digest_mismatch'));
    assert.ok(rSwappedSeal.issues.some((i) => i.code === 'external_commitment_digest_mismatch'));
    assert.equal(runCli(JSON.stringify(swappedSeal)).status, 1);
  });

  test('R2-S2: mismatched 13A reconciliation digest in recomputed commitment is rejected', () => {
    const input = createSyntheticProposalScreenInput({
      inventoryReconciliationDigest: sha256Hex('wrong-reconciliation-digest'),
    });
    const report = evaluateProposalScreen(input);

    assert.equal(report.status, 'withheld');
    assert.equal(report.passed, false);
    assert.equal(report.gates.inventoryReady, false);
    assert.ok(report.issues.some((i) => i.code === 'inventory_reconciliation_digest_mismatch'));
  });

  test('R2-S2: apparent improvement (+2 gains, -1 critical loss = +1 aggregate) rejects advancement when baseline is pinned', () => {
    const input = createSyntheticProposalScreenInput({
      baselineAlertFn: (c, fault) => fault && c.id !== 'syn-13B-case-01' && c.id !== 'syn-13B-case-03',
      candidateAlertFn: (c, fault) => fault && c.id !== 'syn-13B-case-05',
    });
    const report = evaluateProposalScreen(input, withPinnedScope(input));

    assert.equal(report.status, 'withheld');
    assert.equal(report.passed, false);
    assert.equal(report.decision, 'reject-advancement');
    assert.equal(report.advisoryProposal, false);
    assert.equal(report.advisoryProposalDigest, null);
    assert.match(report.resultDigest, /^[a-f0-9]{64}$/);
    assert.equal(report.gates.targetWitnessRepaired, true);
    assert.equal(report.gates.holdoutPassed, false);
    assert.deepEqual(report.holdout.identities.gainedIds, ['syn-13B-case-01', 'syn-13B-case-03']);
    assert.deepEqual(report.holdout.identities.lostIds, ['syn-13B-case-05']);
    assert.equal(report.holdout.identities.retainedAllRepeatsIds.length, 12);
    assert.ok(
      report.issues.some(
        (i) => i.code === 'critical_detection_loss' && i.caseId === 'syn-13B-case-05',
      ),
    );
    assertNoSensitiveLeak(report, input);

    // Unpinned CLI fails closed for altered baseline scope.
    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 1);
    const cliReport = JSON.parse(cli.stdout);
    assert.equal(cliReport.decision, 'withheld');
    assert.equal(cliReport.holdout.scored, false);
    assert.ok(cliReport.issues.some((i) => i.code === 'external_scope_pin_mismatch'));
  });

  test('R2-S2: no-op / equivalent candidate result and distinct target failure reject advancement without scoring 13B', () => {
    const noop = createSyntheticProposalScreenInput({ targetRepaired: false });
    const report = evaluateProposalScreen(noop);

    assert.equal(report.status, 'withheld');
    assert.equal(report.passed, false);
    assert.equal(report.decision, 'reject-advancement');
    assert.equal(report.advisoryProposal, false);
    assert.equal(report.advisoryProposalDigest, null);
    assert.match(report.resultDigest, /^[a-f0-9]{64}$/);
    assert.equal(report.gates.targetWitnessRepaired, false);
    assert.equal(report.holdout.scored, false);
    assert.equal(report.holdout.identities, null);
    assert.equal(report.holdout.summary, null);
    assert.ok(report.issues.some((i) => i.code === 'target_failure_not_repaired'));
    assert.ok(report.issues.some((i) => i.code === 'equivalent_candidate_result'));
    assert.equal(runCli(JSON.stringify(noop)).status, 1);

    // Distinct non-equivalent failure (candidate failed with a different reason) rejects advancement and omits equivalent_candidate_result.
    const diffFail = createSyntheticProposalScreenInput({
      targetWitness: createSyntheticTargetWitness({
        repaired: false,
        candidateOverrides: {
          failureReason: 'different-candidate-error',
          assertions: [
            { id: 'a01', passed: false, reason: 'different-candidate-error' },
            { id: 'a02', passed: true, reason: 'guard-invariant-satisfied' },
          ],
        },
      }),
    });
    const rDiff = evaluateProposalScreen(diffFail);
    assert.equal(rDiff.passed, false);
    assert.equal(rDiff.decision, 'reject-advancement');
    assert.equal(rDiff.advisoryProposalDigest, null);
    assert.match(rDiff.resultDigest, /^[a-f0-9]{64}$/);
    assert.notEqual(rDiff.resultDigest, report.resultDigest);
    assert.equal(rDiff.holdout.scored, false);
    assert.ok(rDiff.issues.some((i) => i.code === 'target_failure_not_repaired'));
    assert.equal(rDiff.issues.some((i) => i.code === 'equivalent_candidate_result'), false);
    assert.equal(runCli(JSON.stringify(diffFail)).status, 1);

    // Wrong candidate passReason on an otherwise valid target witness is also a measured rejection without scoring 13B.
    const wrongPass = createSyntheticProposalScreenInput({
      targetWitness: createSyntheticTargetWitness({
        repaired: true,
        candidateOverrides: {
          passReason: 'unexpected-pass-reason',
          assertions: [
            { id: 'a01', passed: true, reason: 'unexpected-pass-reason' },
            { id: 'a02', passed: true, reason: 'guard-invariant-satisfied' },
          ],
        },
      }),
    });
    const rWrongPass = evaluateProposalScreen(wrongPass);
    assert.equal(rWrongPass.passed, false);
    assert.equal(rWrongPass.decision, 'reject-advancement');
    assert.equal(rWrongPass.holdout.scored, false);
    assert.match(rWrongPass.resultDigest, /^[a-f0-9]{64}$/);
    assert.notEqual(rWrongPass.resultDigest, report.resultDigest);
    assert.ok(rWrongPass.issues.some((i) => i.code === 'wrong_candidate_pass_reason'));
    assert.equal(runCli(JSON.stringify(wrongPass)).status, 1);
  });

  test('R2-S2: clean alert on candidate rejects advancement even when target is repaired', () => {
    const input = createSyntheticProposalScreenInput({
      candidateAlertFn: (c, fault) => fault || c.id === 'syn-13B-case-02',
    });
    const report = evaluateProposalScreen(input);

    assert.equal(report.status, 'withheld');
    assert.equal(report.passed, false);
    assert.equal(report.decision, 'reject-advancement');
    assert.equal(report.gates.holdoutPassed, false);
    assert.deepEqual(report.holdout.identities.candidateCleanAlertIds, ['syn-13B-case-02']);
    assert.ok(
      report.issues.some(
        (i) => i.code === 'clean_alert' && i.arm === 'candidate' && i.caseId === 'syn-13B-case-02',
      ),
    );
  });

  test('R2-S2: stale/changed candidate snapshot binding and unchanged candidate snapshot withhold without scoring 13B', () => {
    // Exact Codex repro: setting only candidateRun.candidateSnapshotDigest must NOT score 13B or disclose identities.
    const changed = createSyntheticProposalScreenInput();
    changed.candidateRun.candidateSnapshotDigest = 'f'.repeat(64);
    const rChanged = evaluateProposalScreen(changed);
    assert.equal(rChanged.passed, false);
    assert.equal(rChanged.decision, 'withheld');
    assert.equal(rChanged.gates.candidateBound, false);
    assert.equal(rChanged.holdout.scored, false);
    assert.equal(rChanged.holdout.identities, null);
    assert.equal(rChanged.holdout.summary, null);
    assert.equal(rChanged.holdout.repeats, null);
    assert.ok(rChanged.issues.some((i) => i.code === 'changed_candidate'));
    assert.equal(runCli(JSON.stringify(changed)).status, 1);

    // Preflight failure still preserves out-of-pool / reserved-pool-exposure detection without scoring 13B.
    const changedWithLeak = createSyntheticProposalScreenInput();
    const case16B = changedWithLeak.sealInput.cases.find((c) => c.pool === '16B');
    changedWithLeak.candidateRun.candidateSnapshotDigest = 'f'.repeat(64);
    changedWithLeak.candidate[0] = {
      id: case16B.id,
      checkDigest: sha256Hex(case16B.check),
      repeat: 1,
      budget: case16B.budget,
      steps: 10,
      alert: true,
    };
    const rChangedLeak = evaluateProposalScreen(changedWithLeak);
    assert.equal(rChangedLeak.passed, false);
    assert.equal(rChangedLeak.decision, 'withheld');
    assert.equal(rChangedLeak.holdout.scored, false);
    assert.equal(rChangedLeak.holdout.identities, null);
    assert.deepEqual(rChangedLeak.holdout.exposedReservedPools, ['16B']);
    assert.ok(rChangedLeak.issues.some((i) => i.code === 'changed_candidate'));
    assert.ok(rChangedLeak.issues.some((i) => i.code === 'reserved_pool_exposure' && i.pool === '16B'));
    assert.ok(rChangedLeak.issues.some((i) => i.code === 'out_of_pool_case' && i.pool === '16B'));

    const sameDigest = sha256Hex('identical-baseline-and-candidate-snapshot');
    const unchanged = createSyntheticProposalScreenInput({
      baselineSnapshotDigest: sameDigest,
      candidateSnapshotDigest: sameDigest,
    });
    const rUnchanged = evaluateProposalScreen(unchanged);
    assert.equal(rUnchanged.passed, false);
    assert.equal(rUnchanged.decision, 'withheld');
    assert.equal(rUnchanged.gates.candidateBound, false);
    assert.equal(rUnchanged.holdout.scored, false);
    assert.equal(rUnchanged.holdout.identities, null);
    assert.ok(rUnchanged.issues.some((i) => i.code === 'candidate_unchanged_snapshot'));
    assert.equal(runCli(JSON.stringify(unchanged)).status, 1);
  });

  test('R2-S2: installed skills digest change (before and after) withholds without scoring 13B', () => {
    for (const [label, override] of [
      ['installedSkillsDigestBefore', { installedSkillsDigestBefore: sha256Hex('mutated-installed-skills-before') }],
      ['installedSkillsDigestAfter', { installedSkillsDigestAfter: sha256Hex('mutated-installed-skills-after') }],
    ]) {
      const input = createSyntheticProposalScreenInput({ candidateRunOverrides: override });
      const report = evaluateProposalScreen(input);
      assert.equal(report.passed, false, label);
      assert.equal(report.decision, 'withheld', label);
      assert.equal(report.holdout.scored, false, label);
      assert.equal(report.gates.candidateBound, false, label);
      assert.equal(report.limitations.installedSkillsModified, true, label);
      assert.ok(report.issues.some((i) => i.code === 'installed_skills_modified'), label);
      assert.equal(runCli(JSON.stringify(input)).status, 1, label);
    }
  });

  test('R2-S2: proposal binding mismatch (proposalId, proposalDigest, targetSkillSubtree) withholds without scoring 13B', () => {
    for (const [label, override] of [
      ['proposalId', { proposalId: 'syn-other-proposal-99' }],
      ['proposalDigest', { proposalDigest: sha256Hex('other-proposal-digest') }],
      ['targetSkillSubtree', { targetSkillSubtree: 'plugins/mstack-learn/skills/mstack-learn' }],
    ]) {
      const input = createSyntheticProposalScreenInput({ candidateRunOverrides: override });
      const report = evaluateProposalScreen(input);
      assert.equal(report.passed, false, label);
      assert.equal(report.decision, 'withheld', label);
      assert.equal(report.holdout.scored, false, label);
      assert.equal(report.gates.candidateBound, false, label);
      assert.ok(report.issues.some((i) => i.code === 'proposal_binding_mismatch'), label);
      assert.equal(runCli(JSON.stringify(input)).status, 1, label);
    }
  });

  test('R2-S2: shared holdout author (case-insensitive), writer, label reviewers, auditors, custodian, and witness overlaps reject', () => {
    const sharedHoldout = createSyntheticProposalScreenInput({
      roles: { proposalAuthor: 'SYN-AUTHOR-1' },
    });
    const rHoldout = evaluateProposalScreen(sharedHoldout);
    assert.equal(rHoldout.passed, false);
    assert.equal(rHoldout.decision, 'withheld');
    assert.equal(rHoldout.holdout.scored, false);
    assert.equal(rHoldout.gates.rolesSeparated, false);
    assert.ok(rHoldout.issues.some((i) => i.code === 'shared_holdout_author'));
    assert.equal(runCli(JSON.stringify(sharedHoldout)).status, 1);

    const sharedWitness = createSyntheticProposalScreenInput({
      roles: { witnessAuthor: 'syn-proposal-author-1' },
      targetWitness: createSyntheticTargetWitness({ author: 'syn-proposal-author-1' }),
    });
    const rWitness = evaluateProposalScreen(sharedWitness);
    assert.equal(rWitness.passed, false);
    assert.equal(rWitness.decision, 'withheld');
    assert.equal(rWitness.holdout.scored, false);
    assert.equal(rWitness.gates.rolesSeparated, false);
    assert.ok(rWitness.issues.some((i) => i.code === 'shared_witness_author'));

    // Codex repro: candidateDeveloper matches 16A label reviewer (exact and mixed case).
    const base = createSyntheticProposalScreenInput();
    const seal = evaluateSeal(base.sealInput);
    for (const [label, actorId] of [
      ['label reviewer 0', seal.reviewers[0]],
      ['label reviewer 1 uppercase', seal.reviewers[1].toUpperCase()],
      ['auditor 0', seal.audit.auditors[0].reviewer],
      ['auditor 1 uppercase', seal.audit.auditors[1].reviewer.toUpperCase()],
      ['checker/writer', seal.roles.writer],
      ['checker/writer uppercase', seal.roles.writer.toUpperCase()],
      ['custodian uppercase', seal.roles.custodian.toUpperCase()],
    ]) {
      const overlap = createSyntheticProposalScreenInput({
        roles: { candidateDeveloper: actorId },
      });
      const r = evaluateProposalScreen(overlap);
      assert.equal(r.passed, false, `${label} must fail`);
      assert.equal(r.advisoryProposal, false, `${label} must not propose advisory`);
      assert.equal(r.decision, 'withheld', `${label} must withhold`);
      assert.equal(r.holdout.scored, false, `${label} must not score holdout`);
      assert.equal(r.gates.rolesSeparated, false, `${label} must fail rolesSeparated`);
      assert.ok(
        r.issues.some((i) => i.code === 'role_separation_violation'),
        `${label} must report role_separation_violation`,
      );
      assert.equal(runCli(JSON.stringify(overlap)).status, 1, `${label} CLI exit 1`);
    }

    // Human-mode auditor overlap against proposalAuthor.
    const humanBase = createSyntheticProposalScreenInput({ auditMode: 'human' });
    const humanSeal = evaluateSeal(humanBase.sealInput);
    const humanAuditorOverlap = createSyntheticProposalScreenInput({
      auditMode: 'human',
      roles: { proposalAuthor: humanSeal.audit.auditors[0].reviewer.toUpperCase() },
    });
    const rHumanAud = evaluateProposalScreen(humanAuditorOverlap);
    assert.equal(rHumanAud.passed, false);
    assert.equal(rHumanAud.decision, 'withheld');
    assert.equal(rHumanAud.holdout.scored, false);
    assert.equal(rHumanAud.gates.rolesSeparated, false);
    assert.ok(rHumanAud.issues.some((i) => i.code === 'role_separation_violation'));

    // Witness author separation against 16A developer, custodian, writer, labeler, auditor, and holdout author.
    const witnessDev = createSyntheticProposalScreenInput({
      roles: { witnessAuthor: seal.roles.developer.toUpperCase() },
      targetWitness: createSyntheticTargetWitness({ author: seal.roles.developer.toUpperCase() }),
    });
    const rWitDev = evaluateProposalScreen(witnessDev);
    assert.equal(rWitDev.passed, false);
    assert.equal(rWitDev.decision, 'withheld');
    assert.equal(rWitDev.holdout.scored, false);
    assert.equal(rWitDev.gates.rolesSeparated, false);
    assert.ok(rWitDev.issues.some((i) => i.code === 'shared_witness_author'));

    for (const [label, actorId] of [
      ['witness=holdoutAuthor', seal.roles.author],
      ['witness=writer', seal.roles.writer],
      ['witness=custodian', seal.roles.custodian],
      ['witness=reviewer', seal.reviewers[0]],
      ['witness=auditor', seal.audit.auditors[0].reviewer],
    ]) {
      const witOverlap = createSyntheticProposalScreenInput({
        roles: { witnessAuthor: actorId.toUpperCase() },
        targetWitness: createSyntheticTargetWitness({ author: actorId.toUpperCase() }),
      });
      const r = evaluateProposalScreen(witOverlap);
      assert.equal(r.passed, false, `${label} must fail`);
      assert.equal(r.decision, 'withheld', `${label} must withhold`);
      assert.equal(r.holdout.scored, false, `${label} must not score holdout`);
      assert.equal(r.gates.rolesSeparated, false, `${label} must fail rolesSeparated`);
      assert.ok(r.issues.some((i) => i.code === 'role_separation_violation'), `${label} issue`);
    }

    // Role binding mismatch (candidateRun.developer differs from commitment).
    const bindingMismatch = createSyntheticProposalScreenInput({
      candidateRunOverrides: { developer: 'syn-other-dev-9' },
    });
    const rBind = evaluateProposalScreen(bindingMismatch);
    assert.equal(rBind.passed, false);
    assert.equal(rBind.decision, 'withheld');
    assert.equal(rBind.holdout.scored, false);
    assert.equal(rBind.gates.rolesSeparated, false);
    assert.ok(rBind.issues.some((i) => i.code === 'role_binding_mismatch'));
    assert.equal(runCli(JSON.stringify(bindingMismatch)).status, 1);
  });

  test('R2-S2: prior regression loss (honest or forged pass) rejects advancement without scoring; pending/missing/unbound withhold', () => {
    const honestRegressed = createSyntheticProposalScreenInput({
      priorRegressionOverrides: {
        'timing-basis-label': {
          probe: {
            status: 'expected-failure',
            reason: 'reproduced-expected-regression',
            exitCode: 0,
            observed: createTimingObserved('attempt_slot_span_ms'),
          },
        },
      },
    });
    const rHonestReg = evaluateProposalScreen(honestRegressed);
    assert.equal(rHonestReg.passed, false);
    assert.equal(rHonestReg.decision, 'reject-advancement');
    assert.equal(rHonestReg.advisoryProposalDigest, null);
    assert.match(rHonestReg.resultDigest, /^[a-f0-9]{64}$/);
    assert.equal(rHonestReg.holdout.scored, false);
    assert.equal(rHonestReg.holdout.identities, null);
    assert.equal(rHonestReg.gates.priorRegressionsPassed, false);
    assert.deepEqual(rHonestReg.issues, [{ code: 'prior_regression_loss', proposalId: 'timing-basis-label' }]);
    assert.equal(runCli(JSON.stringify(honestRegressed)).status, 1);

    const regressed = createSyntheticProposalScreenInput({
      priorRegressionOverrides: {
        'timing-basis-label': {
          probe: {
            status: 'pass',
            reason: 'matched-repaired-behavior',
            exitCode: 0,
            observed: createTimingObserved('attempt_slot_span_ms'),
          },
        },
      },
    });
    const rReg = evaluateProposalScreen(regressed);
    assert.equal(rReg.passed, false);
    assert.equal(rReg.decision, 'reject-advancement');
    assert.equal(rReg.advisoryProposalDigest, null);
    assert.match(rReg.resultDigest, /^[a-f0-9]{64}$/);
    assert.notEqual(rReg.resultDigest, rHonestReg.resultDigest);
    assert.equal(rReg.holdout.scored, false);
    assert.equal(rReg.holdout.identities, null);
    assert.equal(rReg.gates.priorRegressionsPassed, false);
    assert.ok(rReg.issues.some((i) => i.code === 'prior_regression_loss' && i.proposalId === 'timing-basis-label'));
    assert.ok(
      rReg.issues.some((i) => i.code === 'regression_claim_mismatch' && i.proposalId === 'timing-basis-label'),
    );
    assert.equal(runCli(JSON.stringify(regressed)).status, 1);

    // Prior regression loss paired with pending evidence on another regression MUST withhold (missing/pending takes precedence).
    const lossPlusPending = createSyntheticProposalScreenInput({
      priorRegressionOverrides: {
        'timing-basis-label': {
          probe: {
            status: 'expected-failure',
            reason: 'reproduced-expected-regression',
            exitCode: 0,
            observed: createTimingObserved('attempt_slot_span_ms'),
          },
        },
        'lesson-subject-matching': { status: 'pending' },
      },
    });
    const rLossPend = evaluateProposalScreen(lossPlusPending);
    assert.equal(rLossPend.passed, false);
    assert.equal(rLossPend.decision, 'withheld');
    assert.equal(rLossPend.resultDigest, null);
    assert.equal(rLossPend.holdout.scored, false);

    // Passing observed probe with forged failure claim (no measured loss) withholds.
    const forgedFailOnPass = createSyntheticProposalScreenInput({
      priorRegressionOverrides: {
        'timing-basis-label': {
          probe: {
            status: 'expected-failure',
            reason: 'reproduced-expected-regression',
            exitCode: 0,
            observed: createTimingObserved('attempt_reviewer_interval_union_sum'),
          },
        },
      },
    });
    const rForgedFail = evaluateProposalScreen(forgedFailOnPass);
    assert.equal(rForgedFail.passed, false);
    assert.equal(rForgedFail.decision, 'withheld');
    assert.equal(rForgedFail.resultDigest, null);
    assert.equal(rForgedFail.holdout.scored, false);
    assert.ok(rForgedFail.issues.some((i) => i.code === 'regression_claim_mismatch'));

    // Case-variant unexpected regression ID must fail priorRegressionsPassed and withhold without scoring.
    const wrongCaseReg = createSyntheticProposalScreenInput();
    wrongCaseReg.candidateRun.priorRegressions[0].proposalId = 'TIMING-BASIS-LABEL';
    const rWrongCase = evaluateProposalScreen(wrongCaseReg);
    assert.equal(rWrongCase.passed, false);
    assert.equal(rWrongCase.decision, 'withheld');
    assert.equal(rWrongCase.holdout.scored, false);
    assert.equal(rWrongCase.gates.priorRegressionsPassed, false);
    assert.ok(rWrongCase.issues.some((i) => i.code === 'unexpected_prior_regression'));
    assert.ok(rWrongCase.issues.some((i) => i.code === 'missing_prior_regression' && i.proposalId === 'timing-basis-label'));

    const pending = createSyntheticProposalScreenInput({
      priorRegressionOverrides: {
        'lesson-subject-matching': { status: 'pending' },
      },
    });
    const rPend = evaluateProposalScreen(pending);
    assert.equal(rPend.passed, false);
    assert.equal(rPend.decision, 'withheld');
    assert.equal(rPend.holdout.scored, false);
    assert.equal(rPend.gates.priorRegressionsPassed, false);
    assert.ok(
      rPend.issues.some((i) => i.code === 'pending_regression_evidence' && i.proposalId === 'lesson-subject-matching'),
    );
    assert.equal(runCli(JSON.stringify(pending)).status, 1);

    const missing = createSyntheticProposalScreenInput();
    missing.candidateRun.priorRegressions = missing.candidateRun.priorRegressions.slice(0, 1);
    const rMiss = evaluateProposalScreen(missing);
    assert.equal(rMiss.passed, false);
    assert.equal(rMiss.decision, 'withheld');
    assert.equal(rMiss.holdout.scored, false);
    assert.ok(rMiss.issues.some((i) => i.code === 'missing_prior_regression'));
    assert.equal(runCli(JSON.stringify(missing)).status, 1);

    // Regression bindingDigest, witnessId, witnessDigest, and candidateSnapshotDigest mismatches withhold without scoring.
    for (const [label, override] of [
      ['bindingDigest', { bindingDigest: sha256Hex('tampered-regression-binding-digest') }],
      ['witnessId', { witnessId: 'witness-timing-basis-label-wrong' }],
      ['witnessDigest', { witnessDigest: sha256Hex('tampered-regression-witness-digest') }],
    ]) {
      const badBinding = createSyntheticProposalScreenInput({
        priorRegressionOverrides: {
          'timing-basis-label': override,
        },
      });
      const rBadBind = evaluateProposalScreen(badBinding);
      assert.equal(rBadBind.passed, false, label);
      assert.equal(rBadBind.decision, 'withheld', label);
      assert.equal(rBadBind.resultDigest, null, label);
      assert.equal(rBadBind.holdout.scored, false, label);
      assert.equal(rBadBind.gates.priorRegressionsPassed, false, label);
      assert.ok(
        rBadBind.issues.some((i) => i.code === 'prior_regression_binding_mismatch' && i.proposalId === 'timing-basis-label'),
        label,
      );
      assert.equal(runCli(JSON.stringify(badBinding)).status, 1, label);
    }

    const badRegSnap = createSyntheticProposalScreenInput({
      priorRegressionOverrides: {
        'lesson-subject-matching': { candidateSnapshotDigest: sha256Hex('other-candidate-snapshot-for-reg') },
      },
    });
    const rBadSnap = evaluateProposalScreen(badRegSnap);
    assert.equal(rBadSnap.passed, false);
    assert.equal(rBadSnap.decision, 'withheld');
    assert.equal(rBadSnap.holdout.scored, false);
    assert.equal(rBadSnap.gates.priorRegressionsPassed, false);
    assert.ok(
      rBadSnap.issues.some(
        (i) => i.code === 'regression_candidate_binding_mismatch' && i.proposalId === 'lesson-subject-matching',
      ),
    );
    assert.equal(runCli(JSON.stringify(badRegSnap)).status, 1);

    // Commitment priorRegressionIds mismatch (with recomputed commitmentDigest + externalScope pin).
    const badCommitRegIds = createSyntheticProposalScreenInput({
      priorRegressionIds: ['timing-basis-label'],
    });
    const rBadCommitReg = evaluateProposalScreen(badCommitRegIds);
    assert.equal(rBadCommitReg.passed, false);
    assert.equal(rBadCommitReg.decision, 'withheld');
    assert.equal(rBadCommitReg.holdout.scored, false);
    assert.equal(rBadCommitReg.gates.inventoryReady, false);
    assert.ok(rBadCommitReg.issues.some((i) => i.code === 'commitment_prior_regression_set_mismatch'));
    assert.equal(runCli(JSON.stringify(badCommitRegIds)).status, 1);
  });

  test('R2-S2: target witness failures (passing baseline, wrong reason, pending, anchor reuse, crash, nonzero exit, duplicate assertion, empty targetAssertionIds) withhold without scoring', () => {
    const passingBase = createSyntheticProposalScreenInput({
      targetWitness: createSyntheticTargetWitness({
        baselineOverrides: {
          failureReason: null,
          passReason: 'guard-invariant-satisfied',
          assertions: [
            { id: 'a01', passed: true, reason: 'guard-invariant-satisfied' },
            { id: 'a02', passed: true, reason: 'guard-invariant-satisfied' },
          ],
        },
      }),
    });
    const rPassBase = evaluateProposalScreen(passingBase);
    assert.equal(rPassBase.passed, false);
    assert.equal(rPassBase.decision, 'withheld');
    assert.equal(rPassBase.holdout.scored, false);
    assert.ok(rPassBase.issues.some((i) => i.code === 'passing_baseline_target_witness'));
    assert.equal(runCli(JSON.stringify(passingBase)).status, 1);

    const wrongReason = createSyntheticProposalScreenInput({
      targetWitness: createSyntheticTargetWitness({
        baselineOverrides: {
          failureReason: 'unrelated-timeout-error',
          assertions: [
            { id: 'a01', passed: false, reason: 'unrelated-timeout-error' },
            { id: 'a02', passed: true, reason: 'guard-invariant-satisfied' },
          ],
        },
      }),
    });
    const rWrongReason = evaluateProposalScreen(wrongReason);
    assert.equal(rWrongReason.passed, false);
    assert.equal(rWrongReason.decision, 'withheld');
    assert.equal(rWrongReason.holdout.scored, false);
    assert.ok(rWrongReason.issues.some((i) => i.code === 'wrong_baseline_failure_reason'));
    assert.equal(runCli(JSON.stringify(wrongReason)).status, 1);

    const pendingWitness = createSyntheticProposalScreenInput({
      targetWitness: createSyntheticTargetWitness({
        candidateOverrides: { status: 'pending' },
      }),
    });
    const rPendWit = evaluateProposalScreen(pendingWitness);
    assert.equal(rPendWit.passed, false);
    assert.equal(rPendWit.decision, 'withheld');
    assert.equal(rPendWit.holdout.scored, false);
    assert.ok(rPendWit.issues.some((i) => i.code === 'pending_target_evidence'));
    assert.equal(runCli(JSON.stringify(pendingWitness)).status, 1);

    const reusedAnchor = createSyntheticProposalScreenInput({
      targetWitness: createSyntheticTargetWitness({
        witnessId: REFERENCE_INVENTORY_V1.entries[0].expectedWitnessId,
        witnessDigest: REFERENCE_INVENTORY_V1.entries[0].expectedWitnessDigest,
      }),
    });
    const rAnchor = evaluateProposalScreen(reusedAnchor);
    assert.equal(rAnchor.passed, false);
    assert.equal(rAnchor.decision, 'withheld');
    assert.equal(rAnchor.holdout.scored, false);
    assert.ok(rAnchor.issues.some((i) => i.code === 'reused_historical_anchor_witness'));
    assert.equal(runCli(JSON.stringify(reusedAnchor)).status, 1);

    const crashedTarget = createSyntheticProposalScreenInput({
      targetWitness: createSyntheticTargetWitness({
        candidateOverrides: { crashed: true },
      }),
    });
    const rCrash = evaluateProposalScreen(crashedTarget);
    assert.equal(rCrash.passed, false);
    assert.equal(rCrash.decision, 'withheld');
    assert.equal(rCrash.holdout.scored, false);
    assert.ok(rCrash.issues.some((i) => i.code === 'target_witness_crash' && i.slot === 'candidate'));
    assert.equal(runCli(JSON.stringify(crashedTarget)).status, 1);

    const nonzeroExit = createSyntheticProposalScreenInput({
      targetWitness: createSyntheticTargetWitness({
        baselineOverrides: { exitCode: 1 },
      }),
    });
    const rNonzero = evaluateProposalScreen(nonzeroExit);
    assert.equal(rNonzero.passed, false);
    assert.equal(rNonzero.decision, 'withheld');
    assert.equal(rNonzero.holdout.scored, false);
    assert.ok(rNonzero.issues.some((i) => i.code === 'target_witness_crash' && i.slot === 'baseline'));
    assert.equal(runCli(JSON.stringify(nonzeroExit)).status, 1);

    const dupAssert = createSyntheticProposalScreenInput({
      targetWitness: createSyntheticTargetWitness({
        candidateOverrides: {
          assertions: [
            { id: 'a01', passed: true, reason: 'guard-invariant-satisfied' },
            { id: 'a01', passed: true, reason: 'guard-invariant-satisfied' },
            { id: 'a02', passed: true, reason: 'guard-invariant-satisfied' },
          ],
        },
      }),
    });
    const rDupAssert = evaluateProposalScreen(dupAssert);
    assert.equal(rDupAssert.passed, false);
    assert.equal(rDupAssert.decision, 'withheld');
    assert.equal(rDupAssert.holdout.scored, false);
    assert.ok(rDupAssert.issues.some((i) => i.code === 'duplicate_target_assertion' && i.assertionId === 'a01'));
    assert.equal(runCli(JSON.stringify(dupAssert)).status, 1);

    const emptyTargets = createSyntheticProposalScreenInput({
      targetFailureOverrides: { targetAssertionIds: [] },
    });
    const rEmptyTargets = evaluateProposalScreen(emptyTargets);
    assert.equal(rEmptyTargets.passed, false);
    assert.equal(rEmptyTargets.decision, 'withheld');
    assert.equal(rEmptyTargets.holdout.scored, false);
    assert.ok(rEmptyTargets.issues.some((i) => i.code === 'invalid_target_assertion_contract'));
    assert.equal(runCli(JSON.stringify(emptyTargets)).status, 1);
  });

  test('R2-S2: reserved pool exposure (16B/17B row) and revealed pool/case/check/witness digest reuse reject without leaking truth', () => {
    const base = createSyntheticProposalScreenInput();
    const case16B = base.sealInput.cases.find((c) => c.pool === '16B');
    const leakedCandidate = [...base.candidate];
    leakedCandidate[0] = {
      id: case16B.id,
      checkDigest: sha256Hex(case16B.check),
      repeat: 1,
      budget: case16B.budget,
      steps: 10,
      alert: true,
    };
    const with16B = createSyntheticProposalScreenInput({ candidate: leakedCandidate });
    const r16B = evaluateProposalScreen(with16B);
    assert.equal(r16B.passed, false);
    assert.equal(r16B.decision, 'withheld');
    assert.equal(r16B.gates.poolIsolated, false);
    assert.deepEqual(r16B.holdout.exposedReservedPools, ['16B']);
    assert.ok(r16B.issues.some((i) => i.code === 'reserved_pool_exposure' && i.pool === '16B'));
    assert.ok(r16B.issues.some((i) => i.code === 'out_of_pool_case' && i.pool === '16B'));
    assert.equal(r16B.holdout.scored, false);
    assert.equal(runCli(JSON.stringify(with16B)).status, 1);

    const reusedPool = createSyntheticProposalScreenInput({
      externalScopeOverrides: { revealedPools: ['16B', '13B'] },
    });
    const rReusedPool = evaluateProposalScreen(reusedPool);
    assert.equal(rReusedPool.passed, false);
    assert.equal(rReusedPool.decision, 'withheld');
    assert.equal(rReusedPool.holdout.scored, false);
    assert.equal(rReusedPool.gates.unseenEvidenceVerified, false);
    assert.ok(rReusedPool.issues.some((i) => i.code === 'reused_revealed_pool'));
    assert.equal(runCli(JSON.stringify(reusedPool)).status, 1);

    const reusedPoolDigest = createSyntheticProposalScreenInput({
      externalScopeOverrides: { revealedPoolDigests: [base.commitment.poolDigest] },
    });
    const rReusedPoolDig = evaluateProposalScreen(reusedPoolDigest);
    assert.equal(rReusedPoolDig.passed, false);
    assert.equal(rReusedPoolDig.decision, 'withheld');
    assert.equal(rReusedPoolDig.holdout.scored, false);
    assert.equal(rReusedPoolDig.gates.unseenEvidenceVerified, false);
    assert.ok(rReusedPoolDig.issues.some((i) => i.code === 'reused_revealed_pool'));
    assert.equal(runCli(JSON.stringify(reusedPoolDigest)).status, 1);

    const reusedCase = createSyntheticProposalScreenInput({
      externalScopeOverrides: { revealedCaseIds: ['syn-13B-case-01'] },
    });
    const rReusedCase = evaluateProposalScreen(reusedCase);
    assert.equal(rReusedCase.passed, false);
    assert.equal(rReusedCase.decision, 'withheld');
    assert.equal(rReusedCase.holdout.scored, false);
    assert.ok(rReusedCase.issues.some((i) => i.code === 'reused_revealed_case' && i.caseId === 'syn-13B-case-01'));
    assert.equal(runCli(JSON.stringify(reusedCase)).status, 1);

    const case13B = base.sealInput.cases.find((c) => c.id === 'syn-13B-case-01');
    const reusedCheck = createSyntheticProposalScreenInput({
      externalScopeOverrides: { revealedCheckDigests: [sha256Hex(case13B.check)] },
    });
    const rReusedCheck = evaluateProposalScreen(reusedCheck);
    assert.equal(rReusedCheck.passed, false);
    assert.equal(rReusedCheck.decision, 'withheld');
    assert.equal(rReusedCheck.holdout.scored, false);
    assert.equal(rReusedCheck.gates.unseenEvidenceVerified, false);
    assert.ok(rReusedCheck.issues.some((i) => i.code === 'reused_revealed_case' && i.caseId === 'syn-13B-case-01'));
    assert.equal(runCli(JSON.stringify(reusedCheck)).status, 1);

    const reusedWitness = createSyntheticProposalScreenInput({
      externalScopeOverrides: { revealedWitnessDigests: [base.commitment.targetFailure.witnessDigest] },
    });
    const rReusedWit = evaluateProposalScreen(reusedWitness);
    assert.equal(rReusedWit.passed, false);
    assert.equal(rReusedWit.decision, 'withheld');
    assert.equal(rReusedWit.holdout.scored, false);
    assert.equal(rReusedWit.gates.unseenEvidenceVerified, false);
    assert.ok(rReusedWit.issues.some((i) => i.code === 'reused_revealed_witness'));
    assert.equal(runCli(JSON.stringify(reusedWitness)).status, 1);
  });

  test('R2-S2: scope mode/pool/binding, predating inventory, unauthorized scope, stale dates/epochs, tampered commitment, and swapped manifest digest reject', () => {
    const badMode = createSyntheticProposalScreenInput({
      externalScopeOverrides: { mode: 'live-provider-trial' },
    });
    const rBadMode = evaluateProposalScreen(badMode);
    assert.equal(rBadMode.passed, false);
    assert.equal(rBadMode.decision, 'withheld');
    assert.equal(rBadMode.holdout.scored, false);
    assert.equal(rBadMode.gates.scopeAuthorized, false);
    assert.ok(rBadMode.issues.some((i) => i.code === 'unsupported_scope_mode'));
    assert.equal(runCli(JSON.stringify(badMode)).status, 1);

    const badAllowedPool = createSyntheticProposalScreenInput({
      externalScopeOverrides: { allowedPool: '16B' },
    });
    const rBadPool = evaluateProposalScreen(badAllowedPool);
    assert.equal(rBadPool.passed, false);
    assert.equal(rBadPool.decision, 'withheld');
    assert.equal(rBadPool.holdout.scored, false);
    assert.equal(rBadPool.gates.scopeAuthorized, false);
    assert.ok(rBadPool.issues.some((i) => i.code === 'disallowed_scope_pool'));
    assert.equal(runCli(JSON.stringify(badAllowedPool)).status, 1);

    const badScopeBinding = createSyntheticProposalScreenInput({
      externalScopeOverrides: { scopeRef: 'different-scope-ref' },
    });
    const rScopeBind = evaluateProposalScreen(badScopeBinding);
    assert.equal(rScopeBind.passed, false);
    assert.equal(rScopeBind.decision, 'withheld');
    assert.equal(rScopeBind.holdout.scored, false);
    assert.equal(rScopeBind.gates.scopeAuthorized, false);
    assert.ok(rScopeBind.issues.some((i) => i.code === 'scope_binding_mismatch'));
    assert.equal(runCli(JSON.stringify(badScopeBinding)).status, 1);

    // Isolated commitment_predates_inventory (authorizedOn === frozenOn < invReport.inventory.approvedOn).
    const predatesInv = createSyntheticProposalScreenInput({
      scopeAuthorizedOn: '2026-12-15',
      frozenOn: '2026-12-15',
      evaluatedOn: '2026-12-16',
    });
    const rPredates = evaluateProposalScreen(predatesInv, withPinnedScope(predatesInv));
    assert.equal(rPredates.passed, false);
    assert.equal(rPredates.decision, 'withheld');
    assert.equal(rPredates.holdout.scored, false);
    assert.equal(rPredates.gates.scopeAuthorized, false);
    assert.deepEqual(
      rPredates.issues.map((i) => i.code),
      ['commitment_predates_inventory'],
    );
    assert.equal(runCli(JSON.stringify(predatesInv)).status, 1);

    const unauth = createSyntheticProposalScreenInput({
      externalScopeOverrides: { authorized: false },
    });
    const rUnauth = evaluateProposalScreen(unauth);
    assert.equal(rUnauth.passed, false);
    assert.equal(rUnauth.decision, 'withheld');
    assert.equal(rUnauth.holdout.scored, false);
    assert.ok(rUnauth.issues.some((i) => i.code === 'scope_not_authorized'));
    assert.equal(runCli(JSON.stringify(unauth)).status, 1);

    const staleEpoch = createSyntheticProposalScreenInput({
      epoch: 1,
      externalScopeOverrides: { minEpoch: 2 },
    });
    const rStaleEpoch = evaluateProposalScreen(staleEpoch);
    assert.equal(rStaleEpoch.passed, false);
    assert.equal(rStaleEpoch.decision, 'withheld');
    assert.equal(rStaleEpoch.holdout.scored, false);
    assert.ok(rStaleEpoch.issues.some((i) => i.code === 'stale_commitment_epoch'));
    assert.equal(runCli(JSON.stringify(staleEpoch)).status, 1);

    const staleCandEpoch = createSyntheticProposalScreenInput({ candidateEpoch: 2 });
    const rStaleCandEpoch = evaluateProposalScreen(staleCandEpoch);
    assert.equal(rStaleCandEpoch.passed, false);
    assert.equal(rStaleCandEpoch.decision, 'withheld');
    assert.equal(rStaleCandEpoch.holdout.scored, false);
    assert.ok(rStaleCandEpoch.issues.some((i) => i.code === 'stale_candidate_epoch'));
    assert.equal(runCli(JSON.stringify(staleCandEpoch)).status, 1);

    const staleDate = createSyntheticProposalScreenInput({
      frozenOn: '2026-12-16',
      evaluatedOn: '2026-12-15',
    });
    const rStaleDate = evaluateProposalScreen(staleDate);
    assert.equal(rStaleDate.passed, false);
    assert.equal(rStaleDate.decision, 'withheld');
    assert.equal(rStaleDate.holdout.scored, false);
    assert.ok(rStaleDate.issues.some((i) => i.code === 'stale_candidate_date'));
    assert.equal(runCli(JSON.stringify(staleDate)).status, 1);

    const tamperedCommitment = createSyntheticProposalScreenInput({
      commitmentDigest: sha256Hex('tampered-commitment-digest'),
    });
    const rTampered = evaluateProposalScreen(tamperedCommitment);
    assert.equal(rTampered.passed, false);
    assert.equal(rTampered.decision, 'withheld');
    assert.equal(rTampered.holdout.scored, false);
    assert.ok(rTampered.issues.some((i) => i.code === 'commitment_digest_mismatch'));
    assert.equal(runCli(JSON.stringify(tamperedCommitment)).status, 1);

    // Rebinding check: passing swapped/projected 16A manifestDigest must be rejected!
    const swapAttempt = createSyntheticProposalScreenInput();
    const swappedSealInput = {
      ...swapAttempt.sealInput,
      cases: swapAttempt.sealInput.cases.map((c) => ({
        ...c,
        pool: c.pool === '13B' ? '16B' : c.pool === '16B' ? '13B' : c.pool,
      })),
    };
    const swappedReceipt = evaluateSeal(swappedSealInput);
    const rebindInput = createSyntheticProposalScreenInput({
      sealInput: swapAttempt.sealInput,
      manifestDigest: swappedReceipt.manifestDigest,
    });
    const rRebind = evaluateProposalScreen(rebindInput);
    assert.equal(rRebind.passed, false);
    assert.equal(rRebind.decision, 'withheld');
    assert.equal(rRebind.holdout.scored, false);
    assert.ok(rRebind.issues.some((i) => i.code === 'manifest_digest_mismatch'));
    assert.equal(runCli(JSON.stringify(rebindInput)).status, 1);
  });

  test('R2-S2: pending holdout effort (steps unknown or null) withholds with exit 1 without scoring 13B', () => {
    for (const badSteps of ['unknown', null]) {
      const pendCand = createSyntheticProposalScreenInput();
      pendCand.candidate[0].steps = badSteps;
      const rCand = evaluateProposalScreen(pendCand);
      assert.equal(rCand.status, 'withheld');
      assert.equal(rCand.passed, false);
      assert.equal(rCand.decision, 'withheld');
      assert.equal(rCand.holdout.scored, false);
      assert.equal(rCand.holdout.identities, null);
      assert.ok(
        rCand.issues.some(
          (i) => i.code === 'pending_holdout_evidence' && i.arm === 'candidate' && i.caseId === pendCand.candidate[0].id,
        ),
      );
      const cli = runCli(JSON.stringify(pendCand));
      assert.equal(cli.status, 1);
      assert.equal(cli.stderr, '');
      assert.deepEqual(JSON.parse(cli.stdout), rCand);
    }

    const pendBase = createSyntheticProposalScreenInput();
    pendBase.baseline[0].steps = 'unknown';
    const rBase = evaluateProposalScreen(pendBase);
    assert.equal(rBase.passed, false);
    assert.equal(rBase.decision, 'withheld');
    assert.equal(rBase.holdout.scored, false);
    assert.ok(
      rBase.issues.some(
        (i) => i.code === 'pending_holdout_evidence' && i.arm === 'baseline' && i.caseId === pendBase.baseline[0].id,
      ),
    );
    assert.equal(runCli(JSON.stringify(pendBase)).status, 1);
  });

  test('R2-S2: effort deviation >10% and repeat instability on 13B holdout reject via 16B scorer', () => {
    const highEffort = createSyntheticProposalScreenInput({
      candidateStepsFn: (c, steps, repeat) => (repeat === 1 ? Math.min(c.budget, steps + 2) : steps),
    });
    const rEff = evaluateProposalScreen(highEffort);
    assert.equal(rEff.passed, false);
    assert.equal(rEff.decision, 'reject-advancement');
    assert.ok(rEff.issues.some((i) => i.code === 'effort_deviation_exceeded'));

    const unstable = createSyntheticProposalScreenInput({
      baselineAlertFn: (c, fault) => fault && c.id !== 'syn-13B-case-01',
      candidateAlertFn: (c, fault, repeat) => (c.id === 'syn-13B-case-01' ? repeat === 1 : fault),
    });
    const rUnst = evaluateProposalScreen(unstable, withPinnedScope(unstable));
    assert.equal(rUnst.passed, false);
    assert.equal(rUnst.decision, 'reject-advancement');
    assert.ok(rUnst.issues.some((i) => i.code === 'repeat_instability' && i.caseId === 'syn-13B-case-01'));
    assert.equal(runCli(JSON.stringify(unstable)).status, 1);
  });

  test('CLI internal exception: withholds with exit 1 and minimal JSON report without leaking details', () => {
    const malformed = runCli('{');
    assert.equal(malformed.status, 2);
    assert.equal(malformed.stdout, '');
    assert.equal(malformed.stderr, 'Invalid proposal screen input.\n');

    const runInjectedCrash = (setupCode, stdinText = '') => {
      try {
        const stdout = execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            [
              "import { pathToFileURL } from 'node:url';",
              setupCode,
              'await import(pathToFileURL(process.argv[1]).href);',
            ].join('\n'),
            CLI_PATH,
          ],
          { cwd: REPO_ROOT, input: stdinText, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
        );
        return { status: 0, stdout, stderr: '' };
      } catch (err) {
        return {
          status: err.status ?? 1,
          stdout: Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : (err.stdout ?? ''),
          stderr: Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : (err.stderr ?? ''),
        };
      }
    };

    const crashCases = [
      {
        label: 'stdin read crash',
        res: runInjectedCrash(
          "process.stdin[Symbol.asyncIterator] = () => { throw new Error('SCREEN_STDIN_BOOM_SENTINEL'); };",
        ),
        sentinel: 'SCREEN_STDIN_BOOM_SENTINEL',
      },
      {
        label: 'evaluator crash on valid JSON',
        res: runInjectedCrash(
          "Date.prototype.getUTCFullYear = () => { throw new Error('SCREEN_EVAL_BOOM_SENTINEL'); };",
          JSON.stringify(createSyntheticProposalScreenInput()),
        ),
        sentinel: 'SCREEN_EVAL_BOOM_SENTINEL',
      },
    ];

    for (const { label, res, sentinel } of crashCases) {
      assert.equal(res.status, 1, `${label}: expected exit 1`);
      assert.equal(res.stderr, 'Internal proposal screen evaluation error.\n', `${label}: distinct stderr`);
      assert.notEqual(res.stderr, malformed.stderr);
      assert.equal(res.stdout.includes(sentinel), false, `${label}: stdout must not leak error details`);
      assert.equal(res.stderr.includes(sentinel), false, `${label}: stderr must not leak error details`);
      assert.equal(res.stdout.trim().split('\n').length, 1, `${label}: one JSON line on stdout`);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.version, SCREEN_VERSION);
      assert.equal(parsed.policy, SCREEN_POLICY_ID);
      assert.equal(parsed.status, 'withheld');
      assert.equal(parsed.passed, false);
      assert.equal(parsed.decision, 'withheld');
      assert.equal(parsed.advisoryProposal, false);
      assert.equal(parsed.adoptionAuthorized, false);
      assert.deepEqual(parsed.issues, [{ code: 'internal_evaluation_error' }]);
    }
  });

  test('CLI strict guard: rejects duplicate keys, prototype keys, missing/unknown fields, BOM, extra args with exit 2', () => {
    const dupJson = `{"version":1,"status":"withheld","status":"withheld","receiptDigest":"${sha256Hex('x')}"}`;
    assert.throws(() => evaluateProposalScreenJson(dupJson), InvalidScreenInputError);
    assert.equal(runCli(dupJson).status, 2);
    assert.equal(runCli(dupJson).stdout, '');

    const protoJson = `{"version":1,"status":"withheld","receiptDigest":"${sha256Hex('x')}","__proto__":{}}`;
    assert.throws(() => evaluateProposalScreenJson(protoJson), InvalidScreenInputError);
    assert.equal(runCli(protoJson).status, 2);

    const unknownField = `{"version":1,"status":"withheld","receiptDigest":"${sha256Hex('x')}","extra":true}`;
    assert.throws(() => evaluateProposalScreenJson(unknownField), InvalidScreenInputError);

    const missingField = `{"version":1,"status":"withheld"}`;
    assert.throws(() => evaluateProposalScreenJson(missingField), InvalidScreenInputError);

    const validWithheld = JSON.stringify({
      version: 1,
      status: 'withheld',
      receiptDigest: sha256Hex('x'),
    });
    const extraArgRes = runCli(validWithheld, ['--extra']);
    assert.equal(extraArgRes.status, 2);
    assert.equal(extraArgRes.stdout, '');

    const bomRes = runCli(`\ufeff${validWithheld}`);
    assert.equal(bomRes.status, 2);
    assert.equal(bomRes.stdout, '');

    const badJsonRes = runCli('{bad');
    assert.equal(badJsonRes.status, 2);
    assert.equal(badJsonRes.stdout, '');

    const floatVersion = `{"version":1.0,"status":"withheld","receiptDigest":"${sha256Hex('x')}"}`;
    assert.throws(() => evaluateProposalScreenJson(floatVersion), InvalidScreenInputError);
    assert.equal(runCli(floatVersion).status, 2);
  });

  test('R2-S2: unsafe 16A seal, 17B reserved pool exposure, holdout overlap, and witness invariant regression reject', () => {
    const unsafeSeal = createSyntheticSealInput();
    unsafeSeal.splitApproved = false;
    const withUnsafeSeal = createSyntheticProposalScreenInput({ sealInput: unsafeSeal });
    const rUnsafe = evaluateProposalScreen(withUnsafeSeal);
    assert.equal(rUnsafe.passed, false);
    assert.equal(rUnsafe.gates.sealVerified, false);
    assert.equal(rUnsafe.holdout.scored, false);
    assert.ok(rUnsafe.issues.some((i) => i.code === 'unsafe_seal'));
    assertNoSensitiveLeak(rUnsafe, withUnsafeSeal);

    const base = createSyntheticProposalScreenInput();
    const case17B = base.sealInput.cases.find((c) => c.pool === '17B');
    const leaked17B = [...base.candidate];
    leaked17B[0] = {
      id: leaked17B[0].id,
      checkDigest: sha256Hex(case17B.check),
      repeat: 1,
      budget: leaked17B[0].budget,
      steps: 10,
      alert: true,
    };
    const r17B = evaluateProposalScreen(createSyntheticProposalScreenInput({ candidate: leaked17B }));
    assert.equal(r17B.passed, false);
    assert.equal(r17B.gates.poolIsolated, false);
    assert.deepEqual(r17B.holdout.exposedReservedPools, ['17B']);
    assert.ok(r17B.issues.some((i) => i.code === 'reserved_pool_exposure' && i.pool === '17B'));
    assert.equal(r17B.holdout.scored, false);

    const overlapWitness = createSyntheticProposalScreenInput({
      targetWitness: createSyntheticTargetWitness({ caseId: 'syn-13B-case-01' }),
    });
    const rOverlap = evaluateProposalScreen(overlapWitness);
    assert.equal(rOverlap.passed, false);
    assert.equal(rOverlap.gates.targetWitnessRepaired, false);
    assert.equal(rOverlap.gates.unseenEvidenceVerified, false);
    assert.ok(rOverlap.issues.some((i) => i.code === 'target_witness_overlaps_holdout_pool'));

    const invRegress = createSyntheticProposalScreenInput({
      targetWitness: createSyntheticTargetWitness({
        candidateOverrides: {
          assertions: [
            { id: 'a01', passed: true, reason: 'guard-invariant-satisfied' },
            { id: 'a02', passed: false, reason: 'invariant-broken' },
          ],
        },
      }),
    });
    const rInvReg = evaluateProposalScreen(invRegress);
    assert.equal(rInvReg.passed, false);
    assert.equal(rInvReg.decision, 'reject-advancement');
    assert.equal(rInvReg.advisoryProposalDigest, null);
    assert.match(rInvReg.resultDigest, /^[a-f0-9]{64}$/);
    assert.equal(rInvReg.holdout.scored, false);
    assert.equal(rInvReg.gates.targetWitnessRepaired, false);
    assert.ok(rInvReg.issues.some((i) => i.code === 'target_invariant_regression' && i.assertionId === 'a02'));
    assert.equal(runCli(JSON.stringify(invRegress)).status, 1);
  });

  test('R2-S2: resultDigest binds scored/rejected outcomes to recomputed fields, is permutation-invariant, and detects key changes', () => {
    // Repro F2: two critical-loss runs differing by one other candidate alert produce distinct resultDigests.
    const critLossA = createSyntheticProposalScreenInput({
      baselineAlertFn: (c, fault) => fault && c.id !== 'syn-13B-case-01' && c.id !== 'syn-13B-case-03',
      candidateAlertFn: (c, fault) => fault && c.id !== 'syn-13B-case-05',
    });
    const critLossB = createSyntheticProposalScreenInput({
      baselineAlertFn: (c, fault) => fault && c.id !== 'syn-13B-case-01' && c.id !== 'syn-13B-case-03',
      candidateAlertFn: (c, fault) => (fault && c.id !== 'syn-13B-case-05') || c.id === 'syn-13B-case-02',
    });
    const rA = evaluateProposalScreen(critLossA, withPinnedScope(critLossA));
    const rB = evaluateProposalScreen(critLossB, withPinnedScope(critLossB));
    assert.equal(rA.decision, 'reject-advancement');
    assert.equal(rB.decision, 'reject-advancement');
    assert.equal(rA.holdout.scored, true);
    assert.equal(rB.holdout.scored, true);
    assert.equal(rA.frozenInputDigest, rB.frozenInputDigest);
    assert.match(rA.resultDigest, /^[a-f0-9]{64}$/);
    assert.match(rB.resultDigest, /^[a-f0-9]{64}$/);
    assert.notEqual(rA.resultDigest, rB.resultDigest);

    // Changing candidate steps alone (within budget) changes resultDigest on scored path.
    const passBase = createSyntheticProposalScreenInput();
    const passFewerSteps = createSyntheticProposalScreenInput({
      candidateStepsFn: (_c, steps) => Math.max(1, steps - 1),
    });
    const rPassA = evaluateProposalScreen(passBase);
    const rPassB = evaluateProposalScreen(passFewerSteps);
    assert.equal(rPassA.decision, 'propose-advisory');
    assert.equal(rPassB.decision, 'propose-advisory');
    assert.notEqual(rPassA.resultDigest, rPassB.resultDigest);

    // Permutation invariance on scored rejection (reverse all arrays).
    const critLossRev = createSyntheticProposalScreenInput({
      baselineAlertFn: (c, fault) => fault && c.id !== 'syn-13B-case-01' && c.id !== 'syn-13B-case-03',
      candidateAlertFn: (c, fault) => fault && c.id !== 'syn-13B-case-05',
    });
    critLossRev.inventoryInput.inventory.entries.reverse();
    critLossRev.inventoryInput.receipts.reverse();
    critLossRev.sealInput.cases.reverse();
    critLossRev.sealInput.truth.reverse();
    critLossRev.sealInput.labels.reverse();
    critLossRev.baseline.reverse();
    critLossRev.candidate.reverse();
    critLossRev.commitment.priorRegressionIds.reverse();
    critLossRev.commitment.holdoutCases.reverse();
    critLossRev.candidateRun.priorRegressions.reverse();
    critLossRev.candidateRun.targetWitness.baseline.assertions.reverse();
    critLossRev.candidateRun.targetWitness.candidate.assertions.reverse();
    const rARev = evaluateProposalScreen(critLossRev, withPinnedScope(critLossRev));
    assert.equal(rARev.resultDigest, rA.resultDigest);
    assert.equal(JSON.stringify(rARev), JSON.stringify(rA));

    // Permutation invariance on pre-holdout measured rejection (prior regression loss, reversed arrays).
    const preHoldoutOrig = createSyntheticProposalScreenInput({
      priorRegressionOverrides: {
        'timing-basis-label': {
          probe: {
            status: 'expected-failure',
            reason: 'reproduced-expected-regression',
            exitCode: 0,
            observed: createTimingObserved('attempt_slot_span_ms'),
          },
        },
      },
    });
    const preHoldoutRev = createSyntheticProposalScreenInput({
      priorRegressionOverrides: {
        'timing-basis-label': {
          probe: {
            status: 'expected-failure',
            reason: 'reproduced-expected-regression',
            exitCode: 0,
            observed: createTimingObserved('attempt_slot_span_ms'),
          },
        },
      },
    });
    preHoldoutRev.inventoryInput.inventory.entries.reverse();
    preHoldoutRev.inventoryInput.receipts.reverse();
    preHoldoutRev.candidateRun.priorRegressions.reverse();
    preHoldoutRev.candidateRun.targetWitness.baseline.assertions.reverse();
    preHoldoutRev.candidateRun.targetWitness.candidate.assertions.reverse();
    const rPreOrig = evaluateProposalScreen(preHoldoutOrig);
    const rPreRev = evaluateProposalScreen(preHoldoutRev);
    assert.equal(rPreOrig.decision, 'reject-advancement');
    assert.equal(rPreOrig.holdout.scored, false);
    assert.match(rPreOrig.resultDigest, /^[a-f0-9]{64}$/);
    assert.equal(rPreRev.resultDigest, rPreOrig.resultDigest);
    assert.equal(JSON.stringify(rPreRev), JSON.stringify(rPreOrig));

    // frozenInputDigest binds actual recomputed digests (mutating commitment without updating commitmentDigest changes frozenInputDigest).
    const mutatedCommitNoHeader = createSyntheticProposalScreenInput();
    mutatedCommitNoHeader.commitment.proposalId = 'syn-mutated-without-rehash';
    const rMutCommit = evaluateProposalScreen(mutatedCommitNoHeader);
    assert.equal(rMutCommit.decision, 'withheld');
    assert.equal(rMutCommit.resultDigest, null);
    assert.notEqual(rMutCommit.frozenInputDigest, rPassA.frozenInputDigest);

    // Mutating inventoryInput without updating expectedInventoryDigest changes frozenInputDigest.
    const mutatedInvNoHeader = createSyntheticProposalScreenInput();
    mutatedInvNoHeader.inventoryInput.inventory.entries[2].priorScopeDecision.decisionRef =
      'scope-2026-12-16-declined-alt';
    const rMutInv = evaluateProposalScreen(mutatedInvNoHeader);
    assert.equal(rMutInv.decision, 'withheld');
    assert.equal(rMutInv.resultDigest, null);
    assert.notEqual(rMutInv.frozenInputDigest, rPassA.frozenInputDigest);
  });

  test('R2-S2: over-budget candidate steps reject advancement via steps_exceed_budget (exit 1, not malformed exit 2)', () => {
    const overBudget = createSyntheticProposalScreenInput();
    overBudget.candidate[0].steps = overBudget.candidate[0].budget + 1;
    const report = evaluateProposalScreen(overBudget);
    assert.equal(report.status, 'withheld');
    assert.equal(report.passed, false);
    assert.equal(report.decision, 'reject-advancement');
    assert.equal(report.advisoryProposal, false);
    assert.equal(report.advisoryProposalDigest, null);
    assert.match(report.resultDigest, /^[a-f0-9]{64}$/);
    assert.equal(report.holdout.scored, true);
    assert.equal(report.gates.holdoutPassed, false);
    assert.ok(
      report.issues.some(
        (i) =>
          i.code === 'steps_exceed_budget' &&
          i.arm === 'candidate' &&
          i.caseId === overBudget.candidate[0].id &&
          i.steps === overBudget.candidate[0].budget + 1,
      ),
    );
    const cli = runCli(JSON.stringify(overBudget));
    assert.equal(cli.status, 1);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), report);
  });

  test('R2-S2: stale commitment date, disallowed commitment.pool with recomputed digest, case-variant reserved pool IDs, and unsealed/malformed 16A shapes', () => {
    // Isolated stale_commitment_date (frozenOn < authorizedOn, with frozenOn >= approvedOn and scopeAuthorizedOn === authorizedOn).
    const staleCommitDate = createSyntheticProposalScreenInput({
      scopeAuthorizedOn: '2026-12-17',
      frozenOn: '2026-12-16',
      evaluatedOn: '2026-12-17',
    });
    const rStaleCommitDate = evaluateProposalScreen(staleCommitDate, withPinnedScope(staleCommitDate));
    assert.equal(rStaleCommitDate.passed, false);
    assert.equal(rStaleCommitDate.decision, 'withheld');
    assert.equal(rStaleCommitDate.resultDigest, null);
    assert.equal(rStaleCommitDate.holdout.scored, false);
    assert.equal(rStaleCommitDate.gates.scopeAuthorized, false);
    assert.deepEqual(
      rStaleCommitDate.issues.map((i) => i.code),
      ['stale_commitment_date'],
    );
    assert.equal(runCli(JSON.stringify(staleCommitDate)).status, 1);

    // commitment.pool !== '13B' with recomputed commitmentDigest and pinned externalScope.commitmentDigest.
    const wrongCommitPool = createSyntheticProposalScreenInput({ pool: '16B' });
    const rWrongCommitPool = evaluateProposalScreen(wrongCommitPool, withPinnedScope(wrongCommitPool));
    assert.equal(rWrongCommitPool.passed, false);
    assert.equal(rWrongCommitPool.decision, 'withheld');
    assert.equal(rWrongCommitPool.resultDigest, null);
    assert.equal(rWrongCommitPool.holdout.scored, false);
    assert.equal(rWrongCommitPool.gates.scopeAuthorized, false);
    assert.deepEqual(rWrongCommitPool.issues, [{ code: 'disallowed_scope_pool', pool: '16B' }]);
    assert.equal(runCli(JSON.stringify(wrongCommitPool)).status, 1);

    // Case-variant reserved pool ID (SYN-16B-CASE-01 and SYN-17B-CASE-01) with fabricated digest MUST withhold without scoring.
    for (const [pool, upperId] of [
      ['16B', 'SYN-16B-CASE-01'],
      ['17B', 'SYN-17B-CASE-01'],
    ]) {
      const base = createSyntheticProposalScreenInput();
      const cand = [...base.candidate];
      cand[0] = {
        ...cand[0],
        id: upperId,
        checkDigest: sha256Hex(`fabricated-digest-for-${upperId}`),
      };
      const withVariant = createSyntheticProposalScreenInput({ candidate: cand });
      const rVar = evaluateProposalScreen(withVariant);
      assert.equal(rVar.passed, false, upperId);
      assert.equal(rVar.decision, 'withheld', upperId);
      assert.equal(rVar.resultDigest, null, upperId);
      assert.equal(rVar.holdout.scored, false, upperId);
      assert.equal(rVar.gates.poolIsolated, false, upperId);
      assert.deepEqual(rVar.holdout.exposedReservedPools, [pool], upperId);
      assert.ok(rVar.issues.some((i) => i.code === 'reserved_pool_exposure' && i.pool === pool), upperId);
      assert.ok(rVar.issues.some((i) => i.code === 'out_of_pool_case' && i.caseId === upperId && i.pool === pool), upperId);
      assert.equal(runCli(JSON.stringify(withVariant)).status, 1, upperId);
    }

    // Well-formed unsealed 16A input with empty labels and audit.reports returns structured withheld (exit 1, no internal error).
    const emptyAuditSeal = createSyntheticSealInput();
    emptyAuditSeal.labels = [];
    emptyAuditSeal.audit.reports = [];
    const withEmptyAudit = createSyntheticProposalScreenInput({ sealInput: emptyAuditSeal });
    const rEmptyAudit = evaluateProposalScreen(withEmptyAudit);
    assert.equal(rEmptyAudit.passed, false);
    assert.equal(rEmptyAudit.decision, 'withheld');
    assert.equal(rEmptyAudit.resultDigest, null);
    assert.equal(rEmptyAudit.holdout.scored, false);
    assert.equal(rEmptyAudit.gates.sealVerified, false);
    assert.ok(rEmptyAudit.issues.some((i) => i.code === 'unsafe_seal'));
    assert.equal(rEmptyAudit.issues.some((i) => i.code === 'internal_evaluation_error'), false);
    const cliEmptyAudit = runCli(JSON.stringify(withEmptyAudit));
    assert.equal(cliEmptyAudit.status, 1);
    assert.equal(cliEmptyAudit.stderr, '');
    assert.deepEqual(JSON.parse(cliEmptyAudit.stdout), rEmptyAudit);

    // Malformed sealInput missing roles or audit throws InvalidScreenInputError (exit 2, empty stdout, no internal error).
    for (const missingField of ['roles', 'audit']) {
      const badSeal = createSyntheticProposalScreenInput();
      delete badSeal.sealInput[missingField];
      assert.throws(() => evaluateProposalScreen(badSeal), InvalidScreenInputError, missingField);
      const cliBad = runCli(JSON.stringify(badSeal));
      assert.equal(cliBad.status, 2, missingField);
      assert.equal(cliBad.stdout, '', missingField);
    }
  });

  test('R2-S2: duplicate/missing 13B observations on either arm withhold without scoring (even when paired with measured negatives) and 13A passing-original-probe rejects', () => {
    const base = createSyntheticProposalScreenInput();

    // Candidate duplicate observation must withhold before scoring (no identities, no summary, no resultDigest).
    const withDupCand = createSyntheticProposalScreenInput({
      candidate: [...base.candidate, { ...base.candidate[0] }],
    });
    const rDup = evaluateProposalScreen(withDupCand);
    assert.equal(rDup.status, 'withheld');
    assert.equal(rDup.passed, false);
    assert.equal(rDup.decision, 'withheld');
    assert.equal(rDup.advisoryProposal, false);
    assert.equal(rDup.advisoryProposalDigest, null);
    assert.equal(rDup.resultDigest, null);
    assert.equal(rDup.holdout.scored, false);
    assert.equal(rDup.holdout.summary, null);
    assert.equal(rDup.holdout.identities, null);
    assert.equal(rDup.holdout.repeats, null);
    assert.equal(rDup.holdout.observationsDigest, null);
    assert.ok(
      rDup.issues.some(
        (i) =>
          i.code === 'duplicate_observation' &&
          i.arm === 'candidate' &&
          i.caseId === base.candidate[0].id &&
          i.repeat === base.candidate[0].repeat &&
          i.count === 2,
      ),
    );
    const cliDup = runCli(JSON.stringify(withDupCand));
    assert.equal(cliDup.status, 1);
    assert.deepEqual(JSON.parse(cliDup.stdout), rDup);

    // Candidate missing observation (candidate.slice(1) / shift()) must withhold before scoring.
    const withMissCand = createSyntheticProposalScreenInput({
      candidate: base.candidate.slice(1),
    });
    const rMiss = evaluateProposalScreen(withMissCand);
    assert.equal(rMiss.status, 'withheld');
    assert.equal(rMiss.passed, false);
    assert.equal(rMiss.decision, 'withheld');
    assert.equal(rMiss.advisoryProposal, false);
    assert.equal(rMiss.advisoryProposalDigest, null);
    assert.equal(rMiss.resultDigest, null);
    assert.equal(rMiss.holdout.scored, false);
    assert.equal(rMiss.holdout.summary, null);
    assert.equal(rMiss.holdout.identities, null);
    assert.equal(rMiss.holdout.repeats, null);
    assert.equal(rMiss.holdout.observationsDigest, null);
    assert.ok(
      rMiss.issues.some(
        (i) =>
          i.code === 'orphan_observation' &&
          i.arm === 'baseline' &&
          i.missingArm === 'candidate' &&
          i.caseId === base.candidate[0].id &&
          i.repeat === base.candidate[0].repeat,
      ),
    );
    const cliMiss = runCli(JSON.stringify(withMissCand));
    assert.equal(cliMiss.status, 1);
    assert.deepEqual(JSON.parse(cliMiss.stdout), rMiss);

    // Baseline arm missing/duplicate (with re-pinned baselineDigest + externalScope) must also withhold before scoring.
    const rebindBaseline = (input) => {
      input.commitment.baselineDigest = baselineDigest(input.baseline);
      input.commitmentDigest = screenCommitmentDigest(input.commitment);
      input.externalScope.baselineDigest = input.commitment.baselineDigest;
      input.externalScope.commitmentDigest = input.commitmentDigest;
      return input;
    };

    const withMissBase = rebindBaseline(createSyntheticProposalScreenInput({ baseline: base.baseline.slice(1) }));
    const rMissBase = evaluateProposalScreen(withMissBase, withPinnedScope(withMissBase));
    assert.equal(rMissBase.status, 'withheld');
    assert.equal(rMissBase.passed, false);
    assert.equal(rMissBase.decision, 'withheld');
    assert.equal(rMissBase.resultDigest, null);
    assert.equal(rMissBase.holdout.scored, false);
    assert.equal(rMissBase.holdout.identities, null);
    assert.ok(
      rMissBase.issues.some(
        (i) =>
          i.code === 'orphan_observation' &&
          i.arm === 'candidate' &&
          i.missingArm === 'baseline' &&
          i.caseId === base.baseline[0].id &&
          i.repeat === base.baseline[0].repeat,
      ),
    );

    const withDupBase = rebindBaseline(
      createSyntheticProposalScreenInput({ baseline: [...base.baseline, { ...base.baseline[0] }] }),
    );
    const rDupBase = evaluateProposalScreen(withDupBase, withPinnedScope(withDupBase));
    assert.equal(rDupBase.status, 'withheld');
    assert.equal(rDupBase.passed, false);
    assert.equal(rDupBase.decision, 'withheld');
    assert.equal(rDupBase.resultDigest, null);
    assert.equal(rDupBase.holdout.scored, false);
    assert.equal(rDupBase.holdout.identities, null);
    assert.ok(
      rDupBase.issues.some(
        (i) =>
          i.code === 'duplicate_observation' &&
          i.arm === 'baseline' &&
          i.caseId === base.baseline[0].id &&
          i.repeat === base.baseline[0].repeat &&
          i.count === 2,
      ),
    );

    // Both arms missing the same observation emits missing_observation on both arms and withholds before scoring.
    const withMissBoth = rebindBaseline(
      createSyntheticProposalScreenInput({
        baseline: base.baseline.slice(1),
        candidate: base.candidate.slice(1),
      }),
    );
    const rMissBoth = evaluateProposalScreen(withMissBoth, withPinnedScope(withMissBoth));
    assert.equal(rMissBoth.status, 'withheld');
    assert.equal(rMissBoth.passed, false);
    assert.equal(rMissBoth.decision, 'withheld');
    assert.equal(rMissBoth.resultDigest, null);
    assert.equal(rMissBoth.holdout.scored, false);
    assert.equal(rMissBoth.holdout.identities, null);
    assert.ok(
      rMissBoth.issues.some(
        (i) => i.code === 'missing_observation' && i.arm === 'baseline' && i.caseId === base.baseline[0].id,
      ),
    );
    assert.ok(
      rMissBoth.issues.some(
        (i) => i.code === 'missing_observation' && i.arm === 'candidate' && i.caseId === base.candidate[0].id,
      ),
    );

    // Pairing incomplete holdout with a prior-regression loss MUST withhold (evidence failure takes precedence over measured negative).
    const missPlusRegLoss = createSyntheticProposalScreenInput({
      candidate: base.candidate.slice(1),
      priorRegressionOverrides: {
        'timing-basis-label': {
          probe: {
            status: 'expected-failure',
            reason: 'reproduced-expected-regression',
            exitCode: 0,
            observed: createTimingObserved('attempt_slot_span_ms'),
          },
        },
      },
    });
    const rMissRegLoss = evaluateProposalScreen(missPlusRegLoss);
    assert.equal(rMissRegLoss.status, 'withheld');
    assert.equal(rMissRegLoss.passed, false);
    assert.equal(rMissRegLoss.decision, 'withheld');
    assert.equal(rMissRegLoss.resultDigest, null);
    assert.equal(rMissRegLoss.holdout.scored, false);
    assert.equal(rMissRegLoss.holdout.identities, null);
    assert.ok(rMissRegLoss.issues.some((i) => i.code === 'orphan_observation'));
    assert.ok(rMissRegLoss.issues.some((i) => i.code === 'prior_regression_loss'));
    assert.equal(runCli(JSON.stringify(missPlusRegLoss)).status, 1);

    // Pairing duplicate holdout with an unrepaired target witness MUST also withhold.
    const dupPlusNoop = createSyntheticProposalScreenInput({
      candidate: [...base.candidate, { ...base.candidate[0] }],
      targetRepaired: false,
    });
    const rDupNoop = evaluateProposalScreen(dupPlusNoop);
    assert.equal(rDupNoop.status, 'withheld');
    assert.equal(rDupNoop.passed, false);
    assert.equal(rDupNoop.decision, 'withheld');
    assert.equal(rDupNoop.resultDigest, null);
    assert.equal(rDupNoop.holdout.scored, false);
    assert.equal(rDupNoop.holdout.identities, null);
    assert.ok(rDupNoop.issues.some((i) => i.code === 'duplicate_observation'));
    assert.ok(rDupNoop.issues.some((i) => i.code === 'target_failure_not_repaired'));
    assert.equal(runCli(JSON.stringify(dupPlusNoop)).status, 1);

    const badInv = createSyntheticProposalInventoryInput();
    badInv.receipts[0] = createHistoricalAnchorReceipt('timing-basis-label', {
      witness: {
        ...createHistoricalAnchorReceipt('timing-basis-label').witness,
        original: {
          status: 'pass',
          reason: 'matched-repaired-behavior',
          exitCode: 0,
          observed: createTimingObserved('attempt_reviewer_interval_union_sum'),
        },
      },
    });
    const rBadInv = evaluateProposalScreen(createSyntheticProposalScreenInput({ inventoryInput: badInv }));
    assert.equal(rBadInv.passed, false);
    assert.equal(rBadInv.gates.inventoryReady, false);
    assert.equal(rBadInv.holdout.scored, false);
    assert.ok(rBadInv.issues.some((i) => i.code === 'inventory_not_ready_for_13b'));
  });

  test('R2-S2 (F1): default synthetic v1 scope pin blocks rewritten unpinned externalScope on JS and CLI while allowing explicit independent pins', () => {
    const clean = createSyntheticProposalScreenInput();
    const defaultRun = evaluateProposalScreen(clean);
    assert.equal(defaultRun.passed, true);
    assert.equal(defaultRun.decision, 'propose-advisory');
    assert.equal(defaultRun.limitations.syntheticOfflineHarnessOnly, true);
    assert.equal(defaultRun.limitations.externalPinning, 'default_synthetic_v1_pinned_scope_digest');

    const pinnedScopeDigest = screenExternalScopeDigest(clean.externalScope);
    assert.match(pinnedScopeDigest, /^[a-f0-9]{64}$/);
    assert.equal(pinnedScopeDigest, APPROVED_SYNTHETIC_EXTERNAL_SCOPE_V1_DIGEST);

    // Canonicalization invariance of screenExternalScopeDigest across revealed* array ordering.
    const scopeReordered = {
      ...clean.externalScope,
      revealedPools: ['17B', '16B'],
      revealedCaseIds: ['case-z', 'case-a'],
    };
    const scopeOriginalOrder = {
      ...clean.externalScope,
      revealedPools: ['16B', '17B'],
      revealedCaseIds: ['case-a', 'case-z'],
    };
    assert.equal(screenExternalScopeDigest(scopeReordered), screenExternalScopeDigest(scopeOriginalOrder));

    // Matching coordinator pin passes with coordinator_pinned_external_scope_digest via object and JSON evaluators.
    const pinnedPass = evaluateProposalScreen(clean, { expectedExternalScopeDigest: pinnedScopeDigest });
    assert.equal(pinnedPass.passed, true);
    assert.equal(pinnedPass.decision, 'propose-advisory');
    assert.equal(pinnedPass.limitations.syntheticOfflineHarnessOnly, true);
    assert.equal(pinnedPass.limitations.empiricalStudyResult, false);
    assert.equal(pinnedPass.limitations.externalPinning, 'coordinator_pinned_external_scope_digest');
    const pinnedPassJson = evaluateProposalScreenJson(JSON.stringify(clean), {
      expectedExternalScopeDigest: pinnedScopeDigest,
    });
    assert.deepEqual(pinnedPassJson, pinnedPass);

    // Repro F1a: post-hoc baseline + recomputed commitment + consistently rewritten externalScope.
    // MUST withhold and exit 1 even WITHOUT options (default JS route AND CLI fail closed).
    const postHoc = createSyntheticProposalScreenInput();
    for (const row of postHoc.baseline) {
      if (row.id === 'syn-13B-case-01' || row.id === 'syn-13B-case-03') row.alert = false;
    }
    postHoc.commitment.baselineDigest = baselineDigest(postHoc.baseline);
    postHoc.commitmentDigest = screenCommitmentDigest(postHoc.commitment);
    postHoc.externalScope.baselineDigest = postHoc.commitment.baselineDigest;
    postHoc.externalScope.commitmentDigest = postHoc.commitmentDigest;

    const rPostHocDefault = evaluateProposalScreen(postHoc);
    assert.equal(rPostHocDefault.status, 'withheld');
    assert.equal(rPostHocDefault.passed, false);
    assert.equal(rPostHocDefault.decision, 'withheld');
    assert.equal(rPostHocDefault.holdout.scored, false);
    assert.equal(rPostHocDefault.holdout.identities, null);
    assert.equal(rPostHocDefault.resultDigest, null);
    assert.equal(rPostHocDefault.gates.scopeAuthorized, false);
    assert.equal(rPostHocDefault.limitations.externalPinning, 'default_synthetic_v1_pin_mismatch');
    assert.ok(rPostHocDefault.issues.some((i) => i.code === 'external_scope_pin_mismatch'));
    assert.deepEqual(evaluateProposalScreenJson(JSON.stringify(postHoc)), rPostHocDefault);
    const cliPostHoc = runCli(JSON.stringify(postHoc));
    assert.equal(cliPostHoc.status, 1);
    assert.equal(cliPostHoc.stderr, '');
    assert.deepEqual(JSON.parse(cliPostHoc.stdout), rPostHocDefault);

    const rPostHocPinned = evaluateProposalScreen(postHoc, { expectedExternalScopeDigest: pinnedScopeDigest });
    assert.equal(rPostHocPinned.passed, false);
    assert.equal(rPostHocPinned.decision, 'withheld');
    assert.equal(rPostHocPinned.holdout.scored, false);
    assert.equal(rPostHocPinned.resultDigest, null);
    assert.equal(rPostHocPinned.gates.scopeAuthorized, false);
    assert.equal(rPostHocPinned.limitations.externalPinning, 'coordinator_pin_mismatch');
    assert.ok(rPostHocPinned.issues.some((i) => i.code === 'external_scope_pin_mismatch'));
    assert.deepEqual(
      evaluateProposalScreenJson(JSON.stringify(postHoc), { expectedExternalScopeDigest: pinnedScopeDigest }),
      rPostHocPinned,
    );

    // Repro F1b: swapped seal + consistently rewritten externalScope (unpinned JS, CLI, and pinned).
    const swapped = createSyntheticProposalScreenInput();
    const altSeal = createSyntheticSealInput({ auditMode: 'human' });
    const altReceipt = evaluateSeal(altSeal);
    swapped.sealInput = altSeal;
    swapped.commitment.manifestDigest = altReceipt.manifestDigest;
    swapped.commitment.poolDigest = altReceipt.poolDigests[SCREEN_POOL];
    swapped.commitmentDigest = screenCommitmentDigest(swapped.commitment);
    swapped.externalScope.manifestDigest = swapped.commitment.manifestDigest;
    swapped.externalScope.poolDigest = swapped.commitment.poolDigest;
    swapped.externalScope.commitmentDigest = swapped.commitmentDigest;

    const rSwappedDefault = evaluateProposalScreen(swapped);
    assert.equal(rSwappedDefault.status, 'withheld');
    assert.equal(rSwappedDefault.passed, false);
    assert.equal(rSwappedDefault.decision, 'withheld');
    assert.equal(rSwappedDefault.holdout.scored, false);
    assert.equal(rSwappedDefault.resultDigest, null);
    assert.equal(rSwappedDefault.limitations.externalPinning, 'default_synthetic_v1_pin_mismatch');
    assert.ok(rSwappedDefault.issues.some((i) => i.code === 'external_scope_pin_mismatch'));
    assert.equal(runCli(JSON.stringify(swapped)).status, 1);

    const rSwappedPinned = evaluateProposalScreen(swapped, { expectedExternalScopeDigest: pinnedScopeDigest });
    assert.equal(rSwappedPinned.passed, false);
    assert.equal(rSwappedPinned.decision, 'withheld');
    assert.equal(rSwappedPinned.holdout.scored, false);
    assert.equal(rSwappedPinned.resultDigest, null);
    assert.equal(rSwappedPinned.limitations.externalPinning, 'coordinator_pin_mismatch');
    assert.ok(rSwappedPinned.issues.some((i) => i.code === 'external_scope_pin_mismatch'));

    // Repro F1c: mutated 13A excluded receipt + consistently rewritten externalScope (unpinned JS, CLI, and pinned).
    const mutInv = createSyntheticProposalScreenInput();
    mutInv.inventoryInput.receipts.find((r) => r.proposalId === 'declined').evidenceGap = {
      code: 'excluded-declined',
      reason: 'REWRITTEN_SCOPE_SENTINEL altered excluded reason.',
    };
    const newInv = evaluateProposalInventory(mutInv.inventoryInput);
    mutInv.commitment.inventoryReconciliationDigest = newInv.reconciliationDigest;
    mutInv.commitmentDigest = screenCommitmentDigest(mutInv.commitment);
    mutInv.externalScope.inventoryReconciliationDigest = newInv.reconciliationDigest;
    mutInv.externalScope.commitmentDigest = mutInv.commitmentDigest;

    const rMutInvDefault = evaluateProposalScreen(mutInv);
    assert.equal(rMutInvDefault.status, 'withheld');
    assert.equal(rMutInvDefault.passed, false);
    assert.equal(rMutInvDefault.decision, 'withheld');
    assert.equal(rMutInvDefault.holdout.scored, false);
    assert.equal(rMutInvDefault.resultDigest, null);
    assert.equal(rMutInvDefault.limitations.externalPinning, 'default_synthetic_v1_pin_mismatch');
    assert.ok(rMutInvDefault.issues.some((i) => i.code === 'external_scope_pin_mismatch'));
    assertNoSensitiveLeak(rMutInvDefault, mutInv, ['REWRITTEN_SCOPE_SENTINEL']);
    assert.equal(runCli(JSON.stringify(mutInv)).status, 1);

    const rMutInvPinned = evaluateProposalScreen(mutInv, { expectedExternalScopeDigest: pinnedScopeDigest });
    assert.equal(rMutInvPinned.passed, false);
    assert.equal(rMutInvPinned.decision, 'withheld');
    assert.equal(rMutInvPinned.holdout.scored, false);
    assert.equal(rMutInvPinned.resultDigest, null);
    assert.equal(rMutInvPinned.limitations.externalPinning, 'coordinator_pin_mismatch');
    assert.ok(rMutInvPinned.issues.some((i) => i.code === 'external_scope_pin_mismatch'));
    assertNoSensitiveLeak(rMutInvPinned, mutInv, ['REWRITTEN_SCOPE_SENTINEL']);

    // Malformed trusted second argument must throw InvalidScreenInputError (including on JSON evaluator).
    const protoOpts = Object.create(null);
    Object.defineProperty(protoOpts, '__proto__', { value: {}, enumerable: true });
    for (const badOpts of [
      null,
      'bad',
      123,
      { extra: true },
      { expectedExternalScopeDigest: 'not-hex' },
      { expectedExternalScopeDigest: '0'.repeat(64) },
      protoOpts,
    ]) {
      assert.throws(() => evaluateProposalScreen(clean, badOpts), InvalidScreenInputError);
      assert.throws(() => evaluateProposalScreenJson(JSON.stringify(clean), badOpts), InvalidScreenInputError);
    }
  });

  test('R2-S1 & R2-S2 (Decision contract): asserts status, passed, resultDigest, and CLI exit code across all three decision classes', () => {
    // Coordinator decision: status and exit describe advancement eligibility; rejection still withholds advancement (exit 1, consistent with 16B).
    const proposeInput = createSyntheticProposalScreenInput();
    const proposeReport = evaluateProposalScreen(proposeInput);
    const proposeCli = runCli(JSON.stringify(proposeInput));
    assert.equal(proposeReport.decision, 'propose-advisory');
    assert.equal(proposeReport.status, 'measured');
    assert.equal(proposeReport.passed, true);
    assert.equal(proposeReport.advisoryProposal, true);
    assert.match(proposeReport.advisoryProposalDigest, /^[a-f0-9]{64}$/);
    assert.match(proposeReport.resultDigest, /^[a-f0-9]{64}$/);
    assert.equal(proposeCli.status, 0);
    assert.deepEqual(JSON.parse(proposeCli.stdout), proposeReport);

    // Measured rejection (clean alert on candidate, default pinned scope): decision=reject-advancement, status=withheld, non-null resultDigest, exit 1.
    const rejectInput = createSyntheticProposalScreenInput({
      candidateAlertFn: (c, fault) => fault || c.id === 'syn-13B-case-02',
    });
    const rejectReport = evaluateProposalScreen(rejectInput);
    const rejectCli = runCli(JSON.stringify(rejectInput));
    assert.equal(rejectReport.decision, 'reject-advancement');
    assert.equal(rejectReport.status, 'withheld');
    assert.equal(rejectReport.passed, false);
    assert.equal(rejectReport.advisoryProposal, false);
    assert.equal(rejectReport.advisoryProposalDigest, null);
    assert.match(rejectReport.resultDigest, /^[a-f0-9]{64}$/);
    assert.equal(rejectReport.holdout.scored, true);
    assert.equal(rejectCli.status, 1);
    assert.deepEqual(JSON.parse(rejectCli.stdout), rejectReport);

    // Genuine withhold (incomplete holdout evidence): decision=withheld, status=withheld, null resultDigest, unscored holdout, exit 1.
    const withheldInput = createSyntheticProposalScreenInput({
      candidate: proposeInput.candidate.slice(1),
    });
    const withheldReport = evaluateProposalScreen(withheldInput);
    const withheldCli = runCli(JSON.stringify(withheldInput));
    assert.equal(withheldReport.decision, 'withheld');
    assert.equal(withheldReport.status, 'withheld');
    assert.equal(withheldReport.passed, false);
    assert.equal(withheldReport.advisoryProposal, false);
    assert.equal(withheldReport.advisoryProposalDigest, null);
    assert.equal(withheldReport.resultDigest, null);
    assert.equal(withheldReport.holdout.scored, false);
    assert.equal(withheldCli.status, 1);
    assert.deepEqual(JSON.parse(withheldCli.stdout), withheldReport);
  });

  test('R2-S2 (F2): case-variant 13B ID, unknown ID, swapped 13B checkDigest, and checkDigest mismatch withhold BEFORE scoring on both arms', () => {
    const rebindBaseline = (input) => {
      input.commitment.baselineDigest = baselineDigest(input.baseline);
      input.commitmentDigest = screenCommitmentDigest(input.commitment);
      input.externalScope.baselineDigest = input.commitment.baselineDigest;
      input.externalScope.commitmentDigest = input.commitmentDigest;
      return input;
    };

    // 1. Uppercased 13B row ID on candidate and baseline arms.
    const upperCand = createSyntheticProposalScreenInput();
    upperCand.candidate[0].id = 'SYN-13B-CASE-01';
    const rUpperCand = evaluateProposalScreen(upperCand);
    assert.equal(rUpperCand.passed, false);
    assert.equal(rUpperCand.decision, 'withheld');
    assert.equal(rUpperCand.holdout.scored, false);
    assert.equal(rUpperCand.holdout.identities, null);
    assert.equal(rUpperCand.resultDigest, null);
    assert.ok(rUpperCand.issues.some((i) => i.code === 'unknown_case' && i.arm === 'candidate' && i.caseId === 'SYN-13B-CASE-01'));
    assert.ok(rUpperCand.issues.some((i) => i.code === 'swapped_case_id' && i.arm === 'candidate' && i.caseId === 'SYN-13B-CASE-01' && i.matchedCaseId === 'syn-13B-case-01'));
    assert.equal(runCli(JSON.stringify(upperCand)).status, 1);

    const upperBase = createSyntheticProposalScreenInput();
    upperBase.baseline[0].id = 'SYN-13B-CASE-01';
    rebindBaseline(upperBase);
    const rUpperBase = evaluateProposalScreen(upperBase, withPinnedScope(upperBase));
    assert.equal(rUpperBase.passed, false);
    assert.equal(rUpperBase.decision, 'withheld');
    assert.equal(rUpperBase.holdout.scored, false);
    assert.equal(rUpperBase.holdout.identities, null);
    assert.equal(rUpperBase.resultDigest, null);
    assert.ok(rUpperBase.issues.some((i) => i.code === 'unknown_case' && i.arm === 'baseline' && i.caseId === 'SYN-13B-CASE-01'));
    assert.ok(rUpperBase.issues.some((i) => i.code === 'swapped_case_id' && i.arm === 'baseline' && i.caseId === 'SYN-13B-CASE-01' && i.matchedCaseId === 'syn-13B-case-01'));
    assert.equal(runCli(JSON.stringify(upperBase)).status, 1);

    // 2. 13B row whose ID and checkDigest point to two different 13B cases on both arms.
    const swapCand = createSyntheticProposalScreenInput();
    swapCand.candidate[0].checkDigest = swapCand.candidate[1].checkDigest;
    const rSwapCand = evaluateProposalScreen(swapCand);
    assert.equal(rSwapCand.passed, false);
    assert.equal(rSwapCand.decision, 'withheld');
    assert.equal(rSwapCand.holdout.scored, false);
    assert.equal(rSwapCand.holdout.identities, null);
    assert.equal(rSwapCand.resultDigest, null);
    assert.ok(
      rSwapCand.issues.some(
        (i) =>
          i.code === 'swapped_case_id' &&
          i.arm === 'candidate' &&
          i.caseId === swapCand.candidate[0].id &&
          i.matchedCaseId === swapCand.candidate[1].id,
      ),
    );
    assert.equal(runCli(JSON.stringify(swapCand)).status, 1);

    const swapBase = createSyntheticProposalScreenInput();
    swapBase.baseline[0].checkDigest = swapBase.baseline[1].checkDigest;
    rebindBaseline(swapBase);
    const rSwapBase = evaluateProposalScreen(swapBase, withPinnedScope(swapBase));
    assert.equal(rSwapBase.passed, false);
    assert.equal(rSwapBase.decision, 'withheld');
    assert.equal(rSwapBase.holdout.scored, false);
    assert.equal(rSwapBase.holdout.identities, null);
    assert.equal(rSwapBase.resultDigest, null);
    assert.ok(
      rSwapBase.issues.some(
        (i) =>
          i.code === 'swapped_case_id' &&
          i.arm === 'baseline' &&
          i.caseId === swapBase.baseline[0].id &&
          i.matchedCaseId === swapBase.baseline[1].id,
      ),
    );
    assert.equal(runCli(JSON.stringify(swapBase)).status, 1);

    // 3. Fabricated checkDigest mismatch on both arms.
    const badCheckCand = createSyntheticProposalScreenInput();
    badCheckCand.candidate[0].checkDigest = sha256Hex('fabricated-13b-check-cand');
    const rBadCheckCand = evaluateProposalScreen(badCheckCand);
    assert.equal(rBadCheckCand.passed, false);
    assert.equal(rBadCheckCand.decision, 'withheld');
    assert.equal(rBadCheckCand.holdout.scored, false);
    assert.equal(rBadCheckCand.resultDigest, null);
    assert.ok(rBadCheckCand.issues.some((i) => i.code === 'check_digest_mismatch' && i.arm === 'candidate'));
    assert.equal(runCli(JSON.stringify(badCheckCand)).status, 1);

    const badCheckBase = createSyntheticProposalScreenInput();
    badCheckBase.baseline[0].checkDigest = sha256Hex('fabricated-13b-check-base');
    rebindBaseline(badCheckBase);
    const rBadCheckBase = evaluateProposalScreen(badCheckBase, withPinnedScope(badCheckBase));
    assert.equal(rBadCheckBase.passed, false);
    assert.equal(rBadCheckBase.decision, 'withheld');
    assert.equal(rBadCheckBase.holdout.scored, false);
    assert.equal(rBadCheckBase.resultDigest, null);
    assert.ok(rBadCheckBase.issues.some((i) => i.code === 'check_digest_mismatch' && i.arm === 'baseline'));
    assert.equal(runCli(JSON.stringify(badCheckBase)).status, 1);

    // 4. Unknown case ID (not in any pool) on both arms.
    const unknownCand = createSyntheticProposalScreenInput();
    unknownCand.candidate[0].id = 'syn-unknown-case-99';
    unknownCand.candidate[0].checkDigest = sha256Hex('unknown-case-check-cand');
    const rUnkCand = evaluateProposalScreen(unknownCand);
    assert.equal(rUnkCand.passed, false);
    assert.equal(rUnkCand.decision, 'withheld');
    assert.equal(rUnkCand.holdout.scored, false);
    assert.equal(rUnkCand.resultDigest, null);
    assert.ok(rUnkCand.issues.some((i) => i.code === 'unknown_case' && i.arm === 'candidate' && i.caseId === 'syn-unknown-case-99'));
    assert.equal(runCli(JSON.stringify(unknownCand)).status, 1);

    const unknownBase = createSyntheticProposalScreenInput();
    unknownBase.baseline[0].id = 'syn-unknown-case-99';
    unknownBase.baseline[0].checkDigest = sha256Hex('unknown-case-check-base');
    rebindBaseline(unknownBase);
    const rUnkBase = evaluateProposalScreen(unknownBase, withPinnedScope(unknownBase));
    assert.equal(rUnkBase.passed, false);
    assert.equal(rUnkBase.decision, 'withheld');
    assert.equal(rUnkBase.holdout.scored, false);
    assert.equal(rUnkBase.resultDigest, null);
    assert.ok(rUnkBase.issues.some((i) => i.code === 'unknown_case' && i.arm === 'baseline' && i.caseId === 'syn-unknown-case-99'));
    assert.equal(runCli(JSON.stringify(unknownBase)).status, 1);
  });

  test('R2-S2 (F3): sealed budget mismatch withholds BEFORE scoring on both arms with 16B budget_mismatch reason', () => {
    // Candidate arm: inflate budget and exceed sealed budget with steps.
    const candTamper = createSyntheticProposalScreenInput();
    const sealedBudget = candTamper.candidate[0].budget;
    candTamper.candidate[0].budget = sealedBudget + 100;
    candTamper.candidate[0].steps = sealedBudget + 1;
    const rCand = evaluateProposalScreen(candTamper);
    assert.equal(rCand.passed, false);
    assert.equal(rCand.decision, 'withheld');
    assert.equal(rCand.holdout.scored, false);
    assert.equal(rCand.holdout.identities, null);
    assert.equal(rCand.resultDigest, null);
    assert.ok(
      rCand.issues.some(
        (i) =>
          i.code === 'budget_mismatch' &&
          i.arm === 'candidate' &&
          i.caseId === candTamper.candidate[0].id &&
          i.expectedBudget === sealedBudget &&
          i.actualBudget === sealedBudget + 100,
      ),
    );
    const cliCand = runCli(JSON.stringify(candTamper));
    assert.equal(cliCand.status, 1);
    assert.equal(cliCand.stderr, '');
    assert.deepEqual(JSON.parse(cliCand.stdout), rCand);

    // Baseline arm: inflate budget + recompute baselineDigest/commitment/externalScope.
    const baseTamper = createSyntheticProposalScreenInput();
    const baseSealedBudget = baseTamper.baseline[0].budget;
    baseTamper.baseline[0].budget = baseSealedBudget + 100;
    baseTamper.baseline[0].steps = baseSealedBudget + 1;
    baseTamper.commitment.baselineDigest = baselineDigest(baseTamper.baseline);
    baseTamper.commitmentDigest = screenCommitmentDigest(baseTamper.commitment);
    baseTamper.externalScope.baselineDigest = baseTamper.commitment.baselineDigest;
    baseTamper.externalScope.commitmentDigest = baseTamper.commitmentDigest;
    const rBase = evaluateProposalScreen(baseTamper, withPinnedScope(baseTamper));
    assert.equal(rBase.passed, false);
    assert.equal(rBase.decision, 'withheld');
    assert.equal(rBase.holdout.scored, false);
    assert.equal(rBase.holdout.identities, null);
    assert.equal(rBase.resultDigest, null);
    assert.ok(
      rBase.issues.some(
        (i) =>
          i.code === 'budget_mismatch' &&
          i.arm === 'baseline' &&
          i.caseId === baseTamper.baseline[0].id &&
          i.expectedBudget === baseSealedBudget &&
          i.actualBudget === baseSealedBudget + 100,
      ),
    );
    const cliBase = runCli(JSON.stringify(baseTamper));
    assert.equal(cliBase.status, 1);
    assert.equal(cliBase.stderr, '');
    const cliBaseReport = JSON.parse(cliBase.stdout);
    assert.equal(cliBaseReport.decision, 'withheld');
    assert.equal(cliBaseReport.holdout.scored, false);
    assert.ok(cliBaseReport.issues.some((i) => i.code === 'budget_mismatch' && i.arm === 'baseline'));
    assert.ok(cliBaseReport.issues.some((i) => i.code === 'external_scope_pin_mismatch'));

    // Budget tamper paired with unrepaired target still withholds (never reject-advancement with resultDigest).
    const tamperAndNoop = createSyntheticProposalScreenInput({ targetRepaired: false });
    tamperAndNoop.candidate[0].budget += 100;
    const rTamperNoop = evaluateProposalScreen(tamperAndNoop);
    assert.equal(rTamperNoop.passed, false);
    assert.equal(rTamperNoop.decision, 'withheld');
    assert.equal(rTamperNoop.holdout.scored, false);
    assert.equal(rTamperNoop.resultDigest, null);
    assert.ok(rTamperNoop.issues.some((i) => i.code === 'budget_mismatch' && i.arm === 'candidate'));
  });

  test('R2-S2: duplicate holdoutCases, partial repeats, and duplicate priorRegressionIds with recomputed commitment withhold before scoring', () => {
    const base = createSyntheticProposalScreenInput();

    // Duplicate entry in commitment.holdoutCases.
    const dupHoldout = createSyntheticProposalScreenInput({
      holdoutCases: [...base.commitment.holdoutCases, { ...base.commitment.holdoutCases[0] }],
    });
    const rDupHold = evaluateProposalScreen(dupHoldout);
    assert.equal(rDupHold.passed, false);
    assert.equal(rDupHold.decision, 'withheld');
    assert.equal(rDupHold.holdout.scored, false);
    assert.equal(rDupHold.gates.commitmentVerified, false);
    assert.ok(rDupHold.issues.some((i) => i.code === 'holdout_case_binding_mismatch'));
    assert.equal(runCli(JSON.stringify(dupHoldout)).status, 1);

    // Partial repeats: [1] on one holdoutCase.
    const partialRepeatsCases = base.commitment.holdoutCases.map((hc, idx) =>
      idx === 0 ? { ...hc, repeats: [1] } : hc,
    );
    const partialRepeats = createSyntheticProposalScreenInput({ holdoutCases: partialRepeatsCases });
    const rPartial = evaluateProposalScreen(partialRepeats);
    assert.equal(rPartial.passed, false);
    assert.equal(rPartial.decision, 'withheld');
    assert.equal(rPartial.holdout.scored, false);
    assert.equal(rPartial.gates.commitmentVerified, false);
    assert.ok(rPartial.issues.some((i) => i.code === 'holdout_case_binding_mismatch'));
    assert.equal(runCli(JSON.stringify(partialRepeats)).status, 1);

    // Duplicate priorRegressionIds in commitment.
    const dupPriorIds = createSyntheticProposalScreenInput({
      priorRegressionIds: ['lesson-subject-matching', 'timing-basis-label', 'timing-basis-label'],
    });
    const rDupPrior = evaluateProposalScreen(dupPriorIds);
    assert.equal(rDupPrior.passed, false);
    assert.equal(rDupPrior.decision, 'withheld');
    assert.equal(rDupPrior.holdout.scored, false);
    assert.equal(rDupPrior.gates.inventoryReady, false);
    assert.ok(rDupPrior.issues.some((i) => i.code === 'commitment_prior_regression_set_mismatch'));
    assert.equal(runCli(JSON.stringify(dupPriorIds)).status, 1);
  });
}
