// Tests and reusable synthetic fixtures for Stage 13A proposal inventory reconciliation.
// Exports plain named fixture builders without registering tests when imported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sha256Hex } from '../quality/evaluation-seal.mjs';
import {
  HISTORICAL_REGRESSIONS,
  probeLessonSubjectMatching,
  probeTimingBasisLabel,
} from '../quality/replay.mjs';
import {
  INVENTORY_POLICY_ID,
  INVENTORY_VERSION,
  InvalidInventoryInputError,
  REFERENCE_INVENTORY_ELIGIBLE_COUNT,
  REFERENCE_INVENTORY_EXCLUDED_COUNT,
  REFERENCE_INVENTORY_ID,
  REFERENCE_INVENTORY_OVERALL_COUNT,
  REFERENCE_INVENTORY_V1,
  REFERENCE_INVENTORY_V1_DIGEST,
  evaluateProposalInventory,
  evaluateProposalInventoryJson,
  inventoryDigest,
} from '../quality/proposal-inventory.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'proposal-inventory.mjs');

const ANCHOR_BY_ID = new Map(HISTORICAL_REGRESSIONS.map((entry) => [entry.id, entry]));

export function createTimingObserved(basis) {
  return {
    schemaVersion: 2,
    verdict: 'eligible',
    elapsedMs: {
      basis,
      absoluteA: 300000,
      absoluteB: 360000,
      unavailableReason: null,
    },
    gateElapsedMs: {
      basis: 'attempt_reviewer_interval_union_sum',
      absoluteA: 300000,
      absoluteB: 360000,
    },
  };
}

export function createLessonObserved(adviceOnlySelected) {
  return {
    subjectQuery: {
      status: 'ok',
      reason: 'selected',
      overBudgetId: null,
      lessonIds: ['00000000000000000000000000000001'],
    },
    adviceOnlyQuery: adviceOnlySelected
      ? {
          status: 'ok',
          reason: 'selected',
          overBudgetId: null,
          lessonIds: ['00000000000000000000000000000001'],
        }
      : {
          status: 'ok',
          reason: 'no-match',
          overBudgetId: null,
          lessonIds: [],
        },
  };
}

export function createReferenceInventoryV1(overrides = {}) {
  const base = {
    id: REFERENCE_INVENTORY_V1.id,
    version: REFERENCE_INVENTORY_V1.version,
    declaredCount: REFERENCE_INVENTORY_V1.overallCount,
    approvedOn: REFERENCE_INVENTORY_V1.approvedOn,
    entries: REFERENCE_INVENTORY_V1.entries.map((entry) => ({
      id: entry.id,
      disposition: entry.disposition,
      priorScopeDecision: entry.priorScopeDecision
        ? {
            decisionRef: entry.priorScopeDecision.decisionRef,
            decidedOn: entry.priorScopeDecision.decidedOn,
            reason: entry.priorScopeDecision.reason,
          }
        : null,
    })),
  };
  return { ...base, ...overrides };
}

export function createHistoricalAnchorReceipt(anchorId, overrides = {}) {
  const anchor = ANCHOR_BY_ID.get(anchorId);
  const refEntry = REFERENCE_INVENTORY_V1.entries.find((entry) => entry.id === anchorId);
  if (!anchor || !refEntry) {
    throw new Error(`Unknown historical anchor: ${anchorId}`);
  }
  const originalObserved =
    anchorId === 'timing-basis-label'
      ? createTimingObserved('attempt_slot_span_ms')
      : createLessonObserved(true);
  const repairedObserved =
    anchorId === 'timing-basis-label'
      ? createTimingObserved('attempt_reviewer_interval_union_sum')
      : createLessonObserved(false);

  const base = {
    proposalId: anchor.id,
    disposition: 'repaired',
    skillSubtree: anchor.skillSubtree,
    original: {
      revision: anchor.originalRevision,
      subtreeDigest: anchor.originalSkillDigest,
    },
    repaired: {
      revision: anchor.repairedRevision,
      subtreeDigest: anchor.repairedSkillDigest,
    },
    witness: {
      id: refEntry.expectedWitnessId,
      digest: refEntry.expectedWitnessDigest,
      original: {
        status: 'expected-failure',
        reason: 'reproduced-expected-regression',
        exitCode: 0,
        observed: originalObserved,
      },
      repaired: {
        status: 'pass',
        reason: 'matched-repaired-behavior',
        exitCode: 0,
        observed: repairedObserved,
      },
    },
    evidenceGap: null,
  };
  return { ...base, ...overrides };
}

export function createExcludedProposalReceipt(id, overrides = {}) {
  if (id !== 'declined' && id !== 'unavailable') {
    throw new Error(`Unknown excluded reference identity: ${id}`);
  }
  const base = {
    proposalId: id,
    disposition: id,
    skillSubtree: null,
    original: null,
    repaired: null,
    witness: null,
    evidenceGap: {
      code: id === 'declined' ? 'excluded-declined' : 'excluded-unavailable',
      reason: `SYNTHETIC_GAP_SENTINEL_${id.toUpperCase()} excluded before evaluation.`,
    },
  };
  return { ...base, ...overrides };
}

