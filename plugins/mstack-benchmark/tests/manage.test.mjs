import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { freeze, loadRequestCases } from '../skills/mstack-benchmark/scripts/schedule.mjs';
import {
  BlockedError,
  ConflictError,
  read,
  unlockProject,
  update
} from '../skills/mstack-benchmark/scripts/history.mjs';

const HERE = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
const SKILL_DIR = fs.realpathSync(path.resolve(HERE, '../skills/mstack-benchmark'));
const MANAGE_SCRIPT = path.join(SKILL_DIR, 'scripts', 'manage.mjs');
const HISTORY_MODULE_URL = pathToFileURL(path.join(SKILL_DIR, 'scripts', 'history.mjs')).href;
const SCHEDULE_MODULE_URL = pathToFileURL(path.join(SKILL_DIR, 'scripts', 'schedule.mjs')).href;

const QUICK_IDS = [
  '01-boundary-conditions',
  '02-data-consistency',
  '03-async-ordering',
  '04-api-compatibility',
  '05-clean-control'
];

function createTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function makeQuickRequest(project) {
  const cases = QUICK_IDS.map((id) => ({ origin: 'builtin', id }));
  const difficultyLabels = {};
  for (const c of cases) {
    difficultyLabels[c.id] = 'medium';
  }
  return {
    schemaVersion: 1,
    project,
    preset: 'Quick',
    explicitFull: false,
    source: 'replay',
    factor: 'model',
    configurations: [
      {
        id: 'cfg-a',
        label: 'A',
        roster: [
          { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-1', effort: 'medium' }
        ]
      },
      {
        id: 'cfg-b',
        label: 'B',
        roster: [
          { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-b-2', effort: 'medium' }
        ]
      }
    ],
    cases,
    environment: 'linux-node26',
    executionLayout: 'sequential',
    budget: { maxCalls: 10, maxElapsedMs: 60000, maxTokens: null, maxCost: null },
    difficultyLabels,
    holdoutDigests: [],
    tuningDigests: [],
    evidenceRequirements: {
      requireTokens: false,
      requireCost: false,
      requireElapsedMs: true,
      requireConfinement: false,
      minCleanControls: 1,
      minDefectiveCases: 1
    },
    skillVersions: { 'mstack-benchmark': '1.1.0' }
  };
}

function makeRun(project, { id, createdAt, finished }) {
  const req = makeQuickRequest(project);
  const cases = loadRequestCases(req);
  const frozen = structuredClone(freeze(req, cases));
  frozen.id = id;
  frozen.createdAt = createdAt;
  if (finished) {
    for (const attempt of frozen.attempts) {
      attempt.state = 'complete';
      attempt.startedAt = createdAt;
      attempt.finishedAt = createdAt;
    }
  }
  return frozen;
}

function runManage(args, homeDir) {
  return spawnSync(process.execPath, [MANAGE_SCRIPT, ...args], {
    cwd: SKILL_DIR,
    env: { ...process.env, HOME: homeDir },
    encoding: 'utf8'
  });
}

function spawnManageAsync(args, homeDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MANAGE_SCRIPT, ...args], {
      cwd: SKILL_DIR,
      env: { ...process.env, HOME: homeDir },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.once('error', reject);
    child.once('exit', (code) => resolve({ status: code, stdout, stderr }));
  });
}

function waitForLine(child, prefix) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      for (const line of buf.split('\n')) {
        if (line.startsWith(prefix)) {
          child.stdout.off('data', onData);
          resolve(line);
          return;
        }
      }
    };
    child.stdout.on('data', onData);
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      reject(new Error(`Child exited early (code=${code}, signal=${signal})`));
    });
  });
}

