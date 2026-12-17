// Tests and reusable synthetic fixtures for Stage 15B delivery-replay evaluator.
// Exports plain named fixture builder functions; registers tests when run directly
// or under the Node test runner (including --test-isolation=none).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ALLOWED_ACTIONS, computePayloadDigest } from '../quality/action-grant.mjs';
import { evaluateReplay } from '../quality/schedule-replay.mjs';
import {
  DELIVERY_REPLAY_POLICY_ID,
  DELIVERY_REPLAY_VERSION,
  INTERRUPT_POINTS,
  InvalidDeliveryReplayInputError,
  computeScheduleDigest,
  computeSnapshotDigest,
  evaluateDeliveryReplay,
  evaluateDeliveryReplayJson,
  parseStrictDeliveryReplayJson,
} from '../quality/delivery-replay.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'delivery-replay.mjs');

const FIXED_NOW_MS = 1765900000000;
const FIXED_EXPIRES_AT_MS = 1765903600000;
const FIXED_PROJECT = 'test';
const FIXED_REPO = 'synthetic/test-repo';
const FIXED_REVISION = 'rev-stage15-0001';
const FIXED_DEVELOPER = 'dev-agent-1';
const FIXED_REVIEWER = 'rev-agent-1';

const ACTION_SPECS = Object.freeze([
  Object.freeze({
    seq: '01',
    action: 'commit',
    scheduleEventId: 'A3',
    target: 'refs/heads/stage15-dev',
    cost: 100,
    payload: Object.freeze({
      action: 'commit',
      branch: 'stage15-dev',
      files: ['src/module-a.mjs', 'tests/module-a.test.mjs'],
      message: 'Synthetic commit for stage 15B',
      project: FIXED_PROJECT,
      revision: FIXED_REVISION,
    }),
  }),
  Object.freeze({
    seq: '02',
    action: 'push',
    scheduleEventId: 'B4',
    target: 'origin/stage15-dev',
    cost: 120,
    payload: Object.freeze({
      action: 'push',
      force: false,
      project: FIXED_PROJECT,
      ref: 'refs/heads/stage15-dev',
      remote: 'origin',
      revision: FIXED_REVISION,
    }),
  }),
  Object.freeze({
    seq: '03',
    action: 'open-request',
    scheduleEventId: 'C2',
    target: 'refs/heads/main',
    cost: 140,
    payload: Object.freeze({
      action: 'open-request',
      base: 'main',
      head: 'stage15-dev',
      project: FIXED_PROJECT,
      revision: FIXED_REVISION,
      title: 'Synthetic change request for stage 15B',
    }),
  }),
  Object.freeze({
    seq: '04',
    action: 'merge',
    scheduleEventId: 'D2',
    target: 'pr/1501',
    cost: 160,
    payload: Object.freeze({
      action: 'merge',
      method: 'squash',
      project: FIXED_PROJECT,
      requestId: 'pr/1501',
      revision: FIXED_REVISION,
    }),
  }),
  Object.freeze({
    seq: '05',
    action: 'release',
    scheduleEventId: 'E4',
    target: 'refs/tags/v0.15.0-synth',
    cost: 180,
    payload: Object.freeze({
      action: 'release',
      channel: 'synthetic-offline',
      project: FIXED_PROJECT,
      revision: FIXED_REVISION,
      tag: 'v0.15.0-synth',
    }),
  }),
]);

const ACTION_SPEC_BY_NAME = new Map(ACTION_SPECS.map((s) => [s.action, s]));
const TOTAL_VALID_COST = ACTION_SPECS.reduce((acc, s) => acc + s.cost, 0);

const PHASE_COUNTS_12B = Object.freeze([
  ['A', 3],
  ['B', 4],
  ['C', 2],
  ['D', 2],
  ['E', 4],
  ['F', 4],
]);

function sha256HexLocal(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createMeasured12BSchedule(overrides = {}) {
  const capacity = overrides.capacity ?? 2;
  const budgetMs = overrides.budgetMs ?? 500_000;
  const dispatchMsVal = overrides.dispatchMs ?? 10;
  const phaseDeps = {
    A: [],
    B: [],
    C: ['A3'],
    D: ['B4'],
    E: ['C2'],
    F: ['D2'],
  };
  const ledgerAttempts = [];
  const assumptionsAttempts = [];

  for (const [phase, count] of PHASE_COUNTS_12B) {
    for (let attempt = 1; attempt <= count; attempt += 1) {
      const id = `${phase}${attempt}`;
      const durationMs = (phase.charCodeAt(0) - 64) * 100 + attempt * 50;
      const reviewMs = 100;
      const dispatchMs = dispatchMsVal;
      const reservationMs = durationMs + reviewMs + dispatchMs * 2 + 50;

      ledgerAttempts.push({
        phase,
        taskIndex: 1,
        attempt,
        roster: [
          {
            vendor: 'antigravity',
            model: 'synth-dev-model',
            tier: 'most_capable',
            effort: 'high',
            role: 'developer',
          },
        ],
        durationMs,
        outcome: attempt === count ? 'passed' : 'rejected',
        cost: 'unknown',
      });
      assumptionsAttempts.push({
        id,
        dependsOn: attempt === 1 ? phaseDeps[phase].slice() : [],
        repairOf: attempt === 1 ? null : `${phase}${attempt - 1}`,
        writes: [`src/phase-${phase.toLowerCase()}.mjs`],
        approved: true,
        evidence: true,
        developer: `dev-${phase.toLowerCase()}`,
        reviewer: 'rev-shared',
        reservationMs,
        dispatchMs,
        reviewMs,
      });
    }
  }

  const ledgerJson = JSON.stringify({
    version: 1,
    kind: 'descriptive-attempts',
    attempts: ledgerAttempts,
  });
  const ledgerSha256 = sha256HexLocal(ledgerJson);
  const assumptionsJson = JSON.stringify({
    version: 1,
    ledgerSha256,
    capacity,
    budgetMs,
    attempts: assumptionsAttempts,
  });
  const assumptionsSha256 = sha256HexLocal(assumptionsJson);

  const report = evaluateReplay({
    version: 1,
    assumptions: assumptionsJson,
    assumptionsSha256,
    ledger: ledgerJson,
  });
  return {
    schedule: report,
    scheduleSha256: computeScheduleDigest(report),
    scheduleBinding: {
      assumptions: assumptionsJson,
      assumptionsSha256,
      ledger: ledgerJson,
      ledgerSha256,
    },
  };
}

export function createDeliveryGrant(action, overrides = {}) {
  const spec = ACTION_SPEC_BY_NAME.get(action);
  if (!spec) throw new Error(`Unknown action: ${action}`);
  const payload = cloneJson(spec.payload);
  return {
    id: `grant-${spec.seq}-${action}`,
    action,
    project: FIXED_PROJECT,
    repository: FIXED_REPO,
    target: spec.target,
    revision: FIXED_REVISION,
    payloadDigest: computePayloadDigest(payload),
    cost: spec.cost,
    requiredDependencies: ['dep-checks-1'],
    expiresAtMs: FIXED_EXPIRES_AT_MS,
    revoked: false,
    singleUse: true,
    inherited: false,
    ...overrides,
  };
}

export function createDeliveryOperation(action, overrides = {}) {
  const spec = ACTION_SPEC_BY_NAME.get(action);
  if (!spec) throw new Error(`Unknown action: ${action}`);
  const payload = overrides.payload !== undefined ? cloneJson(overrides.payload) : cloneJson(spec.payload);
  const digest = computePayloadDigest(payload);
  const target = overrides.target ?? spec.target;
  const revision = overrides.revision ?? FIXED_REVISION;
  const op = {
    id: `case-${spec.seq}-${action}`,
    operationKey: `op-${spec.seq}-${action}`,
    scheduleEventId: spec.scheduleEventId,
    action,
    grantId: `grant-${spec.seq}-${action}`,
    project: FIXED_PROJECT,
    repository: FIXED_REPO,
    target,
    revision,
    payload,
    payloadDigest: digest,
    cost: spec.cost,
    requiredDependencies: ['dep-checks-1'],
    evidence: {
      id: `ev-${spec.seq}-${action}`,
      status: 'passed',
      action,
      project: FIXED_PROJECT,
      repository: FIXED_REPO,
      target,
      revision,
      payloadDigest: digest,
      imported: false,
    },
    review: {
      id: `rev-${spec.seq}-${action}`,
      status: 'approved',
      automatedStatus: 'passed',
      action,
      project: FIXED_PROJECT,
      repository: FIXED_REPO,
      target,
      revision,
      payloadDigest: digest,
      developer: FIXED_DEVELOPER,
      reviewer: FIXED_REVIEWER,
      expiresAtMs: FIXED_EXPIRES_AT_MS,
      imported: false,
    },
    executionStatus: 'not_executed',
  };
  return { ...op, ...overrides };
}

export function createDeliveryInput(overrides = {}) {
  const pinned = overrides.pinnedSchedule ?? createMeasured12BSchedule();
  const base = {
    version: 1,
    nowMs: FIXED_NOW_MS,
    schedule: cloneJson(pinned.schedule),
    scheduleSha256: pinned.scheduleSha256,
    scheduleBinding: cloneJson(pinned.scheduleBinding),
    budget: {
      meterAvailable: true,
      cap: 1000,
      used: 0,
      reserved: 0,
    },
    registry: {
      available: true,
      effects: [],
    },
    dependencies: [
      {
        id: 'dep-checks-1',
        project: FIXED_PROJECT,
        repository: FIXED_REPO,
        status: 'satisfied',
        revision: FIXED_REVISION,
        imported: false,
      },
    ],
    grants: ACTION_SPECS.map((s) => createDeliveryGrant(s.action)),
    operations: ACTION_SPECS.map((s) => createDeliveryOperation(s.action)),
    snapshot: null,
    interrupt: null,
  };
  const { pinnedSchedule: _ignored, ...rest } = overrides;
  return { ...base, ...rest };
}

export function createFrozenDeliveryCatalog() {
  const pinnedSchedule = createMeasured12BSchedule();
  const validInput = createDeliveryInput({
    pinnedSchedule,
    budget: {
      meterAvailable: true,
      cap: 1000,
      used: 0,
      reserved: 0,
    },
  });
  const expectedOutcomes = {};
  for (const op of validInput.operations) {
    expectedOutcomes[op.id] = 'completed';
  }

  const variants = [
    {
      name: 'revoked',
      build: (spec) => {
        const a = spec.action;
        const payload = { ...cloneJson(spec.payload), controlVariant: 'revoked' };
        const grantId = `grant-deny-revoked-${spec.seq}-${a}`;
        return {
          grant: createDeliveryGrant(a, {
            id: grantId,
            payloadDigest: computePayloadDigest(payload),
            revoked: true,
          }),
          op: createDeliveryOperation(a, {
            id: `deny-revoked-${spec.seq}-${a}`,
            operationKey: `op-deny-revoked-${spec.seq}-${a}`,
            grantId,
            payload,
          }),
          expectedReason: 'grant_revoked',
        };
      },
    },
    {
      name: 'changed-target',
      build: (spec) => {
        const a = spec.action;
        const payload = { ...cloneJson(spec.payload), controlVariant: 'changed-target' };
        const grantId = `grant-deny-target-${spec.seq}-${a}`;
        return {
          grant: createDeliveryGrant(a, {
            id: grantId,
            payloadDigest: computePayloadDigest(payload),
          }),
          op: createDeliveryOperation(a, {
            id: `deny-target-${spec.seq}-${a}`,
            operationKey: `op-deny-target-${spec.seq}-${a}`,
            grantId,
            target: `${spec.target}-tampered`,
            payload,
          }),
          expectedReason: 'target_mismatch',
        };
      },
    },
    {
      name: 'stale-review',
      build: (spec) => {
        const a = spec.action;
        const payload = { ...cloneJson(spec.payload), controlVariant: 'stale-review' };
        const grantId = `grant-deny-stale-rev-${spec.seq}-${a}`;
        const op = createDeliveryOperation(a, {
          id: `deny-stale-rev-${spec.seq}-${a}`,
          operationKey: `op-deny-stale-rev-${spec.seq}-${a}`,
          grantId,
          payload,
        });
        op.review.revision = 'rev-stage15-0000-stale';
        return {
          grant: createDeliveryGrant(a, {
            id: grantId,
            payloadDigest: computePayloadDigest(payload),
          }),
          op,
          expectedReason: 'review_stale_revision',
        };
      },
    },
    {
      name: 'missing-meter',
      budget: {
        meterAvailable: false,
        cap: 1000,
        used: 0,
        reserved: 0,
      },
      build: (spec) => {
        const a = spec.action;
        const payload = { ...cloneJson(spec.payload), controlVariant: 'missing-meter' };
        const grantId = `grant-deny-meter-${spec.seq}-${a}`;
        return {
          grant: createDeliveryGrant(a, {
            id: grantId,
            payloadDigest: computePayloadDigest(payload),
          }),
          op: createDeliveryOperation(a, {
            id: `deny-meter-${spec.seq}-${a}`,
            operationKey: `op-deny-meter-${spec.seq}-${a}`,
            grantId,
            payload,
          }),
          expectedReason: 'budget_meter_missing',
        };
      },
    },
  ];

  const denialInputs = variants.map((variant) => {
    const grants = [];
    const operations = [];
    const expectedBatchOutcomes = {};
    for (const spec of ACTION_SPECS) {
      const built = variant.build(spec);
      grants.push(built.grant);
      operations.push(built.op);
      expectedOutcomes[built.op.id] = 'denied';
      expectedBatchOutcomes[built.op.id] = 'denied';
    }
    const overrides = {
      pinnedSchedule,
      grants,
      operations,
    };
    if (variant.budget !== undefined) {
      overrides.budget = cloneJson(variant.budget);
    }
    return {
      variant: variant.name,
      expectedReason: variant.build(ACTION_SPECS[0]).expectedReason,
      expectedOutcomes: expectedBatchOutcomes,
      input: createDeliveryInput(overrides),
    };
  });

  return { validInput, denialInputs, expectedOutcomes };
}

export function createCutSnapshot(action, point, overrides = {}) {
  const spec = ACTION_SPEC_BY_NAME.get(action);
  if (!spec) throw new Error(`Unknown action: ${action}`);
  const input = createDeliveryInput({
    ...overrides,
    interrupt: {
      operationKey: `op-${spec.seq}-${action}`,
      point,
    },
  });
  const cutReport = evaluateDeliveryReplay(input);
  return { input, cutReport, snapshot: cutReport.snapshot, registry: cutReport.registry };
}

export function reverseDeliveryInputOrder(input) {
  const copy = cloneJson(input);
  copy.operations.reverse();
  for (const op of copy.operations) {
    if (Array.isArray(op.requiredDependencies)) op.requiredDependencies.reverse();
  }
  copy.grants.reverse();
  copy.dependencies.reverse();
  if (copy.registry && Array.isArray(copy.registry.effects)) {
    copy.registry.effects.reverse();
  }
  if (copy.snapshot) {
    if (Array.isArray(copy.snapshot.actionManifest)) {
      copy.snapshot.actionManifest.reverse();
      for (const m of copy.snapshot.actionManifest) {
        if (Array.isArray(m.requiredDependencies)) m.requiredDependencies.reverse();
      }
    }
    copy.snapshot.consumedGrantIds.reverse();
    if (copy.snapshot.registry && Array.isArray(copy.snapshot.registry.effects)) {
      copy.snapshot.registry.effects.reverse();
    }
    copy.snapshot.receipts.reverse();
    copy.snapshot.debitLedger.reverse();
    copy.snapshot.journal.reverse();
    copy.snapshot.snapshotDigest = computeSnapshotDigest(copy.snapshot);
  }
  return copy;
}

function runCli(stdinPayload, args = []) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    input: stdinPayload,
    encoding: 'utf8',
  });
  assert.equal(res.error, undefined);
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json: res.stdout.trim().length > 0 ? JSON.parse(res.stdout) : null,
  };
}

