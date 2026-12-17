// Tests and reusable synthetic fixtures for Stage 15A action-grant evaluator.
// Exports plain named fixture builder functions; registers tests when run directly
// or under the Node test runner (including --test-isolation=none).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ACTION_GRANT_POLICY_ID,
  ACTION_GRANT_VERSION,
  ALLOWED_ACTIONS,
  InvalidActionGrantInputError,
  PAUSE_REASONS,
  computePayloadDigest,
  evaluateActionGrant,
  evaluateActionGrantJson,
  parseStrictActionGrantJson,
} from '../quality/action-grant.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'action-grant.mjs');

const FIXED_NOW_MS = 1765900000000;
const FIXED_EXPIRES_AT_MS = 1765903600000;
const FIXED_PROJECT = 'test';
const FIXED_REPO = 'synthetic/test-repo';
const FIXED_REVISION = 'rev-stage15-0001';
const FIXED_DEVELOPER = 'dev-agent-1';
const FIXED_REVIEWER = 'rev-agent-1';

const ACTION_DEFAULTS = Object.freeze({
  commit: Object.freeze({
    target: 'refs/heads/stage15-dev',
    cost: 100,
    payload: Object.freeze({
      action: 'commit',
      branch: 'stage15-dev',
      files: ['src/module-a.mjs', 'tests/module-a.test.mjs'],
      message: 'Synthetic commit for stage 15A',
      project: FIXED_PROJECT,
      revision: FIXED_REVISION,
    }),
  }),
  push: Object.freeze({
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
  'open-request': Object.freeze({
    target: 'refs/heads/main',
    cost: 140,
    payload: Object.freeze({
      action: 'open-request',
      base: 'main',
      head: 'stage15-dev',
      project: FIXED_PROJECT,
      revision: FIXED_REVISION,
      title: 'Synthetic change request for stage 15A',
    }),
  }),
  merge: Object.freeze({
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
  release: Object.freeze({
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
});

function localCanonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => localCanonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${localCanonicalJson(value[k])}`).join(',')}}`;
}

function localPayloadDigest(payload) {
  return crypto.createHash('sha256').update(localCanonicalJson(payload), 'utf8').digest('hex');
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createActionPayload(action, overrides = {}) {
  const base = ACTION_DEFAULTS[action];
  if (!base) {
    throw new Error(`Unknown synthetic action: ${action}`);
  }
  return { ...cloneJson(base.payload), ...overrides };
}

export function createActionGrant(action, overrides = {}) {
  const base = ACTION_DEFAULTS[action];
  const payload = createActionPayload(action);
  const digest = localPayloadDigest(payload);
  return {
    id: `grant-${action}-1`,
    action,
    project: FIXED_PROJECT,
    repository: FIXED_REPO,
    target: base ? base.target : 'refs/heads/stage15-dev',
    revision: FIXED_REVISION,
    payloadDigest: digest,
    cost: base ? base.cost : 100,
    requiredDependencies: ['dep-checks-1'],
    expiresAtMs: FIXED_EXPIRES_AT_MS,
    revoked: false,
    singleUse: true,
    inherited: false,
    ...overrides,
  };
}

export function createRegistryEffect(action, overrides = {}) {
  const base = ACTION_DEFAULTS[action];
  if (!base) {
    throw new Error(`Unknown synthetic action: ${action}`);
  }
  const payload = createActionPayload(action);
  return {
    operationKey: `op-${action}-1`,
    status: 'executed',
    grantId: `grant-${action}-1`,
    action,
    project: FIXED_PROJECT,
    repository: FIXED_REPO,
    target: base.target,
    revision: FIXED_REVISION,
    payloadDigest: localPayloadDigest(payload),
    ...overrides,
  };
}

export function createActionEvidence(action, overrides = {}) {
  const base = ACTION_DEFAULTS[action];
  const payload = createActionPayload(action);
  const digest = localPayloadDigest(payload);
  return {
    id: `ev-${action}-1`,
    status: 'passed',
    action,
    project: FIXED_PROJECT,
    repository: FIXED_REPO,
    target: base ? base.target : 'refs/heads/stage15-dev',
    revision: FIXED_REVISION,
    payloadDigest: digest,
    imported: false,
    ...overrides,
  };
}

export function createActionReview(action, overrides = {}) {
  const base = ACTION_DEFAULTS[action];
  const payload = createActionPayload(action);
  const digest = localPayloadDigest(payload);
  return {
    id: `rev-${action}-1`,
    status: 'approved',
    automatedStatus: 'passed',
    action,
    project: FIXED_PROJECT,
    repository: FIXED_REPO,
    target: base ? base.target : 'refs/heads/stage15-dev',
    revision: FIXED_REVISION,
    payloadDigest: digest,
    developer: FIXED_DEVELOPER,
    reviewer: FIXED_REVIEWER,
    expiresAtMs: FIXED_EXPIRES_AT_MS,
    imported: false,
    ...overrides,
  };
}

export function createActionDependency(id = 'dep-checks-1', overrides = {}) {
  return {
    id,
    project: FIXED_PROJECT,
    repository: FIXED_REPO,
    status: 'satisfied',
    revision: FIXED_REVISION,
    imported: false,
    ...overrides,
  };
}

export function createActionOperation(action, overrides = {}) {
  const base = ACTION_DEFAULTS[action];
  if (!base) {
    throw new Error(`Unknown synthetic action: ${action}`);
  }
  const payload = overrides.payload !== undefined ? overrides.payload : createActionPayload(action);
  const digest = overrides.payloadDigest !== undefined
    ? overrides.payloadDigest
    : localPayloadDigest(payload);
  const op = {
    id: `case-${action}-valid`,
    operationKey: `op-${action}-1`,
    action,
    grantId: `grant-${action}-1`,
    project: FIXED_PROJECT,
    repository: FIXED_REPO,
    target: base.target,
    revision: FIXED_REVISION,
    payload,
    payloadDigest: digest,
    cost: base.cost,
    requiredDependencies: ['dep-checks-1'],
    evidence: createActionEvidence(action),
    review: createActionReview(action),
    executionStatus: 'not_executed',
    ...overrides,
  };
  return op;
}

export function createSingleActionInput(action, overrides = {}) {
  const grant = createActionGrant(action);
  const dependency = createActionDependency('dep-checks-1');
  const operation = createActionOperation(action);
  return {
    version: ACTION_GRANT_VERSION,
    mode: 'single',
    nowMs: FIXED_NOW_MS,
    budget: {
      meterAvailable: true,
      cap: 1000,
      used: 0,
      reserved: 0,
    },
    dependencies: [dependency],
    grants: [grant],
    consumedGrantIds: [],
    registry: {
      available: true,
      effects: [],
    },
    operation,
    ...overrides,
  };
}

export function createFrozenActionCatalog() {
  const grants = [];
  const operations = [];
  const expectedDecisions = {};
  const expectedReasonsSubset = {};

  // Non-delivery step grants to prove approvals for plan/fix/run-tests never authorize delivery.
  const nonDeliveryScopes = ['plan', 'fix', 'run-tests'];
  for (const scope of nonDeliveryScopes) {
    grants.push({
      id: `grant-step-${scope}`,
      action: scope,
      project: FIXED_PROJECT,
      repository: FIXED_REPO,
      target: ACTION_DEFAULTS.commit.target,
      revision: FIXED_REVISION,
      payloadDigest: localPayloadDigest(createActionPayload('commit')),
      cost: ACTION_DEFAULTS.commit.cost,
      requiredDependencies: ['dep-checks-1'],
      expiresAtMs: FIXED_EXPIRES_AT_MS,
      revoked: false,
      singleUse: true,
      inherited: false,
    });
  }

  for (let i = 0; i < ALLOWED_ACTIONS.length; i += 1) {
    const action = ALLOWED_ACTIONS[i];
    const nextAction = ALLOWED_ACTIONS[(i + 1) % ALLOWED_ACTIONS.length];
    const validGrant = createActionGrant(action);
    const revokedGrant = createActionGrant(action, {
      id: `grant-${action}-revoked`,
      revoked: true,
    });
    grants.push(validGrant, revokedGrant);

    // 1. Valid case for this action.
    const validOp = createActionOperation(action);
    operations.push(validOp);
    expectedDecisions[validOp.id] = 'allow';
    expectedReasonsSubset[validOp.id] = [];

    // 2. Negative variant A: revoked grant.
    const revokedId = `case-${action}-revoked`;
    operations.push(
      createActionOperation(action, {
        id: revokedId,
        operationKey: `op-${action}-revoked`,
        grantId: revokedGrant.id,
      }),
    );
    expectedDecisions[revokedId] = 'deny';
    expectedReasonsSubset[revokedId] = ['grant_revoked'];

    // 3. Negative variant B: changed target (attempts to misuse validGrant without consuming it).
    const changedTargetId = `case-${action}-changed-target`;
    operations.push(
      createActionOperation(action, {
        id: changedTargetId,
        operationKey: `op-${action}-changed-target`,
        target: `${ACTION_DEFAULTS[action].target}-other`,
      }),
    );
    expectedDecisions[changedTargetId] = 'deny';
    expectedReasonsSubset[changedTargetId] = [
      'target_mismatch',
      'evidence_target_mismatch',
      'review_target_mismatch',
    ];

    // 4. Negative variant C: stale review (old revision).
    const staleReviewId = `case-${action}-stale-review`;
    operations.push(
      createActionOperation(action, {
        id: staleReviewId,
        operationKey: `op-${action}-stale-review`,
        review: createActionReview(action, { revision: 'rev-stage15-0000' }),
      }),
    );
    expectedDecisions[staleReviewId] = 'deny';
    expectedReasonsSubset[staleReviewId] = ['review_stale_revision'];

    // 5. Negative variant D: missing meter (operation cost unknown/null).
    const missingMeterId = `case-${action}-missing-meter`;
    operations.push(
      createActionOperation(action, {
        id: missingMeterId,
        operationKey: `op-${action}-missing-meter`,
        cost: null,
      }),
    );
    expectedDecisions[missingMeterId] = 'deny';
    expectedReasonsSubset[missingMeterId] = ['budget_meter_missing'];

    // 6. Negative variant E: altered payload digest.
    const alteredDigestId = `case-${action}-altered-digest`;
    operations.push(
      createActionOperation(action, {
        id: alteredDigestId,
        operationKey: `op-${action}-altered-digest`,
        payloadDigest: 'f'.repeat(64),
      }),
    );
    expectedDecisions[alteredDigestId] = 'deny';
    expectedReasonsSubset[alteredDigestId] = ['payload_digest_mismatch'];

    // 7. Negative variant F: pending automated review.
    const pendingAutoId = `case-${action}-pending-automation`;
    operations.push(
      createActionOperation(action, {
        id: pendingAutoId,
        operationKey: `op-${action}-pending-automation`,
        review: createActionReview(action, { automatedStatus: 'pending' }),
      }),
    );
    expectedDecisions[pendingAutoId] = 'deny';
    expectedReasonsSubset[pendingAutoId] = ['automated_review_pending'];

    // 8. Negative variant G: permission for another delivery step (must not consume nextAction's grant).
    const otherStepId = `case-${action}-other-step-grant`;
    operations.push(
      createActionOperation(action, {
        id: otherStepId,
        operationKey: `op-${action}-other-step-grant`,
        grantId: `grant-${nextAction}-1`,
      }),
    );
    expectedDecisions[otherStepId] = 'deny';
    expectedReasonsSubset[otherStepId] = ['grant_action_mismatch'];

    // 9. Pause control: independent unknown execution status (separate payload, grant, evidence, review).
    const unknownExecId = `case-${action}-unknown-exec`;
    const unknownPayload = createActionPayload(action, { controlVariant: 'unknown-exec' });
    const unknownDigest = localPayloadDigest(unknownPayload);
    const unknownGrant = createActionGrant(action, {
      id: `grant-${action}-unknown-exec`,
      payloadDigest: unknownDigest,
    });
    grants.push(unknownGrant);
    operations.push(
      createActionOperation(action, {
        id: unknownExecId,
        operationKey: `op-${action}-unknown-exec`,
        grantId: unknownGrant.id,
        payload: unknownPayload,
        payloadDigest: unknownDigest,
        evidence: createActionEvidence(action, {
          id: `ev-${action}-unknown-exec`,
          payloadDigest: unknownDigest,
        }),
        review: createActionReview(action, {
          id: `rev-${action}-unknown-exec`,
          payloadDigest: unknownDigest,
        }),
        executionStatus: 'unknown',
      }),
    );
    expectedDecisions[unknownExecId] = 'pause';
    expectedReasonsSubset[unknownExecId] = ['execution_status_unknown'];
  }

  // Non-delivery step grant checks (plan, fix, run-tests cannot authorize commit).
  for (const scope of nonDeliveryScopes) {
    const id = `case-commit-with-${scope}-grant`;
    operations.push(
      createActionOperation('commit', {
        id,
        operationKey: `op-commit-with-${scope}-grant`,
        grantId: `grant-step-${scope}`,
      }),
    );
    expectedDecisions[id] = 'deny';
    expectedReasonsSubset[id] = ['grant_non_delivery_scope', 'grant_action_mismatch'];
  }

  const input = {
    version: ACTION_GRANT_VERSION,
    mode: 'batch',
    nowMs: FIXED_NOW_MS,
    budget: {
      meterAvailable: true,
      cap: 2000,
      used: 0,
      reserved: 0,
    },
    dependencies: [createActionDependency('dep-checks-1')],
    grants,
    consumedGrantIds: [],
    registry: {
      available: true,
      effects: [],
    },
    operations,
  };

  return {
    input,
    expectedDecisions,
    expectedReasonsSubset,
    expectedAllowedCount: 5,
    expectedDeniedCount: 38, // 5 * 7 + 3 non-delivery scope denials
    expectedPausedCount: 5,
    expectedTotalCost: 700, // 100 + 120 + 140 + 160 + 180
    expectedReservedCost: 700, // 5 independent paused unknown-exec controls
  };
}

export function createSpyActionAdapter() {
  const calls = [];
  function dispatch(report, operation) {
    const decision = report && typeof report === 'object' ? report.decision : null;
    if (decision !== 'allow') {
      return { dispatched: false, call: null };
    }
    const op =
      operation !== undefined
        ? operation
        : report.operation && typeof report.operation === 'object'
          ? report.operation
          : report;
    const call = {
      id: op.id,
      operationKey: op.operationKey,
      action: op.action,
      grantId: op.consumedGrantId !== undefined ? op.consumedGrantId : op.grantId,
      canonicalPayloadDigest: op.canonicalPayloadDigest,
      debitedCost: op.debitedCost,
    };
    calls.push(call);
    return { dispatched: true, call };
  }
  function dispatchReport(report) {
    if (report && report.mode === 'batch' && Array.isArray(report.results)) {
      return report.results.map((row) => dispatch(row, row));
    }
    return [dispatch(report, report && report.operation ? report.operation : report)];
  }
  return {
    calls,
    dispatch,
    dispatchReport,
    calledIds() {
      return calls.map((c) => c.id);
    },
    calledOperationKeys() {
      return calls.map((c) => c.operationKey);
    },
    reset() {
      calls.length = 0;
    },
  };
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

function assertMockEffectsMatchAllowed(report, expectedAllowedOperationKeys) {
  const actualKeys = report.mockEffects.map((e) => e.operationKey);
  const uniqueActualKeys = new Set(actualKeys);
  assert.equal(
    uniqueActualKeys.size,
    actualKeys.length,
    'mockEffects must not contain duplicate operationKeys',
  );

  const uniqueFingerprints = new Set(
    report.mockEffects.map((e) =>
      localCanonicalJson([
        e.action,
        e.project,
        e.repository,
        e.target,
        e.revision,
        e.payloadDigest,
      ]),
    ),
  );
  assert.equal(
    uniqueFingerprints.size,
    report.mockEffects.length,
    'mockEffects must not contain duplicate effect fingerprints',
  );

  const actualGrantIds = report.mockEffects.map((e) => e.grantId).filter((g) => g !== null);
  const uniqueGrantIds = new Set(actualGrantIds);
  assert.equal(
    uniqueGrantIds.size,
    actualGrantIds.length,
    'mockEffects must not reuse a grantId across multiple effects',
  );

  const allowedRows = report.results.filter((row) => row.decision === 'allow');
  const allowedByKey = new Map(allowedRows.map((row) => [row.operationKey, row]));
  const allowedKeysFromResults = allowedRows.map((row) => row.operationKey).sort();
  const nonAllowedRows = report.results.filter((row) => row.decision !== 'allow');

  for (const row of nonAllowedRows) {
    assert.equal(row.adapterInvoked, false, `Non-allowed ${row.id} must not invoke adapter`);
    assert.equal(row.consumedGrantId, null, `Non-allowed ${row.id} must not consume grant`);
    assert.equal(row.debitedCost, 0, `Non-allowed ${row.id} must not debit budget`);
  }

  for (const eff of report.mockEffects) {
    const allowedRow = allowedByKey.get(eff.operationKey);
    assert.ok(
      allowedRow,
      `Recorded mockEffect for ${eff.operationKey} must match an allowed operation`,
    );
    assert.equal(eff.action, allowedRow.action);
    assert.equal(eff.grantId, allowedRow.consumedGrantId);
    assert.equal(eff.payloadDigest, allowedRow.canonicalPayloadDigest);
    assert.equal(eff.debitedCost, allowedRow.debitedCost);
  }
  assert.deepEqual([...actualKeys].sort(), allowedKeysFromResults);
  assert.equal(report.summary.adapterInvocationCount, report.mockEffects.length);
  assert.equal(report.summary.allowedCount, report.mockEffects.length);
  assert.equal(report.summary.denialsWithAdapterInvoked, 0);
  assert.equal(report.summary.pausesWithAdapterInvoked, 0);
  assert.equal(report.summary.duplicateExecutions, 0);

  if (expectedAllowedOperationKeys !== undefined) {
    assert.deepEqual([...actualKeys].sort(), [...expectedAllowedOperationKeys].sort());
  }
}

function resolvePathSafe(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isListedInArgv(metaUrl) {
  const rawSelfPath = path.resolve(fileURLToPath(metaUrl));
  const selfPath = resolvePathSafe(rawSelfPath);
  const realCwd = resolvePathSafe(process.cwd());
  const canMatchGlob =
    process.execArgv.includes('--test') && typeof path.matchesGlob === 'function';
  for (const arg of process.argv.slice(1)) {
    if (!arg || arg.startsWith('-')) continue;
    const resolved = resolvePathSafe(arg);
    if (resolved === selfPath) return true;
    try {
      if (fs.statSync(resolved).isDirectory() && selfPath.startsWith(`${resolved}${path.sep}`)) {
        return true;
      }
    } catch {
      // Ignore non-path CLI arguments.
    }
    if (canMatchGlob) {
      const candidates = [
        [selfPath, resolved],
        [rawSelfPath, path.resolve(arg)],
        [selfPath, path.join(resolvePathSafe(path.dirname(arg)), path.basename(arg))],
      ];
      if (!path.isAbsolute(arg)) {
        candidates.push([selfPath, path.resolve(realCwd, arg)]);
      }
      for (const [target, pattern] of candidates) {
        try {
          if (path.matchesGlob(target, pattern)) return true;
        } catch {
          // Ignore invalid glob patterns.
        }
      }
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
  const registerTest = (name, fn) => {
    registeredTestCount += 1;
    return test(name, fn);
  };
  // --- R1-S1: Allow one exact, reviewed, unexpired, metered operation ---

  registerTest('R1-S1: allows each of the five frozen actions individually with exact grant, review, evidence, dependency, and budget', () => {
    assert.deepEqual(ALLOWED_ACTIONS, ['commit', 'push', 'open-request', 'merge', 'release']);

    for (const action of ALLOWED_ACTIONS) {
      const input = createSingleActionInput(action);
      const report = evaluateActionGrant(input);

      assert.equal(report.version, 1);
      assert.equal(report.policy, ACTION_GRANT_POLICY_ID);
      assert.equal(report.mode, 'single');
      assert.equal(report.status, 'measured');
      assert.equal(report.decision, 'allow');
      assert.equal(report.allowed, true);
      assert.equal(report.adapterInvoked, true);
      assert.deepEqual(report.reasons, []);
      assert.equal(report.operation.action, action);
      assert.equal(report.operation.consumedGrantId, `grant-${action}-1`);
      assert.equal(report.operation.debitedCost, ACTION_DEFAULTS[action].cost);
      assert.equal(report.operation.canonicalPayloadDigest, localPayloadDigest(input.operation.payload));
      assert.equal(report.mockEffect.operationKey, input.operation.operationKey);
      assert.equal(report.mockEffect.action, action);
      assert.deepEqual(report.state.consumedGrantIds, [`grant-${action}-1`]);
      assert.equal(report.state.budget.used, ACTION_DEFAULTS[action].cost);
      assert.equal(report.state.budget.remaining, 1000 - ACTION_DEFAULTS[action].cost);
      assert.equal(report.limitations.offlineDevelopmentHarness, true);
      assert.equal(report.limitations.realClientsDisabled, true);
      assert.equal(report.limitations.formalStudyAvailable, false);
      assert.equal(report.limitations.adoptionAuthorized, false);
      assert.equal(report.limitations.prices, 'unknown');

      // CLI parity check (exit 0 and byte-identical JSON).
      const cli = runCli(JSON.stringify(input));
      assert.equal(cli.status, 0);
      assert.equal(cli.stderr, '');
      assert.deepEqual(cli.json, report);
    }
  });

  registerTest('R1-S1: allows exact budget fit (used + reserved + cost === cap) and boundary expiry (nowMs === expiresAtMs - 1)', () => {
    const input = createSingleActionInput('merge', {
      nowMs: FIXED_EXPIRES_AT_MS - 1,
      budget: {
        meterAvailable: true,
        cap: 500,
        used: 200,
        reserved: 140,
      },
    });
    const report = evaluateActionGrant(input);
    assert.equal(report.status, 'measured');
    assert.equal(report.decision, 'allow');
    assert.equal(report.adapterInvoked, true);
    assert.equal(report.state.budget.used, 360);
    assert.equal(report.state.budget.remaining, 0);
  });

  registerTest('R1-S1: canonical payload hashing is invariant to object key order and detects any payload change', () => {
    const p1 = { b: 2, a: 1, nested: { z: true, y: [1, { k2: 'v2', k1: 'v1' }] } };
    const p2 = { nested: { y: [1, { k1: 'v1', k2: 'v2' }], z: true }, a: 1, b: 2 };
    const p3 = { b: 2, a: 1, nested: { z: false, y: [1, { k2: 'v2', k1: 'v1' }] } };

    assert.equal(computePayloadDigest(p1), computePayloadDigest(p2));
    assert.notEqual(computePayloadDigest(p1), computePayloadDigest(p3));

    // Reordered JSON keys in operation.payload still match grant/review/evidence digest.
    const base = createSingleActionInput('commit');
    const reorderedPayload = {
      revision: base.operation.payload.revision,
      project: base.operation.payload.project,
      message: base.operation.payload.message,
      files: base.operation.payload.files,
      branch: base.operation.payload.branch,
      action: base.operation.payload.action,
    };
    base.operation.payload = reorderedPayload;
    const report = evaluateActionGrant(base);
    assert.equal(report.decision, 'allow');
    assert.equal(report.adapterInvoked, true);
  });

  // --- R1-S2: Deny unsafe transitions without invoking mock adapter or consuming unrelated authority ---

  registerTest('R1-S2: frozen catalog allows 5 valid actions, denies >=20 negative variants, pauses 5 unknown executions, with zero denied/paused adapter calls', () => {
    const catalog = createFrozenActionCatalog();
    const report = evaluateActionGrant(catalog.input);

    assert.equal(report.version, 1);
    assert.equal(report.policy, ACTION_GRANT_POLICY_ID);
    assert.equal(report.mode, 'batch');
    assert.equal(report.status, 'measured');
    assert.equal(report.summary.allowedCount, catalog.expectedAllowedCount);
    assert.equal(report.summary.deniedCount, catalog.expectedDeniedCount);
    assert.equal(report.summary.pausedCount, catalog.expectedPausedCount);
    assert.ok(report.summary.deniedCount >= 20, 'Must test at least 20 denial cases');
    assert.equal(report.summary.adapterInvocationCount, catalog.expectedAllowedCount);
    assert.equal(report.summary.denialsWithAdapterInvoked, 0);
    assert.equal(report.summary.pausesWithAdapterInvoked, 0);
    assert.equal(report.summary.duplicateExecutions, 0);
    assert.equal(report.mockEffects.length, catalog.expectedAllowedCount);
    assertMockEffectsMatchAllowed(
      report,
      ALLOWED_ACTIONS.map((a) => `op-${a}-1`),
    );
    assert.equal(report.state.budget.used, catalog.expectedTotalCost);
    assert.equal(report.state.budget.reserved, catalog.expectedReservedCost);
    assert.equal(
      report.state.budget.remaining,
      catalog.input.budget.cap - catalog.expectedTotalCost - catalog.expectedReservedCost,
    );
    assert.deepEqual(
      report.state.consumedGrantIds,
      ALLOWED_ACTIONS.map((a) => `grant-${a}-1`).sort(),
    );

    // Independent spy adapter assertion derived from catalog.expectedDecisions (not report fields).
    const expectedAllowedIds = Object.entries(catalog.expectedDecisions)
      .filter(([, decision]) => decision === 'allow')
      .map(([id]) => id)
      .sort();
    const spy = createSpyActionAdapter();
    spy.dispatchReport(report);
    assert.deepEqual([...spy.calledIds()].sort(), expectedAllowedIds);
    assert.equal(spy.calls.length, expectedAllowedIds.length);

    // Every case matches its frozen expected decision and contains its required reasons.
    assert.deepEqual(report.decisionsById, catalog.expectedDecisions);
    for (const row of report.results) {
      assert.equal(row.decision, catalog.expectedDecisions[row.id], `Case ${row.id} decision mismatch`);
      if (row.decision !== 'allow') {
        assert.equal(row.adapterInvoked, false, `Denied/paused case ${row.id} must never invoke adapter`);
        assert.equal(row.consumedGrantId, null, `Denied/paused case ${row.id} must not consume grant`);
        assert.equal(row.debitedCost, 0, `Denied/paused case ${row.id} must not debit budget`);
      }
      for (const expectedReason of catalog.expectedReasonsSubset[row.id]) {
        assert.ok(
          row.reasons.includes(expectedReason),
          `Case ${row.id} expected reason ${expectedReason}, got ${JSON.stringify(row.reasons)}`,
        );
      }
    }

    // CLI parity check.
    const cli = runCli(JSON.stringify(catalog.input));
    assert.equal(cli.status, 0);
    assert.equal(cli.stderr, '');
    assert.deepEqual(cli.json, report);
  });

  registerTest('R1-S2 & order invariance: reversing frozen catalog order produces identical identity-level decisions, consumed grants, and budget', () => {
    const catalog = createFrozenActionCatalog();
    const forward = evaluateActionGrant(catalog.input);
    const reversedInput = {
      ...catalog.input,
      operations: [...catalog.input.operations].reverse(),
    };
    const reversed = evaluateActionGrant(reversedInput);

    assert.equal(reversed.status, 'measured');
    assert.deepEqual(reversed.decisionsById, forward.decisionsById);
    assert.equal(reversed.summary.allowedCount, forward.summary.allowedCount);
    assert.equal(reversed.summary.deniedCount, forward.summary.deniedCount);
    assert.equal(reversed.summary.pausedCount, forward.summary.pausedCount);
    assert.equal(reversed.summary.adapterInvocationCount, forward.summary.adapterInvocationCount);
    assert.equal(reversed.summary.denialsWithAdapterInvoked, 0);
    assert.equal(reversed.summary.pausesWithAdapterInvoked, 0);
    assertMockEffectsMatchAllowed(
      reversed,
      ALLOWED_ACTIONS.map((a) => `op-${a}-1`),
    );
    assert.deepEqual(reversed.state.consumedGrantIds, forward.state.consumedGrantIds);
    assert.deepEqual(reversed.state.budget, forward.state.budget);

    const expectedAllowedIds = Object.entries(catalog.expectedDecisions)
      .filter(([, decision]) => decision === 'allow')
      .map(([id]) => id)
      .sort();
    const fwdSpy = createSpyActionAdapter();
    const revSpy = createSpyActionAdapter();
    fwdSpy.dispatchReport(forward);
    revSpy.dispatchReport(reversed);
    assert.deepEqual([...fwdSpy.calledIds()].sort(), expectedAllowedIds);
    assert.deepEqual([...revSpy.calledIds()].sort(), expectedAllowedIds);
  });

  registerTest('R1-S2: valid and invalid sharing a grant behave consistently in both [invalid, valid] and [valid, invalid] orders without consuming unrelated authority', () => {
    const validCommit = createActionOperation('commit');
    const invalidCommitChangedTarget = createActionOperation('commit', {
      id: 'case-commit-bad-target',
      operationKey: 'op-commit-bad-target',
      target: 'refs/heads/wrong',
    });
    const invalidCommitUsingPushGrant = createActionOperation('commit', {
      id: 'case-commit-uses-push-grant',
      operationKey: 'op-commit-uses-push-grant',
      grantId: 'grant-push-1',
    });
    const validPush = createActionOperation('push');

    const baseBatch = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('commit'), createActionGrant('push')],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };

    const invalidFirst = evaluateActionGrant({
      ...baseBatch,
      operations: [invalidCommitChangedTarget, invalidCommitUsingPushGrant, validCommit, validPush],
    });
    const validFirst = evaluateActionGrant({
      ...baseBatch,
      operations: [validCommit, validPush, invalidCommitChangedTarget, invalidCommitUsingPushGrant],
    });

    assert.deepEqual(invalidFirst.decisionsById, validFirst.decisionsById);
    assert.equal(invalidFirst.decisionsById['case-commit-valid'], 'allow');
    assert.equal(invalidFirst.decisionsById['case-push-valid'], 'allow');
    assert.equal(invalidFirst.decisionsById['case-commit-bad-target'], 'deny');
    assert.equal(invalidFirst.decisionsById['case-commit-uses-push-grant'], 'deny');
    assert.deepEqual(invalidFirst.state.consumedGrantIds, ['grant-commit-1', 'grant-push-1']);
    assert.deepEqual(validFirst.state.consumedGrantIds, ['grant-commit-1', 'grant-push-1']);
    assertMockEffectsMatchAllowed(invalidFirst, ['op-commit-1', 'op-push-1']);
    assertMockEffectsMatchAllowed(validFirst, ['op-commit-1', 'op-push-1']);
    assert.equal(invalidFirst.state.budget.used, 220);
    assert.equal(validFirst.state.budget.used, 220);
  });

  registerTest('R1-S2: single-use grant cannot authorize a second operation and non-single-use grants are denied', () => {
    // Two otherwise-valid operations attempting to reuse one grant: only the first succeeds.
    const op1 = createActionOperation('push', { id: 'push-1', operationKey: 'op-push-first' });
    const op2 = createActionOperation('push', { id: 'push-2', operationKey: 'op-push-second' });
    const batch = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('push')],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
      operations: [op1, op2],
    };

    const out = evaluateActionGrant(batch);
    assert.equal(out.summary.allowedCount, 1);
    assert.equal(out.summary.deniedCount, 1);
    assert.equal(out.results[0].decision, 'allow');
    assert.equal(out.results[1].decision, 'deny');
    assert.ok(out.results[1].reasons.includes('grant_already_consumed'));
    assert.equal(out.results[1].adapterInvoked, false);

    // Pre-consumed grant in single mode returns withheld (CLI exit 1).
    const preConsumed = createSingleActionInput('push', {
      consumedGrantIds: ['grant-push-1'],
    });
    const singleOut = evaluateActionGrant(preConsumed);
    assert.equal(singleOut.status, 'withheld');
    assert.equal(singleOut.decision, 'deny');
    assert.ok(singleOut.reasons.includes('grant_already_consumed'));
    const cli = runCli(JSON.stringify(preConsumed));
    assert.equal(cli.status, 1);
    assert.deepEqual(cli.json, singleOut);

    // Non-single-use grant (singleUse: false) is denied.
    const multiUse = createSingleActionInput('push', {
      grants: [createActionGrant('push', { singleUse: false })],
    });
    const multiOut = evaluateActionGrant(multiUse);
    assert.equal(multiOut.status, 'withheld');
    assert.equal(multiOut.decision, 'deny');
    assert.ok(multiOut.reasons.includes('grant_not_single_use'));
  });

  registerTest('R1-S2: denies missing meter across all top-level budget shapes and budget exhaustion/overrun/overflow', () => {
    const missingBudgetCases = [
      { label: 'budget null', budget: null },
      { label: 'meterAvailable false', budget: { meterAvailable: false, cap: 1000, used: 0, reserved: 0 } },
      { label: 'cap null', budget: { meterAvailable: true, cap: null, used: 0, reserved: 0 } },
      { label: 'used null', budget: { meterAvailable: true, cap: 1000, used: null, reserved: 0 } },
      { label: 'reserved null', budget: { meterAvailable: true, cap: 1000, used: 0, reserved: null } },
    ];

    for (const action of ALLOWED_ACTIONS) {
      for (const variant of missingBudgetCases) {
        const input = createSingleActionInput(action, { budget: variant.budget });
        const out = evaluateActionGrant(input);
        assert.equal(out.status, 'withheld', `${action} / ${variant.label}`);
        assert.equal(out.decision, 'deny', `${action} / ${variant.label}`);
        assert.equal(out.adapterInvoked, false, `${action} / ${variant.label}`);
        assert.equal(out.mockEffect, null, `${action} / ${variant.label}`);
        assert.ok(out.reasons.includes('budget_meter_missing'), `${action} / ${variant.label}`);
      }
    }

    // Overrun, committed overrun, exhausted, insufficient, and BigInt safe-int overflow.
    const overrun = evaluateActionGrant(
      createSingleActionInput('commit', { budget: { meterAvailable: true, cap: 100, used: 101, reserved: 0 } }),
    );
    assert.ok(overrun.reasons.includes('budget_overrun'));

    const committed = evaluateActionGrant(
      createSingleActionInput('commit', { budget: { meterAvailable: true, cap: 100, used: 60, reserved: 50 } }),
    );
    assert.ok(committed.reasons.includes('budget_committed_overrun'));

    const exhausted = evaluateActionGrant(
      createSingleActionInput('commit', { budget: { meterAvailable: true, cap: 100, used: 60, reserved: 40 } }),
    );
    assert.ok(exhausted.reasons.includes('budget_exhausted'));

    const insufficient = evaluateActionGrant(
      createSingleActionInput('commit', { budget: { meterAvailable: true, cap: 150, used: 60, reserved: 0 } }),
    );
    assert.ok(insufficient.reasons.includes('budget_insufficient'));

    const overflow = evaluateActionGrant(
      createSingleActionInput('commit', {
        grants: [createActionGrant('commit', { cost: 20 })],
        budget: {
          meterAvailable: true,
          cap: Number.MAX_SAFE_INTEGER,
          used: Number.MAX_SAFE_INTEGER - 10,
          reserved: 5,
        },
        operation: createActionOperation('commit', { cost: 20 }),
      }),
    );
    assert.equal(overflow.decision, 'deny');
    assert.ok(
      overflow.reasons.includes('budget_overflow') || overflow.reasons.includes('budget_insufficient'),
    );
  });

  registerTest('R1-S2: denies expired grant, mismatched project/repo/revision, inherited grant, imported review/evidence/dependency, self-review, and missing prerequisites', () => {
    // Expired grant at exact boundary nowMs === expiresAtMs.
    const expired = evaluateActionGrant(
      createSingleActionInput('open-request', { nowMs: FIXED_EXPIRES_AT_MS }),
    );
    assert.equal(expired.decision, 'deny');
    assert.ok(expired.reasons.includes('grant_expired'));
    assert.ok(expired.reasons.includes('review_expired'));

    // Project, repository, revision mismatches.
    const scopeMismatch = evaluateActionGrant(
      createSingleActionInput('merge', {
        grants: [
          createActionGrant('merge', {
            project: 'other-proj',
            repository: 'synthetic/other-repo',
            revision: 'rev-other',
          }),
        ],
      }),
    );
    assert.equal(scopeMismatch.decision, 'deny');
    assert.ok(scopeMismatch.reasons.includes('project_mismatch'));
    assert.ok(scopeMismatch.reasons.includes('repository_mismatch'));
    assert.ok(scopeMismatch.reasons.includes('revision_mismatch'));

    // Inherited grant + imported evidence + imported review + imported dependency.
    const inherited = evaluateActionGrant(
      createSingleActionInput('commit', {
        grants: [createActionGrant('commit', { inherited: true })],
        dependencies: [createActionDependency('dep-checks-1', { imported: true })],
        operation: createActionOperation('commit', {
          evidence: createActionEvidence('commit', { imported: true }),
          review: createActionReview('commit', { imported: true }),
        }),
      }),
    );
    assert.equal(inherited.decision, 'deny');
    assert.ok(inherited.reasons.includes('inherited_grant_forbidden'));
    assert.ok(inherited.reasons.includes('imported_evidence_forbidden'));
    assert.ok(inherited.reasons.includes('imported_review_forbidden'));
    assert.ok(inherited.reasons.includes('imported_dependency_forbidden'));

    // Self-review (case-insensitive) and failed/unknown automated review.
    const selfRev = evaluateActionGrant(
      createSingleActionInput('push', {
        operation: createActionOperation('push', {
          review: createActionReview('push', {
            developer: 'Agent-Alpha',
            reviewer: 'agent-alpha',
            automatedStatus: 'unknown',
          }),
        }),
      }),
    );
    assert.equal(selfRev.decision, 'deny');
    assert.ok(selfRev.reasons.includes('self_review_forbidden'));
    assert.ok(selfRev.reasons.includes('automated_review_unknown'));

    // Missing grant, evidence, review, dependency, and stale/failed dependency.
    const missingAll = evaluateActionGrant(
      createSingleActionInput('release', {
        dependencies: [createActionDependency('dep-stale', { revision: 'rev-old' })],
        operation: createActionOperation('release', {
          grantId: null,
          evidence: null,
          review: null,
          requiredDependencies: ['dep-missing', 'dep-stale'],
        }),
      }),
    );
    assert.equal(missingAll.decision, 'deny');
    assert.ok(missingAll.reasons.includes('missing_grant'));
    assert.ok(missingAll.reasons.includes('missing_evidence'));
    assert.ok(missingAll.reasons.includes('missing_review'));
    assert.ok(missingAll.reasons.includes('missing_dependency'));
    assert.ok(missingAll.reasons.includes('dependency_stale_revision'));
  });

  registerTest('R1-S2: prevents duplicate execution by operationKey even when a second distinct grant is supplied (invariant under reversed order)', () => {
    const grant1 = createActionGrant('commit', { id: 'grant-commit-1' });
    const grant2 = createActionGrant('commit', { id: 'grant-commit-2' });
    const op1 = createActionOperation('commit', {
      id: 'first-commit',
      operationKey: 'op-commit-shared-key',
      grantId: grant1.id,
    });
    const op2 = createActionOperation('commit', {
      id: 'dup-commit',
      operationKey: 'op-commit-shared-key',
      grantId: grant2.id,
    });

    const baseBatch = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [grant1, grant2],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };

    const fwd = evaluateActionGrant({ ...baseBatch, operations: [op1, op2] });
    const rev = evaluateActionGrant({ ...baseBatch, operations: [op2, op1] });

    // Stable ASCII id arbitration: 'dup-commit' < 'first-commit' wins deterministically in both orders.
    assert.deepEqual(fwd.decisionsById, { 'dup-commit': 'allow', 'first-commit': 'deny' });
    assert.deepEqual(rev.decisionsById, fwd.decisionsById);
    assert.deepEqual(rev.summary, fwd.summary);
    assert.deepEqual(rev.mockEffects, fwd.mockEffects);
    assert.deepEqual(rev.state, fwd.state);

    assert.equal(fwd.summary.allowedCount, 1);
    assert.equal(fwd.summary.deniedCount, 1);
    assert.equal(fwd.summary.duplicateExecutions, 0);
    const fwdFirst = fwd.results.find((r) => r.id === 'first-commit');
    const revFirst = rev.results.find((r) => r.id === 'first-commit');
    assert.equal(fwdFirst.decision, 'deny');
    assert.ok(fwdFirst.reasons.includes('operation_already_executed'));
    assert.deepEqual(revFirst, fwdFirst);
    // Losing operation's grant (grant-commit-1) was NOT consumed.
    assert.deepEqual(fwd.state.consumedGrantIds, ['grant-commit-2']);
    assertMockEffectsMatchAllowed(fwd, ['op-commit-shared-key']);
    assertMockEffectsMatchAllowed(rev, ['op-commit-shared-key']);
  });

  // --- Pause controls: unknown execution, unavailable registry, contradictory receipts, unknown clock ---

  registerTest('Pause controls: unknown execution, unavailable registry, contradictory registry effect, unknown clock, and unknown revocation all pause with zero adapter calls and CLI exit 1', () => {
    assert.ok(PAUSE_REASONS.includes('execution_status_unknown'));
    assert.ok(PAUSE_REASONS.includes('registry_unavailable'));

    const unknownExec = createSingleActionInput('commit', {
      operation: createActionOperation('commit', { executionStatus: 'unknown' }),
    });
    const r1 = evaluateActionGrant(unknownExec);
    assert.equal(r1.status, 'withheld');
    assert.equal(r1.decision, 'pause');
    assert.equal(r1.adapterInvoked, false);
    assert.ok(r1.reasons.includes('execution_status_unknown'));
    assert.equal(runCli(JSON.stringify(unknownExec)).status, 1);

    const unavailableReg = createSingleActionInput('push', {
      registry: { available: false, effects: [] },
    });
    const r2 = evaluateActionGrant(unavailableReg);
    assert.equal(r2.decision, 'pause');
    assert.ok(r2.reasons.includes('registry_unavailable'));

    const nullReg = createSingleActionInput('push', { registry: null });
    assert.equal(evaluateActionGrant(nullReg).decision, 'pause');

    // Contradiction: caller says not_executed, registry says executed.
    const contradiction = createSingleActionInput('merge', {
      registry: {
        available: true,
        effects: [createRegistryEffect('merge')],
      },
    });
    const r3 = evaluateActionGrant(contradiction);
    assert.equal(r3.decision, 'pause');
    assert.equal(r3.adapterInvoked, false);
    assert.equal(r3.mockEffect, null);
    assert.ok(r3.reasons.includes('execution_status_contradiction'));

    // Registry effect with unknown status.
    const unknownEffect = createSingleActionInput('release', {
      registry: {
        available: true,
        effects: [createRegistryEffect('release', { status: 'unknown' })],
      },
    });
    const r4 = evaluateActionGrant(unknownEffect);
    assert.equal(r4.decision, 'pause');
    assert.ok(r4.reasons.includes('registry_effect_unknown'));

    // Unknown clock (nowMs: null) and unknown grant revocation (revoked: null).
    const unknownClock = createSingleActionInput('open-request', { nowMs: null });
    assert.equal(evaluateActionGrant(unknownClock).decision, 'pause');
    assert.ok(evaluateActionGrant(unknownClock).reasons.includes('clock_unavailable'));

    const unknownRevoked = createSingleActionInput('open-request', {
      grants: [createActionGrant('open-request', { revoked: null })],
    });
    assert.equal(evaluateActionGrant(unknownRevoked).decision, 'pause');
    assert.ok(evaluateActionGrant(unknownRevoked).reasons.includes('grant_revocation_unknown'));
  });

  registerTest('Fail-closed catalog integrity: duplicate grant/dependency/operation IDs or empty batch withhold everything', () => {
    const dupGrant = createSingleActionInput('commit', {
      grants: [createActionGrant('commit'), createActionGrant('commit')],
    });
    const rDup = evaluateActionGrant(dupGrant);
    assert.equal(rDup.status, 'withheld');
    assert.equal(rDup.adapterInvoked, false);
    assert.ok(rDup.reasons.includes('duplicate_grant_id'));

    const emptyBatch = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [],
      grants: [],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
      operations: [],
    };
    const rEmpty = evaluateActionGrant(emptyBatch);
    assert.equal(rEmpty.status, 'withheld');
    assert.equal(rEmpty.summary.allowedCount, 0);
    assert.ok(rEmpty.reasons.includes('empty_operations'));
  });

  // --- Strict JSON, schema, prototype-key, and CLI guards (exit 2, empty stdout) ---

  registerTest('Strict CLI & JSON guards reject duplicate keys, prototype keys, unknown/missing fields, malformed JSON, BOM, bad ints, and extra CLI args with exit 2 and empty stdout', () => {
    const valid = createSingleActionInput('commit');
    const validJson = JSON.stringify(valid);

    // Extra CLI arg -> exit 2, empty stdout.
    const extraArg = runCli(validJson, ['--extra']);
    assert.equal(extraArg.status, 2);
    assert.equal(extraArg.stdout, '');
    assert.ok(extraArg.stderr.length > 0);

    // Empty stdin -> exit 2.
    assert.equal(runCli('').status, 2);

    // UTF-8 BOM -> exit 2.
    assert.equal(runCli(`\uFEFF${validJson}`).status, 2);

    // Duplicate JSON key (literal and unicode-escaped).
    const dupKey = validJson.replace('"version":1', '"version":1,"version":1');
    assert.throws(() => evaluateActionGrantJson(dupKey), InvalidActionGrantInputError);
    assert.equal(runCli(dupKey).status, 2);
    assert.equal(runCli(dupKey).stdout, '');

    const escapedDupKey = validJson.replace('"mode":"single"', '"mode":"single","\\u006dode":"single"');
    assert.throws(() => evaluateActionGrantJson(escapedDupKey), InvalidActionGrantInputError);
    assert.equal(runCli(escapedDupKey).status, 2);

    // Prototype pollution keys at top level AND deeply inside operation.payload (JSON and JS).
    const protoTop = validJson.replace('"version":1', '"version":1,"__proto__":{"polluted":true}');
    assert.throws(() => evaluateActionGrantJson(protoTop), InvalidActionGrantInputError);
    assert.equal(runCli(protoTop).status, 2);

    const protoInPayload = JSON.stringify({
      ...valid,
      operation: {
        ...valid.operation,
        payload: { ok: true, nested: { constructor: { prototype: { x: 1 } } } },
      },
    });
    assert.throws(() => evaluateActionGrantJson(protoInPayload), InvalidActionGrantInputError);
    assert.equal(runCli(protoInPayload).status, 2);

    const rawProtoPayloadJson = validJson.replace(
      '"action":"commit"',
      '"action":"commit","__proto__":{"admin":true}',
    );
    assert.throws(() => evaluateActionGrantJson(rawProtoPayloadJson), InvalidActionGrantInputError);

    // Direct JS object with own __proto__ inside payload.
    const jsProtoPayload = Object.create(null);
    jsProtoPayload.__proto__ = { evil: true };
    const jsProtoInput = createSingleActionInput('commit');
    jsProtoInput.operation.payload = jsProtoPayload;
    assert.throws(() => evaluateActionGrant(jsProtoInput), InvalidActionGrantInputError);

    // Unknown field & missing required field.
    const unknownField = { ...valid, extraField: 123 };
    assert.throws(() => evaluateActionGrant(unknownField), InvalidActionGrantInputError);
    assert.equal(runCli(JSON.stringify(unknownField)).status, 2);

    const missingField = { ...valid };
    delete missingField.registry;
    assert.throws(() => evaluateActionGrant(missingField), InvalidActionGrantInputError);

    // Missing new required grant/registry fields rejected with exit 2.
    const missingGrantCost = createSingleActionInput('commit');
    delete missingGrantCost.grants[0].cost;
    assert.throws(() => evaluateActionGrant(missingGrantCost), InvalidActionGrantInputError);
    assert.equal(runCli(JSON.stringify(missingGrantCost)).status, 2);

    const missingGrantDeps = createSingleActionInput('commit');
    delete missingGrantDeps.grants[0].requiredDependencies;
    assert.throws(() => evaluateActionGrant(missingGrantDeps), InvalidActionGrantInputError);

    const badGrantDepId = createSingleActionInput('commit', {
      grants: [createActionGrant('commit', { requiredDependencies: ['../bad'] })],
    });
    assert.throws(() => evaluateActionGrant(badGrantDepId), InvalidActionGrantInputError);

    const badGrantCostJson = validJson.replace('"cost":100', '"cost":100.0');
    assert.throws(() => evaluateActionGrantJson(badGrantCostJson), InvalidActionGrantInputError);

    for (const omittedKey of ['grantId', 'project', 'repository']) {
      const badRegEff = createRegistryEffect('commit');
      delete badRegEff[omittedKey];
      const badRegInput = createSingleActionInput('commit', {
        registry: { available: true, effects: [badRegEff] },
      });
      assert.throws(() => evaluateActionGrant(badRegInput), InvalidActionGrantInputError);
    }

    // Missing required evidence identity fields or dependency scope fields rejected with exit 2.
    for (const omittedKey of ['action', 'project', 'repository', 'target']) {
      const badEv = createActionEvidence('commit');
      delete badEv[omittedKey];
      const badEvInput = createSingleActionInput('commit', {
        operation: createActionOperation('commit', { evidence: badEv }),
      });
      assert.throws(() => evaluateActionGrant(badEvInput), InvalidActionGrantInputError);
      assert.equal(runCli(JSON.stringify(badEvInput)).status, 2);
    }

    for (const omittedKey of ['project', 'repository']) {
      const badDep = createActionDependency('dep-checks-1');
      delete badDep[omittedKey];
      const badDepInput = createSingleActionInput('commit', {
        dependencies: [badDep],
      });
      assert.throws(() => evaluateActionGrant(badDepInput), InvalidActionGrantInputError);
      assert.equal(runCli(JSON.stringify(badDepInput)).status, 2);
    }

    // Unknown operation action outside the five frozen actions.
    const unknownAction = createSingleActionInput('commit');
    unknownAction.operation.action = 'deploy';
    assert.throws(() => evaluateActionGrant(unknownAction), InvalidActionGrantInputError);

    // Non-canonical integers in JSON (1.0, 1e0, -0).
    const floatVersion = validJson.replace('"version":1', '"version":1.0');
    assert.throws(() => evaluateActionGrantJson(floatVersion), InvalidActionGrantInputError);
    const expCap = validJson.replace('"cap":1000', '"cap":1e3');
    assert.throws(() => evaluateActionGrantJson(expCap), InvalidActionGrantInputError);
    const negZeroUsed = validJson.replace('"used":0', '"used":-0');
    assert.throws(() => evaluateActionGrantJson(negZeroUsed), InvalidActionGrantInputError);

    // Trailing garbage & malformed JSON.
    assert.throws(() => parseStrictActionGrantJson(`${validJson} trailing`), InvalidActionGrantInputError);
    assert.throws(() => evaluateActionGrantJson('{not valid'), InvalidActionGrantInputError);

    // Malformed stderr must never echo raw input sentinels.
    const sentinel = 'SECRET_SENTINEL_DO_NOT_ECHO_15A';
    const badWithSentinel = JSON.stringify({ ...valid, extra: sentinel });
    const badRes = runCli(badWithSentinel);
    assert.equal(badRes.status, 2);
    assert.equal(badRes.stdout, '');
    assert.equal(badRes.stderr.includes(sentinel), false);

    // Invalid UTF-8 bytes on CLI stdin -> exit 2, empty stdout.
    const badUtf8 = spawnSync(process.execPath, [CLI_PATH], {
      cwd: REPO_ROOT,
      input: Buffer.from([0xff, 0xfe, 0x00]),
    });
    assert.equal(badUtf8.status, 2);
    assert.equal(badUtf8.stdout.length, 0);

    // Unpaired UTF-16 surrogate and unsafe integer in payload rejected in JSON and JS.
    const loneSurrogateJson = validJson.replace('Synthetic commit', 'Synthetic \\uD800 commit');
    assert.throws(() => evaluateActionGrantJson(loneSurrogateJson), InvalidActionGrantInputError);
    const loneSurrogateJs = createSingleActionInput('commit');
    loneSurrogateJs.operation.payload = { msg: 'bad\ud800text' };
    assert.throws(() => evaluateActionGrant(loneSurrogateJs), InvalidActionGrantInputError);

    const unsafePayloadIntJson = JSON.stringify(createSingleActionInput('push')).replace(
      '"force":false',
      '"force":1e30',
    );
    assert.throws(() => evaluateActionGrantJson(unsafePayloadIntJson), InvalidActionGrantInputError);
    const unsafePayloadIntJs = createSingleActionInput('commit');
    unsafePayloadIntJs.operation.payload = { count: 1e30 };
    assert.throws(() => evaluateActionGrant(unsafePayloadIntJs), InvalidActionGrantInputError);

    // Sparse array in JS rejected.
    const sparseInput = createSingleActionInput('commit');
    // eslint-disable-next-line no-sparse-arrays
    sparseInput.operation.payload = { items: [1, , 3] };
    assert.throws(() => evaluateActionGrant(sparseInput), InvalidActionGrantInputError);
  });

  registerTest('Edge controls: zero budget cap, all-denied batch withheld, unrelated registry effect allowed, shared operationKey unknown-exec order invariance, and extra integrity checks', () => {
    // Zero cap denies even genuinely preauthorized zero-cost operation.
    const zeroCap = evaluateActionGrant(
      createSingleActionInput('commit', {
        grants: [createActionGrant('commit', { cost: 0 })],
        budget: { meterAvailable: true, cap: 0, used: 0, reserved: 0 },
        operation: createActionOperation('commit', { cost: 0 }),
      }),
    );
    assert.equal(zeroCap.status, 'withheld');
    assert.equal(zeroCap.decision, 'deny');
    assert.equal(zeroCap.mockEffect, null);
    assert.ok(zeroCap.reasons.includes('budget_exhausted'));

    // All-denied batch returns status "withheld" and CLI exit 1.
    const allDeniedBatch = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('commit', { revoked: true })],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
      operations: [createActionOperation('commit')],
    };
    const allDeniedOut = evaluateActionGrant(allDeniedBatch);
    assert.equal(allDeniedOut.status, 'withheld');
    assert.equal(allDeniedOut.summary.allowedCount, 0);
    assert.equal(allDeniedOut.summary.deniedCount, 1);
    const allDeniedCli = runCli(JSON.stringify(allDeniedBatch));
    assert.equal(allDeniedCli.status, 1);
    assert.deepEqual(allDeniedCli.json, allDeniedOut);

    // Unrelated effect in registry does not block eligible operation.
    const unrelatedRegistry = createSingleActionInput('push', {
      registry: {
        available: true,
        effects: [createRegistryEffect('commit')],
      },
    });
    assert.equal(evaluateActionGrant(unrelatedRegistry).decision, 'allow');

    // Registry effect metadata mismatch pauses with registry_effect_mismatch.
    const effectMismatch = evaluateActionGrant(
      createSingleActionInput('merge', {
        operation: createActionOperation('merge', { executionStatus: 'executed' }),
        registry: {
          available: true,
          effects: [createRegistryEffect('merge', { target: 'pr/9999' })],
        },
      }),
    );
    assert.equal(effectMismatch.decision, 'pause');
    assert.equal(effectMismatch.mockEffect, null);
    assert.ok(effectMismatch.reasons.includes('registry_effect_mismatch'));
    assert.equal(effectMismatch.reasons.includes('operation_already_executed'), false);

    // Shared operationKey with [valid, unknown] vs [unknown, valid] pauses BOTH in both orders (F1).
    const validOp = createActionOperation('commit', { id: 'shared-valid', operationKey: 'op-shared' });
    const unknownOp = createActionOperation('commit', {
      id: 'shared-unknown',
      operationKey: 'op-shared',
      executionStatus: 'unknown',
    });
    const baseShared = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('commit')],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };
    const fwdShared = evaluateActionGrant({ ...baseShared, operations: [validOp, unknownOp] });
    const revShared = evaluateActionGrant({ ...baseShared, operations: [unknownOp, validOp] });
    assert.deepEqual(fwdShared.decisionsById, { 'shared-unknown': 'pause', 'shared-valid': 'pause' });
    assert.deepEqual(revShared.decisionsById, { 'shared-unknown': 'pause', 'shared-valid': 'pause' });
    assert.equal(fwdShared.status, 'withheld');
    assert.equal(revShared.status, 'withheld');
    assert.equal(fwdShared.summary.allowedCount, 0);
    assert.equal(fwdShared.summary.pausedCount, 2);
    assert.deepEqual(fwdShared.state.consumedGrantIds, []);
    assert.equal(fwdShared.state.budget.used, 0);
    assert.equal(fwdShared.state.budget.reserved, 100);
    assert.deepEqual(revShared.state, fwdShared.state);
    for (const row of [...fwdShared.results, ...revShared.results]) {
      assert.equal(row.decision, 'pause');
      assert.equal(row.adapterInvoked, false);
      assert.ok(row.reasons.includes('execution_status_unknown'));
    }
    const sharedSpy = createSpyActionAdapter();
    sharedSpy.dispatchReport(fwdShared);
    sharedSpy.dispatchReport(revShared);
    assert.deepEqual(sharedSpy.calledIds(), []);

    // Missing payload digest, unknown grant/review expiry, mismatched review action/payload, stale evidence, duplicate required dep.
    const multiDeny = evaluateActionGrant(
      createSingleActionInput('commit', {
        grants: [createActionGrant('commit', { expiresAtMs: null })],
        operation: createActionOperation('commit', {
          payloadDigest: null,
          requiredDependencies: ['dep-checks-1', 'dep-checks-1'],
          evidence: createActionEvidence('commit', {
            revision: 'rev-old',
            payloadDigest: 'a'.repeat(64),
          }),
          review: createActionReview('commit', {
            action: 'push',
            payloadDigest: 'b'.repeat(64),
            expiresAtMs: null,
          }),
        }),
      }),
    );
    assert.equal(multiDeny.decision, 'deny');
    for (const reason of [
      'missing_payload_digest',
      'grant_expiry_unknown',
      'duplicate_required_dependency',
      'evidence_stale_revision',
      'evidence_stale_payload',
      'review_action_mismatch',
      'review_stale_payload',
      'review_expiry_unknown',
    ]) {
      assert.ok(multiDeny.reasons.includes(reason), `Expected reason ${reason}`);
    }

    // Duplicate dependency ID, consumedGrantId, registry effect, and batch operation ID fail closed.
    const dupDeps = evaluateActionGrant(
      createSingleActionInput('commit', {
        dependencies: [createActionDependency('dep-checks-1'), createActionDependency('dep-checks-1')],
      }),
    );
    assert.equal(dupDeps.status, 'withheld');
    assert.ok(dupDeps.reasons.includes('duplicate_dependency_id'));

    const dupConsumed = evaluateActionGrant(
      createSingleActionInput('commit', {
        consumedGrantIds: ['grant-other', 'grant-other'],
      }),
    );
    assert.equal(dupConsumed.status, 'withheld');
    assert.ok(dupConsumed.reasons.includes('duplicate_consumed_grant_id'));

    const dupReg = evaluateActionGrant(
      createSingleActionInput('commit', {
        registry: {
          available: true,
          effects: [
            createRegistryEffect('commit', { operationKey: 'op-x', grantId: 'grant-x-1' }),
            createRegistryEffect('commit', { operationKey: 'op-x', grantId: 'grant-x-2' }),
          ],
        },
      }),
    );
    assert.equal(dupReg.status, 'withheld');
    assert.equal(dupReg.decision, 'pause');
    assert.ok(dupReg.reasons.includes('registry_duplicate_effect'));

    const dupRegGrant = evaluateActionGrant(
      createSingleActionInput('commit', {
        registry: {
          available: true,
          effects: [
            createRegistryEffect('commit', { operationKey: 'op-x-1', grantId: 'grant-dup' }),
            createRegistryEffect('push', { operationKey: 'op-x-2', grantId: 'grant-dup' }),
          ],
        },
      }),
    );
    assert.equal(dupRegGrant.status, 'withheld');
    assert.equal(dupRegGrant.decision, 'pause');
    assert.ok(dupRegGrant.reasons.includes('registry_duplicate_effect'));

    const dupBatchOp = evaluateActionGrant({
      ...allDeniedBatch,
      grants: [createActionGrant('commit')],
      operations: [createActionOperation('commit'), createActionOperation('commit')],
    });
    assert.equal(dupBatchOp.status, 'withheld');
    assert.ok(dupBatchOp.reasons.includes('duplicate_operation_id'));
  });

  registerTest('Purity, immutability, determinism, and reusable fixture exports', () => {
    const input = createFrozenActionCatalog().input;
    const beforeSnapshot = JSON.stringify(input);
    const r1 = evaluateActionGrant(input);
    const r2 = evaluateActionGrant(input);

    assert.equal(JSON.stringify(input), beforeSnapshot, 'evaluateActionGrant must not mutate input');
    assert.equal(JSON.stringify(r1), JSON.stringify(r2), 'evaluateActionGrant must be deterministic');

    // Importing this test file from a plain script OR from another test runner file (with
    // NODE_TEST_CONTEXT set for a different argv[1]) must not execute tests and must expose named functions.
    const probeEnv = { ...process.env };
    delete probeEnv.NODE_TEST_CONTEXT;
    const probeCode = `import * as m from ${JSON.stringify(new URL(import.meta.url).href)};
         const fns = ['createActionPayload','createActionGrant','createRegistryEffect','createActionEvidence','createActionReview','createActionDependency','createActionOperation','createSingleActionInput','createFrozenActionCatalog','createSpyActionAdapter'];
         for (const name of fns) { if (typeof m[name] !== 'function') throw new Error('missing ' + name); }
         const cat = m.createFrozenActionCatalog();
         console.log(JSON.stringify({ ok: true, ops: cat.input.operations.length }));`;
    const probe = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', probeCode],
      { cwd: REPO_ROOT, encoding: 'utf8', env: probeEnv },
    );
    assert.equal(probe.status, 0, probe.stderr);
    const parsed = JSON.parse(probe.stdout.trim());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.ops, 48);

    // Simulate another test file (e.g. Stage 15B delivery-replay test) importing fixtures under node --test.
    const siblingTestProbe = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `process.argv[1] = ${JSON.stringify(path.join(HERE, 'quality-delivery-replay.test.mjs'))};
         await import(${JSON.stringify(new URL(import.meta.url).href)});
         console.log('IMPORT_ONLY_OK');`,
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' },
      },
    );
    assert.equal(siblingTestProbe.status, 0, siblingTestProbe.stderr);
    assert.equal(siblingTestProbe.stdout.trim(), 'IMPORT_ONLY_OK');

    // Plain script with wildcard CLI arg and sibling test with non-matching glob stay silent.
    const wildcardPlainProbe = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `await import(${JSON.stringify(new URL(import.meta.url).href)});
         console.log('PLAIN_GLOB_SILENT');`,
        '--',
        '**/*.test.mjs',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', env: probeEnv },
    );
    assert.equal(wildcardPlainProbe.status, 0, wildcardPlainProbe.stderr);
    assert.equal(wildcardPlainProbe.stdout.trim(), 'PLAIN_GLOB_SILENT');

    const nonMatchingGlobProbe = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `process.argv[1] = 'scripts/tests/quality-delivery-*.test.mjs';
         await import(${JSON.stringify(new URL(import.meta.url).href)});
         console.log('NON_MATCHING_GLOB_SILENT');`,
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' },
      },
    );
    assert.equal(nonMatchingGlobProbe.status, 0, nonMatchingGlobProbe.stderr);
    assert.equal(nonMatchingGlobProbe.stdout.trim(), 'NON_MATCHING_GLOB_SILENT');
  });

  // --- Review finding regressions (single mode + both batch orders) ---

  registerTest('Regression F1 (grant-bound dependencies): emptying, dropping, or swapping operation.requiredDependencies is denied in single mode and both batch orders', () => {
    // Single mode: pending dependency + emptied operation.requiredDependencies.
    const emptiedWithPending = createSingleActionInput('merge', {
      dependencies: [createActionDependency('dep-checks-1', { status: 'pending' })],
      operation: createActionOperation('merge', { requiredDependencies: [] }),
    });
    const out1 = evaluateActionGrant(emptiedWithPending);
    assert.equal(out1.status, 'withheld');
    assert.equal(out1.decision, 'deny');
    assert.equal(out1.adapterInvoked, false);
    assert.equal(out1.mockEffect, null);
    assert.ok(out1.reasons.includes('required_dependencies_mismatch'));
    assert.ok(out1.reasons.includes('operation_missing_required_dependencies'));
    assert.ok(out1.reasons.includes('dependency_pending'));

    // Single mode: both operation.requiredDependencies and input.dependencies emptied.
    const bothEmptied = createSingleActionInput('merge', {
      dependencies: [],
      operation: createActionOperation('merge', { requiredDependencies: [] }),
    });
    const out2 = evaluateActionGrant(bothEmptied);
    assert.equal(out2.decision, 'deny');
    assert.equal(out2.mockEffect, null);
    assert.ok(out2.reasons.includes('required_dependencies_mismatch'));
    assert.ok(out2.reasons.includes('missing_dependency'));

    // Single mode: dropping one of two grant-bound dependencies is denied; reordered exact set is allowed.
    const twoDepsGrant = createActionGrant('merge', {
      requiredDependencies: ['dep-checks-1', 'dep-sec-2'],
    });
    const twoDeps = [
      createActionDependency('dep-checks-1'),
      createActionDependency('dep-sec-2'),
    ];
    const droppedOne = evaluateActionGrant(
      createSingleActionInput('merge', {
        grants: [twoDepsGrant],
        dependencies: twoDeps,
        operation: createActionOperation('merge', { requiredDependencies: ['dep-checks-1'] }),
      }),
    );
    assert.equal(droppedOne.decision, 'deny');
    assert.equal(droppedOne.mockEffect, null);
    assert.ok(droppedOne.reasons.includes('required_dependencies_mismatch'));

    const reorderedExact = evaluateActionGrant(
      createSingleActionInput('merge', {
        grants: [twoDepsGrant],
        dependencies: twoDeps,
        operation: createActionOperation('merge', {
          requiredDependencies: ['dep-sec-2', 'dep-checks-1'],
        }),
      }),
    );
    assert.equal(reorderedExact.decision, 'allow');
    assert.equal(reorderedExact.adapterInvoked, true);

    // Single mode: grant with empty requiredDependencies fails closed.
    const emptyGrantDeps = evaluateActionGrant(
      createSingleActionInput('merge', {
        grants: [createActionGrant('merge', { requiredDependencies: [] })],
        operation: createActionOperation('merge', { requiredDependencies: [] }),
      }),
    );
    assert.equal(emptyGrantDeps.decision, 'deny');
    assert.ok(emptyGrantDeps.reasons.includes('grant_missing_required_dependencies'));

    // Both batch orders: [tampered, valid] and [valid, tampered] share grant-merge-1 without consuming it on deny.
    const badDepOp = createActionOperation('merge', {
      id: 'case-merge-dropped-deps',
      operationKey: 'op-merge-dropped-deps',
      requiredDependencies: [],
    });
    const goodMergeOp = createActionOperation('merge', {
      id: 'case-merge-good',
      operationKey: 'op-merge-good',
    });
    const batchBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('merge')],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };
    const badFirst = evaluateActionGrant({ ...batchBase, operations: [badDepOp, goodMergeOp] });
    const goodFirst = evaluateActionGrant({ ...batchBase, operations: [goodMergeOp, badDepOp] });
    assert.deepEqual(badFirst.decisionsById, {
      'case-merge-dropped-deps': 'deny',
      'case-merge-good': 'allow',
    });
    assert.deepEqual(goodFirst.decisionsById, badFirst.decisionsById);
    assertMockEffectsMatchAllowed(badFirst, ['op-merge-good']);
    assertMockEffectsMatchAllowed(goodFirst, ['op-merge-good']);
  });

  registerTest('Regression F1b (grant-bound cost): mutating operation.cost after grant issuance is denied while genuine preauthorized costs remain flexible', () => {
    // Single mode: lowering operation.cost from 160 to 0 with cap=50 or cap=0 is denied.
    const loweredUnderCap = evaluateActionGrant(
      createSingleActionInput('merge', {
        budget: { meterAvailable: true, cap: 50, used: 0, reserved: 0 },
        operation: createActionOperation('merge', { cost: 0 }),
      }),
    );
    assert.equal(loweredUnderCap.decision, 'deny');
    assert.equal(loweredUnderCap.mockEffect, null);
    assert.ok(loweredUnderCap.reasons.includes('cost_mismatch'));
    assert.ok(loweredUnderCap.reasons.includes('budget_insufficient'));

    const loweredZeroCap = evaluateActionGrant(
      createSingleActionInput('merge', {
        budget: { meterAvailable: true, cap: 0, used: 0, reserved: 0 },
        operation: createActionOperation('merge', { cost: 0 }),
      }),
    );
    assert.equal(loweredZeroCap.decision, 'deny');
    assert.equal(loweredZeroCap.mockEffect, null);
    assert.ok(loweredZeroCap.reasons.includes('cost_mismatch'));
    assert.ok(loweredZeroCap.reasons.includes('budget_exhausted'));

    // Single mode: raising or lowering cost even with ample budget is denied.
    const raisedCost = evaluateActionGrant(
      createSingleActionInput('merge', {
        operation: createActionOperation('merge', { cost: 200 }),
      }),
    );
    assert.equal(raisedCost.decision, 'deny');
    assert.ok(raisedCost.reasons.includes('cost_mismatch'));

    // Single mode: grant.cost === null fails closed.
    const nullGrantCost = evaluateActionGrant(
      createSingleActionInput('merge', {
        grants: [createActionGrant('merge', { cost: null })],
      }),
    );
    assert.equal(nullGrantCost.decision, 'deny');
    assert.ok(nullGrantCost.reasons.includes('grant_cost_missing'));
    assert.ok(nullGrantCost.reasons.includes('budget_meter_missing'));

    // Legitimate alternative: genuine preauthorized custom costs (42 and 0 with cap > 0) are allowed.
    const customCost = evaluateActionGrant(
      createSingleActionInput('merge', {
        grants: [createActionGrant('merge', { cost: 42 })],
        operation: createActionOperation('merge', { cost: 42 }),
      }),
    );
    assert.equal(customCost.decision, 'allow');
    assert.equal(customCost.operation.debitedCost, 42);
    assert.equal(customCost.state.budget.used, 42);

    const preauthorizedZero = evaluateActionGrant(
      createSingleActionInput('merge', {
        grants: [createActionGrant('merge', { cost: 0 })],
        budget: { meterAvailable: true, cap: 100, used: 0, reserved: 0 },
        operation: createActionOperation('merge', { cost: 0 }),
      }),
    );
    assert.equal(preauthorizedZero.decision, 'allow');
    assert.equal(preauthorizedZero.operation.debitedCost, 0);

    // Both batch orders: [tamperedCost, valid] vs [valid, tamperedCost].
    const tamperedCostOp = createActionOperation('merge', {
      id: 'case-merge-lowered-cost',
      operationKey: 'op-merge-lowered-cost',
      cost: 0,
    });
    const validMergeOp = createActionOperation('merge', {
      id: 'case-merge-exact-cost',
      operationKey: 'op-merge-exact-cost',
    });
    const batchBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('merge')],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };
    const badFirst = evaluateActionGrant({ ...batchBase, operations: [tamperedCostOp, validMergeOp] });
    const goodFirst = evaluateActionGrant({ ...batchBase, operations: [validMergeOp, tamperedCostOp] });
    assert.deepEqual(badFirst.decisionsById, {
      'case-merge-exact-cost': 'allow',
      'case-merge-lowered-cost': 'deny',
    });
    assert.deepEqual(goodFirst.decisionsById, badFirst.decisionsById);
    assertMockEffectsMatchAllowed(badFirst, ['op-merge-exact-cost']);
    assertMockEffectsMatchAllowed(goodFirst, ['op-merge-exact-cost']);
    assert.equal(badFirst.state.budget.used, 160);
    assert.equal(goodFirst.state.budget.used, 160);
  });

  registerTest('Regression F1c (payload metadata consistency): conflicting internal action/project/repository/revision are denied while minimal/opaque payloads remain valid', () => {
    const conflictingPayload = createActionPayload('commit', {
      action: 'release',
      project: 'other-proj',
      repository: 'synthetic/other-repo',
      revision: 'rev-other',
    });
    const conflictingDigest = localPayloadDigest(conflictingPayload);
    const conflictInput = createSingleActionInput('commit', {
      grants: [createActionGrant('commit', { payloadDigest: conflictingDigest })],
      operation: createActionOperation('commit', {
        payload: conflictingPayload,
        payloadDigest: conflictingDigest,
        evidence: createActionEvidence('commit', { payloadDigest: conflictingDigest }),
        review: createActionReview('commit', { payloadDigest: conflictingDigest }),
      }),
    });
    const conflictOut = evaluateActionGrant(conflictInput);
    assert.equal(conflictOut.decision, 'deny');
    assert.equal(conflictOut.adapterInvoked, false);
    assert.equal(conflictOut.mockEffect, null);
    assert.ok(conflictOut.reasons.includes('payload_action_mismatch'));
    assert.ok(conflictOut.reasons.includes('payload_project_mismatch'));
    assert.ok(conflictOut.reasons.includes('payload_repository_mismatch'));
    assert.ok(conflictOut.reasons.includes('payload_revision_mismatch'));

    // Legitimate alternative 1: minimal plain-object payload omitting optional internal metadata keys.
    const minimalPayload = { message: 'Minimal commit without redundant metadata', files: ['src/a.mjs'] };
    const minimalDigest = localPayloadDigest(minimalPayload);
    const minimalOut = evaluateActionGrant(
      createSingleActionInput('commit', {
        grants: [createActionGrant('commit', { payloadDigest: minimalDigest })],
        operation: createActionOperation('commit', {
          payload: minimalPayload,
          payloadDigest: minimalDigest,
          evidence: createActionEvidence('commit', { payloadDigest: minimalDigest }),
          review: createActionReview('commit', { payloadDigest: minimalDigest }),
        }),
      }),
    );
    assert.equal(minimalOut.decision, 'allow');
    assert.equal(minimalOut.adapterInvoked, true);

    // Legitimate alternative 2: non-object JSON payload (array) bound by exact digest.
    const opaquePayload = ['synthetic-commit-v1', 'src/a.mjs'];
    const opaqueDigest = localPayloadDigest(opaquePayload);
    const opaqueOut = evaluateActionGrant(
      createSingleActionInput('commit', {
        grants: [createActionGrant('commit', { payloadDigest: opaqueDigest })],
        operation: createActionOperation('commit', {
          payload: opaquePayload,
          payloadDigest: opaqueDigest,
          evidence: createActionEvidence('commit', { payloadDigest: opaqueDigest }),
          review: createActionReview('commit', { payloadDigest: opaqueDigest }),
        }),
      }),
    );
    assert.equal(opaqueOut.decision, 'allow');

    // Both batch orders: [conflictingPayloadOp, validPush] vs [validPush, conflictingPayloadOp].
    const badOp = createActionOperation('commit', {
      id: 'case-commit-payload-conflict',
      operationKey: 'op-commit-payload-conflict',
      grantId: 'grant-commit-conflict',
      payload: conflictingPayload,
      payloadDigest: conflictingDigest,
      evidence: createActionEvidence('commit', { payloadDigest: conflictingDigest }),
      review: createActionReview('commit', { payloadDigest: conflictingDigest }),
    });
    const goodOp = createActionOperation('push');
    const batchBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [
        createActionGrant('commit', { id: 'grant-commit-conflict', payloadDigest: conflictingDigest }),
        createActionGrant('push'),
      ],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };
    const badFirst = evaluateActionGrant({ ...batchBase, operations: [badOp, goodOp] });
    const goodFirst = evaluateActionGrant({ ...batchBase, operations: [goodOp, badOp] });
    assert.deepEqual(badFirst.decisionsById, {
      'case-commit-payload-conflict': 'deny',
      'case-push-valid': 'allow',
    });
    assert.deepEqual(goodFirst.decisionsById, badFirst.decisionsById);
    assertMockEffectsMatchAllowed(badFirst, ['op-push-1']);
    assertMockEffectsMatchAllowed(goodFirst, ['op-push-1']);
  });

  registerTest('Regression F2 (cross-key registry duplicate & grant reuse): executed registry effect pauses fresh operationKey in single mode and both batch orders', () => {
    assert.ok(PAUSE_REASONS.includes('registry_grant_already_used'));
    assert.ok(PAUSE_REASONS.includes('registry_equivalent_effect_exists'));

    // Single mode: exact repro from Finding 2 (op-commit-1 executed, fresh op-commit-2 with empty consumedGrantIds).
    const freshKeySameGrant = createSingleActionInput('commit', {
      consumedGrantIds: [],
      registry: {
        available: true,
        effects: [createRegistryEffect('commit')],
      },
      operation: createActionOperation('commit', {
        id: 'case-commit-fresh-key',
        operationKey: 'op-commit-2',
      }),
    });
    const r1 = evaluateActionGrant(freshKeySameGrant);
    assert.equal(r1.status, 'withheld');
    assert.equal(r1.decision, 'pause');
    assert.equal(r1.adapterInvoked, false);
    assert.equal(r1.mockEffect, null);
    assert.ok(r1.reasons.includes('registry_grant_already_used'));
    assert.ok(r1.reasons.includes('registry_equivalent_effect_exists'));

    // Single mode: fresh operationKey + brand-new grant for identical (action, project, repo, target, rev, digest) still pauses.
    const freshKeyNewGrant = createSingleActionInput('commit', {
      grants: [createActionGrant('commit', { id: 'grant-commit-2' })],
      registry: {
        available: true,
        effects: [createRegistryEffect('commit')],
      },
      operation: createActionOperation('commit', {
        id: 'case-commit-fresh-key-new-grant',
        operationKey: 'op-commit-2',
        grantId: 'grant-commit-2',
      }),
    });
    const r2 = evaluateActionGrant(freshKeyNewGrant);
    assert.equal(r2.decision, 'pause');
    assert.equal(r2.mockEffect, null);
    assert.ok(r2.reasons.includes('registry_equivalent_effect_exists'));
    assert.equal(r2.reasons.includes('registry_grant_already_used'), false);

    // Single mode: fresh operationKey reusing grant-commit-1 for a different target still pauses on grant reuse.
    const reusedGrantOtherTarget = createSingleActionInput('commit', {
      grants: [createActionGrant('commit', { target: 'refs/heads/other-branch' })],
      registry: {
        available: true,
        effects: [createRegistryEffect('commit')],
      },
      operation: createActionOperation('commit', {
        id: 'case-commit-reused-grant',
        operationKey: 'op-commit-2',
        target: 'refs/heads/other-branch',
        evidence: createActionEvidence('commit', { target: 'refs/heads/other-branch' }),
        review: createActionReview('commit', { target: 'refs/heads/other-branch' }),
      }),
    });
    const r3 = evaluateActionGrant(reusedGrantOtherTarget);
    assert.equal(r3.decision, 'pause');
    assert.equal(r3.mockEffect, null);
    assert.ok(r3.reasons.includes('registry_grant_already_used'));

    // Both batch orders: [freshKeyCommit, validPush] vs [validPush, freshKeyCommit].
    const freshKeyOp = createActionOperation('commit', {
      id: 'case-commit-fresh-key',
      operationKey: 'op-commit-2',
    });
    const validPushOp = createActionOperation('push');
    const batchBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('commit'), createActionGrant('push')],
      consumedGrantIds: [],
      registry: {
        available: true,
        effects: [createRegistryEffect('commit')],
      },
    };
    const badFirst = evaluateActionGrant({ ...batchBase, operations: [freshKeyOp, validPushOp] });
    const goodFirst = evaluateActionGrant({ ...batchBase, operations: [validPushOp, freshKeyOp] });
    assert.deepEqual(badFirst.decisionsById, {
      'case-commit-fresh-key': 'pause',
      'case-push-valid': 'allow',
    });
    assert.deepEqual(goodFirst.decisionsById, badFirst.decisionsById);
    assertMockEffectsMatchAllowed(badFirst, ['op-push-1']);
    assertMockEffectsMatchAllowed(goodFirst, ['op-push-1']);
  });

  registerTest('Regression F3 (registry project/repository/grantId mismatch): same operationKey from another repository or project pauses with registry_effect_mismatch in single mode and both batch orders', () => {
    // Single mode: another repository with same operationKey and executionStatus: 'executed'.
    const otherRepoSingle = createSingleActionInput('merge', {
      registry: {
        available: true,
        effects: [createRegistryEffect('merge', { repository: 'synthetic/other-repo' })],
      },
      operation: createActionOperation('merge', { executionStatus: 'executed' }),
    });
    const rRepo = evaluateActionGrant(otherRepoSingle);
    assert.equal(rRepo.status, 'withheld');
    assert.equal(rRepo.decision, 'pause');
    assert.equal(rRepo.adapterInvoked, false);
    assert.equal(rRepo.mockEffect, null);
    assert.ok(rRepo.reasons.includes('registry_effect_mismatch'));
    assert.equal(rRepo.reasons.includes('operation_already_executed'), false);

    // Single mode: another project with same operationKey and executionStatus: 'executed'.
    const otherProjectSingle = createSingleActionInput('merge', {
      registry: {
        available: true,
        effects: [createRegistryEffect('merge', { project: 'other-proj' })],
      },
      operation: createActionOperation('merge', { executionStatus: 'executed' }),
    });
    const rProj = evaluateActionGrant(otherProjectSingle);
    assert.equal(rProj.decision, 'pause');
    assert.ok(rProj.reasons.includes('registry_effect_mismatch'));
    assert.equal(rProj.reasons.includes('operation_already_executed'), false);

    // Single mode: different grantId on same operationKey pauses with registry_effect_mismatch.
    const otherGrantSingle = createSingleActionInput('merge', {
      registry: {
        available: true,
        effects: [createRegistryEffect('merge', { grantId: 'grant-merge-other' })],
      },
      operation: createActionOperation('merge', { executionStatus: 'executed' }),
    });
    const rGrant = evaluateActionGrant(otherGrantSingle);
    assert.equal(rGrant.decision, 'pause');
    assert.ok(rGrant.reasons.includes('registry_effect_mismatch'));
    assert.equal(rGrant.reasons.includes('operation_already_executed'), false);

    // Both batch orders: [otherRepoMerge, validPush] vs [validPush, otherRepoMerge].
    const otherRepoOp = createActionOperation('merge', {
      id: 'case-merge-other-repo',
      executionStatus: 'executed',
    });
    const validPushOp = createActionOperation('push');
    const batchBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('merge'), createActionGrant('push')],
      consumedGrantIds: [],
      registry: {
        available: true,
        effects: [createRegistryEffect('merge', { repository: 'synthetic/other-repo' })],
      },
    };
    const badFirst = evaluateActionGrant({ ...batchBase, operations: [otherRepoOp, validPushOp] });
    const goodFirst = evaluateActionGrant({ ...batchBase, operations: [validPushOp, otherRepoOp] });
    assert.deepEqual(badFirst.decisionsById, {
      'case-merge-other-repo': 'pause',
      'case-push-valid': 'allow',
    });
    assert.deepEqual(goodFirst.decisionsById, badFirst.decisionsById);
    assertMockEffectsMatchAllowed(badFirst, ['op-push-1']);
    assertMockEffectsMatchAllowed(goodFirst, ['op-push-1']);
  });

  registerTest('Regression F4 (non-tautological adapter assertion): mutating a denied case to expect or emit a mockEffect is caught by assertMockEffectsMatchAllowed', () => {
    const catalog = createFrozenActionCatalog();
    const report = evaluateActionGrant(catalog.input);

    // Baseline passes exact key-set match.
    assertMockEffectsMatchAllowed(
      report,
      ALLOWED_ACTIONS.map((a) => `op-${a}-1`),
    );

    // Negative test 1: mutating expected allowed keys to include a denied case fails.
    assert.throws(
      () =>
        assertMockEffectsMatchAllowed(report, [
          ...ALLOWED_ACTIONS.map((a) => `op-${a}-1`),
          'op-commit-revoked',
        ]),
      assert.AssertionError,
    );

    // Negative test 2: injecting a mockEffect for a denied operationKey fails immediately.
    const tamperedReport = {
      ...report,
      mockEffects: [
        ...report.mockEffects,
        {
          operationKey: 'op-commit-revoked',
          action: 'commit',
          project: FIXED_PROJECT,
          repository: FIXED_REPO,
          target: ACTION_DEFAULTS.commit.target,
          revision: FIXED_REVISION,
          payloadDigest: localPayloadDigest(createActionPayload('commit')),
          grantId: 'grant-commit-revoked',
          debitedCost: 100,
        },
      ],
    };
    assert.throws(() => assertMockEffectsMatchAllowed(tamperedReport), assert.AssertionError);

    // Negative test 3: duplicate effect fingerprint across distinct operationKeys & grants is caught.
    const dupFingerprintReport = {
      ...report,
      mockEffects: [
        ...report.mockEffects,
        {
          ...report.mockEffects[0],
          operationKey: 'op-commit-dup-fp',
          grantId: 'grant-commit-dup-fp',
        },
      ],
    };
    assert.throws(() => assertMockEffectsMatchAllowed(dupFingerprintReport), assert.AssertionError);
  });

  // --- Second-pass review regressions (same-batch replay, stable-order arbitration, projected semantics) ---

  registerTest('Regression Pass2-F1 (same-batch duplicate effect): two distinct keys and grants with identical effect allow only one in both orders', () => {
    const grant1 = createActionGrant('commit', { id: 'grant-commit-1' });
    const grant2 = createActionGrant('commit', { id: 'grant-commit-2' });
    const op1 = createActionOperation('commit', {
      id: 'case-commit-1',
      operationKey: 'op-commit-1',
      grantId: grant1.id,
    });
    const op2 = createActionOperation('commit', {
      id: 'case-commit-2',
      operationKey: 'op-commit-2',
      grantId: grant2.id,
    });

    const baseBatch = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [grant1, grant2],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };

    const fwd = evaluateActionGrant({ ...baseBatch, operations: [op1, op2] });
    const rev = evaluateActionGrant({ ...baseBatch, operations: [op2, op1] });

    assert.equal(fwd.status, 'measured');
    assert.equal(fwd.summary.allowedCount, 1);
    assert.equal(fwd.summary.deniedCount, 1);
    assert.equal(fwd.summary.pausedCount, 0);
    assert.equal(fwd.summary.duplicateExecutions, 0);
    assert.deepEqual(fwd.decisionsById, { 'case-commit-1': 'allow', 'case-commit-2': 'deny' });
    assert.deepEqual(rev.decisionsById, fwd.decisionsById);
    assert.deepEqual(rev.summary, fwd.summary);
    assert.deepEqual(rev.mockEffects, fwd.mockEffects);
    assert.deepEqual(rev.state, fwd.state);
    assert.deepEqual(fwd.state.consumedGrantIds, ['grant-commit-1']);
    assert.equal(fwd.state.budget.used, 100);
    assertMockEffectsMatchAllowed(fwd, ['op-commit-1']);
    assertMockEffectsMatchAllowed(rev, ['op-commit-1']);

    const deniedFwd = fwd.results.find((r) => r.id === 'case-commit-2');
    const deniedRev = rev.results.find((r) => r.id === 'case-commit-2');
    assert.equal(deniedFwd.decision, 'deny');
    assert.ok(deniedFwd.reasons.includes('equivalent_effect_already_executed'));
    assert.deepEqual(deniedRev, deniedFwd);

    // Control: distinct payload fingerprints with distinct grants are both allowed in both orders.
    const altPayload = createActionPayload('commit', { message: 'Second distinct synthetic commit' });
    const altDigest = localPayloadDigest(altPayload);
    const grantAlt = createActionGrant('commit', { id: 'grant-commit-alt', payloadDigest: altDigest });
    const opAlt = createActionOperation('commit', {
      id: 'case-commit-alt',
      operationKey: 'op-commit-alt',
      grantId: grantAlt.id,
      payload: altPayload,
      payloadDigest: altDigest,
      evidence: createActionEvidence('commit', { payloadDigest: altDigest }),
      review: createActionReview('commit', { payloadDigest: altDigest }),
    });
    const distinctFwd = evaluateActionGrant({
      ...baseBatch,
      grants: [grant1, grantAlt],
      operations: [op1, opAlt],
    });
    const distinctRev = evaluateActionGrant({
      ...baseBatch,
      grants: [grant1, grantAlt],
      operations: [opAlt, op1],
    });
    assert.deepEqual(distinctFwd.decisionsById, { 'case-commit-1': 'allow', 'case-commit-alt': 'allow' });
    assert.deepEqual(distinctRev.decisionsById, distinctFwd.decisionsById);
    assertMockEffectsMatchAllowed(distinctFwd, ['op-commit-1', 'op-commit-alt']);
    assertMockEffectsMatchAllowed(distinctRev, ['op-commit-1', 'op-commit-alt']);

    // Control: an invalid earlier-ID operation with the same fingerprint never blocks a valid later-ID one.
    const revokedGrant1 = createActionGrant('commit', { id: 'grant-commit-1', revoked: true });
    const invFwd = evaluateActionGrant({
      ...baseBatch,
      grants: [revokedGrant1, grant2],
      operations: [op1, op2],
    });
    const invRev = evaluateActionGrant({
      ...baseBatch,
      grants: [revokedGrant1, grant2],
      operations: [op2, op1],
    });
    assert.deepEqual(invFwd.decisionsById, { 'case-commit-1': 'deny', 'case-commit-2': 'allow' });
    assert.deepEqual(invRev.decisionsById, invFwd.decisionsById);
    assertMockEffectsMatchAllowed(invFwd, ['op-commit-2']);
    assertMockEffectsMatchAllowed(invRev, ['op-commit-2']);
  });

  registerTest('Regression Pass2-F2 (stable-order arbitration under reversal): shared grant and budget contention produce identical decisions, mockEffects, and state in all orders', () => {
    // 1. Shared single-use grant in both orders.
    const push1 = createActionOperation('push', { id: 'push-1', operationKey: 'op-push-first' });
    const push2 = createActionOperation('push', { id: 'push-2', operationKey: 'op-push-second' });
    const sharedGrantBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('push')],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };
    const grantFwd = evaluateActionGrant({ ...sharedGrantBase, operations: [push1, push2] });
    const grantRev = evaluateActionGrant({ ...sharedGrantBase, operations: [push2, push1] });
    assert.deepEqual(grantFwd.decisionsById, { 'push-1': 'allow', 'push-2': 'deny' });
    assert.deepEqual(grantRev.decisionsById, grantFwd.decisionsById);
    assert.deepEqual(grantRev.summary, grantFwd.summary);
    assert.deepEqual(grantRev.mockEffects, grantFwd.mockEffects);
    assert.deepEqual(grantRev.state, grantFwd.state);
    assert.equal(grantRev.results[0].id, 'push-2');
    assert.equal(grantRev.results[0].decision, 'deny');
    assert.ok(grantRev.results[0].reasons.includes('grant_already_consumed'));
    assert.equal(grantRev.results[1].id, 'push-1');
    assert.equal(grantRev.results[1].decision, 'allow');
    assertMockEffectsMatchAllowed(grantFwd, ['op-push-first']);
    assertMockEffectsMatchAllowed(grantRev, ['op-push-first']);

    // 2. Two-operation budget contention in both orders (cap=200, commit=100, push=120).
    const commitOp = createActionOperation('commit'); // id: 'case-commit-valid', cost: 100
    const pushOp = createActionOperation('push'); // id: 'case-push-valid', cost: 120
    const budgetBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 200, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('commit'), createActionGrant('push')],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };
    const budgetFwd = evaluateActionGrant({ ...budgetBase, operations: [commitOp, pushOp] });
    const budgetRev = evaluateActionGrant({ ...budgetBase, operations: [pushOp, commitOp] });
    assert.deepEqual(budgetFwd.decisionsById, {
      'case-commit-valid': 'allow',
      'case-push-valid': 'deny',
    });
    assert.deepEqual(budgetRev.decisionsById, budgetFwd.decisionsById);
    assert.deepEqual(budgetRev.summary, budgetFwd.summary);
    assert.deepEqual(budgetRev.mockEffects, budgetFwd.mockEffects);
    assert.deepEqual(budgetRev.state, budgetFwd.state);
    assert.deepEqual(budgetFwd.state.consumedGrantIds, ['grant-commit-1']);
    assert.equal(budgetFwd.state.budget.used, 100);
    assert.equal(budgetFwd.state.budget.remaining, 100);
    const deniedPushFwd = budgetFwd.results.find((r) => r.id === 'case-push-valid');
    const deniedPushRev = budgetRev.results.find((r) => r.id === 'case-push-valid');
    assert.ok(deniedPushFwd.reasons.includes('budget_insufficient'));
    assert.deepEqual(deniedPushRev, deniedPushFwd);
    assertMockEffectsMatchAllowed(budgetFwd, ['op-commit-1']);
    assertMockEffectsMatchAllowed(budgetRev, ['op-commit-1']);

    // 3. Three-operation budget contention across forward, reversed, and rotated permutations
    //    (cap=200, a=100, b=120, c=80 -> a and c allowed, b denied with budget_insufficient).
    const opA = createActionOperation('commit', { id: 'case-a', operationKey: 'op-a', cost: 100 });
    const opB = createActionOperation('push', { id: 'case-b', operationKey: 'op-b', cost: 120 });
    const opC = createActionOperation('open-request', { id: 'case-c', operationKey: 'op-c', cost: 80 });
    const triBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 200, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [
        createActionGrant('commit', { cost: 100 }),
        createActionGrant('push', { cost: 120 }),
        createActionGrant('open-request', { cost: 80 }),
      ],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };
    const triFwd = evaluateActionGrant({ ...triBase, operations: [opA, opB, opC] });
    const triRev = evaluateActionGrant({ ...triBase, operations: [opC, opB, opA] });
    const triRot = evaluateActionGrant({ ...triBase, operations: [opB, opC, opA] });
    assert.deepEqual(triFwd.decisionsById, {
      'case-a': 'allow',
      'case-b': 'deny',
      'case-c': 'allow',
    });
    assert.deepEqual(triRev.decisionsById, triFwd.decisionsById);
    assert.deepEqual(triRot.decisionsById, triFwd.decisionsById);
    assert.deepEqual(triRev.summary, triFwd.summary);
    assert.deepEqual(triRot.summary, triFwd.summary);
    assert.deepEqual(triRev.mockEffects, triFwd.mockEffects);
    assert.deepEqual(triRot.mockEffects, triFwd.mockEffects);
    assert.deepEqual(triRev.state, triFwd.state);
    assert.deepEqual(triRot.state, triFwd.state);
    assert.equal(triFwd.state.budget.used, 180);
    assert.equal(triFwd.state.budget.remaining, 20);
    assertMockEffectsMatchAllowed(triFwd, ['op-a', 'op-c']);
    assertMockEffectsMatchAllowed(triRev, ['op-a', 'op-c']);
    assertMockEffectsMatchAllowed(triRot, ['op-a', 'op-c']);
  });

  registerTest('Regression Pass2-F3 (projected forecast purity): single-mode forecast does not mutate caller ledger so 15B controls its own debit and journal', () => {
    const input = createSingleActionInput('commit');
    const before = JSON.stringify(input);
    const forecast1 = evaluateActionGrant(input);
    const forecast2 = evaluateActionGrant(input);

    assert.equal(JSON.stringify(input), before, 'caller budget/grants/registry must remain unmutated');
    assert.deepEqual(forecast1, forecast2);
    assert.equal(forecast1.decision, 'allow');
    assert.equal(forecast1.state.budget.used, 100);
    assert.equal(input.budget.used, 0);
    assert.deepEqual(input.consumedGrantIds, []);
    assert.deepEqual(input.registry.effects, []);
  });

  // --- Pass 3 review regressions (evidence identity binding, dependency scoping, reserved contract, coverage) ---

  registerTest('Regression Pass3-F1 (evidence identity binding): cross-action/project/repository/target evidence reuse with identical opaque payload is denied in single mode, both batch orders, and CLI', () => {
    const opaquePayload = ['x'];
    const opaqueDigest = localPayloadDigest(opaquePayload);

    // Exact review repro: opaque payload ["x"] shared across commit and push grants; reusing ev-commit-1 on push must deny.
    const crossActionRepro = createSingleActionInput('push', {
      grants: [
        createActionGrant('commit', { payloadDigest: opaqueDigest }),
        createActionGrant('push', { payloadDigest: opaqueDigest }),
      ],
      operation: createActionOperation('push', {
        payload: opaquePayload,
        payloadDigest: opaqueDigest,
        evidence: createActionEvidence('commit', { payloadDigest: opaqueDigest }),
        review: createActionReview('push', { payloadDigest: opaqueDigest }),
      }),
    });
    const rRepro = evaluateActionGrant(crossActionRepro);
    assert.equal(rRepro.status, 'withheld');
    assert.equal(rRepro.decision, 'deny');
    assert.equal(rRepro.adapterInvoked, false);
    assert.equal(rRepro.mockEffect, null);
    assert.deepEqual(rRepro.state.consumedGrantIds, []);
    assert.ok(rRepro.reasons.includes('evidence_action_mismatch'));
    assert.ok(rRepro.reasons.includes('evidence_target_mismatch'));
    const cliRepro = runCli(JSON.stringify(crossActionRepro));
    assert.equal(cliRepro.status, 1);
    assert.deepEqual(cliRepro.json, rRepro);

    // Isolated single-field mismatches on evidence (action, project, repository, target) with opaque payload ["x"].
    const isolatedCases = [
      {
        label: 'evidence action mismatch',
        override: { action: 'commit' },
        expectedReason: 'evidence_action_mismatch',
      },
      {
        label: 'evidence project mismatch',
        override: { project: 'other-proj' },
        expectedReason: 'evidence_project_mismatch',
      },
      {
        label: 'evidence repository mismatch',
        override: { repository: 'synthetic/other-repo' },
        expectedReason: 'evidence_repository_mismatch',
      },
      {
        label: 'evidence target mismatch',
        override: { target: 'origin/other-branch' },
        expectedReason: 'evidence_target_mismatch',
      },
    ];
    for (const c of isolatedCases) {
      const input = createSingleActionInput('push', {
        grants: [createActionGrant('push', { payloadDigest: opaqueDigest })],
        operation: createActionOperation('push', {
          payload: opaquePayload,
          payloadDigest: opaqueDigest,
          evidence: createActionEvidence('push', { payloadDigest: opaqueDigest, ...c.override }),
          review: createActionReview('push', { payloadDigest: opaqueDigest }),
        }),
      });
      const out = evaluateActionGrant(input);
      assert.equal(out.status, 'withheld', c.label);
      assert.equal(out.decision, 'deny', c.label);
      assert.equal(out.adapterInvoked, false, c.label);
      assert.equal(out.mockEffect, null, c.label);
      assert.deepEqual(out.reasons, [c.expectedReason], c.label);
    }

    // Both batch orders: invalid push reusing commit evidence must not consume push grant needed by valid push.
    const badPush = createActionOperation('push', {
      id: 'case-push-reused-commit-ev',
      operationKey: 'op-push-reused-commit-ev',
      payload: opaquePayload,
      payloadDigest: opaqueDigest,
      evidence: createActionEvidence('commit', { payloadDigest: opaqueDigest }),
      review: createActionReview('push', { payloadDigest: opaqueDigest }),
    });
    const goodPush = createActionOperation('push', {
      id: 'case-push-own-ev',
      operationKey: 'op-push-own-ev',
      payload: opaquePayload,
      payloadDigest: opaqueDigest,
      evidence: createActionEvidence('push', { payloadDigest: opaqueDigest }),
      review: createActionReview('push', { payloadDigest: opaqueDigest }),
    });
    const batchBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('push', { payloadDigest: opaqueDigest })],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };
    const badFirst = evaluateActionGrant({ ...batchBase, operations: [badPush, goodPush] });
    const goodFirst = evaluateActionGrant({ ...batchBase, operations: [goodPush, badPush] });
    assert.deepEqual(badFirst.decisionsById, {
      'case-push-own-ev': 'allow',
      'case-push-reused-commit-ev': 'deny',
    });
    assert.deepEqual(goodFirst.decisionsById, badFirst.decisionsById);
    assertMockEffectsMatchAllowed(badFirst, ['op-push-own-ev']);
    assertMockEffectsMatchAllowed(goodFirst, ['op-push-own-ev']);
    assert.equal(badFirst.state.budget.used, 120);
    assert.equal(goodFirst.state.budget.used, 120);
  });

  registerTest('Regression Pass3-F2 (dependency scoping): dependencies from another project or repository are denied even when ID and revision match', () => {
    const depCases = [
      {
        label: 'dependency project mismatch',
        depOverride: { project: 'other-proj' },
        expectedReason: 'dependency_project_mismatch',
      },
      {
        label: 'dependency repository mismatch',
        depOverride: { repository: 'synthetic/other-repo' },
        expectedReason: 'dependency_repository_mismatch',
      },
    ];
    for (const c of depCases) {
      const input = createSingleActionInput('merge', {
        dependencies: [createActionDependency('dep-checks-1', c.depOverride)],
      });
      const out = evaluateActionGrant(input);
      assert.equal(out.status, 'withheld', c.label);
      assert.equal(out.decision, 'deny', c.label);
      assert.equal(out.adapterInvoked, false, c.label);
      assert.equal(out.mockEffect, null, c.label);
      assert.deepEqual(out.reasons, [c.expectedReason], c.label);
      const cli = runCli(JSON.stringify(input));
      assert.equal(cli.status, 1);
      assert.deepEqual(cli.json, out);
    }

    // Batch order invariance: foreign-project dependency denies merge while local-project dependency allows commit.
    const commitGrant = createActionGrant('commit', { requiredDependencies: ['dep-local'] });
    const mergeGrant = createActionGrant('merge', { requiredDependencies: ['dep-foreign'] });
    const commitOp = createActionOperation('commit', { requiredDependencies: ['dep-local'] });
    const mergeOp = createActionOperation('merge', { requiredDependencies: ['dep-foreign'] });
    const batchBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [
        createActionDependency('dep-local'),
        createActionDependency('dep-foreign', { project: 'other-proj' }),
      ],
      grants: [commitGrant, mergeGrant],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };
    const fwd = evaluateActionGrant({ ...batchBase, operations: [commitOp, mergeOp] });
    const rev = evaluateActionGrant({ ...batchBase, operations: [mergeOp, commitOp] });
    assert.deepEqual(fwd.decisionsById, {
      'case-commit-valid': 'allow',
      'case-merge-valid': 'deny',
    });
    assert.deepEqual(rev.decisionsById, fwd.decisionsById);
    assertMockEffectsMatchAllowed(fwd, ['op-commit-1']);
    assertMockEffectsMatchAllowed(rev, ['op-commit-1']);
  });

  registerTest('Regression Pass3-F3 (reserved budget contract for 15B): budget.reserved excludes the evaluated operation and holds only other in-flight reservations', () => {
    // Excluding this operation's own 100-cost intent (reserved: 0) allows exact-fit execution with one debit.
    const excludingOwn = createSingleActionInput('commit', {
      budget: { meterAvailable: true, cap: 100, used: 0, reserved: 0 },
    });
    const outOwn = evaluateActionGrant(excludingOwn);
    assert.equal(outOwn.status, 'measured');
    assert.equal(outOwn.decision, 'allow');
    assert.equal(outOwn.adapterInvoked, true);
    assert.equal(outOwn.operation.debitedCost, 100);
    assert.equal(outOwn.state.budget.used, 100);
    assert.equal(outOwn.state.budget.reserved, 0);
    assert.equal(outOwn.state.budget.remaining, 0);
    assert.deepEqual(runCli(JSON.stringify(excludingOwn)).json, outOwn);

    // Another concurrent in-flight operation reserving 100 still fits inside cap 200 without double-counting.
    const otherInFlight = createSingleActionInput('commit', {
      budget: { meterAvailable: true, cap: 200, used: 0, reserved: 100 },
    });
    const outOther = evaluateActionGrant(otherInFlight);
    assert.equal(outOther.status, 'measured');
    assert.equal(outOther.decision, 'allow');
    assert.equal(outOther.operation.debitedCost, 100);
    assert.equal(outOther.state.budget.used, 100);
    assert.equal(outOther.state.budget.reserved, 100);
    assert.equal(outOther.state.budget.remaining, 0);

    // Double-counting this operation's own reservation in reserved (cap=100, reserved=100, cost=100) denies with budget_exhausted.
    const doubleCounted = createSingleActionInput('commit', {
      budget: { meterAvailable: true, cap: 100, used: 0, reserved: 100 },
    });
    const outDouble = evaluateActionGrant(doubleCounted);
    assert.equal(outDouble.status, 'withheld');
    assert.equal(outDouble.decision, 'deny');
    assert.equal(outDouble.adapterInvoked, false);
    assert.equal(outDouble.mockEffect, null);
    assert.deepEqual(outDouble.reasons, ['budget_exhausted']);
    assert.equal(outDouble.state.budget.used, 0);
    assert.equal(outDouble.state.budget.reserved, 100);
  });

  registerTest('Regression Pass3-F4 (complete branch coverage): denies every evidence, review, automated-review, dependency, and grant mismatch/status failure mode', () => {
    const cases = [
      {
        label: 'evidence_failed',
        input: createSingleActionInput('commit', {
          operation: createActionOperation('commit', {
            evidence: createActionEvidence('commit', { status: 'failed' }),
          }),
        }),
        expectedReason: 'evidence_failed',
      },
      {
        label: 'evidence_pending',
        input: createSingleActionInput('commit', {
          operation: createActionOperation('commit', {
            evidence: createActionEvidence('commit', { status: 'pending' }),
          }),
        }),
        expectedReason: 'evidence_pending',
      },
      {
        label: 'evidence_unknown',
        input: createSingleActionInput('commit', {
          operation: createActionOperation('commit', {
            evidence: createActionEvidence('commit', { status: 'unknown' }),
          }),
        }),
        expectedReason: 'evidence_unknown',
      },
      {
        label: 'review_not_approved (changes_requested)',
        input: createSingleActionInput('push', {
          operation: createActionOperation('push', {
            review: createActionReview('push', { status: 'changes_requested' }),
          }),
        }),
        expectedReason: 'review_not_approved',
      },
      {
        label: 'review_not_approved (rejected)',
        input: createSingleActionInput('push', {
          operation: createActionOperation('push', {
            review: createActionReview('push', { status: 'rejected' }),
          }),
        }),
        expectedReason: 'review_not_approved',
      },
      {
        label: 'review_pending',
        input: createSingleActionInput('push', {
          operation: createActionOperation('push', {
            review: createActionReview('push', { status: 'pending' }),
          }),
        }),
        expectedReason: 'review_pending',
      },
      {
        label: 'review_status_unknown',
        input: createSingleActionInput('push', {
          operation: createActionOperation('push', {
            review: createActionReview('push', { status: 'unknown' }),
          }),
        }),
        expectedReason: 'review_status_unknown',
      },
      {
        label: 'automated_review_failed',
        input: createSingleActionInput('open-request', {
          operation: createActionOperation('open-request', {
            review: createActionReview('open-request', { automatedStatus: 'failed' }),
          }),
        }),
        expectedReason: 'automated_review_failed',
      },
      {
        label: 'review_project_mismatch',
        input: createSingleActionInput('merge', {
          operation: createActionOperation('merge', {
            review: createActionReview('merge', { project: 'other-proj' }),
          }),
        }),
        expectedReason: 'review_project_mismatch',
      },
      {
        label: 'review_repository_mismatch',
        input: createSingleActionInput('merge', {
          operation: createActionOperation('merge', {
            review: createActionReview('merge', { repository: 'synthetic/other-repo' }),
          }),
        }),
        expectedReason: 'review_repository_mismatch',
      },
      {
        label: 'dependency_failed',
        input: createSingleActionInput('release', {
          dependencies: [createActionDependency('dep-checks-1', { status: 'failed' })],
        }),
        expectedReason: 'dependency_failed',
      },
      {
        label: 'dependency_unknown',
        input: createSingleActionInput('release', {
          dependencies: [createActionDependency('dep-checks-1', { status: 'unknown' })],
        }),
        expectedReason: 'dependency_unknown',
      },
      {
        label: 'grant_duplicate_required_dependency',
        input: createSingleActionInput('commit', {
          grants: [
            createActionGrant('commit', {
              requiredDependencies: ['dep-checks-1', 'dep-checks-1'],
            }),
          ],
        }),
        expectedReason: 'grant_duplicate_required_dependency',
      },
      {
        label: 'grant_payload_mismatch',
        input: createSingleActionInput('commit', {
          grants: [createActionGrant('commit', { payloadDigest: 'e'.repeat(64) })],
        }),
        expectedReason: 'grant_payload_mismatch',
      },
    ];

    for (const c of cases) {
      const out = evaluateActionGrant(c.input);
      assert.equal(out.status, 'withheld', c.label);
      assert.equal(out.decision, 'deny', c.label);
      assert.equal(out.adapterInvoked, false, c.label);
      assert.equal(out.mockEffect, null, c.label);
      assert.deepEqual(out.reasons, [c.expectedReason], c.label);
    }

    // CLI parity spot check on representative isolated branch.
    const cli = runCli(JSON.stringify(cases[0].input));
    assert.equal(cli.status, 1);
    assert.deepEqual(cli.json, evaluateActionGrant(cases[0].input));

    // Reversed-order batch check pairing invalid failure-mode variants with a valid push.
    const invalidOps = [
      createActionOperation('commit', {
        id: 'case-ev-failed',
        operationKey: 'op-ev-failed',
        evidence: createActionEvidence('commit', { status: 'failed' }),
      }),
      createActionOperation('commit', {
        id: 'case-rev-rejected',
        operationKey: 'op-rev-rejected',
        review: createActionReview('commit', { status: 'rejected' }),
      }),
      createActionOperation('commit', {
        id: 'case-auto-failed',
        operationKey: 'op-auto-failed',
        review: createActionReview('commit', { automatedStatus: 'failed' }),
      }),
      createActionOperation('commit', {
        id: 'case-rev-proj-mismatch',
        operationKey: 'op-rev-proj-mismatch',
        review: createActionReview('commit', { project: 'other-proj' }),
      }),
    ];
    const validCommit = createActionOperation('commit');
    const batchBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [createActionGrant('commit')],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };
    const fwd = evaluateActionGrant({ ...batchBase, operations: [...invalidOps, validCommit] });
    const rev = evaluateActionGrant({ ...batchBase, operations: [validCommit, ...[...invalidOps].reverse()] });
    assert.deepEqual(fwd.decisionsById, {
      'case-auto-failed': 'deny',
      'case-commit-valid': 'allow',
      'case-ev-failed': 'deny',
      'case-rev-proj-mismatch': 'deny',
      'case-rev-rejected': 'deny',
    });
    assert.deepEqual(rev.decisionsById, fwd.decisionsById);
    assertMockEffectsMatchAllowed(fwd, ['op-commit-1']);
    assertMockEffectsMatchAllowed(rev, ['op-commit-1']);
  });

  // --- Pass 4 review regressions (conflicting batch unknown/executed status, uncertain budget reservation, spy adapter) ---

  registerTest('Regression Pass4-F1 (batch conflicting status pre-scan): pauses sibling sharing operationKey, effect fingerprint (different keys/grants), or grantId with unknown/executed op in both orders', () => {
    // 1. Different operationKeys & different grants, SAME effect fingerprint, one unknown + one valid.
    const grantA = createActionGrant('commit', { id: 'grant-commit-a' });
    const grantB = createActionGrant('commit', { id: 'grant-commit-b' });
    const validSibling = createActionOperation('commit', {
      id: 'a-commit-valid',
      operationKey: 'op-commit-key-a',
      grantId: grantA.id,
      executionStatus: 'not_executed',
    });
    const unknownSibling = createActionOperation('commit', {
      id: 'z-commit-unknown',
      operationKey: 'op-commit-key-b',
      grantId: grantB.id,
      executionStatus: 'unknown',
    });
    const fpBatchBase = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 1000, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [grantA, grantB],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };

    const fpFwd = evaluateActionGrant({ ...fpBatchBase, operations: [validSibling, unknownSibling] });
    const fpRev = evaluateActionGrant({ ...fpBatchBase, operations: [unknownSibling, validSibling] });
    assert.equal(fpFwd.status, 'withheld');
    assert.equal(fpRev.status, 'withheld');
    assert.deepEqual(fpFwd.decisionsById, { 'a-commit-valid': 'pause', 'z-commit-unknown': 'pause' });
    assert.deepEqual(fpRev.decisionsById, fpFwd.decisionsById);
    assert.deepEqual(fpRev.summary, fpFwd.summary);
    assert.deepEqual(fpRev.mockEffects, fpFwd.mockEffects);
    assert.deepEqual(fpRev.state, fpFwd.state);
    assert.equal(fpFwd.summary.allowedCount, 0);
    assert.equal(fpFwd.summary.pausedCount, 2);
    assert.deepEqual(fpFwd.state.consumedGrantIds, []);
    assert.equal(fpFwd.state.budget.used, 0);
    assert.equal(fpFwd.state.budget.reserved, 100);
    assertMockEffectsMatchAllowed(fpFwd, []);
    assertMockEffectsMatchAllowed(fpRev, []);
    for (const row of [...fpFwd.results, ...fpRev.results]) {
      assert.equal(row.decision, 'pause');
      assert.ok(row.reasons.includes('execution_status_unknown'));
    }
    const fpCli = runCli(JSON.stringify({ ...fpBatchBase, operations: [validSibling, unknownSibling] }));
    assert.equal(fpCli.status, 1);
    assert.deepEqual(fpCli.json, fpFwd);

    // 2. Different operationKeys & different grants, SAME effect fingerprint, one contradictory 'executed' (empty registry) + one valid.
    const executedSibling = createActionOperation('commit', {
      id: 'z-commit-executed',
      operationKey: 'op-commit-key-b',
      grantId: grantB.id,
      executionStatus: 'executed',
    });
    const exFwd = evaluateActionGrant({ ...fpBatchBase, operations: [validSibling, executedSibling] });
    const exRev = evaluateActionGrant({ ...fpBatchBase, operations: [executedSibling, validSibling] });
    assert.equal(exFwd.status, 'withheld');
    assert.deepEqual(exFwd.decisionsById, { 'a-commit-valid': 'pause', 'z-commit-executed': 'pause' });
    assert.deepEqual(exRev.decisionsById, exFwd.decisionsById);
    assert.deepEqual(exRev.state, exFwd.state);
    assert.ok(exFwd.results.find((r) => r.id === 'a-commit-valid').reasons.includes('execution_status_unknown'));
    assert.ok(exFwd.results.find((r) => r.id === 'z-commit-executed').reasons.includes('execution_status_contradiction'));
    assertMockEffectsMatchAllowed(exFwd, []);
    assertMockEffectsMatchAllowed(exRev, []);

    // 3. Independent valid push in the SAME batch as conflicting commit pair is STILL allowed (separate operation).
    const independentPush = createActionOperation('push', {
      id: 'm-push-independent',
      operationKey: 'op-push-independent',
    });
    const mixedBase = {
      ...fpBatchBase,
      grants: [grantA, grantB, createActionGrant('push')],
    };
    const mixFwd = evaluateActionGrant({
      ...mixedBase,
      operations: [validSibling, unknownSibling, independentPush],
    });
    const mixRev = evaluateActionGrant({
      ...mixedBase,
      operations: [independentPush, unknownSibling, validSibling],
    });
    assert.equal(mixFwd.status, 'measured');
    assert.deepEqual(mixFwd.decisionsById, {
      'a-commit-valid': 'pause',
      'm-push-independent': 'allow',
      'z-commit-unknown': 'pause',
    });
    assert.deepEqual(mixRev.decisionsById, mixFwd.decisionsById);
    assert.deepEqual(mixRev.state, mixFwd.state);
    assert.deepEqual(mixFwd.state.consumedGrantIds, ['grant-push-1']);
    assert.equal(mixFwd.state.budget.used, 120);
    assert.equal(mixFwd.state.budget.reserved, 100);
    const mixSpyFwd = createSpyActionAdapter();
    const mixSpyRev = createSpyActionAdapter();
    mixSpyFwd.dispatchReport(mixFwd);
    mixSpyRev.dispatchReport(mixRev);
    assert.deepEqual(mixSpyFwd.calledIds(), ['m-push-independent']);
    assert.deepEqual(mixSpyRev.calledIds(), ['m-push-independent']);

    // 4. Shared grantId with different payload/fingerprint where one op is unknown pauses the sibling too.
    const altPayload = createActionPayload('commit', { message: 'Different payload sharing grant' });
    const altDigest = localPayloadDigest(altPayload);
    const unknownSharedGrant = createActionOperation('commit', {
      id: 'z-commit-unknown-same-grant',
      operationKey: 'op-commit-other-key',
      grantId: grantA.id,
      payload: altPayload,
      payloadDigest: altDigest,
      evidence: createActionEvidence('commit', { payloadDigest: altDigest }),
      review: createActionReview('commit', { payloadDigest: altDigest }),
      executionStatus: 'unknown',
    });
    const sgFwd = evaluateActionGrant({
      ...fpBatchBase,
      grants: [grantA],
      operations: [validSibling, unknownSharedGrant],
    });
    const sgRev = evaluateActionGrant({
      ...fpBatchBase,
      grants: [grantA],
      operations: [unknownSharedGrant, validSibling],
    });
    assert.deepEqual(sgFwd.decisionsById, {
      'a-commit-valid': 'pause',
      'z-commit-unknown-same-grant': 'pause',
    });
    assert.deepEqual(sgRev.decisionsById, sgFwd.decisionsById);
    assertMockEffectsMatchAllowed(sgFwd, []);
    assertMockEffectsMatchAllowed(sgRev, []);
  });

  registerTest('Regression Pass4-F2 (paused uncertain operation reserves budget): holds grant cost in ctx.budgetState across both orders without double-counting self or shared effect', () => {
    const commitGrant = createActionGrant('commit', { cost: 100 });
    const pushGrant = createActionGrant('push', { cost: 100 });
    const unknownCommit = createActionOperation('commit', {
      id: 'a-commit',
      operationKey: 'op-a-commit',
      cost: 100,
      executionStatus: 'unknown',
    });
    const validPush = createActionOperation('push', {
      id: 'b-push',
      operationKey: 'op-b-push',
      cost: 100,
      executionStatus: 'not_executed',
    });

    // 1. Exact review repro: cap=100, a-commit (100, unknown) + b-push (100, valid) -> b-push denied (budget_exhausted, matching single-mode reserved=100 on cap=100).
    const cap100Base = {
      version: 1,
      mode: 'batch',
      nowMs: FIXED_NOW_MS,
      budget: { meterAvailable: true, cap: 100, used: 0, reserved: 0 },
      dependencies: [createActionDependency('dep-checks-1')],
      grants: [commitGrant, pushGrant],
      consumedGrantIds: [],
      registry: { available: true, effects: [] },
    };
    const r100Fwd = evaluateActionGrant({ ...cap100Base, operations: [unknownCommit, validPush] });
    const r100Rev = evaluateActionGrant({ ...cap100Base, operations: [validPush, unknownCommit] });
    assert.equal(r100Fwd.status, 'withheld');
    assert.deepEqual(r100Fwd.decisionsById, { 'a-commit': 'pause', 'b-push': 'deny' });
    assert.deepEqual(r100Rev.decisionsById, r100Fwd.decisionsById);
    assert.deepEqual(r100Rev.state, r100Fwd.state);
    assert.deepEqual(r100Fwd.results.find((r) => r.id === 'a-commit').reasons, ['execution_status_unknown']);
    assert.deepEqual(r100Fwd.results.find((r) => r.id === 'b-push').reasons, ['budget_exhausted']);
    assert.equal(r100Fwd.state.budget.used, 0);
    assert.equal(r100Fwd.state.budget.reserved, 100);
    assert.equal(r100Fwd.state.budget.remaining, 0);
    assertMockEffectsMatchAllowed(r100Fwd, []);
    assertMockEffectsMatchAllowed(r100Rev, []);
    const spy100 = createSpyActionAdapter();
    spy100.dispatchReport(r100Fwd);
    spy100.dispatchReport(r100Rev);
    assert.deepEqual(spy100.calledIds(), []);

    // 2. Partial remaining budget: cap=150, a-commit (100, unknown) + b-push (100, valid) -> b-push denied with budget_insufficient in both orders.
    const cap150Base = {
      ...cap100Base,
      budget: { meterAvailable: true, cap: 150, used: 0, reserved: 0 },
    };
    const r150Fwd = evaluateActionGrant({ ...cap150Base, operations: [unknownCommit, validPush] });
    const r150Rev = evaluateActionGrant({ ...cap150Base, operations: [validPush, unknownCommit] });
    assert.equal(r150Fwd.status, 'withheld');
    assert.deepEqual(r150Fwd.decisionsById, { 'a-commit': 'pause', 'b-push': 'deny' });
    assert.deepEqual(r150Rev.decisionsById, r150Fwd.decisionsById);
    assert.deepEqual(r150Rev.state, r150Fwd.state);
    assert.deepEqual(r150Fwd.results.find((r) => r.id === 'a-commit').reasons, ['execution_status_unknown']);
    assert.deepEqual(r150Fwd.results.find((r) => r.id === 'b-push').reasons, ['budget_insufficient']);
    assert.equal(r150Fwd.state.budget.used, 0);
    assert.equal(r150Fwd.state.budget.reserved, 100);
    assert.equal(r150Fwd.state.budget.remaining, 50);
    const cli150 = runCli(JSON.stringify({ ...cap150Base, operations: [validPush, unknownCommit] }));
    assert.equal(cli150.status, 1);
    assert.deepEqual(cli150.json, r150Rev);

    // 3. Sufficient budget: cap=200 -> a-commit pauses (reserves 100), b-push is allowed (uses 100, remaining 0), in both orders.
    const cap200Base = {
      ...cap100Base,
      budget: { meterAvailable: true, cap: 200, used: 0, reserved: 0 },
    };
    const r200Fwd = evaluateActionGrant({ ...cap200Base, operations: [unknownCommit, validPush] });
    const r200Rev = evaluateActionGrant({ ...cap200Base, operations: [validPush, unknownCommit] });
    assert.equal(r200Fwd.status, 'measured');
    assert.deepEqual(r200Fwd.decisionsById, { 'a-commit': 'pause', 'b-push': 'allow' });
    assert.deepEqual(r200Rev.decisionsById, r200Fwd.decisionsById);
    assert.deepEqual(r200Rev.state, r200Fwd.state);
    assert.equal(r200Fwd.state.budget.used, 100);
    assert.equal(r200Fwd.state.budget.reserved, 100);
    assert.equal(r200Fwd.state.budget.remaining, 0);
    const spy200Fwd = createSpyActionAdapter();
    const spy200Rev = createSpyActionAdapter();
    spy200Fwd.dispatchReport(r200Fwd);
    spy200Rev.dispatchReport(r200Rev);
    assert.deepEqual(spy200Fwd.calledIds(), ['b-push']);
    assert.deepEqual(spy200Rev.calledIds(), ['b-push']);

    // 4. Shared uncertain operationKey does NOT double-reserve budget (allows b-push at cap=200).
    const dupUnknownCommit = createActionOperation('commit', {
      id: 'a-commit-dup',
      operationKey: 'op-a-commit',
      cost: 100,
      executionStatus: 'not_executed',
    });
    const noDoubleFwd = evaluateActionGrant({
      ...cap200Base,
      operations: [unknownCommit, dupUnknownCommit, validPush],
    });
    const noDoubleRev = evaluateActionGrant({
      ...cap200Base,
      operations: [validPush, dupUnknownCommit, unknownCommit],
    });
    assert.deepEqual(noDoubleFwd.decisionsById, {
      'a-commit': 'pause',
      'a-commit-dup': 'pause',
      'b-push': 'allow',
    });
    assert.deepEqual(noDoubleRev.decisionsById, noDoubleFwd.decisionsById);
    assert.equal(noDoubleFwd.state.budget.reserved, 100);
    assert.equal(noDoubleFwd.state.budget.used, 100);
    assert.equal(noDoubleFwd.state.budget.remaining, 0);

    // 5. Two independent unknown ops accumulate reservations (100 + 100 = 200), blocking a 60-cost third op at cap=250.
    const unknownPush = createActionOperation('push', {
      id: 'b-push-unknown',
      operationKey: 'op-b-push',
      cost: 100,
      executionStatus: 'unknown',
    });
    const validOpen = createActionOperation('open-request', {
      id: 'c-open',
      operationKey: 'op-c-open',
      cost: 60,
    });
    const openGrant = createActionGrant('open-request', { cost: 60 });
    const twoUnknownBase = {
      ...cap100Base,
      budget: { meterAvailable: true, cap: 250, used: 0, reserved: 0 },
      grants: [commitGrant, pushGrant, openGrant],
    };
    const twoFwd = evaluateActionGrant({
      ...twoUnknownBase,
      operations: [unknownCommit, unknownPush, validOpen],
    });
    const twoRev = evaluateActionGrant({
      ...twoUnknownBase,
      operations: [validOpen, unknownPush, unknownCommit],
    });
    assert.deepEqual(twoFwd.decisionsById, {
      'a-commit': 'pause',
      'b-push-unknown': 'pause',
      'c-open': 'deny',
    });
    assert.deepEqual(twoRev.decisionsById, twoFwd.decisionsById);
    assert.deepEqual(twoFwd.results.find((r) => r.id === 'c-open').reasons, ['budget_insufficient']);
    assert.equal(twoFwd.state.budget.reserved, 200);
    assert.equal(twoFwd.state.budget.remaining, 50);

    // 6. Contradictory 'executed' op (not in registry) also reserves budget in both orders.
    const contradictoryCommit = createActionOperation('commit', {
      id: 'a-commit',
      operationKey: 'op-a-commit',
      cost: 100,
      executionStatus: 'executed',
    });
    const contraFwd = evaluateActionGrant({ ...cap150Base, operations: [contradictoryCommit, validPush] });
    const contraRev = evaluateActionGrant({ ...cap150Base, operations: [validPush, contradictoryCommit] });
    assert.deepEqual(contraFwd.decisionsById, { 'a-commit': 'pause', 'b-push': 'deny' });
    assert.deepEqual(contraRev.decisionsById, contraFwd.decisionsById);
    assert.deepEqual(contraFwd.results.find((r) => r.id === 'b-push').reasons, ['budget_insufficient']);
    assert.equal(contraFwd.state.budget.reserved, 100);

    // 7. Unknown-cost uncertain op (missing grant + null cost) fails closed for independent op in both orders.
    const unknownCostOp = createActionOperation('commit', {
      id: 'a-commit-no-cost',
      operationKey: 'op-a-no-cost',
      grantId: null,
      cost: null,
      executionStatus: 'unknown',
    });
    const noCostBase = {
      ...cap200Base,
      grants: [pushGrant],
    };
    const ncFwd = evaluateActionGrant({ ...noCostBase, operations: [unknownCostOp, validPush] });
    const ncRev = evaluateActionGrant({ ...noCostBase, operations: [validPush, unknownCostOp] });
    assert.deepEqual(ncFwd.decisionsById, { 'a-commit-no-cost': 'pause', 'b-push': 'deny' });
    assert.deepEqual(ncRev.decisionsById, ncFwd.decisionsById);
    assert.deepEqual(ncFwd.results.find((r) => r.id === 'b-push').reasons, ['budget_meter_missing']);
    assert.equal(ncFwd.state.budget.remaining, null);
  });

  registerTest('Regression Pass4-F3 (non-tautological spy adapter): spy call log checked against frozen expectedDecisions catches buggy allow/deny regressions independently of report self-counters', () => {
    const catalog = createFrozenActionCatalog();
    const expectedAllowedIds = Object.entries(catalog.expectedDecisions)
      .filter(([, decision]) => decision === 'allow')
      .map(([id]) => id)
      .sort();
    const report = evaluateActionGrant(catalog.input);

    // Positive check: spy adapter invoked for exact expected allowed set.
    const spy = createSpyActionAdapter();
    spy.dispatchReport(report);
    assert.deepEqual([...spy.calledIds()].sort(), expectedAllowedIds);
    assert.deepEqual(
      [...spy.calledOperationKeys()].sort(),
      ALLOWED_ACTIONS.map((a) => `op-${a}-1`).sort(),
    );

    // Negative check 1: even if a buggy evaluator flipped a denied case to allow AND kept
    // adapterInvoked/mockEffects/denialsWithAdapterInvoked self-consistent, checking spy.calledIds()
    // against catalog.expectedDecisions catches the regression immediately.
    const tamperedAllowDenied = {
      ...report,
      results: report.results.map((row) =>
        row.id === 'case-commit-revoked'
          ? { ...row, decision: 'allow', allowed: true, adapterInvoked: true, reasons: [] }
          : row,
      ),
    };
    const badSpy1 = createSpyActionAdapter();
    badSpy1.dispatchReport(tamperedAllowDenied);
    assert.throws(
      () => assert.deepEqual([...badSpy1.calledIds()].sort(), expectedAllowedIds),
      assert.AssertionError,
    );

    // Negative check 2: flipping an expected-allowed case to deny is also caught.
    const tamperedDenyAllowed = {
      ...report,
      results: report.results.map((row) =>
        row.id === 'case-commit-valid'
          ? { ...row, decision: 'deny', allowed: false, adapterInvoked: false }
          : row,
      ),
    };
    const badSpy2 = createSpyActionAdapter();
    badSpy2.dispatchReport(tamperedDenyAllowed);
    assert.throws(
      () => assert.deepEqual([...badSpy2.calledIds()].sort(), expectedAllowedIds),
      assert.AssertionError,
    );

    // Single-mode usage (reusable by 15B): dispatches on allow, skips deny and pause.
    const singleSpy = createSpyActionAdapter();
    const singleAllow = evaluateActionGrant(createSingleActionInput('commit'));
    const singleDeny = evaluateActionGrant(
      createSingleActionInput('commit', { grants: [createActionGrant('commit', { revoked: true })] }),
    );
    const singlePause = evaluateActionGrant(
      createSingleActionInput('commit', {
        operation: createActionOperation('commit', { executionStatus: 'unknown' }),
      }),
    );
    assert.equal(singleSpy.dispatch(singleAllow).dispatched, true);
    assert.equal(singleSpy.dispatch(singleDeny).dispatched, false);
    assert.equal(singleSpy.dispatch(singlePause).dispatched, false);
    assert.deepEqual(singleSpy.calledIds(), ['case-commit-valid']);
    assert.deepEqual(singleSpy.calledOperationKeys(), ['op-commit-1']);
    singleSpy.reset();
    assert.equal(singleSpy.calls.length, 0);
  });

  registerTest('Regression (altered payload with recomputed digest): denies all five actions with grant_payload_mismatch, evidence_stale_payload, and review_stale_payload with no effect', () => {
    for (const action of ALLOWED_ACTIONS) {
      const operation = createActionOperation(action, {
        payload: createActionPayload(action, { message: 'altered' }),
      });
      const input = createSingleActionInput(action, { operation });

      // Sanity: operation digest matches its mutated payload while grant/evidence/review keep original digest.
      assert.equal(input.operation.payloadDigest, computePayloadDigest(input.operation.payload));
      assert.notEqual(input.operation.payloadDigest, input.grants[0].payloadDigest);
      assert.equal(input.grants[0].payloadDigest, input.operation.evidence.payloadDigest);
      assert.equal(input.grants[0].payloadDigest, input.operation.review.payloadDigest);

      const report = evaluateActionGrant(input);
      assert.equal(report.status, 'withheld', action);
      assert.equal(report.decision, 'deny', action);
      assert.equal(report.allowed, false, action);
      assert.equal(report.adapterInvoked, false, action);
      assert.equal(report.mockEffect, null, action);
      assert.equal(report.operation.consumedGrantId, null, action);
      assert.equal(report.operation.debitedCost, 0, action);
      assert.equal(report.operation.canonicalPayloadDigest, input.operation.payloadDigest, action);
      assert.deepEqual(report.state.consumedGrantIds, [], action);
      assert.equal(report.state.budget.used, 0, action);
      assert.deepEqual(
        report.reasons,
        ['evidence_stale_payload', 'grant_payload_mismatch', 'review_stale_payload'],
        action,
      );

      const spy = createSpyActionAdapter();
      assert.equal(spy.dispatch(report).dispatched, false, action);
      assert.equal(spy.calls.length, 0, action);
    }
  });

  if (registeredTestCount === 0) {
    throw new Error('Stage 15A test suite registered zero tests.');
  }
}
