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
  IncompatibleFormatError,
  MAX_SNAPSHOT_BYTES,
  inspectLock,
  read,
  unlockProject,
  update,
  verifyOwnerExited
} from '../skills/mstack-benchmark/scripts/history.mjs';
import { InputError } from '../skills/mstack-benchmark/scripts/validate-input.mjs';

const HERE = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
const REPO_ROOT = fs.realpathSync(path.resolve(HERE, '../../..'));
const SKILL_DIR = fs.realpathSync(path.resolve(HERE, '../skills/mstack-benchmark'));
const RUN_SCRIPT = path.join(SKILL_DIR, 'scripts', 'run.mjs');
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

function makeQuickRequest(project = 'proj-hist', overrides = {}) {
  const cases = overrides.cases ?? QUICK_IDS.map((id) => ({ origin: 'builtin', id }));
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
    skillVersions: { 'mstack-benchmark': '1.1.0' },
    ...overrides
  };
}

function runCli(args, env) {
  return spawnSync(process.execPath, [RUN_SCRIPT, ...args], {
    cwd: SKILL_DIR,
    env: { ...process.env, ...env },
    encoding: 'utf8'
  });
}

function waitForLine(child, expectedPrefix) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      for (const line of lines) {
        if (line.startsWith(expectedPrefix)) {
          child.stdout.off('data', onData);
          resolve(line);
          return;
        }
      }
    };
    child.stdout.on('data', onData);
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      reject(new Error(`Child exited early (code=${code}, signal=${signal}) before "${expectedPrefix}"`));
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

