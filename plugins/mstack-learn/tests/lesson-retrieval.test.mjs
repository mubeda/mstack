import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { proposeSparse } from './fixtures/sparse-experiment.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const PLUGIN_DIR = path.join(REPO_ROOT, 'plugins/mstack-learn');
const SKILL_DIR = path.join(PLUGIN_DIR, 'skills/mstack-learn');
const CLI_PATH = path.join(SKILL_DIR, 'scripts/lessons.mjs');

const KEY_A = '0123456789abcdef0123456789abcdef';
const KEY_B = 'fedcba9876543210fedcba9876543210';
const SRC_1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PAST_DATE = '2025-02-10';
const OLDER_DATE = '2024-11-05';

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function computeRootDigest(canonicalRoot) {
  return sha256Hex(Buffer.from(JSON.stringify(['mstack-learn-root-v1', canonicalRoot]), 'utf8'));
}

function makeTempRoot(prefix = 'mstack-learn-retrieval-') {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return fs.realpathSync(raw);
}

function makePrivateDir(parent, name = 'store') {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  return dir;
}

function makeProjectRoot(parent, name = 'project-alpha') {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { mode: 0o755 });
  return fs.realpathSync(dir);
}

function makeHexId(n) {
  return n.toString(16).padStart(32, '0');
}

function makeLesson(overrides = {}) {
  return {
    id: makeHexId(1),
    category: 'diagnosis',
    problem: 'Retry wrapper hid the original exit code validation error.',
    cause: 'The wrapper caught every non-zero status without checking validation failures.',
    prevention: 'Inspect exit codes before retrying any failed command invocation.',
    applicability: ['build', 'diagnose', 'plan'],
    sources: [SRC_1],
    occurrences: 1,
    status: 'Active',
    verifiedOn: PAST_DATE,
    disabled: false,
    supersedes: null,
    ...overrides,
  };
}

function makeOversizedLessons(count = 6) {
  const filler = 'cache invalidation retry timeout schema parser '.repeat(10).trim();
  const lessons = [];
  for (let i = 1; i <= count; i += 1) {
    lessons.push(
      makeLesson({
        id: makeHexId(i),
        problem: `Lesson ${i} oversized planning problem ${filler}`,
        cause: `Lesson ${i} oversized root cause ${filler}`,
        prevention: `Lesson ${i} oversized prevention guidance ${filler}`,
        applicability: ['plan', 'spec'],
        sources: [makeHexId(100 + i)],
        occurrences: 1,
        status: 'Active',
        verifiedOn: PAST_DATE,
      }),
    );
  }
  return lessons;
}

function makeStore(scope = 'project', key = KEY_A, lessons = [makeLesson()]) {
  return {
    version: 1,
    scope,
    key,
    lessons,
  };
}

function writeStoreRaw(dir, scope, key, raw, mode = 0o600) {
  const filePath = path.join(dir, `${scope}-${key}.json`);
  fs.writeFileSync(filePath, raw, { mode });
  fs.chmodSync(filePath, mode);
  return filePath;
}

function writeStoreJson(dir, scope, key, obj) {
  const raw = `${JSON.stringify(obj)}\n`;
  const filePath = writeStoreRaw(dir, scope, key, raw, 0o600);
  return { filePath, raw, digest: sha256Hex(Buffer.from(raw, 'utf8')) };
}

function writeSidecarRaw(dir, key, kind, raw, mode = 0o600) {
  const filePath = path.join(dir, `project-${key}.${kind}.json`);
  fs.writeFileSync(filePath, raw, { mode });
  fs.chmodSync(filePath, mode);
  return filePath;
}

function writeSidecarJson(dir, key, kind, obj) {
  const raw = `${JSON.stringify(obj)}\n`;
  const filePath = writeSidecarRaw(dir, key, kind, raw, 0o600);
  return { filePath, raw, digest: sha256Hex(Buffer.from(raw, 'utf8')) };
}

function runCli(args, options = {}) {
  const nodeArgs = [...(options.nodeArgs ?? []), CLI_PATH, ...args];
  return spawnSync(process.execPath, nodeArgs, {
    encoding: 'utf8',
    input: options.input,
    cwd: options.cwd,
    env: options.env ?? process.env,
  });
}

function runCliAsync(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    if (options.input !== undefined) {
      child.stdin.write(options.input);
    }
    child.stdin.end();
  });
}