function waitForExit(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

test('Inspect, export and remove scoped results', async () => {
  const tmpHome = createTempDir('mstack-manage-home-');

  try {
    // 1. Seed two independent projects: proj-a (2 finished + 1 unfinished) and proj-b (1 finished).
    const runA1 = makeRun('proj-a', {
      id: 'run-a-01',
      createdAt: '2026-12-13T10:00:00.000Z',
      finished: true
    });
    const runA2 = makeRun('proj-a', {
      id: 'run-a-02',
      createdAt: '2026-12-13T11:00:00.000Z',
      finished: true
    });
    const runA3 = makeRun('proj-a', {
      id: 'run-a-03-active',
      createdAt: '2026-12-13T12:00:00.000Z',
      finished: false
    });
    const runB1 = makeRun('proj-b', {
      id: 'run-b-01',
      createdAt: '2026-12-13T10:30:00.000Z',
      finished: true
    });

    update('proj-a', 0, (p) => ({ ...p, runs: [runA1, runA2, runA3] }), { homeDir: tmpHome });
    update('proj-b', 0, (p) => ({ ...p, runs: [runB1] }), { homeDir: tmpHome });

    // Also place an unreadable/newer-version third project to verify manage never reads other projects.
    const projV2Dir = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-v2');
    fs.mkdirSync(projV2Dir, { recursive: true });
    const projV2File = path.join(projV2Dir, 'project.json');
    const projV2Bytes = Buffer.from(
      JSON.stringify({ schemaVersion: 2, project: 'proj-v2', revision: 1, runs: [] })
    );
    fs.writeFileSync(projV2File, projV2Bytes);

    const projBSnapPath = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-b', 'project.json');
    const projBBytesBefore = fs.readFileSync(projBSnapPath);

    // 2. Inspect list & show on proj-a: prints IDs, dates, revision, status.
    const list1 = runManage(['proj-a', 'list'], tmpHome);
    assert.equal(list1.status, 0, list1.stderr);
    const list1Json = JSON.parse(list1.stdout);
    assert.equal(list1Json.project, 'proj-a');
    assert.equal(list1Json.revision, 1);
    assert.deepEqual(
      list1Json.runs.map((r) => ({ id: r.id, createdAt: r.createdAt, status: r.status, finished: r.finished })),
      [
        { id: 'run-a-01', createdAt: '2026-12-13T10:00:00.000Z', status: 'complete', finished: true },
        { id: 'run-a-02', createdAt: '2026-12-13T11:00:00.000Z', status: 'complete', finished: true },
        { id: 'run-a-03-active', createdAt: '2026-12-13T12:00:00.000Z', status: 'queued', finished: false }
      ]
    );

    const show1 = runManage(['proj-a', 'show', 'run-a-01'], tmpHome);
    assert.equal(show1.status, 0, show1.stderr);
    const show1Json = JSON.parse(show1.stdout);
    assert.equal(show1Json.revision, 1);
    assert.equal(show1Json.status, 'complete');
    assert.equal(show1Json.run.id, 'run-a-01');

    // 3. Export proj-a independently as versioned Project JSON.
    const exported = runManage(['proj-a', 'export'], tmpHome);
    assert.equal(exported.status, 0, exported.stderr);
    const exportedProject = JSON.parse(exported.stdout);
    assert.equal(exportedProject.schemaVersion, 1);
    assert.equal(exportedProject.project, 'proj-a');
    assert.equal(exportedProject.revision, 1);
    assert.deepEqual(
      exportedProject.runs.map((r) => r.id),
      ['run-a-01', 'run-a-02', 'run-a-03-active']
    );

    // 4. Delete preview without CONFIRM does not mutate; declined/mismatched CONFIRM or stale revision does not mutate.
    const projASnapPath = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-a', 'project.json');
    const projABytesRev1 = fs.readFileSync(projASnapPath);

    const delPreview = runManage(['proj-a', 'delete', 'run-a-01', '1'], tmpHome);
    assert.equal(delPreview.status, 0, delPreview.stderr);
    const delPreviewJson = JSON.parse(delPreview.stdout);
    assert.equal(delPreviewJson.preview, true);
    assert.equal(delPreviewJson.revision, 1);
    assert.deepEqual(delPreviewJson.affectedIds, ['run-a-01']);
    assert.equal(delPreviewJson.confirm, 'run-a-01');
    assert.deepEqual(fs.readFileSync(projASnapPath), projABytesRev1);

    // Declined / mismatched confirmation -> exit 2, unchanged bytes.
    assert.equal(runManage(['proj-a', 'delete', 'run-a-01', '1', 'wrong-id'], tmpHome).status, 2);
    // Stale revision -> exit 2, unchanged bytes.
    assert.equal(runManage(['proj-a', 'delete', 'run-a-01', '0', 'run-a-01'], tmpHome).status, 2);
    // Missing run ID -> exit 2, unchanged bytes.
    assert.equal(runManage(['proj-a', 'delete', 'run-missing', '1', 'run-missing'], tmpHome).status, 2);
    assert.deepEqual(fs.readFileSync(projASnapPath), projABytesRev1);

    // Unknown schemaVersion on proj-v2 -> exit 2, unchanged bytes.
    assert.equal(runManage(['proj-v2', 'list'], tmpHome).status, 2);
    assert.equal(runManage(['proj-v2', 'delete', 'run-x', '1', 'run-x'], tmpHome).status, 2);
    assert.deepEqual(fs.readFileSync(projV2File), projV2Bytes);

    // 5. Confirmed delete removes only run-a-01 from proj-a; proj-b bytes stay identical.
    const delExec = runManage(['proj-a', 'delete', 'run-a-01', '1', 'run-a-01'], tmpHome);
    assert.equal(delExec.status, 0, delExec.stderr);
    const delExecJson = JSON.parse(delExec.stdout);
    assert.equal(delExecJson.revision, 2);
    assert.deepEqual(delExecJson.removedIds, ['run-a-01']);

    const afterDelRead = read('proj-a', { homeDir: tmpHome });
    assert.equal(afterDelRead.revision, 2);
    assert.deepEqual(
      afterDelRead.runs.map((r) => r.id),
      ['run-a-02', 'run-a-03-active']
    );
    const listAfterDel = JSON.parse(runManage(['proj-a', 'list'], tmpHome).stdout);
    assert.deepEqual(
      listAfterDel.runs.map((r) => r.id),
      ['run-a-02', 'run-a-03-active']
    );
    assert.equal(runManage(['proj-a', 'show', 'run-a-01'], tmpHome).status, 2);
    assert.deepEqual(fs.readFileSync(projBSnapPath), projBBytesBefore);

    // 6. Prune with negative count fails; prune with KEEP=0 removes all finished runs and preserves unfinished runs.
    assert.equal(runManage(['proj-a', 'prune', '-1', '2'], tmpHome).status, 2);

    // Add two more finished runs with same timestamp to verify tie-breaking by ID too.
    const runA4 = makeRun('proj-a', {
      id: 'run-a-04-alpha',
      createdAt: '2026-12-13T11:30:00.000Z',
      finished: true
    });
    const runA5 = makeRun('proj-a', {
      id: 'run-a-05-beta',
      createdAt: '2026-12-13T11:30:00.000Z',
      finished: true
    });
    update('proj-a', 2, (p) => ({ ...p, runs: [...p.runs, runA4, runA5] }), { homeDir: tmpHome });

    // Preview prune keep=1 keeps newest finished (run-a-05-beta by tie-break ID) and protects run-a-03-active.
    const pruneKeep1Prev = JSON.parse(runManage(['proj-a', 'prune', '1', '3'], tmpHome).stdout);
    assert.equal(pruneKeep1Prev.preview, true);
    assert.deepEqual(pruneKeep1Prev.affectedIds, ['run-a-02', 'run-a-04-alpha']);
    assert.deepEqual(pruneKeep1Prev.protectedUnfinishedIds, ['run-a-03-active']);

    // Preview prune keep=0 targets all three finished runs sorted by ID and protects unfinished run-a-03-active.
    const pruneZeroPrev = JSON.parse(runManage(['proj-a', 'prune', '0', '3'], tmpHome).stdout);
    assert.deepEqual(pruneZeroPrev.affectedIds, ['run-a-02', 'run-a-04-alpha', 'run-a-05-beta']);
    assert.equal(pruneZeroPrev.confirm, 'run-a-02,run-a-04-alpha,run-a-05-beta');

    // Mismatched confirm for prune keep=0 rejected without mutation.
    assert.equal(runManage(['proj-a', 'prune', '0', '3', 'run-a-02'], tmpHome).status, 2);
    assert.equal(read('proj-a', { homeDir: tmpHome }).revision, 3);

    // Confirmed prune keep=0 removes all finished runs and keeps unfinished run-a-03-active.
    const pruneZeroExec = runManage(
      ['proj-a', 'prune', '0', '3', 'run-a-02,run-a-04-alpha,run-a-05-beta'],
      tmpHome
    );
    assert.equal(pruneZeroExec.status, 0, pruneZeroExec.stderr);
    const afterPrune = read('proj-a', { homeDir: tmpHome });
    assert.equal(afterPrune.revision, 4);
    assert.deepEqual(
      afterPrune.runs.map((r) => r.id),
      ['run-a-03-active']
    );
    assert.deepEqual(fs.readFileSync(projBSnapPath), projBBytesBefore);

    // 7. Lock recovery tests: live, unknown, mismatched, changed, uncertain-identity, stranded guard,
    // concurrent unlocks, and approved abandoned unlock.
    const projADir = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-a');
    const projALockPath = path.join(projADir, '.lock.json');
    const projAGuardPath = path.join(projADir, '.lock.guard');
    const snapBytesRev4 = fs.readFileSync(projASnapPath);

    // 7a. Unknown lock when unlocked -> exit 2.
    assert.equal(runManage(['proj-a', 'unlock', 'lock-nonexistent', '4', 'lock-nonexistent'], tmpHome).status, 2);

    // 7b. Live lock cannot be cleared.
    const pauseScript = `
      import { update } from ${JSON.stringify(HISTORY_MODULE_URL)};
      import { freeze, loadRequestCases } from ${JSON.stringify(SCHEDULE_MODULE_URL)};
      const req = ${JSON.stringify(makeQuickRequest('proj-a'))};
      const nextRun = freeze(req, loadRequestCases(req));
      update('proj-a', 4, (p) => ({ ...p, runs: [...p.runs, nextRun] }), {
        homeDir: ${JSON.stringify(tmpHome)},
        beforePublish: ({ lockId }) => {
          process.stdout.write('LOCKED:' + lockId + '\\n');
          const buf = new Int32Array(new SharedArrayBuffer(4));
          Atomics.wait(buf, 0, 0);
        }
      });
    `;
    const liveChild = spawn(process.execPath, ['--input-type=module', '-e', pauseScript], {
      cwd: SKILL_DIR,
      env: { ...process.env, HOME: tmpHome },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const lockedLine = await waitForLine(liveChild, 'LOCKED:');
    const liveLockId = lockedLine.trim().split(':')[1];

    // Live lock cannot be cleared even with matching lockId and revision.
    const unlockLive = runManage(['proj-a', 'unlock', liveLockId, '4', liveLockId], tmpHome);
    assert.equal(unlockLive.status, 2);
    assert.ok(fs.existsSync(projALockPath), 'Live lock must remain intact');

    // Kill the paused writer to produce a genuine abandoned lock.
    liveChild.kill('SIGKILL');
    await waitForExit(liveChild);

    // Mismatched lockId, wrong confirm, or stale revision cannot clear the abandoned lock.
    assert.equal(runManage(['proj-a', 'unlock', 'lock-wrong', '4', 'lock-wrong'], tmpHome).status, 2);
    assert.equal(runManage(['proj-a', 'unlock', liveLockId, '4', 'different-confirm'], tmpHome).status, 2);
    assert.equal(runManage(['proj-a', 'unlock', liveLockId, '3', liveLockId], tmpHome).status, 2);
    assert.ok(fs.existsSync(projALockPath));

    // Uncertain owner identity (missing identity, foreign host, foreign platform, or Linux missing namespace/start) blocks recovery (exit 1).
    const savedAbandonedLockBytes = fs.readFileSync(projALockPath);
    const lockObj = JSON.parse(savedAbandonedLockBytes.toString('utf8'));
    if (process.platform === 'linux') {
      const pidOnlyLock = {
        ...lockObj,
        owner: {
          platform: lockObj.owner.platform,
          hostFingerprint: lockObj.owner.hostFingerprint,
          pid: lockObj.owner.pid,
          pidNamespace: null,
          bootId: null,
          startTimeTicks: null
        }
      };
      fs.writeFileSync(projALockPath, `${JSON.stringify(pidOnlyLock, null, 2)}\n`);
      const unlockUncertain = runManage(['proj-a', 'unlock', liveLockId, '4', liveLockId], tmpHome);
      assert.equal(unlockUncertain.status, 1);
      assert.ok(fs.existsSync(projALockPath), 'Linux PID-only lock must not be cleared');
    }

    const missingHostLock = {
      ...lockObj,
      owner: { ...lockObj.owner, hostFingerprint: null }
    };
    fs.writeFileSync(projALockPath, `${JSON.stringify(missingHostLock, null, 2)}\n`);
    assert.equal(runManage(['proj-a', 'unlock', liveLockId, '4', liveLockId], tmpHome).status, 1);
    assert.ok(fs.existsSync(projALockPath), 'Missing hostFingerprint lock must not be cleared');

    const foreignHostLock = {
      ...lockObj,
      owner: { ...lockObj.owner, hostFingerprint: 'f'.repeat(64) }
    };
    fs.writeFileSync(projALockPath, `${JSON.stringify(foreignHostLock, null, 2)}\n`);
    assert.equal(runManage(['proj-a', 'unlock', liveLockId, '4', liveLockId], tmpHome).status, 1);
    assert.ok(fs.existsSync(projALockPath), 'Cross-host lock must not be cleared');

    const foreignPlatformLock = {
      ...lockObj,
      owner: { ...lockObj.owner, platform: 'other-os' }
    };
    fs.writeFileSync(projALockPath, `${JSON.stringify(foreignPlatformLock, null, 2)}\n`);
    assert.equal(runManage(['proj-a', 'unlock', liveLockId, '4', liveLockId], tmpHome).status, 1);
    assert.ok(fs.existsSync(projALockPath), 'Cross-platform lock must not be cleared');

    // Restore authentic abandoned lock.
    fs.writeFileSync(projALockPath, savedAbandonedLockBytes);

    // Stranded guard is an explicit conflict and never auto-cleared.
    fs.writeFileSync(
      projAGuardPath,
      `${JSON.stringify({ schemaVersion: 1, guardId: 'guard-stranded', createdAt: new Date().toISOString(), owner: lockObj.owner })}\n`
    );
    const unlockWithStrandedGuard = runManage(['proj-a', 'unlock', liveLockId, '4', liveLockId], tmpHome);
    assert.equal(unlockWithStrandedGuard.status, 2);
    assert.ok(fs.existsSync(projAGuardPath), 'Stranded guard must never be auto-cleared');
    assert.ok(fs.existsSync(projALockPath), 'Main lock must remain when guard is stranded');
    fs.unlinkSync(projAGuardPath);

    // Two concurrent unlocks on the same abandoned lock: at most one succeeds.
    const [u1, u2] = await Promise.all([
      spawnManageAsync(['proj-a', 'unlock', liveLockId, '4', liveLockId], tmpHome),
      spawnManageAsync(['proj-a', 'unlock', liveLockId, '4', liveLockId], tmpHome)
    ]);
    const successes = [u1, u2].filter((r) => r.status === 0);
    const failures = [u1, u2].filter((r) => r.status === 2);
    assert.equal(successes.length, 1, 'Exactly one concurrent unlock may succeed');
    assert.equal(failures.length, 1, 'Second concurrent unlock must fail');
    assert.equal(fs.existsSync(projALockPath), false);
    assert.deepEqual(fs.readFileSync(projASnapPath), snapBytesRev4, 'Unlock must leave snapshot bytes untouched');

    // Prove a racing unlock cannot clear a successor lock even if the successor is later abandoned.
    const successorChild = spawn(process.execPath, ['--input-type=module', '-e', pauseScript], {
      cwd: SKILL_DIR,
      env: { ...process.env, HOME: tmpHome },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const succLine = await waitForLine(successorChild, 'LOCKED:');
    const successorLockId = succLine.trim().split(':')[1];
    successorChild.kill('SIGKILL');
    await waitForExit(successorChild);

    // Recreate lock L_old, let a racing unlock pause beforeGuard while L_old is cleared and replaced by successorLockId.
    const successorBytes = fs.readFileSync(projALockPath);
    fs.writeFileSync(projALockPath, savedAbandonedLockBytes);
    assert.throws(
      () =>
        unlockProject('proj-a', liveLockId, 4, liveLockId, {
          homeDir: tmpHome,
          beforeGuard: () => {
            unlockProject('proj-a', liveLockId, 4, liveLockId, { homeDir: tmpHome });
            fs.writeFileSync(projALockPath, successorBytes);
          }
        }),
      (err) => err instanceof ConflictError && err.lockId === successorLockId
    );
    assert.ok(fs.existsSync(projALockPath), 'Successor lock must not be cleared by stale unlock');
    assert.equal(JSON.parse(fs.readFileSync(projALockPath, 'utf8')).lockId, successorLockId);

    // Clear the approved successor abandoned lock and verify reopen + write works cleanly.
    const clearSucc = runManage(['proj-a', 'unlock', successorLockId, '4', successorLockId], tmpHome);
    assert.equal(clearSucc.status, 0, clearSucc.stderr);
    assert.deepEqual(fs.readFileSync(projASnapPath), snapBytesRev4);

    const reopened = read('proj-a', { homeDir: tmpHome });
    assert.equal(reopened.revision, 4);
    const runAfterUnlock = makeRun('proj-a', {
      id: 'run-a-06-reopened',
      createdAt: '2026-12-13T13:00:00.000Z',
      finished: true
    });
    const rev5 = update('proj-a', 4, (p) => ({ ...p, runs: [...p.runs, runAfterUnlock] }), {
      homeDir: tmpHome
    });
    assert.equal(rev5.revision, 5);
    assert.deepEqual(fs.readFileSync(projBSnapPath), projBBytesBefore);

    // 8. Regression (Claude 3): Rejected delete/prune on non-existent project exits 2 and creates zero folders.
    const ghostHome = createTempDir('mstack-manage-ghost-');
    try {
      assert.equal(runManage(['ghost', 'delete', 'run-x', '0', 'run-x'], ghostHome).status, 2);
      assert.equal(fs.existsSync(path.join(ghostHome, '.mstack')), false);
      assert.equal(runManage(['ghost', 'prune', '0', '0', ''], ghostHome).status, 2);
      assert.equal(fs.existsSync(path.join(ghostHome, '.mstack')), false);
    } finally {
      fs.rmSync(ghostHome, { recursive: true, force: true });
    }

    // 9. Regression (Codex C): Export preserves __proto__ and constructor keys in skillVersions.
    const protoSkills = {};
    Object.defineProperty(protoSkills, '__proto__', {
      value: '7.7.7',
      enumerable: true,
      writable: true,
      configurable: true
    });
    Object.defineProperty(protoSkills, 'mstack-benchmark', {
      value: '1.1.0',
      enumerable: true,
      writable: true,
      configurable: true
    });
    const protoReq = { ...makeQuickRequest('proj-proto-export'), skillVersions: protoSkills };
    const protoRun = freeze(protoReq, loadRequestCases(protoReq));
    update('proj-proto-export', 0, (p) => ({ ...p, runs: [protoRun] }), { homeDir: tmpHome });
    const protoExport = runManage(['proj-proto-export', 'export'], tmpHome);
    assert.equal(protoExport.status, 0, protoExport.stderr);
    const exportedProto = JSON.parse(protoExport.stdout);
    assert.equal(Object.hasOwn(exportedProto.runs[0].settings.skillVersions, '__proto__'), true);
    assert.equal(
      Object.getOwnPropertyDescriptor(exportedProto.runs[0].settings.skillVersions, '__proto__')?.value,
      '7.7.7'
    );
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Empty or corrupted lock is reported by list and never auto-removed', () => {
  const tmpHome = createTempDir('mstack-manage-empty-lock-');
  try {
    const run1 = makeRun('proj-corrupt', {
      id: 'run-c-01',
      createdAt: '2026-12-13T10:00:00.000Z',
      finished: true
    });
    update('proj-corrupt', 0, (p) => ({ ...p, runs: [run1] }), { homeDir: tmpHome });

    const projDir = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-corrupt');
    const lockPath = path.join(projDir, '.lock.json');
    const guardPath = path.join(projDir, '.lock.guard');
    const snapPath = path.join(projDir, 'project.json');
    const snapBytes = fs.readFileSync(snapPath);

    // Create an empty .lock.json (simulating a kill between O_EXCL open and write).
    fs.writeFileSync(lockPath, '');

    const listRes = runManage(['proj-corrupt', 'list'], tmpHome);
    assert.equal(listRes.status, 0, listRes.stderr);
    const listOut = JSON.parse(listRes.stdout);
    assert.equal(listOut.revision, 1);
    assert.equal(listOut.runs.length, 1);
    assert.equal(listOut.lock.state, 'unreadable');
    assert.equal(listOut.lock.lockId, null);
    assert.equal(listOut.lock.ownerStatus, 'uncertain');
    assert.match(listOut.lock.recovery, /export/);
    assert.match(listOut.lock.recovery, /\.lock\.json/);
    assert.ok(!listOut.lock.recovery.includes(tmpHome));

    // Export still works while lock is empty/unreadable.
    const exportRes = runManage(['proj-corrupt', 'export'], tmpHome);
    assert.equal(exportRes.status, 0, exportRes.stderr);
    assert.equal(JSON.parse(exportRes.stdout).revision, 1);

    // Unlock refuses to auto-remove unreadable lock and prints manual recovery instructions.
    const unlockRes = runManage(['proj-corrupt', 'unlock', 'unknown', '1', 'unknown'], tmpHome);
    assert.equal(unlockRes.status, 2);
    assert.match(unlockRes.stderr, /\.lock\.json/);
    assert.equal(fs.existsSync(lockPath), true);
    assert.deepEqual(fs.readFileSync(snapPath), snapBytes);

    // Both stranded guard and unreadable lock are reported without auto-removal.
    fs.writeFileSync(guardPath, '');
    const bothRes = runManage(['proj-corrupt', 'list'], tmpHome);
    assert.equal(bothRes.status, 0, bothRes.stderr);
    const bothOut = JSON.parse(bothRes.stdout);
    assert.equal(bothOut.lock.state, 'guard_stranded_and_lock_unreadable');
    assert.match(bothOut.lock.recovery, /\.lock\.guard/);
    assert.match(bothOut.lock.recovery, /\.lock\.json/);
    assert.equal(fs.existsSync(guardPath), true);
    assert.equal(fs.existsSync(lockPath), true);

    // Symlinked lock still fails closed with exit 2 (no relaxing link checks).
    fs.unlinkSync(guardPath);
    fs.unlinkSync(lockPath);
    const outsideTarget = path.join(tmpHome, 'outside-lock.json');
    fs.writeFileSync(outsideTarget, '');
    fs.symlinkSync(outsideTarget, lockPath);
    const symlinkList = runManage(['proj-corrupt', 'list'], tmpHome);
    assert.equal(symlinkList.status, 2);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('manage.mjs delete and prune emit published summary on stdout when post-publish lock cleanup fails', () => {
  const tmpHome = createTempDir('mstack-manage-cleanup-home-');
  const tmpWork = createTempDir('mstack-manage-cleanup-work-');
  try {
    const run1 = makeRun('proj-post', {
      id: 'run-p-01',
      createdAt: '2026-12-13T10:00:00.000Z',
      finished: true
    });
    const run2 = makeRun('proj-post', {
      id: 'run-p-02',
      createdAt: '2026-12-13T11:00:00.000Z',
      finished: true
    });
    update('proj-post', 0, (p) => ({ ...p, runs: [run1, run2] }), { homeDir: tmpHome });

    const projDir = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-post');
    const lockPath = path.join(projDir, '.lock.json');
    const guardPath = path.join(projDir, '.lock.guard');
    const snapPath = path.join(projDir, 'project.json');

    const preloadPath = path.join(tmpWork, 'strand-guard-manage.mjs');
    fs.writeFileSync(
      preloadPath,
      [
        "import fs from 'node:fs';",
        `const guardPath = ${JSON.stringify(guardPath)};`,
        `const snapPath = ${JSON.stringify(snapPath)};`,
        'const origRename = fs.renameSync;',
        'fs.renameSync = function patchedRenameSync(oldPath, newPath) {',
        '  origRename.call(this, oldPath, newPath);',
        '  if (String(newPath) === snapPath) {',
        '    fs.writeFileSync(guardPath, "{\\"guardId\\":\\"stranded\\"}\\n");',
        '  }',
        '};',
        ''
      ].join('\n')
    );

    const delRes = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(preloadPath).href, MANAGE_SCRIPT, 'proj-post', 'delete', 'run-p-01', '1', 'run-p-01'],
      { cwd: SKILL_DIR, env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' }
    );
    assert.equal(delRes.status, 1, delRes.stderr);
    assert.match(delRes.stderr, /Post-publication cleanup warning:/);
    const delSummary = JSON.parse(delRes.stdout);
    assert.equal(delSummary.action, 'delete');
    assert.equal(delSummary.preview, false);
    assert.equal(delSummary.previousRevision, 1);
    assert.equal(delSummary.revision, 2);
    assert.deepEqual(delSummary.removedIds, ['run-p-01']);
    assert.equal(read('proj-post', { homeDir: tmpHome }).revision, 2);
    assert.equal(fs.existsSync(guardPath), true);

    // Manually clear simulated stranded guard and lock before testing prune.
    fs.unlinkSync(guardPath);
    fs.unlinkSync(lockPath);

    const pruneRes = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(preloadPath).href, MANAGE_SCRIPT, 'proj-post', 'prune', '0', '2', 'run-p-02'],
      { cwd: SKILL_DIR, env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' }
    );
    assert.equal(pruneRes.status, 1, pruneRes.stderr);
    assert.match(pruneRes.stderr, /Post-publication cleanup warning:/);
    const pruneSummary = JSON.parse(pruneRes.stdout);
    assert.equal(pruneSummary.action, 'prune');
    assert.equal(pruneSummary.preview, false);
    assert.equal(pruneSummary.previousRevision, 2);
    assert.equal(pruneSummary.revision, 3);
    assert.equal(pruneSummary.keep, 0);
    assert.deepEqual(pruneSummary.removedIds, ['run-p-02']);
    assert.equal(read('proj-post', { homeDir: tmpHome }).revision, 3);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpWork, { recursive: true, force: true });
  }
});

test('manage.mjs blocks delete and prune for active runs or runs with outstanding scratch while allowing queued deletion', () => {
  const tmpHome = createTempDir('mstack-bench-manage-guard-');
  try {
    const project = 'proj-guard';
    const queuedRun = makeRun(project, {
      id: 'run-queued',
      createdAt: '2026-12-13T10:00:00.000Z',
      finished: false
    });
    const activeRun = makeRun(project, {
      id: 'run-active',
      createdAt: '2026-12-13T10:01:00.000Z',
      finished: false
    });
    activeRun.attempts[0].state = 'active';
    activeRun.attempts[0].nonce = 'nonce-active-001';
    activeRun.attempts[0].startedAt = '2026-12-13T10:01:05.000Z';

    const scratchRun = makeRun(project, {
      id: 'run-with-scratch',
      createdAt: '2026-12-13T10:02:00.000Z',
      finished: true
    });
    scratchRun.attempts[0].nonce = 'nonce-scratch-002';

    const cleanFinished = makeRun(project, {
      id: 'run-clean-done',
      createdAt: '2026-12-13T10:03:00.000Z',
      finished: true
    });

    update(project, 0, (p) => ({ ...p, runs: [queuedRun, activeRun, scratchRun, cleanFinished] }), {
      homeDir: tmpHome
    });

    // Create an outstanding scratch folder belonging to run-with-scratch.
    const scratchDir = path.join(
      tmpHome,
      '.mstack',
      'benchmark',
      'v1',
      project,
      '.scratch',
      'run-with-scratch--000000000000000000000000--nonce-scratch-002'
    );
    fs.mkdirSync(scratchDir, { recursive: true, mode: 0o700 });

    // Active run cannot be previewed or deleted (exit 1).
    const delActivePreview = runManage([project, 'delete', 'run-active', '1'], tmpHome);
    assert.equal(delActivePreview.status, 1);
    assert.match(delActivePreview.stderr, /active attempt/i);
    const delActiveExec = runManage([project, 'delete', 'run-active', '1', 'run-active'], tmpHome);
    assert.equal(delActiveExec.status, 1);
    assert.match(delActiveExec.stderr, /active attempt/i);

    // Finished run with outstanding scratch cannot be deleted (exit 1) and is protected from prune.
    const delScratchExec = runManage(
      [project, 'delete', 'run-with-scratch', '1', 'run-with-scratch'],
      tmpHome
    );
    assert.equal(delScratchExec.status, 1);
    assert.match(delScratchExec.stderr, /outstanding scratch/i);

    const prunePreview = runManage([project, 'prune', '0', '1'], tmpHome);
    assert.equal(prunePreview.status, 0, prunePreview.stderr);
    const plan = JSON.parse(prunePreview.stdout);
    assert.deepEqual(plan.affectedIds, ['run-clean-done']);
    assert.deepEqual(plan.protectedUnfinishedIds, ['run-active', 'run-queued', 'run-with-scratch']);

    // Queued run (no active attempts, no scratch) remains deletable after explicit confirmation.
    const delQueuedPreview = runManage([project, 'delete', 'run-queued', '1'], tmpHome);
    assert.equal(delQueuedPreview.status, 0, delQueuedPreview.stderr);
    const delQueuedExec = runManage([project, 'delete', 'run-queued', '1', 'run-queued'], tmpHome);
    assert.equal(delQueuedExec.status, 0, delQueuedExec.stderr);
    const after = read(project, { homeDir: tmpHome });
    assert.equal(after.runs.some((r) => r.id === 'run-queued'), false);
    assert.equal(after.runs.some((r) => r.id === 'run-active'), true);
    assert.equal(after.runs.some((r) => r.id === 'run-with-scratch'), true);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