test('Persist a schedule without losing updates', async () => {
  const tmpHome = createTempDir('mstack-history-home-');
  const tmpWork = createTempDir('mstack-history-work-');
  const fakeCheckout = createTempDir('mstack-history-checkout-');
  fs.mkdirSync(path.join(fakeCheckout, '.git'));
  const checkoutSubdir = path.join(fakeCheckout, 'nested-home');
  fs.mkdirSync(checkoutSubdir);

  try {
    const reqPath = path.join(tmpWork, 'request.json');
    const req = makeQuickRequest('proj-hist');
    fs.writeFileSync(reqPath, `${JSON.stringify(req, null, 2)}\n`);

    // 1. Preview emits deterministic frozen terms, projected calls, and SHA-256 digest without mutating storage.
    const prev1 = runCli(['preview', reqPath], { HOME: tmpHome });
    assert.equal(prev1.status, 0, prev1.stderr);
    const preview1 = JSON.parse(prev1.stdout);
    const prev2 = runCli(['preview', reqPath], { HOME: tmpHome });
    assert.equal(prev2.status, 0, prev2.stderr);
    const preview2 = JSON.parse(prev2.stdout);
    assert.match(preview1.termsDigest, /^[a-f0-9]{64}$/);
    assert.equal(preview1.termsDigest, preview2.termsDigest);
    assert.equal(preview1.projectedCalls.total, 10);
    assert.equal(preview1.projectedCalls.perConfiguration, 5);
    assert.equal(
      fs.existsSync(path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-hist', 'project.json')),
      false
    );

    // 2. Reject missing or stale preview digests without creating a snapshot or directory.
    const missingConfirm = runCli(['start', reqPath], { HOME: tmpHome });
    assert.equal(missingConfirm.status, 2);
    const staleConfirm = runCli(['start', reqPath, '0'.repeat(64)], { HOME: tmpHome });
    assert.equal(staleConfirm.status, 2);
    assert.equal(
      fs.existsSync(path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-hist', 'project.json')),
      false
    );

    // Reject exposing beforePublish as a CLI flag.
    const hookFlag = runCli(['start', reqPath, preview1.termsDigest, '--beforePublish'], {
      HOME: tmpHome
    });
    assert.equal(hookFlag.status, 2);

    // 3. Approved start persists revision 1 outside checkout with full grid and no raw values.
    const started = runCli(['start', reqPath, preview1.termsDigest], { HOME: tmpHome });
    assert.equal(started.status, 0, started.stderr);
    const startOut = JSON.parse(started.stdout);
    assert.equal(startOut.revision, 1);
    assert.equal(startOut.totalScheduledAttempts, 10);

    const projectDir = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-hist');
    const snapshotPath = path.join(projectDir, 'project.json');
    assert.ok(fs.existsSync(snapshotPath));
    assert.ok(!snapshotPath.startsWith(REPO_ROOT + path.sep), 'Snapshot must stay outside checkout');

    const rawSnapshot = fs.readFileSync(snapshotPath, 'utf8');
    assert.ok(!rawSnapshot.includes(tmpHome), 'Snapshot must not persist raw home path');
    assert.ok(!rawSnapshot.includes(os.hostname()), 'Snapshot must not persist raw hostname');
    assert.ok(!rawSnapshot.includes('Review change.diff'), 'Snapshot must not persist case task prose');

    const openedRev1 = read('proj-hist', { homeDir: tmpHome });
    assert.equal(openedRev1.revision, 1);
    assert.equal(openedRev1.runs.length, 1);
    assert.equal(openedRev1.runs[0].attempts.length, 10);

    // Changing request invalidates previously approved preview digest.
    const changedReqPath = path.join(tmpWork, 'request-changed.json');
    fs.writeFileSync(
      changedReqPath,
      `${JSON.stringify(makeQuickRequest('proj-hist', { environment: 'linux-changed' }), null, 2)}\n`
    );
    const staleAfterChange = runCli(['start', changedReqPath, preview1.termsDigest], {
      HOME: tmpHome
    });
    assert.equal(staleAfterChange.status, 2);
    assert.equal(read('proj-hist', { homeDir: tmpHome }).revision, 1);

    // 4. Race two writers on revision 1: pause child 1 in beforePublish after closing temp file,
    // let process 2 contend, verify reader sees complete rev 1, kill child 1, verify no auto-steal,
    // recover abandoned lock, then verify one completed update survives and stale rev 1 fails.
    const pauseScript = `
      import { update } from ${JSON.stringify(HISTORY_MODULE_URL)};
      import { freeze, loadRequestCases } from ${JSON.stringify(SCHEDULE_MODULE_URL)};
      const req = ${JSON.stringify(req)};
      const cases = loadRequestCases(req);
      const nextRun = freeze(req, cases);
      update('proj-hist', 1, (p) => ({ ...p, runs: [...p.runs, nextRun] }), {
        homeDir: ${JSON.stringify(tmpHome)},
        beforePublish: ({ lockId, tmpPath }) => {
          process.stdout.write('READY:' + lockId + ':' + tmpPath + '\\n');
          const buf = new Int32Array(new SharedArrayBuffer(4));
          Atomics.wait(buf, 0, 0);
        }
      });
    `;

    const child1 = spawn(process.execPath, ['--input-type=module', '-e', pauseScript], {
      cwd: SKILL_DIR,
      env: { ...process.env, HOME: tmpHome },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const readyLine = await waitForLine(child1, 'READY:');
    const [, pausedLockId, pausedTmpPath] = readyLine.trim().split(':');
    assert.ok(pausedLockId);
    assert.ok(fs.existsSync(pausedTmpPath), 'Temp file must exist and be closed before beforePublish');

    // Reader during paused write sees intact complete revision 1.
    const duringRead = read('proj-hist', { homeDir: tmpHome });
    assert.equal(duringRead.revision, 1);
    assert.equal(duringRead.runs.length, 1);

    // Second process contending on revision 1 receives explicit conflict with lock ID & recovery instructions.
    const contenderScript = `
      import { update } from ${JSON.stringify(HISTORY_MODULE_URL)};
      try {
        update('proj-hist', 1, (p) => p, { homeDir: ${JSON.stringify(tmpHome)} });
        process.exit(99);
      } catch (err) {
        process.stdout.write(JSON.stringify({ name: err.name, code: err.code, lockId: err.lockId, message: err.message }));
        process.exit(0);
      }
    `;
    const contender = spawnSync(process.execPath, ['--input-type=module', '-e', contenderScript], {
      cwd: SKILL_DIR,
      env: { ...process.env, HOME: tmpHome },
      encoding: 'utf8'
    });
    assert.equal(contender.status, 0, contender.stderr);
    const conflictPayload = JSON.parse(contender.stdout);
    assert.equal(conflictPayload.code, 'CONFLICT');
    assert.equal(conflictPayload.lockId, pausedLockId);
    assert.match(conflictPayload.message, /unlock/i);
    assert.match(conflictPayload.message, /export/i);

    // Interrupt child 1 before publication.
    child1.kill('SIGKILL');
    await waitForExit(child1);

    // Reopen after interruption: intact revision 1 preserved, abandoned lock is never auto-stolen.
    const afterCrashRead = read('proj-hist', { homeDir: tmpHome });
    assert.equal(afterCrashRead.revision, 1);
    assert.equal(afterCrashRead.runs.length, 1);
    assert.equal(afterCrashRead.runs[0].attempts.length, 10);

    assert.throws(
      () => update('proj-hist', 1, (p) => p, { homeDir: tmpHome }),
      (err) => err instanceof ConflictError && err.lockId === pausedLockId
    );

    // Clear the verified abandoned lock, then complete one revision 1 -> 2 update.
    unlockProject('proj-hist', pausedLockId, 1, pausedLockId, { homeDir: tmpHome });

    const casesForRun2 = loadRequestCases(req);
    const run2 = freeze(req, casesForRun2);
    const updatedRev2 = update(
      'proj-hist',
      1,
      (p) => ({ ...p, runs: [...p.runs, run2] }),
      { homeDir: tmpHome }
    );
    assert.equal(updatedRev2.revision, 2);
    assert.equal(updatedRev2.runs.length, 2);

    // Second stale writer targeting revision 1 must fail without changing a byte of revision 2.
    const rev2BytesBefore = fs.readFileSync(snapshotPath);
    const runStale = freeze(req, casesForRun2);
    assert.throws(
      () =>
        update('proj-hist', 1, (p) => ({ ...p, runs: [...p.runs, runStale] }), {
          homeDir: tmpHome
        }),
      ConflictError
    );
    assert.deepEqual(fs.readFileSync(snapshotPath), rev2BytesBefore);
    const verifiedRev2 = read('proj-hist', { homeDir: tmpHome });
    assert.equal(verifiedRev2.revision, 2);
    assert.equal(verifiedRev2.runs.length, 2);
    assert.equal(verifiedRev2.runs[1].id, run2.id);

    // 5. Reject symlinks, outside roots / checkout overlap, and newer envelopes or runs without changing a byte.
    // 5a. Checkout overlap: HOME inside a Git checkout or inside skill directory must be refused.
    assert.throws(() => read('proj-hist', { homeDir: checkoutSubdir }), InputError);
    assert.throws(
      () => update('proj-hist', 0, (p) => p, { homeDir: checkoutSubdir }),
      InputError
    );
    assert.equal(fs.existsSync(path.join(checkoutSubdir, '.mstack')), false);
    assert.throws(() => read('proj-hist', { homeDir: SKILL_DIR }), InputError);

    // 5b. Invalid project key with traversal.
    assert.throws(() => read('../escape', { homeDir: tmpHome }), InputError);

    // 5c. Symlinked project directory or snapshot file.
    const symHome = createTempDir('mstack-history-sym-');
    const symBase = path.join(symHome, '.mstack', 'benchmark', 'v1');
    fs.mkdirSync(symBase, { recursive: true });
    const outsideDir = createTempDir('mstack-history-outside-');
    fs.symlinkSync(outsideDir, path.join(symBase, 'sym-proj'));
    assert.throws(() => read('sym-proj', { homeDir: symHome }), InputError);
    assert.throws(() => update('sym-proj', 0, (p) => p, { homeDir: symHome }), InputError);
    fs.rmSync(symHome, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });

    // 5d. Newer envelope schemaVersion: 2 rejected on read & update without changing a byte.
    const futureEnvDir = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-v2');
    fs.mkdirSync(futureEnvDir, { recursive: true });
    const futureEnvFile = path.join(futureEnvDir, 'project.json');
    const futureEnvBytes = Buffer.from(
      JSON.stringify({ schemaVersion: 2, project: 'proj-v2', revision: 1, runs: [] }, null, 2)
    );
    fs.writeFileSync(futureEnvFile, futureEnvBytes);
    assert.throws(() => read('proj-v2', { homeDir: tmpHome }), IncompatibleFormatError);
    assert.throws(
      () => update('proj-v2', 1, (p) => p, { homeDir: tmpHome }),
      IncompatibleFormatError
    );
    assert.deepEqual(fs.readFileSync(futureEnvFile), futureEnvBytes);

    // 5e. Newer run schemaVersion: 2 inside v1 envelope rejected without changing a byte.
    const futureRunDir = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-run-v2');
    fs.mkdirSync(futureRunDir, { recursive: true });
    const futureRunFile = path.join(futureRunDir, 'project.json');
    const futureRunBytes = Buffer.from(
      JSON.stringify(
        {
          schemaVersion: 1,
          project: 'proj-run-v2',
          revision: 1,
          runs: [{ ...openedRev1.runs[0], schemaVersion: 2 }]
        },
        null,
        2
      )
    );
    fs.writeFileSync(futureRunFile, futureRunBytes);
    assert.throws(() => read('proj-run-v2', { homeDir: tmpHome }), IncompatibleFormatError);
    assert.throws(
      () => update('proj-run-v2', 1, (p) => p, { homeDir: tmpHome }),
      IncompatibleFormatError
    );
    assert.deepEqual(fs.readFileSync(futureRunFile), futureRunBytes);

    // 5f. Unknown run schemaVersion: 3 inside v1 envelope rejected without changing a byte.
    const futureV3Dir = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-run-v3');
    fs.mkdirSync(futureV3Dir, { recursive: true });
    const futureV3File = path.join(futureV3Dir, 'project.json');
    const futureV3Bytes = Buffer.from(
      JSON.stringify(
        {
          schemaVersion: 1,
          project: 'proj-run-v3',
          revision: 1,
          runs: [{ ...openedRev1.runs[0], schemaVersion: 3 }]
        },
        null,
        2
      )
    );
    fs.writeFileSync(futureV3File, futureV3Bytes);
    assert.throws(() => read('proj-run-v3', { homeDir: tmpHome }), IncompatibleFormatError);
    assert.throws(
      () => update('proj-run-v3', 1, (p) => p, { homeDir: tmpHome }),
      IncompatibleFormatError
    );
    assert.deepEqual(fs.readFileSync(futureV3File), futureV3Bytes);

    // 6. Denied write blocks with exit 1 and "blocked: storage not writable" without partial snapshot.
    const roHome = createTempDir('mstack-history-ro-');
    const roReqPath = path.join(tmpWork, 'ro-request.json');
    const roReq = makeQuickRequest('proj-ro');
    fs.writeFileSync(roReqPath, `${JSON.stringify(roReq, null, 2)}\n`);
    const roPreview = JSON.parse(runCli(['preview', roReqPath], { HOME: roHome }).stdout);

    // First create rev 1, then prove denied write unconditionally (UID-independent) AND via chmod when non-root.
    const roStart1 = runCli(['start', roReqPath, roPreview.termsDigest], { HOME: roHome });
    assert.equal(roStart1.status, 0, roStart1.stderr);
    const roProjDir = path.join(roHome, '.mstack', 'benchmark', 'v1', 'proj-ro');
    const roSnapPath = path.join(roProjDir, 'project.json');
    const roSnapBefore = fs.readFileSync(roSnapPath);

    // 6a. Regression (Claude 5): UID-independent EACCES proof via test-local preload module + fs.openSync stub.
    const preloadPath = path.join(tmpWork, 'deny-write-preload.mjs');
    fs.writeFileSync(
      preloadPath,
      [
        "import fs from 'node:fs';",
        `const blockedPrefix = ${JSON.stringify(roProjDir)};`,
        'const origOpen = fs.openSync;',
        'fs.openSync = function patchedOpenSync(filePath, flags, mode) {',
        '  const s = String(filePath);',
        '  if (s.startsWith(blockedPrefix) && (s.endsWith(".lock.guard") || s.includes(".tmp."))) {',
        '    const err = new Error("EACCES: permission denied");',
        '    err.code = "EACCES";',
        '    throw err;',
        '  }',
        '  return origOpen.call(this, filePath, flags, mode);',
        '};',
        ''
      ].join('\n')
    );
    const deniedPreloadCli = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(preloadPath).href, RUN_SCRIPT, 'start', roReqPath, roPreview.termsDigest],
      { cwd: SKILL_DIR, env: { ...process.env, HOME: roHome }, encoding: 'utf8' }
    );
    assert.equal(deniedPreloadCli.status, 1, deniedPreloadCli.stderr);
    assert.match(deniedPreloadCli.stderr, /blocked: storage not writable/);
    assert.deepEqual(fs.readFileSync(roSnapPath), roSnapBefore);

    const origOpenSync = fs.openSync;
    fs.openSync = function patchedOpenSync(filePath, flags, mode) {
      if (String(filePath).endsWith('.lock.guard')) {
        const err = new Error('EACCES: permission denied');
        err.code = 'EACCES';
        throw err;
      }
      return origOpenSync.call(this, filePath, flags, mode);
    };
    try {
      assert.throws(
        () => update('proj-ro', 1, (p) => p, { homeDir: roHome }),
        (err) => err instanceof BlockedError && err.message.includes('blocked: storage not writable')
      );
    } finally {
      fs.openSync = origOpenSync;
    }

    // 6b. Real OS mode-bit check when running unprivileged.
    if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
      fs.chmodSync(roProjDir, 0o500);
      try {
        const deniedCli = runCli(['start', roReqPath, roPreview.termsDigest], { HOME: roHome });
        assert.equal(deniedCli.status, 1);
        assert.match(deniedCli.stderr, /blocked: storage not writable/);
        assert.throws(
          () => update('proj-ro', 1, (p) => p, { homeDir: roHome }),
          (err) => err instanceof BlockedError && err.message.includes('blocked: storage not writable')
        );
      } finally {
        fs.chmodSync(roProjDir, 0o700);
      }
    }
    assert.deepEqual(fs.readFileSync(roSnapPath), roSnapBefore);
    const leftoverTmp = fs
      .readdirSync(roProjDir)
      .filter((f) => f.startsWith('.project.json.tmp.'));
    assert.equal(leftoverTmp.length, 0);
    fs.rmSync(roHome, { recursive: true, force: true });

    // 7. Regression (Claude 1): Normal home containing installed skill copy AND sibling git checkout works;
    // actual overlap (home inside checkout, home inside skill, .git in .mstack) stays blocked.
    const normalHome = createTempDir('mstack-normal-home-');
    try {
      const installedSkill = path.join(normalHome, 'installed', 'mstack-benchmark');
      fs.cpSync(SKILL_DIR, installedSkill, { recursive: true });
      const siblingRepo = path.join(normalHome, 'work-repo');
      fs.mkdirSync(path.join(siblingRepo, '.git'), { recursive: true });

      const normalReqPath = path.join(tmpWork, 'normal-home-req.json');
      fs.writeFileSync(normalReqPath, `${JSON.stringify(makeQuickRequest('proj-normal'), null, 2)}\n`);
      const copiedRunScript = path.join(installedSkill, 'scripts', 'run.mjs');
      const copiedManageScript = path.join(installedSkill, 'scripts', 'manage.mjs');

      const nPrev = spawnSync(process.execPath, [copiedRunScript, 'preview', normalReqPath], {
        cwd: siblingRepo,
        env: { ...process.env, HOME: normalHome },
        encoding: 'utf8'
      });
      assert.equal(nPrev.status, 0, nPrev.stderr);
      const nDigest = JSON.parse(nPrev.stdout).termsDigest;

      const nStart = spawnSync(process.execPath, [copiedRunScript, 'start', normalReqPath, nDigest], {
        cwd: siblingRepo,
        env: { ...process.env, HOME: normalHome },
        encoding: 'utf8'
      });
      assert.equal(nStart.status, 0, nStart.stderr);
      assert.equal(JSON.parse(nStart.stdout).revision, 1);

      const nList = spawnSync(process.execPath, [copiedManageScript, 'proj-normal', 'list'], {
        cwd: siblingRepo,
        env: { ...process.env, HOME: normalHome },
        encoding: 'utf8'
      });
      assert.equal(nList.status, 0, nList.stderr);
      assert.equal(JSON.parse(nList.stdout).runs.length, 1);

      // Actual overlap inside the sibling git checkout or installed skill folder stays blocked.
      const insideRepoSub = path.join(siblingRepo, 'nested');
      fs.mkdirSync(insideRepoSub);
      const overlapRepo = spawnSync(process.execPath, [copiedManageScript, 'proj-normal', 'list'], {
        cwd: siblingRepo,
        env: { ...process.env, HOME: insideRepoSub },
        encoding: 'utf8'
      });
      assert.equal(overlapRepo.status, 2);
      const overlapSkill = spawnSync(process.execPath, [copiedManageScript, 'proj-normal', 'list'], {
        cwd: siblingRepo,
        env: { ...process.env, HOME: installedSkill },
        encoding: 'utf8'
      });
      assert.equal(overlapSkill.status, 2);
    } finally {
      fs.rmSync(normalHome, { recursive: true, force: true });
    }

    // 8. Regression (Claude 2): Non-Linux same-host exited-process proof and Linux/non-Linux uncertainty checks.
    const fakeHost = 'a'.repeat(64);
    const fakeNs = 'b'.repeat(64);
    const fakeBoot = 'c'.repeat(64);
    const darwinOwner = {
      platform: 'darwin',
      hostFingerprint: fakeHost,
      pid: 42424,
      pidNamespace: null,
      bootId: null,
      startTimeTicks: null
    };
    const esrchKill = () => {
      const e = new Error('ESRCH');
      e.code = 'ESRCH';
      throw e;
    };
    const epermKill = () => {
      const e = new Error('EPERM');
      e.code = 'EPERM';
      throw e;
    };
    const aliveKill = () => true;
    assert.equal(
      verifyOwnerExited(darwinOwner, {
        currentIdentity: { platform: 'darwin', hostFingerprint: fakeHost, pidNamespace: null, bootId: null },
        killProbe: esrchKill
      }),
      'exited'
    );
    assert.equal(
      verifyOwnerExited(darwinOwner, {
        currentIdentity: { platform: 'darwin', hostFingerprint: fakeHost, pidNamespace: null, bootId: null },
        killProbe: aliveKill
      }),
      'live'
    );
    assert.equal(
      verifyOwnerExited(darwinOwner, {
        currentIdentity: { platform: 'darwin', hostFingerprint: fakeHost, pidNamespace: null, bootId: null },
        killProbe: epermKill
      }),
      'uncertain'
    );
    assert.equal(
      verifyOwnerExited(darwinOwner, {
        currentIdentity: { platform: 'darwin', hostFingerprint: 'd'.repeat(64), pidNamespace: null, bootId: null },
        killProbe: esrchKill
      }),
      'uncertain'
    );
    // Linux requires full namespace + bootId + startTimeTicks proof.
    assert.equal(
      verifyOwnerExited(
        { platform: 'linux', hostFingerprint: fakeHost, pid: 42424, pidNamespace: null, bootId: fakeBoot, startTimeTicks: '100' },
        { currentIdentity: { platform: 'linux', hostFingerprint: fakeHost, pidNamespace: fakeNs, bootId: fakeBoot }, killProbe: esrchKill }
      ),
      'uncertain'
    );
    assert.equal(
      verifyOwnerExited(
        { platform: 'linux', hostFingerprint: fakeHost, pid: 42424, pidNamespace: fakeNs, bootId: 'e'.repeat(64), startTimeTicks: '100' },
        { currentIdentity: { platform: 'linux', hostFingerprint: fakeHost, pidNamespace: fakeNs, bootId: fakeBoot }, killProbe: esrchKill }
      ),
      'uncertain'
    );
    assert.equal(
      verifyOwnerExited(
        { platform: 'linux', hostFingerprint: fakeHost, pid: 42424, pidNamespace: fakeNs, bootId: fakeBoot, startTimeTicks: '100' },
        {
          currentIdentity: { platform: 'linux', hostFingerprint: fakeHost, pidNamespace: fakeNs, bootId: fakeBoot },
          killProbe: aliveKill,
          readStatTicks: () => '200'
        }
      ),
      'exited'
    );

    // 9. Regression (Claude 3): Rejected update on non-existent project leaves zero directories and runs change once.
    const ghostHome = createTempDir('mstack-ghost-home-');
    try {
      const badRevStart = runCli(['start', reqPath, preview1.termsDigest, '7'], { HOME: ghostHome });
      assert.equal(badRevStart.status, 2);
      assert.equal(fs.existsSync(path.join(ghostHome, '.mstack')), false);

      let changeCalls = 0;
      assert.throws(
        () =>
          update(
            'ghost-proj',
            0,
            () => {
              changeCalls += 1;
              throw new InputError('rejected mutation');
            },
            { homeDir: ghostHome }
          ),
        InputError
      );
      assert.equal(changeCalls, 1);
      assert.equal(fs.existsSync(path.join(ghostHome, '.mstack')), false);
    } finally {
      fs.rmSync(ghostHome, { recursive: true, force: true });
    }

    // 10. Regression (Claude 4): 64-character config IDs and 64-character case IDs succeed in preview AND start.
    const longRoot = path.join(tmpWork, 'long-ids');
    fs.mkdirSync(longRoot, { recursive: true });
    const longSpecs = [];
    for (let i = 1; i <= 5; i += 1) {
      const id = `${'x'.repeat(57)}-case-${i}`;
      const caseDir = path.join(longRoot, id);
      fs.mkdirSync(path.join(caseDir, 'before'), { recursive: true });
      fs.writeFileSync(
        path.join(caseDir, 'case.json'),
        `${JSON.stringify({ schemaVersion: 1, caseId: id, caseVersion: 1, title: 'T', task: 'R' })}\n`
      );
      fs.writeFileSync(path.join(caseDir, 'before', 'index.mjs'), `export const v = ${i};\n`);
      fs.writeFileSync(path.join(caseDir, 'change.diff'), `diff --git before/index.mjs after/index.mjs\n--- before/index.mjs\n+++ after/index.mjs\n@@ -1 +1 @@\n-export const v = ${i};\n+export const v = ${i + 10};\n`);
      fs.writeFileSync(
        path.join(caseDir, 'reference.json'),
        `${JSON.stringify({ schemaVersion: 1, caseId: id, caseVersion: 1, defects: [] })}\n`
      );
      longSpecs.push({ origin: 'local', id, root: longRoot });
    }
    const longReqPath = path.join(tmpWork, 'long-req.json');
    const longReq = makeQuickRequest('proj-long', {
      cases: longSpecs,
      configurations: [
        {
          id: `${'a'.repeat(58)}-cfg-a`,
          label: 'LongA',
          roster: [{ slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-1', effort: 'medium' }]
        },
        {
          id: `${'b'.repeat(58)}-cfg-b`,
          label: 'LongB',
          roster: [{ slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-b-2', effort: 'medium' }]
        }
      ]
    });
    fs.writeFileSync(longReqPath, `${JSON.stringify(longReq, null, 2)}\n`);
    const longPrev = runCli(['preview', longReqPath], { HOME: tmpHome });
    assert.equal(longPrev.status, 0, longPrev.stderr);
    const longDigest = JSON.parse(longPrev.stdout).termsDigest;
    const longStart = runCli(['start', longReqPath, longDigest], { HOME: tmpHome });
    assert.equal(longStart.status, 0, longStart.stderr);
    const longOpened = read('proj-long', { homeDir: tmpHome });
    assert.equal(longOpened.runs[0].attempts.length, 10);

    // 11. Regression (Codex A): Oversized >16MiB snapshot rejected BEFORE publication; prior revision stays intact.
    const bigProj = 'proj-big';
    const baseRun = freeze(req, loadRequestCases(req));
    update(bigProj, 0, (p) => ({ ...p, runs: [baseRun] }), { homeDir: tmpHome });
    const bigSnapPath = path.join(tmpHome, '.mstack', 'benchmark', 'v1', bigProj, 'project.json');
    const bigBeforeBytes = fs.readFileSync(bigSnapPath);
    const singleRunBytes = Buffer.byteLength(JSON.stringify(baseRun, null, 2), 'utf8');
    const copiesNeeded = Math.ceil(MAX_SNAPSHOT_BYTES / singleRunBytes) + 5;
    assert.throws(
      () =>
        update(
          bigProj,
          1,
          (p) => {
            const bloatedRuns = [...p.runs];
            for (let i = 0; i < copiesNeeded; i += 1) {
              bloatedRuns.push({ ...baseRun, id: `run-bloat-${String(i).padStart(5, '0')}` });
            }
            return { ...p, runs: bloatedRuns };
          },
          { homeDir: tmpHome }
        ),
      InputError
    );
    assert.deepEqual(fs.readFileSync(bigSnapPath), bigBeforeBytes);
    assert.equal(read(bigProj, { homeDir: tmpHome }).revision, 1);

    // 12. Regression (Codex B & C persisted): Reject paths/prose/tampered disclosure in persisted runs,
    // and preserve __proto__ in persisted skillVersions.
    const badPersistRun = structuredClone(baseRun);
    badPersistRun.settings.environment = '/etc/passwd';
    assert.throws(
      () => update(bigProj, 1, (p) => ({ ...p, runs: [...p.runs, badPersistRun] }), { homeDir: tmpHome }),
      InputError
    );
    const badDisclosureRun = structuredClone(baseRun);
    badDisclosureRun.settings.workspaceDisclosure = 'tampered disclosure';
    assert.throws(
      () => update(bigProj, 1, (p) => ({ ...p, runs: [...p.runs, badDisclosureRun] }), { homeDir: tmpHome }),
      InputError
    );
    const protoPersistSkills = {};
    Object.defineProperty(protoPersistSkills, '__proto__', {
      value: '9.9.9',
      enumerable: true,
      writable: true,
      configurable: true
    });
    Object.defineProperty(protoPersistSkills, 'mstack-benchmark', {
      value: '1.1.0',
      enumerable: true,
      writable: true,
      configurable: true
    });
    const protoReqPath = path.join(tmpWork, 'proto-req.json');
    const protoReqJson = makeQuickRequest('proj-proto', { skillVersions: protoPersistSkills });
    fs.writeFileSync(protoReqPath, `${JSON.stringify(protoReqJson, null, 2)}\n`);
    const protoPrevDigest = JSON.parse(runCli(['preview', protoReqPath], { HOME: tmpHome }).stdout).termsDigest;
    const protoStart = runCli(['start', protoReqPath, protoPrevDigest], { HOME: tmpHome });
    assert.equal(protoStart.status, 0, protoStart.stderr);
    const protoOpened = read('proj-proto', { homeDir: tmpHome });
    assert.equal(Object.hasOwn(protoOpened.runs[0].settings.skillVersions, '__proto__'), true);
    assert.equal(
      Object.getOwnPropertyDescriptor(protoOpened.runs[0].settings.skillVersions, '__proto__')?.value,
      '9.9.9'
    );
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpWork, { recursive: true, force: true });
    fs.rmSync(fakeCheckout, { recursive: true, force: true });
  }
});

test('ENOSPC during guard or lock write unlinks only the file created by that call and empty lock reports manual recovery', () => {
  const tmpHome = createTempDir('mstack-enospc-home-');
  try {
    const req = makeQuickRequest('proj-enospc');
    const baseRun = freeze(req, loadRequestCases(req));
    update('proj-enospc', 0, (p) => ({ ...p, runs: [baseRun] }), { homeDir: tmpHome });

    const projDir = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-enospc');
    const snapPath = path.join(projDir, 'project.json');
    const lockPath = path.join(projDir, '.lock.json');
    const guardPath = path.join(projDir, '.lock.guard');
    const snapRev1 = fs.readFileSync(snapPath);

    // 1. ENOSPC on fsyncSync during .lock.guard write removes the created guard and leaves project usable.
    const origFsync = fs.fsyncSync;
    let fsyncCalls = 0;
    fs.fsyncSync = function patchedFsync(fd) {
      fsyncCalls += 1;
      if (fsyncCalls === 1) {
        const err = new Error('ENOSPC: no space left on device');
        err.code = 'ENOSPC';
        throw err;
      }
      return origFsync.call(this, fd);
    };
    try {
      assert.throws(
        () => update('proj-enospc', 1, (p) => p, { homeDir: tmpHome }),
        (err) => err && err.code === 'ENOSPC'
      );
    } finally {
      fs.fsyncSync = origFsync;
    }
    assert.equal(fs.existsSync(guardPath), false, 'Failed guard write must unlink created .lock.guard');
    assert.equal(fs.existsSync(lockPath), false, 'No .lock.json should remain after guard ENOSPC');
    assert.deepEqual(fs.readFileSync(snapPath), snapRev1);

    // 2. ENOSPC on writeFileSync during .lock.json write removes created lock and releases guard cleanly.
    const origWriteFile = fs.writeFileSync;
    let writeCalls = 0;
    fs.writeFileSync = function patchedWriteFile(file, data, options) {
      writeCalls += 1;
      if (writeCalls === 2) {
        const err = new Error('ENOSPC: no space left on device');
        err.code = 'ENOSPC';
        throw err;
      }
      return origWriteFile.call(this, file, data, options);
    };
    try {
      assert.throws(
        () => update('proj-enospc', 1, (p) => p, { homeDir: tmpHome }),
        (err) => err && err.code === 'ENOSPC'
      );
    } finally {
      fs.writeFileSync = origWriteFile;
    }
    assert.equal(fs.existsSync(lockPath), false, 'Failed lock write must unlink created .lock.json');
    assert.equal(fs.existsSync(guardPath), false, 'Guard must be released after lock ENOSPC');
    assert.deepEqual(fs.readFileSync(snapPath), snapRev1);

    // Subsequent update succeeds cleanly.
    const rev2 = update('proj-enospc', 1, (p) => p, { homeDir: tmpHome });
    assert.equal(rev2.revision, 2);

    // 3. EEXIST must never unlink a preexisting guard created by another caller.
    const sentinel = '{"existing":true}\n';
    fs.writeFileSync(guardPath, sentinel);
    assert.throws(() => update('proj-enospc', 2, (p) => p, { homeDir: tmpHome }), ConflictError);
    assert.equal(fs.readFileSync(guardPath, 'utf8'), sentinel, 'Preexisting guard must remain untouched');
    fs.unlinkSync(guardPath);

    // 4. Empty .lock.json reports unreadable state via inspectLock and manual recovery on conflict without auto-removal.
    fs.writeFileSync(lockPath, '');
    const inspected = inspectLock('proj-enospc', { homeDir: tmpHome });
    assert.ok(inspected);
    assert.equal(inspected.state, 'unreadable');
    assert.equal(inspected.lockId, null);
    assert.equal(inspected.ownerStatus, 'uncertain');
    assert.match(inspected.recovery, /export/);
    assert.match(inspected.recovery, /\.lock\.json/);
    assert.ok(!inspected.recovery.includes(tmpHome), 'Recovery guidance must not embed raw home path');

    assert.throws(
      () => update('proj-enospc', 2, (p) => p, { homeDir: tmpHome }),
      (err) =>
        err instanceof ConflictError &&
        err.lockId === null &&
        !/unlock unknown/i.test(err.message) &&
        /\.lock\.json/.test(err.message) &&
        /export/.test(err.message)
    );
    assert.equal(fs.existsSync(lockPath), true, 'Uncertain empty lock must never be auto-removed');
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Lock release retries boundedly under guard contention and run.mjs emits published summary on post-publish cleanup failure', async () => {
  const tmpHome = createTempDir('mstack-release-home-');
  const tmpWork = createTempDir('mstack-release-work-');
  try {
    const reqPath = path.join(tmpWork, 'request.json');
    const req = makeQuickRequest('proj-rel');
    fs.writeFileSync(reqPath, `${JSON.stringify(req, null, 2)}\n`);
    const baseRun = freeze(req, loadRequestCases(req));
    update('proj-rel', 0, (p) => ({ ...p, runs: [baseRun] }), { homeDir: tmpHome });

    const projDir = path.join(tmpHome, '.mstack', 'benchmark', 'v1', 'proj-rel');
    const lockPath = path.join(projDir, '.lock.json');
    const guardPath = path.join(projDir, '.lock.guard');

    const spawnDelayedGuardRelease = () =>
      spawn(
        process.execPath,
        [
          '-e',
          `setTimeout(() => { try { require('node:fs').unlinkSync(${JSON.stringify(guardPath)}); } catch {} }, 80);`
        ],
        { stdio: 'ignore' }
      );

    // 1. Transient guard contention during post-publish lock release succeeds on retry and unlinks main lock.
    let child1 = null;
    const rev2 = update('proj-rel', 1, (p) => p, {
      homeDir: tmpHome,
      beforePublish: () => {
        fs.writeFileSync(guardPath, '{"guardId":"contender-1"}\n');
        child1 = spawnDelayedGuardRelease();
      }
    });
    if (child1) {
      await waitForExit(child1);
    }
    assert.equal(rev2.revision, 2);
    assert.equal(fs.existsSync(lockPath), false, 'Owned .lock.json must be released after transient guard clears');
    assert.equal(fs.existsSync(guardPath), false);

    // 2. Transient guard contention during pre-publish error release still unlinks main lock without masking error.
    let child2 = null;
    assert.throws(
      () =>
        update(
          'proj-rel',
          2,
          () => {
            fs.writeFileSync(guardPath, '{"guardId":"contender-2"}\n');
            child2 = spawnDelayedGuardRelease();
            throw new InputError('abort before publish');
          },
          { homeDir: tmpHome }
        ),
      (err) => err instanceof InputError && err.message === 'abort before publish'
    );
    if (child2) {
      await waitForExit(child2);
    }
    assert.equal(fs.existsSync(lockPath), false, 'Owned .lock.json must be released after pre-publish error');
    assert.equal(fs.existsSync(guardPath), false);

    // Follow-up write succeeds cleanly without manual unlock.
    const rev3 = update('proj-rel', 2, (p) => p, { homeDir: tmpHome });
    assert.equal(rev3.revision, 3);

    // 3. Permanently stranded guard after publication via run.mjs start still emits published summary on stdout.
    const prev = JSON.parse(runCli(['preview', reqPath], { HOME: tmpHome }).stdout);
    const strandPreloadPath = path.join(tmpWork, 'strand-guard-after-publish.mjs');
    fs.writeFileSync(
      strandPreloadPath,
      [
        "import fs from 'node:fs';",
        `const guardPath = ${JSON.stringify(guardPath)};`,
        `const snapPath = ${JSON.stringify(path.join(projDir, 'project.json'))};`,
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

    const startRes = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(strandPreloadPath).href, RUN_SCRIPT, 'start', reqPath, prev.termsDigest],
      { cwd: SKILL_DIR, env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' }
    );
    assert.equal(startRes.status, 1, startRes.stderr);
    assert.match(startRes.stderr, /Post-publication cleanup warning:/);
    const publishedSummary = JSON.parse(startRes.stdout);
    assert.equal(publishedSummary.project, 'proj-rel');
    assert.equal(publishedSummary.revision, 4);
    assert.ok(publishedSummary.runId);

    const afterRead = read('proj-rel', { homeDir: tmpHome });
    assert.equal(afterRead.revision, 4);
    assert.equal(afterRead.runs[afterRead.runs.length - 1].id, publishedSummary.runId);
    assert.equal(fs.existsSync(guardPath), true, 'Stranded guard must never be auto-cleared');
    assert.equal(fs.existsSync(lockPath), true);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpWork, { recursive: true, force: true });
  }
});