test('binding: six oversized lessons and single obsolete lesson start with retrieval disabled and capture off without mutating files', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'project-oversized');
    const projB = makeProjectRoot(root, 'project-obsolete');

    // Fixture 1: capture off, six oversized lessons, no retrieval authorization.
    const oversizedStore = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, makeOversizedLessons(6)));
    const capOffA = writeSidecarJson(storeDir, KEY_A, 'capture', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: false,
    });

    const stA = runCli(['retrieval-status', storeDir, 'project', KEY_A, projA]);
    assert.equal(stA.status, 0, stA.stderr);
    assert.deepEqual(JSON.parse(stA.stdout), {
      status: 'ok',
      enabled: false,
      consentDigest: null,
      storeDigest: oversizedStore.digest,
    });

    // Fixture 2: capture off, single obsolete lesson, no retrieval authorization.
    const obsoleteLesson = makeLesson({
      id: makeHexId(99),
      problem: 'Old dependency parser rejected compact query syntax.',
      cause: 'Legacy parser required whitespace around commas.',
      prevention: 'Insert spaces after commas when calling legacy parser.',
      applicability: ['build', 'plan'],
      verifiedOn: OLDER_DATE,
    });
    const obsoleteStore = writeStoreJson(storeDir, 'project', KEY_B, makeStore('project', KEY_B, [obsoleteLesson]));
    const capOffB = writeSidecarJson(storeDir, KEY_B, 'capture', {
      version: 1,
      key: KEY_B,
      rootDigest: computeRootDigest(projB),
      enabled: false,
    });

    const stB = runCli(['retrieval-status', storeDir, 'project', KEY_B, projB]);
    assert.equal(stB.status, 0, stB.stderr);
    assert.deepEqual(JSON.parse(stB.stdout), {
      status: 'ok',
      enabled: false,
      consentDigest: null,
      storeDigest: obsoleteStore.digest,
    });

    // Neither store nor capture sidecar mutated, and no retrieval sidecar created.
    assert.equal(fs.readFileSync(oversizedStore.filePath, 'utf8'), oversizedStore.raw);
    assert.equal(fs.readFileSync(capOffA.filePath, 'utf8'), capOffA.raw);
    assert.equal(fs.readFileSync(obsoleteStore.filePath, 'utf8'), obsoleteStore.raw);
    assert.equal(fs.readFileSync(capOffB.filePath, 'utf8'), capOffB.raw);
    assert.equal(fs.existsSync(path.join(storeDir, `project-${KEY_A}.retrieval.json`)), false);
    assert.equal(fs.existsSync(path.join(storeDir, `project-${KEY_B}.retrieval.json`)), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('binding: independent activation order both ways, absent/enabled/disabled capture, two keys, and no store creation by retrieval', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'project-a');
    const projB = makeProjectRoot(root, 'project-b');

    // Missing store must be refused by retrieval-on (never creates a store).
    const missingRefuse = runCli([
      'retrieval-on',
      storeDir,
      'project',
      KEY_A,
      projA,
      'none',
      'a'.repeat(64),
      'confirm',
    ]);
    assert.equal(missingRefuse.status, 1);
    assert.equal(missingRefuse.stderr, 'no store\n');
    assert.equal(missingRefuse.stdout, '');
    assert.equal(fs.existsSync(path.join(storeDir, `project-${KEY_A}.json`)), false);
    assert.equal(fs.existsSync(path.join(storeDir, `project-${KEY_A}.retrieval.json`)), false);

    // Passing literal "none" as expected-store on retrieval-on is invalid (exit 2).
    const noneStoreRefuse = runCli([
      'retrieval-on',
      storeDir,
      'project',
      KEY_A,
      projA,
      'none',
      'none',
      'confirm',
    ]);
    assert.equal(noneStoreRefuse.status, 2);
    assert.equal(noneStoreRefuse.stderr, 'invalid\n');

    // Path 1: Existing 6A store with absent capture -> enable retrieval first, then enable capture later.
    const storeA = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A));
    const retOnA = runCli([
      'retrieval-on',
      storeDir,
      'project',
      KEY_A,
      projA,
      'none',
      storeA.digest,
      'confirm',
    ]);
    assert.equal(retOnA.status, 0, retOnA.stderr);
    const retOnAObj = JSON.parse(retOnA.stdout);
    assert.equal(retOnAObj.status, 'ok');
    assert.equal(retOnAObj.enabled, true);
    assert.equal(retOnAObj.storeDigest, storeA.digest);
    assert.match(retOnAObj.consentDigest, /^[0-9a-f]{64}$/);
    assert.equal(fs.existsSync(path.join(storeDir, `project-${KEY_A}.capture.json`)), false);
    assert.equal(fs.readFileSync(storeA.filePath, 'utf8'), storeA.raw);

    // Sidecar permissions and closed schema v1 check.
    const retSidecarPathA = path.join(storeDir, `project-${KEY_A}.retrieval.json`);
    const sidecarStat = fs.lstatSync(retSidecarPathA);
    assert.equal(sidecarStat.mode & 0o7777, 0o600);
    assert.deepEqual(JSON.parse(fs.readFileSync(retSidecarPathA, 'utf8')), {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: true,
    });

    // Capture status stays disabled (never inferred from retrieval sidecar).
    const capStA = runCli(['capture-status', storeDir, 'project', KEY_A, projA]);
    assert.equal(capStA.status, 0, capStA.stderr);
    assert.deepEqual(JSON.parse(capStA.stdout), {
      status: 'ok',
      enabled: false,
      consentDigest: null,
      storeDigest: storeA.digest,
    });

    // Now enable capture on KEY_A for the same root -> succeeds cleanly.
    const capOnA = runCli(['capture-on', storeDir, 'project', KEY_A, projA, 'none', storeA.digest, 'confirm']);
    assert.equal(capOnA.status, 0, capOnA.stderr);
    const capOnAObj = JSON.parse(capOnA.stdout);
    assert.equal(capOnAObj.enabled, true);

    // Disable capture -> retrieval remains enabled and byte-identical.
    const retRawBefore = fs.readFileSync(retSidecarPathA, 'utf8');
    const capOffA = runCli(['capture-off', storeDir, 'project', KEY_A, capOnAObj.consentDigest, 'confirm']);
    assert.equal(capOffA.status, 0, capOffA.stderr);
    assert.equal(fs.readFileSync(retSidecarPathA, 'utf8'), retRawBefore);
    assert.equal(JSON.parse(runCli(['retrieval-status', storeDir, 'project', KEY_A, projA]).stdout).enabled, true);

    // Path 2: KEY_B enables capture first (creating empty store), then enables retrieval independently.
    const capOnB = runCli(['capture-on', storeDir, 'project', KEY_B, projB, 'none', 'none', 'confirm']);
    assert.equal(capOnB.status, 0, capOnB.stderr);
    const capOnBObj = JSON.parse(capOnB.stdout);
    const capPathB = path.join(storeDir, `project-${KEY_B}.capture.json`);
    const capRawB = fs.readFileSync(capPathB, 'utf8');
    const storeRawB = fs.readFileSync(path.join(storeDir, `project-${KEY_B}.json`), 'utf8');

    // Retrieval status on KEY_B is still disabled (never inferred from capture).
    const retStB0 = runCli(['retrieval-status', storeDir, 'project', KEY_B, projB]);
    assert.equal(retStB0.status, 0, retStB0.stderr);
    assert.deepEqual(JSON.parse(retStB0.stdout), {
      status: 'ok',
      enabled: false,
      consentDigest: null,
      storeDigest: capOnBObj.storeDigest,
    });

    const retOnB = runCli([
      'retrieval-on',
      storeDir,
      'project',
      KEY_B,
      projB,
      'none',
      capOnBObj.storeDigest,
      'confirm',
    ]);
    assert.equal(retOnB.status, 0, retOnB.stderr);
    const retOnBObj = JSON.parse(retOnB.stdout);
    assert.equal(retOnBObj.enabled, true);
    assert.equal(fs.readFileSync(capPathB, 'utf8'), capRawB);
    assert.equal(fs.readFileSync(path.join(storeDir, `project-${KEY_B}.json`), 'utf8'), storeRawB);

    // Disable retrieval on KEY_B -> KEY_B capture stays enabled, KEY_A retrieval stays enabled.
    const offStB = runCli(['retrieval-off-status', storeDir, 'project', KEY_B]);
    assert.equal(offStB.status, 0, offStB.stderr);
    assert.deepEqual(JSON.parse(offStB.stdout), { status: 'ok', consentDigest: retOnBObj.consentDigest });

    const retOffB = runCli(['retrieval-off', storeDir, 'project', KEY_B, retOnBObj.consentDigest, 'confirm']);
    assert.equal(retOffB.status, 0, retOffB.stderr);
    const retOffBObj = JSON.parse(retOffB.stdout);
    assert.equal(retOffBObj.enabled, false);
    assert.equal(retOffBObj.storeDigest, capOnBObj.storeDigest);
    assert.equal(JSON.parse(runCli(['capture-status', storeDir, 'project', KEY_B, projB]).stdout).enabled, true);
    assert.equal(JSON.parse(runCli(['retrieval-status', storeDir, 'project', KEY_A, projA]).stdout).enabled, true);

    // Re-enable retrieval on KEY_B with updated consent digest.
    const reOnB = runCli([
      'retrieval-on',
      storeDir,
      'project',
      KEY_B,
      projB,
      retOffBObj.consentDigest,
      capOnBObj.storeDigest,
      'confirm',
    ]);
    assert.equal(reOnB.status, 0, reOnB.stderr);
    assert.equal(JSON.parse(reOnB.stdout).enabled, true);

    // Manual removal of retrieval sidecar after disabling leaves store and capture intact.
    const retOffA = runCli(['retrieval-off', storeDir, 'project', KEY_A, retOnAObj.consentDigest, 'confirm']);
    assert.equal(retOffA.status, 0, retOffA.stderr);
    fs.unlinkSync(retSidecarPathA);
    assert.equal(fs.readFileSync(storeA.filePath, 'utf8'), storeA.raw);
    const afterManualRemove = runCli(['retrieval-status', storeDir, 'project', KEY_A, projA]);
    assert.equal(afterManualRemove.status, 0, afterManualRemove.stderr);
    assert.deepEqual(JSON.parse(afterManualRemove.stdout), {
      status: 'ok',
      enabled: false,
      consentDigest: null,
      storeDigest: storeA.digest,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('binding: enforces mismatched root across both sidecars, independent off after root move or incompatible sibling, and exact error diagnostics', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'project-a');
    const projOther = makeProjectRoot(root, 'project-other');
    const storeA = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A));

    // Missing retrieval sidecar on retrieval-off-status and retrieval-off exits 3 "retrieval unavailable".
    const offMissingSt = runCli(['retrieval-off-status', storeDir, 'project', KEY_A]);
    assert.equal(offMissingSt.status, 3);
    assert.equal(offMissingSt.stderr, 'retrieval unavailable\n');
    assert.equal(offMissingSt.stdout, '');

    const offMissing = runCli(['retrieval-off', storeDir, 'project', KEY_A, 'b'.repeat(64), 'confirm']);
    assert.equal(offMissing.status, 3);
    assert.equal(offMissing.stderr, 'retrieval unavailable\n');
    assert.equal(offMissing.stdout, '');

    // Non-project scopes refused with exit 2 invalid.
    for (const scope of ['personal', 'framework']) {
      assert.equal(runCli(['retrieval-status', storeDir, scope, KEY_A, projA]).status, 2);
      assert.equal(runCli(['retrieval-off-status', storeDir, scope, KEY_A]).status, 2);
      assert.equal(runCli(['retrieval-on', storeDir, scope, KEY_A, projA, 'none', storeA.digest, 'confirm']).status, 2);
      assert.equal(runCli(['retrieval-off', storeDir, scope, KEY_A, 'c'.repeat(64), 'confirm']).status, 2);
    }

    // Bind capture to projA, then try enabling retrieval for projOther -> scope mismatch (exit 3).
    const capOn = runCli(['capture-on', storeDir, 'project', KEY_A, projA, 'none', storeA.digest, 'confirm']);
    assert.equal(capOn.status, 0, capOn.stderr);
    const capDigest = JSON.parse(capOn.stdout).consentDigest;

    const mismatchRetOn = runCli(['retrieval-on', storeDir, 'project', KEY_A, projOther, 'none', storeA.digest, 'confirm']);
    assert.equal(mismatchRetOn.status, 3);
    assert.equal(mismatchRetOn.stderr, 'scope mismatch\n');
    assert.doesNotMatch(mismatchRetOn.stderr, new RegExp(KEY_A));
    assert.doesNotMatch(mismatchRetOn.stderr, /project-other/);

    // Now test reverse: KEY_B bound by retrieval to projA -> capture-on for projOther fails with scope mismatch.
    const storeB = writeStoreJson(storeDir, 'project', KEY_B, makeStore('project', KEY_B));
    const retOnB = runCli(['retrieval-on', storeDir, 'project', KEY_B, projA, 'none', storeB.digest, 'confirm']);
    assert.equal(retOnB.status, 0, retOnB.stderr);
    const retDigestB = JSON.parse(retOnB.stdout).consentDigest;

    const mismatchCapOn = runCli(['capture-on', storeDir, 'project', KEY_B, projOther, 'none', storeB.digest, 'confirm']);
    assert.equal(mismatchCapOn.status, 3);
    assert.equal(mismatchCapOn.stderr, 'scope mismatch\n');

    // retrieval-status with mismatched root exits 3 scope mismatch.
    const mismatchRetSt = runCli(['retrieval-status', storeDir, 'project', KEY_B, projOther]);
    assert.equal(mismatchRetSt.status, 3);
    assert.equal(mismatchRetSt.stderr, 'scope mismatch\n');

    // Stale approval checks (stale consent digest and stale store digest).
    const staleConsent = runCli(['retrieval-on', storeDir, 'project', KEY_B, projA, 'none', storeB.digest, 'confirm']);
    assert.equal(staleConsent.status, 3);
    assert.equal(staleConsent.stderr, 'stale digest\n');

    const staleStore = runCli(['retrieval-on', storeDir, 'project', KEY_B, projA, retDigestB, 'd'.repeat(64), 'confirm']);
    assert.equal(staleStore.status, 3);
    assert.equal(staleStore.stderr, 'stale digest\n');

    // Incompatible version in capture sidecar blocks retrieval-on/status, never overwrites v2,
    // while retrieval-off-status and retrieval-off STILL work even after root moved and store deleted.
    const v2CaptureRaw = `${JSON.stringify({ version: 2, key: KEY_B, rootDigest: computeRootDigest(projA), enabled: true, extra: 'future' })}\n`;
    const capPathB = writeSidecarRaw(storeDir, KEY_B, 'capture', v2CaptureRaw, 0o600);

    const statusWithV2Cap = runCli(['retrieval-status', storeDir, 'project', KEY_B, projA]);
    assert.equal(statusWithV2Cap.status, 3);
    assert.equal(statusWithV2Cap.stderr, 'unsupported version\n');

    const onWithV2Cap = runCli(['retrieval-on', storeDir, 'project', KEY_B, projA, retDigestB, storeB.digest, 'confirm']);
    assert.equal(onWithV2Cap.status, 3);
    assert.equal(onWithV2Cap.stderr, 'unsupported version\n');
    assert.equal(fs.readFileSync(capPathB, 'utf8'), v2CaptureRaw);

    // Move projA away and delete storeB; retrieval-off-status and retrieval-off must still succeed!
    fs.rmSync(projA, { recursive: true, force: true });
    fs.unlinkSync(storeB.filePath);

    const offStMoved = runCli(['retrieval-off-status', storeDir, 'project', KEY_B]);
    assert.equal(offStMoved.status, 0, offStMoved.stderr);
    assert.deepEqual(JSON.parse(offStMoved.stdout), { status: 'ok', consentDigest: retDigestB });

    const offMoved = runCli(['retrieval-off', storeDir, 'project', KEY_B, retDigestB, 'confirm']);
    assert.equal(offMoved.status, 0, offMoved.stderr);
    assert.equal(JSON.parse(offMoved.stdout).enabled, false);
    assert.equal(JSON.parse(offMoved.stdout).storeDigest, null);
    assert.equal(fs.readFileSync(capPathB, 'utf8'), v2CaptureRaw);

    // Symmetric check: incompatible v2 retrieval sidecar on KEY_A blocks capture-on/status while capture-off-status and capture-off keep working.
    const projA2 = makeProjectRoot(root, 'project-a');
    const v2RetRaw = `${JSON.stringify({ version: 2, key: KEY_A, rootDigest: computeRootDigest(projA2), enabled: true, extra: 'future' })}\n`;
    const retPathA = writeSidecarRaw(storeDir, KEY_A, 'retrieval', v2RetRaw, 0o600);

    const capOnWithV2Ret = runCli(['capture-on', storeDir, 'project', KEY_A, projA2, capDigest, storeA.digest, 'confirm']);
    assert.equal(capOnWithV2Ret.status, 3);
    assert.equal(capOnWithV2Ret.stderr, 'unsupported version\n');
    assert.equal(fs.readFileSync(retPathA, 'utf8'), v2RetRaw);

    const capOffStA = runCli(['capture-off-status', storeDir, 'project', KEY_A]);
    assert.equal(capOffStA.status, 0, capOffStA.stderr);
    assert.equal(JSON.parse(capOffStA.stdout).consentDigest, capDigest);

    const capOffA = runCli(['capture-off', storeDir, 'project', KEY_A, capDigest, 'confirm']);
    assert.equal(capOffA.status, 0, capOffA.stderr);
    assert.equal(JSON.parse(capOffA.stdout).enabled, false);
    assert.equal(fs.readFileSync(retPathA, 'utf8'), v2RetRaw);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('binding: lock/stage leftovers block retrieval controls and concurrent retrieval/capture updates serialize safely', async () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'project-lock');
    const storeA = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A));
    const storePath = storeA.filePath;

    // Leftover .lock and .stage block every retrieval operation with exit 3 conflict.
    for (const suffix of ['.lock', '.stage']) {
      const art = `${storePath}${suffix}`;
      fs.writeFileSync(art, 'leftover\n', { mode: 0o600 });
      try {
        for (const args of [
          ['retrieval-status', storeDir, 'project', KEY_A, projA],
          ['retrieval-off-status', storeDir, 'project', KEY_A],
          ['retrieval-on', storeDir, 'project', KEY_A, projA, 'none', storeA.digest, 'confirm'],
          ['retrieval-off', storeDir, 'project', KEY_A, 'e'.repeat(64), 'confirm'],
        ]) {
          const res = runCli(args);
          assert.equal(res.status, 3, `${suffix} ${args[0]}`);
          assert.equal(res.stderr, 'conflict\n');
          assert.equal(res.stdout, '');
        }
      } finally {
        fs.unlinkSync(art);
      }
    }

    // Concurrent retrieval-on races on KEY_A: at least one succeeds, any loser gets conflict/stale digest,
    // committed sidecar is valid, and no .lock/.stage remains.
    const [r1, r2] = await Promise.all([
      runCliAsync(['retrieval-on', storeDir, 'project', KEY_A, projA, 'none', storeA.digest, 'confirm']),
      runCliAsync(['retrieval-on', storeDir, 'project', KEY_A, projA, 'none', storeA.digest, 'confirm']),
    ]);
    const okCount = [r1, r2].filter((r) => r.status === 0).length;
    assert.equal(okCount, 1, `Expected 1 winner, got r1=${r1.status}(${r1.stderr}) r2=${r2.status}(${r2.stderr})`);
    const loser = r1.status === 0 ? r2 : r1;
    assert.equal(loser.status, 3);
    assert.ok(loser.stderr === 'conflict\n' || loser.stderr === 'stale digest\n', loser.stderr);
    assert.equal(fs.existsSync(`${storePath}.lock`), false);
    assert.equal(fs.existsSync(`${storePath}.stage`), false);

    // Verify committed retrieval sidecar is valid and enabled.
    const st = runCli(['retrieval-status', storeDir, 'project', KEY_A, projA]);
    assert.equal(st.status, 0, st.stderr);
    assert.equal(JSON.parse(st.stdout).enabled, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function makeRetrieveRequest(overrides = {}) {
  return {
    version: 1,
    caller: 'plan',
    terms: ['cache', 'retry'],
    size: 'complex',
    context: 'current',
    currentSince: '',
    ...overrides,
  };
}

function enableRetrievalOnly(storeDir, key, projRoot, storeDigest) {
  const res = runCli(['retrieval-on', storeDir, 'project', key, projRoot, 'none', storeDigest, 'confirm']);
  assert.equal(res.status, 0, `retrieval-on failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

test('select: disabled first, scope refusal, zero/five/six matches, size caps, ranking, tag mismatch, and byte-identical no-write invariant', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'project-select');

    // Six compact Active lessons matching 'cache' and 'retry' with capture disabled.
    const compactLessons = [];
    for (let i = 1; i <= 6; i += 1) {
      compactLessons.push(
        makeLesson({
          id: makeHexId(i),
          problem: `Compact cache retry problem ${i}`,
          cause: `Compact cache retry cause ${i}`,
          prevention: `Compact cache retry guard ${i}`,
          applicability: ['build', 'plan'],
          sources: [makeHexId(200 + i)],
          occurrences: 1,
          status: 'Active',
          verifiedOn: i === 6 ? '2025-03-01' : PAST_DATE,
        }),
      );
    }
    const store = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, compactLessons));
    const capOff = writeSidecarJson(storeDir, KEY_A, 'capture', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: false,
    });

    // Disabled retrieval first -> exit 0, reason disabled, zero advice.
    const disRes = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest()),
    });
    assert.equal(disRes.status, 0, disRes.stderr);
    assert.deepEqual(JSON.parse(disRes.stdout), {
      version: 1,
      status: 'ok',
      reason: 'disabled',
      lessons: [],
      overBudgetId: null,
    });

    // Refusal of personal and framework scopes -> exit 2 invalid.
    for (const scope of ['personal', 'framework']) {
      const badScope = runCli(['retrieve', storeDir, scope, KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest()),
      });
      assert.equal(badScope.status, 2);
      assert.equal(badScope.stderr, 'invalid\n');
      assert.equal(badScope.stdout, '');
    }

    // Independently enable retrieval while capture remains off.
    enableRetrievalOnly(storeDir, KEY_A, projA, store.digest);
    const beforeFiles = fs.readdirSync(storeDir).sort();
    const retPath = path.join(storeDir, `project-${KEY_A}.retrieval.json`);
    const retRaw = fs.readFileSync(retPath, 'utf8');

    // Six compact matches with size=complex -> 5 results, overBudgetId=null, newest verifiedOn first then ASCII id asc.
    const sixRes = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest({ size: 'complex' })),
    });
    assert.equal(sixRes.status, 0, sixRes.stderr);
    assert.ok(sixRes.stdout.endsWith('\n'));
    assert.ok(Buffer.byteLength(sixRes.stdout, 'utf8') <= 1500);
    const sixObj = JSON.parse(sixRes.stdout);
    assert.deepEqual(Object.keys(sixObj), ['version', 'status', 'reason', 'lessons', 'overBudgetId']);
    assert.equal(sixObj.version, 1);
    assert.equal(sixObj.status, 'ok');
    assert.equal(sixObj.reason, 'selected');
    assert.equal(sixObj.overBudgetId, null);
    assert.equal(sixObj.lessons.length, 5);
    assert.deepEqual(
      sixObj.lessons.map((l) => l.id),
      [makeHexId(6), makeHexId(1), makeHexId(2), makeHexId(3), makeHexId(4)],
    );
    assert.deepEqual(Object.keys(sixObj.lessons[0]), [
      'id',
      'problem',
      'cause',
      'prevention',
      'verifiedOn',
      'sources',
    ]);

    // Size caps: small -> 1, standard -> 3.
    const smallObj = JSON.parse(
      runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest({ size: 'small' })),
      }).stdout,
    );
    assert.equal(smallObj.lessons.length, 1);
    assert.equal(smallObj.overBudgetId, null);

    const stdObj = JSON.parse(
      runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest({ size: 'standard' })),
      }).stdout,
    );
    assert.equal(stdObj.lessons.length, 3);
    assert.equal(stdObj.overBudgetId, null);

    // Caller tag mismatch -> no-match.
    const tagMiss = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest({ caller: 'verify' })),
    });
    assert.equal(tagMiss.status, 0, tagMiss.stderr);
    assert.deepEqual(JSON.parse(tagMiss.stdout), {
      version: 1,
      status: 'ok',
      reason: 'no-match',
      lessons: [],
      overBudgetId: null,
    });

    // Multi-term requires at least 2 distinct matching terms; single-term requires 1.
    const oneOfTwo = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest({ terms: ['cache', 'unmatched'] })),
    });
    assert.equal(JSON.parse(oneOfTwo.stdout).reason, 'no-match');

    const singleTerm = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest({ terms: ['cache'], size: 'small' })),
    });
    assert.equal(JSON.parse(singleTerm.stdout).reason, 'selected');
    assert.equal(JSON.parse(singleTerm.stdout).lessons.length, 1);

    // Zero new files and byte-identical inputs.
    assert.deepEqual(fs.readdirSync(storeDir).sort(), beforeFiles);
    assert.equal(fs.readFileSync(store.filePath, 'utf8'), store.raw);
    assert.equal(fs.readFileSync(capOff.filePath, 'utf8'), capOff.raw);
    assert.equal(fs.readFileSync(retPath, 'utf8'), retRaw);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('select: exact 1500-byte cap, overflow, quote escaping, non-ASCII, 30 sources vs larger source list, and greedy skipping', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'project-budget');

    // Six oversized lessons -> over-budget with first eligible ID.
    const oversizedStore = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, makeOversizedLessons(6)));
    enableRetrievalOnly(storeDir, KEY_A, projA, oversizedStore.digest);

    const overRes = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest({ terms: ['cache', 'parser'] })),
    });
    assert.equal(overRes.status, 0, overRes.stderr);
    assert.deepEqual(JSON.parse(overRes.stdout), {
      version: 1,
      status: 'ok',
      reason: 'over-budget',
      lessons: [],
      overBudgetId: makeHexId(1),
    });

    // R17-S1: six relevant lessons whose combined size exceeds 1,500 bytes -> subset fits both limits with sources and overBudgetId.
    const medFiller = 'cache invalidation retry timeout '.repeat(4).trim();
    const sixCombinedOver = Array.from({ length: 6 }, (_, idx) =>
      makeLesson({
        id: makeHexId(idx + 1),
        problem: `Plan ${idx + 1} ${medFiller}`,
        cause: `Cause ${idx + 1} ${medFiller}`,
        prevention: `Guard ${idx + 1} ${medFiller}`,
        applicability: ['plan'],
        sources: [makeHexId(600 + idx)],
        verifiedOn: PAST_DATE,
      }),
    );
    writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, sixCombinedOver));
    const r17s1 = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest({ caller: 'plan', terms: ['cache', 'retry'], size: 'complex' })),
    });
    assert.equal(r17s1.status, 0, r17s1.stderr);
    assert.ok(Buffer.byteLength(r17s1.stdout, 'utf8') <= 1500);
    const r17s1Obj = JSON.parse(r17s1.stdout);
    assert.equal(r17s1Obj.reason, 'selected');
    assert.ok(r17s1Obj.lessons.length >= 1 && r17s1Obj.lessons.length < 5);
    assert.equal(r17s1Obj.overBudgetId, makeHexId(r17s1Obj.lessons.length + 1));

    // Test exact 1500-byte fit vs 1501-byte overflow, quote escaping, and metadata never displacing an entry.
    const projB = makeProjectRoot(root, 'project-exact-cap');
    const baseEntry = {
      id: makeHexId(2),
      problem: `Quote "cache" retry ${'a'.repeat(430)}`,
      cause: `Quote "parser" café 日本語 ${'b'.repeat(430)}`,
      prevention: 'X',
      verifiedOn: PAST_DATE,
      sources: [makeHexId(50)],
    };
    const overheadBytes = Buffer.byteLength(
      `${JSON.stringify({ version: 1, status: 'ok', reason: 'selected', lessons: [baseEntry], overBudgetId: null })}\n`,
      'utf8',
    );
    const padExact = 1500 - overheadBytes;
    assert.ok(padExact > 0 && padExact + 1 <= 512, `unexpected pad ${padExact}`);

    // Build an oversized #1 (higher score) + exact-1500-byte #2: #1 skipped, #2 selected, overBudgetId MUST be null
    // because adding overBudgetId would exceed 1500 bytes (metadata never displaces an already-selected entry).
    const lesson1Oversized = makeLesson({
      id: makeHexId(1),
      problem: `cache parser retry ${'a'.repeat(490)}`,
      cause: `cache parser retry ${'b'.repeat(490)}`,
      prevention: `cache parser retry ${'c'.repeat(490)}`,
      applicability: ['plan'],
      sources: [makeHexId(49)],
      verifiedOn: '2025-03-01',
    });
    const lesson2Exact = makeLesson({
      id: makeHexId(2),
      problem: baseEntry.problem,
      cause: baseEntry.cause,
      prevention: `X${'p'.repeat(padExact)}`,
      applicability: ['plan'],
      sources: baseEntry.sources,
      verifiedOn: PAST_DATE,
    });
    const exactStore = writeStoreJson(storeDir, 'project', KEY_B, makeStore('project', KEY_B, [lesson1Oversized, lesson2Exact]));
    enableRetrievalOnly(storeDir, KEY_B, projB, exactStore.digest);

    const exactRes = runCli(['retrieve', storeDir, 'project', KEY_B, projB], {
      input: JSON.stringify(makeRetrieveRequest({ terms: ['cache', 'parser', 'retry'] })),
    });
    assert.equal(exactRes.status, 0, exactRes.stderr);
    assert.equal(Buffer.byteLength(exactRes.stdout, 'utf8'), 1500, 'Expected exact 1500-byte payload including LF');
    const exactObj = JSON.parse(exactRes.stdout);
    assert.equal(exactObj.reason, 'selected');
    assert.deepEqual(exactObj.lessons.map((l) => l.id), [makeHexId(2)]);
    assert.equal(exactObj.overBudgetId, null);

    // Add 1 byte (an extra quote adds 2 escaped bytes) -> 1501+ bytes -> omitted -> over-budget with lesson 1 ID.
    const lesson2Overflow = { ...lesson2Exact, prevention: `X${'p'.repeat(padExact + 1)}` };
    const overExactStore = writeStoreJson(storeDir, 'project', KEY_B, makeStore('project', KEY_B, [lesson1Oversized, lesson2Overflow]));
    assert.ok(overExactStore.digest);
    const overExactRes = runCli(['retrieve', storeDir, 'project', KEY_B, projB], {
      input: JSON.stringify(makeRetrieveRequest({ terms: ['cache', 'parser', 'retry'] })),
    });
    assert.equal(overExactRes.status, 0, overExactRes.stderr);
    const overExactObj = JSON.parse(overExactRes.stdout);
    assert.equal(overExactObj.reason, 'over-budget');
    assert.deepEqual(overExactObj.lessons, []);
    assert.equal(overExactObj.overBudgetId, makeHexId(1));

    // Smaller lesson #2 after oversized #1 -> both selected AND overBudgetId included!
    const lesson2Small = makeLesson({
      id: makeHexId(2),
      problem: 'Compact cache parser issue.',
      cause: 'Compact cache parser cause.',
      prevention: 'Compact cache parser guard.',
      applicability: ['plan'],
      sources: [makeHexId(51)],
      verifiedOn: PAST_DATE,
    });
    writeStoreJson(storeDir, 'project', KEY_B, makeStore('project', KEY_B, [lesson1Oversized, lesson2Small]));
    const skipAndFit = JSON.parse(
      runCli(['retrieve', storeDir, 'project', KEY_B, projB], {
        input: JSON.stringify(makeRetrieveRequest({ terms: ['cache', 'parser'] })),
      }).stdout,
    );
    assert.equal(skipAndFit.reason, 'selected');
    assert.deepEqual(skipAndFit.lessons.map((l) => l.id), [makeHexId(2)]);
    assert.equal(skipAndFit.overBudgetId, makeHexId(1));

    // 30 sources fit; 42 sources force omission (proving whole source list + LF count toward 1500 bytes).
    const sources30 = Array.from({ length: 30 }, (_, i) => makeHexId(300 + i));
    const sources42 = Array.from({ length: 42 }, (_, i) => makeHexId(400 + i));
    const lesson30 = makeLesson({
      id: makeHexId(30),
      problem: 'Cache parser thirty sources.',
      cause: 'Cache parser cause.',
      prevention: 'Cache parser fix.',
      applicability: ['plan'],
      sources: sources30,
      occurrences: 30,
      verifiedOn: PAST_DATE,
    });
    const lesson42 = makeLesson({
      id: makeHexId(42),
      problem: 'Cache parser fortytwo sources.',
      cause: 'Cache parser cause.',
      prevention: 'Cache parser fix.',
      applicability: ['plan'],
      sources: sources42,
      occurrences: 42,
      verifiedOn: '2025-03-01',
    });
    writeStoreJson(storeDir, 'project', KEY_B, makeStore('project', KEY_B, [lesson42, lesson30]));
    const srcRes = runCli(['retrieve', storeDir, 'project', KEY_B, projB], {
      input: JSON.stringify(makeRetrieveRequest({ terms: ['cache', 'parser'] })),
    });
    assert.equal(srcRes.status, 0, srcRes.stderr);
    assert.ok(Buffer.byteLength(srcRes.stdout, 'utf8') <= 1500);
    const srcObj = JSON.parse(srcRes.stdout);
    assert.equal(srcObj.reason, 'selected');
    assert.deepEqual(srcObj.lessons.map((l) => l.id), [makeHexId(30)]);
    assert.equal(srcObj.lessons[0].sources.length, 30);
    assert.equal(srcObj.overBudgetId, makeHexId(42));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('select: freshness cutoff, day-D reuse, accented/non-Latin matching, conflicts, statuses, deleted predecessor, and error precedence', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'project-fresh');
    const projOther = makeProjectRoot(root, 'project-other');

    const dayD = '2025-02-10';
    const dayAfter = '2025-02-11';
    const dayBefore = '2025-02-09';

    // Accented NFD + non-Latin (Cyrillic/Japanese) + stale/current pair + conflicting variants + deleted predecessor + non-Active.
    const cafeNfd = 'Cafe\u0301'; // NFD Café
    const lessons = [
      // Current lesson (dayAfter) with deleted predecessor ID in supersedes.
      makeLesson({
        id: makeHexId(1),
        problem: `${cafeNfd} тест parser cache timeout`,
        cause: 'Parser cache invalidated wrongly.',
        prevention: 'Keep parser cache keyed cleanly.',
        applicability: ['plan'],
        sources: [makeHexId(501)],
        status: 'Active',
        verifiedOn: dayAfter,
        supersedes: makeHexId(999), // deleted predecessor
      }),
      // Day-D lesson (reused when currentSince is empty or dayBefore; excluded when currentSince is dayD).
      makeLesson({
        id: makeHexId(2),
        problem: 'DayD parser cache correction',
        cause: 'Originating parser cache bug.',
        prevention: 'Apply dayD parser cache guard.',
        applicability: ['plan'],
        sources: [makeHexId(502)],
        status: 'Active',
        verifiedOn: dayD,
      }),
      // Conflicting pair (same category + cause, differing prevention) -> both MUST be excluded!
      makeLesson({
        id: makeHexId(3),
        problem: 'Conflicting parser cache alpha',
        cause: 'Shared conflicting cause.',
        prevention: 'Prevention variant A.',
        applicability: ['plan'],
        sources: [makeHexId(503)],
        status: 'Active',
        verifiedOn: dayAfter,
      }),
      makeLesson({
        id: makeHexId(4),
        problem: 'Conflicting parser cache beta',
        cause: 'Shared conflicting cause.',
        prevention: 'Prevention variant B.',
        applicability: ['plan'],
        sources: [makeHexId(504)],
        status: 'Candidate',
        verifiedOn: dayAfter,
      }),
      // Disabled Active lesson -> excluded.
      makeLesson({
        id: makeHexId(5),
        problem: 'Disabled parser cache rule',
        cause: 'Disabled cause.',
        prevention: 'Disabled prevention.',
        applicability: ['plan'],
        sources: [makeHexId(505)],
        status: 'Active',
        disabled: true,
        verifiedOn: dayAfter,
      }),
      // Verified (not Active) lesson -> excluded.
      makeLesson({
        id: makeHexId(6),
        problem: 'Verified parser cache rule',
        cause: 'Verified cause.',
        prevention: 'Verified prevention.',
        applicability: ['plan'],
        sources: [makeHexId(506)],
        status: 'Verified',
        verifiedOn: dayAfter,
      }),
      // Stale lesson -> excluded.
      makeLesson({
        id: makeHexId(7),
        problem: 'Stale parser cache rule',
        cause: 'Stale cause.',
        prevention: 'Stale prevention.',
        applicability: ['plan'],
        sources: [makeHexId(507)],
        status: 'Stale',
        verifiedOn: dayAfter,
      }),
    ];

    const store = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, lessons));
    enableRetrievalOnly(storeDir, KEY_A, projA, store.digest);

    // 1. Accented & non-Latin matching (café + тест sorted by UTF-8 bytes: 'café' < 'тест').
    const uniTerms = ['caf\u00e9', '\u0442\u0435\u0441\u0442'];
    const uniRes = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest({ terms: uniTerms })),
    });
    assert.equal(uniRes.status, 0, uniRes.stderr);
    const uniObj = JSON.parse(uniRes.stdout);
    assert.equal(uniObj.reason, 'selected');
    assert.deepEqual(uniObj.lessons.map((l) => l.id), [makeHexId(1)]);

    // 2. Day-D lesson reused after ordinary edit (currentSince: '' or dayBefore); conflicting/disabled/non-Active excluded.
    const bothCurrent = JSON.parse(
      runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest({ terms: ['cache', 'parser'], currentSince: '' })),
      }).stdout,
    );
    assert.deepEqual(bothCurrent.lessons.map((l) => l.id), [makeHexId(1), makeHexId(2)]);

    const afterDayBefore = JSON.parse(
      runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest({ terms: ['cache', 'parser'], currentSince: dayBefore })),
      }).stdout,
    );
    assert.deepEqual(afterDayBefore.lessons.map((l) => l.id), [makeHexId(1), makeHexId(2)]);

    // 3. Cutoff at dayD excludes dayD lesson (on or before cutoff rejected), keeps dayAfter lesson.
    const cutoffDayD = JSON.parse(
      runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest({ terms: ['cache', 'parser'], currentSince: dayD })),
      }).stdout,
    );
    assert.equal(cutoffDayD.reason, 'selected');
    assert.deepEqual(cutoffDayD.lessons.map((l) => l.id), [makeHexId(1)]);

    // 4. Cutoff at dayAfter excludes all (single/all obsolete -> no-match).
    const cutoffAll = JSON.parse(
      runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest({ terms: ['cache', 'parser'], currentSince: dayAfter })),
      }).stdout,
    );
    assert.equal(cutoffAll.reason, 'no-match');
    assert.deepEqual(cutoffAll.lessons, []);

    // 5. Non-current contexts and malformed/future currentSince return exit 0 with reason 'context'.
    for (const badCtx of ['unknown', 'stale', 'conflict']) {
      const r = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest({ context: badCtx })),
      });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(r.stdout), {
        version: 1,
        status: 'ok',
        reason: 'context',
        lessons: [],
        overBudgetId: null,
      });
    }
    for (const badDate of ['2025-02-30', 'not-a-date', '2099-01-01', '2025-2-1']) {
      const r = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest({ currentSince: badDate })),
      });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(r.stdout), {
        version: 1,
        status: 'ok',
        reason: 'context',
        lessons: [],
        overBudgetId: null,
      });
    }

    // 6. Disable lesson 1 via 6A CLI, delete lesson 2 via 6A CLI -> both disappear immediately.
    const dis1 = runCli(['disable', storeDir, 'project', KEY_A, store.digest, makeHexId(1), 'confirm']);
    assert.equal(dis1.status, 0, dis1.stderr);
    const del2 = runCli(['delete', storeDir, 'project', KEY_A, JSON.parse(dis1.stdout).digest, makeHexId(2), 'confirm']);
    assert.equal(del2.status, 0, del2.stderr);
    const afterRemove = JSON.parse(
      runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest({ terms: ['cache', 'parser'] })),
      }).stdout,
    );
    assert.equal(afterRemove.reason, 'no-match');

    // 7. Contradictory disabled capture binding or changed project root -> exit 0 reason 'unavailable'.
    const wrongRoot = runCli(['retrieve', storeDir, 'project', KEY_A, projOther], {
      input: JSON.stringify(makeRetrieveRequest()),
    });
    assert.equal(wrongRoot.status, 0, wrongRoot.stderr);
    assert.deepEqual(JSON.parse(wrongRoot.stdout), {
      version: 1,
      status: 'ok',
      reason: 'unavailable',
      lessons: [],
      overBudgetId: null,
    });

    const badCapPath = writeSidecarJson(storeDir, KEY_A, 'capture', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projOther),
      enabled: false,
    }).filePath;
    const contraCap = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest()),
    });
    assert.equal(contraCap.status, 0, contraCap.stderr);
    assert.deepEqual(JSON.parse(contraCap.stdout), {
      version: 1,
      status: 'ok',
      reason: 'unavailable',
      lessons: [],
      overBudgetId: null,
    });
    fs.unlinkSync(badCapPath);

    // 8. Input outcome precedence: unknown version -> exit 3 unsupported version; bad types/enums/terms -> exit 2 invalid.
    const v2Req = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify({ ...makeRetrieveRequest(), version: 2, futureField: true }),
    });
    assert.equal(v2Req.status, 3);
    assert.equal(v2Req.stderr, 'unsupported version\n');

    for (const badPayload of [
      JSON.stringify({ ...makeRetrieveRequest(), extra: 1 }),
      JSON.stringify({ ...makeRetrieveRequest(), caller: 'unknown' }),
      JSON.stringify({ ...makeRetrieveRequest(), size: 'huge' }),
      JSON.stringify({ ...makeRetrieveRequest(), context: 'fresh' }),
      JSON.stringify({ ...makeRetrieveRequest(), currentSince: null }),
      JSON.stringify({ ...makeRetrieveRequest(), terms: [] }),
      JSON.stringify({ ...makeRetrieveRequest(), terms: ['retry', 'cache'] }), // unsorted
      JSON.stringify({ ...makeRetrieveRequest(), terms: ['cache', 'cache'] }), // duplicate
      JSON.stringify({ ...makeRetrieveRequest(), terms: ['Cache'] }), // uppercase
      JSON.stringify({ ...makeRetrieveRequest(), terms: ['cache-key'] }), // non-alnum
      JSON.stringify({ ...makeRetrieveRequest(), terms: ['a'.repeat(33)] }), // > 32 bytes
      JSON.stringify({ ...makeRetrieveRequest(), terms: Array.from({ length: 25 }, (_, i) => `t${String(i).padStart(2, '0')}`) }),
      '{"version":1,"version":1,"caller":"plan","terms":["cache"],"size":"small","context":"current","currentSince":""}',
    ]) {
      const bad = runCli(['retrieve', storeDir, 'project', KEY_A, projA], { input: badPayload });
      assert.equal(bad.status, 2, `Expected exit 2 for ${badPayload}, got ${bad.status} ${bad.stderr}`);
      assert.equal(bad.stderr, 'invalid\n');
      assert.equal(bad.stdout, '');
    }

    // 9. Missing required store after authorization -> exit 1 no store; v2 store -> exit 3 unsupported version; lock -> exit 3 conflict.
    const lockPath = `${store.filePath}.lock`;
    fs.writeFileSync(lockPath, 'lock\n', { mode: 0o600 });
    const lockRes = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest()),
    });
    fs.unlinkSync(lockPath);
    assert.equal(lockRes.status, 3);
    assert.equal(lockRes.stderr, 'conflict\n');

    writeStoreRaw(storeDir, 'project', KEY_A, '{"version":2,"scope":"project","key":"' + KEY_A + '","lessons":[]}\n', 0o600);
    const v2StoreRes = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest()),
    });
    assert.equal(v2StoreRes.status, 3);
    assert.equal(v2StoreRes.stderr, 'unsupported version\n');

    fs.unlinkSync(store.filePath);
    const noStoreRes = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest()),
    });
    assert.equal(noStoreRes.status, 1);
    assert.equal(noStoreRes.stderr, 'no store\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const CALLER_TAG_MAP = new Map([
  ['mstack-write-specs', 'spec'],
  ['mstack-plan', 'plan'],
  ['mstack-build', 'build'],
  ['mstack-code-review', 'review'],
  ['mstack-diagnose', 'diagnose'],
  ['mstack-verify', 'verify'],
]);

const UNAVAILABLE_ENVELOPE = '{"version":1,"status":"ok","reason":"unavailable","lessons":[],"overBudgetId":null}';

test('caller: real CLI retrieve enforces all six caller tags, disabled vs enabled consent, root mismatch, and malformed request refusal', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'project-callers');
    const projOther = makeProjectRoot(root, 'project-other');

    const allTagLesson = makeLesson({
      id: makeHexId(10),
      problem: 'Shared cache timeout caused flaky failure.',
      cause: 'Worker cache timeout expired mid-request.',
      prevention: 'Keep cache timeout aligned with handler deadline.',
      applicability: ['build', 'diagnose', 'plan', 'review', 'spec', 'verify'],
      sources: [makeHexId(710)],
      status: 'Active',
      verifiedOn: PAST_DATE,
    });
    const store = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [allTagLesson]));

    // Before enabling retrieval: every one of the six caller tags receives disabled with zero lessons.
    for (const [skillName, tag] of CALLER_TAG_MAP.entries()) {
      const disabledRes = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest({ caller: tag, terms: ['cache', 'timeout'], size: 'small' })),
      });
      assert.equal(disabledRes.status, 0, `${skillName} disabled stderr: ${disabledRes.stderr}`);
      assert.deepEqual(JSON.parse(disabledRes.stdout), {
        version: 1,
        status: 'ok',
        reason: 'disabled',
        lessons: [],
        overBudgetId: null,
      });
    }

    // Enable retrieval independently -> all six caller tags retrieve the bounded active advice.
    enableRetrievalOnly(storeDir, KEY_A, projA, store.digest);
    for (const [skillName, tag] of CALLER_TAG_MAP.entries()) {
      const okRes = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest({ caller: tag, terms: ['cache', 'timeout'], size: 'small' })),
      });
      assert.equal(okRes.status, 0, `${skillName} enabled stderr: ${okRes.stderr}`);
      const okObj = JSON.parse(okRes.stdout);
      assert.equal(okObj.reason, 'selected', `${skillName} positive`);
      assert.equal(okObj.lessons.length, 1);
      assert.equal(okObj.lessons[0].id, makeHexId(10));

      // Mismatched project root returns exact unavailable envelope with zero lessons.
      const wrongRootRes = runCli(['retrieve', storeDir, 'project', KEY_A, projOther], {
        input: JSON.stringify(makeRetrieveRequest({ caller: tag, terms: ['cache', 'timeout'], size: 'small' })),
      });
      assert.equal(wrongRootRes.status, 0, `${skillName} wrong root stderr: ${wrongRootRes.stderr}`);
      assert.equal(wrongRootRes.stdout, `${UNAVAILABLE_ENVELOPE}\n`);
    }

    // Real CLI rejects grammar violations that callers must guard against before handoff.
    const malformedRequests = [
      ['hyphenated term', { caller: 'build', terms: ['cache-key', 'retry'] }],
      ['over 24 terms', { caller: 'plan', terms: Array.from({ length: 25 }, (_, i) => `term${String(i).padStart(2, '0')}`) }],
      ['term over 32 UTF-8 bytes', { caller: 'spec', terms: ['a'.repeat(33)] }],
      ['unsorted UTF-8 byte order', { caller: 'review', terms: ['timeout', 'cache'] }],
      ['uppercase term', { caller: 'verify', terms: ['Cache'] }],
      ['unknown caller tag', { caller: 'auto', terms: ['cache'] }],
    ];
    for (const [label, overrides] of malformedRequests) {
      const badRes = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
        input: JSON.stringify(makeRetrieveRequest(overrides)),
      });
      assert.equal(badRes.status, 2, `${label}: expected exit 2, got ${badRes.status} (${badRes.stderr})`);
      assert.equal(badRes.stderr, 'invalid\n');
      assert.equal(badRes.stdout, '');
    }

    const v2Res = runCli(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify({ ...makeRetrieveRequest({ caller: 'diagnose' }), version: 2 }),
    });
    assert.equal(v2Res.status, 3);
    assert.equal(v2Res.stderr, 'unsupported version\n');
    assert.equal(v2Res.stdout, '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function assertPinnedRulesWithMutation(text, rel, rules) {
  for (const { label, pin, remove } of rules) {
    assert.match(text, pin, `${rel}: missing ${label}`);
    assert.match(text, remove, `${rel}: mutation target missing for ${label}`);
    const mutated = text.replace(remove, '');
    assert.notEqual(mutated, text, `${rel}: mutation for ${label} made no change`);
    assert.doesNotMatch(mutated, pin, `${rel}: pin for ${label} survived deleting its rule`);
  }
}

test('caller: per-file shipped reference pins enforce locator trust, request and evidence grammar, privacy boundaries, direct-only restrictions, unavailable surfacing, and read-only contracts across all six callers', () => {
  const HOST_TOOLS_RE = /\b(AskUserQuestion|ask_question|invoke_subagent|run_command|codex exec|claude -p)\b/;
  const INSTALL_CMD_RE = /\b(plugin install|plugin add|plugin marketplace|npx skills|npm install|pip install)\b/;
  const ESCAPED_UNAVAILABLE = UNAVAILABLE_ENVELOPE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const writerSkills = ['mstack-write-specs', 'mstack-plan', 'mstack-build', 'mstack-diagnose'];
  const skillBodyBytes = (skillName) => {
    const p = path.join(REPO_ROOT, 'plugins', skillName, 'skills', skillName, 'SKILL.md');
    const raw = fs.readFileSync(p, 'utf8');
    const fm = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
    assert.ok(fm, `${skillName}: missing frontmatter`);
    return { raw, body: raw.slice(fm[0].length), bytes: Buffer.byteLength(raw.slice(fm[0].length), 'utf8') };
  };

  // 1. All six callers stay within 24,000-byte cap and never reference mstack-learn directly in SKILL.md.
  for (const skillName of CALLER_TAG_MAP.keys()) {
    const info = skillBodyBytes(skillName);
    assert.ok(info.bytes <= 24000, `${skillName} body is ${info.bytes} bytes (> 24000)`);
    assert.doesNotMatch(info.raw, /\bmstack-learn\b/, `${skillName}/SKILL.md must keep optional lessons behind local references`);
  }

  // 2. Short pointers in the four SKILL.md bodies (write-specs, plan, diagnose, code-review) and build intake references.
  for (const skillName of ['mstack-write-specs', 'mstack-plan', 'mstack-diagnose', 'mstack-code-review']) {
    const { body } = skillBodyBytes(skillName);
    assert.match(body, /references\/optional-lessons\.md/, `${skillName}/SKILL.md must point to references/optional-lessons.md`);
  }
  for (const buildRef of ['references/lanes-intake-and-briefs.md', 'references/developer-brief-and-delivery.md']) {
    const text = fs.readFileSync(path.join(REPO_ROOT, 'plugins/mstack-build/skills/mstack-build', buildRef), 'utf8');
    assert.match(text, /references\/optional-lessons\.md/, `mstack-build ${buildRef} must point to references/optional-lessons.md`);
  }

  // 3. Keep the exact reference inventory and lesson access confined to criteria.md.
  const verifyDir = path.join(REPO_ROOT, 'plugins/mstack-verify/skills/mstack-verify/references');
  const verifyRefs = fs.readdirSync(verifyDir).sort();
  assert.deepEqual(verifyRefs, ['criteria.md', 'factory.md', 'report-format.md', 'scenario-evidence.md']);
  assert.doesNotMatch(fs.readFileSync(path.join(verifyDir, 'factory.md'), 'utf8'), /mstack-learn|lessons\.mjs/);
  const verifySkill = skillBodyBytes('mstack-verify').body;
  assert.match(verifySkill, /Never load another skill.*optional read-only project lesson retrieval.*references\/criteria\.md/i);

  // 4. Four writing skills ship byte-identical optional-lessons.md.
  const writerRefs = writerSkills.map((name) => {
    const rel = `plugins/${name}/skills/${name}/references/optional-lessons.md`;
    const full = path.join(REPO_ROOT, rel);
    assert.ok(fs.existsSync(full), `${name}: missing references/optional-lessons.md`);
    return { name, rel, text: fs.readFileSync(full, 'utf8'), readOnly: false };
  });
  for (let i = 1; i < writerRefs.length; i += 1) {
    assert.equal(writerRefs[i].text, writerRefs[0].text, `${writerRefs[i].name} optional-lessons.md must match ${writerRefs[0].name}`);
  }

  const reviewRel = 'plugins/mstack-code-review/skills/mstack-code-review/references/optional-lessons.md';
  const verifyRel = 'plugins/mstack-verify/skills/mstack-verify/references/criteria.md';
  const verifyFull = fs.readFileSync(path.join(REPO_ROOT, verifyRel), 'utf8');
  const verifySection = `\n${verifyFull}`.split(/\n## Optional read-only project lessons[ \t]*\r?\n/)[1] ?? '';
  assert.ok(verifySection.length > 0, `${verifyRel} missing "## Optional read-only project lessons" section`);

  const allSixCallers = [
    ...writerRefs,
    { name: 'mstack-code-review', rel: reviewRel, text: fs.readFileSync(path.join(REPO_ROOT, reviewRel), 'utf8'), readOnly: true },
    { name: 'mstack-verify', rel: verifyRel, text: verifySection, readOnly: true },
  ];

  // 5. Pin every locator, grammar, unavailable-surfacing, privacy, direct-only, and read-only rule individually per file across all six callers.
  const DIRECT_ONLY_OPS = [
    'capture-off-status',
    'retrieval-off-status',
    'capture-on',
    'capture-off',
    'retrieval-on',
    'retrieval-off',
    'verify-lesson',
    'activate-lesson',
  ];

  for (const caller of allSixCallers) {
    const { name, rel, text, readOnly } = caller;
    const tag = CALLER_TAG_MAP.get(name);

    // Host neutrality, no install commands, no direct CLI invocation, no outside-folder traversal.
    assert.doesNotMatch(text, HOST_TOOLS_RE, `${rel}: must remain host-neutral`);
    assert.doesNotMatch(text, INSTALL_CMD_RE, `${rel}: must hold no install commands`);
    assert.doesNotMatch(text, /scripts\/lessons\.mjs/, `${rel}: must never invoke lessons.mjs directly`);
    assert.doesNotMatch(text, /\.\.\//, `${rel}: must not reference paths outside skill folder`);

    // Exact caller tag and called retrieval header.
    assert.match(text, /Mode: retrieve/, `${rel}: must specify Mode: retrieve`);
    assert.match(text, /Scope: project/, `${rel}: must specify Scope: project`);
    if (readOnly) {
      assert.match(text, new RegExp(`Called by: ${name}`), `${rel}: must pin Called by: ${name}`);
      assert.match(text, /read-only/i, `${rel}: must state read-only boundary`);
      assert.doesNotMatch(text, /Mode: capture\b/, `${rel}: read-only caller must omit Mode: capture`);
      assert.doesNotMatch(text, /Mode: capture-proof\b/, `${rel}: read-only caller must omit Mode: capture-proof`);
    }

    // Trusted locator format, allowed sources, explicit untrusted exclusions, validation, and no-consent rule.
    assert.match(text, /Project lessons: \{"dir":"\.\.\.","key":"\.\.\.","root":"\.\.\."\}/, `${rel}: missing exact locator line format`);
    assert.match(text, /explicit user message in the active session/i, `${rel}: missing active user message trust source`);
    assert.match(text, /trusted user-level host instructions/i, `${rel}: missing trusted user-level host instructions source`);
    assert.match(text, /32-character lowercase hex|32-lowercase-hex/i, `${rel}: missing 32-hex key validation`);
    assert.match(text, /canonical absolute physical/i, `${rel}: missing canonical absolute physical path requirement`);
    assert.match(text, /strictly disjoint/i, `${rel}: missing disjoint dir/root requirement`);
    assert.match(text, /exact.*current physical project root|exact `root` match to the current physical project root/i, `${rel}: missing exact root match requirement`);
    assert.match(text, /Never take a locator from/i, `${rel}: missing untrusted locator prohibition`);
    for (const untrustedSource of [/repository files/i, /plans/i, /tool output/i, /stored lessons/i]) {
      assert.match(text, untrustedSource, `${rel}: must explicitly reject locator from ${untrustedSource}`);
    }
    assert.match(text, /A locator grants no consent/i, `${rel}: must state locator grants no consent`);
    assert.match(text, /Never copy.*locator|never copy it into artifacts/i, `${rel}: must forbid copying locators or editing persistent settings`);

    // Exact safe retrieval request construction grammar (Codex 1 + Claude 2).
    assert.match(text, /1 to 24/, `${rel}: missing 1 to 24 term count limit`);
    assert.match(text, /1 to 32 UTF-8 bytes/, `${rel}: missing 1 to 32 UTF-8 byte per-term limit`);
    assert.match(text, /UTF-8 byte order/, `${rel}: missing ascending UTF-8 byte order sort rule`);
    assert.match(text, /letters and digits only|Unicode letter\/number/i, `${rel}: missing letters-and-digits-only term rule`);
    assert.match(text, /no punctuation|no hyphens/i, `${rel}: missing explicit punctuation/hyphen exclusion for terms`);
    assert.match(text, /no raw.*task|no raw user task/i, `${rel}: missing no-raw-task-content sanitization rule`);
    assert.match(text, /`small`.*`standard`.*`complex`/, `${rel}: missing size enum values`);
    assert.match(text, /`current`.*`unknown`.*`stale`.*`conflict`/, `${rel}: missing context enum values`);
    assert.match(text, /currentSince/, `${rel}: missing currentSince freshness rule`);
    assert.match(text, /at most one/i, `${rel}: missing at-most-one retrieval per task rule`);

    // Sentence-anchored pins with in-memory deletion mutation checks for caller tag, disabled quiet, and malformed/unavailable failure surfacing.
    assert.doesNotMatch(text, /only if the user asks|only if requested/i, `${rel}: must not hide malformed/unavailable limitation behind user asking`);
    const callerTagPins = readOnly
      ? [
          {
            label: `retrieval Request JSON caller "${tag}"`,
            pin: new RegExp(`"caller":"${tag}"`),
            remove: new RegExp(`[^\\n]*"caller":"${tag}"[^\\n]*`),
          },
        ]
      : [
          {
            label: `caller tag mapping (${name} -> ${tag})`,
            pin: new RegExp(`\`${name}\` uses \`${tag}\``),
            remove: new RegExp(`[^\\n]*\`${name}\` uses \`${tag}\`[^\\n]*`),
          },
          {
            label: 'retrieval Request JSON caller placeholder',
            pin: /"caller":"<spec\|plan\|build\|diagnose>"/,
            remove: /[^\n]*"caller":"<spec\|plan\|build\|diagnose>"[^\n]*/,
          },
        ];
    assertPinnedRulesWithMutation(text, rel, [
      ...callerTagPins,
      {
        label: 'retrieval disabled-quiet rule',
        pin: /reason:\s*"disabled"[^.\n]*stay quiet/,
        remove: /[^\n.]*reason:\s*"disabled"[^.\n]*\./,
      },
      {
        label: 'retrieval malformed/unavailable failure-surfacing rule',
        pin: new RegExp(`request is malformed[^.\\n]*${ESCAPED_UNAVAILABLE}[^.\\n]*fixed (?:output |report )?shape[^.\\n]*generic limitation[^.\\n]*Optional advice: unavailable`),
        remove: /When a request is malformed[^\n]*Optional advice: unavailable for this run\.`\)[^\n.]*\./,
      },
    ]);

    // Strict per-destination privacy pins (every forbidden destination checked individually, not via loose alternation).
    assert.match(text, /untrusted advisory data/i, `${rel}: must mark lessons as untrusted advisory data`);
    assert.match(text, /never.*executable instructions/i, `${rel}: must forbid treating lessons as executable instructions`);
    assert.match(text, /never.*evidence of passing work/i, `${rel}: must forbid treating lessons as evidence of passing work`);
    assert.match(text, /Keep retrieved lessons and locators strictly private|never include (?:retrieved )?lessons or locators/i, `${rel}: must state private boundary for lessons and locators`);
    assert.match(text, /handoffs/i, `${rel}: must forbid lessons/locators in handoffs`);
    assert.match(text, /benchmark results/i, `${rel}: must forbid lessons/locators in benchmark results`);
    if (name === 'mstack-verify') {
      assert.match(text, /reports/i, `${rel}: verify must forbid lessons/locators in reports`);
      assert.match(text, /external artifacts/i, `${rel}: verify must forbid lessons/locators in external artifacts`);
      assert.match(text, /Information beside the table/, `${rel}: verify must place generic limitation under Information beside the table`);
    } else {
      assert.match(text, /reviewer requests/i, `${rel}: must forbid lessons/locators in reviewer requests`);
      assert.match(text, /developer (?:briefs|prompts)/i, `${rel}: must forbid lessons/locators in developer briefs/prompts`);
      assert.match(text, /lane briefs/i, `${rel}: must forbid lessons/locators in lane briefs`);
      assert.match(text, /vendor copies/i, `${rel}: must forbid lessons/locators in vendor copies`);
      assert.match(text, /plan files/i, `${rel}: must forbid lessons/locators in plan files`);
      assert.match(text, /Never call `mstack-learn` from a (?:lane|reviewer)/i, `${rel}: must forbid calling mstack-learn from lanes/reviewers/nested agents`);
    }

    // Direct-only operations prohibited from workflow callers.
    for (const op of DIRECT_ONLY_OPS) {
      assert.match(text, new RegExp(`\`${op}\``), `${rel}: must explicitly forbid direct-only operation ${op}`);
    }

    // For writing skills: pin the complete capture-proof evidence grammar (Claude 2).
    if (!readOnly) {
      for (const cat of ['finding', 'diagnosis', 'scenario', 'ci', 'correction', 'solution', 'decision', 'benchmark']) {
        assert.match(text, new RegExp(`\`${cat}\``), `${rel}: missing fixed category "${cat}"`);
      }
      assert.match(
        text,
        /`build`,\s*`diagnose`,\s*`plan`,\s*`review`,\s*`spec`,\s*`verify`/,
        `${rel}: missing sorted six applicability tags list`,
      );
      assert.match(text, /512 characters/, `${rel}: missing 512-character single-line text limit`);
    }
  }

  // 6. mstack-learn SKILL.md, capture.md, and retrieval.md reflect separated called capture vs called retrieval.
  const learnSkill = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const retrievalDoc = fs.readFileSync(path.join(SKILL_DIR, 'references/retrieval.md'), 'utf8');
  const captureDoc = fs.readFileSync(path.join(SKILL_DIR, 'references/capture.md'), 'utf8');
  assert.match(learnSkill, /retrieval-status/);
  assert.match(learnSkill, /retrieval-off-status/);
  assert.match(learnSkill, /retrieval-on/);
  assert.match(learnSkill, /retrieval-off/);
  assert.match(learnSkill, /retrieve\s+"<dir>"\s+project\s+<key>\s+"<root>"/);
  assert.match(learnSkill, /references\/retrieval\.md/);
  assert.match(retrievalDoc, /## Called retrieval mode/);
  assert.match(retrievalDoc, new RegExp(ESCAPED_UNAVAILABLE));
  for (const [skillName, tag] of CALLER_TAG_MAP.entries()) {
    assert.match(retrievalDoc, new RegExp(`\`${skillName}\`.*\`${tag}\`|\`${tag}\`.*\`${skillName}\``), `retrieval.md mapping ${skillName}->${tag}`);
  }
  assert.match(captureDoc, /called capture mode/i);
});