export function createSyntheticProposalInventoryInput(options = {}) {
  const inventory = options.inventory ?? createReferenceInventoryV1();
  const receipts = options.receipts ?? [
    createHistoricalAnchorReceipt('timing-basis-label'),
    createHistoricalAnchorReceipt('lesson-subject-matching'),
    createExcludedProposalReceipt('declined'),
    createExcludedProposalReceipt('unavailable'),
  ];
  const digest = options.inventoryDigest ?? inventoryDigest(inventory);
  const referenceCount = options.referenceCount ?? inventory.entries.length;
  return {
    version: INVENTORY_VERSION,
    inventoryDigest: digest,
    referenceCount,
    inventory,
    receipts,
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
  test('R1-S1: valid 4-record reference inventory v1 reconciles with CLI parity, pinned 11F digests, and no raw text leaks', () => {
    const input = createSyntheticProposalInventoryInput();
    const report = evaluateProposalInventory(input);

    assert.equal(report.version, INVENTORY_VERSION);
    assert.equal(report.policy, INVENTORY_POLICY_ID);
    assert.equal(report.status, 'measured');
    assert.equal(report.passed, true);
    assert.equal(report.adoptionAuthorized, false);
    assert.match(report.reconciliationDigest, /^[a-f0-9]{64}$/);
    assert.deepEqual(report.issues, []);

    assert.equal(report.gates.inventorySnapshotVerified, true);
    assert.equal(report.gates.inventoryIdSetComplete, true);
    assert.equal(report.gates.sourcesVerified, true);
    assert.equal(report.gates.regressionSuiteVerified, true);
    assert.equal(report.gates.eligibleEvidenceComplete, true);
    assert.equal(report.gates.completeInventoryClaimAllowed, true);
    assert.equal(report.gates.readyFor13B, true);

    assert.equal(report.denominators.referenceCount, REFERENCE_INVENTORY_OVERALL_COUNT);
    assert.equal(report.denominators.declaredCount, REFERENCE_INVENTORY_OVERALL_COUNT);
    assert.equal(report.denominators.inventoryTotal, REFERENCE_INVENTORY_OVERALL_COUNT);
    assert.equal(report.denominators.eligibleCount, REFERENCE_INVENTORY_ELIGIBLE_COUNT);
    assert.equal(report.denominators.excludedCount, REFERENCE_INVENTORY_EXCLUDED_COUNT);
    assert.equal(report.denominators.receiptTotal, REFERENCE_INVENTORY_OVERALL_COUNT);
    assert.equal(report.denominators.verifiedSourceCount, 2);
    assert.equal(report.denominators.verifiedRedToGreenCount, 2);
    assert.equal(report.denominators.creditedRepairCount, 2);
    assert.equal(report.denominators.incompleteCount, 0);
    assert.equal(report.denominators.notFixedCount, 0);
    assert.equal(report.denominators.withdrawnCreditCount, 0);

    assert.deepEqual(report.identities.allIds, [
      'declined',
      'lesson-subject-matching',
      'timing-basis-label',
      'unavailable',
    ]);
    assert.deepEqual(report.identities.eligibleIds, [
      'lesson-subject-matching',
      'timing-basis-label',
    ]);
    assert.deepEqual(report.identities.excludedIds, ['declined', 'unavailable']);
    assert.deepEqual(report.identities.creditedRepairIds, [
      'lesson-subject-matching',
      'timing-basis-label',
    ]);
    assert.deepEqual(report.identities.incompleteIds, []);
    assert.deepEqual(report.identities.notFixedIds, []);
    assert.deepEqual(report.identities.withdrawnCreditIds, []);
    assert.deepEqual(report.identities.missingReceiptIds, []);
    assert.deepEqual(report.identities.duplicateReceiptIds, []);
    assert.deepEqual(report.identities.unexpectedReceiptIds, []);

    assert.equal(report.proposals.length, 4);
    for (const anchor of HISTORICAL_REGRESSIONS) {
      const rec = report.proposals.find((p) => p.id === anchor.id);
      assert.ok(rec, `Missing proposal record for ${anchor.id}`);
      assert.equal(rec.eligible, true);
      assert.equal(rec.excluded, false);
      assert.equal(rec.status, 'credited-repair');
      assert.equal(rec.credited, true);
      assert.equal(rec.creditWithdrawn, false);
      assert.equal(rec.sourceBinding.allMatched, true);
      assert.equal(rec.sourceBinding.expectedOriginalRevision, anchor.originalRevision);
      assert.equal(rec.sourceBinding.expectedOriginalDigest, anchor.originalSkillDigest);
      assert.equal(rec.sourceBinding.expectedRepairedRevision, anchor.repairedRevision);
      assert.equal(rec.sourceBinding.expectedRepairedDigest, anchor.repairedSkillDigest);
      const refEntry = REFERENCE_INVENTORY_V1.entries.find((e) => e.id === anchor.id);
      assert.equal(rec.witnessBinding.expectedWitnessId, refEntry.expectedWitnessId);
      assert.equal(rec.witnessBinding.witnessIdMatched, true);
      assert.equal(rec.witnessBinding.expectedWitnessDigest, refEntry.expectedWitnessDigest);
      assert.equal(rec.witnessBinding.witnessDigestMatched, true);
      assert.equal(rec.witnessBinding.witnessIdentityMatched, true);
      assert.equal(rec.witnessBinding.replayStatus, 'confirmed-fix');
      assert.equal(rec.witnessBinding.behavioralOutcome, 'reproduced-red-then-green');
      assert.match(rec.bindingDigest, /^[a-f0-9]{64}$/);
    }

    for (const exId of ['declined', 'unavailable']) {
      const rec = report.proposals.find((p) => p.id === exId);
      assert.ok(rec, `Missing excluded record for ${exId}`);
      assert.equal(rec.eligible, false);
      assert.equal(rec.excluded, true);
      assert.equal(rec.status, 'excluded');
      assert.equal(rec.credited, false);
      assert.equal(rec.creditWithdrawn, false);
      assert.equal(rec.bindingDigest, null);
      assert.ok(rec.priorScopeDecision && typeof rec.priorScopeDecision.decisionRef === 'string');
      assert.ok(rec.evidenceGap && typeof rec.evidenceGap.code === 'string');
    }

    assert.equal(report.inventory.pinnedInventoryDigest, REFERENCE_INVENTORY_V1_DIGEST);
    assert.equal(report.inventory.inventoryDigestPinned, true);
    assert.equal(report.limitations.syntheticReferenceInventoryOnly, true);
    assert.equal(report.limitations.globalInventoryAvailable, false);
    assert.equal(report.limitations.unseenResultsAvailable, false);
    assert.equal(report.limitations.generalFixRateClaimsAllowed, false);
    assert.equal(report.limitations.externalSnapshotPinning, 'external_custodian_assumed_unverified');
    assert.equal(report.limitations.externalGitInvoked, false);

    // Raw free-text reason strings must never leak into the safe JSON report.
    const declinedReason = input.inventory.entries.find((e) => e.id === 'declined').priorScopeDecision.reason;
    const unavailableReason = input.inventory.entries.find((e) => e.id === 'unavailable').priorScopeDecision.reason;
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes(declinedReason), false);
    assert.equal(serialized.includes(unavailableReason), false);
    assert.equal(serialized.includes('SYNTHETIC_GAP_SENTINEL_'), false);

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 0);
    assert.equal(cli.stderr, '');
    assert.equal(cli.stdout.trim().split('\n').length, 1);
    assert.deepEqual(JSON.parse(cli.stdout), report);
  });

  test('R1-S1 & R1-S2: reverse order invariance across passing, duplicate-receipt, and swap-revision inputs', () => {
    const assertReverseInvariant = (buildInput, expectedStatus) => {
      const forward = buildInput();
      const reversed = buildInput();
      reversed.inventory.entries.reverse();
      reversed.receipts.reverse();

      assert.equal(inventoryDigest(forward.inventory), inventoryDigest(reversed.inventory));

      const r1 = evaluateProposalInventory(forward);
      const r2 = evaluateProposalInventory(reversed);
      assert.equal(r1.status, expectedStatus);
      assert.equal(r2.status, expectedStatus);
      assert.equal(r1.reconciliationDigest, r2.reconciliationDigest);
      assert.deepEqual(r1.identities, r2.identities);
      assert.deepEqual(r1.issues, r2.issues);
      assert.equal(JSON.stringify(r1), JSON.stringify(r2));
    };

    // Passing case
    assertReverseInvariant(() => createSyntheticProposalInventoryInput(), 'measured');

    // Duplicate-receipt case (including distinct duplicate receipt payload)
    assertReverseInvariant(() => {
      const dup = createSyntheticProposalInventoryInput();
      dup.receipts.push({
        ...createHistoricalAnchorReceipt('timing-basis-label'),
        disposition: 'incomplete',
        evidenceGap: { code: 'dup-gap', reason: 'Duplicate receipt payload.' },
      });
      return dup;
    }, 'withheld');

    // Intra-proposal swap-revision case
    assertReverseInvariant(() => {
      const swap = createSyntheticProposalInventoryInput();
      const t = swap.receipts.find((r) => r.proposalId === 'timing-basis-label');
      [t.original, t.repaired] = [t.repaired, t.original];
      return swap;
    }, 'withheld');

    // Cross-proposal swap-revision case
    assertReverseInvariant(() => {
      const crossSwap = createSyntheticProposalInventoryInput();
      const t = crossSwap.receipts.find((r) => r.proposalId === 'timing-basis-label');
      const l = crossSwap.receipts.find((r) => r.proposalId === 'lesson-subject-matching');
      [t.original, l.original] = [l.original, t.original];
      return crossSwap;
    }, 'withheld');
  });

  test('R1-S1: distinguishes complete ID set from incomplete eligible evidence and blocks 13B', () => {
    const input = createSyntheticProposalInventoryInput({
      receipts: [
        createHistoricalAnchorReceipt('timing-basis-label'),
        {
          proposalId: 'lesson-subject-matching',
          disposition: 'incomplete',
          skillSubtree: 'plugins/mstack-learn/skills/mstack-learn',
          original: null,
          repaired: null,
          witness: null,
          evidenceGap: {
            code: 'pending-witness',
            reason: 'Witness replay pending independent verification.',
          },
        },
        createExcludedProposalReceipt('declined'),
        createExcludedProposalReceipt('unavailable'),
      ],
    });

    const report = evaluateProposalInventory(input);
    assert.equal(report.status, 'withheld');
    assert.equal(report.passed, false);
    assert.equal(report.reconciliationDigest, null);
    assert.equal(report.gates.inventorySnapshotVerified, true);
    assert.equal(report.gates.inventoryIdSetComplete, true);
    assert.equal(report.gates.eligibleEvidenceComplete, false);
    assert.equal(report.gates.completeInventoryClaimAllowed, false);
    assert.equal(report.gates.readyFor13B, false);

    assert.equal(report.denominators.inventoryTotal, 4);
    assert.equal(report.denominators.eligibleCount, 2);
    assert.equal(report.denominators.excludedCount, 2);
    assert.equal(report.denominators.creditedRepairCount, 1);
    assert.equal(report.denominators.incompleteCount, 1);
    assert.deepEqual(report.identities.creditedRepairIds, ['timing-basis-label']);
    assert.deepEqual(report.identities.incompleteIds, ['lesson-subject-matching']);
    assert.ok(report.issues.some((i) => i.code === 'incomplete_eligible_proposal' && i.proposalId === 'lesson-subject-matching'));

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 1);
    assert.equal(cli.stderr, '');
    assert.deepEqual(JSON.parse(cli.stdout), report);
  });

  test('R1-S2: missing record (eligible or excluded) withholds complete-inventory claim', () => {
    // Missing eligible record
    const missingEligible = createSyntheticProposalInventoryInput();
    missingEligible.receipts = missingEligible.receipts.filter(
      (r) => r.proposalId !== 'lesson-subject-matching',
    );
    const rElig = evaluateProposalInventory(missingEligible);
    assert.equal(rElig.status, 'withheld');
    assert.equal(rElig.passed, false);
    assert.equal(rElig.gates.inventoryIdSetComplete, false);
    assert.equal(rElig.gates.completeInventoryClaimAllowed, false);
    assert.equal(rElig.gates.readyFor13B, false);
    assert.deepEqual(rElig.identities.missingReceiptIds, ['lesson-subject-matching']);
    assert.deepEqual(rElig.identities.creditedRepairIds, ['timing-basis-label']);
    assert.ok(rElig.issues.some((i) => i.code === 'missing_proposal_receipt' && i.proposalId === 'lesson-subject-matching'));

    // Missing excluded record
    const missingExcluded = createSyntheticProposalInventoryInput();
    missingExcluded.receipts = missingExcluded.receipts.filter((r) => r.proposalId !== 'declined');
    const rExcl = evaluateProposalInventory(missingExcluded);
    assert.equal(rExcl.status, 'withheld');
    assert.equal(rExcl.passed, false);
    assert.equal(rExcl.gates.inventoryIdSetComplete, false);
    assert.equal(rExcl.gates.completeInventoryClaimAllowed, false);
    assert.equal(rExcl.gates.readyFor13B, false);
    assert.deepEqual(rExcl.identities.missingReceiptIds, ['declined']);
    assert.ok(rExcl.issues.some((i) => i.code === 'missing_proposal_receipt' && i.proposalId === 'declined'));
  });

  test('R1-S2: substituted record of equal count fails set equality and reference inventory pinning', () => {
    // Substitution in receipts (equal count = 4)
    const subReceipt = createSyntheticProposalInventoryInput();
    subReceipt.receipts = subReceipt.receipts.map((r) =>
      r.proposalId === 'unavailable'
        ? {
            proposalId: 'substituted-proposal',
            disposition: 'unavailable',
            skillSubtree: null,
            original: null,
            repaired: null,
            witness: null,
            evidenceGap: { code: 'excluded-unavailable', reason: 'Substituted.' },
          }
        : r,
    );
    assert.equal(subReceipt.receipts.length, 4);
    const rSub = evaluateProposalInventory(subReceipt);
    assert.equal(rSub.status, 'withheld');
    assert.equal(rSub.passed, false);
    assert.equal(rSub.gates.inventoryIdSetComplete, false);
    assert.equal(rSub.gates.completeInventoryClaimAllowed, false);
    assert.deepEqual(rSub.identities.missingReceiptIds, ['unavailable']);
    assert.deepEqual(rSub.identities.unexpectedReceiptIds, ['substituted-proposal']);
    assert.ok(rSub.issues.some((i) => i.code === 'missing_proposal_receipt' && i.proposalId === 'unavailable'));
    assert.ok(rSub.issues.some((i) => i.code === 'unexpected_proposal_receipt' && i.proposalId === 'substituted-proposal'));

    // Substitution inside inventory snapshot itself (even with matching recomputed digest and equal count = 4)
    const subInv = createReferenceInventoryV1();
    subInv.entries = subInv.entries.map((e) =>
      e.id === 'unavailable' ? { ...e, id: 'substituted-inventory-id' } : e,
    );
    const subInvInput = createSyntheticProposalInventoryInput({
      inventory: subInv,
      inventoryDigest: inventoryDigest(subInv),
      receipts: [
        createHistoricalAnchorReceipt('timing-basis-label'),
        createHistoricalAnchorReceipt('lesson-subject-matching'),
        createExcludedProposalReceipt('declined'),
        {
          proposalId: 'substituted-inventory-id',
          disposition: 'unavailable',
          skillSubtree: null,
          original: null,
          repaired: null,
          witness: null,
          evidenceGap: { code: 'excluded-unavailable', reason: 'Substituted.' },
        },
      ],
    });
    const rSubInv = evaluateProposalInventory(subInvInput);
    assert.equal(rSubInv.status, 'withheld');
    assert.equal(rSubInv.gates.completeInventoryClaimAllowed, false);
    assert.ok(rSubInv.issues.some((i) => i.code === 'missing_reference_inventory_id' && i.proposalId === 'unavailable'));
    assert.ok(rSubInv.issues.some((i) => i.code === 'unexpected_reference_inventory_id' && i.proposalId === 'substituted-inventory-id'));
  });

  test('R1-S2: duplicate receipt withdraws affected credit and withholds complete-inventory claim', () => {
    const dupInput = createSyntheticProposalInventoryInput();
    dupInput.receipts.push(createHistoricalAnchorReceipt('timing-basis-label'));

    const report = evaluateProposalInventory(dupInput);
    assert.equal(report.status, 'withheld');
    assert.equal(report.passed, false);
    assert.equal(report.gates.inventoryIdSetComplete, false);
    assert.equal(report.gates.completeInventoryClaimAllowed, false);
    assert.deepEqual(report.identities.duplicateReceiptIds, ['timing-basis-label']);
    assert.deepEqual(report.identities.creditedRepairIds, ['lesson-subject-matching']);
    assert.deepEqual(report.identities.withdrawnCreditIds, ['timing-basis-label']);
    assert.equal(report.denominators.creditedRepairCount, 1);
    assert.ok(report.issues.some((i) => i.code === 'duplicate_proposal_receipt' && i.proposalId === 'timing-basis-label'));

    // Every inventory identity is still reported exactly once in report.proposals.
    assert.equal(report.proposals.length, 4);
    const timingRec = report.proposals.find((p) => p.id === 'timing-basis-label');
    assert.equal(timingRec.credited, false);
    assert.equal(timingRec.creditWithdrawn, true);
    assert.equal(timingRec.receiptCount, 2);
  });

  test('R1-S2: four revision swaps and source digest mismatches withdraw credit and withhold', () => {
    const [timingAnchor, lessonAnchor] = HISTORICAL_REGRESSIONS;

    // 1. Swap timing original <-> timing repaired (both revision and digest swapped)
    const swap1 = createSyntheticProposalInventoryInput();
    const t1 = swap1.receipts.find((r) => r.proposalId === 'timing-basis-label');
    [t1.original, t1.repaired] = [t1.repaired, t1.original];
    const r1 = evaluateProposalInventory(swap1);
    assert.equal(r1.status, 'withheld');
    assert.equal(r1.gates.sourcesVerified, false);
    assert.equal(r1.gates.completeInventoryClaimAllowed, false);
    assert.deepEqual(r1.identities.withdrawnCreditIds, ['timing-basis-label']);
    assert.deepEqual(r1.identities.creditedRepairIds, ['lesson-subject-matching']);
    assert.ok(r1.issues.some((i) => i.code === 'source_revision_mismatch' && i.proposalId === 'timing-basis-label' && i.slot === 'original'));
    assert.ok(r1.issues.some((i) => i.code === 'source_revision_mismatch' && i.proposalId === 'timing-basis-label' && i.slot === 'repaired'));

    // 2. Swap lesson original <-> lesson repaired
    const swap2 = createSyntheticProposalInventoryInput();
    const l2 = swap2.receipts.find((r) => r.proposalId === 'lesson-subject-matching');
    [l2.original, l2.repaired] = [l2.repaired, l2.original];
    const r2 = evaluateProposalInventory(swap2);
    assert.equal(r2.status, 'withheld');
    assert.equal(r2.gates.sourcesVerified, false);
    assert.deepEqual(r2.identities.withdrawnCreditIds, ['lesson-subject-matching']);
    assert.deepEqual(r2.identities.creditedRepairIds, ['timing-basis-label']);
    assert.ok(r2.issues.some((i) => i.code === 'source_revision_mismatch' && i.proposalId === 'lesson-subject-matching' && i.slot === 'original'));
    assert.ok(r2.issues.some((i) => i.code === 'source_revision_mismatch' && i.proposalId === 'lesson-subject-matching' && i.slot === 'repaired'));

    // 3. Cross-proposal swap of original revisions (timing.original <-> lesson.original)
    const swap3 = createSyntheticProposalInventoryInput();
    const t3 = swap3.receipts.find((r) => r.proposalId === 'timing-basis-label');
    const l3 = swap3.receipts.find((r) => r.proposalId === 'lesson-subject-matching');
    [t3.original, l3.original] = [l3.original, t3.original];
    const r3 = evaluateProposalInventory(swap3);
    assert.equal(r3.status, 'withheld');
    assert.equal(r3.denominators.creditedRepairCount, 0);
    assert.deepEqual(r3.identities.withdrawnCreditIds, ['lesson-subject-matching', 'timing-basis-label']);

    // 4. Cross-proposal swap of repaired revisions (timing.repaired <-> lesson.repaired)
    const swap4 = createSyntheticProposalInventoryInput();
    const t4 = swap4.receipts.find((r) => r.proposalId === 'timing-basis-label');
    const l4 = swap4.receipts.find((r) => r.proposalId === 'lesson-subject-matching');
    [t4.repaired, l4.repaired] = [l4.repaired, t4.repaired];
    const r4 = evaluateProposalInventory(swap4);
    assert.equal(r4.status, 'withheld');
    assert.equal(r4.denominators.creditedRepairCount, 0);
    assert.deepEqual(r4.identities.withdrawnCreditIds, ['lesson-subject-matching', 'timing-basis-label']);

    // Individual source digest mismatch on each of the 4 slots (keeping revision intact)
    const digestMutations = [
      { id: timingAnchor.id, slot: 'original' },
      { id: timingAnchor.id, slot: 'repaired' },
      { id: lessonAnchor.id, slot: 'original' },
      { id: lessonAnchor.id, slot: 'repaired' },
    ];
    for (const mut of digestMutations) {
      const input = createSyntheticProposalInventoryInput();
      const rec = input.receipts.find((r) => r.proposalId === mut.id);
      rec[mut.slot].subtreeDigest = sha256Hex(`tampered:${mut.id}:${mut.slot}`);
      const res = evaluateProposalInventory(input);
      assert.equal(res.status, 'withheld');
      assert.equal(res.gates.sourcesVerified, false);
      assert.equal(res.gates.completeInventoryClaimAllowed, false);
      assert.ok(res.identities.withdrawnCreditIds.includes(mut.id));
      assert.equal(res.identities.creditedRepairIds.includes(mut.id), false);
      assert.ok(
        res.issues.some((i) => i.code === 'source_digest_mismatch' && i.proposalId === mut.id && i.slot === mut.slot),
      );
    }
  });

  test('R1-S2: passing original probe (honest or spoofed caller status) withdraws credit and withholds', () => {
    // Honest passing original probe on timing-basis-label
    const honest = createSyntheticProposalInventoryInput();
    const tHonest = honest.receipts.find((r) => r.proposalId === 'timing-basis-label');
    tHonest.witness.original = {
      status: 'pass',
      reason: 'matched-repaired-behavior',
      exitCode: 0,
      observed: createTimingObserved('attempt_reviewer_interval_union_sum'),
    };
    const rHonest = evaluateProposalInventory(honest);
    assert.equal(rHonest.status, 'withheld');
    assert.equal(rHonest.gates.regressionSuiteVerified, false);
    assert.equal(rHonest.gates.completeInventoryClaimAllowed, false);
    assert.deepEqual(rHonest.identities.withdrawnCreditIds, ['timing-basis-label']);
    assert.deepEqual(rHonest.identities.creditedRepairIds, ['lesson-subject-matching']);
    assert.ok(rHonest.issues.some((i) => i.code === 'passing_original_probe' && i.proposalId === 'timing-basis-label'));

    // Spoofed caller flags: claims expected-failure while observed lesson data actually passed!
    const spoofed = createSyntheticProposalInventoryInput();
    const lSpoofed = spoofed.receipts.find((r) => r.proposalId === 'lesson-subject-matching');
    lSpoofed.witness.original.observed = createLessonObserved(false);
    const rSpoofed = evaluateProposalInventory(spoofed);
    assert.equal(rSpoofed.status, 'withheld');
    assert.equal(rSpoofed.gates.regressionSuiteVerified, false);
    assert.deepEqual(rSpoofed.identities.withdrawnCreditIds, ['lesson-subject-matching']);
    assert.ok(rSpoofed.issues.some((i) => i.code === 'passing_original_probe' && i.proposalId === 'lesson-subject-matching'));
    assert.ok(rSpoofed.issues.some((i) => i.code === 'witness_claim_mismatch' && i.proposalId === 'lesson-subject-matching'));
  });

  test('R1-S2: non-behavioral failure and unexpected crash withdraw credit and withhold', () => {
    // Non-zero exit code crash on original probe (even if caller tries to spoof expected-failure)
    const crashOrig = createSyntheticProposalInventoryInput();
    const tCrash = crashOrig.receipts.find((r) => r.proposalId === 'timing-basis-label');
    tCrash.witness.original.exitCode = 1;
    tCrash.witness.original.observed = null;
    tCrash.witness.original.status = 'inconclusive';
    tCrash.witness.original.reason = 'process-error';
    const rCrash = evaluateProposalInventory(crashOrig);
    assert.equal(rCrash.status, 'withheld');
    assert.equal(rCrash.gates.regressionSuiteVerified, false);
    assert.equal(rCrash.gates.completeInventoryClaimAllowed, false);
    assert.deepEqual(rCrash.identities.withdrawnCreditIds, ['timing-basis-label']);
    assert.deepEqual(rCrash.identities.creditedRepairIds, ['lesson-subject-matching']);
    assert.ok(rCrash.issues.some((i) => i.code === 'unexpected_probe_crash' && i.proposalId === 'timing-basis-label'));

    // Spoofed crash: exitCode null (signal) while caller claims expected-failure with observed payload
    const spoofedCrash = createSyntheticProposalInventoryInput();
    const lCrash = spoofedCrash.receipts.find((r) => r.proposalId === 'lesson-subject-matching');
    lCrash.witness.repaired.exitCode = null;
    const rSpoofedCrash = evaluateProposalInventory(spoofedCrash);
    assert.equal(rSpoofedCrash.status, 'withheld');
    assert.deepEqual(rSpoofedCrash.identities.withdrawnCreditIds, ['lesson-subject-matching']);
    assert.ok(rSpoofedCrash.issues.some((i) => i.code === 'unexpected_probe_crash' && i.proposalId === 'lesson-subject-matching'));
    assert.ok(rSpoofedCrash.issues.some((i) => i.code === 'witness_claim_mismatch' && i.proposalId === 'lesson-subject-matching'));

    // Non-behavioral invariant violation: lesson positive-control query fails to match subject
    const badInvariant = createSyntheticProposalInventoryInput();
    const lInv = badInvariant.receipts.find((r) => r.proposalId === 'lesson-subject-matching');
    lInv.witness.original.observed.subjectQuery.lessonIds = [];
    lInv.witness.original.observed.subjectQuery.reason = 'no-match';
    const rBadInv = evaluateProposalInventory(badInvariant);
    assert.equal(rBadInv.status, 'withheld');
    assert.deepEqual(rBadInv.identities.withdrawnCreditIds, ['lesson-subject-matching']);
    assert.ok(rBadInv.issues.some((i) => i.code === 'non_behavioral_probe_failure' && i.proposalId === 'lesson-subject-matching'));

    // Swapped observation payload (timing receipt given lesson observation)
    const swappedObs = createSyntheticProposalInventoryInput();
    const tSwapObs = swappedObs.receipts.find((r) => r.proposalId === 'timing-basis-label');
    tSwapObs.witness.original.observed = createLessonObserved(true);
    const rSwapObs = evaluateProposalInventory(swappedObs);
    assert.equal(rSwapObs.status, 'withheld');
    assert.deepEqual(rSwapObs.identities.withdrawnCreditIds, ['timing-basis-label']);
    assert.ok(rSwapObs.issues.some((i) => i.code === 'non_behavioral_probe_failure' && i.proposalId === 'timing-basis-label'));
  });

  test('R1-S2: external snapshot digest, count pinning, missing prior scope decision, and not-fixed repair withhold', () => {
    // External snapshot digest mismatch withdraws all credit
    const badDigest = createSyntheticProposalInventoryInput({
      inventoryDigest: sha256Hex('wrong-inventory-snapshot'),
    });
    const rDigest = evaluateProposalInventory(badDigest);
    assert.equal(rDigest.status, 'withheld');
    assert.equal(rDigest.gates.inventorySnapshotVerified, false);
    assert.equal(rDigest.gates.completeInventoryClaimAllowed, false);
    assert.equal(rDigest.denominators.creditedRepairCount, 0);
    assert.ok(rDigest.issues.some((i) => i.code === 'inventory_digest_mismatch'));

    // Independent referenceCount mismatch
    const badRefCount = createSyntheticProposalInventoryInput({ referenceCount: 5 });
    const rRef = evaluateProposalInventory(badRefCount);
    assert.equal(rRef.status, 'withheld');
    assert.equal(rRef.gates.inventorySnapshotVerified, false);
    assert.ok(rRef.issues.some((i) => i.code === 'reference_count_mismatch'));

    // Missing priorScopeDecision on an excluded inventory entry
    const noScopeInv = createReferenceInventoryV1();
    noScopeInv.entries = noScopeInv.entries.map((e) =>
      e.id === 'declined' ? { ...e, priorScopeDecision: null } : e,
    );
    const noScopeInput = createSyntheticProposalInventoryInput({
      inventory: noScopeInv,
      inventoryDigest: inventoryDigest(noScopeInv),
    });
    const rNoScope = evaluateProposalInventory(noScopeInput);
    assert.equal(rNoScope.status, 'withheld');
    assert.ok(rNoScope.issues.some((i) => i.code === 'missing_prior_scope_decision' && i.proposalId === 'declined'));

    // Repaired tree still reproduces regression (not-fixed)
    const notFixed = createSyntheticProposalInventoryInput();
    const tNf = notFixed.receipts.find((r) => r.proposalId === 'timing-basis-label');
    tNf.disposition = 'not-fixed';
    tNf.witness.repaired = {
      status: 'expected-failure',
      reason: 'reproduced-expected-regression',
      exitCode: 0,
      observed: createTimingObserved('attempt_slot_span_ms'),
    };
    const rNf = evaluateProposalInventory(notFixed);
    assert.equal(rNf.status, 'withheld');
    assert.equal(rNf.gates.regressionSuiteVerified, false);
    assert.deepEqual(rNf.identities.notFixedIds, ['timing-basis-label']);
    assert.deepEqual(rNf.identities.creditedRepairIds, ['lesson-subject-matching']);
    assert.ok(rNf.issues.some((i) => i.code === 'proposal_not_fixed' && i.proposalId === 'timing-basis-label'));

    // Excluded proposal carrying repair artifacts is rejected
    const badExcl = createSyntheticProposalInventoryInput();
    const dRec = badExcl.receipts.find((r) => r.proposalId === 'declined');
    dRec.original = {
      revision: HISTORICAL_REGRESSIONS[0].originalRevision,
      subtreeDigest: HISTORICAL_REGRESSIONS[0].originalSkillDigest,
    };
    const rBadExcl = evaluateProposalInventory(badExcl);
    assert.equal(rBadExcl.status, 'withheld');
    assert.ok(rBadExcl.issues.some((i) => i.code === 'excluded_proposal_has_repair_evidence' && i.proposalId === 'declined'));
  });

  test('Strict CLI and JSON guard: rejects malformed inputs, duplicate keys, prototype keys, unknown flags, and CLI args with exit 2 and empty stdout', () => {
    const valid = createSyntheticProposalInventoryInput();
    const validJson = JSON.stringify(valid);

    // Extra CLI args -> exit 2, empty stdout
    const extraArg = runCli(validJson, ['--extra']);
    assert.equal(extraArg.status, 2);
    assert.equal(extraArg.stdout, '');
    assert.notEqual(extraArg.stderr, '');

    // Empty stdin -> exit 2, empty stdout
    const emptyRes = runCli('');
    assert.equal(emptyRes.status, 2);
    assert.equal(emptyRes.stdout, '');

    // UTF-8 BOM -> exit 2
    const bomRes = runCli(`\ufeff${validJson}`);
    assert.equal(bomRes.status, 2);
    assert.equal(bomRes.stdout, '');

    // Invalid UTF-8 bytes -> exit 2
    const badUtf8 = runCli(Buffer.from([0xff, 0xfe, 0x7b, 0x7d]));
    assert.equal(badUtf8.status, 2);
    assert.equal(badUtf8.stdout, '');

    // Malformed JSON & trailing tokens -> exit 2
    for (const bad of ['{', `${validJson} {}`, 'null', '[]']) {
      assert.throws(() => evaluateProposalInventoryJson(bad), InvalidInventoryInputError);
      const cli = runCli(bad);
      assert.equal(cli.status, 2);
      assert.equal(cli.stdout, '');
    }

    // Duplicate keys (literal and escaped)
    const dupLiteral = validJson.replace('"version":1', '"version":1,"version":1');
    const dupEscaped = validJson.replace('"version":1', '"version":1,"\\u0076ersion":1');
    for (const text of [dupLiteral, dupEscaped]) {
      assert.throws(() => evaluateProposalInventoryJson(text), InvalidInventoryInputError);
      const cli = runCli(text);
      assert.equal(cli.status, 2);
      assert.equal(cli.stdout, '');
    }

    // Prototype keys in JSON and direct JS object
    const protoJson = validJson.replace('"version":1', '"__proto__":{},"version":1');
    assert.throws(() => evaluateProposalInventoryJson(protoJson), InvalidInventoryInputError);
    assert.equal(runCli(protoJson).status, 2);

    const withCtor = { ...createSyntheticProposalInventoryInput(), constructor: {} };
    assert.throws(() => evaluateProposalInventory(withCtor), InvalidInventoryInputError);

    // Unknown caller trust flag -> exit 2
    const withCallerFlag = { ...createSyntheticProposalInventoryInput(), complete: true };
    assert.throws(() => evaluateProposalInventory(withCallerFlag), InvalidInventoryInputError);
    assert.equal(runCli(JSON.stringify(withCallerFlag)).status, 2);

    // Missing required field -> exit 2
    const missingField = createSyntheticProposalInventoryInput();
    delete missingField.inventoryDigest;
    assert.throws(() => evaluateProposalInventory(missingField), InvalidInventoryInputError);

    // Non-canonical version literal (1.0) & unsupported version (2) -> exit 2
    const floatVer = validJson.replace('"version":1', '"version":1.0');
    assert.throws(() => evaluateProposalInventoryJson(floatVer), InvalidInventoryInputError);
    const v2 = { ...createSyntheticProposalInventoryInput(), version: 2 };
    assert.throws(() => evaluateProposalInventory(v2), InvalidInventoryInputError);

    // Zero SHA-256 & invalid 40-hex revision & invalid calendar date -> exit 2
    const zeroDigest = { ...createSyntheticProposalInventoryInput(), inventoryDigest: '0'.repeat(64) };
    assert.throws(() => evaluateProposalInventory(zeroDigest), InvalidInventoryInputError);

    const badRev = createSyntheticProposalInventoryInput();
    badRev.receipts[0].original.revision = 'not-a-40-hex-sha1';
    assert.throws(() => evaluateProposalInventory(badRev), InvalidInventoryInputError);

    const badDateInv = createReferenceInventoryV1({ approvedOn: '2026-02-30' });
    const badDate = createSyntheticProposalInventoryInput({
      inventory: badDateInv,
      inventoryDigest: sha256Hex('placeholder'),
    });
    assert.throws(() => evaluateProposalInventory(badDate), InvalidInventoryInputError);

    // Path traversal in skillSubtree, symbol key, custom prototype, nested extra key, lone surrogate
    const badSubtree = createSyntheticProposalInventoryInput();
    badSubtree.receipts[0].skillSubtree = 'plugins/../secret';
    assert.throws(() => evaluateProposalInventory(badSubtree), InvalidInventoryInputError);

    const withSym = createSyntheticProposalInventoryInput();
    withSym[Symbol('extra')] = 1;
    assert.throws(() => evaluateProposalInventory(withSym), InvalidInventoryInputError);

    const customProto = Object.assign(Object.create({ inherited: true }), createSyntheticProposalInventoryInput());
    assert.throws(() => evaluateProposalInventory(customProto), InvalidInventoryInputError);

    const extraNested = createSyntheticProposalInventoryInput();
    extraNested.receipts[0].witness.verified = true;
    assert.throws(() => evaluateProposalInventory(extraNested), InvalidInventoryInputError);

    const loneSurrogate = validJson.replace('SYNTHETIC_GAP_SENTINEL_DECLINED', '\\uD800');
    assert.throws(() => evaluateProposalInventoryJson(loneSurrogate), InvalidInventoryInputError);
    assert.equal(runCli(loneSurrogate).status, 2);
  });

  test('R1-S2: purity, duplicate witness binding, case-variant duplicate receipt, empty inventory, and subtree/disposition contradictions', () => {
    // Deep-frozen input proves pure evaluation with zero mutation
    const deepFreeze = (obj) => {
      if (obj && typeof obj === 'object') {
        Object.freeze(obj);
        for (const val of Object.values(obj)) deepFreeze(val);
      }
      return obj;
    };
    const frozenInput = deepFreeze(createSyntheticProposalInventoryInput());
    const frozenReport = evaluateProposalInventory(frozenInput);
    assert.equal(frozenReport.status, 'measured');
    assert.equal(frozenReport.passed, true);

    // Duplicate witness binding across the two eligible proposals
    const dupWitness = createSyntheticProposalInventoryInput();
    dupWitness.receipts[1].witness.digest = dupWitness.receipts[0].witness.digest;
    const rDupW = evaluateProposalInventory(dupWitness);
    assert.equal(rDupW.status, 'withheld');
    assert.equal(rDupW.denominators.creditedRepairCount, 0);
    assert.ok(rDupW.issues.some((i) => i.code === 'duplicate_witness_binding' && i.proposalId === 'timing-basis-label'));
    assert.ok(rDupW.issues.some((i) => i.code === 'duplicate_witness_binding' && i.proposalId === 'lesson-subject-matching'));

    // Case-variant duplicate receipt withdraws credit and fails exact set match
    const caseDup = createSyntheticProposalInventoryInput();
    caseDup.receipts.push({
      ...createHistoricalAnchorReceipt('timing-basis-label'),
      proposalId: 'Timing-Basis-Label',
    });
    const rCaseDup = evaluateProposalInventory(caseDup);
    assert.equal(rCaseDup.status, 'withheld');
    assert.equal(rCaseDup.gates.inventoryIdSetComplete, false);
    assert.deepEqual(rCaseDup.identities.withdrawnCreditIds, ['timing-basis-label']);
    assert.ok(rCaseDup.issues.some((i) => i.code === 'duplicate_proposal_receipt' && i.proposalId === 'timing-basis-label'));
    assert.ok(rCaseDup.issues.some((i) => i.code === 'unexpected_proposal_receipt' && i.proposalId === 'Timing-Basis-Label'));

    // Duplicate excluded receipt withholds while reporting each identity once
    const dupExcl = createSyntheticProposalInventoryInput();
    dupExcl.receipts.push(createExcludedProposalReceipt('declined'));
    const rDupExcl = evaluateProposalInventory(dupExcl);
    assert.equal(rDupExcl.status, 'withheld');
    assert.equal(rDupExcl.proposals.length, 4);
    assert.equal(rDupExcl.gates.inventoryIdSetComplete, false);
    assert.ok(rDupExcl.issues.some((i) => i.code === 'duplicate_proposal_receipt' && i.proposalId === 'declined'));

    // Empty inventory withholds
    const emptyInv = createReferenceInventoryV1({ entries: [] });
    const emptyInput = createSyntheticProposalInventoryInput({
      inventory: emptyInv,
      inventoryDigest: inventoryDigest(emptyInv),
      referenceCount: 4,
      receipts: [],
    });
    const rEmpty = evaluateProposalInventory(emptyInput);
    assert.equal(rEmpty.status, 'withheld');
    assert.ok(rEmpty.issues.some((i) => i.code === 'empty_inventory'));

    // Timing invariant break (absoluteA tampered) treated as non-behavioral failure
    const badTimingInv = createSyntheticProposalInventoryInput();
    badTimingInv.receipts[0].witness.original.observed.elapsedMs.absoluteA = 299999;
    const rBadTiming = evaluateProposalInventory(badTimingInv);
    assert.equal(rBadTiming.status, 'withheld');
    assert.deepEqual(rBadTiming.identities.withdrawnCreditIds, ['timing-basis-label']);
    assert.ok(rBadTiming.issues.some((i) => i.code === 'non_behavioral_probe_failure' && i.proposalId === 'timing-basis-label'));

    // Contradictory disposition: claims 'repaired' while repaired probe still reproduces regression
    const liedRepaired = createSyntheticProposalInventoryInput();
    liedRepaired.receipts[0].witness.repaired = {
      status: 'expected-failure',
      reason: 'reproduced-expected-regression',
      exitCode: 0,
      observed: createTimingObserved('attempt_slot_span_ms'),
    };
    const rLied = evaluateProposalInventory(liedRepaired);
    assert.equal(rLied.status, 'withheld');
    assert.deepEqual(rLied.identities.withdrawnCreditIds, ['timing-basis-label']);
    assert.ok(rLied.issues.some((i) => i.code === 'proposal_not_fixed' && i.proposalId === 'timing-basis-label'));
    assert.ok(rLied.issues.some((i) => i.code === 'receipt_disposition_mismatch' && i.proposalId === 'timing-basis-label'));

    // Mismatched skillSubtree on an incomplete eligible proposal is still caught
    const badIncSubtree = createSyntheticProposalInventoryInput({
      receipts: [
        createHistoricalAnchorReceipt('timing-basis-label'),
        {
          proposalId: 'lesson-subject-matching',
          disposition: 'incomplete',
          skillSubtree: 'plugins/mstack-benchmark/skills/mstack-benchmark',
          original: null,
          repaired: null,
          witness: null,
          evidenceGap: { code: 'pending-witness', reason: 'Pending.' },
        },
        createExcludedProposalReceipt('declined'),
        createExcludedProposalReceipt('unavailable'),
      ],
    });
    const rBadInc = evaluateProposalInventory(badIncSubtree);
    assert.equal(rBadInc.status, 'withheld');
    assert.ok(rBadInc.issues.some((i) => i.code === 'source_subtree_mismatch' && i.proposalId === 'lesson-subject-matching'));
  });

  test('R1-S2: pins canonical reference inventory v1 digest and rejects self-attested recomputed mutations', () => {
    assert.equal(typeof REFERENCE_INVENTORY_V1_DIGEST, 'string');
    assert.match(REFERENCE_INVENTORY_V1_DIGEST, /^[a-f0-9]{64}$/);
    assert.equal(REFERENCE_INVENTORY_V1_DIGEST, inventoryDigest(createReferenceInventoryV1()));

    // Mutate approvedOn and recompute digest
    const mutApproved = createReferenceInventoryV1({ approvedOn: '2026-12-17' });
    const rApproved = evaluateProposalInventory(
      createSyntheticProposalInventoryInput({
        inventory: mutApproved,
        inventoryDigest: inventoryDigest(mutApproved),
      }),
    );
    assert.equal(rApproved.status, 'withheld');
    assert.equal(rApproved.passed, false);
    assert.equal(rApproved.gates.inventorySnapshotVerified, false);
    assert.equal(rApproved.gates.readyFor13B, false);
    assert.equal(rApproved.denominators.creditedRepairCount, 0);
    assert.ok(rApproved.issues.some((i) => i.code === 'inventory_digest_unpinned'));

    // Mutate priorScopeDecision.decisionRef and recompute digest
    const mutRef = createReferenceInventoryV1();
    mutRef.entries[2].priorScopeDecision.decisionRef = 'scope-2026-12-16-declined-alt';
    const rRef = evaluateProposalInventory(
      createSyntheticProposalInventoryInput({
        inventory: mutRef,
        inventoryDigest: inventoryDigest(mutRef),
      }),
    );
    assert.equal(rRef.status, 'withheld');
    assert.equal(rRef.gates.inventorySnapshotVerified, false);
    assert.equal(rRef.gates.readyFor13B, false);
    assert.equal(rRef.denominators.creditedRepairCount, 0);
    assert.ok(rRef.issues.some((i) => i.code === 'inventory_digest_unpinned'));
    assert.ok(rRef.issues.some((i) => i.code === 'prior_scope_decision_mismatch' && i.proposalId === 'declined'));

    // Mutate priorScopeDecision.reason and recompute digest (must also never leak tampered text)
    const mutReason = createReferenceInventoryV1();
    mutReason.entries[3].priorScopeDecision.reason = 'TAMPERED_REASON_SENTINEL altered after approval.';
    const mutReasonInput = createSyntheticProposalInventoryInput({
      inventory: mutReason,
      inventoryDigest: inventoryDigest(mutReason),
    });
    const rReason = evaluateProposalInventory(mutReasonInput);
    assert.equal(rReason.status, 'withheld');
    assert.equal(rReason.gates.inventorySnapshotVerified, false);
    assert.equal(rReason.gates.readyFor13B, false);
    assert.equal(rReason.denominators.creditedRepairCount, 0);
    assert.ok(rReason.issues.some((i) => i.code === 'inventory_digest_unpinned'));
    assert.ok(rReason.issues.some((i) => i.code === 'prior_scope_decision_mismatch' && i.proposalId === 'unavailable'));
    assert.equal(JSON.stringify(rReason).includes('TAMPERED_REASON_SENTINEL'), false);

    const cliReason = runCli(JSON.stringify(mutReasonInput));
    assert.equal(cliReason.status, 1);
    assert.equal(cliReason.stderr, '');
    assert.deepEqual(JSON.parse(cliReason.stdout), rReason);
  });

  test('R1-S2: rejects post-approval, duplicate, and swapped priorScopeDecision on both exclusions', () => {
    // Post-approval exclusion on declined (2090-01-01 > 2026-12-16) with recomputed digest
    const postDeclined = createReferenceInventoryV1();
    postDeclined.entries.find((e) => e.id === 'declined').priorScopeDecision.decidedOn = '2090-01-01';
    const rPostDeclined = evaluateProposalInventory(
      createSyntheticProposalInventoryInput({
        inventory: postDeclined,
        inventoryDigest: inventoryDigest(postDeclined),
      }),
    );
    assert.equal(rPostDeclined.status, 'withheld');
    assert.equal(rPostDeclined.gates.readyFor13B, false);
    assert.ok(rPostDeclined.issues.some((i) => i.code === 'post_approval_scope_decision' && i.proposalId === 'declined'));

    // Post-approval exclusion on unavailable (2027-01-01 > 2026-12-16) with recomputed digest
    const postUnavail = createReferenceInventoryV1();
    postUnavail.entries.find((e) => e.id === 'unavailable').priorScopeDecision.decidedOn = '2027-01-01';
    const rPostUnavail = evaluateProposalInventory(
      createSyntheticProposalInventoryInput({
        inventory: postUnavail,
        inventoryDigest: inventoryDigest(postUnavail),
      }),
    );
    assert.equal(rPostUnavail.status, 'withheld');
    assert.equal(rPostUnavail.gates.readyFor13B, false);
    assert.ok(rPostUnavail.issues.some((i) => i.code === 'post_approval_scope_decision' && i.proposalId === 'unavailable'));

    // Earlier approvedOn (2026-12-15 < 2026-12-16) flags both exclusions as post-approval
    const earlierApproved = createReferenceInventoryV1({ approvedOn: '2026-12-15' });
    const rEarlier = evaluateProposalInventory(
      createSyntheticProposalInventoryInput({
        inventory: earlierApproved,
        inventoryDigest: inventoryDigest(earlierApproved),
      }),
    );
    assert.equal(rEarlier.status, 'withheld');
    assert.ok(rEarlier.issues.some((i) => i.code === 'post_approval_scope_decision' && i.proposalId === 'declined'));
    assert.ok(rEarlier.issues.some((i) => i.code === 'post_approval_scope_decision' && i.proposalId === 'unavailable'));

    // Duplicate priorScopeDecision decisionRef (case-insensitive) across exclusions
    const dupDecision = createReferenceInventoryV1();
    const dEntry = dupDecision.entries.find((e) => e.id === 'declined');
    const uEntry = dupDecision.entries.find((e) => e.id === 'unavailable');
    uEntry.priorScopeDecision.decisionRef = dEntry.priorScopeDecision.decisionRef.toUpperCase();
    const rDupDec = evaluateProposalInventory(
      createSyntheticProposalInventoryInput({
        inventory: dupDecision,
        inventoryDigest: inventoryDigest(dupDecision),
      }),
    );
    assert.equal(rDupDec.status, 'withheld');
    assert.ok(rDupDec.issues.some((i) => i.code === 'duplicate_prior_scope_decision' && i.proposalId === 'declined'));
    assert.ok(rDupDec.issues.some((i) => i.code === 'duplicate_prior_scope_decision' && i.proposalId === 'unavailable'));

    // Swapped priorScopeDecision between declined and unavailable
    const swappedDec = createReferenceInventoryV1();
    const sd = swappedDec.entries.find((e) => e.id === 'declined');
    const su = swappedDec.entries.find((e) => e.id === 'unavailable');
    [sd.priorScopeDecision, su.priorScopeDecision] = [su.priorScopeDecision, sd.priorScopeDecision];
    const rSwapDec = evaluateProposalInventory(
      createSyntheticProposalInventoryInput({
        inventory: swappedDec,
        inventoryDigest: inventoryDigest(swappedDec),
      }),
    );
    assert.equal(rSwapDec.status, 'withheld');
    assert.ok(rSwapDec.issues.some((i) => i.code === 'prior_scope_decision_mismatch' && i.proposalId === 'declined'));
    assert.ok(rSwapDec.issues.some((i) => i.code === 'prior_scope_decision_mismatch' && i.proposalId === 'unavailable'));
  });

  test('R1-S2: binds witness id and digest to each pinned anchor and rejects invented or swapped witnesses', () => {
    for (const anchor of HISTORICAL_REGRESSIONS) {
      const refEntry = REFERENCE_INVENTORY_V1.entries.find((e) => e.id === anchor.id);
      assert.equal(typeof refEntry.expectedWitnessId, 'string');
      assert.match(refEntry.expectedWitnessDigest, /^[a-f0-9]{64}$/);

      // Invented unique witness.id only
      const inventedId = createSyntheticProposalInventoryInput();
      inventedId.receipts.find((r) => r.proposalId === anchor.id).witness.id = `invented-unique-${anchor.id}`;
      const rId = evaluateProposalInventory(inventedId);
      assert.equal(rId.status, 'withheld');
      assert.equal(rId.gates.regressionSuiteVerified, false);
      assert.equal(rId.gates.readyFor13B, false);
      assert.equal(rId.denominators.creditedRepairCount, 1);
      assert.deepEqual(rId.identities.withdrawnCreditIds, [anchor.id]);
      assert.ok(rId.issues.some((i) => i.code === 'witness_identity_mismatch' && i.proposalId === anchor.id));

      // Tampered witness.digest only
      const tamperedDigest = createSyntheticProposalInventoryInput();
      tamperedDigest.receipts.find((r) => r.proposalId === anchor.id).witness.digest = sha256Hex('x');
      const rDig = evaluateProposalInventory(tamperedDigest);
      assert.equal(rDig.status, 'withheld');
      assert.equal(rDig.gates.regressionSuiteVerified, false);
      assert.equal(rDig.gates.readyFor13B, false);
      assert.equal(rDig.denominators.creditedRepairCount, 1);
      assert.deepEqual(rDig.identities.withdrawnCreditIds, [anchor.id]);
      assert.ok(rDig.issues.some((i) => i.code === 'witness_identity_mismatch' && i.proposalId === anchor.id));
    }

    // Swapping witness id and digest between the two anchors (keeping each anchor's own probes)
    const swappedIds = createSyntheticProposalInventoryInput();
    const tRec = swappedIds.receipts.find((r) => r.proposalId === 'timing-basis-label');
    const lRec = swappedIds.receipts.find((r) => r.proposalId === 'lesson-subject-matching');
    [tRec.witness.id, lRec.witness.id] = [lRec.witness.id, tRec.witness.id];
    [tRec.witness.digest, lRec.witness.digest] = [lRec.witness.digest, tRec.witness.digest];
    const rSwapIds = evaluateProposalInventory(swappedIds);
    assert.equal(rSwapIds.status, 'withheld');
    assert.equal(rSwapIds.denominators.creditedRepairCount, 0);
    assert.deepEqual(rSwapIds.identities.withdrawnCreditIds, ['lesson-subject-matching', 'timing-basis-label']);
    assert.ok(rSwapIds.issues.some((i) => i.code === 'witness_identity_mismatch' && i.proposalId === 'timing-basis-label'));
    assert.ok(rSwapIds.issues.some((i) => i.code === 'witness_identity_mismatch' && i.proposalId === 'lesson-subject-matching'));

    // Swapping entire witness objects between the two anchors
    const swappedFull = createSyntheticProposalInventoryInput();
    const tfRec = swappedFull.receipts.find((r) => r.proposalId === 'timing-basis-label');
    const lfRec = swappedFull.receipts.find((r) => r.proposalId === 'lesson-subject-matching');
    [tfRec.witness, lfRec.witness] = [lfRec.witness, tfRec.witness];
    const rSwapFull = evaluateProposalInventory(swappedFull);
    assert.equal(rSwapFull.status, 'withheld');
    assert.equal(rSwapFull.denominators.creditedRepairCount, 0);
    assert.deepEqual(rSwapFull.identities.withdrawnCreditIds, ['lesson-subject-matching', 'timing-basis-label']);
    assert.ok(rSwapFull.issues.some((i) => i.code === 'witness_identity_mismatch' && i.proposalId === 'timing-basis-label'));
    assert.ok(rSwapFull.issues.some((i) => i.code === 'witness_identity_mismatch' && i.proposalId === 'lesson-subject-matching'));
  });

  test('CLI internal exception: withholds with exit 1 and minimal JSON report without leaking details', () => {
    const malformed = runCli('{');
    assert.equal(malformed.status, 2);
    assert.equal(malformed.stdout, '');
    assert.equal(malformed.stderr, 'Invalid proposal inventory input.\n');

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
          "process.stdin[Symbol.asyncIterator] = () => { throw new Error('INTERNAL_BOOM_SENTINEL'); };",
        ),
        sentinel: 'INTERNAL_BOOM_SENTINEL',
      },
      {
        label: 'evaluator crash on valid JSON',
        res: runInjectedCrash(
          "Date.prototype.getUTCFullYear = () => { throw new Error('EVAL_BOOM_SENTINEL'); };",
          JSON.stringify(createSyntheticProposalInventoryInput()),
        ),
        sentinel: 'EVAL_BOOM_SENTINEL',
      },
    ];

    for (const { label, res, sentinel } of crashCases) {
      assert.equal(res.status, 1, `${label}: expected exit 1`);
      assert.equal(res.stderr, 'Internal proposal inventory evaluation error.\n', `${label}: distinct stderr`);
      assert.notEqual(res.stderr, malformed.stderr);
      assert.equal(res.stdout.includes(sentinel), false, `${label}: stdout must not leak error details`);
      assert.equal(res.stderr.includes(sentinel), false, `${label}: stderr must not leak error details`);
      assert.equal(res.stdout.trim().split('\n').length, 1, `${label}: one JSON line on stdout`);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.version, INVENTORY_VERSION);
      assert.equal(parsed.policy, INVENTORY_POLICY_ID);
      assert.equal(parsed.status, 'withheld');
      assert.equal(parsed.passed, false);
      assert.equal(parsed.adoptionAuthorized, false);
      assert.equal(parsed.reconciliationDigest, null);
      assert.equal(parsed.gates.readyFor13B, false);
      assert.equal(parsed.gates.completeInventoryClaimAllowed, false);
      assert.deepEqual(parsed.issues, [{ code: 'internal_evaluation_error' }]);
    }
  });

  test('R1-S2: disposition mismatches and evidenceGap presence/absence withhold and withdraw credit', () => {
    // Declined receipt with disposition 'unavailable' -> receipt_disposition_mismatch
    const declMismatch = createSyntheticProposalInventoryInput();
    declMismatch.receipts.find((r) => r.proposalId === 'declined').disposition = 'unavailable';
    const rDeclMis = evaluateProposalInventory(declMismatch);
    assert.equal(rDeclMis.status, 'withheld');
    assert.equal(rDeclMis.passed, false);
    assert.equal(rDeclMis.gates.inventoryIdSetComplete, false);
    assert.equal(rDeclMis.gates.readyFor13B, false);
    assert.ok(
      rDeclMis.issues.some(
        (i) =>
          i.code === 'receipt_disposition_mismatch' &&
          i.proposalId === 'declined' &&
          i.expectedDisposition === 'declined' &&
          i.observedDisposition === 'unavailable',
      ),
    );

    // Eligible anchor receipt carrying excluded disposition -> receipt_disposition_mismatch + credit withdrawn
    const eligAsExcl = createSyntheticProposalInventoryInput();
    eligAsExcl.receipts.find((r) => r.proposalId === 'timing-basis-label').disposition = 'declined';
    const rEligExcl = evaluateProposalInventory(eligAsExcl);
    assert.equal(rEligExcl.status, 'withheld');
    assert.deepEqual(rEligExcl.identities.withdrawnCreditIds, ['timing-basis-label']);
    assert.ok(
      rEligExcl.issues.some(
        (i) =>
          i.code === 'receipt_disposition_mismatch' &&
          i.proposalId === 'timing-basis-label' &&
          i.expectedDisposition === 'eligible' &&
          i.observedDisposition === 'declined',
      ),
    );

    // Eligible anchor claiming not-fixed while probes pass red-to-green -> receipt_disposition_mismatch
    const falseNotFixed = createSyntheticProposalInventoryInput();
    falseNotFixed.receipts.find((r) => r.proposalId === 'lesson-subject-matching').disposition = 'not-fixed';
    const rFalseNf = evaluateProposalInventory(falseNotFixed);
    assert.equal(rFalseNf.status, 'withheld');
    assert.deepEqual(rFalseNf.identities.withdrawnCreditIds, ['lesson-subject-matching']);
    assert.ok(
      rFalseNf.issues.some(
        (i) =>
          i.code === 'receipt_disposition_mismatch' &&
          i.proposalId === 'lesson-subject-matching' &&
          i.expectedDisposition === 'repaired' &&
          i.observedDisposition === 'not-fixed',
      ),
    );

    // Excluded receipt with evidenceGap: null -> missing_evidence_gap
    const exclNoGap = createSyntheticProposalInventoryInput();
    exclNoGap.receipts.find((r) => r.proposalId === 'declined').evidenceGap = null;
    const rExclNoGap = evaluateProposalInventory(exclNoGap);
    assert.equal(rExclNoGap.status, 'withheld');
    assert.equal(rExclNoGap.gates.inventoryIdSetComplete, false);
    assert.equal(rExclNoGap.gates.readyFor13B, false);
    assert.ok(rExclNoGap.issues.some((i) => i.code === 'missing_evidence_gap' && i.proposalId === 'declined'));

    // Repaired anchor carrying an evidenceGap -> unexpected_evidence_gap + credit withdrawn + no text leak
    const repWithGap = createSyntheticProposalInventoryInput();
    repWithGap.receipts.find((r) => r.proposalId === 'timing-basis-label').evidenceGap = {
      code: 'stray-gap',
      reason: 'UNEXPECTED_GAP_SENTINEL must not leak.',
    };
    const rRepGap = evaluateProposalInventory(repWithGap);
    assert.equal(rRepGap.status, 'withheld');
    assert.equal(rRepGap.passed, false);
    assert.equal(rRepGap.gates.regressionSuiteVerified, false);
    assert.equal(rRepGap.gates.readyFor13B, false);
    assert.deepEqual(rRepGap.identities.withdrawnCreditIds, ['timing-basis-label']);
    assert.deepEqual(rRepGap.identities.creditedRepairIds, ['lesson-subject-matching']);
    assert.ok(rRepGap.issues.some((i) => i.code === 'unexpected_evidence_gap' && i.proposalId === 'timing-basis-label'));
    assert.equal(JSON.stringify(rRepGap).includes('UNEXPECTED_GAP_SENTINEL'), false);

    // Incomplete eligible receipt with evidenceGap: null -> missing_evidence_gap + credit withdrawn
    const incNoGap = createSyntheticProposalInventoryInput({
      receipts: [
        createHistoricalAnchorReceipt('timing-basis-label'),
        {
          proposalId: 'lesson-subject-matching',
          disposition: 'incomplete',
          skillSubtree: 'plugins/mstack-learn/skills/mstack-learn',
          original: null,
          repaired: null,
          witness: null,
          evidenceGap: null,
        },
        createExcludedProposalReceipt('declined'),
        createExcludedProposalReceipt('unavailable'),
      ],
    });
    const rIncNoGap = evaluateProposalInventory(incNoGap);
    assert.equal(rIncNoGap.status, 'withheld');
    assert.equal(rIncNoGap.passed, false);
    assert.equal(rIncNoGap.gates.readyFor13B, false);
    assert.deepEqual(rIncNoGap.identities.incompleteIds, []);
    assert.deepEqual(rIncNoGap.identities.withdrawnCreditIds, ['lesson-subject-matching']);
    assert.deepEqual(rIncNoGap.identities.creditedRepairIds, ['timing-basis-label']);
    const incRec = rIncNoGap.proposals.find((p) => p.id === 'lesson-subject-matching');
    assert.equal(incRec.status, 'credit-withdrawn');
    assert.equal(incRec.credited, false);
    assert.equal(incRec.creditWithdrawn, true);
    assert.ok(rIncNoGap.issues.some((i) => i.code === 'missing_evidence_gap' && i.proposalId === 'lesson-subject-matching'));
    assert.ok(
      rIncNoGap.issues.some((i) => i.code === 'incomplete_eligible_proposal' && i.proposalId === 'lesson-subject-matching'),
    );
  });

  test('11F behavioral constants align with frozen expectations in replay.mjs', () => {
    const timingExpected = probeTimingBasisLabel(null).expected;
    const lessonExpected = probeLessonSubjectMatching(null).expected;

    const timingOrigObs = {
      schemaVersion: timingExpected.schemaVersion,
      verdict: timingExpected.verdict,
      elapsedMs: {
        basis: timingExpected.regressionElapsedMsBasis,
        absoluteA: timingExpected.elapsedMsAbsoluteA,
        absoluteB: timingExpected.elapsedMsAbsoluteB,
        unavailableReason: null,
      },
      gateElapsedMs: {
        basis: timingExpected.gateElapsedMsBasis,
        absoluteA: timingExpected.elapsedMsAbsoluteA,
        absoluteB: timingExpected.elapsedMsAbsoluteB,
      },
    };
    const timingRepObs = {
      ...timingOrigObs,
      elapsedMs: {
        ...timingOrigObs.elapsedMs,
        basis: timingExpected.repairedElapsedMsBasis,
      },
    };
    const lessonOrigObs = {
      subjectQuery: {
        status: 'ok',
        reason: lessonExpected.subjectExpectedReason,
        overBudgetId: null,
        lessonIds: [...lessonExpected.subjectExpectedIds],
      },
      adviceOnlyQuery: {
        status: 'ok',
        reason: lessonExpected.regressionAdviceOnlyReason,
        overBudgetId: null,
        lessonIds: [...lessonExpected.regressionAdviceOnlyIds],
      },
    };
    const lessonRepObs = {
      subjectQuery: { ...lessonOrigObs.subjectQuery },
      adviceOnlyQuery: {
        status: 'ok',
        reason: lessonExpected.repairedAdviceOnlyReason,
        overBudgetId: null,
        lessonIds: [...lessonExpected.repairedAdviceOnlyIds],
      },
    };

    assert.deepEqual(createTimingObserved(timingExpected.regressionElapsedMsBasis), timingOrigObs);
    assert.deepEqual(createTimingObserved(timingExpected.repairedElapsedMsBasis), timingRepObs);
    assert.deepEqual(createLessonObserved(true), lessonOrigObs);
    assert.deepEqual(createLessonObserved(false), lessonRepObs);

    const fromReplay = createSyntheticProposalInventoryInput();
    const tRec = fromReplay.receipts.find((r) => r.proposalId === 'timing-basis-label');
    tRec.witness.original.observed = timingOrigObs;
    tRec.witness.repaired.observed = timingRepObs;
    const lRec = fromReplay.receipts.find((r) => r.proposalId === 'lesson-subject-matching');
    lRec.witness.original.observed = lessonOrigObs;
    lRec.witness.repaired.observed = lessonRepObs;

    const report = evaluateProposalInventory(fromReplay);
    assert.equal(report.status, 'measured');
    assert.equal(report.passed, true);
    assert.equal(report.denominators.creditedRepairCount, 2);

    // Perturbing a replay-derived constant (elapsedMsAbsoluteB) causes withhold
    const drifted = createSyntheticProposalInventoryInput();
    drifted.receipts.find((r) => r.proposalId === 'timing-basis-label').witness.repaired.observed.elapsedMs.absoluteB =
      timingExpected.elapsedMsAbsoluteB + 1;
    const rDrifted = evaluateProposalInventory(drifted);
    assert.equal(rDrifted.status, 'withheld');
    assert.ok(rDrifted.issues.some((i) => i.code === 'non_behavioral_probe_failure' && i.proposalId === 'timing-basis-label'));
  });

  test('Test runner registration: runs tests under supported runner modes and stays silent on reusable fixture import', () => {
    // Plain module import must export fixtures without registering tests
    const importOut = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        [
          "import { createSyntheticProposalInventoryInput } from './scripts/tests/quality-proposal-inventory.test.mjs';",
          'const input = createSyntheticProposalInventoryInput();',
          'process.stdout.write(JSON.stringify({ entries: input.inventory.entries.length, receipts: input.receipts.length }));',
        ].join('\n'),
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
    assert.deepEqual(JSON.parse(importOut), { entries: 4, receipts: 4 });

    if (process.env.MSTACK_SKIP_SELF_ISOLATION_TEST === '1') {
      return;
    }

    const childEnv = { ...process.env, MSTACK_SKIP_SELF_ISOLATION_TEST: '1' };
    delete childEnv.NODE_TEST_CONTEXT;

    // Multi-file --test-isolation=none (Node 22.8+) must register and run this suite alongside a temporary sibling test
    if (process.allowedNodeEnvironmentFlags.has('--test-isolation')) {
      const siblingTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-inv-sibling-'));
      try {
        const siblingPath = path.join(siblingTmpDir, 'sibling.test.mjs');
        fs.writeFileSync(
          siblingPath,
          [
            "import test from 'node:test';",
            "import assert from 'node:assert/strict';",
            "test('sibling-smoke', () => { assert.equal(1 + 1, 2); });",
            '',
          ].join('\n'),
        );
        const isoOut = execFileSync(
          process.execPath,
          [
            '--test',
            '--test-isolation=none',
            '--test-reporter=spec',
            siblingPath,
            fileURLToPath(import.meta.url),
          ],
          {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            env: childEnv,
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        );
        assert.match(isoOut, /sibling-smoke/);
        assert.match(isoOut, /R1-S1: valid 4-record reference inventory v1 reconciles/);
        assert.match(isoOut, /R1-S2: binds witness id and digest to each pinned anchor/);
      } finally {
        fs.rmSync(siblingTmpDir, { recursive: true, force: true });
      }
    }

    // Importing from another test file under node --test must NOT register this file's tests
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-inv-importer-'));
    try {
      const importerPath = path.join(tmpDir, 'importer.test.mjs');
      const targetUrl = pathToFileURL(fileURLToPath(import.meta.url)).href;
      fs.writeFileSync(
        importerPath,
        [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          `import { createSyntheticProposalInventoryInput } from ${JSON.stringify(targetUrl)};`,
          "test('importer-only', () => { assert.equal(createSyntheticProposalInventoryInput().receipts.length, 4); });",
          '',
        ].join('\n'),
      );
      const importerOut = execFileSync(
        process.execPath,
        ['--test', '--test-reporter=spec', importerPath],
        { cwd: REPO_ROOT, encoding: 'utf8', env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      assert.match(importerOut, /importer-only/);
      assert.match(importerOut, /tests 1\b/);
      assert.equal(importerOut.includes('R1-S1: valid 4-record reference inventory v1 reconciles'), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
}