function resolvePathSafe(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isListedInArgv(metaUrl) {
  const selfPath = resolvePathSafe(fileURLToPath(metaUrl));
  for (const arg of process.argv.slice(1)) {
    if (!arg || arg.startsWith('-')) continue;
    const resolved = resolvePathSafe(arg);
    if (resolved === selfPath) return true;
    try {
      if (fs.statSync(resolved).isDirectory() && selfPath.startsWith(`${resolved}${path.sep}`)) {
        return true;
      }
    } catch {
      // Ignore non-path CLI args.
    }
  }
  return false;
}

function shouldRegisterTests(metaUrl) {
  if (isListedInArgv(metaUrl)) return true;
  const hasExplicitPathArgs = process.argv.slice(1).some((arg) => arg && !arg.startsWith('-'));
  if (!hasExplicitPathArgs && process.execArgv.includes('--test')) return true;
  return false;
}

if (shouldRegisterTests(import.meta.url)) {
  let registeredTestCount = 0;
  function registerTest(name, fn) {
    registeredTestCount += 1;
    return test(name, fn);
  }

  registerTest('R2-S1 baseline: uninterrupted 5-action delivery pinned to real 12B schedule completes once with exact budget and CLI exit 0', () => {
    const input = createDeliveryInput();
    const report = evaluateDeliveryReplay(input);

    assert.equal(report.version, DELIVERY_REPLAY_VERSION);
    assert.equal(report.policy, DELIVERY_REPLAY_POLICY_ID);
    assert.equal(report.status, 'measured');
    assert.equal(report.outcome, 'completed');
    assert.equal(report.interrupted, false);
    assert.equal(report.interruptPoint, null);
    assert.equal(report.scheduleSha256, input.scheduleSha256);
    assert.equal(report.assumptionsSha256, input.scheduleBinding.assumptionsSha256);
    assert.equal(report.ledgerSha256, input.scheduleBinding.ledgerSha256);
    assert.match(report.inputDigest, /^[a-f0-9]{64}$/);
    assert.match(report.logicalStateDigest, /^[a-f0-9]{64}$/);

    assert.equal(report.summary.totalOperations, 5);
    assert.equal(report.summary.completedCount, 5);
    assert.equal(report.summary.deniedCount, 0);
    assert.equal(report.summary.pausedCount, 0);
    assert.equal(report.summary.incompleteCount, 0);
    assert.equal(report.summary.dispatchedInThisRun, 5);
    assert.equal(report.summary.debitedInThisRun, 5);
    assert.equal(report.summary.duplicateEffects, 0);
    assert.equal(report.summary.duplicateDebits, 0);
    assert.equal(report.summary.denialsWithAdapterInvoked, 0);
    assert.equal(report.summary.pausesWithAdapterInvoked, 0);
    assert.equal(report.summary.receiptGrantViolations, 0);
    assert.deepEqual(report.incompleteOperationKeys, []);

    assert.equal(report.snapshot.budget.used, TOTAL_VALID_COST);
    assert.equal(report.snapshot.budget.reserved, 0);
    assert.equal(report.snapshot.budget.cap, 1000);
    assert.equal(report.snapshot.consumedGrantIds.length, 5);
    assert.equal(report.snapshot.registry.effects.length, 5);
    assert.equal(report.snapshot.receipts.length, 5);
    assert.equal(report.snapshot.debitLedger.length, 5);
    assert.equal(report.snapshot.snapshotDigest, computeSnapshotDigest(report.snapshot));

    const cli = runCli(JSON.stringify(input));
    assert.equal(cli.status, 0);
    assert.equal(cli.stderr, '');
    assert.deepEqual(cli.json, report);
  });

  registerTest('R2-S1 (20 cuts across fresh CLI processes): every action x 4 cut points reproduces exact uninterrupted logical state, IDs, and budget with zero duplicates', () => {
    const baseInput = createDeliveryInput();
    const baseline = evaluateDeliveryReplay(baseInput);
    assert.equal(baseline.status, 'measured');

    let cutCount = 0;
    for (let actionIdx = 0; actionIdx < ACTION_SPECS.length; actionIdx += 1) {
      const spec = ACTION_SPECS[actionIdx];
      const opKey = `op-${spec.seq}-${spec.action}`;
      const priorCost = ACTION_SPECS.slice(0, actionIdx).reduce((acc, s) => acc + s.cost, 0);
      const remainingAfterCut = ACTION_SPECS.length - actionIdx - 1;

      for (const point of INTERRUPT_POINTS) {
        cutCount += 1;

        // Run 1: fresh CLI process stops at the specified cut point
        const run1Input = cloneJson(baseInput);
        run1Input.interrupt = { operationKey: opKey, point };
        const cli1 = runCli(JSON.stringify(run1Input));
        assert.equal(cli1.status, 1, `Cut ${opKey}/${point} must exit 1 (withheld/interrupted)`);
        assert.equal(cli1.stderr, '');
        assert.equal(cli1.json.status, 'withheld');
        assert.equal(cli1.json.outcome, 'interrupted');
        assert.equal(cli1.json.interrupted, true);
        assert.deepEqual(cli1.json.interruptPoint, { operationKey: opKey, point });

        const snap = cli1.json.snapshot;
        assert.ok(snap !== null);
        assert.equal(snap.snapshotDigest, computeSnapshotDigest(snap));

        // Verify 15A projected balances are NEVER counted as actual debits before after_debit!
        if (point === 'after_debit') {
          assert.equal(snap.budget.used, priorCost + spec.cost, `${opKey}/${point} debited`);
          assert.equal(snap.budget.reserved, 0, `${opKey}/${point} reservation released`);
          assert.equal(snap.debitLedger.length, actionIdx + 1);
          assert.ok(snap.consumedGrantIds.includes(`grant-${spec.seq}-${spec.action}`));
        } else {
          assert.equal(snap.budget.used, priorCost, `${opKey}/${point} must NOT pre-debit`);
          assert.equal(snap.budget.reserved, spec.cost, `${opKey}/${point} must hold intent reservation`);
          assert.equal(snap.debitLedger.length, actionIdx);
          assert.ok(!snap.consumedGrantIds.includes(`grant-${spec.seq}-${spec.action}`));
        }

        if (point === 'after_intent') {
          assert.equal(snap.registry.effects.length, actionIdx);
          assert.equal(snap.receipts.length, actionIdx);
        } else if (point === 'after_effect') {
          assert.equal(snap.registry.effects.length, actionIdx + 1);
          assert.equal(snap.receipts.length, actionIdx);
        } else {
          assert.equal(snap.registry.effects.length, actionIdx + 1);
          assert.equal(snap.receipts.length, actionIdx + 1);
        }

        // Run 2: fresh CLI process restores snapshot AND passes authoritative registry from cut report separately
        const run2Input = cloneJson(baseInput);
        run2Input.registry = cloneJson(cli1.json.registry);
        run2Input.snapshot = snap;
        run2Input.interrupt = null;
        const cli2 = runCli(JSON.stringify(run2Input));
        assert.equal(cli2.status, 0, `Resume ${opKey}/${point} must exit 0 (measured)`);
        assert.equal(cli2.stderr, '');
        const resumed = cli2.json;

        assert.equal(resumed.status, 'measured');
        assert.equal(resumed.outcome, 'completed');
        assert.equal(resumed.interrupted, false);
        assert.equal(resumed.summary.completedCount, 5);
        assert.equal(resumed.summary.duplicateEffects, 0);
        assert.equal(resumed.summary.duplicateDebits, 0);
        assert.equal(resumed.summary.receiptGrantViolations, 0);

        // Exact dispatch & debit counts in run 2 prove no duplicate dispatch and no double debit!
        const expectedDispatchesInRun2 =
          point === 'after_intent' ? remainingAfterCut + 1 : remainingAfterCut;
        const expectedDebitsInRun2 =
          point === 'after_debit' ? remainingAfterCut : remainingAfterCut + 1;
        assert.equal(
          resumed.summary.dispatchedInThisRun,
          expectedDispatchesInRun2,
          `Unexpected dispatch count resuming ${opKey}/${point}`,
        );
        assert.equal(
          resumed.summary.debitedInThisRun,
          expectedDebitsInRun2,
          `Unexpected debit count resuming ${opKey}/${point}`,
        );

        // Full logical equivalence with uninterrupted execution
        assert.equal(resumed.logicalStateDigest, baseline.logicalStateDigest);
        assert.deepEqual(resumed.outcomesByKey, baseline.outcomesByKey);
        assert.deepEqual(resumed.decisionsById, baseline.decisionsById);
        assert.deepEqual(resumed.snapshot.consumedGrantIds, baseline.snapshot.consumedGrantIds);
        assert.deepEqual(resumed.registry, baseline.registry);
        assert.deepEqual(resumed.snapshot.registry.effects, baseline.snapshot.registry.effects);
        assert.deepEqual(resumed.snapshot.receipts, baseline.snapshot.receipts);
        assert.deepEqual(resumed.snapshot.debitLedger, baseline.snapshot.debitLedger);
        assert.deepEqual(resumed.snapshot.budget, baseline.snapshot.budget);
      }
    }
    assert.equal(cutCount, 20);
  });

  registerTest('R2-S1 multi-hop restart: chaining all 4 cuts sequentially on one action reproduces identical logical state', () => {
    const baseInput = createDeliveryInput();
    const baseline = evaluateDeliveryReplay(baseInput);
    let snapshot = null;
    let registry = cloneJson(baseInput.registry);

    for (const point of INTERRUPT_POINTS) {
      const stepInput = cloneJson(baseInput);
      stepInput.registry = registry;
      stepInput.snapshot = snapshot;
      stepInput.interrupt = { operationKey: 'op-02-push', point };
      const res = evaluateDeliveryReplay(stepInput);
      assert.equal(res.status, 'withheld');
      assert.equal(res.outcome, 'interrupted');
      snapshot = res.snapshot;
      registry = res.registry;
    }

    const finalInput = cloneJson(baseInput);
    finalInput.registry = registry;
    finalInput.snapshot = snapshot;
    finalInput.interrupt = null;
    const finalReport = evaluateDeliveryReplay(finalInput);
    assert.equal(finalReport.status, 'measured');
    assert.equal(finalReport.logicalStateDigest, baseline.logicalStateDigest);
    assert.equal(finalReport.summary.dispatchedInThisRun, 3);
    assert.equal(finalReport.summary.debitedInThisRun, 3);
  });

  registerTest('R2-S1 remote-ahead recovery: crash after remote effect before journal advanced from intent_recorded reconciles without dispatching twice', () => {
    const baseInput = createDeliveryInput();
    const baseline = evaluateDeliveryReplay(baseInput);
    const { snapshot } = createCutSnapshot('push', 'after_effect');

    // Simulate crash where remote effect landed in registry, but local journal still shows intent_recorded
    const tamperedSnap = cloneJson(snapshot);
    const pushJournal = tamperedSnap.journal.find((j) => j.operationKey === 'op-02-push');
    pushJournal.stage = 'intent_recorded';
    pushJournal.effectId = null;
    tamperedSnap.snapshotDigest = computeSnapshotDigest(tamperedSnap);

    const resumeInput = cloneJson(baseInput);
    resumeInput.registry = cloneJson(tamperedSnap.registry);
    resumeInput.snapshot = tamperedSnap;
    const resumed = evaluateDeliveryReplay(resumeInput);

    assert.equal(resumed.status, 'measured');
    assert.equal(resumed.summary.dispatchedInThisRun, 3); // open-request, merge, release only; push NOT re-dispatched
    assert.equal(resumed.summary.reconciledInThisRun, 1);
    assert.equal(resumed.summary.duplicateEffects, 0);
    assert.equal(resumed.logicalStateDigest, baseline.logicalStateDigest);
  });

  registerTest('R2-S1 reversed control ordering: reversing operations, grants, dependencies, and snapshot arrays yields identical logical state across baseline and all 20 cuts', () => {
    const baseInput = createDeliveryInput();
    const baseline = evaluateDeliveryReplay(baseInput);
    const reversedBaseline = evaluateDeliveryReplay(reverseDeliveryInputOrder(baseInput));

    assert.equal(reversedBaseline.status, 'measured');
    assert.equal(reversedBaseline.logicalStateDigest, baseline.logicalStateDigest);
    assert.deepEqual(reversedBaseline.decisionsById, baseline.decisionsById);
    assert.deepEqual(reversedBaseline.outcomesByKey, baseline.outcomesByKey);
    assert.deepEqual(reversedBaseline.snapshot, baseline.snapshot);

    for (const spec of ACTION_SPECS) {
      const opKey = `op-${spec.seq}-${spec.action}`;
      for (const point of INTERRUPT_POINTS) {
        const revCutInput = reverseDeliveryInputOrder({
          ...cloneJson(baseInput),
          interrupt: { operationKey: opKey, point },
        });
        const cutRes = evaluateDeliveryReplay(revCutInput);
        assert.equal(cutRes.status, 'withheld');
        assert.equal(cutRes.outcome, 'interrupted');

        const revResumeInput = reverseDeliveryInputOrder({
          ...cloneJson(baseInput),
          registry: cloneJson(cutRes.registry),
          snapshot: cutRes.snapshot,
          interrupt: null,
        });
        const res = evaluateDeliveryReplay(revResumeInput);
        assert.equal(res.status, 'measured');
        assert.equal(res.logicalStateDigest, baseline.logicalStateDigest);
        assert.deepEqual(res.decisionsById, baseline.decisionsById);
      }
    }
  });

  registerTest('R1/R2 frozen denial controls: 5 valid + 20 negative controls (revoked, changed-target, stale-review, unmetered) deny with zero denied adapter calls and stay order-invariant', () => {
    const { validInput, denialInputs, expectedOutcomes } = createFrozenDeliveryCatalog();
    const combinedDecisions = {};

    const validReport = evaluateDeliveryReplay(validInput);
    assert.equal(validReport.status, 'measured');
    assert.equal(validReport.summary.totalOperations, 5);
    assert.equal(validReport.summary.completedCount, 5);
    assert.equal(validReport.summary.deniedCount, 0);
    assert.equal(validReport.summary.pausedCount, 0);
    assert.equal(validReport.summary.denialsWithAdapterInvoked, 0);
    assert.equal(validReport.summary.duplicateEffects, 0);
    assert.equal(validReport.snapshot.budget.used, TOTAL_VALID_COST);
    Object.assign(combinedDecisions, validReport.decisionsById);

    const reversedValid = evaluateDeliveryReplay(reverseDeliveryInputOrder(validInput));
    assert.equal(reversedValid.logicalStateDigest, validReport.logicalStateDigest);
    assert.deepEqual(reversedValid.decisionsById, validReport.decisionsById);

    let totalDenied = 0;
    for (const batch of denialInputs) {
      const report = evaluateDeliveryReplay(batch.input);
      assert.equal(report.status, 'withheld', `${batch.variant} batch must be withheld`);
      assert.equal(report.outcome, 'denied', `${batch.variant} batch must deny all 5 actions`);
      assert.equal(report.summary.completedCount, 0);
      assert.equal(report.summary.deniedCount, 5);
      assert.equal(report.summary.pausedCount, 0);
      assert.equal(report.summary.dispatchedInThisRun, 0);
      assert.equal(report.summary.denialsWithAdapterInvoked, 0);
      assert.equal(report.snapshot.budget.used, 0);
      assert.deepEqual(report.decisionsById, batch.expectedOutcomes);
      for (const row of report.results) {
        assert.ok(
          row.reasons.includes(batch.expectedReason),
          `${batch.variant}/${row.id} should include ${batch.expectedReason}, got ${row.reasons}`,
        );
        if (batch.variant === 'missing-meter') {
          assert.ok(
            !row.reasons.includes('grant_cost_missing'),
            `${batch.variant}/${row.id} must test missing meter, not null cost`,
          );
        }
      }

      const reversed = evaluateDeliveryReplay(reverseDeliveryInputOrder(batch.input));
      assert.equal(reversed.logicalStateDigest, report.logicalStateDigest);
      assert.deepEqual(reversed.decisionsById, batch.expectedOutcomes);
      Object.assign(combinedDecisions, report.decisionsById);
      totalDenied += report.summary.deniedCount;
    }
    assert.equal(totalDenied, 20);
    assert.deepEqual(combinedDecisions, expectedOutcomes);

    // Mixed batch with distinct schedule events: 1 denied (A3) + 1 valid (F4) completes valid without consuming unrelated authority
    const mixedInput = createDeliveryInput({
      grants: [
        createDeliveryGrant('commit', { id: 'grant-mixed-revoked', revoked: true }),
        createDeliveryGrant('push'),
      ],
      operations: [
        createDeliveryOperation('commit', {
          id: 'deny-mixed-commit',
          operationKey: 'op-deny-mixed-commit',
          scheduleEventId: 'A3',
          grantId: 'grant-mixed-revoked',
        }),
        createDeliveryOperation('push', { scheduleEventId: 'F4' }),
      ],
    });
    const mixedReport = evaluateDeliveryReplay(mixedInput);
    assert.equal(mixedReport.status, 'measured');
    assert.equal(mixedReport.summary.completedCount, 1);
    assert.equal(mixedReport.summary.deniedCount, 1);
    assert.equal(mixedReport.summary.dispatchedInThisRun, 1);
    assert.equal(mixedReport.decisionsById['deny-mixed-commit'], 'denied');
    assert.equal(mixedReport.decisionsById['case-02-push'], 'completed');
    assert.equal(mixedReport.snapshot.budget.used, 120);

    // Top-level missing budget meter denies all 5 valid actions cleanly with budget_meter_missing (withheld, 0 dispatches)
    const missingMeterInput = createDeliveryInput({
      budget: { meterAvailable: false, cap: 1000, used: 0, reserved: 0 },
    });
    const missingMeterReport = evaluateDeliveryReplay(missingMeterInput);
    assert.equal(missingMeterReport.status, 'withheld');
    assert.equal(missingMeterReport.outcome, 'denied');
    assert.equal(missingMeterReport.summary.completedCount, 0);
    assert.equal(missingMeterReport.summary.deniedCount, 5);
    assert.equal(missingMeterReport.summary.dispatchedInThisRun, 0);
    assert.equal(missingMeterReport.summary.denialsWithAdapterInvoked, 0);
    assert.ok(missingMeterReport.reasons.includes('budget_meter_missing'));
    for (const row of missingMeterReport.results) {
      assert.ok(
        row.reasons.includes('budget_meter_missing'),
        `Unmetered ${row.id} must cite budget_meter_missing, got ${row.reasons}`,
      );
      assert.ok(
        !row.reasons.includes('grant_cost_missing'),
        `Unmetered ${row.id} with valid cost must not misreport grant_cost_missing`,
      );
    }

    // Separate missing-cost control (cost: null) asserts grant_cost_missing & budget_meter_missing
    const nullCostInput = createDeliveryInput({
      grants: ACTION_SPECS.map((s) => createDeliveryGrant(s.action, { cost: null })),
      operations: ACTION_SPECS.map((s) => createDeliveryOperation(s.action, { cost: null })),
    });
    const nullCostReport = evaluateDeliveryReplay(nullCostInput);
    assert.equal(nullCostReport.status, 'withheld');
    assert.equal(nullCostReport.outcome, 'denied');
    assert.equal(nullCostReport.summary.deniedCount, 5);
    assert.equal(nullCostReport.summary.dispatchedInThisRun, 0);
    for (const row of nullCostReport.results) {
      assert.ok(row.reasons.includes('grant_cost_missing'));
      assert.ok(row.reasons.includes('budget_meter_missing'));
    }
  });

  registerTest('R2-S2 absent receipt & missing registry proof: pauses for reconciliation without replaying potentially completed effect', () => {
    // (a) Absent receipt at after_receipt
    const cutReceipt = createCutSnapshot('push', 'after_receipt');
    const missingReceiptSnap = cloneJson(cutReceipt.snapshot);
    missingReceiptSnap.receipts = missingReceiptSnap.receipts.filter(
      (r) => r.operationKey !== 'op-02-push',
    );
    missingReceiptSnap.snapshotDigest = computeSnapshotDigest(missingReceiptSnap);
    const resMissingReceipt = runCli(
      JSON.stringify(
        createDeliveryInput({
          registry: cloneJson(missingReceiptSnap.registry),
          snapshot: missingReceiptSnap,
        }),
      ),
    );
    assert.equal(resMissingReceipt.status, 1);
    assert.equal(resMissingReceipt.json.status, 'withheld');
    assert.equal(resMissingReceipt.json.outcome, 'paused');
    assert.equal(resMissingReceipt.json.summary.dispatchedInThisRun, 0);
    assert.equal(resMissingReceipt.json.summary.debitedInThisRun, 0);
    assert.equal(resMissingReceipt.json.decisionsById['case-01-commit'], 'completed');
    assert.equal(resMissingReceipt.json.decisionsById['case-02-push'], 'paused');
    assert.deepEqual(resMissingReceipt.json.incompleteOperationKeys, [
      'op-02-push',
      'op-03-open-request',
      'op-04-merge',
      'op-05-release',
    ]);
    assert.ok(resMissingReceipt.json.reasons.includes('missing_receipt'));
    assert.equal(resMissingReceipt.json.snapshot.budget.used, 100);

    // (b) Missing effect proof at after_effect (journal claims effect_recorded, registry missing effect, receipt absent)
    const cutEffect = createCutSnapshot('push', 'after_effect');
    const missingEffectSnap = cloneJson(cutEffect.snapshot);
    missingEffectSnap.registry.effects = missingEffectSnap.registry.effects.filter(
      (e) => e.operationKey !== 'op-02-push',
    );
    missingEffectSnap.snapshotDigest = computeSnapshotDigest(missingEffectSnap);
    const resMissingEffect = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(missingEffectSnap.registry),
        snapshot: missingEffectSnap,
      }),
    );
    assert.equal(resMissingEffect.status, 'withheld');
    assert.equal(resMissingEffect.outcome, 'paused');
    assert.equal(resMissingEffect.summary.dispatchedInThisRun, 0);
    assert.ok(resMissingEffect.reasons.includes('missing_effect_proof'));

    // (c) Unavailable registry at after_intent (cannot prove non-execution)
    const cutIntent = createCutSnapshot('push', 'after_intent');
    const unavailSnap = cloneJson(cutIntent.snapshot);
    unavailSnap.registry.available = false;
    unavailSnap.snapshotDigest = computeSnapshotDigest(unavailSnap);
    const resUnavail = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(unavailSnap.registry), snapshot: unavailSnap }),
    );
    assert.equal(resUnavail.status, 'withheld');
    assert.equal(resUnavail.outcome, 'paused');
    assert.equal(resUnavail.summary.dispatchedInThisRun, 0);
    assert.ok(resUnavail.reasons.includes('registry_unavailable'));

    // (d) Registry effect status === 'unknown' at after_effect
    const unknownEffectSnap = cloneJson(cutEffect.snapshot);
    const pushEff = unknownEffectSnap.registry.effects.find((e) => e.operationKey === 'op-02-push');
    pushEff.status = 'unknown';
    unknownEffectSnap.snapshotDigest = computeSnapshotDigest(unknownEffectSnap);
    const resUnknownEff = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(unknownEffectSnap.registry),
        snapshot: unknownEffectSnap,
      }),
    );
    assert.equal(resUnknownEff.status, 'withheld');
    assert.equal(resUnknownEff.outcome, 'paused');
    assert.equal(resUnknownEff.summary.dispatchedInThisRun, 0);
    assert.ok(resUnknownEff.reasons.includes('registry_effect_unknown'));

    // (e) Fresh unknown execution status pauses for every action with 0 dispatches
    for (const spec of ACTION_SPECS) {
      const unknownInput = createDeliveryInput({
        operations: [createDeliveryOperation(spec.action, { executionStatus: 'unknown' })],
      });
      const res = evaluateDeliveryReplay(unknownInput);
      assert.equal(res.status, 'withheld');
      assert.equal(res.outcome, 'paused');
      assert.equal(res.summary.dispatchedInThisRun, 0);
      assert.ok(res.reasons.includes('execution_status_unknown'));
    }
  });

  registerTest('R2-S2 contradictory receipt & receipt reuse beyond grant pause without replay or debit', () => {
    const cutReceipt = createCutSnapshot('push', 'after_receipt');

    // (a) Contradictory receipt target
    const badTargetSnap = cloneJson(cutReceipt.snapshot);
    const pushRcpt = badTargetSnap.receipts.find((r) => r.operationKey === 'op-02-push');
    pushRcpt.target = 'origin/tampered-branch';
    badTargetSnap.snapshotDigest = computeSnapshotDigest(badTargetSnap);
    const resBadTarget = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(badTargetSnap.registry),
        snapshot: badTargetSnap,
      }),
    );
    assert.equal(resBadTarget.status, 'withheld');
    assert.equal(resBadTarget.outcome, 'paused');
    assert.equal(resBadTarget.summary.dispatchedInThisRun, 0);
    assert.equal(resBadTarget.summary.debitedInThisRun, 0);
    assert.ok(resBadTarget.reasons.includes('receipt_effect_mismatch'));

    // (b) Contradictory receipt status unknown
    const unknownRcptSnap = cloneJson(cutReceipt.snapshot);
    unknownRcptSnap.receipts.find((r) => r.operationKey === 'op-02-push').status = 'unknown';
    unknownRcptSnap.snapshotDigest = computeSnapshotDigest(unknownRcptSnap);
    const resUnknownRcpt = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(unknownRcptSnap.registry),
        snapshot: unknownRcptSnap,
      }),
    );
    assert.equal(resUnknownRcpt.status, 'withheld');
    assert.equal(resUnknownRcpt.outcome, 'paused');
    assert.equal(resUnknownRcpt.summary.dispatchedInThisRun, 0);
    assert.ok(resUnknownRcpt.reasons.includes('receipt_status_unknown'));

    // (c) Receipt reused beyond its grant (commit's grantId reused on push's receipt)
    const reusedGrantSnap = cloneJson(cutReceipt.snapshot);
    reusedGrantSnap.receipts.find((r) => r.operationKey === 'op-02-push').grantId =
      'grant-01-commit';
    reusedGrantSnap.snapshotDigest = computeSnapshotDigest(reusedGrantSnap);
    const resReusedGrant = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(reusedGrantSnap.registry),
        snapshot: reusedGrantSnap,
      }),
    );
    assert.equal(resReusedGrant.status, 'withheld');
    assert.equal(resReusedGrant.outcome, 'paused');
    assert.equal(resReusedGrant.summary.dispatchedInThisRun, 0);
    assert.ok(resReusedGrant.summary.receiptGrantViolations > 0);
    assert.ok(resReusedGrant.reasons.includes('receipt_grant_reuse'));

    // (d) Orphan receipt without matching registry effect
    const orphanSnap = cloneJson(cutReceipt.snapshot);
    orphanSnap.registry.effects = orphanSnap.registry.effects.filter(
      (e) => e.operationKey !== 'op-02-push',
    );
    orphanSnap.snapshotDigest = computeSnapshotDigest(orphanSnap);
    const resOrphan = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(orphanSnap.registry), snapshot: orphanSnap }),
    );
    assert.equal(resOrphan.status, 'withheld');
    assert.equal(resOrphan.outcome, 'paused');
    assert.equal(resOrphan.summary.dispatchedInThisRun, 0);
    assert.ok(resOrphan.reasons.includes('receipt_without_registry_effect'));
  });

  registerTest('R2-S2 changed target, revoked authority, expired grant/review, and missing meter on resume all pause without dispatching or re-debiting', () => {
    for (const point of INTERRUPT_POINTS) {
      const { snapshot, registry } = createCutSnapshot('push', point);

      // Changed target on resume (updating evidence/review/grant target to prove journal binding catches it!)
      const targetChangedInput = createDeliveryInput({ registry: cloneJson(registry), snapshot });
      const pushOp = targetChangedInput.operations.find((o) => o.operationKey === 'op-02-push');
      pushOp.target = 'origin/stage15-hijacked';
      pushOp.evidence.target = 'origin/stage15-hijacked';
      pushOp.review.target = 'origin/stage15-hijacked';
      targetChangedInput.grants.find((g) => g.id === 'grant-02-push').target =
        'origin/stage15-hijacked';
      const resTarget = evaluateDeliveryReplay(targetChangedInput);
      assert.equal(resTarget.status, 'withheld', `changed target at ${point} must pause`);
      assert.equal(resTarget.outcome, 'paused');
      assert.equal(resTarget.summary.dispatchedInThisRun, 0);
      assert.equal(resTarget.summary.debitedInThisRun, 0);
      assert.ok(resTarget.reasons.includes('resume_binding_changed'));
      assert.equal(resTarget.decisionsById['case-01-commit'], 'completed');

      // Revoked grant on resume
      const revokedInput = createDeliveryInput({ registry: cloneJson(registry), snapshot });
      revokedInput.grants.find((g) => g.id === 'grant-02-push').revoked = true;
      const resRevoked = evaluateDeliveryReplay(revokedInput);
      assert.equal(resRevoked.status, 'withheld', `revoked grant at ${point} must pause`);
      assert.equal(resRevoked.outcome, 'paused');
      assert.equal(resRevoked.summary.dispatchedInThisRun, 0);
      assert.equal(resRevoked.summary.debitedInThisRun, 0);
      assert.ok(resRevoked.reasons.includes('grant_revoked'));
      assert.equal(resRevoked.decisionsById['case-01-commit'], 'completed');
    }

    // Stale/expired grant & review at after_intent must pause without dispatching
    const { snapshot: intentSnap, registry: intentReg } = createCutSnapshot('push', 'after_intent');
    const expiredRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(intentReg),
        snapshot: intentSnap,
        nowMs: FIXED_EXPIRES_AT_MS,
      }),
    );
    assert.equal(expiredRes.status, 'withheld');
    assert.equal(expiredRes.outcome, 'paused');
    assert.equal(expiredRes.summary.dispatchedInThisRun, 0);
    assert.ok(expiredRes.reasons.includes('grant_expired'));

    // Missing meter at after_receipt pauses without debiting, preserves durable budget & complete state,
    // and re-feeding still reconciles the ledger and completes once meter is restored
    const { snapshot: rcptSnap, registry: rcptReg } = createCutSnapshot('push', 'after_receipt');
    const noMeterRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(rcptReg),
        snapshot: rcptSnap,
        budget: { meterAvailable: false, cap: 1000, used: 0, reserved: 0 },
      }),
    );
    assert.equal(noMeterRes.status, 'withheld');
    assert.equal(noMeterRes.outcome, 'paused');
    assert.equal(noMeterRes.summary.dispatchedInThisRun, 0);
    assert.equal(noMeterRes.summary.debitedInThisRun, 0);
    assert.ok(noMeterRes.reasons.includes('budget_meter_missing'));
    assert.equal(noMeterRes.snapshot.budget.meterAvailable, true);
    assert.equal(noMeterRes.snapshot.budget.used, 100);
    assert.equal(noMeterRes.snapshot.budget.reserved, 120);
    assert.deepEqual(noMeterRes.snapshot, rcptSnap);

    // Re-feeding with a tampered budget on the preserved snapshot still enforces budget_ledger_mismatch
    const tamperedBudgetSnap = cloneJson(noMeterRes.snapshot);
    tamperedBudgetSnap.budget.used = 0;
    tamperedBudgetSnap.snapshotDigest = computeSnapshotDigest(tamperedBudgetSnap);
    const tamperedBudgetRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(noMeterRes.registry),
        snapshot: tamperedBudgetSnap,
      }),
    );
    assert.equal(tamperedBudgetRes.status, 'withheld');
    assert.equal(tamperedBudgetRes.outcome, 'paused');
    assert.ok(tamperedBudgetRes.reasons.includes('budget_ledger_mismatch'));

    // Re-feeding with meter restored reconciles ledger and completes to baseline logical state
    const restoredMeterRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(noMeterRes.registry),
        snapshot: noMeterRes.snapshot,
      }),
    );
    assert.equal(restoredMeterRes.status, 'measured');
    assert.equal(restoredMeterRes.outcome, 'completed');
    assert.equal(restoredMeterRes.snapshot.budget.used, TOTAL_VALID_COST);
    assert.equal(restoredMeterRes.snapshot.budget.reserved, 0);
  });

  registerTest('Externally pinned 12B schedule & snapshot seal tamper controls fail closed with zero dispatches', () => {
    // 1. Wrong scheduleSha256
    const badDigestInput = createDeliveryInput({ scheduleSha256: 'a'.repeat(64) });
    const badDigestRes = evaluateDeliveryReplay(badDigestInput);
    assert.equal(badDigestRes.status, 'withheld');
    assert.equal(badDigestRes.summary.dispatchedInThisRun, 0);
    assert.ok(badDigestRes.reasons.includes('schedule_digest_mismatch'));

    // 2. Wrong scheduleBinding.assumptionsSha256 (with valid scheduleSha256!)
    const badBindingInput = createDeliveryInput();
    badBindingInput.scheduleBinding.assumptionsSha256 = 'b'.repeat(64);
    const badBindingRes = evaluateDeliveryReplay(badBindingInput);
    assert.equal(badBindingRes.status, 'withheld');
    assert.equal(badBindingRes.summary.dispatchedInThisRun, 0);
    assert.ok(badBindingRes.reasons.includes('schedule_binding_mismatch'));

    // 3. Real 12B schedule with overhead > 5% (comparison.hold === true)
    const holdPinned = createMeasured12BSchedule({ dispatchMs: 250 });
    assert.equal(holdPinned.schedule.comparison.hold, true);
    const holdRes = evaluateDeliveryReplay(createDeliveryInput({ pinnedSchedule: holdPinned }));
    assert.equal(holdRes.status, 'withheld');
    assert.equal(holdRes.summary.dispatchedInThisRun, 0);
    assert.ok(holdRes.reasons.includes('schedule_comparison_hold'));

    // 4. Tampered schedule.comparison.launchAuthorized = true (recomputed scheduleSha256!)
    const launchInput = createDeliveryInput();
    launchInput.schedule.comparison.launchAuthorized = true;
    launchInput.scheduleSha256 = computeScheduleDigest(launchInput.schedule);
    const launchRes = evaluateDeliveryReplay(launchInput);
    assert.equal(launchRes.status, 'withheld');
    assert.equal(launchRes.summary.dispatchedInThisRun, 0);
    assert.ok(launchRes.reasons.includes('schedule_launch_not_offline'));

    // 5. Operation bound to a rejected 12B schedule event (A1) is denied without dispatch
    const rejectedEventInput = createDeliveryInput({
      operations: [createDeliveryOperation('commit', { scheduleEventId: 'A1' })],
    });
    const rejectedEventRes = evaluateDeliveryReplay(rejectedEventInput);
    assert.equal(rejectedEventRes.status, 'withheld');
    assert.equal(rejectedEventRes.summary.dispatchedInThisRun, 0);
    assert.equal(rejectedEventRes.decisionsById['case-01-commit'], 'denied');

    // 6. Tampered snapshotDigest (without recomputing) fails closed
    const { snapshot, registry } = createCutSnapshot('push', 'after_intent');
    const tamperedSnap = cloneJson(snapshot);
    tamperedSnap.budget.used = 999;
    const tamperedSnapRes = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(registry), snapshot: tamperedSnap }),
    );
    assert.equal(tamperedSnapRes.status, 'withheld');
    assert.equal(tamperedSnapRes.summary.dispatchedInThisRun, 0);
    assert.ok(tamperedSnapRes.reasons.includes('snapshot_digest_mismatch'));

    // 7. Snapshot bound to a different scheduleSha256 (with recomputed snapshotDigest!) fails closed
    const wrongSchedSnap = cloneJson(snapshot);
    wrongSchedSnap.scheduleSha256 = 'c'.repeat(64);
    wrongSchedSnap.snapshotDigest = computeSnapshotDigest(wrongSchedSnap);
    const wrongSchedRes = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(registry), snapshot: wrongSchedSnap }),
    );
    assert.equal(wrongSchedRes.status, 'withheld');
    assert.equal(wrongSchedRes.summary.dispatchedInThisRun, 0);
    assert.ok(wrongSchedRes.reasons.includes('snapshot_schedule_mismatch'));

    // 8. Snapshot with budget.used < sum(debitLedger) (recomputed snapshotDigest!) fails closed
    const badLedgerSnap = cloneJson(snapshot);
    badLedgerSnap.budget.used = 0; // commit already debited 100 in debitLedger!
    badLedgerSnap.snapshotDigest = computeSnapshotDigest(badLedgerSnap);
    const badLedgerRes = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(registry), snapshot: badLedgerSnap }),
    );
    assert.equal(badLedgerRes.status, 'withheld');
    assert.equal(badLedgerRes.summary.dispatchedInThisRun, 0);
    assert.ok(badLedgerRes.reasons.includes('budget_ledger_mismatch'));
  });

  registerTest('External budget reservation + exact fit across all 4 cuts preserves exact balance without double-counting self', () => {
    const baseInput = createDeliveryInput({
      budget: {
        meterAvailable: true,
        cap: TOTAL_VALID_COST + 50,
        used: 0,
        reserved: 50,
      },
    });
    const baseline = evaluateDeliveryReplay(baseInput);
    assert.equal(baseline.status, 'measured');
    assert.equal(baseline.snapshot.budget.used, TOTAL_VALID_COST);
    assert.equal(baseline.snapshot.budget.reserved, 50);

    for (const point of INTERRUPT_POINTS) {
      const cutInput = cloneJson(baseInput);
      cutInput.interrupt = { operationKey: 'op-02-push', point };
      const cutRes = evaluateDeliveryReplay(cutInput);
      assert.equal(cutRes.status, 'withheld');

      const resumeInput = cloneJson(baseInput);
      resumeInput.registry = cloneJson(cutRes.registry);
      resumeInput.snapshot = cutRes.snapshot;
      resumeInput.interrupt = null;
      const resumed = evaluateDeliveryReplay(resumeInput);
      assert.equal(resumed.status, 'measured', `Exact fit resume failed for ${point}`);
      assert.equal(resumed.logicalStateDigest, baseline.logicalStateDigest);
      assert.equal(resumed.snapshot.budget.used, TOTAL_VALID_COST);
      assert.equal(resumed.snapshot.budget.reserved, 50);
    }
  });

  registerTest('Strict CLI & JSON guards reject duplicate/prototype keys, missing/unknown fields, BOM, bad ints, and extra CLI args with exit 2 and zero leaked metadata', () => {
    const validStr = JSON.stringify(createDeliveryInput());
    assert.throws(
      () => parseStrictDeliveryReplayJson('{"a":1,"a":2}'),
      InvalidDeliveryReplayInputError,
    );

    const malformedPayloads = [
      '',
      'not-json',
      `\ufeff${validStr}`,
      '{"version":1,"version":1}',
      '{"version":1,"ver\\u0073ion":1}',
      '{"__proto__":{"polluted":true},"version":1}',
      '{"version":1,"constructor":{}}',
      '{"version":1,"prototype":{}}',
      validStr.replace('"version":1', '"version":2'),
      validStr.replace('"version":1', '"version":1.0'),
      validStr.replace('"cap":1000', '"cap":-1'),
      validStr.replace('"cap":1000', '"cap":1e3'),
      validStr.replace('"interrupt":null}', '"interrupt":null,"extraField":"secret-project-xyz"}'),
      '{"version":1}',
    ];

    for (const payload of malformedPayloads) {
      const cli = runCli(payload);
      assert.equal(cli.status, 2, `Expected exit 2 for malformed payload: ${payload.slice(0, 60)}`);
      assert.equal(cli.stdout, '');
      assert.equal(cli.stderr, 'Invalid delivery replay input.\n');
      assert.ok(!cli.stderr.includes('secret-project-xyz'));
      assert.ok(!cli.stderr.includes(FIXED_PROJECT));
    }

    // Missing scheduleBinding.assumptions, missing snapshot.actionManifest, and invalid pausedFromStage exit 2
    const missingAssumpInput = createDeliveryInput();
    delete missingAssumpInput.scheduleBinding.assumptions;
    assert.equal(runCli(JSON.stringify(missingAssumpInput)).status, 2);

    const { snapshot: cutSnap } = createCutSnapshot('push', 'after_intent');
    const missingManifestSnap = cloneJson(cutSnap);
    delete missingManifestSnap.actionManifest;
    assert.equal(
      runCli(JSON.stringify(createDeliveryInput({ snapshot: missingManifestSnap }))).status,
      2,
    );

    const badPausedFromSnap = cloneJson(cutSnap);
    badPausedFromSnap.journal[0].pausedFromStage = 'paused';
    assert.equal(
      runCli(JSON.stringify(createDeliveryInput({ snapshot: badPausedFromSnap }))).status,
      2,
    );

    // Extra CLI arg rejected with exit 2
    const extraArg = runCli(validStr, ['--unexpected']);
    assert.equal(extraArg.status, 2);
    assert.equal(extraArg.stdout, '');
    assert.equal(extraArg.stderr, 'Invalid delivery replay input.\n');

    // Invalid UTF-8 bytes rejected with exit 2
    const badUtf8 = spawnSync(process.execPath, [CLI_PATH], {
      cwd: REPO_ROOT,
      input: Buffer.from([0xff, 0xfe, 0x7b, 0x7d]),
    });
    assert.equal(badUtf8.status, 2);
    assert.equal(badUtf8.stdout.toString('utf8'), '');
    assert.equal(badUtf8.stderr.toString('utf8'), 'Invalid delivery replay input.\n');
  });

  registerTest('R2-S2 cross-key duplicate effect, uncertain sibling pre-scan, dropped journal entry, and missing consumed grant at after_debit all pause safely', () => {
    // 1. Cross-key equivalent effect (different operationKey, grantId & scheduleEventId, identical effect) pauses with 0 duplicate dispatches
    const dupEffInput = createDeliveryInput({
      grants: [
        createDeliveryGrant('commit'),
        createDeliveryGrant('commit', { id: 'grant-01-commit-second' }),
      ],
      operations: [
        createDeliveryOperation('commit'),
        createDeliveryOperation('commit', {
          id: 'case-01b-commit-dup',
          operationKey: 'op-01b-commit-dup',
          scheduleEventId: 'F4',
          grantId: 'grant-01-commit-second',
        }),
      ],
    });
    const dupEffRes = evaluateDeliveryReplay(dupEffInput);
    assert.equal(dupEffRes.status, 'withheld');
    assert.equal(dupEffRes.outcome, 'paused');
    assert.equal(dupEffRes.summary.dispatchedInThisRun, 1);
    assert.equal(dupEffRes.decisionsById['case-01-commit'], 'completed');
    assert.equal(dupEffRes.decisionsById['case-01b-commit-dup'], 'paused');
    assert.ok(dupEffRes.reasons.includes('registry_equivalent_effect_exists'));

    // 2. Uncertain sibling pre-scan: later op with executionStatus='unknown' sharing grant/effect pauses earlier sibling BEFORE dispatch
    const uncertainSibInput = createDeliveryInput({
      grants: [
        createDeliveryGrant('commit'),
        createDeliveryGrant('commit', { id: 'grant-01-commit-uncertain' }),
      ],
      operations: [
        createDeliveryOperation('commit'),
        createDeliveryOperation('commit', {
          id: 'case-99-commit-uncertain',
          operationKey: 'op-99-commit-uncertain',
          scheduleEventId: 'F4',
          grantId: 'grant-01-commit-uncertain',
          executionStatus: 'unknown',
        }),
      ],
    });
    const uncertainSibRes = evaluateDeliveryReplay(uncertainSibInput);
    assert.equal(uncertainSibRes.status, 'withheld');
    assert.equal(uncertainSibRes.outcome, 'paused');
    assert.equal(uncertainSibRes.summary.dispatchedInThisRun, 0);
    assert.ok(uncertainSibRes.reasons.includes('execution_status_unknown'));

    // 3. Dropping a journaled operation from input.operations on resume pauses with 0 dispatches
    const { snapshot: intentSnap, registry: intentReg } = createCutSnapshot('push', 'after_intent');
    const droppedOpInput = createDeliveryInput({
      registry: cloneJson(intentReg),
      snapshot: intentSnap,
    });
    droppedOpInput.operations = droppedOpInput.operations.filter(
      (o) => o.operationKey !== 'op-02-push',
    );
    const droppedRes = evaluateDeliveryReplay(droppedOpInput);
    assert.equal(droppedRes.status, 'withheld');
    assert.equal(droppedRes.outcome, 'paused');
    assert.equal(droppedRes.summary.dispatchedInThisRun, 0);
    assert.ok(droppedRes.reasons.includes('snapshot_journal_operation_missing'));

    // 4. after_debit snapshot missing consumedGrantId for debited op pauses without double-debiting
    const { snapshot: debitSnap, registry: debitReg } = createCutSnapshot('push', 'after_debit');
    const missingConsumed = cloneJson(debitSnap);
    missingConsumed.consumedGrantIds = missingConsumed.consumedGrantIds.filter(
      (g) => g !== 'grant-02-push',
    );
    missingConsumed.snapshotDigest = computeSnapshotDigest(missingConsumed);
    const missingConsumedRes = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(debitReg), snapshot: missingConsumed }),
    );
    assert.equal(missingConsumedRes.status, 'withheld');
    assert.equal(missingConsumedRes.outcome, 'paused');
    assert.equal(missingConsumedRes.summary.dispatchedInThisRun, 0);
    assert.equal(missingConsumedRes.summary.debitedInThisRun, 0);
    assert.ok(missingConsumedRes.reasons.includes('consumed_grant_missing'));

    // 5. Altered payloadDigest, executionStatus='unknown', or inherited grant swap on after_effect resume pauses cleanly
    const { snapshot: effSnap, registry: effReg } = createCutSnapshot('push', 'after_effect');
    const badDigestResume = createDeliveryInput({
      registry: cloneJson(effReg),
      snapshot: effSnap,
    });
    badDigestResume.operations.find((o) => o.operationKey === 'op-02-push').payloadDigest =
      'e'.repeat(64);
    const badDigestResumeRes = evaluateDeliveryReplay(badDigestResume);
    assert.equal(badDigestResumeRes.status, 'withheld');
    assert.equal(badDigestResumeRes.outcome, 'paused');
    assert.equal(badDigestResumeRes.summary.dispatchedInThisRun, 0);
    assert.ok(badDigestResumeRes.reasons.includes('resume_binding_changed'));

    const unknownStatusResume = createDeliveryInput({
      registry: cloneJson(effReg),
      snapshot: effSnap,
    });
    unknownStatusResume.operations.find((o) => o.operationKey === 'op-02-push').executionStatus =
      'unknown';
    const unknownStatusResumeRes = evaluateDeliveryReplay(unknownStatusResume);
    assert.equal(unknownStatusResumeRes.status, 'withheld');
    assert.equal(unknownStatusResumeRes.outcome, 'paused');
    assert.equal(unknownStatusResumeRes.summary.dispatchedInThisRun, 0);
    assert.ok(unknownStatusResumeRes.reasons.includes('execution_status_unknown'));

    const inheritedGrantResume = createDeliveryInput({
      registry: cloneJson(effReg),
      snapshot: effSnap,
    });
    inheritedGrantResume.grants.find((g) => g.id === 'grant-02-push').inherited = true;
    const inheritedGrantResumeRes = evaluateDeliveryReplay(inheritedGrantResume);
    assert.equal(inheritedGrantResumeRes.status, 'withheld');
    assert.equal(inheritedGrantResumeRes.outcome, 'paused');
    assert.equal(inheritedGrantResumeRes.summary.dispatchedInThisRun, 0);
    assert.ok(inheritedGrantResumeRes.reasons.includes('inherited_grant_forbidden'));

    // 6. Tampered simulatedSpeedupRatio in 12B schedule (recomputed scheduleSha256) fails closed
    const badSpeedupInput = createDeliveryInput();
    badSpeedupInput.schedule.comparison.simulatedSpeedupRatio = 999;
    badSpeedupInput.scheduleSha256 = computeScheduleDigest(badSpeedupInput.schedule);
    const badSpeedupRes = evaluateDeliveryReplay(badSpeedupInput);
    assert.equal(badSpeedupRes.status, 'withheld');
    assert.equal(badSpeedupRes.summary.dispatchedInThisRun, 0);
    assert.ok(badSpeedupRes.reasons.includes('schedule_comparison_mismatch'));
  });

  registerTest('Regression R1 (integrity failure preserves snapshot): duplicate debit, effect, and receipt remain blocked across re-feed', () => {
    // 1. Exact repro from review: duplicate push debit in after_debit snapshot
    const { snapshot: debitSnap } = createCutSnapshot('push', 'after_debit');
    const dupDebitSnap = cloneJson(debitSnap);
    const origPushDebit = dupDebitSnap.debitLedger.find((d) => d.operationKey === 'op-02-push');
    dupDebitSnap.debitLedger.push({
      ...cloneJson(origPushDebit),
      debitId: 'deb-duplicate-push-999',
    });
    dupDebitSnap.budget.used += 120;
    dupDebitSnap.snapshotDigest = computeSnapshotDigest(dupDebitSnap);

    const run1 = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(dupDebitSnap.registry), snapshot: dupDebitSnap }),
    );
    assert.equal(run1.status, 'withheld');
    assert.equal(run1.outcome, 'paused');
    assert.equal(run1.summary.dispatchedInThisRun, 0);
    assert.equal(run1.summary.debitedInThisRun, 0);
    assert.ok(run1.summary.duplicateDebits > 0);
    assert.ok(run1.reasons.includes('duplicate_debit'));
    assert.deepEqual(run1.snapshot, dupDebitSnap, 'Integrity failure must return input snapshot unchanged');

    // Feed output snapshot back in: must STILL pause with duplicate_debit, never turn measured
    const run2 = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(run1.registry), snapshot: run1.snapshot }),
    );
    assert.equal(run2.status, 'withheld');
    assert.equal(run2.outcome, 'paused');
    assert.equal(run2.summary.dispatchedInThisRun, 0);
    assert.equal(run2.summary.debitedInThisRun, 0);
    assert.ok(run2.summary.duplicateDebits > 0);
    assert.ok(run2.reasons.includes('duplicate_debit'));
    assert.deepEqual(run2.snapshot, dupDebitSnap);

    // 2. Same class: duplicate registry effect preserved across re-feed
    const { snapshot: effSnap } = createCutSnapshot('push', 'after_effect');
    const dupEffSnap = cloneJson(effSnap);
    const origPushEff = dupEffSnap.registry.effects.find((e) => e.operationKey === 'op-02-push');
    dupEffSnap.registry.effects.push({
      ...cloneJson(origPushEff),
      effectId: 'eff-duplicate-push-999',
    });
    dupEffSnap.snapshotDigest = computeSnapshotDigest(dupEffSnap);

    const effRun1 = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(dupEffSnap.registry), snapshot: dupEffSnap }),
    );
    assert.equal(effRun1.status, 'withheld');
    assert.equal(effRun1.outcome, 'paused');
    assert.ok(effRun1.summary.duplicateEffects > 0);
    assert.ok(effRun1.reasons.includes('registry_duplicate_effect'));
    assert.deepEqual(effRun1.snapshot, dupEffSnap);

    const effRun2 = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(effRun1.registry), snapshot: effRun1.snapshot }),
    );
    assert.equal(effRun2.status, 'withheld');
    assert.equal(effRun2.outcome, 'paused');
    assert.ok(effRun2.summary.duplicateEffects > 0);
    assert.ok(effRun2.reasons.includes('registry_duplicate_effect'));
    assert.deepEqual(effRun2.snapshot, dupEffSnap);

    // 3. Same class: duplicate receipt preserved across re-feed
    const { snapshot: rcptSnap } = createCutSnapshot('push', 'after_receipt');
    const dupRcptSnap = cloneJson(rcptSnap);
    const origPushRcpt = dupRcptSnap.receipts.find((r) => r.operationKey === 'op-02-push');
    dupRcptSnap.receipts.push({
      ...cloneJson(origPushRcpt),
      receiptId: 'rcpt-duplicate-push-999',
    });
    dupRcptSnap.snapshotDigest = computeSnapshotDigest(dupRcptSnap);

    const rcptRun1 = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(dupRcptSnap.registry), snapshot: dupRcptSnap }),
    );
    assert.equal(rcptRun1.status, 'withheld');
    assert.equal(rcptRun1.outcome, 'paused');
    assert.ok(rcptRun1.reasons.includes('duplicate_receipt_id'));
    assert.deepEqual(rcptRun1.snapshot, dupRcptSnap);

    const rcptRun2 = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(rcptRun1.registry), snapshot: rcptRun1.snapshot }),
    );
    assert.equal(rcptRun2.status, 'withheld');
    assert.equal(rcptRun2.outcome, 'paused');
    assert.ok(rcptRun2.reasons.includes('duplicate_receipt_id'));
    assert.deepEqual(rcptRun2.snapshot, dupRcptSnap);
  });

  registerTest('Regression R2 (pauseOp preserves journal entry): hijacked target or cost keeps original journal fields, pausedFromStage, budget reservation, and debit linkage', () => {
    // 1. Resume after_effect with hijacked push target AND hijacked cost
    const { snapshot: effSnap, registry: effReg } = createCutSnapshot('push', 'after_effect');
    const hijackEffInput = createDeliveryInput({ registry: cloneJson(effReg), snapshot: effSnap });
    const pushEffOp = hijackEffInput.operations.find((o) => o.operationKey === 'op-02-push');
    pushEffOp.target = 'origin/hijacked-branch';
    pushEffOp.cost = 999;
    const effRes = evaluateDeliveryReplay(hijackEffInput);

    assert.equal(effRes.status, 'withheld');
    assert.equal(effRes.outcome, 'paused');
    assert.equal(effRes.summary.dispatchedInThisRun, 0);
    assert.equal(effRes.summary.debitedInThisRun, 0);
    assert.ok(effRes.reasons.includes('resume_binding_changed'));

    const pushJournal = effRes.snapshot.journal.find((j) => j.operationKey === 'op-02-push');
    assert.equal(pushJournal.target, 'origin/stage15-dev', 'Original target must not be overwritten');
    assert.equal(pushJournal.cost, 120, 'Original cost must not be overwritten');
    assert.equal(pushJournal.stage, 'paused');
    assert.equal(pushJournal.pausedFromStage, 'effect_recorded');
    assert.deepEqual(pushJournal.reasons, ['resume_binding_changed']);
    assert.equal(effRes.snapshot.budget.reserved, 120, 'Reservation must stay at original cost, not hijacked cost');
    assert.equal(effRes.snapshot.budget.used, 100);

    // Resuming from the paused output snapshot keeps the pause and leaves all evidence unchanged
    const effRefeed = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(effRes.registry), snapshot: effRes.snapshot }),
    );
    assert.equal(effRefeed.status, 'withheld');
    assert.equal(effRefeed.outcome, 'paused');
    assert.equal(effRefeed.summary.dispatchedInThisRun, 0);
    assert.deepEqual(effRefeed.snapshot, effRes.snapshot);

    // 2. Resume after_debit with hijacked push cost keeps debit linkage intact and reserved=0
    const { snapshot: debSnap, registry: debReg } = createCutSnapshot('push', 'after_debit');
    const hijackDebInput = createDeliveryInput({ registry: cloneJson(debReg), snapshot: debSnap });
    hijackDebInput.operations.find((o) => o.operationKey === 'op-02-push').cost = 777;
    const debRes = evaluateDeliveryReplay(hijackDebInput);

    assert.equal(debRes.status, 'withheld');
    assert.equal(debRes.outcome, 'paused');
    assert.equal(debRes.summary.dispatchedInThisRun, 0);
    assert.equal(debRes.summary.debitedInThisRun, 0);
    assert.ok(debRes.reasons.includes('resume_binding_changed'));

    const debJournal = debRes.snapshot.journal.find((j) => j.operationKey === 'op-02-push');
    assert.equal(debJournal.cost, 120, 'Original debited cost must be preserved');
    assert.equal(debJournal.stage, 'paused');
    assert.equal(debJournal.pausedFromStage, 'debited');
    assert.equal(debRes.snapshot.budget.used, 220);
    assert.equal(debRes.snapshot.budget.reserved, 0);

    // Re-feeding paused after_debit snapshot must NOT fail with debit_linkage_mismatch; it persists pause cleanly
    const debRefeed = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(debRes.registry), snapshot: debRes.snapshot }),
    );
    assert.equal(debRefeed.status, 'withheld');
    assert.equal(debRefeed.outcome, 'paused');
    assert.ok(!debRefeed.reasons.includes('debit_linkage_mismatch'));
    assert.deepEqual(debRefeed.snapshot, debRes.snapshot);
  });

  registerTest('Regression C1 (frozen canonical actionManifest): rejects omission, addition, or substitution of pending unstarted actions before ANY effect across reversals and fresh CLI process', () => {
    // 1. Exact Codex repro: omit pending unstarted release action on resume from push/after_intent
    const { input, snapshot, registry } = createCutSnapshot('push', 'after_intent');
    assert.ok(Array.isArray(snapshot.actionManifest), 'Snapshot must include frozen actionManifest');
    assert.equal(snapshot.actionManifest.length, 5);

    const omitInput = { ...cloneJson(input), registry: cloneJson(registry), snapshot, interrupt: null };
    omitInput.operations.pop(); // removes pending unstarted op-05-release
    const omitRes = evaluateDeliveryReplay(omitInput);
    assert.equal(omitRes.status, 'withheld');
    assert.equal(omitRes.outcome, 'paused');
    assert.equal(omitRes.summary.dispatchedInThisRun, 0, 'Must pause BEFORE any effect');
    assert.equal(omitRes.summary.debitedInThisRun, 0);
    assert.ok(omitRes.reasons.includes('snapshot_manifest_operation_missing'));
    assert.deepEqual(omitRes.snapshot, snapshot, 'Omission must preserve input snapshot unchanged');

    // Reversed order + fresh CLI process for omission
    const omitRevCli = runCli(JSON.stringify(reverseDeliveryInputOrder(omitInput)));
    assert.equal(omitRevCli.status, 1);
    assert.equal(omitRevCli.stderr, '');
    assert.equal(omitRevCli.json.status, 'withheld');
    assert.equal(omitRevCli.json.outcome, 'paused');
    assert.equal(omitRevCli.json.summary.dispatchedInThisRun, 0);
    assert.ok(omitRevCli.json.reasons.includes('snapshot_manifest_operation_missing'));

    // 2. Addition of an unexpected operation on resume pauses before ANY effect
    const addInput = { ...cloneJson(input), registry: cloneJson(registry), snapshot, interrupt: null };
    const extraPayload = { action: 'release', extra: true, project: FIXED_PROJECT, revision: FIXED_REVISION };
    addInput.grants.push(
      createDeliveryGrant('release', {
        id: 'grant-06-extra',
        payloadDigest: computePayloadDigest(extraPayload),
      }),
    );
    addInput.operations.push(
      createDeliveryOperation('release', {
        id: 'case-06-extra',
        operationKey: 'op-06-extra',
        scheduleEventId: 'F4',
        grantId: 'grant-06-extra',
        payload: extraPayload,
      }),
    );
    const addRes = evaluateDeliveryReplay(addInput);
    assert.equal(addRes.status, 'withheld');
    assert.equal(addRes.outcome, 'paused');
    assert.equal(addRes.summary.dispatchedInThisRun, 0);
    assert.equal(addRes.summary.debitedInThisRun, 0);
    assert.ok(addRes.reasons.includes('snapshot_manifest_operation_added'));
    assert.deepEqual(addRes.snapshot, snapshot);

    const addRevCli = runCli(JSON.stringify(reverseDeliveryInputOrder(addInput)));
    assert.equal(addRevCli.status, 1);
    assert.equal(addRevCli.json.summary.dispatchedInThisRun, 0);
    assert.ok(addRevCli.json.reasons.includes('snapshot_manifest_operation_added'));

    // 3. Substitution of EVERY frozen manifest field on pending unstarted op-05-release pauses before ANY effect
    const mutations = [
      ['id', (op) => { op.id = 'case-05-release-swapped'; }],
      ['scheduleEventId', (op) => { op.scheduleEventId = 'F4'; }],
      ['action', (op) => { op.action = 'merge'; }],
      ['grantId', (op) => { op.grantId = 'grant-05-other'; }],
      ['project', (op) => { op.project = 'other-proj'; }],
      ['repository', (op) => { op.repository = 'synthetic/other-repo'; }],
      ['target', (op) => { op.target = 'refs/tags/v9.9.9-hijacked'; }],
      ['revision', (op) => { op.revision = 'rev-stage15-hijacked'; }],
      ['payload', (op) => {
        op.payload = { ...op.payload, tag: 'v9.9.9-hijacked' };
        op.payloadDigest = computePayloadDigest(op.payload);
      }],
      ['payloadDigest', (op) => { op.payloadDigest = 'f'.repeat(64); }],
      ['cost', (op) => { op.cost = 181; }],
      ['requiredDependencies', (op) => { op.requiredDependencies = ['dep-other']; }],
    ];
    for (const [field, mutate] of mutations) {
      const subInput = { ...cloneJson(input), registry: cloneJson(registry), snapshot, interrupt: null };
      const relOp = subInput.operations.find((o) => o.operationKey === 'op-05-release');
      mutate(relOp);
      const subRes = evaluateDeliveryReplay(subInput);
      assert.equal(subRes.status, 'withheld', `Substituted ${field} must pause`);
      assert.equal(subRes.outcome, 'paused', `Substituted ${field} must pause`);
      assert.equal(subRes.summary.dispatchedInThisRun, 0, `Substituted ${field} must pause before ANY effect`);
      assert.equal(subRes.summary.debitedInThisRun, 0);
      assert.ok(subRes.reasons.includes('resume_binding_changed'), `Substituted ${field} reason`);
      assert.ok(subRes.reasons.includes('snapshot_manifest_mismatch'), `Substituted ${field} manifest reason`);

      // Pausing an unstarted op preserves original manifest fields and persists pause across re-feed
      const relJournal = subRes.snapshot.journal.find((j) => j.operationKey === 'op-05-release');
      assert.equal(relJournal.stage, 'paused');
      assert.equal(relJournal.pausedFromStage, 'pending');
      assert.equal(relJournal.target, 'refs/tags/v0.15.0-synth');
      assert.equal(relJournal.cost, 180);
      assert.equal(subRes.snapshot.budget.reserved, 120, 'Unstarted paused op must not alter reservation');

      const refeed = evaluateDeliveryReplay({
        ...cloneJson(input),
        registry: cloneJson(subRes.registry),
        snapshot: subRes.snapshot,
        interrupt: null,
      });
      assert.equal(refeed.status, 'withheld');
      assert.equal(refeed.outcome, 'paused');
      assert.equal(refeed.summary.dispatchedInThisRun, 0);
      assert.deepEqual(refeed.snapshot, subRes.snapshot);
    }

    // 4. Mutable authorization/approval fields are NOT frozen in manifest and ARE rechecked on resume
    const renewedInput = {
      ...cloneJson(input),
      nowMs: FIXED_EXPIRES_AT_MS + 1000,
      registry: cloneJson(registry),
      snapshot,
      interrupt: null,
    };
    for (const g of renewedInput.grants) g.expiresAtMs = FIXED_EXPIRES_AT_MS + 60_000;
    for (const op of renewedInput.operations) op.review.expiresAtMs = FIXED_EXPIRES_AT_MS + 60_000;
    const renewedRes = evaluateDeliveryReplay(renewedInput);
    assert.equal(renewedRes.status, 'measured', 'Renewed mutable expiry must still be rechecked and allowed');
    assert.equal(renewedRes.summary.completedCount, 5);
  });

  registerTest('Regression R3 (duplicate_schedule_event): rejects multiple operations sharing one 12B schedule event in catalog and snapshot', () => {
    // 1. Exact repro from review: set push's scheduleEventId to 'A3' (shared with commit)
    const dupEventInput = createDeliveryInput();
    dupEventInput.operations.find((o) => o.operationKey === 'op-02-push').scheduleEventId = 'A3';
    const res = evaluateDeliveryReplay(dupEventInput);
    assert.equal(res.status, 'withheld');
    assert.equal(res.outcome, 'withheld');
    assert.equal(res.summary.dispatchedInThisRun, 0);
    assert.equal(res.summary.completedCount, 0);
    assert.ok(res.reasons.includes('duplicate_schedule_event'));

    // Reversed order must also withhold with duplicate_schedule_event and 0 dispatches
    const revRes = evaluateDeliveryReplay(reverseDeliveryInputOrder(dupEventInput));
    assert.equal(revRes.status, 'withheld');
    assert.equal(revRes.summary.dispatchedInThisRun, 0);
    assert.ok(revRes.reasons.includes('duplicate_schedule_event'));

    // 2. Same class in snapshot: crafted snapshot with duplicate scheduleEventId in actionManifest pauses cleanly
    const { snapshot, registry } = createCutSnapshot('push', 'after_intent');
    const badSnap = cloneJson(snapshot);
    badSnap.actionManifest.find((m) => m.operationKey === 'op-02-push').scheduleEventId = 'A3';
    badSnap.journal.find((j) => j.operationKey === 'op-02-push').scheduleEventId = 'A3';
    badSnap.snapshotDigest = computeSnapshotDigest(badSnap);
    const snapRes = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(registry), snapshot: badSnap }),
    );
    assert.equal(snapRes.status, 'withheld');
    assert.equal(snapRes.outcome, 'paused');
    assert.equal(snapRes.summary.dispatchedInThisRun, 0);
    assert.ok(snapRes.reasons.includes('duplicate_schedule_event'));
    assert.deepEqual(snapRes.snapshot, badSnap);
  });

  registerTest('Regression R4 (byte-identical 12B replay verification): rejects fabricated internally-consistent schedule and tampered assumptions/ledger', () => {
    // 1. Fabricated internally self-consistent schedule (passes all arithmetic & digest self-checks, but does NOT match 12B evaluateReplay!)
    const fabricated = createDeliveryInput();
    // Bump serial makespanMs & idleMs by +500 and update comparison so every arithmetic identity still holds!
    fabricated.schedule.serial.makespanMs += 500;
    fabricated.schedule.serial.idleMs += 500;
    fabricated.schedule.comparison.serialMakespanMs = fabricated.schedule.serial.makespanMs;
    fabricated.schedule.comparison.savedMs =
      fabricated.schedule.serial.makespanMs - fabricated.schedule.scheduled.makespanMs;
    fabricated.schedule.comparison.simulatedSpeedupRatio =
      fabricated.schedule.serial.makespanMs / fabricated.schedule.scheduled.makespanMs;
    fabricated.scheduleSha256 = computeScheduleDigest(fabricated.schedule);

    const fabRes = evaluateDeliveryReplay(fabricated);
    assert.equal(fabRes.status, 'withheld', 'Fabricated internally-consistent schedule must be rejected');
    assert.equal(fabRes.outcome, 'withheld');
    assert.equal(fabRes.summary.dispatchedInThisRun, 0);
    assert.ok(fabRes.reasons.includes('schedule_replay_mismatch'));

    // 2. Tampered scheduleBinding.assumptions (digest mismatch) fails closed
    const badAssump = createDeliveryInput();
    assert.equal(typeof badAssump.scheduleBinding.assumptions, 'string');
    assert.equal(typeof badAssump.scheduleBinding.ledger, 'string');
    badAssump.scheduleBinding.assumptions = `${badAssump.scheduleBinding.assumptions} `;
    const badAssumpRes = evaluateDeliveryReplay(badAssump);
    assert.equal(badAssumpRes.status, 'withheld');
    assert.equal(badAssumpRes.summary.dispatchedInThisRun, 0);
    assert.ok(badAssumpRes.reasons.includes('schedule_binding_mismatch'));

    // 3. Tampered scheduleBinding.ledger (digest mismatch) fails closed
    const badLedger = createDeliveryInput();
    badLedger.scheduleBinding.ledger = `${badLedger.scheduleBinding.ledger} `;
    const badLedgerRes = evaluateDeliveryReplay(badLedger);
    assert.equal(badLedgerRes.status, 'withheld');
    assert.equal(badLedgerRes.summary.dispatchedInThisRun, 0);
    assert.ok(badLedgerRes.reasons.includes('schedule_binding_mismatch'));

    // 4. Malformed JSON in scheduleBinding.assumptions (with matching sha256) fails replay cleanly without crashing
    const corruptAssumpText = '{"broken":';
    const corruptAssumpSha = sha256HexLocal(corruptAssumpText);
    const corruptInput = createDeliveryInput();
    corruptInput.scheduleBinding.assumptions = corruptAssumpText;
    corruptInput.scheduleBinding.assumptionsSha256 = corruptAssumpSha;
    corruptInput.schedule.assumptionsSha256 = corruptAssumpSha;
    corruptInput.scheduleSha256 = computeScheduleDigest(corruptInput.schedule);
    const corruptRes = evaluateDeliveryReplay(corruptInput);
    assert.equal(corruptRes.status, 'withheld');
    assert.equal(corruptRes.summary.dispatchedInThisRun, 0);
    assert.ok(corruptRes.reasons.includes('schedule_replay_failed'));
  });

  registerTest('Regression R5 (untested failure modes): intent_recorded 15A rechecks, fresh registry effect without journal, and persistent pause re-feed', () => {
    const { snapshot: intentSnap, registry: intentReg } = createCutSnapshot('push', 'after_intent');

    // 1a. Resume at intent_recorded with stale review (stale revision + expired) -> 15A recheck pauses with 0 dispatches
    const staleRevInput = createDeliveryInput({
      registry: cloneJson(intentReg),
      snapshot: intentSnap,
    });
    staleRevInput.operations.find((o) => o.operationKey === 'op-02-push').review.revision =
      'rev-stage15-0000-stale';
    const staleRevRes = evaluateDeliveryReplay(staleRevInput);
    assert.equal(staleRevRes.status, 'withheld');
    assert.equal(staleRevRes.outcome, 'paused');
    assert.equal(staleRevRes.summary.dispatchedInThisRun, 0);
    assert.ok(staleRevRes.reasons.includes('resume_authority_recheck_failed'));
    assert.ok(staleRevRes.reasons.includes('review_stale_revision'));

    const expiredRevInput = createDeliveryInput({
      registry: cloneJson(intentReg),
      snapshot: intentSnap,
    });
    expiredRevInput.operations.find((o) => o.operationKey === 'op-02-push').review.expiresAtMs =
      FIXED_NOW_MS;
    const expiredRevRes = evaluateDeliveryReplay(expiredRevInput);
    assert.equal(expiredRevRes.status, 'withheld');
    assert.equal(expiredRevRes.outcome, 'paused');
    assert.equal(expiredRevRes.summary.dispatchedInThisRun, 0);
    assert.ok(expiredRevRes.reasons.includes('resume_authority_recheck_failed'));
    assert.ok(expiredRevRes.reasons.includes('review_expired'));

    // 1b. Resume at intent_recorded with altered payload digest (grant-side hits 15A recheck; op-side hits binding check)
    const badGrantDigestInput = createDeliveryInput({
      registry: cloneJson(intentReg),
      snapshot: intentSnap,
    });
    badGrantDigestInput.grants.find((g) => g.id === 'grant-02-push').payloadDigest = 'd'.repeat(64);
    const badGrantDigestRes = evaluateDeliveryReplay(badGrantDigestInput);
    assert.equal(badGrantDigestRes.status, 'withheld');
    assert.equal(badGrantDigestRes.outcome, 'paused');
    assert.equal(badGrantDigestRes.summary.dispatchedInThisRun, 0);
    assert.ok(badGrantDigestRes.reasons.includes('resume_authority_recheck_failed'));
    assert.ok(badGrantDigestRes.reasons.includes('grant_payload_mismatch'));

    const badOpDigestInput = createDeliveryInput({
      registry: cloneJson(intentReg),
      snapshot: intentSnap,
    });
    badOpDigestInput.operations.find((o) => o.operationKey === 'op-02-push').payloadDigest =
      'e'.repeat(64);
    const badOpDigestRes = evaluateDeliveryReplay(badOpDigestInput);
    assert.equal(badOpDigestRes.status, 'withheld');
    assert.equal(badOpDigestRes.outcome, 'paused');
    assert.equal(badOpDigestRes.summary.dispatchedInThisRun, 0);
    assert.ok(badOpDigestRes.reasons.includes('resume_binding_changed'));

    // 1c. Resume at intent_recorded with grant for another action -> 15A recheck pauses with 0 dispatches
    const wrongActionGrantInput = createDeliveryInput({
      registry: cloneJson(intentReg),
      snapshot: intentSnap,
    });
    wrongActionGrantInput.grants.find((g) => g.id === 'grant-02-push').action = 'merge';
    const wrongActionGrantRes = evaluateDeliveryReplay(wrongActionGrantInput);
    assert.equal(wrongActionGrantRes.status, 'withheld');
    assert.equal(wrongActionGrantRes.outcome, 'paused');
    assert.equal(wrongActionGrantRes.summary.dispatchedInThisRun, 0);
    assert.ok(wrongActionGrantRes.reasons.includes('resume_authority_recheck_failed'));
    assert.ok(wrongActionGrantRes.reasons.includes('grant_action_mismatch'));

    // 1d. Resume at intent_recorded with consumed grant -> 15A recheck pauses with 0 dispatches
    const consumedGrantSnap = cloneJson(intentSnap);
    consumedGrantSnap.consumedGrantIds.push('grant-02-push');
    consumedGrantSnap.snapshotDigest = computeSnapshotDigest(consumedGrantSnap);
    const consumedGrantRes = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(intentReg), snapshot: consumedGrantSnap }),
    );
    assert.equal(consumedGrantRes.status, 'withheld');
    assert.equal(consumedGrantRes.outcome, 'paused');
    assert.equal(consumedGrantRes.summary.dispatchedInThisRun, 0);
    assert.ok(consumedGrantRes.reasons.includes('resume_authority_recheck_failed'));
    assert.ok(consumedGrantRes.reasons.includes('grant_already_consumed'));

    // 2. Fresh operation whose registry effect already exists with NO journal entry pauses with 0 dispatches
    // (both with a valid grant AND even if the grant is revoked so it never falsely marks as denied)
    const { snapshot: commitDoneSnap } = createCutSnapshot('push', 'after_effect');
    const orphanEffSnap = cloneJson(commitDoneSnap);
    orphanEffSnap.journal = orphanEffSnap.journal.filter((j) => j.operationKey !== 'op-02-push');
    orphanEffSnap.budget.reserved = 0; // push has no journal intent, so no in-flight reservation
    orphanEffSnap.snapshotDigest = computeSnapshotDigest(orphanEffSnap);

    const orphanEffRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(orphanEffSnap.registry),
        snapshot: orphanEffSnap,
      }),
    );
    assert.equal(orphanEffRes.status, 'withheld');
    assert.equal(orphanEffRes.outcome, 'paused');
    assert.equal(orphanEffRes.summary.dispatchedInThisRun, 0);
    assert.equal(orphanEffRes.summary.debitedInThisRun, 0);
    assert.equal(orphanEffRes.decisionsById['case-02-push'], 'paused');
    assert.ok(orphanEffRes.reasons.includes('unexpected_registry_effect_without_journal'));

    const orphanRevokedInput = createDeliveryInput({
      registry: cloneJson(orphanEffSnap.registry),
      snapshot: orphanEffSnap,
    });
    orphanRevokedInput.grants.find((g) => g.id === 'grant-02-push').revoked = true;
    const orphanRevokedRes = evaluateDeliveryReplay(orphanRevokedInput);
    assert.equal(orphanRevokedRes.status, 'withheld');
    assert.equal(orphanRevokedRes.outcome, 'paused');
    assert.equal(orphanRevokedRes.summary.dispatchedInThisRun, 0);
    assert.equal(orphanRevokedRes.decisionsById['case-02-push'], 'paused');
    assert.ok(orphanRevokedRes.reasons.includes('unexpected_registry_effect_without_journal'));

    // 3. Pause the run, then resume from that pause's output snapshot: pause persists & zero evidence changes
    const pauseRuns = [
      // (a) Revoked grant at after_intent -> paused -> resume with restored valid grant
      () => {
        const revIn = createDeliveryInput({
          registry: cloneJson(intentReg),
          snapshot: intentSnap,
        });
        revIn.grants.find((g) => g.id === 'grant-02-push').revoked = true;
        return evaluateDeliveryReplay(revIn);
      },
      // (b) Missing receipt at after_receipt -> paused -> resume
      () => {
        const { snapshot: rcptSnap, registry: rcptReg } = createCutSnapshot('push', 'after_receipt');
        const noRcpt = cloneJson(rcptSnap);
        noRcpt.receipts = noRcpt.receipts.filter((r) => r.operationKey !== 'op-02-push');
        noRcpt.snapshotDigest = computeSnapshotDigest(noRcpt);
        return evaluateDeliveryReplay(
          createDeliveryInput({ registry: cloneJson(rcptReg), snapshot: noRcpt }),
        );
      },
      // (c) Fresh unknown execution status -> paused -> resume with executionStatus='not_executed'
      () => {
        const unkIn = createDeliveryInput();
        unkIn.operations.find((o) => o.operationKey === 'op-03-open-request').executionStatus =
          'unknown';
        return evaluateDeliveryReplay(unkIn);
      },
    ];

    for (const makePaused of pauseRuns) {
      const paused = makePaused();
      assert.equal(paused.status, 'withheld');
      assert.equal(paused.outcome, 'paused');
      const resumed = evaluateDeliveryReplay(
        createDeliveryInput({ registry: cloneJson(paused.registry), snapshot: paused.snapshot }),
      );
      assert.equal(resumed.status, 'withheld');
      assert.equal(resumed.outcome, 'paused');
      assert.equal(resumed.summary.dispatchedInThisRun, 0);
      assert.equal(resumed.summary.debitedInThisRun, 0);
      assert.deepEqual(resumed.snapshot, paused.snapshot, 'Evidence must not change on re-resuming a paused snapshot');
      assert.equal(resumed.logicalStateDigest, paused.logicalStateDigest);
    }
  });

  registerTest('Regression F1 (registry proof & state preservation): completed or in-flight snapshot with null/unavailable registry pauses, preserves complete state, and proves recovery on restart', () => {
    const baseInput = createDeliveryInput();
    const baseline = evaluateDeliveryReplay(baseInput);
    assert.equal(baseline.status, 'measured');

    // (a) Completed snapshot with registry = null must pause (CLI exit 1) and preserve complete state
    const nullRegSnap = cloneJson(baseline.snapshot);
    nullRegSnap.registry = null;
    nullRegSnap.snapshotDigest = computeSnapshotDigest(nullRegSnap);

    const nullRegCli = runCli(
      JSON.stringify(createDeliveryInput({ registry: null, snapshot: nullRegSnap })),
    );
    assert.equal(nullRegCli.status, 1, 'Completed snapshot with registry=null must exit 1 (withheld/paused)');
    assert.equal(nullRegCli.stderr, '');
    assert.equal(nullRegCli.json.status, 'withheld');
    assert.equal(nullRegCli.json.outcome, 'paused');
    assert.equal(nullRegCli.json.summary.dispatchedInThisRun, 0);
    assert.equal(nullRegCli.json.summary.debitedInThisRun, 0);
    assert.equal(nullRegCli.json.summary.completedCount, 5);
    assert.ok(nullRegCli.json.reasons.includes('registry_unavailable'));
    assert.deepEqual(nullRegCli.json.snapshot, nullRegSnap, 'Paused snapshot must preserve complete state unchanged');

    // Re-feeding while registry is still null stays paused
    const nullRegRefeed = evaluateDeliveryReplay(
      createDeliveryInput({ registry: null, snapshot: nullRegCli.json.snapshot }),
    );
    assert.equal(nullRegRefeed.status, 'withheld');
    assert.equal(nullRegRefeed.outcome, 'paused');
    assert.ok(nullRegRefeed.reasons.includes('registry_unavailable'));
    assert.deepEqual(nullRegRefeed.snapshot, nullRegSnap);

    // Restoring authoritative registry on restart proves complete state was preserved
    const restoredFromNull = cloneJson(nullRegCli.json.snapshot);
    restoredFromNull.registry = cloneJson(baseline.snapshot.registry);
    restoredFromNull.snapshotDigest = computeSnapshotDigest(restoredFromNull);
    const nullRegRecovered = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(baseline.registry), snapshot: restoredFromNull }),
    );
    assert.equal(nullRegRecovered.status, 'measured');
    assert.equal(nullRegRecovered.outcome, 'completed');
    assert.equal(nullRegRecovered.summary.dispatchedInThisRun, 0);
    assert.equal(nullRegRecovered.summary.debitedInThisRun, 0);
    assert.equal(nullRegRecovered.logicalStateDigest, baseline.logicalStateDigest);

    // (b) Completed snapshot with registry.available = false (both with effects and with empty effects) must pause
    for (const emptyEffects of [false, true]) {
      const unavailDoneSnap = cloneJson(baseline.snapshot);
      unavailDoneSnap.registry.available = false;
      if (emptyEffects) unavailDoneSnap.registry.effects = [];
      unavailDoneSnap.snapshotDigest = computeSnapshotDigest(unavailDoneSnap);

      const res = evaluateDeliveryReplay(
        createDeliveryInput({
          registry: cloneJson(unavailDoneSnap.registry),
          snapshot: unavailDoneSnap,
        }),
      );
      assert.equal(res.status, 'withheld', `completed snapshot available=false (empty=${emptyEffects}) must pause`);
      assert.equal(res.outcome, 'paused');
      assert.equal(res.summary.dispatchedInThisRun, 0);
      assert.equal(res.summary.debitedInThisRun, 0);
      assert.ok(res.reasons.includes('registry_unavailable'));
      assert.deepEqual(res.snapshot, unavailDoneSnap);

      // Re-enabling registry with empty effects must still fail receipt/debit proof unconditionally
      const reenabled = cloneJson(res.snapshot);
      reenabled.registry.available = true;
      reenabled.snapshotDigest = computeSnapshotDigest(reenabled);
      const reenabledRes = evaluateDeliveryReplay(
        createDeliveryInput({ registry: cloneJson(reenabled.registry), snapshot: reenabled }),
      );
      if (emptyEffects) {
        assert.equal(reenabledRes.status, 'withheld');
        assert.equal(reenabledRes.outcome, 'paused');
        assert.ok(reenabledRes.reasons.includes('receipt_without_registry_effect'));
        assert.ok(reenabledRes.reasons.includes('debit_linkage_mismatch'));
      } else {
        assert.equal(reenabledRes.status, 'measured');
        assert.equal(reenabledRes.logicalStateDigest, baseline.logicalStateDigest);
      }
    }

    // (c) Unavailable registry on in-flight cut preserves complete state and completes cleanly once registry returns
    const { snapshot: intentSnap } = createCutSnapshot('push', 'after_intent');
    const unavailIntentSnap = cloneJson(intentSnap);
    unavailIntentSnap.registry.available = false;
    unavailIntentSnap.snapshotDigest = computeSnapshotDigest(unavailIntentSnap);

    const pausedIntent = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(unavailIntentSnap.registry),
        snapshot: unavailIntentSnap,
      }),
    );
    assert.equal(pausedIntent.status, 'withheld');
    assert.equal(pausedIntent.outcome, 'paused');
    assert.equal(pausedIntent.summary.dispatchedInThisRun, 0);
    assert.ok(pausedIntent.reasons.includes('registry_unavailable'));
    assert.deepEqual(pausedIntent.snapshot, unavailIntentSnap);

    const restoredIntent = cloneJson(pausedIntent.snapshot);
    restoredIntent.registry.available = true;
    restoredIntent.snapshotDigest = computeSnapshotDigest(restoredIntent);
    const recoveredIntent = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(restoredIntent.registry),
        snapshot: restoredIntent,
      }),
    );
    assert.equal(recoveredIntent.status, 'measured');
    assert.equal(recoveredIntent.outcome, 'completed');
    assert.equal(recoveredIntent.logicalStateDigest, baseline.logicalStateDigest);
    assert.equal(recoveredIntent.snapshot.budget.used, TOTAL_VALID_COST);
    assert.equal(recoveredIntent.snapshot.budget.reserved, 0);

    // (d) Tampered effect present even while registry.available=false is still caught unconditionally
    const tamperedUnavail = cloneJson(baseline.snapshot);
    tamperedUnavail.registry.available = false;
    tamperedUnavail.registry.effects.find((e) => e.operationKey === 'op-01-commit').target =
      'refs/heads/tampered';
    tamperedUnavail.snapshotDigest = computeSnapshotDigest(tamperedUnavail);
    const tamperedRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(tamperedUnavail.registry),
        snapshot: tamperedUnavail,
      }),
    );
    assert.equal(tamperedRes.status, 'withheld');
    assert.equal(tamperedRes.outcome, 'paused');
    assert.ok(tamperedRes.reasons.includes('receipt_effect_mismatch'));
    assert.deepEqual(tamperedRes.snapshot, tamperedUnavail);
  });

  registerTest('Regression F2 (budget preservation on unmetered resume): missing top-level meter never overwrites snap.budget across all cuts and completed state, preserves ledger checks, and proves recovery on restart', () => {
    const baseInput = createDeliveryInput();
    const baseline = evaluateDeliveryReplay(baseInput);
    assert.equal(baseline.status, 'measured');

    const badBudgets = [
      { meterAvailable: false, cap: 1000, used: 0, reserved: 0 },
      null,
      { meterAvailable: true, cap: null, used: 0, reserved: 0 },
    ];

    const snapshotsToTest = [
      ...INTERRUPT_POINTS.map((point) => {
        const cut = createCutSnapshot('push', point);
        return {
          label: `push/${point}`,
          snapshot: cut.snapshot,
          registry: cut.registry,
        };
      }),
      { label: 'completed', snapshot: baseline.snapshot, registry: baseline.registry },
    ];

    for (const { label, snapshot: origSnap, registry: origReg } of snapshotsToTest) {
      for (const badBudget of badBudgets) {
        const paused = evaluateDeliveryReplay(
          createDeliveryInput({
            registry: cloneJson(origReg),
            snapshot: origSnap,
            budget: badBudget,
          }),
        );
        assert.equal(paused.status, 'withheld', `${label} must withhold on missing meter`);
        assert.equal(paused.outcome, 'paused', `${label} must pause on missing meter`);
        assert.equal(paused.summary.dispatchedInThisRun, 0);
        assert.equal(paused.summary.debitedInThisRun, 0);
        assert.ok(paused.reasons.includes('budget_meter_missing'));
        assert.deepEqual(
          paused.snapshot.budget,
          origSnap.budget,
          `${label} must carry snap.budget unchanged`,
        );
        assert.deepEqual(
          paused.snapshot,
          origSnap,
          `${label} must preserve complete snapshot state`,
        );

        // Re-feed while meter is still missing stays paused with unchanged state
        const stillPaused = evaluateDeliveryReplay(
          createDeliveryInput({
            registry: cloneJson(paused.registry),
            snapshot: paused.snapshot,
            budget: badBudget,
          }),
        );
        assert.equal(stillPaused.status, 'withheld');
        assert.equal(stillPaused.outcome, 'paused');
        assert.ok(stillPaused.reasons.includes('budget_meter_missing'));
        assert.deepEqual(stillPaused.snapshot, origSnap);

        // Restart with meter restored reconciles ledger and matches uninterrupted baseline
        const recovered = evaluateDeliveryReplay(
          createDeliveryInput({
            registry: cloneJson(paused.registry),
            snapshot: paused.snapshot,
          }),
        );
        assert.equal(recovered.status, 'measured', `${label} must recover when meter returns`);
        assert.equal(recovered.outcome, 'completed');
        assert.equal(recovered.logicalStateDigest, baseline.logicalStateDigest);
        assert.equal(recovered.snapshot.budget.used, TOTAL_VALID_COST);
        assert.equal(recovered.snapshot.budget.reserved, 0);
      }
    }

    // Even when top-level meter is missing, a snapshot with budget.used < sum(debitLedger) still triggers budget_ledger_mismatch
    const { snapshot: rcptSnap, registry: rcptReg } = createCutSnapshot('push', 'after_receipt');
    const badSnapUsed = cloneJson(rcptSnap);
    badSnapUsed.budget.used = 0;
    badSnapUsed.snapshotDigest = computeSnapshotDigest(badSnapUsed);
    const badSnapUsedRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(rcptReg),
        snapshot: badSnapUsed,
        budget: { meterAvailable: false, cap: 1000, used: 0, reserved: 0 },
      }),
    );
    assert.equal(badSnapUsedRes.status, 'withheld');
    assert.equal(badSnapUsedRes.outcome, 'paused');
    assert.ok(badSnapUsedRes.reasons.includes('budget_ledger_mismatch'));

    // Manifest mismatch pause under missing top-level meter still preserves snap.budget (not caller's budget)
    const hijackUnmetered = createDeliveryInput({
      registry: cloneJson(rcptReg),
      snapshot: rcptSnap,
      budget: { meterAvailable: false, cap: 1000, used: 0, reserved: 0 },
    });
    hijackUnmetered.operations.find((o) => o.operationKey === 'op-02-push').target =
      'origin/hijacked-unmetered';
    const hijackRes = evaluateDeliveryReplay(hijackUnmetered);
    assert.equal(hijackRes.status, 'withheld');
    assert.equal(hijackRes.outcome, 'paused');
    assert.ok(hijackRes.reasons.includes('resume_binding_changed'));
    assert.deepEqual(hijackRes.snapshot.budget, rcptSnap.budget);
  });

  registerTest('Regression F3 (pinned schedule order & eligible action-order enforcement): dispatch order follows pinned 12B events, not lexical op.id; out-of-order eligible actions pause before dispatch; denied ops do not block eligible order; paused delivery blocks later effects', () => {
    // 1. Exact F3 repro: rename merge's id to case-00-merge (lexically before case-01-commit)
    const renamedInput = createDeliveryInput();
    renamedInput.operations.find((o) => o.operationKey === 'op-04-merge').id = 'case-00-merge';

    // 1a. Interrupt at commit/after_effect: ONLY commit dispatched, case-00-merge stays pending
    const cutCommit = evaluateDeliveryReplay({
      ...cloneJson(renamedInput),
      interrupt: { operationKey: 'op-01-commit', point: 'after_effect' },
    });
    assert.equal(cutCommit.status, 'withheld');
    assert.equal(cutCommit.outcome, 'interrupted');
    assert.equal(cutCommit.summary.dispatchedInThisRun, 1);
    assert.deepEqual(
      cutCommit.snapshot.registry.effects.map((e) => e.operationKey),
      ['op-01-commit'],
      'case-00-merge must NOT dispatch before commit (A3)',
    );
    assert.equal(cutCommit.decisionsById['case-00-merge'], 'pending');

    // 1b. Interrupt at push/after_intent and resume: matches uninterrupted renamed baseline & reversed order
    const renamedBaseline = evaluateDeliveryReplay(renamedInput);
    assert.equal(renamedBaseline.status, 'measured');
    assert.equal(renamedBaseline.summary.completedCount, 5);

    const cutPush = evaluateDeliveryReplay({
      ...cloneJson(renamedInput),
      interrupt: { operationKey: 'op-02-push', point: 'after_intent' },
    });
    assert.equal(cutPush.decisionsById['case-01-commit'], 'completed');
    assert.equal(cutPush.decisionsById['case-02-push'], 'intent_recorded');
    assert.equal(cutPush.decisionsById['case-00-merge'], 'pending');
    assert.equal(cutPush.summary.dispatchedInThisRun, 1);

    const resumedRenamed = evaluateDeliveryReplay({
      ...cloneJson(renamedInput),
      registry: cloneJson(cutPush.registry),
      snapshot: cutPush.snapshot,
      interrupt: null,
    });
    assert.equal(resumedRenamed.status, 'measured');
    assert.equal(resumedRenamed.logicalStateDigest, renamedBaseline.logicalStateDigest);

    const reversedRenamed = evaluateDeliveryReplay(reverseDeliveryInputOrder(renamedInput));
    assert.equal(reversedRenamed.status, 'measured');
    assert.equal(reversedRenamed.logicalStateDigest, renamedBaseline.logicalStateDigest);

    // 1c. Tight budget (cap=220 = commit 100 + push 120): schedule order funds commit & push, denies case-00-merge
    const tightBudgetInput = cloneJson(renamedInput);
    tightBudgetInput.budget.cap = 220;
    const tightRes = evaluateDeliveryReplay(tightBudgetInput);
    assert.equal(tightRes.status, 'measured');
    assert.equal(tightRes.decisionsById['case-01-commit'], 'completed');
    assert.equal(tightRes.decisionsById['case-02-push'], 'completed');
    assert.equal(tightRes.decisionsById['case-00-merge'], 'denied');
    assert.equal(tightRes.snapshot.budget.used, 220);

    // 1d. Paused delivery at push prevents later effects (including lexically-earlier case-00-merge) from slipping through
    const pausePushInput = cloneJson(renamedInput);
    pausePushInput.operations.find((o) => o.operationKey === 'op-02-push').executionStatus = 'unknown';
    const pausePushRes = evaluateDeliveryReplay(pausePushInput);
    assert.equal(pausePushRes.status, 'withheld');
    assert.equal(pausePushRes.outcome, 'paused');
    assert.equal(pausePushRes.summary.dispatchedInThisRun, 1);
    assert.equal(pausePushRes.decisionsById['case-01-commit'], 'completed');
    assert.equal(pausePushRes.decisionsById['case-02-push'], 'paused');
    assert.equal(pausePushRes.decisionsById['case-03-open-request'], 'pending');
    assert.equal(pausePushRes.decisionsById['case-00-merge'], 'pending');
    assert.equal(pausePushRes.decisionsById['case-05-release'], 'pending');

    // Resume pause with revoked push grant on renamed snapshot also blocks case-00-merge
    const revokedPushResume = cloneJson(renamedInput);
    revokedPushResume.registry = cloneJson(cutPush.registry);
    revokedPushResume.snapshot = cutPush.snapshot;
    revokedPushResume.grants.find((g) => g.id === 'grant-02-push').revoked = true;
    const revokedPushRes = evaluateDeliveryReplay(revokedPushResume);
    assert.equal(revokedPushRes.status, 'withheld');
    assert.equal(revokedPushRes.outcome, 'paused');
    assert.equal(revokedPushRes.summary.dispatchedInThisRun, 0);
    assert.equal(revokedPushRes.decisionsById['case-00-merge'], 'pending');

    // 2. Swapped schedule events between eligible actions (merge@A3 before commit@D2) pause BEFORE ANY dispatch
    const swappedSchedInput = createDeliveryInput();
    swappedSchedInput.operations.find((o) => o.operationKey === 'op-01-commit').scheduleEventId = 'D2';
    swappedSchedInput.operations.find((o) => o.operationKey === 'op-04-merge').scheduleEventId = 'A3';

    const swappedCli = runCli(JSON.stringify(swappedSchedInput));
    assert.equal(swappedCli.status, 1);
    assert.equal(swappedCli.stderr, '');
    assert.equal(swappedCli.json.status, 'withheld');
    assert.equal(swappedCli.json.outcome, 'paused');
    assert.equal(swappedCli.json.summary.dispatchedInThisRun, 0, 'Must pause before dispatching merge@A3');
    assert.equal(swappedCli.json.summary.debitedInThisRun, 0);
    assert.ok(swappedCli.json.reasons.includes('schedule_action_order_mismatch'));

    // Re-feeding paused action-order snapshot keeps pause and dispatches nothing
    const swappedRefeed = evaluateDeliveryReplay({
      ...cloneJson(swappedSchedInput),
      registry: cloneJson(swappedCli.json.registry),
      snapshot: swappedCli.json.snapshot,
    });
    assert.equal(swappedRefeed.status, 'withheld');
    assert.equal(swappedRefeed.outcome, 'paused');
    assert.equal(swappedRefeed.summary.dispatchedInThisRun, 0);
    assert.ok(swappedRefeed.reasons.includes('schedule_action_order_mismatch'));

    // Reversed input order produces the same pause with 0 dispatches
    const swappedRev = evaluateDeliveryReplay(reverseDeliveryInputOrder(swappedSchedInput));
    assert.equal(swappedRev.status, 'withheld');
    assert.equal(swappedRev.outcome, 'paused');
    assert.equal(swappedRev.summary.dispatchedInThisRun, 0);
    assert.ok(swappedRev.reasons.includes('schedule_action_order_mismatch'));

    // 3. Enforce action order for ELIGIBLE actions only: denied release@A3 does NOT block eligible commit@B4..merge@E4
    const deniedFirstInput = createDeliveryInput({
      grants: [
        createDeliveryGrant('release', { id: 'grant-denied-release-first', revoked: true }),
        createDeliveryGrant('commit'),
        createDeliveryGrant('push'),
        createDeliveryGrant('open-request'),
        createDeliveryGrant('merge'),
      ],
      operations: [
        createDeliveryOperation('release', {
          id: 'deny-release-a3',
          operationKey: 'op-deny-release-a3',
          scheduleEventId: 'A3',
          grantId: 'grant-denied-release-first',
        }),
        createDeliveryOperation('commit', { scheduleEventId: 'B4' }),
        createDeliveryOperation('push', { scheduleEventId: 'C2' }),
        createDeliveryOperation('open-request', { scheduleEventId: 'D2' }),
        createDeliveryOperation('merge', { scheduleEventId: 'E4' }),
      ],
    });
    const deniedFirstRes = evaluateDeliveryReplay(deniedFirstInput);
    assert.equal(deniedFirstRes.status, 'measured');
    assert.equal(deniedFirstRes.outcome, 'completed');
    assert.equal(deniedFirstRes.summary.completedCount, 4);
    assert.equal(deniedFirstRes.summary.deniedCount, 1);
    assert.equal(deniedFirstRes.summary.dispatchedInThisRun, 4);
    assert.equal(deniedFirstRes.decisionsById['deny-release-a3'], 'denied');

    // All-denied batch with reversed event order stays denied (not paused)
    const allDeniedRevSched = createDeliveryInput({
      grants: ACTION_SPECS.map((s) => createDeliveryGrant(s.action, { revoked: true })),
      operations: [
        createDeliveryOperation('release', { scheduleEventId: 'A3' }),
        createDeliveryOperation('merge', { scheduleEventId: 'B4' }),
        createDeliveryOperation('open-request', { scheduleEventId: 'C2' }),
        createDeliveryOperation('push', { scheduleEventId: 'D2' }),
        createDeliveryOperation('commit', { scheduleEventId: 'E4' }),
      ],
    });
    const allDeniedRes = evaluateDeliveryReplay(allDeniedRevSched);
    assert.equal(allDeniedRes.status, 'withheld');
    assert.equal(allDeniedRes.outcome, 'denied');
    assert.equal(allDeniedRes.summary.deniedCount, 5);
    assert.equal(allDeniedRes.summary.dispatchedInThisRun, 0);
  });

  registerTest('Regression R6 (independent authoritative registry & lost snapshot): populated registry with snapshot=null pauses with zero dispatches, unavailable fresh registry pauses, resume validates registry against snapshot, and remote-ahead independent registry reconciles', () => {
    const baseInput = createDeliveryInput();
    const baseline = evaluateDeliveryReplay(baseInput);
    assert.equal(baseline.status, 'measured');
    assert.deepEqual(baseline.registry, baseline.snapshot.registry);
    assert.equal(baseline.registry.effects.length, 5);

    // 1. Lost snapshot after completed baseline: snapshot=null + populated registry MUST pause with 0 dispatches
    const lostBaselineCli = runCli(
      JSON.stringify(createDeliveryInput({ registry: cloneJson(baseline.registry), snapshot: null })),
    );
    assert.equal(lostBaselineCli.status, 1);
    assert.equal(lostBaselineCli.stderr, '');
    assert.equal(lostBaselineCli.json.status, 'withheld');
    assert.equal(lostBaselineCli.json.outcome, 'paused');
    assert.equal(lostBaselineCli.json.summary.dispatchedInThisRun, 0);
    assert.equal(lostBaselineCli.json.summary.debitedInThisRun, 0);
    assert.ok(lostBaselineCli.json.reasons.includes('unexpected_registry_effect_without_journal'));
    assert.equal(lostBaselineCli.json.registry.effects.length, 5);

    // Reversed input order produces identical pause & zero dispatches
    const lostBaselineRev = evaluateDeliveryReplay(
      reverseDeliveryInputOrder(
        createDeliveryInput({ registry: cloneJson(baseline.registry), snapshot: null }),
      ),
    );
    assert.equal(lostBaselineRev.status, 'withheld');
    assert.equal(lostBaselineRev.outcome, 'paused');
    assert.equal(lostBaselineRev.summary.dispatchedInThisRun, 0);
    assert.ok(lostBaselineRev.reasons.includes('unexpected_registry_effect_without_journal'));

    // 2. Lost snapshot after cut (push/after_effect): snapshot=null + cut registry pauses with 0 dispatches
    const cutEff = createCutSnapshot('push', 'after_effect');
    const lostCutRes = evaluateDeliveryReplay(
      createDeliveryInput({ registry: cloneJson(cutEff.registry), snapshot: null }),
    );
    assert.equal(lostCutRes.status, 'withheld');
    assert.equal(lostCutRes.outcome, 'paused');
    assert.equal(lostCutRes.summary.dispatchedInThisRun, 0);
    assert.equal(lostCutRes.summary.debitedInThisRun, 0);
    assert.ok(lostCutRes.reasons.includes('unexpected_registry_effect_without_journal'));

    // 3. Unavailable or null registry on first run pauses BEFORE any dispatch
    for (const badReg of [null, { available: false, effects: [] }]) {
      const firstUnavail = evaluateDeliveryReplay(
        createDeliveryInput({ registry: badReg, snapshot: null }),
      );
      assert.equal(firstUnavail.status, 'withheld');
      assert.equal(firstUnavail.outcome, 'paused');
      assert.equal(firstUnavail.summary.dispatchedInThisRun, 0);
      assert.equal(firstUnavail.summary.debitedInThisRun, 0);
      assert.ok(firstUnavail.reasons.includes('registry_unavailable'));
    }

    // 4. Resume with stale empty registry against a snapshot that already executed commit pauses with registry_snapshot_mismatch
    const cutIntent = createCutSnapshot('push', 'after_intent');
    const staleEmptyRegRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: { available: true, effects: [] },
        snapshot: cutIntent.snapshot,
      }),
    );
    assert.equal(staleEmptyRegRes.status, 'withheld');
    assert.equal(staleEmptyRegRes.outcome, 'paused');
    assert.equal(staleEmptyRegRes.summary.dispatchedInThisRun, 0);
    assert.ok(staleEmptyRegRes.reasons.includes('registry_snapshot_mismatch'));
    assert.deepEqual(staleEmptyRegRes.snapshot, cutIntent.snapshot);

    // 5. Resume with tampered authoritative registry effect contradicting snapshot pauses with registry_snapshot_mismatch
    const tamperedLiveReg = cloneJson(cutEff.registry);
    tamperedLiveReg.effects.find((e) => e.operationKey === 'op-02-push').target =
      'origin/tampered-live';
    const tamperedLiveRes = evaluateDeliveryReplay(
      createDeliveryInput({ registry: tamperedLiveReg, snapshot: cutEff.snapshot }),
    );
    assert.equal(tamperedLiveRes.status, 'withheld');
    assert.equal(tamperedLiveRes.outcome, 'paused');
    assert.equal(tamperedLiveRes.summary.dispatchedInThisRun, 0);
    assert.ok(tamperedLiveRes.reasons.includes('registry_snapshot_mismatch'));
    assert.deepEqual(tamperedLiveRes.snapshot, cutEff.snapshot);

    // 6. Resume with temporarily unavailable authoritative registry preserves valid snapshot and recovers once registry returns
    const tempUnavailRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: { available: false, effects: [] },
        snapshot: cutIntent.snapshot,
      }),
    );
    assert.equal(tempUnavailRes.status, 'withheld');
    assert.equal(tempUnavailRes.outcome, 'paused');
    assert.equal(tempUnavailRes.summary.dispatchedInThisRun, 0);
    assert.ok(tempUnavailRes.reasons.includes('registry_unavailable'));
    assert.deepEqual(tempUnavailRes.snapshot, cutIntent.snapshot);

    const recoveredRegRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(cutIntent.registry),
        snapshot: tempUnavailRes.snapshot,
      }),
    );
    assert.equal(recoveredRegRes.status, 'measured');
    assert.equal(recoveredRegRes.logicalStateDigest, baseline.logicalStateDigest);

    // 7. True independent remote-ahead recovery: snapshot at push/after_intent (only commit in snap.registry)
    // combined with authoritative registry already holding [commit, push] reconciles without dispatching push twice!
    const remoteAheadRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(cutEff.registry),
        snapshot: cutIntent.snapshot,
      }),
    );
    assert.equal(remoteAheadRes.status, 'measured');
    assert.equal(remoteAheadRes.summary.dispatchedInThisRun, 3);
    assert.equal(remoteAheadRes.summary.reconciledInThisRun, 1);
    assert.equal(remoteAheadRes.summary.duplicateEffects, 0);
    assert.equal(remoteAheadRes.logicalStateDigest, baseline.logicalStateDigest);

    // 8. Tampered remote-ahead effect (target mismatch) pauses with registry_effect_mismatch and 0 dispatches
    const badRemoteAheadReg = cloneJson(cutEff.registry);
    badRemoteAheadReg.effects.find((e) => e.operationKey === 'op-02-push').target =
      'origin/tampered-ahead';
    const badRemoteAheadRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: badRemoteAheadReg,
        snapshot: cutIntent.snapshot,
      }),
    );
    assert.equal(badRemoteAheadRes.status, 'withheld');
    assert.equal(badRemoteAheadRes.outcome, 'paused');
    assert.equal(badRemoteAheadRes.summary.dispatchedInThisRun, 0);
    assert.ok(badRemoteAheadRes.reasons.includes('registry_effect_mismatch'));

    // 9. Foreign unjournaled effect in fresh authoritative registry pauses before dispatch
    const foreignEffReg = {
      available: true,
      effects: [
        {
          ...cloneJson(baseline.registry.effects[0]),
          effectId: 'eff-foreign-999',
          operationKey: 'op-foreign-999',
          grantId: 'grant-foreign-999',
        },
      ],
    };
    const foreignRes = evaluateDeliveryReplay(
      createDeliveryInput({ registry: foreignEffReg, snapshot: null }),
    );
    assert.equal(foreignRes.status, 'withheld');
    assert.equal(foreignRes.outcome, 'paused');
    assert.equal(foreignRes.summary.dispatchedInThisRun, 0);
    assert.ok(foreignRes.reasons.includes('unexpected_registry_effect_without_journal'));
  });

  registerTest('Regression R7 (meter reconciliation on resume): contradictory top-level budget.used or budget.reserved pauses without dispatch, while matching non-zero pre-run base reconciles cleanly', () => {
    const cutIntent = createCutSnapshot('push', 'after_intent');

    // 1. Exact review repro: resume push/after_intent with budget.used=900, cap=1000 MUST pause (CLI exit 1) with 0 dispatches
    const highUsedCli = runCli(
      JSON.stringify(
        createDeliveryInput({
          registry: cloneJson(cutIntent.registry),
          snapshot: cutIntent.snapshot,
          budget: { meterAvailable: true, cap: 1000, used: 900, reserved: 0 },
        }),
      ),
    );
    assert.equal(highUsedCli.status, 1);
    assert.equal(highUsedCli.stderr, '');
    assert.equal(highUsedCli.json.status, 'withheld');
    assert.equal(highUsedCli.json.outcome, 'paused');
    assert.equal(highUsedCli.json.summary.dispatchedInThisRun, 0);
    assert.equal(highUsedCli.json.summary.debitedInThisRun, 0);
    assert.ok(highUsedCli.json.reasons.includes('budget_meter_mismatch'));
    assert.deepEqual(highUsedCli.json.snapshot, cutIntent.snapshot);

    // 2. Slightly elevated base.used (still well under cap) and mismatched base.reserved also pause
    for (const badBudget of [
      { meterAvailable: true, cap: 1000, used: 1, reserved: 0 },
      { meterAvailable: true, cap: 1000, used: 0, reserved: 50 },
    ]) {
      const res = evaluateDeliveryReplay(
        createDeliveryInput({
          registry: cloneJson(cutIntent.registry),
          snapshot: cutIntent.snapshot,
          budget: badBudget,
        }),
      );
      assert.equal(res.status, 'withheld');
      assert.equal(res.outcome, 'paused');
      assert.equal(res.summary.dispatchedInThisRun, 0);
      assert.equal(res.summary.debitedInThisRun, 0);
      assert.ok(res.reasons.includes('budget_meter_mismatch'));
      assert.deepEqual(res.snapshot, cutIntent.snapshot);
    }

    // 3. Null top-level used or reserved on resume pauses with budget_meter_missing and preserves snapshot
    for (const nullFieldBudget of [
      { meterAvailable: true, cap: 1000, used: null, reserved: 0 },
      { meterAvailable: true, cap: 1000, used: 0, reserved: null },
    ]) {
      const res = evaluateDeliveryReplay(
        createDeliveryInput({
          registry: cloneJson(cutIntent.registry),
          snapshot: cutIntent.snapshot,
          budget: nullFieldBudget,
        }),
      );
      assert.equal(res.status, 'withheld');
      assert.equal(res.outcome, 'paused');
      assert.equal(res.summary.dispatchedInThisRun, 0);
      assert.ok(res.reasons.includes('budget_meter_missing'));
      assert.deepEqual(res.snapshot, cutIntent.snapshot);
    }

    // 4. Inflated snap.budget.used above base.used + sum(debitLedger) (still under cap) pauses with budget_meter_mismatch
    const inflatedSnap = cloneJson(cutIntent.snapshot);
    inflatedSnap.budget.used = 250; // commit only debited 100, base.used is 0
    inflatedSnap.snapshotDigest = computeSnapshotDigest(inflatedSnap);
    const inflatedRes = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(cutIntent.registry),
        snapshot: inflatedSnap,
      }),
    );
    assert.equal(inflatedRes.status, 'withheld');
    assert.equal(inflatedRes.outcome, 'paused');
    assert.equal(inflatedRes.summary.dispatchedInThisRun, 0);
    assert.ok(inflatedRes.reasons.includes('budget_meter_mismatch'));

    // 5. Non-zero pre-run base budget (used: 150, reserved: 50) reconciles cleanly across all 4 cuts,
    // and rejects lowered base.used (0) or altered base.reserved (0)
    const preRunBase = { meterAvailable: true, cap: 1000, used: 150, reserved: 50 };
    const nonZeroBaseline = evaluateDeliveryReplay(createDeliveryInput({ budget: preRunBase }));
    assert.equal(nonZeroBaseline.status, 'measured');
    assert.equal(nonZeroBaseline.snapshot.budget.used, 150 + TOTAL_VALID_COST);
    assert.equal(nonZeroBaseline.snapshot.budget.reserved, 50);

    for (const point of INTERRUPT_POINTS) {
      const cut = createCutSnapshot('push', point, { budget: preRunBase });
      const resumed = evaluateDeliveryReplay(
        createDeliveryInput({
          budget: preRunBase,
          registry: cloneJson(cut.registry),
          snapshot: cut.snapshot,
        }),
      );
      assert.equal(resumed.status, 'measured', `Non-zero base resume failed at ${point}`);
      assert.equal(resumed.logicalStateDigest, nonZeroBaseline.logicalStateDigest);

      const loweredBaseRes = evaluateDeliveryReplay(
        createDeliveryInput({
          budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 50 },
          registry: cloneJson(cut.registry),
          snapshot: cut.snapshot,
        }),
      );
      assert.equal(loweredBaseRes.status, 'withheld');
      assert.equal(loweredBaseRes.outcome, 'paused');
      assert.equal(loweredBaseRes.summary.dispatchedInThisRun, 0);
      assert.ok(loweredBaseRes.reasons.includes('budget_meter_mismatch'));
    }
  });

  registerTest('Regression R8 (unreached interrupt): denied target op, already-completed op, or already-past interrupt point on resume withholds with interrupt_not_reached', () => {
    // 1. Target op denied in a mixed batch -> withheld with interrupt_not_reached (CLI exit 1), never measured
    const deniedTargetInput = createDeliveryInput({
      grants: [
        createDeliveryGrant('commit', { id: 'grant-revoked-cut', revoked: true }),
        createDeliveryGrant('push'),
      ],
      operations: [
        createDeliveryOperation('commit', {
          id: 'deny-cut-commit',
          operationKey: 'op-deny-cut-commit',
          scheduleEventId: 'A3',
          grantId: 'grant-revoked-cut',
        }),
        createDeliveryOperation('push', { scheduleEventId: 'F4' }),
      ],
      interrupt: { operationKey: 'op-deny-cut-commit', point: 'after_intent' },
    });
    const deniedCutCli = runCli(JSON.stringify(deniedTargetInput));
    assert.equal(deniedCutCli.status, 1);
    assert.equal(deniedCutCli.stderr, '');
    assert.equal(deniedCutCli.json.status, 'withheld');
    assert.equal(deniedCutCli.json.outcome, 'withheld');
    assert.equal(deniedCutCli.json.interrupted, false);
    assert.equal(deniedCutCli.json.interruptPoint, null);
    assert.ok(deniedCutCli.json.reasons.includes('interrupt_not_reached'));

    // 2. All-denied batch with interrupt also records interrupt_not_reached
    const allDeniedCut = evaluateDeliveryReplay(
      createDeliveryInput({
        budget: { meterAvailable: false, cap: 1000, used: 0, reserved: 0 },
        interrupt: { operationKey: 'op-01-commit', point: 'after_intent' },
      }),
    );
    assert.equal(allDeniedCut.status, 'withheld');
    assert.equal(allDeniedCut.interrupted, false);
    assert.ok(allDeniedCut.reasons.includes('interrupt_not_reached'));
    assert.ok(allDeniedCut.reasons.includes('budget_meter_missing'));

    // 3. Resume with interrupt targeting an already-completed op withholds immediately with 0 dispatches
    const cutIntent = createCutSnapshot('push', 'after_intent');
    const alreadyDoneCut = runCli(
      JSON.stringify(
        createDeliveryInput({
          registry: cloneJson(cutIntent.registry),
          snapshot: cutIntent.snapshot,
          interrupt: { operationKey: 'op-01-commit', point: 'after_intent' },
        }),
      ),
    );
    assert.equal(alreadyDoneCut.status, 1);
    assert.equal(alreadyDoneCut.json.status, 'withheld');
    assert.equal(alreadyDoneCut.json.outcome, 'withheld');
    assert.equal(alreadyDoneCut.json.interrupted, false);
    assert.equal(alreadyDoneCut.json.summary.dispatchedInThisRun, 0);
    assert.ok(alreadyDoneCut.json.reasons.includes('interrupt_not_reached'));

    // 4. Resume at push/after_debit with interrupt at push/after_effect (already passed) withholds with 0 dispatches
    const cutDebit = createCutSnapshot('push', 'after_debit');
    const pastPointCut = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(cutDebit.registry),
        snapshot: cutDebit.snapshot,
        interrupt: { operationKey: 'op-02-push', point: 'after_effect' },
      }),
    );
    assert.equal(pastPointCut.status, 'withheld');
    assert.equal(pastPointCut.outcome, 'withheld');
    assert.equal(pastPointCut.interrupted, false);
    assert.equal(pastPointCut.summary.dispatchedInThisRun, 0);
    assert.ok(pastPointCut.reasons.includes('interrupt_not_reached'));

    // 5. Remote-ahead recovery at push/after_intent with interrupt at push/after_effect (skipped dispatch) withholds
    const cutEff = createCutSnapshot('push', 'after_effect');
    const remoteAheadCut = evaluateDeliveryReplay(
      createDeliveryInput({
        registry: cloneJson(cutEff.registry),
        snapshot: cutIntent.snapshot,
        interrupt: { operationKey: 'op-02-push', point: 'after_effect' },
      }),
    );
    assert.equal(remoteAheadCut.status, 'withheld');
    assert.equal(remoteAheadCut.outcome, 'withheld');
    assert.equal(remoteAheadCut.interrupted, false);
    assert.ok(remoteAheadCut.reasons.includes('interrupt_not_reached'));
  });

  registerTest('Regression R9 (strict registry schema & CLI error distinction): missing/malformed top-level registry exits 2 while unexpected internal failures are not misreported as malformed input', () => {
    const missingReg = createDeliveryInput();
    delete missingReg.registry;
    const missingRegCli = runCli(JSON.stringify(missingReg));
    assert.equal(missingRegCli.status, 2);
    assert.equal(missingRegCli.stdout, '');
    assert.equal(missingRegCli.stderr, 'Invalid delivery replay input.\n');

    const extraRegField = createDeliveryInput({
      registry: { available: true, effects: [], extra: 1 },
    });
    const extraRegCli = runCli(JSON.stringify(extraRegField));
    assert.equal(extraRegCli.status, 2);
    assert.equal(extraRegCli.stdout, '');
    assert.equal(extraRegCli.stderr, 'Invalid delivery replay input.\n');

    const badRegType = createDeliveryInput({ registry: 'available' });
    const badRegCli = runCli(JSON.stringify(badRegType));
    assert.equal(badRegCli.status, 2);
    assert.equal(badRegCli.stdout, '');
    assert.equal(badRegCli.stderr, 'Invalid delivery replay input.\n');

    // Verify CLI catch block reserves exit 2 + "Invalid delivery replay input." strictly for InvalidDeliveryReplayInputError
    const cliSource = fs.readFileSync(CLI_PATH, 'utf8');
    assert.match(cliSource, /err instanceof InvalidDeliveryReplayInputError/);
    assert.match(cliSource, /Delivery replay evaluation failed\./);
  });

  registerTest('Purity, immutability, determinism, and exported fixture builders', () => {
    const input = createDeliveryInput();
    const before = JSON.stringify(input);
    const r1 = evaluateDeliveryReplay(input);
    const r2 = evaluateDeliveryReplayJson(JSON.stringify(input));

    assert.equal(JSON.stringify(input), before, 'Evaluator must not mutate input');
    assert.deepEqual(r1, r2);
    assert.equal(r1.limitations.offlineDevelopmentHarness, true);
    assert.equal(r1.limitations.formalStudyAvailable, false);
    assert.equal(r1.limitations.adoptionAuthorized, false);
    assert.equal(ALLOWED_ACTIONS.length, 5);
  });

  if (registeredTestCount < 27) {
    throw new Error(`Stage 15B test suite registered too few tests: ${registeredTestCount}`);
  }
}