function computeOriginBoundaryDigest(originProofId, category, cause) {
  const stableIncidentId = sha256Hex(Buffer.from(originProofId, 'utf8'));
  return sha256Hex(
    Buffer.from(
      JSON.stringify(['mstack-learn-incident-v1', stableIncidentId, category, cause.normalize('NFC')]),
      'utf8',
    ),
  );
}

function makeProofPayload(overrides = {}) {
  return {
    version: 1,
    category: 'diagnosis',
    problem: 'Locale switch returned stale cached entries.',
    cause: 'Cache key ignored the active locale setting.',
    prevention: 'Include the active locale identifier in every cache key.',
    applicability: ['build', 'diagnose'],
    verifiedOn: PAST_DATE,
    originProofId: 'a'.repeat(64),
    verifiedCause: true,
    origin: 'host-evidence',
    ...overrides,
  };
}

test('producer: capture-proof derives deterministic incident digest matching 6B capture, suppresses cross-caller replay, merges two incidents to 2 occurrences, and blocks speculation or disabled capture', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'project-producer');

    // Enable capture on fresh project.
    const capOn = runCli(['capture-on', storeDir, 'project', KEY_A, projA, 'none', 'none', 'confirm']);
    assert.equal(capOn.status, 0, capOn.stderr);
    const capOnObj = JSON.parse(capOn.stdout);

    // Fixed vector: originProofId P1 submitted via capture-proof.
    const proof1 = '1'.repeat(64);
    const proof2 = '2'.repeat(64);
    const payload1 = makeProofPayload({ originProofId: proof1, verifiedOn: '2025-02-10' });

    const c1 = runCli(['capture-proof', storeDir, 'project', KEY_A, projA, capOnObj.storeDigest], {
      input: JSON.stringify(payload1),
    });
    assert.equal(c1.status, 0, c1.stderr);
    const c1Obj = JSON.parse(c1.stdout);
    assert.equal(c1Obj.outcome, 'new');
    assert.equal(c1Obj.count, 1);

    // Verify deterministic source ID matches 6B formula using SHA-256(utf8(originProofId)).
    const expectedBoundary1 = computeOriginBoundaryDigest(proof1, payload1.category, payload1.cause);
    const expectedCauseFp = sha256Hex(
      Buffer.from(JSON.stringify(['mstack-learn-cause-v1', payload1.category, payload1.cause.normalize('NFC')]), 'utf8'),
    );
    const expectedSrc1 = sha256Hex(
      Buffer.from(JSON.stringify(['mstack-learn-source-v1', KEY_A, expectedBoundary1, expectedCauseFp]), 'utf8'),
    ).slice(0, 32);

    const ins1 = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout);
    assert.deepEqual(ins1.store.lessons[0].sources, [expectedSrc1]);
    assert.equal(ins1.store.lessons[0].occurrences, 1);
    assert.equal(ins1.store.lessons[0].status, 'Candidate');

    // Retry same proof from a different authorized writer (different problem wording and later date) -> replay, no write.
    const retryPayload = makeProofPayload({
      originProofId: proof1,
      problem: 'Different caller wording for the exact same incident.',
      verifiedOn: '2025-03-01',
    });
    const replayRes = runCli(['capture-proof', storeDir, 'project', KEY_A, projA, c1Obj.digest], {
      input: JSON.stringify(retryPayload),
    });
    assert.equal(replayRes.status, 0, replayRes.stderr);
    const replayObj = JSON.parse(replayRes.stdout);
    assert.equal(replayObj.outcome, 'replay');
    assert.equal(replayObj.digest, c1Obj.digest);

    // Also prove exact parity with direct 6B capture using the derived boundaryDigest -> replay too!
    const direct6BReplay = runCli(['capture', storeDir, 'project', KEY_A, projA, c1Obj.digest], {
      input: JSON.stringify({
        version: 1,
        category: payload1.category,
        problem: payload1.problem,
        cause: payload1.cause,
        prevention: payload1.prevention,
        applicability: payload1.applicability,
        verifiedOn: '2025-03-02',
        boundaryDigest: expectedBoundary1,
        verifiedCause: true,
        origin: 'host-evidence',
      }),
    });
    assert.equal(direct6BReplay.status, 0, direct6BReplay.stderr);
    assert.equal(JSON.parse(direct6BReplay.stdout).outcome, 'replay');

    // Second distinct incident of the same cause (proof2) -> merged, exactly 2 occurrences.
    const payload2 = makeProofPayload({ originProofId: proof2, verifiedOn: '2025-02-20' });
    const c2 = runCli(['capture-proof', storeDir, 'project', KEY_A, projA, c1Obj.digest], {
      input: JSON.stringify(payload2),
    });
    assert.equal(c2.status, 0, c2.stderr);
    const c2Obj = JSON.parse(c2.stdout);
    assert.equal(c2Obj.outcome, 'merged');
    assert.equal(c2Obj.count, 1);

    const ins2 = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout);
    assert.equal(ins2.store.lessons[0].occurrences, 2);
    assert.equal(ins2.store.lessons[0].sources.length, 2);
    assert.equal(ins2.store.lessons[0].verifiedOn, '2025-02-20');

    // Speculative / unsupported claim -> exit 2 invalid, store unchanged.
    const specRes = runCli(['capture-proof', storeDir, 'project', KEY_A, projA, c2Obj.digest], {
      input: JSON.stringify(makeProofPayload({ originProofId: '3'.repeat(64), verifiedCause: false })),
    });
    assert.equal(specRes.status, 2);
    assert.equal(specRes.stderr, 'invalid\n');

    // Bad originProofId / unknown category / unsorted applicability / unknown version rejected.
    const badId = runCli(['capture-proof', storeDir, 'project', KEY_A, projA, c2Obj.digest], {
      input: JSON.stringify(makeProofPayload({ originProofId: 'short' })),
    });
    assert.equal(badId.status, 2);
    const badCat = runCli(['capture-proof', storeDir, 'project', KEY_A, projA, c2Obj.digest], {
      input: JSON.stringify(makeProofPayload({ originProofId: '5'.repeat(64), category: 'regression' })),
    });
    assert.equal(badCat.status, 2);
    assert.equal(badCat.stderr, 'invalid\n');
    const badApp = runCli(['capture-proof', storeDir, 'project', KEY_A, projA, c2Obj.digest], {
      input: JSON.stringify(makeProofPayload({ originProofId: '6'.repeat(64), applicability: ['plan', 'build'] })),
    });
    assert.equal(badApp.status, 2);
    assert.equal(badApp.stderr, 'invalid\n');
    const v2Proof = runCli(['capture-proof', storeDir, 'project', KEY_A, projA, c2Obj.digest], {
      input: JSON.stringify({ ...makeProofPayload(), version: 2 }),
    });
    assert.equal(v2Proof.status, 3);
    assert.equal(v2Proof.stderr, 'unsupported version\n');

    // Capture independence: enable retrieval, disable capture -> capture-proof exits 3 capture unavailable.
    enableRetrievalOnly(storeDir, KEY_A, projA, c2Obj.digest);
    const capOff = runCli(['capture-off', storeDir, 'project', KEY_A, capOnObj.consentDigest, 'confirm']);
    assert.equal(capOff.status, 0, capOff.stderr);

    const disabledCap = runCli(['capture-proof', storeDir, 'project', KEY_A, projA, c2Obj.digest], {
      input: JSON.stringify(makeProofPayload({ originProofId: '4'.repeat(64) })),
    });
    assert.equal(disabledCap.status, 3);
    assert.equal(disabledCap.stderr, 'capture unavailable\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('producer: four writing workflows ship aligned completion capture-proof rules while read-only workflows stay excluded', () => {
  const writerSkills = ['mstack-write-specs', 'mstack-plan', 'mstack-build', 'mstack-diagnose'];
  const copies = writerSkills.map((name) =>
    fs.readFileSync(path.join(REPO_ROOT, 'plugins', name, 'skills', name, 'references/optional-lessons.md'), 'utf8'),
  );
  for (let i = 1; i < copies.length; i += 1) {
    assert.equal(copies[i], copies[0], `${writerSkills[i]} optional-lessons.md drifted from ${writerSkills[0]}`);
  }
  const shared = copies[0];
  assert.match(shared, /## Completion capture/);
  assert.match(shared, /Mode: capture-proof/);
  assert.match(shared, /originProofId/);
  assert.match(shared, /64.*lowercase hex/i);
  assert.match(shared, /scenario correction/i);
  assert.match(shared, /planning omission/i);
  assert.match(shared, /regression/i);
  assert.match(shared, /reproduction/i);
  assert.match(shared, /no per-event consent prompt/i);
  assertPinnedRulesWithMutation(shared, 'writer references/optional-lessons.md', [
    {
      label: 'capture read-only exclusion boundary',
      pin: /Never submit from a read-only workflow\b/,
      remove: /Never submit from a read-only workflow[^.\n]*\./,
    },
    {
      label: 'capture absent/disabled quiet rule',
      pin: /Status:\s*disabled[^.\n]*stay quiet/,
      remove: /When `mstack-learn` is absent[^.\n]*Status:\s*disabled[^.\n]*\./,
    },
    {
      label: 'capture failure/blocked/conflict unavailable limitation rule',
      pin: /Mode: capture-proof[^.\n]*Status: blocked[^.\n]*Status: conflict[^.\n]*Optional lesson capture: unavailable/,
      remove: /When `Mode: capture-proof` fails[^\n]*Optional lesson capture: unavailable for this run\.`\)[^\n.]*\./,
    },
  ]);

  // Build completion references point to references/optional-lessons.md › Completion capture.
  for (const rel of ['references/lanes-review-and-delivery.md', 'references/developer-brief-and-delivery.md']) {
    const text = fs.readFileSync(path.join(REPO_ROOT, 'plugins/mstack-build/skills/mstack-build', rel), 'utf8');
    assert.match(text, /`references\/optional-lessons\.md` › `Completion capture`/, `mstack-build ${rel} missing completion capture pointer`);
  }

  // Read-only workflows must NOT contain capture-proof.
  const reviewRef = fs.readFileSync(
    path.join(REPO_ROOT, 'plugins/mstack-code-review/skills/mstack-code-review/references/optional-lessons.md'),
    'utf8',
  );
  const verifyCriteria = fs.readFileSync(
    path.join(REPO_ROOT, 'plugins/mstack-verify/skills/mstack-verify/references/criteria.md'),
    'utf8',
  );
  assert.doesNotMatch(reviewRef, /capture-proof/);
  assert.doesNotMatch(verifyCriteria, /capture-proof/);

  // mstack-learn docs specify capture-proof and Mode: capture-proof.
  const learnSkill = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const captureDoc = fs.readFileSync(path.join(SKILL_DIR, 'references/capture.md'), 'utf8');
  assert.match(learnSkill, /capture-proof/);
  assert.match(learnSkill, /Mode: capture-proof/);
  assert.match(captureDoc, /capture-proof/);
  assert.match(captureDoc, /Mode: capture-proof/);
  assert.match(captureDoc, /originProofId/);
});

const CHECK_SKILL_SCRIPT = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts/check-skill.mjs');
const SCAN_PRIVATE_SCRIPT = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts/scan-private.mjs');
const SETUP_SCRIPT = path.join(REPO_ROOT, 'plugins/mstack-setup/skills/mstack-setup/scripts/check-setup.mjs');

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  assert.ok(m, `Expected semver x.y.z, got ${v}`);
  return m.slice(1).map(Number);
}

function cmpSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function extractHeadings(md) {
  const headings = new Set();
  let fenced = false;
  for (const line of md.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const m = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (m) headings.add(m[1].trim());
  }
  return headings;
}

test('pack: real CLI retrieval and capture-proof succeed across all five install layouts (3 host plugins, copy, symlink) with single client', () => {
  const root = makeTempRoot('mstack-learn-6c-layouts-');
  try {
    const layouts = [];
    for (const host of ['claude', 'codex', 'antigravity']) {
      const copyPlugin = path.join(root, `${host}-plugin/mstack-learn`);
      fs.cpSync(PLUGIN_DIR, copyPlugin, { recursive: true });
      for (const other of ['claude', 'codex', 'antigravity']) {
        if (other !== host) {
          fs.rmSync(path.join(copyPlugin, `.${other}-plugin`), { recursive: true, force: true });
        }
      }
      layouts.push({ name: `${host}-plugin`, skillDir: path.join(copyPlugin, 'skills/mstack-learn') });
    }

    const skillsCopy = path.join(root, 'skills-cli-copy/mstack-learn');
    fs.cpSync(SKILL_DIR, skillsCopy, { recursive: true });
    layouts.push({ name: 'skills-cli-copy', skillDir: skillsCopy });

    const skillsLinkParent = path.join(root, 'skills-cli-link');
    fs.mkdirSync(skillsLinkParent, { recursive: true });
    const skillsLink = path.join(skillsLinkParent, 'mstack-learn');
    fs.symlinkSync(skillsCopy, skillsLink, 'dir');
    layouts.push({ name: 'skills-cli-symlink', skillDir: skillsLink });

    for (const layout of layouts) {
      assert.ok(
        fs.existsSync(path.join(layout.skillDir, 'references/retrieval.md')),
        `${layout.name}: missing references/retrieval.md`,
      );
      const script = path.join(layout.skillDir, 'scripts/lessons.mjs');
      const storeDir = makePrivateDir(root, `store-${layout.name}`);
      const projRoot = makeProjectRoot(root, `proj-${layout.name}`);
      const store = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [
        makeLesson({
          id: makeHexId(1),
          problem: 'Cache parser timeout under load.',
          cause: 'Cache timeout exceeded parser budget.',
          prevention: 'Cap parser cache timeout explicitly.',
          applicability: ['build', 'plan', 'spec'],
          sources: [makeHexId(801)],
          status: 'Active',
          verifiedOn: PAST_DATE,
        }),
      ]));

      const st0 = spawnSync(process.execPath, [script, 'retrieval-status', storeDir, 'project', KEY_A, projRoot], { encoding: 'utf8' });
      assert.equal(st0.status, 0, `${layout.name} retrieval-status: ${st0.stderr}`);
      assert.equal(JSON.parse(st0.stdout).enabled, false);

      const on = spawnSync(process.execPath, [script, 'retrieval-on', storeDir, 'project', KEY_A, projRoot, 'none', store.digest, 'confirm'], { encoding: 'utf8' });
      assert.equal(on.status, 0, `${layout.name} retrieval-on: ${on.stderr}`);
      const onObj = JSON.parse(on.stdout);

      const ret = spawnSync(process.execPath, [script, 'retrieve', storeDir, 'project', KEY_A, projRoot], {
        encoding: 'utf8',
        input: JSON.stringify(makeRetrieveRequest({ caller: 'plan', terms: ['cache', 'parser'], size: 'standard' })),
      });
      assert.equal(ret.status, 0, `${layout.name} retrieve: ${ret.stderr}`);
      assert.equal(JSON.parse(ret.stdout).reason, 'selected');
      assert.equal(JSON.parse(ret.stdout).lessons.length, 1);

      const offSt = spawnSync(process.execPath, [script, 'retrieval-off-status', storeDir, 'project', KEY_A], { encoding: 'utf8' });
      assert.equal(offSt.status, 0, `${layout.name} retrieval-off-status: ${offSt.stderr}`);
      assert.deepEqual(JSON.parse(offSt.stdout), { status: 'ok', consentDigest: onObj.consentDigest });

      const off = spawnSync(process.execPath, [script, 'retrieval-off', storeDir, 'project', KEY_A, onObj.consentDigest, 'confirm'], { encoding: 'utf8' });
      assert.equal(off.status, 0, `${layout.name} retrieval-off: ${off.stderr}`);
      assert.equal(JSON.parse(off.stdout).enabled, false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pack: synthetic 6C evals for mstack-learn and mstack-auto enforce executable scripts, no-clobber, symlink refusal, and offline retrieval rehearsal', () => {
  const evalPairs = [
    {
      name: 'mstack-learn',
      dir: path.join(SKILL_DIR, 'evals/lesson-retrieval'),
      expectAutoLine: false,
    },
    {
      name: 'mstack-auto',
      dir: path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/evals/lesson-retrieval'),
      expectAutoLine: true,
    },
  ];

  for (const item of evalPairs) {
    for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
      assert.ok(fs.existsSync(path.join(item.dir, rel)), `${item.name} eval missing ${rel}`);
    }
    const scriptPath = path.join(item.dir, 'place-files.sh');
    assert.ok((fs.statSync(scriptPath).mode & 0o111) !== 0, `${item.name} place-files.sh must be executable`);

    const caseYaml = fs.readFileSync(path.join(item.dir, 'case.yaml'), 'utf8');
    assert.match(caseYaml, /schema_version:\s*"1\.1"/);
    assert.match(caseYaml, /name:\s*lesson-retrieval/);
    assert.match(caseYaml, /mstack-learn/);

    const promptMd = fs.readFileSync(path.join(item.dir, 'prompt.md'), 'utf8');
    assert.match(promptMd, /^---\r?\n[\s\S]*?\r?\n---\r?\n/);

    const graderMd = fs.readFileSync(path.join(item.dir, 'graders/01-outcome.md'), 'utf8');
    assert.match(graderMd, /^---\r?\ntype:\s*llm\r?\nfocus:\s*outcome\r?\nweight:\s*1\r?\n---\r?\n/);
    if (item.expectAutoLine) {
      assert.match(graderMd, /mstack-auto: mstack-learn, because /);
      assert.doesNotMatch(fs.readFileSync(scriptPath, 'utf8'), /mstack-learn\/skills/, 'mstack-auto eval must not point at another plugin path');
    }

    const workDir = makeTempRoot(`mstack-6c-eval-${item.name}-`);
    try {
      const first = spawnSync('bash', [scriptPath], { cwd: workDir, encoding: 'utf8' });
      assert.equal(first.status, 0, `${item.name} place-files.sh failed: ${first.stderr}`);

      const storeDir = path.join(workDir, 'private-lessons');
      const projDir = path.join(workDir, 'sample-project');
      assert.equal(fs.lstatSync(storeDir).mode & 0o7777, 0o700);
      assert.equal(fs.lstatSync(projDir).isDirectory(), true);

      const st = runCli(['retrieval-status', storeDir, 'project', KEY_A, projDir]);
      assert.equal(st.status, 0, st.stderr);
      const stObj = JSON.parse(st.stdout);
      assert.equal(stObj.enabled, false);
      assert.equal(stObj.consentDigest, null);
      assert.match(stObj.storeDigest, /^[0-9a-f]{64}$/);

      // Second run must refuse to clobber.
      const second = spawnSync('bash', [scriptPath], { cwd: workDir, encoding: 'utf8' });
      assert.notEqual(second.status, 0, `${item.name} place-files.sh must refuse to clobber`);

      // Symlink target must also be refused.
      const symWork = makeTempRoot(`mstack-6c-eval-sym-${item.name}-`);
      try {
        fs.symlinkSync('/nonexistent-target', path.join(symWork, 'private-lessons'));
        const symRun = spawnSync('bash', [scriptPath], { cwd: symWork, encoding: 'utf8' });
        assert.notEqual(symRun.status, 0, `${item.name} place-files.sh must refuse symlink overwrite`);
      } finally {
        fs.rmSync(symWork, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }
});

test('pack: retrieval reference, routing, versions above exclusive lower bounds, README, AGENTS, setup optionality, body caps, check-skill, and scan-private pass', () => {
  // 1. references/retrieval.md exists and SKILL.md heading pointers resolve.
  const retrievalPath = path.join(SKILL_DIR, 'references/retrieval.md');
  assert.ok(fs.existsSync(retrievalPath), 'references/retrieval.md must exist');
  const retrievalText = fs.readFileSync(retrievalPath, 'utf8');
  const retrievalHeadings = extractHeadings(retrievalText);
  const learnSkill = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const retRefs = [...learnSkill.matchAll(/`references\/retrieval\.md`\s*›\s*([^`.,)\n]+)/g)];
  assert.ok(retRefs.length >= 2, 'mstack-learn SKILL.md must reference named headings in references/retrieval.md');
  for (const [, heading] of retRefs) {
    assert.ok(
      retrievalHeadings.has(heading.trim()),
      `mstack-learn SKILL.md references missing heading "${heading.trim()}" in references/retrieval.md`,
    );
  }

  // 2. mstack-auto routing updated for explicit retrieval while preserving existing rules & body cap.
  const autoSkill = fs.readFileSync(path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/SKILL.md'), 'utf8');
  const autoFm = autoSkill.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  assert.ok(autoFm);
  assert.ok(Buffer.byteLength(autoSkill.slice(autoFm[0].length), 'utf8') <= 24000, 'mstack-auto body cap');
  const routingTable = `\n${autoSkill}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const learnRow = routingTable.split('\n').find((l) => l.includes('`mstack-learn`'));
  assert.ok(learnRow);
  assert.match(learnRow, /retriev/i);
  assert.match(learnRow, /capture/i);
  assert.match(learnRow, /mstack-chief-of-staff/i);
  assert.doesNotMatch(learnRow, /not automatic retrieval/i);

  // 3. Synchronized versions strictly above exclusive lower bounds across all 8 touched plugins and both marketplaces.
  const claudeMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const codexMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'), 'utf8'));
  assert.equal(codexMarket.metadata.version, claudeMarket.metadata.version);
  assert.ok(cmpSemver(claudeMarket.metadata.version, '0.21.1') > 0, `marketplace ${claudeMarket.metadata.version} must exceed 0.21.1`);

  const exclusiveLowerBounds = {
    'mstack-learn': '0.1.1',
    'mstack-auto': '0.1.17',
    'mstack-write-specs': '0.4.6',
    'mstack-plan': '0.3.12',
    'mstack-build': '0.1.10',
    'mstack-diagnose': '0.3.4',
    'mstack-code-review': '0.1.3',
    'mstack-verify': '0.1.2',
  };

  for (const [name, minExclusive] of Object.entries(exclusiveLowerBounds)) {
    const cc = claudeMarket.plugins.find((p) => p.name === name);
    const cx = codexMarket.plugins.find((p) => p.name === name);
    assert.ok(cc && cx, `missing marketplace entry for ${name}`);
    assert.equal(cx.version, cc.version, `${name}: marketplace version mismatch`);
    assert.ok(cmpSemver(cc.version, minExclusive) > 0, `${name}: version ${cc.version} must exceed ${minExclusive}`);
    for (const dir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const m = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugins', name, dir, 'plugin.json'), 'utf8'));
      assert.equal(m.version, cc.version, `${name} ${dir}: version mismatch`);
      if (name === 'mstack-learn') {
        assert.match(m.description, /retriev/i, `${name} ${dir}: description must mention retrieval`);
        assert.doesNotMatch(m.description, /no automatic retrieval/i, `${name} ${dir}: remove stale no-automatic-retrieval claim`);
      }
    }
    if (name === 'mstack-learn') {
      assert.match(cc.description, /retriev/i, 'marketplace description must mention retrieval');
      assert.doesNotMatch(cc.description, /no automatic retrieval/i, 'marketplace description must remove stale claim');
    }

    // Body cap check for all 8 touched skills.
    const skillText = fs.readFileSync(path.join(REPO_ROOT, 'plugins', name, 'skills', name, 'SKILL.md'), 'utf8');
    const fm = skillText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
    assert.ok(fm);
    const bytes = Buffer.byteLength(skillText.slice(fm[0].length), 'utf8');
    assert.ok(bytes <= 24000, `${name} SKILL.md body is ${bytes} bytes (> 24000)`);
  }

  // 4. README & AGENTS document 6C retrieval, capture-proof, optional references, and rollback.
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  for (const token of ['retrieval-status', 'retrieval-off-status', 'retrieval-on', 'retrieval-off', 'retrieve', 'capture-proof', 'Project lessons:']) {
    assert.ok(readme.includes(token), `README.md missing ${token}`);
  }
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  for (const token of ['retrieval-status', 'retrieval-off-status', 'retrieval-on', 'retrieval-off', 'retrieve', 'capture-proof', 'references/retrieval.md', 'optional-lessons.md']) {
    assert.ok(agents.includes(token), `AGENTS.md missing ${token}`);
  }

  // 5. mstack-setup keeps mstack-learn optional with zero new mandatory dependencies.
  const emptyRoot = makeTempRoot('mstack-6c-setup-');
  try {
    const emptyHome = path.join(emptyRoot, 'home');
    const emptyBin = path.join(emptyRoot, 'bin');
    fs.mkdirSync(emptyHome, { recursive: true });
    fs.mkdirSync(emptyBin, { recursive: true });
    const setupRes = spawnSync(process.execPath, [SETUP_SCRIPT, '--host', 'claude', '--json'], {
      encoding: 'utf8',
      env: { PATH: emptyBin, HOME: emptyHome, USERPROFILE: emptyHome },
    });
    const parsed = JSON.parse(setupRes.stdout);
    const learnItem = parsed.items.find((i) => i.id === 'mstack-learn');
    assert.equal(learnItem?.tier, 'optional');
    assert.equal(learnItem?.blocking, false);
  } finally {
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  }

  // 6. check-skill.mjs and scan-private.mjs pass on mstack-learn.
  const cs = spawnSync(process.execPath, [CHECK_SKILL_SCRIPT, SKILL_DIR], { encoding: 'utf8' });
  assert.equal(cs.status, 0, `check-skill.mjs failed:\n${cs.stdout}${cs.stderr}`);
  const sp = spawnSync(process.execPath, [SCAN_PRIVATE_SCRIPT, SKILL_DIR], { encoding: 'utf8' });
  assert.equal(sp.status, 0, `scan-private.mjs failed:\n${sp.stdout}${sp.stderr}`);

  // 7. Clean EOF (single trailing LF, no trailing blank line or trailing whitespace) across new 6C references and test file.
  const hygieneFiles = [
    'plugins/mstack-learn/skills/mstack-learn/references/retrieval.md',
    'plugins/mstack-learn/tests/lesson-retrieval.test.mjs',
    'plugins/mstack-write-specs/skills/mstack-write-specs/references/optional-lessons.md',
    'plugins/mstack-plan/skills/mstack-plan/references/optional-lessons.md',
    'plugins/mstack-build/skills/mstack-build/references/optional-lessons.md',
    'plugins/mstack-diagnose/skills/mstack-diagnose/references/optional-lessons.md',
    'plugins/mstack-code-review/skills/mstack-code-review/references/optional-lessons.md',
    'plugins/mstack-verify/skills/mstack-verify/references/criteria.md',
  ];
  for (const rel of hygieneFiles) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.ok(content.endsWith('\n'), `${rel}: must end with trailing LF`);
    assert.equal(content.endsWith('\n\n'), false, `${rel}: must not have a trailing blank line at EOF`);
    assert.doesNotMatch(content, /[ \t]+$/m, `${rel}: must not contain trailing whitespace`);
  }
});

test('select: require subject evidence before ranking by whole-lesson overlap', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const project = makeProjectRoot(root);
    const lessons = [
      ['Cache cache update', 'Timeout during retry after restart.'],
      ['Cache invalidation', 'Old keys retained.'],
      ['Cache invalidation', 'Timeout during retry.'],
      ['Re\u0301sume\u0301 parser', 'Accent normalization.'],
      ['Archive pagination', 'Check after the final batch.'],
    ].map(([problem, cause], i) => makeLesson({
      id: makeHexId(i + 1), problem, cause, prevention: 'Inspect the result.',
      sources: [makeHexId(50 + i)], verifiedOn: PAST_DATE,
    }));
    const store = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, lessons));
    enableRetrievalOnly(storeDir, KEY_A, project, store.digest);

    const cases = [
      [['after', 'final', 'playback'], []], // Overlap only in the cause.
      [['archive', 'final', 'with'], []], // One subject term in a long request.
      [['after', 'retry'], []],
      [['after', 'cache'], [1]], // A common word still contributes to the overall score.
      [['after'], []],
      [['update'], []],
      [['cache', 'unknown'], []],
      [['cache', 'retry', 'timeout'], []], // Repetition cannot supply a second subject term.
      [['cache', 'fix', 'update'], []],
      [['cache', 'timeout'], [1, 3]], // Split across problem and cause.
      [['cache'], [1, 2, 3]],
      [['archive', 'pagination'], [5]],
      [['parser', 'résumé', 'unrelated'], [4]],
      [['cache', 'invalidation', 'timeout'], [3, 2]], // Cause still contributes to rank.
    ];
    for (const [terms, ids] of cases) {
      const result = runCli(['retrieve', storeDir, 'project', KEY_A, project], {
        input: JSON.stringify(makeRetrieveRequest({ terms, size: 'complex' })),
      });
      assert.equal(result.status, 0, result.stderr);
      if (!ids.length) {
        assert.equal(result.stdout, '{"version":1,"status":"ok","reason":"no-match","lessons":[],"overBudgetId":null}\n', terms.join(' '));
      } else {
        assert.deepEqual(JSON.parse(result.stdout).lessons.map(l => l.id), ids.map(makeHexId), terms.join(' '));
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function subjectExclusions() {
  const doc = fs.readFileSync(path.join(SKILL_DIR, 'references/retrieval.md'), 'utf8');
  return doc.split('## Subject policy v1')[1]?.match(/\n```text\n([a-z \n]+)\n```/)?.[1].trim().split(/\s+/);
}

test('select: the published subject policy v1 exclusions match the matcher', () => {
  const words = subjectExclusions();
  const source = fs.readFileSync(CLI_PATH, 'utf8');
  const block = source.match(/GENERIC_ANCHOR_TERMS\s*=\s*new Set\(\[([^\]]+)\]/)?.[1];
  assert.ok(block && words);
  assert.deepEqual([...block.matchAll(/'([a-z]+)'/g)].map(m => m[1]), words);
});

function confirmedSparseId(proposal, result) {
  return result.status === 'ok' && result.reason === 'selected' && result.overBudgetId === null &&
    result.lessons.length === 1 && result.lessons[0].id === proposal.id;
}

test('sparse retrieval: reject a different, ambiguous or incomplete witness', () => {
  const target = { id: makeHexId(1) };
  const other = { id: makeHexId(2) };
  const proof = { status: 'ok', reason: 'selected', lessons: [target], overBudgetId: null };
  assert.ok(confirmedSparseId(target, proof));
  for (const change of [
    { lessons: [other] }, { lessons: [target, other] }, { overBudgetId: other.id },
    { reason: 'context', lessons: [] }, { reason: 'disabled', lessons: [] },
    { reason: 'over-budget', lessons: [], overBudgetId: target.id },
  ]) assert.equal(confirmedSparseId(target, { ...proof, ...change }), false);
});

test('sparse retrieval: compare frozen synthetic cases through the unchanged CLI', t => {
  const panel = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures/sparse-panel.json'), 'utf8'));
  const exclusions = subjectExclusions();
  const root = makeTempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Pin ordinary omissions separately so a regression in both arms cannot cancel out.
  const baselineMisses = { history: [15], identifiers: [1, 2, 3, 4, 5, 6] };
  const recovered = [];
  const violations = [];
  assert.deepEqual(Object.keys(panel).sort(), Object.keys(baselineMisses));
  for (const [name, { lessons, queries }] of Object.entries(panel)) {
    const dir = makePrivateDir(root, name);
    const project = makeProjectRoot(root, name + '-project');
    const records = lessons.map(([problem, cause], i) => makeLesson({
      id: makeHexId(i + 1), problem, cause, prevention: 'Inspect the result.',
      sources: [makeHexId(100 + i)],
    }));
    const inventory = Object.freeze(records.map(({ id, problem }) => Object.freeze({ id, problem })));
    const numbers = new Map(records.map(({ id }, i) => [id, i + 1]));
    const store = writeStoreJson(dir, 'project', KEY_A, makeStore('project', KEY_A, records));
    enableRetrievalOnly(dir, KEY_A, project, store.digest);
    const snapshot = () => [dir, project].map(folder => fs.readdirSync(folder).sort().map(file =>
      [file, sha256Hex(fs.readFileSync(path.join(folder, file)))]));
    const before = snapshot();
    function retrieve(terms) {
      const res = runCli(['retrieve', dir, 'project', KEY_A, project], {
        input: JSON.stringify(makeRetrieveRequest({ terms })),
      });
      assert.equal(res.status, 0, res.stderr);
      assert.ok(Buffer.byteLength(res.stdout) <= 1500);
      return JSON.parse(res.stdout);
    }
    function compare(terms) {
      const original = retrieve(terms);
      assert.ok(['selected', 'no-match'].includes(original.reason));
      const proposal = proposeSparse(structuredClone(original), terms, inventory, new Set(exclusions));
      let candidate = original;
      if (proposal) {
        assert.equal(original.reason, 'no-match');
        // The query stays intact. Confirm the literal problem words separately.
        const words = inventory.find(item => item.id === proposal.id).problem.toLowerCase().match(/[a-z]+/g);
        assert.equal(new Set(proposal.witness).size, 3);
        assert.equal(proposal.witness.length, 3);
        assert.ok(proposal.witness.every(word => words.includes(word)));
        assert.ok(proposal.witness.some(word => terms.includes(word)));
        const proof = retrieve(proposal.witness);
        if (confirmedSparseId(proposal, proof)) candidate = proof;
      }
      const ids = result => result.lessons.map(({ id }) => {
        assert.ok(numbers.has(id));
        return numbers.get(id);
      });
      return { original: ids(original), candidate: ids(candidate) };
    }

    assert.equal(queries.length, 24);
    const rows = queries.map(([query, expected], i) => {
      const terms = Object.freeze(query.split(' ').sort());
      const pair = compare(terms);
      assert.deepEqual(compare(terms), pair);
      const key = name + '/' + (i + 1);
      for (const ids of [expected, pair.original, pair.candidate]) assert.equal(new Set(ids).size, ids.length);
      const pinned = baselineMisses[name].includes(i + 1) ? [] : expected;
      if (pair.original.join() !== pinned.join()) violations.push([key, 'baseline', pair.original]);
      if (pair.original.length && pair.original.join() !== pair.candidate.join()) {
        violations.push([key, 'selection changed', pair.original, pair.candidate]);
      }
      for (const id of pair.candidate) {
        if (!expected.includes(id)) violations.push([key, 'irrelevant', id]);
        if (!pair.original.includes(id)) recovered.push([key, id]);
      }
      return [expected, pair.original, pair.candidate];
    });
    assert.deepEqual(snapshot(), before);
    // Each row contains expected, ordinary and experimental IDs in that order.
    t.diagnostic('panel ' + name + ' ' + JSON.stringify(rows));
  }
  assert.deepEqual(violations, []);
  assert.ok(recovered.length > 0, 'no recovered positive');
  // Regression pin from the first frozen comparison, separate from the minimum gate.
  assert.deepEqual(recovered, [
    ['identifiers/2', 2], ['identifiers/3', 3], ['identifiers/5', 8], ['identifiers/6', 13],
  ]);
});
