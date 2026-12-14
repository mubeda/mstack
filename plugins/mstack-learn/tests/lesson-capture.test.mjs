import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const PLUGIN_DIR = path.join(REPO_ROOT, 'plugins/mstack-learn');
const SKILL_DIR = path.join(PLUGIN_DIR, 'skills/mstack-learn');
const CLI_PATH = path.join(SKILL_DIR, 'scripts/lessons.mjs');

const KEY_A = '0123456789abcdef0123456789abcdef';
const KEY_B = 'fedcba9876543210fedcba9876543210';
const ID_1 = '11111111111111111111111111111111';
const ID_2 = '22222222222222222222222222222222';
const SRC_1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PAST_DATE = '2025-02-10';
const LATER_DATE = '2025-03-15';
const EARLIER_DATE = '2025-01-20';

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function computeRootDigest(canonicalRoot) {
  return sha256Hex(Buffer.from(JSON.stringify(['mstack-learn-root-v1', canonicalRoot]), 'utf8'));
}

function computeBoundaryDigest(stableIncidentId, category, cause) {
  return sha256Hex(
    Buffer.from(
      JSON.stringify(['mstack-learn-incident-v1', stableIncidentId, category, cause.normalize('NFC')]),
      'utf8',
    ),
  );
}

function computeCauseFingerprint(category, cause) {
  return sha256Hex(
    Buffer.from(JSON.stringify(['mstack-learn-cause-v1', category, cause.normalize('NFC')]), 'utf8'),
  );
}

function computeSourceId(key, boundaryDigest, fingerprint) {
  return sha256Hex(
    Buffer.from(JSON.stringify(['mstack-learn-source-v1', key, boundaryDigest, fingerprint]), 'utf8'),
  ).slice(0, 32);
}

function computeAdvisoryDigest(key, lesson) {
  return sha256Hex(
    Buffer.from(
      JSON.stringify([
        'mstack-learn-advice-v1',
        'project',
        key,
        lesson.category,
        lesson.problem.normalize('NFC'),
        lesson.cause.normalize('NFC'),
        lesson.prevention.normalize('NFC'),
        lesson.applicability,
      ]),
      'utf8',
    ),
  );
}

function makeTempRoot(prefix = 'mstack-learn-capture-') {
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

function makeLesson(overrides = {}) {
  return {
    id: ID_1,
    category: 'diagnosis',
    problem: 'Retry loop hid the original validation failure.',
    cause: 'The wrapper caught every error without checking the exit code.',
    prevention: 'Check exit codes explicitly before retrying a failed command.',
    applicability: ['build', 'diagnose'],
    sources: [SRC_1],
    occurrences: 1,
    status: 'Verified',
    verifiedOn: PAST_DATE,
    disabled: false,
    supersedes: null,
    ...overrides,
  };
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

function writeSidecarRaw(dir, key, raw, mode = 0o600) {
  const filePath = path.join(dir, `project-${key}.capture.json`);
  fs.writeFileSync(filePath, raw, { mode });
  fs.chmodSync(filePath, mode);
  return filePath;
}

function makeEvidencePayload(overrides = {}) {
  const category = overrides.category ?? 'diagnosis';
  const cause = overrides.cause ?? 'Cache key ignored the active locale setting.';
  const incidentId = overrides.stableIncidentId ?? '1'.repeat(64);
  const { stableIncidentId: _omit, ...rest } = overrides;
  return {
    version: 1,
    category,
    problem: 'Locale switch returned stale cached entries.',
    cause,
    prevention: 'Include the active locale identifier in every cache key.',
    applicability: ['build', 'diagnose'],
    verifiedOn: PAST_DATE,
    boundaryDigest: computeBoundaryDigest(incidentId, category, cause),
    verifiedCause: true,
    origin: 'host-evidence',
    ...rest,
  };
}

function runCli(args, options = {}) {
  const nodeArgs = [...(options.nodeArgs ?? []), CLI_PATH, ...args];
  return spawnSync(process.execPath, nodeArgs, {
    encoding: 'utf8',
    input: options.input,
    env: options.env ?? process.env,
    cwd: options.cwd ?? REPO_ROOT,
  });
}

function runCliAsync(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...(options.nodeArgs ?? []), CLI_PATH, ...args], {
      cwd: options.cwd ?? REPO_ROOT,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    if (options.input !== undefined) {
      child.stdin.write(options.input);
    }
    child.stdin.end();
  });
}

test('consent: disabled by default and missing consent refuses verified and speculative intake without mutating existing v1 store', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root, 'lessons');
    const projectRoot = makeProjectRoot(root, 'proj-a');
    const existing = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A));

    const st = runCli(['capture-status', storeDir, 'project', KEY_A, projectRoot]);
    assert.equal(st.status, 0, st.stderr);
    assert.equal(st.stderr, '');
    assert.deepEqual(JSON.parse(st.stdout), {
      status: 'ok',
      enabled: false,
      consentDigest: null,
      storeDigest: existing.digest,
    });

    // Staged fixture: two distinct verified incidents of one cause and one speculative explanation.
    const stagedFixture = [
      makeEvidencePayload({
        stableIncidentId: 'a'.repeat(64),
        problem: 'First verified incident showed stale locale output.',
      }),
      makeEvidencePayload({
        stableIncidentId: 'b'.repeat(64),
        problem: 'Second verified incident reproduced stale locale output.',
        verifiedOn: LATER_DATE,
      }),
      makeEvidencePayload({
        stableIncidentId: 'c'.repeat(64),
        problem: 'Unconfirmed speculation about timeout behavior.',
        cause: 'Unverified hypothesis about slow DNS.',
        verifiedCause: false,
      }),
    ];

    for (const [idx, payload] of stagedFixture.entries()) {
      const res = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, existing.digest], {
        input: JSON.stringify(payload),
      });
      assert.equal(res.status, 3, `incident ${idx}: expected exit 3 capture unavailable, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'capture unavailable\n');
    }

    assert.equal(sha256Hex(fs.readFileSync(existing.filePath)), existing.digest, 'existing v1 store must remain untouched');
    assert.equal(fs.existsSync(path.join(storeDir, `project-${KEY_A}.capture.json`)), false, 'sidecar must not be created');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('consent: capture-on initializes empty v1 store, adopts existing stores with exact digest, disables independent of moved root or missing store, and re-enables', () => {
  const root = makeTempRoot();
  try {
    // 1. Fresh initialization in preexisting private dir (non-Git root)
    const storeDir = makePrivateDir(root, 'lessons-fresh');
    const projectRoot = makeProjectRoot(root, 'non-git-proj');
    const unrelatedStore = writeStoreJson(storeDir, 'project', KEY_B, makeStore('project', KEY_B));
    const personalStore = writeStoreJson(storeDir, 'personal', KEY_A, makeStore('personal', KEY_A));

    const initialStatus = runCli(['capture-status', storeDir, 'project', KEY_A, projectRoot]);
    assert.equal(initialStatus.status, 0, initialStatus.stderr);
    assert.deepEqual(JSON.parse(initialStatus.stdout), {
      status: 'ok',
      enabled: false,
      consentDigest: null,
      storeDigest: null,
    });

    const onRes = runCli(['capture-on', storeDir, 'project', KEY_A, projectRoot, 'none', 'none', 'confirm']);
    assert.equal(onRes.status, 0, onRes.stderr);
    assert.equal(onRes.stderr, '');
    const onOut = JSON.parse(onRes.stdout);
    assert.equal(onOut.status, 'ok');
    assert.equal(onOut.enabled, true);
    assert.match(onOut.consentDigest, /^[0-9a-f]{64}$/);
    assert.match(onOut.storeDigest, /^[0-9a-f]{64}$/);

    const storeFile = path.join(storeDir, `project-${KEY_A}.json`);
    const sidecarFile = path.join(storeDir, `project-${KEY_A}.capture.json`);
    assert.equal(fs.lstatSync(storeFile).mode & 0o7777, 0o600);
    assert.equal(fs.lstatSync(sidecarFile).mode & 0o7777, 0o600);
    assert.deepEqual(JSON.parse(fs.readFileSync(storeFile, 'utf8')), {
      version: 1,
      scope: 'project',
      key: KEY_A,
      lessons: [],
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(sidecarFile, 'utf8')), {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projectRoot),
      enabled: true,
    });
    assert.equal(sha256Hex(fs.readFileSync(storeFile)), onOut.storeDigest);
    assert.equal(sha256Hex(fs.readFileSync(sidecarFile)), onOut.consentDigest);

    // 6A check still works cleanly alongside sidecar.
    const chk = runCli(['check', storeDir, 'project', KEY_A]);
    assert.equal(chk.status, 0, chk.stderr);
    assert.deepEqual(JSON.parse(chk.stdout), { status: 'ok', digest: onOut.storeDigest, count: 0 });

    const enabledStatus = runCli(['capture-status', storeDir, 'project', KEY_A, projectRoot]);
    assert.equal(enabledStatus.status, 0, enabledStatus.stderr);
    assert.deepEqual(JSON.parse(enabledStatus.stdout), onOut);

    // Disable capture -> preserves store bytes, refuses intake even for speculative input.
    const offRes = runCli(['capture-off', storeDir, 'project', KEY_A, onOut.consentDigest, 'confirm']);
    assert.equal(offRes.status, 0, offRes.stderr);
    const offOut = JSON.parse(offRes.stdout);
    assert.equal(offOut.status, 'ok');
    assert.equal(offOut.enabled, false);
    assert.equal(offOut.storeDigest, onOut.storeDigest);
    assert.notEqual(offOut.consentDigest, onOut.consentDigest);
    assert.equal(sha256Hex(fs.readFileSync(storeFile)), onOut.storeDigest);

    const refusedSpec = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, onOut.storeDigest], {
      input: JSON.stringify(makeEvidencePayload({ verifiedCause: false })),
    });
    assert.equal(refusedSpec.status, 3);
    assert.equal(refusedSpec.stdout, '');
    assert.equal(refusedSpec.stderr, 'capture unavailable\n');

    // Re-enable on the exact same root with current consent and store digests.
    const reOn = runCli(['capture-on', storeDir, 'project', KEY_A, projectRoot, offOut.consentDigest, onOut.storeDigest, 'confirm']);
    assert.equal(reOn.status, 0, reOn.stderr);
    const reOnOut = JSON.parse(reOn.stdout);
    assert.equal(reOnOut.enabled, true);
    assert.equal(reOnOut.storeDigest, onOut.storeDigest);

    // Move project root and delete lesson file -> capture-off still succeeds with storeDigest: null.
    fs.renameSync(projectRoot, `${projectRoot}-moved`);
    fs.unlinkSync(storeFile);
    const offMoved = runCli(['capture-off', storeDir, 'project', KEY_A, reOnOut.consentDigest, 'confirm']);
    assert.equal(offMoved.status, 0, offMoved.stderr);
    const offMovedOut = JSON.parse(offMoved.stdout);
    assert.equal(offMovedOut.status, 'ok');
    assert.equal(offMovedOut.enabled, false);
    assert.equal(offMovedOut.storeDigest, null);
    assert.match(offMovedOut.consentDigest, /^[0-9a-f]{64}$/);

    // Unrelated project key and personal scope remained byte-identical.
    assert.equal(sha256Hex(fs.readFileSync(unrelatedStore.filePath)), unrelatedStore.digest);
    assert.equal(sha256Hex(fs.readFileSync(personalStore.filePath)), personalStore.digest);

    // 2. Existing nonempty unbound 6A store requires exact store digest confirmation.
    const adoptDir = makePrivateDir(root, 'lessons-adopt');
    const adoptRoot = makeProjectRoot(root, 'proj-adopt');
    const existingNonEmpty = writeStoreJson(adoptDir, 'project', KEY_A, makeStore('project', KEY_A));

    const wrongNone = runCli(['capture-on', adoptDir, 'project', KEY_A, adoptRoot, 'none', 'none', 'confirm']);
    assert.equal(wrongNone.status, 3);
    assert.equal(wrongNone.stdout, '');
    assert.equal(wrongNone.stderr, 'stale digest\n');

    const adoptOk = runCli(['capture-on', adoptDir, 'project', KEY_A, adoptRoot, 'none', existingNonEmpty.digest, 'confirm']);
    assert.equal(adoptOk.status, 0, adoptOk.stderr);
    const adoptOut = JSON.parse(adoptOk.stdout);
    assert.equal(adoptOut.enabled, true);
    assert.equal(adoptOut.storeDigest, existingNonEmpty.digest);
    assert.equal(sha256Hex(fs.readFileSync(existingNonEmpty.filePath)), existingNonEmpty.digest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('consent: refuses cross-project root binding, store inside root, non-project scopes, missing store with prior consent, and stale digests without leaking paths or keys', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root, 'lessons');
    const rootA = makeProjectRoot(root, 'proj-a');
    const rootB = makeProjectRoot(root, 'proj-b');

    const onA = runCli(['capture-on', storeDir, 'project', KEY_A, rootA, 'none', 'none', 'confirm']);
    assert.equal(onA.status, 0, onA.stderr);
    const onAOut = JSON.parse(onA.stdout);

    // Cross-project attempts while enabled
    for (const args of [
      ['capture-status', storeDir, 'project', KEY_A, rootB],
      ['capture-on', storeDir, 'project', KEY_A, rootB, onAOut.consentDigest, onAOut.storeDigest, 'confirm'],
      ['capture-on', storeDir, 'project', KEY_A, rootB, 'none', onAOut.storeDigest, 'confirm'],
      ['capture', storeDir, 'project', KEY_A, rootB, onAOut.storeDigest],
    ]) {
      const res = runCli(args, { input: JSON.stringify(makeEvidencePayload()) });
      assert.equal(res.status, 3, `${args[0]} cross-project expected exit 3, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'scope mismatch\n');
      assert.ok(!res.stderr.includes(rootB) && !res.stderr.includes(KEY_A));
    }

    // Cross-project attempt remains forbidden even after disabling consent.
    const offA = runCli(['capture-off', storeDir, 'project', KEY_A, onAOut.consentDigest, 'confirm']);
    assert.equal(offA.status, 0, offA.stderr);
    const offAOut = JSON.parse(offA.stdout);

    for (const args of [
      ['capture-status', storeDir, 'project', KEY_A, rootB],
      ['capture-on', storeDir, 'project', KEY_A, rootB, offAOut.consentDigest, onAOut.storeDigest, 'confirm'],
      ['capture', storeDir, 'project', KEY_A, rootB, onAOut.storeDigest],
    ]) {
      const res = runCli(args, { input: JSON.stringify(makeEvidencePayload()) });
      assert.equal(res.status, 3, `disabled ${args[0]} cross-project expected exit 3, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'scope mismatch\n');
    }

    // Store inside project root, project root inside store, or equal directories -> exit 2 invalid.
    const insideStore = makePrivateDir(rootA, 'nested-store');
    const insideRes = runCli(['capture-status', insideStore, 'project', KEY_B, rootA]);
    assert.equal(insideRes.status, 2);
    assert.equal(insideRes.stdout, '');
    assert.equal(insideRes.stderr, 'invalid\n');

    const nestedProject = makeProjectRoot(storeDir, 'nested-project');
    for (const args of [
      ['capture-status', storeDir, 'project', KEY_B, nestedProject],
      ['capture-on', storeDir, 'project', KEY_B, nestedProject, 'none', 'none', 'confirm'],
      ['capture', storeDir, 'project', KEY_A, nestedProject, onAOut.storeDigest],
      ['lesson-status', storeDir, 'project', KEY_A, nestedProject, ID_1],
      ['verify-lesson', storeDir, 'project', KEY_A, nestedProject, onAOut.storeDigest, ID_1, '0'.repeat(64), 'confirm'],
      ['activate-lesson', storeDir, 'project', KEY_A, nestedProject, onAOut.storeDigest, ID_1, '0'.repeat(64), 'confirm'],
    ]) {
      const nestedRes = runCli(args, { input: JSON.stringify(makeEvidencePayload()) });
      assert.equal(nestedRes.status, 2, `project nested inside store (${args[0]}) expected exit 2, got ${nestedRes.status} ${nestedRes.stderr}`);
      assert.equal(nestedRes.stdout, '');
      assert.equal(nestedRes.stderr, 'invalid\n');
    }

    const sameDirRes = runCli(['capture-status', storeDir, 'project', KEY_B, storeDir]);
    assert.equal(sameDirRes.status, 2);
    assert.equal(sameDirRes.stderr, 'invalid\n');

    // Relative root (even single child ./proj-a) and traversal root are rejected by strict CLI.
    const relRootRes = runCli(['capture-status', storeDir, 'project', KEY_A, './proj-a'], { cwd: root });
    assert.equal(relRootRes.status, 2);
    assert.equal(relRootRes.stdout, '');
    assert.equal(relRootRes.stderr, 'invalid\n');
    const travRootRes = runCli(['capture-status', storeDir, 'project', KEY_A, `${rootA}/../proj-a`]);
    assert.equal(travRootRes.status, 2);
    assert.equal(travRootRes.stderr, 'invalid\n');

    // Symlinked root and non-existent root -> exit 2 invalid.
    const symRoot = path.join(root, 'sym-proj-a');
    fs.symlinkSync(rootA, symRoot);
    assert.equal(runCli(['capture-status', storeDir, 'project', KEY_A, symRoot]).status, 2);
    assert.equal(runCli(['capture-status', storeDir, 'project', KEY_A, path.join(root, 'missing-proj')]).status, 2);

    // Non-project scopes -> exit 2 invalid.
    for (const scope of ['personal', 'framework']) {
      assert.equal(runCli(['capture-status', storeDir, scope, KEY_A, rootA]).status, 2);
      assert.equal(runCli(['capture-on', storeDir, scope, KEY_A, rootA, 'none', 'none', 'confirm']).status, 2);
      assert.equal(runCli(['capture-off', storeDir, scope, KEY_A, offAOut.consentDigest, 'confirm']).status, 2);
      assert.equal(runCli(['capture', storeDir, scope, KEY_A, rootA, onAOut.storeDigest]).status, 2);
    }

    // Missing store with prior consent: status reports enabled false (never true), capture-on refuses without creating store.
    const missingStoreDir = makePrivateDir(root, 'lessons-missing-store');
    const onM = runCli(['capture-on', missingStoreDir, 'project', KEY_A, rootA, 'none', 'none', 'confirm']);
    assert.equal(onM.status, 0, onM.stderr);
    const onMOut = JSON.parse(onM.stdout);
    const missingStoreFile = path.join(missingStoreDir, `project-${KEY_A}.json`);
    fs.unlinkSync(missingStoreFile);

    const statusMissing = runCli(['capture-status', missingStoreDir, 'project', KEY_A, rootA]);
    assert.equal(statusMissing.status, 0, statusMissing.stderr);
    assert.deepEqual(JSON.parse(statusMissing.stdout), {
      status: 'ok',
      enabled: false,
      consentDigest: onMOut.consentDigest,
      storeDigest: null,
    });

    const onMissing = runCli(['capture-on', missingStoreDir, 'project', KEY_A, rootA, onMOut.consentDigest, 'none', 'confirm']);
    assert.equal(onMissing.status, 1, `missing store with prior consent expected exit 1, got ${onMissing.status} ${onMissing.stderr}`);
    assert.equal(onMissing.stdout, '');
    assert.equal(onMissing.stderr, 'no store\n');
    assert.equal(fs.existsSync(missingStoreFile), false, 'must not recreate missing store when prior consent exists');

    // Stale consent digest on capture-off -> exit 3 stale digest.
    const staleOff = runCli(['capture-off', missingStoreDir, 'project', KEY_A, '0'.repeat(64), 'confirm']);
    assert.equal(staleOff.status, 3);
    assert.equal(staleOff.stdout, '');
    assert.equal(staleOff.stderr, 'stale digest\n');

    // Missing confirm token -> exit 2 invalid.
    assert.equal(runCli(['capture-on', storeDir, 'project', KEY_A, rootA, offAOut.consentDigest, onAOut.storeDigest, 'yes']).status, 2);
    assert.equal(runCli(['capture-off', storeDir, 'project', KEY_A, offAOut.consentDigest, 'yes']).status, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('consent: interrupted capture-on publishes empty store before consent without granting permission prematurely and allows explicit adoption after recovery', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root, 'lessons-crash');
    const projectRoot = makeProjectRoot(root, 'proj-crash');
    const storeFile = path.join(storeDir, `project-${KEY_A}.json`);
    const sidecarFile = path.join(storeDir, `project-${KEY_A}.capture.json`);

    // Preload that SIGKILLs right before the second rename (sidecar publication), after empty store rename completes.
    const preloadPath = path.join(root, 'kill-before-consent.mjs');
    fs.writeFileSync(
      preloadPath,
      [
        "import fs from 'node:fs';",
        'const origRename = fs.renameSync;',
        'fs.renameSync = function patchedRename(src, dst) {',
        '  if (String(dst).endsWith(".capture.json")) {',
        '    process.kill(process.pid, "SIGKILL");',
        '  }',
        '  return origRename.call(this, src, dst);',
        '};',
        '',
      ].join('\n'),
    );

    const killed = runCli(['capture-on', storeDir, 'project', KEY_A, projectRoot, 'none', 'none', 'confirm'], {
      nodeArgs: ['--import', pathToFileURL(preloadPath).href],
    });
    assert.equal(killed.signal, 'SIGKILL', 'capture-on must terminate by SIGKILL before consent rename');

    // Empty v1 store is published, sidecar does NOT exist, lock and stage remain.
    assert.equal(fs.existsSync(storeFile), true, 'empty v1 store must be published before consent');
    assert.equal(fs.existsSync(sidecarFile), false, 'consent must never be granted prematurely on interruption');
    assert.equal(fs.existsSync(`${storeFile}.lock`), true, 'shared lesson lock must remain after crash');
    assert.equal(fs.existsSync(`${storeFile}.stage`), true, 'shared stage must remain after crash');

    // Both capture-status and 6A check refuse with exit 3 conflict until manual recovery.
    for (const args of [
      ['capture-status', storeDir, 'project', KEY_A, projectRoot],
      ['check', storeDir, 'project', KEY_A],
      ['capture-on', storeDir, 'project', KEY_A, projectRoot, 'none', 'none', 'confirm'],
    ]) {
      const blocked = runCli(args);
      assert.equal(blocked.status, 3, `${args[0]} must block with exit 3 conflict`);
      assert.equal(blocked.stdout, '');
      assert.equal(blocked.stderr, 'conflict\n');
    }

    // Manual recovery outside CLI removes confirmed leftovers, then retry explicitly adopts the valid empty store.
    fs.unlinkSync(`${storeFile}.stage`);
    fs.unlinkSync(`${storeFile}.lock`);

    const stAfter = runCli(['capture-status', storeDir, 'project', KEY_A, projectRoot]);
    assert.equal(stAfter.status, 0, stAfter.stderr);
    const stObj = JSON.parse(stAfter.stdout);
    assert.equal(stObj.enabled, false);
    assert.equal(stObj.consentDigest, null);
    assert.match(stObj.storeDigest, /^[0-9a-f]{64}$/);

    const retry = runCli(['capture-on', storeDir, 'project', KEY_A, projectRoot, 'none', stObj.storeDigest, 'confirm']);
    assert.equal(retry.status, 0, retry.stderr);
    const retryObj = JSON.parse(retry.stdout);
    assert.equal(retryObj.enabled, true);
    assert.equal(retryObj.storeDigest, stObj.storeDigest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('consent: rejects malformed sidecars, unknown versions, bad permissions/links, and handles concurrent capture-on races safely', async () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root, 'lessons-guards');
    const projectRoot = makeProjectRoot(root, 'proj-guards');
    const store = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A));

    // Unknown canonical integer sidecar versions exit 3 unsupported version BEFORE field checks.
    for (const badVer of ['{"version":2,"futureField":{"x":1}}\n', '{"version":0}\n']) {
      const sp = writeSidecarRaw(storeDir, KEY_A, badVer);
      const beforeHash = sha256Hex(fs.readFileSync(sp));
      const st = runCli(['capture-status', storeDir, 'project', KEY_A, projectRoot]);
      assert.equal(st.status, 3);
      assert.equal(st.stdout, '');
      assert.equal(st.stderr, 'unsupported version\n');
      assert.equal(sha256Hex(fs.readFileSync(sp)), beforeHash);
    }

    // Noncanonical sidecar versions and malformed sidecars exit 2 invalid.
    const validRootDigest = computeRootDigest(projectRoot);
    for (const badBody of [
      `{"version":1.0,"key":"${KEY_A}","rootDigest":"${validRootDigest}","enabled":true}\n`,
      `{"version":1,"key":"${KEY_B}","rootDigest":"${validRootDigest}","enabled":true}\n`,
      `{"version":1,"key":"${KEY_A}","rootDigest":"not-hex","enabled":true}\n`,
      `{"version":1,"key":"${KEY_A}","rootDigest":"${validRootDigest}","enabled":"yes"}\n`,
      `{"version":1,"key":"${KEY_A}","rootDigest":"${validRootDigest}","enabled":true,"extra":1}\n`,
      `{"version":1,"vers\\u0069on":1,"key":"${KEY_A}","rootDigest":"${validRootDigest}","enabled":true}\n`,
    ]) {
      writeSidecarRaw(storeDir, KEY_A, badBody);
      const st = runCli(['capture-status', storeDir, 'project', KEY_A, projectRoot]);
      assert.equal(st.status, 2, `expected exit 2 invalid for ${badBody.trim()}`);
      assert.equal(st.stdout, '');
      assert.equal(st.stderr, 'invalid\n');
    }

    // Storage protections on sidecar: broad mode, hardlink, symlink.
    const validSidecar = `${JSON.stringify({ version: 1, key: KEY_A, rootDigest: validRootDigest, enabled: true })}\n`;
    const sp = writeSidecarRaw(storeDir, KEY_A, validSidecar, 0o644);
    assert.equal(runCli(['capture-status', storeDir, 'project', KEY_A, projectRoot]).status, 2);
    fs.chmodSync(sp, 0o600);

    const hl = path.join(root, 'sidecar-hardlink.json');
    fs.linkSync(sp, hl);
    assert.equal(runCli(['capture-status', storeDir, 'project', KEY_A, projectRoot]).status, 2);
    fs.unlinkSync(hl);

    const realTarget = path.join(root, 'outside-sidecar.json');
    fs.writeFileSync(realTarget, validSidecar, { mode: 0o600 });
    fs.unlinkSync(sp);
    fs.symlinkSync(realTarget, sp);
    assert.equal(runCli(['capture-status', storeDir, 'project', KEY_A, projectRoot]).status, 2);
    fs.unlinkSync(sp);

    // Unknown v2 store refuses capture-status and capture-on with exit 3 unsupported version,
    // while capture-off with valid consent still succeeds with storeDigest: null.
    const v2Dir = makePrivateDir(root, 'lessons-v2');
    const v2StorePath = writeStoreRaw(v2Dir, 'project', KEY_A, '{"version":2,"future":true}\n');
    const v2SidecarPath = writeSidecarRaw(v2Dir, KEY_A, validSidecar, 0o600);
    const v2SidecarDigest = sha256Hex(fs.readFileSync(v2SidecarPath));
    const v2St = runCli(['capture-status', v2Dir, 'project', KEY_A, projectRoot]);
    assert.equal(v2St.status, 3);
    assert.equal(v2St.stderr, 'unsupported version\n');
    const v2Off = runCli(['capture-off', v2Dir, 'project', KEY_A, v2SidecarDigest, 'confirm']);
    assert.equal(v2Off.status, 0, v2Off.stderr);
    assert.equal(JSON.parse(v2Off.stdout).enabled, false);
    assert.equal(JSON.parse(v2Off.stdout).storeDigest, null);
    assert.equal(fs.readFileSync(v2StorePath, 'utf8'), '{"version":2,"future":true}\n');

    // Concurrent capture-on race from none/none: exactly one wins, loser exits 3 conflict or stale digest, zero leftovers.
    for (let round = 0; round < 3; round += 1) {
      const raceDir = makePrivateDir(root, `race-on-${round}`);
      const [r1, r2] = await Promise.all([
        runCliAsync(['capture-on', raceDir, 'project', KEY_A, projectRoot, 'none', 'none', 'confirm']),
        runCliAsync(['capture-on', raceDir, 'project', KEY_A, projectRoot, 'none', 'none', 'confirm']),
      ]);
      const winners = [r1, r2].filter((r) => r.status === 0);
      const losers = [r1, r2].filter((r) => r.status !== 0);
      assert.equal(winners.length, 1, `round ${round}: exactly one capture-on must win`);
      assert.equal(losers.length, 1);
      assert.equal(losers[0].status, 3);
      assert.equal(losers[0].stdout, '');
      assert.ok(losers[0].stderr === 'conflict\n' || losers[0].stderr === 'stale digest\n');
      assert.equal(fs.existsSync(path.join(raceDir, `project-${KEY_A}.json.lock`)), false);
      assert.equal(fs.existsSync(path.join(raceDir, `project-${KEY_A}.json.stage`)), false);
    }

    // Store untouched throughout guard checks.
    assert.equal(sha256Hex(fs.readFileSync(store.filePath)), store.digest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('consent: capture-off-status reads exact consent digest without root or store, handles moved root and unusable stores, rejects bad sidecars/locks/races, and guards stale capture-off approvals', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root, 'lessons-off-status');
    const projRoot = makeProjectRoot(root, 'proj-movable');
    const movedRoot = path.join(root, 'proj-moved-away');
    const storeFile = path.join(storeDir, `project-${KEY_A}.json`);
    const sidecarFile = path.join(storeDir, `project-${KEY_A}.capture.json`);

    // Missing sidecar -> exit 3 capture unavailable.
    const absent = runCli(['capture-off-status', storeDir, 'project', KEY_A]);
    assert.equal(absent.status, 3, `missing sidecar expected exit 3, got ${absent.status} ${absent.stderr}`);
    assert.equal(absent.stdout, '');
    assert.equal(absent.stderr, 'capture unavailable\n');

    // Missing dir outside Git with valid private parents -> exit 1 no store; under a Git checkout -> exit 2 invalid.
    const privateParent = makePrivateDir(root, 'private-parent');
    const missingOutsideDir = path.join(privateParent, 'no-such-dir');
    const gitRepoDir = makePrivateDir(root, 'git-checkout');
    const gitInit = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', 'init', '-q'], {
      cwd: gitRepoDir,
      env: {
        PATH: process.env.PATH ?? '',
        LC_ALL: 'C',
        LANG: 'C',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
      },
      encoding: 'utf8',
    });
    assert.equal(gitInit.status, 0, gitInit.stderr);
    const missingInGitDir = path.join(gitRepoDir, 'no-such-dir');

    for (const op of ['check', 'capture-off-status']) {
      const missingOutside = runCli([op, missingOutsideDir, 'project', KEY_A]);
      assert.equal(missingOutside.status, 1, `${op} outside Git missing dir expected exit 1, got ${missingOutside.status} ${missingOutside.stderr}`);
      assert.equal(missingOutside.stdout, '');
      assert.equal(missingOutside.stderr, 'no store\n');
      assert.equal(fs.existsSync(missingOutsideDir), false);

      const missingInGit = runCli([op, missingInGitDir, 'project', KEY_A]);
      assert.equal(missingInGit.status, 2, `${op} in-Git missing dir expected exit 2, got ${missingInGit.status} ${missingInGit.stderr}`);
      assert.equal(missingInGit.stdout, '');
      assert.equal(missingInGit.stderr, 'invalid\n');
      assert.equal(fs.existsSync(missingInGitDir), false);
    }

    // Enable capture on projRoot.
    const on = JSON.parse(runCli(['capture-on', storeDir, 'project', KEY_A, projRoot, 'none', 'none', 'confirm']).stdout);

    // Move the project root: capture-status fails on old (2 invalid) and new (3 scope mismatch) with empty stdout,
    // while capture-off-status returns exact {status:"ok",consentDigest} with no extra keys, keys, or paths.
    fs.renameSync(projRoot, movedRoot);
    const oldRootSt = runCli(['capture-status', storeDir, 'project', KEY_A, projRoot]);
    assert.equal(oldRootSt.status, 2);
    assert.equal(oldRootSt.stdout, '');
    const newRootSt = runCli(['capture-status', storeDir, 'project', KEY_A, movedRoot]);
    assert.equal(newRootSt.status, 3);
    assert.equal(newRootSt.stdout, '');
    assert.equal(newRootSt.stderr, 'scope mismatch\n');

    const offSt = runCli(['capture-off-status', storeDir, 'project', KEY_A]);
    assert.equal(offSt.status, 0, offSt.stderr);
    assert.equal(offSt.stderr, '');
    const offStObj = JSON.parse(offSt.stdout);
    assert.deepEqual(Object.keys(offStObj).sort(), ['consentDigest', 'status']);
    assert.deepEqual(offStObj, { status: 'ok', consentDigest: on.consentDigest });
    assert.ok(!offSt.stdout.includes(storeDir));
    assert.ok(!offSt.stdout.includes(KEY_A));
    assert.ok(!offSt.stdout.includes(projRoot));

    // Unusable lesson stores (corrupt JSON, v2 unknown store, bad mode 0644, symlinked store, missing store)
    // do not block capture-off-status or capture-off because neither reads the lesson file.
    const badStoreVariants = [
      () => { fs.writeFileSync(storeFile, '{corrupt json\n', { mode: 0o600 }); fs.chmodSync(storeFile, 0o600); },
      () => { fs.writeFileSync(storeFile, '{"version":2,"future":true}\n', { mode: 0o600 }); fs.chmodSync(storeFile, 0o600); },
      () => { fs.chmodSync(storeFile, 0o644); },
      () => {
        const outside = path.join(root, 'outside-store.json');
        fs.writeFileSync(outside, '{}\n', { mode: 0o600 });
        fs.unlinkSync(storeFile);
        fs.symlinkSync(outside, storeFile);
      },
      () => { fs.unlinkSync(storeFile); },
    ];
    for (const [idx, corruptStore] of badStoreVariants.entries()) {
      corruptStore();
      const stUnusable = runCli(['capture-off-status', storeDir, 'project', KEY_A]);
      assert.equal(stUnusable.status, 0, `unusable store variant ${idx}: ${stUnusable.stderr}`);
      assert.deepEqual(JSON.parse(stUnusable.stdout), { status: 'ok', consentDigest: on.consentDigest });
    }

    // Leftover .lock or .stage blocks capture-off-status with exit 3 conflict.
    for (const suffix of ['.lock', '.stage']) {
      fs.writeFileSync(`${storeFile}${suffix}`, 'leftover\n', { mode: 0o600 });
      const blocked = runCli(['capture-off-status', storeDir, 'project', KEY_A]);
      assert.equal(blocked.status, 3);
      assert.equal(blocked.stdout, '');
      assert.equal(blocked.stderr, 'conflict\n');
      fs.unlinkSync(`${storeFile}${suffix}`);
    }

    // Mid-read sidecar modification race triggers exit 3 conflict.
    const racePreload = path.join(root, 'mutate-sidecar-mid-read.mjs');
    fs.writeFileSync(
      racePreload,
      [
        "import fs from 'node:fs';",
        `const target = ${JSON.stringify(sidecarFile)};`,
        'let fired = false;',
        'const origRead = fs.readSync;',
        'fs.readSync = function patchedRead(fd, buf, offset, len, pos) {',
        '  const n = origRead.call(this, fd, buf, offset, len, pos);',
        '  if (n === 0 && !fired) {',
        '    fired = true;',
        '    const tmp = `${target}.race`;',
        '    fs.writeFileSync(tmp, fs.readFileSync(target), { mode: 0o600 });',
        '    fs.chmodSync(tmp, 0o600);',
        '    fs.renameSync(tmp, target);',
        '  }',
        '  return n;',
        '};',
        '',
      ].join('\n'),
    );
    const racedSt = runCli(['capture-off-status', storeDir, 'project', KEY_A], {
      nodeArgs: ['--import', pathToFileURL(racePreload).href],
    });
    assert.equal(racedSt.status, 3, `mid-read race expected exit 3 conflict, got ${racedSt.status} ${racedSt.stderr}`);
    assert.equal(racedSt.stdout, '');
    assert.equal(racedSt.stderr, 'conflict\n');

    // Stale approval: capture-off using an outdated digest exits 3 stale digest; without confirm exits 2 invalid.
    const currentConsentDigest = JSON.parse(runCli(['capture-off-status', storeDir, 'project', KEY_A]).stdout).consentDigest;
    const staleOff = runCli(['capture-off', storeDir, 'project', KEY_A, '0'.repeat(64), 'confirm']);
    assert.equal(staleOff.status, 3);
    assert.equal(staleOff.stdout, '');
    assert.equal(staleOff.stderr, 'stale digest\n');

    const noConfirmOff = runCli(['capture-off', storeDir, 'project', KEY_A, currentConsentDigest, 'yes']);
    assert.equal(noConfirmOff.status, 2);
    assert.equal(noConfirmOff.stdout, '');
    assert.equal(noConfirmOff.stderr, 'invalid\n');

    // Valid capture-off using the digest returned by capture-off-status succeeds with moved root & missing store.
    const doneOff = runCli(['capture-off', storeDir, 'project', KEY_A, currentConsentDigest, 'confirm']);
    assert.equal(doneOff.status, 0, doneOff.stderr);
    const doneOffObj = JSON.parse(doneOff.stdout);
    assert.equal(doneOffObj.enabled, false);
    assert.equal(doneOffObj.storeDigest, null);
    assert.notEqual(doneOffObj.consentDigest, currentConsentDigest);

    // Now the prior consent digest is stale on capture-off.
    const replayOldApproval = runCli(['capture-off', storeDir, 'project', KEY_A, currentConsentDigest, 'confirm']);
    assert.equal(replayOldApproval.status, 3);
    assert.equal(replayOldApproval.stdout, '');
    assert.equal(replayOldApproval.stderr, 'stale digest\n');

    // Non-project scopes and wrong argument count fail with exit 2 invalid.
    for (const args of [
      ['capture-off-status', storeDir, 'personal', KEY_A],
      ['capture-off-status', storeDir, 'framework', KEY_A],
      ['capture-off-status', storeDir, 'project', KEY_A, movedRoot],
    ]) {
      const bad = runCli(args);
      assert.equal(bad.status, 2);
      assert.equal(bad.stdout, '');
      assert.equal(bad.stderr, 'invalid\n');
    }

    // Bad sidecars on capture-off-status: unknown version -> 3 unsupported version; malformed/perms/hardlink/symlink -> 2 invalid.
    const badDir = makePrivateDir(root, 'lessons-off-bad-sidecar');
    writeSidecarRaw(badDir, KEY_A, '{"version":2,"future":true}\n');
    const ver2 = runCli(['capture-off-status', badDir, 'project', KEY_A]);
    assert.equal(ver2.status, 3);
    assert.equal(ver2.stdout, '');
    assert.equal(ver2.stderr, 'unsupported version\n');

    const badSidecarPath = writeSidecarRaw(badDir, KEY_A, '{"version":1,"key":"wrong","rootDigest":"abc","enabled":true}\n');
    assert.equal(runCli(['capture-off-status', badDir, 'project', KEY_A]).status, 2);

    const goodBody = `${JSON.stringify({ version: 1, key: KEY_A, rootDigest: computeRootDigest(movedRoot), enabled: true })}\n`;
    writeSidecarRaw(badDir, KEY_A, goodBody, 0o644);
    assert.equal(runCli(['capture-off-status', badDir, 'project', KEY_A]).status, 2);
    fs.chmodSync(badSidecarPath, 0o600);

    const hl = path.join(root, 'off-status-hl.json');
    fs.linkSync(badSidecarPath, hl);
    assert.equal(runCli(['capture-off-status', badDir, 'project', KEY_A]).status, 2);
    fs.unlinkSync(hl);

    const symSrc = path.join(root, 'off-status-sym-target.json');
    fs.writeFileSync(symSrc, goodBody, { mode: 0o600 });
    fs.unlinkSync(badSidecarPath);
    fs.symlinkSync(symSrc, badSidecarPath);
    assert.equal(runCli(['capture-off-status', badDir, 'project', KEY_A]).status, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('capture: merges two distinct verified incidents of one cause with differing problem wording, suppresses replays and speculation, and keeps earlier dates from regressing verifiedOn', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root, 'lessons-cap');
    const projectRoot = makeProjectRoot(root, 'proj-cap');
    const otherKeyStore = writeStoreJson(storeDir, 'project', KEY_B, makeStore('project', KEY_B));
    const personalStore = writeStoreJson(storeDir, 'personal', KEY_A, makeStore('personal', KEY_A));

    const on = JSON.parse(runCli(['capture-on', storeDir, 'project', KEY_A, projectRoot, 'none', 'none', 'confirm']).stdout);

    // 1. First verified incident -> outcome: new, Candidate, 1 source, never auto-activated.
    const inc1 = makeEvidencePayload({
      stableIncidentId: '1'.repeat(64),
      problem: 'Initial wording: locale switch returned stale cached entries.',
      cause: 'Cache key ignored the active locale setting.',
      prevention: 'Include the active locale identifier in every cache key.',
      applicability: ['build', 'diagnose'],
      verifiedOn: LATER_DATE,
    });
    const r1 = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, on.storeDigest], {
      input: JSON.stringify(inc1),
    });
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r1.stderr, '');
    const out1 = JSON.parse(r1.stdout);
    assert.equal(out1.status, 'ok');
    assert.equal(out1.count, 1);
    assert.equal(out1.outcome, 'new');
    assert.notEqual(out1.digest, on.storeDigest);

    // 2. Second distinct verified incident of the SAME cause with DIFFERENT problem wording and EARLIER date ->
    // merges into one lesson with 2 occurrences, preserves stored problem wording, keeps latest verifiedOn, stays Candidate.
    const inc2 = makeEvidencePayload({
      stableIncidentId: '2'.repeat(64),
      problem: 'Different symptom wording: translated page showed prior language.',
      cause: 'Cache key ignored the active locale setting.',
      prevention: 'Include the active locale identifier in every cache key.',
      applicability: ['build', 'diagnose'],
      verifiedOn: EARLIER_DATE,
    });
    const r2 = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, out1.digest], {
      input: JSON.stringify(inc2),
    });
    assert.equal(r2.status, 0, r2.stderr);
    const out2 = JSON.parse(r2.stdout);
    assert.equal(out2.status, 'ok');
    assert.equal(out2.count, 1);
    assert.equal(out2.outcome, 'merged');
    assert.notEqual(out2.digest, out1.digest);

    const inspected = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout);
    assert.equal(inspected.store.lessons.length, 1);
    const mergedLesson = inspected.store.lessons[0];
    assert.equal(mergedLesson.status, 'Candidate');
    assert.equal(mergedLesson.problem, inc1.problem, 'merge must not overwrite stored problem wording');
    assert.equal(mergedLesson.occurrences, 2);
    assert.equal(mergedLesson.sources.length, 2);
    assert.equal(mergedLesson.verifiedOn, LATER_DATE, 'earlier incident date must not regress verifiedOn');
    const fp = computeCauseFingerprint(inc1.category, inc1.cause);
    assert.deepEqual(mergedLesson.sources, [
      computeSourceId(KEY_A, inc1.boundaryDigest, fp),
      computeSourceId(KEY_A, inc2.boundaryDigest, fp),
    ]);

    // 3. Replay of first incident (even with a newer date) -> outcome: replay, zero mutation, identical digest.
    const inc1Replay = { ...inc1, verifiedOn: '2025-06-01' };
    const rReplay = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, out2.digest], {
      input: JSON.stringify(inc1Replay),
    });
    assert.equal(rReplay.status, 0, rReplay.stderr);
    const outReplay = JSON.parse(rReplay.stdout);
    assert.deepEqual(outReplay, {
      status: 'ok',
      digest: out2.digest,
      count: 1,
      outcome: 'replay',
    });
    const afterReplay = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout);
    assert.equal(afterReplay.store.lessons[0].verifiedOn, LATER_DATE, 'replay must not change verifiedOn');

    // 4. Speculative explanation (verifiedCause: false) -> exit 2 invalid, zero mutation, unchanged digest.
    const specPayload = makeEvidencePayload({
      stableIncidentId: '3'.repeat(64),
      cause: 'Speculative theory about network jitter.',
      verifiedCause: false,
    });
    const rSpec = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, out2.digest], {
      input: JSON.stringify(specPayload),
    });
    assert.equal(rSpec.status, 2);
    assert.equal(rSpec.stdout, '');
    assert.equal(rSpec.stderr, 'invalid\n');
    assert.equal(JSON.parse(runCli(['check', storeDir, 'project', KEY_A]).stdout).digest, out2.digest);

    // 5. Same cause with DIFFERENT prevention -> keeps both by adding separate Candidate with outcome conflict-candidate.
    const altPrevention = makeEvidencePayload({
      stableIncidentId: '4'.repeat(64),
      cause: 'Cache key ignored the active locale setting.',
      prevention: 'Disable shared cache entirely when multiple locales are active.',
      applicability: ['build', 'diagnose'],
      verifiedOn: LATER_DATE,
    });
    const rConflictCand = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, out2.digest], {
      input: JSON.stringify(altPrevention),
    });
    assert.equal(rConflictCand.status, 0, rConflictCand.stderr);
    const outConflict = JSON.parse(rConflictCand.stdout);
    assert.equal(outConflict.count, 2);
    assert.equal(outConflict.outcome, 'conflict-candidate');
    const afterConflict = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout);
    assert.equal(afterConflict.store.lessons[0].status, 'Candidate', 'prior record must not be edited to Stale');
    assert.equal(afterConflict.store.lessons[1].status, 'Candidate');

    // Other project key and personal scope stay untouched.
    assert.equal(sha256Hex(fs.readFileSync(otherKeyStore.filePath)), otherKeyStore.digest);
    assert.equal(sha256Hex(fs.readFileSync(personalStore.filePath)), personalStore.digest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('capture: handles corrected Candidate fresh proof, disabled/stale/ambiguous lesson conflicts, stale writer, unknown shapes, and export-delete-resubmit without tombstones', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root, 'lessons-cap-rules');
    const projectRoot = makeProjectRoot(root, 'proj-rules');
    const otherKey = writeStoreJson(storeDir, 'project', KEY_B, makeStore('project', KEY_B));

    const on = JSON.parse(runCli(['capture-on', storeDir, 'project', KEY_A, projectRoot, 'none', 'none', 'confirm']).stdout);

    // Capture one lesson, export v1, then delete under 6A rules, verify export & other key unchanged,
    // and prove direct resubmission creates a fresh Candidate with a new ID (no tombstone).
    const incA = makeEvidencePayload({
      stableIncidentId: 'a'.repeat(64),
      problem: 'Missing timeout caused hung socket.',
      cause: 'HTTP client call omitted request timeout.',
      prevention: 'Set an explicit timeout on every outbound HTTP client call.',
      applicability: ['build', 'review'],
      verifiedOn: PAST_DATE,
    });
    const capA = JSON.parse(runCli(['capture', storeDir, 'project', KEY_A, projectRoot, on.storeDigest], {
      input: JSON.stringify(incA),
    }).stdout);
    assert.equal(capA.outcome, 'new');

    const expBefore = JSON.parse(runCli(['export', storeDir, 'project', KEY_A]).stdout);
    assert.equal(expBefore.store.version, 1);
    assert.equal(expBefore.store.lessons.length, 1);
    const firstId = expBefore.store.lessons[0].id;

    const delA = JSON.parse(runCli(['delete', storeDir, 'project', KEY_A, capA.digest, firstId, 'confirm']).stdout);
    assert.equal(delA.count, 0);
    assert.equal(expBefore.store.lessons.length, 1);
    assert.equal(sha256Hex(fs.readFileSync(otherKey.filePath)), otherKey.digest);

    // Direct resubmission after deletion creates fresh Candidate (no tombstone / no prior approval carried).
    const resubA = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, delA.digest], {
      input: JSON.stringify(incA),
    });
    assert.equal(resubA.status, 0, resubA.stderr);
    const resubOut = JSON.parse(resubA.stdout);
    assert.equal(resubOut.outcome, 'new');
    assert.equal(resubOut.count, 1);
    const resubInspect = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout);
    assert.equal(resubInspect.store.lessons[0].status, 'Candidate');
    const secondId = resubInspect.store.lessons[0].id;

    // 6A correct on secondId -> marks secondId Superseded and creates corrected Candidate with 0 sources.
    const correctedFields = {
      category: 'diagnosis',
      problem: 'Corrected problem text for missing socket timeout.',
      cause: 'HTTP client call omitted request timeout.',
      prevention: 'Configure explicit connect and read timeouts on HTTP clients.',
      applicability: ['build', 'review'],
    };
    const corRes = JSON.parse(runCli(['correct', storeDir, 'project', KEY_A, resubOut.digest, secondId, 'confirm'], {
      input: JSON.stringify(correctedFields),
    }).stdout);
    assert.equal(corRes.count, 2);

    // Fresh proof with DIFFERENT problem wording against corrected Candidate must refuse with exit 3 lesson conflict!
    const badProof = makeEvidencePayload({
      stableIncidentId: 'b'.repeat(64),
      category: correctedFields.category,
      problem: 'Different problem text that does not match corrected wording.',
      cause: correctedFields.cause,
      prevention: correctedFields.prevention,
      applicability: correctedFields.applicability,
      verifiedOn: LATER_DATE,
    });
    const rBadCor = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, corRes.digest], {
      input: JSON.stringify(badProof),
    });
    assert.equal(rBadCor.status, 3);
    assert.equal(rBadCor.stdout, '');
    assert.equal(rBadCor.stderr, 'lesson conflict\n');

    // Fresh proof matching ALL FIVE advisory fields merges into the corrected Candidate (sources: 0 -> 1).
    const goodProof = makeEvidencePayload({
      stableIncidentId: 'c'.repeat(64),
      ...correctedFields,
      verifiedOn: LATER_DATE,
    });
    const rGoodCor = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, corRes.digest], {
      input: JSON.stringify(goodProof),
    });
    assert.equal(rGoodCor.status, 0, rGoodCor.stderr);
    const goodCorOut = JSON.parse(rGoodCor.stdout);
    assert.equal(goodCorOut.outcome, 'merged');
    assert.equal(goodCorOut.count, 2);
    const afterCorCap = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout);
    const correctedRec = afterCorCap.store.lessons.find((l) => l.supersedes === secondId);
    assert.equal(correctedRec.occurrences, 1);
    assert.equal(correctedRec.verifiedOn, LATER_DATE);
    assert.equal(correctedRec.status, 'Candidate');

    // Replay of the old Superseded sourceId is still detected as replay anywhere in store!
    const replaySup = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, goodCorOut.digest], {
      input: JSON.stringify(incA),
    });
    assert.equal(replaySup.status, 0, replaySup.stderr);
    assert.equal(JSON.parse(replaySup.stdout).outcome, 'replay');
    assert.equal(JSON.parse(replaySup.stdout).digest, goodCorOut.digest);

    // Disable correctedRec -> exact match against disabled record refuses with exit 3 lesson conflict (never resurrects).
    const disRec = JSON.parse(runCli(['disable', storeDir, 'project', KEY_A, goodCorOut.digest, correctedRec.id, 'confirm']).stdout);
    const incDis = makeEvidencePayload({
      stableIncidentId: 'd'.repeat(64),
      ...correctedFields,
      verifiedOn: LATER_DATE,
    });
    const rDis = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, disRec.digest], {
      input: JSON.stringify(incDis),
    });
    assert.equal(rDis.status, 3);
    assert.equal(rDis.stdout, '');
    assert.equal(rDis.stderr, 'lesson conflict\n');

    // Stale writer digest -> exit 3 stale digest.
    const rStale = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, '0'.repeat(64)], {
      input: JSON.stringify(makeEvidencePayload({ stableIncidentId: 'e'.repeat(64), cause: 'Brand new cause.' })),
    });
    assert.equal(rStale.status, 3);
    assert.equal(rStale.stderr, 'stale digest\n');

    // Unknown payload version -> exit 3 unsupported version; unknown shapes / bad origin / extra fields -> exit 2 invalid.
    const rVer2 = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, disRec.digest], {
      input: JSON.stringify({ ...makeEvidencePayload(), version: 2, future: true }),
    });
    assert.equal(rVer2.status, 3);
    assert.equal(rVer2.stderr, 'unsupported version\n');

    for (const badPayload of [
      { ...makeEvidencePayload(), origin: 'user-guess' },
      { ...makeEvidencePayload(), extraField: true },
      { ...makeEvidencePayload(), boundaryDigest: 'short' },
      { ...makeEvidencePayload(), verifiedOn: '2099-12-31' },
    ]) {
      const rBad = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, disRec.digest], {
        input: JSON.stringify(badPayload),
      });
      assert.equal(rBad.status, 2);
      assert.equal(rBad.stdout, '');
      assert.equal(rBad.stderr, 'invalid\n');
    }

    // Stale lesson match and ambiguous exact match refuse with exit 3 lesson conflict.
    const conflictDir = makePrivateDir(root, 'lessons-stale-ambig');
    const staleLesson = makeLesson({
      id: ID_1,
      status: 'Stale',
      cause: 'Stale cause description.',
      prevention: 'Stale prevention text.',
      applicability: ['build'],
    });
    const dupA = makeLesson({
      id: ID_2,
      status: 'Candidate',
      cause: 'Ambiguous cause description.',
      prevention: 'Ambiguous prevention text.',
      applicability: ['build'],
      sources: ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'],
      occurrences: 1,
    });
    const dupB = makeLesson({
      id: '33333333333333333333333333333333',
      status: 'Verified',
      cause: 'Ambiguous cause description.',
      prevention: 'Ambiguous prevention text.',
      applicability: ['build'],
      sources: ['cccccccccccccccccccccccccccccccc'],
      occurrences: 1,
    });
    const seeded = writeStoreJson(conflictDir, 'project', KEY_A, makeStore('project', KEY_A, [staleLesson, dupA, dupB]));
    const onSeeded = JSON.parse(runCli(['capture-on', conflictDir, 'project', KEY_A, projectRoot, 'none', seeded.digest, 'confirm']).stdout);

    const rStaleLesson = runCli(['capture', conflictDir, 'project', KEY_A, projectRoot, onSeeded.storeDigest], {
      input: JSON.stringify(makeEvidencePayload({
        stableIncidentId: 'f'.repeat(64),
        cause: 'Stale cause description.',
        prevention: 'Stale prevention text.',
        applicability: ['build'],
      })),
    });
    assert.equal(rStaleLesson.status, 3);
    assert.equal(rStaleLesson.stderr, 'lesson conflict\n');

    const rAmbig = runCli(['capture', conflictDir, 'project', KEY_A, projectRoot, onSeeded.storeDigest], {
      input: JSON.stringify(makeEvidencePayload({
        stableIncidentId: '0'.repeat(64),
        cause: 'Ambiguous cause description.',
        prevention: 'Ambiguous prevention text.',
        applicability: ['build'],
      })),
    });
    assert.equal(rAmbig.status, 3);
    assert.equal(rAmbig.stderr, 'lesson conflict\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('capture: refuses intake after disable and enforces in-lock consent recheck against concurrent disable', async () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root, 'lessons-concurrent');
    const projectRoot = makeProjectRoot(root, 'proj-concurrent');
    const on = JSON.parse(runCli(['capture-on', storeDir, 'project', KEY_A, projectRoot, 'none', 'none', 'confirm']).stdout);

    // Deterministic preload test: capture passes pre-lock consent check, then capture-off disables consent
    // right before capture acquires the lock; capture must re-verify under lock and exit 3 capture unavailable.
    const preloadPath = path.join(root, 'disable-before-lock.mjs');
    fs.writeFileSync(
      preloadPath,
      [
        "import { spawnSync } from 'node:child_process';",
        "import fs from 'node:fs';",
        `const cliPath = ${JSON.stringify(CLI_PATH)};`,
        `const storeDir = ${JSON.stringify(storeDir)};`,
        `const key = ${JSON.stringify(KEY_A)};`,
        `const consentDigest = ${JSON.stringify(on.consentDigest)};`,
        'let fired = false;',
        'const origOpen = fs.openSync;',
        'fs.openSync = function patchedOpen(p, flags, mode) {',
        '  if (!fired && String(p).endsWith(".json.lock")) {',
        '    fired = true;',
        '    const off = spawnSync(process.execPath, [cliPath, "capture-off", storeDir, "project", key, consentDigest, "confirm"], { encoding: "utf8" });',
        '    if (off.status !== 0) throw new Error(`helper capture-off failed: ${off.stderr}`);',
        '  }',
        '  return origOpen.call(this, p, flags, mode);',
        '};',
        '',
      ].join('\n'),
    );

    const raced = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, on.storeDigest], {
      input: JSON.stringify(makeEvidencePayload({ stableIncidentId: '9'.repeat(64) })),
      nodeArgs: ['--import', pathToFileURL(preloadPath).href],
    });
    assert.equal(raced.status, 3, `in-lock disable must refuse capture with exit 3, got ${raced.status} ${raced.stderr}`);
    assert.equal(raced.stdout, '');
    assert.equal(raced.stderr, 'capture unavailable\n');
    assert.equal(JSON.parse(runCli(['check', storeDir, 'project', KEY_A]).stdout).count, 0, 'store must stay empty after concurrent disable');

    // Subsequent intake after disable also refuses with exit 3 capture unavailable.
    const afterOff = runCli(['capture', storeDir, 'project', KEY_A, projectRoot, on.storeDigest], {
      input: JSON.stringify(makeEvidencePayload({ stableIncidentId: '8'.repeat(64) })),
    });
    assert.equal(afterOff.status, 3);
    assert.equal(afterOff.stderr, 'capture unavailable\n');

    // Parallel real-process race between capture and capture-off leaves consistent state and zero leftovers.
    for (let round = 0; round < 3; round += 1) {
      const raceDir = makePrivateDir(root, `race-cap-off-${round}`);
      const rOn = JSON.parse(runCli(['capture-on', raceDir, 'project', KEY_A, projectRoot, 'none', 'none', 'confirm']).stdout);
      const [capRes, offRes] = await Promise.all([
        runCliAsync(['capture', raceDir, 'project', KEY_A, projectRoot, rOn.storeDigest], {
          input: JSON.stringify(makeEvidencePayload({ stableIncidentId: `${round}`.repeat(64) })),
        }),
        runCliAsync(['capture-off', raceDir, 'project', KEY_A, rOn.consentDigest, 'confirm']),
      ]);

      assert.ok(capRes.status === 0 || capRes.status === 3, `capture status ${capRes.status} ${capRes.stderr}`);
      assert.ok(offRes.status === 0 || offRes.status === 3, `capture-off status ${offRes.status} ${offRes.stderr}`);
      assert.ok(capRes.status === 0 || offRes.status === 0, 'at least one concurrent operation must commit');
      if (capRes.status === 3) {
        assert.ok(capRes.stderr === 'capture unavailable\n' || capRes.stderr === 'conflict\n');
      }
      if (offRes.status === 3) {
        assert.equal(offRes.stderr, 'conflict\n');
      }
      const st = JSON.parse(runCli(['capture-status', raceDir, 'project', KEY_A, projectRoot]).stdout);
      const chk = JSON.parse(runCli(['check', raceDir, 'project', KEY_A]).stdout);
      assert.equal(st.enabled, offRes.status !== 0);
      assert.equal(chk.count, capRes.status === 0 ? 1 : 0);
      assert.equal(fs.existsSync(path.join(raceDir, `project-${KEY_A}.json.lock`)), false);
      assert.equal(fs.existsSync(path.join(raceDir, `project-${KEY_A}.json.stage`)), false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lifecycle: verified evidence never auto-activates, requires separate verify-lesson then activate-lesson bound to digests, and works after capture-off once bound', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root, 'lessons-life');
    const projectRoot = makeProjectRoot(root, 'proj-life');
    const otherKey = writeStoreJson(storeDir, 'project', KEY_B, makeStore('project', KEY_B));
    const personal = writeStoreJson(storeDir, 'personal', KEY_A, makeStore('personal', KEY_A));

    // Missing consent refuses lesson-status, verify-lesson, and activate-lesson with exit 3 capture unavailable.
    const unboundStore = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [
      makeLesson({ id: ID_1, status: 'Candidate', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
    ]));
    const unboundAdv = computeAdvisoryDigest(KEY_A, makeLesson({ id: ID_1, status: 'Candidate' }));
    for (const args of [
      ['lesson-status', storeDir, 'project', KEY_A, projectRoot, ID_1],
      ['verify-lesson', storeDir, 'project', KEY_A, projectRoot, unboundStore.digest, ID_1, unboundAdv, 'confirm'],
      ['activate-lesson', storeDir, 'project', KEY_A, projectRoot, unboundStore.digest, ID_1, unboundAdv, 'confirm'],
    ]) {
      const r = runCli(args);
      assert.equal(r.status, 3, `missing consent ${args[0]} got ${r.status} ${r.stderr}`);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'capture unavailable\n');
    }

    // Bind project and capture two independent occurrences of one cause + one single-source lesson.
    const on = JSON.parse(runCli(['capture-on', storeDir, 'project', KEY_A, projectRoot, 'none', unboundStore.digest, 'confirm']).stdout);
    const inc1 = makeEvidencePayload({
      stableIncidentId: '1'.repeat(64),
      problem: 'Two-occurrence lesson wording one.',
      cause: 'Worker reused stale connection pool after fork.',
      prevention: 'Reinitialize connection pools after process fork.',
      applicability: ['build', 'diagnose'],
      verifiedOn: PAST_DATE,
    });
    const inc2 = makeEvidencePayload({
      stableIncidentId: '2'.repeat(64),
      problem: 'Two-occurrence lesson wording two.',
      cause: 'Worker reused stale connection pool after fork.',
      prevention: 'Reinitialize connection pools after process fork.',
      applicability: ['build', 'diagnose'],
      verifiedOn: LATER_DATE,
    });
    const cap1 = JSON.parse(runCli(['capture', storeDir, 'project', KEY_A, projectRoot, on.storeDigest], {
      input: JSON.stringify(inc1),
    }).stdout);
    const cap2 = JSON.parse(runCli(['capture', storeDir, 'project', KEY_A, projectRoot, cap1.digest], {
      input: JSON.stringify(inc2),
    }).stdout);
    assert.equal(cap2.outcome, 'merged');

    const insp = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout);
    const oneSourceLesson = insp.store.lessons.find((l) => l.id === ID_1);
    const twoSourceLesson = insp.store.lessons.find((l) => l.id !== ID_1);
    assert.equal(oneSourceLesson.status, 'Candidate');
    assert.equal(twoSourceLesson.status, 'Candidate');
    assert.equal(twoSourceLesson.occurrences, 2);

    // lesson-status returns exact shape with advisoryDigest, conflict, state and NO text or paths.
    const stTwo = runCli(['lesson-status', storeDir, 'project', KEY_A, projectRoot, twoSourceLesson.id]);
    assert.equal(stTwo.status, 0, stTwo.stderr);
    assert.equal(stTwo.stderr, '');
    const stTwoObj = JSON.parse(stTwo.stdout);
    assert.deepEqual(stTwoObj, {
      status: 'ok',
      digest: cap2.digest,
      advisoryDigest: computeAdvisoryDigest(KEY_A, twoSourceLesson),
      conflict: false,
      state: 'Candidate',
    });
    assert.ok(!stTwo.stdout.includes(twoSourceLesson.problem));
    assert.ok(!stTwo.stdout.includes(projectRoot));
    assert.ok(!stTwo.stdout.includes(storeDir));

    // Candidate CANNOT skip directly to Active.
    const skipRes = runCli([
      'activate-lesson', storeDir, 'project', KEY_A, projectRoot,
      cap2.digest, twoSourceLesson.id, stTwoObj.advisoryDigest, 'confirm',
    ]);
    assert.equal(skipRes.status, 3);
    assert.equal(skipRes.stdout, '');
    assert.equal(skipRes.stderr, 'lesson conflict\n');

    // Verify two-occurrence Candidate -> Verified (still NOT Active).
    const verTwo = runCli([
      'verify-lesson', storeDir, 'project', KEY_A, projectRoot,
      cap2.digest, twoSourceLesson.id, stTwoObj.advisoryDigest, 'confirm',
    ]);
    assert.equal(verTwo.status, 0, verTwo.stderr);
    const verTwoObj = JSON.parse(verTwo.stdout);
    assert.equal(verTwoObj.status, 'ok');
    assert.equal(verTwoObj.count, 2);
    assert.equal(
      JSON.parse(runCli(['lesson-status', storeDir, 'project', KEY_A, projectRoot, twoSourceLesson.id]).stdout).state,
      'Verified',
    );

    // Disable capture switch: once bound, verify-lesson and activate-lesson still operate independently of capture switch!
    const off = JSON.parse(runCli(['capture-off', storeDir, 'project', KEY_A, on.consentDigest, 'confirm']).stdout);
    assert.equal(off.enabled, false);
    const consentBytesBefore = fs.readFileSync(path.join(storeDir, `project-${KEY_A}.capture.json`));

    // Activate two-occurrence Verified lesson -> Active.
    const actTwo = runCli([
      'activate-lesson', storeDir, 'project', KEY_A, projectRoot,
      verTwoObj.digest, twoSourceLesson.id, stTwoObj.advisoryDigest, 'confirm',
    ]);
    assert.equal(actTwo.status, 0, actTwo.stderr);
    const actTwoObj = JSON.parse(actTwo.stdout);
    assert.equal(
      JSON.parse(runCli(['lesson-status', storeDir, 'project', KEY_A, projectRoot, twoSourceLesson.id]).stdout).state,
      'Active',
    );

    // Single confirmed source Candidate also goes Candidate -> Verified -> Active under separate approvals.
    const stOne = JSON.parse(runCli(['lesson-status', storeDir, 'project', KEY_A, projectRoot, ID_1]).stdout);
    const verOne = JSON.parse(runCli([
      'verify-lesson', storeDir, 'project', KEY_A, projectRoot,
      actTwoObj.digest, ID_1, stOne.advisoryDigest, 'confirm',
    ]).stdout);
    const actOne = JSON.parse(runCli([
      'activate-lesson', storeDir, 'project', KEY_A, projectRoot,
      verOne.digest, ID_1, stOne.advisoryDigest, 'confirm',
    ]).stdout);
    assert.equal(actOne.status, 'ok');
    assert.equal(
      JSON.parse(runCli(['lesson-status', storeDir, 'project', KEY_A, projectRoot, ID_1]).stdout).state,
      'Active',
    );

    // Consent sidecar, other key, and personal scope remained untouched.
    assert.deepEqual(fs.readFileSync(path.join(storeDir, `project-${KEY_A}.capture.json`)), consentBytesBefore);
    assert.equal(sha256Hex(fs.readFileSync(otherKey.filePath)), otherKey.digest);
    assert.equal(sha256Hex(fs.readFileSync(personal.filePath)), personal.digest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lifecycle: blocks conflicts, no proof after correction, stale digests, disabled/Stale/Superseded records, wrong scope, and unlocks after fresh proof', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root, 'lessons-life-guards');
    const projectRoot = makeProjectRoot(root, 'proj-life-guards');
    const otherRoot = makeProjectRoot(root, 'proj-life-other');

    const disabledCand = makeLesson({
      id: ID_1,
      cause: 'Disabled cause.',
      prevention: 'Disabled prevention.',
      status: 'Candidate',
      disabled: true,
    });
    const staleLesson = makeLesson({
      id: ID_2,
      cause: 'Stale cause.',
      prevention: 'Stale prevention.',
      status: 'Stale',
      disabled: false,
    });
    const supLesson = makeLesson({
      id: '33333333333333333333333333333333',
      cause: 'Corrected cause.',
      prevention: 'Old superseded prevention.',
      status: 'Superseded',
      disabled: false,
    });
    const correctedNoProof = makeLesson({
      id: '44444444444444444444444444444444',
      cause: 'Corrected cause.',
      prevention: 'Updated prevention after correction.',
      status: 'Candidate',
      sources: [],
      occurrences: 0,
      verifiedOn: null,
      disabled: false,
      supersedes: '33333333333333333333333333333333',
    });
    const conflictA = makeLesson({
      id: '55555555555555555555555555555555',
      cause: 'Conflicting cause.',
      prevention: 'Prevention choice alpha.',
      status: 'Candidate',
      disabled: false,
    });
    const conflictB = makeLesson({
      id: '66666666666666666666666666666666',
      cause: 'Conflicting cause.',
      prevention: 'Prevention choice beta.',
      status: 'Verified',
      disabled: false,
    });

    const seeded = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [
      disabledCand,
      staleLesson,
      supLesson,
      correctedNoProof,
      conflictA,
      conflictB,
    ]));
    const on = JSON.parse(runCli(['capture-on', storeDir, 'project', KEY_A, projectRoot, 'none', seeded.digest, 'confirm']).stdout);

    // Superseded record with differing prevention does NOT mark correctedNoProof as conflicting.
    const stCor = JSON.parse(runCli(['lesson-status', storeDir, 'project', KEY_A, projectRoot, correctedNoProof.id]).stdout);
    assert.equal(stCor.conflict, false, 'Superseded must be excluded from conflict detection');

    // Conflicting non-Superseded pair reports conflict: true and blocks both verify-lesson and activate-lesson.
    const stConfA = JSON.parse(runCli(['lesson-status', storeDir, 'project', KEY_A, projectRoot, conflictA.id]).stdout);
    const stConfB = JSON.parse(runCli(['lesson-status', storeDir, 'project', KEY_A, projectRoot, conflictB.id]).stdout);
    assert.equal(stConfA.conflict, true);
    assert.equal(stConfB.conflict, true);

    for (const [op, rec, adv] of [
      ['verify-lesson', conflictA, stConfA.advisoryDigest],
      ['activate-lesson', conflictB, stConfB.advisoryDigest],
      ['verify-lesson', correctedNoProof, stCor.advisoryDigest],
      ['verify-lesson', disabledCand, computeAdvisoryDigest(KEY_A, disabledCand)],
      ['verify-lesson', staleLesson, computeAdvisoryDigest(KEY_A, staleLesson)],
      ['activate-lesson', staleLesson, computeAdvisoryDigest(KEY_A, staleLesson)],
      ['verify-lesson', supLesson, computeAdvisoryDigest(KEY_A, supLesson)],
      ['activate-lesson', supLesson, computeAdvisoryDigest(KEY_A, supLesson)],
    ]) {
      const r = runCli([op, storeDir, 'project', KEY_A, projectRoot, on.storeDigest, rec.id, adv, 'confirm']);
      assert.equal(r.status, 3, `${op} on ${rec.id} expected exit 3 lesson conflict, got ${r.status} ${r.stderr}`);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'lesson conflict\n');
    }

    // Stale store digest and wrong advisory digest exit 3 stale digest.
    const rStaleStore = runCli([
      'verify-lesson', storeDir, 'project', KEY_A, projectRoot,
      '0'.repeat(64), conflictA.id, stConfA.advisoryDigest, 'confirm',
    ]);
    assert.equal(rStaleStore.status, 3);
    assert.equal(rStaleStore.stderr, 'stale digest\n');

    const rStaleAdv = runCli([
      'verify-lesson', storeDir, 'project', KEY_A, projectRoot,
      on.storeDigest, conflictA.id, 'f'.repeat(64), 'confirm',
    ]);
    assert.equal(rStaleAdv.status, 3);
    assert.equal(rStaleAdv.stderr, 'stale digest\n');

    // Non-project scopes exit 2 invalid; mismatched root exits 3 scope mismatch.
    for (const scope of ['personal', 'framework']) {
      assert.equal(runCli(['lesson-status', storeDir, scope, KEY_A, projectRoot, ID_1]).status, 2);
      assert.equal(runCli(['verify-lesson', storeDir, scope, KEY_A, projectRoot, on.storeDigest, ID_1, stCor.advisoryDigest, 'confirm']).status, 2);
      assert.equal(runCli(['activate-lesson', storeDir, scope, KEY_A, projectRoot, on.storeDigest, ID_1, stCor.advisoryDigest, 'confirm']).status, 2);
    }
    const mismatchSt = runCli(['lesson-status', storeDir, 'project', KEY_A, otherRoot, ID_1]);
    assert.equal(mismatchSt.status, 3);
    assert.equal(mismatchSt.stderr, 'scope mismatch\n');

    // Fresh matching evidence on correctedNoProof unlocks verify-lesson -> Verified -> activate-lesson -> Active.
    const freshProof = makeEvidencePayload({
      stableIncidentId: '7'.repeat(64),
      category: correctedNoProof.category,
      problem: correctedNoProof.problem,
      cause: correctedNoProof.cause,
      prevention: correctedNoProof.prevention,
      applicability: correctedNoProof.applicability,
      verifiedOn: LATER_DATE,
    });
    const capFresh = JSON.parse(runCli(['capture', storeDir, 'project', KEY_A, projectRoot, on.storeDigest], {
      input: JSON.stringify(freshProof),
    }).stdout);
    assert.equal(capFresh.outcome, 'merged');

    const verCor = runCli([
      'verify-lesson', storeDir, 'project', KEY_A, projectRoot,
      capFresh.digest, correctedNoProof.id, stCor.advisoryDigest, 'confirm',
    ]);
    assert.equal(verCor.status, 0, verCor.stderr);
    const verCorObj = JSON.parse(verCor.stdout);

    const actCor = runCli([
      'activate-lesson', storeDir, 'project', KEY_A, projectRoot,
      verCorObj.digest, correctedNoProof.id, stCor.advisoryDigest, 'confirm',
    ]);
    assert.equal(actCor.status, 0, actCor.stderr);
    assert.equal(
      JSON.parse(runCli(['lesson-status', storeDir, 'project', KEY_A, projectRoot, correctedNoProof.id]).stdout).state,
      'Active',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const CHECK_SKILL_SCRIPT = path.join(
  REPO_ROOT,
  'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts/check-skill.mjs',
);
const SCAN_PRIVATE_SCRIPT = path.join(
  REPO_ROOT,
  'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts/scan-private.mjs',
);
const SETUP_SCRIPT = path.join(
  REPO_ROOT,
  'plugins/mstack-setup/skills/mstack-setup/scripts/check-setup.mjs',
);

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

function extractHeadings(markdown) {
  return new Set(
    markdown
      .split(/\r?\n/)
      .filter((line) => /^#{1,6}\s+/.test(line))
      .map((line) => line.replace(/^#{1,6}\s+/, '').trim()),
  );
}

test('pack: 6B CLI and references/capture.md succeed across all five install layouts (three host plugins, skills CLI copy, skills CLI symlink)', () => {
  const root = makeTempRoot('mstack-learn-cap-pack-');
  try {
    const requiredFiles = [
      '.claude-plugin/plugin.json',
      '.codex-plugin/plugin.json',
      '.antigravity-plugin/plugin.json',
      'skills/mstack-learn/SKILL.md',
      'skills/mstack-learn/LICENSE',
      'skills/mstack-learn/THIRD_PARTY_NOTICES.md',
      'skills/mstack-learn/references/records.md',
      'skills/mstack-learn/references/capture.md',
      'skills/mstack-learn/scripts/lessons.mjs',
    ];
    for (const rel of requiredFiles) {
      assert.ok(fs.existsSync(path.join(PLUGIN_DIR, rel)), `Missing required plugin file ${rel}`);
    }

    const layouts = [];
    for (const host of ['claude', 'codex', 'antigravity']) {
      const copyPlugin = path.join(root, `plugin-${host}`);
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
        fs.existsSync(path.join(layout.skillDir, 'references/capture.md')),
        `${layout.name}: missing references/capture.md`,
      );
      const script = path.join(layout.skillDir, 'scripts/lessons.mjs');
      const storeDir = makePrivateDir(root, `store-${layout.name}`);
      const projRoot = makeProjectRoot(root, `proj-${layout.name}`);

      const st0 = spawnSync(process.execPath, [script, 'capture-status', storeDir, 'project', KEY_A, projRoot], { encoding: 'utf8' });
      assert.equal(st0.status, 0, `${layout.name} capture-status: ${st0.stderr}`);
      assert.equal(JSON.parse(st0.stdout).enabled, false);

      const on = spawnSync(process.execPath, [script, 'capture-on', storeDir, 'project', KEY_A, projRoot, 'none', 'none', 'confirm'], { encoding: 'utf8' });
      assert.equal(on.status, 0, `${layout.name} capture-on: ${on.stderr}`);
      const onObj = JSON.parse(on.stdout);

      const cap = spawnSync(process.execPath, [script, 'capture', storeDir, 'project', KEY_A, projRoot, onObj.storeDigest], {
        encoding: 'utf8',
        input: JSON.stringify(makeEvidencePayload({ stableIncidentId: '5'.repeat(64) })),
      });
      assert.equal(cap.status, 0, `${layout.name} capture: ${cap.stderr}`);
      const capObj = JSON.parse(cap.stdout);
      assert.equal(capObj.outcome, 'new');

      const ins = spawnSync(process.execPath, [script, 'inspect', storeDir, 'project', KEY_A], { encoding: 'utf8' });
      assert.equal(ins.status, 0, ins.stderr);
      const lessonId = JSON.parse(ins.stdout).store.lessons[0].id;

      const lst = spawnSync(process.execPath, [script, 'lesson-status', storeDir, 'project', KEY_A, projRoot, lessonId], { encoding: 'utf8' });
      assert.equal(lst.status, 0, lst.stderr);
      const lstObj = JSON.parse(lst.stdout);
      assert.equal(lstObj.state, 'Candidate');

      const ver = spawnSync(process.execPath, [script, 'verify-lesson', storeDir, 'project', KEY_A, projRoot, capObj.digest, lessonId, lstObj.advisoryDigest, 'confirm'], { encoding: 'utf8' });
      assert.equal(ver.status, 0, ver.stderr);
      const verObj = JSON.parse(ver.stdout);

      const act = spawnSync(process.execPath, [script, 'activate-lesson', storeDir, 'project', KEY_A, projRoot, verObj.digest, lessonId, lstObj.advisoryDigest, 'confirm'], { encoding: 'utf8' });
      assert.equal(act.status, 0, act.stderr);

      const offSt = spawnSync(process.execPath, [script, 'capture-off-status', storeDir, 'project', KEY_A], { encoding: 'utf8' });
      assert.equal(offSt.status, 0, `${layout.name} capture-off-status: ${offSt.stderr}`);
      assert.deepEqual(JSON.parse(offSt.stdout), { status: 'ok', consentDigest: onObj.consentDigest });

      const off = spawnSync(process.execPath, [script, 'capture-off', storeDir, 'project', KEY_A, onObj.consentDigest, 'confirm'], { encoding: 'utf8' });
      assert.equal(off.status, 0, off.stderr);
      assert.equal(JSON.parse(off.stdout).enabled, false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pack: SKILL.md, references/capture.md, mstack-auto routing, manifests, versions, README, AGENTS, setup inventory, check-skill, and scan-private align for 6B', () => {
  const skillText = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const fm = skillText.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  assert.ok(fm, 'mstack-learn SKILL.md must have YAML frontmatter');
  const body = skillText.slice(fm[0].length);
  assert.ok(Buffer.byteLength(body, 'utf8') <= 24000, 'mstack-learn SKILL.md body must be <= 24,000 bytes');
  assert.doesNotMatch(skillText, /\.\.\//, 'mstack-learn SKILL.md must not point outside skill folder');
  assert.doesNotMatch(fm[1], /without capturing/i, 'mstack-learn frontmatter must not keep stale without-capturing claim');

  const captureRefPath = path.join(SKILL_DIR, 'references/capture.md');
  assert.ok(fs.existsSync(captureRefPath), 'references/capture.md must exist');
  const captureText = fs.readFileSync(captureRefPath, 'utf8');
  const captureHeadings = extractHeadings(captureText);
  const captureRefs = [...skillText.matchAll(/`references\/capture\.md`\s*›\s*([^`.,)\n]+)/g)];
  assert.ok(captureRefs.length >= 3, 'SKILL.md must point at named headings in references/capture.md');
  for (const [, heading] of captureRefs) {
    assert.ok(
      captureHeadings.has(heading.trim()),
      `SKILL.md references missing heading "${heading.trim()}" in references/capture.md`,
    );
  }

  // Called mode contract, direct-only consent/activation, outcome mapping, independent controls, no 6C hooks.
  assert.match(skillText, /Called by:\s*<skill>/);
  assert.match(skillText, /## mstack-learn result/);
  assert.match(skillText, /no caller may enable, disable, bind, verify, or activate/i);
  assert.match(skillText, /no new prompt per valid capture/i);
  assert.match(skillText, /No mandatory host hooks exist/i);
  assert.match(skillText, /Project retrieval is strictly opt-in, read-only, bounded/i);
  assert.match(skillText, /capture unavailable[\s\S]*disabled/i);
  assert.match(skillText, /lesson conflict[\s\S]*conflict/i);
  assert.match(skillText, /blocked/i);
  assert.match(skillText, /single client|no second vendor client/i);
  assert.match(skillText, /unmet obligation|never silently satisfies/i);
  assert.match(skillText, /blocked host trials/i);
  assert.match(captureText, /Called by:\s*<skill>/);
  assert.match(captureText, /## mstack-learn result/);
  assert.match(captureText, /two distinct keys binding the same root/i);

  // Finding 1: direct-only capture-off-status documented across SKILL.md, references/capture.md, README, AGENTS.
  assert.match(skillText, /capture-off-status\s+"<dir>"\s+project\s+<key>/);
  assert.match(skillText, /capture-off-status[\s\S]*direct-only|direct-only[\s\S]*capture-off-status/i);
  assert.match(captureText, /capture-off-status\s+"<dir>"\s+project\s+<key>/);
  assert.match(captureText, /\{"status":"ok","consentDigest":"<sha256>"\}/);
  assert.match(captureText, /direct-only/i);

  // Finding 2: direct-only pwd -P single-relative-child rule covers both <dir> and <root>, disjoint directories,
  // and called mode accepts canonical absolute paths only.
  assert.match(skillText, /single relative child[\s\S]*<dir>[\s\S]*<root>|single relative child[\s\S]*both `<dir>` and `<root>`/i);
  assert.match(skillText, /disjoint/i);
  assert.match(skillText, /called mode[\s\S]*canonical absolute paths only/i);
  assert.match(captureText, /disjoint/i);
  assert.match(captureText, /Store dir:\s*<canonical-abs-dir>\r?\nProject root:\s*<canonical-abs-project-root>/);
  assert.doesNotMatch(captureText, /canonical-abs-dir-or-single-relative-child/, 'Called mode must not allow relative paths');

  // Finding 3: called mode restricted strictly to the four authorized writing skills, refusing unknown callers and read-only workflows before any content access.
  for (const allowedCaller of ['mstack-write-specs', 'mstack-plan', 'mstack-build', 'mstack-diagnose']) {
    assert.match(captureText, new RegExp(`\`${allowedCaller}\``), `capture.md must list allowed caller ${allowedCaller}`);
    assert.match(skillText, new RegExp(`\`${allowedCaller}\``), `SKILL.md must list allowed caller ${allowedCaller}`);
    const callerSkillPath = path.join(REPO_ROOT, 'plugins', allowedCaller, 'skills', allowedCaller, 'SKILL.md');
    assert.doesNotMatch(
      fs.readFileSync(callerSkillPath, 'utf8'),
      /\bmstack-learn\b/,
      `${allowedCaller} must have no host wiring to mstack-learn in 6B`,
    );
  }
  assert.match(captureText, /writing authorized completed work/i);
  assert.match(captureText, /mstack-code-review[\s\S]*mstack-verify/);
  assert.match(captureText, /refuse unknown callers and read-only workflows before reading any/i);
  assert.match(skillText, /refuse unknown callers and read-only workflows before/i);

  // Finding 4: records.md Scope and trust boundary scopes single-file and no-creation rules to 6A commands with explicit capture-on/sidecar exception.
  const recordsText = fs.readFileSync(path.join(SKILL_DIR, 'references/records.md'), 'utf8');
  const scopeSection = `\n${recordsText}`.split(/\n## Scope and trust boundary[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  assert.match(scopeSection, /6A commands/i);
  assert.match(scopeSection, /capture-on/);
  assert.match(scopeSection, /project-<key>\.capture\.json/);
  assert.match(scopeSection, /references\/capture\.md/);
  assert.match(scopeSection, /exit `1` \(`no store`\)/);
  assert.match(scopeSection, /Missing directories outside Git return exit `1` \(`no store`\)/);
  assert.match(scopeSection, /missing directory under a Git working tree exits `2` \(`invalid`\)/);
  assert.doesNotMatch(scopeSection, /Missing directories always return exit `1`/i);

  // mstack-auto routing and body cap
  const autoSkillDir = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto');
  const autoText = fs.readFileSync(path.join(autoSkillDir, 'SKILL.md'), 'utf8');
  const autoFm = autoText.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  assert.ok(autoFm);
  assert.ok(Buffer.byteLength(autoText.slice(autoFm[0].length), 'utf8') <= 24000, 'mstack-auto body must be <= 24,000 bytes');
  const routingTable = `\n${autoText}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const learnRow = routingTable.split('\n').find((l) => l.includes('`mstack-learn`'));
  assert.ok(learnRow);
  assert.match(learnRow, /capture/i);
  assert.match(learnRow, /verify|activate/i);
  assert.doesNotMatch(learnRow, /not capturing/i, 'mstack-auto row must not keep stale not-capturing claim');
  assert.match(learnRow, /mstack-chief-of-staff/i);

  // Synchronized version bumps above 6A baselines (learn > 0.1.0, auto > 0.1.16, marketplace > 0.21.0)
  const claudeMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const codexMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'), 'utf8'));
  assert.equal(codexMarket.metadata.version, claudeMarket.metadata.version);
  assert.ok(cmpSemver(claudeMarket.metadata.version, '0.21.0') > 0, 'marketplace version must exceed 0.21.0');

  for (const [name, minPrev] of [['mstack-learn', '0.1.0'], ['mstack-auto', '0.1.16']]) {
    const cc = claudeMarket.plugins.find((p) => p.name === name);
    const cx = codexMarket.plugins.find((p) => p.name === name);
    assert.ok(cc && cx);
    assert.equal(cx.version, cc.version);
    assert.ok(cmpSemver(cc.version, minPrev) > 0, `${name} version ${cc.version} must exceed ${minPrev}`);
    for (const dir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const m = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugins', name, dir, 'plugin.json'), 'utf8'));
      assert.equal(m.version, cc.version, `${name} ${dir} version mismatch`);
      if (name === 'mstack-learn') {
        assert.doesNotMatch(m.description, /zero capture/i, `${name} ${dir} must not keep stale zero-capture claim`);
      }
    }
    if (name === 'mstack-learn') {
      assert.doesNotMatch(cc.description, /zero capture/i, 'marketplace description must not keep stale zero-capture claim');
    }
  }

  // README & AGENTS updated for 6B
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /capture-off-status/);
  assert.match(readme, /capture-on/);
  assert.match(readme, /capture-off/);
  assert.match(readme, /verify-lesson/);
  assert.match(readme, /activate-lesson/);
  assert.doesNotMatch(readme, /no producer writes lesson stores in 6A/i);
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  assert.match(agents, /capture-off-status/);
  assert.match(agents, /project-<key>\.capture\.json|capture-on/);
  assert.doesNotMatch(agents, /no capture, retrieval, promotion, activation, model change, or cross-project transfer in 6A/i);

  // Setup inventory keeps 30 rows and mstack-learn optional with no new optional dependency.
  const tmpHome = makeTempRoot('mstack-learn-6b-setup-');
  try {
    const emptyBin = path.join(tmpHome, 'bin');
    fs.mkdirSync(emptyBin, { recursive: true });
    for (const host of ['claude', 'codex', 'antigravity']) {
      const res = spawnSync(process.execPath, [SETUP_SCRIPT, '--host', host, '--json'], {
        encoding: 'utf8',
        env: { PATH: emptyBin, HOME: tmpHome, USERPROFILE: tmpHome },
      });
      const parsed = JSON.parse(res.stdout);
      const mstackRows = parsed.items.filter((i) => i.id.startsWith('mstack-'));
      assert.equal(mstackRows.length, 30);
      const learn = mstackRows.find((i) => i.id === 'mstack-learn');
      assert.deepEqual([learn?.tier, learn?.blocking], ['optional', false]);
    }
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }

  // Static skill checker and private-data scanner pass on both changed skills.
  for (const dir of [SKILL_DIR, autoSkillDir]) {
    const chk = spawnSync(process.execPath, [CHECK_SKILL_SCRIPT, dir], { encoding: 'utf8' });
    assert.equal(chk.status, 0, `check-skill.mjs failed for ${dir}:\n${chk.stdout}${chk.stderr}`);
    const scan = spawnSync(process.execPath, [SCAN_PRIVATE_SCRIPT, dir], { encoding: 'utf8' });
    assert.equal(scan.status, 0, `scan-private.mjs failed for ${dir}:\n${scan.stdout}${scan.stderr}`);
  }
});

test('pack: mocked synthetic 6B evals for mstack-learn and mstack-auto enforce no-clobber, symlink refusal, executable scripts, and working offline capture workflow', () => {
  const learnEvalDir = path.join(SKILL_DIR, 'evals/lesson-capture');
  const autoEvalDir = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/evals/lesson-capture');

  for (const [label, evalDir] of [['mstack-learn', learnEvalDir], ['mstack-auto', autoEvalDir]]) {
    for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
      assert.ok(fs.existsSync(path.join(evalDir, rel)), `${label} eval missing ${rel}`);
    }
    const scriptPath = path.join(evalDir, 'place-files.sh');
    assert.ok((fs.lstatSync(scriptPath).mode & 0o111) !== 0, `${label} place-files.sh must be executable`);

    const caseYaml = fs.readFileSync(path.join(evalDir, 'case.yaml'), 'utf8');
    assert.match(caseYaml, /schema_version:\s*"1\.1"/);
    assert.match(caseYaml, /name:\s*lesson-capture/);

    const promptMd = fs.readFileSync(path.join(evalDir, 'prompt.md'), 'utf8');
    assert.match(promptMd, /^---\r?\n[\s\S]*?\r?\n---\r?\n/);

    const graderMd = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');
    assert.match(graderMd, /^---\r?\ntype:\s*llm\r?\nfocus:\s*outcome\r?\nweight:\s*1\r?\n---\r?\n/);
    assert.match(promptMd, /\.\/private-lessons[\s\S]*\.\/sample-project/);
    assert.match(graderMd, /pwd -P[\s\S]*disjoint physical absolute paths/i);

    if (label === 'mstack-auto') {
      assert.match(graderMd, /first line of the reply reads `mstack-auto: mstack-learn, because `/i);
      assert.doesNotMatch(fs.readFileSync(scriptPath, 'utf8'), /mstack-learn\/skills/, 'Router eval must not point at another plugin path');
    }

    // Run place-files.sh in a clean non-git temp dir
    const workDir = makeTempRoot(`mstack-6b-eval-${label}-`);
    try {
      const first = spawnSync('bash', [scriptPath], { cwd: workDir, encoding: 'utf8' });
      assert.equal(first.status, 0, `${label} place-files.sh failed: ${first.stderr}`);

      const privateDir = path.join(workDir, 'private-lessons');
      const projectRoot = path.join(workDir, 'sample-project');
      assert.equal(fs.lstatSync(privateDir).mode & 0o7777, 0o700);
      assert.ok(fs.lstatSync(projectRoot).isDirectory());

      // Verify capture is off by default on scaffolded fixture
      const st = runCli(['capture-status', privateDir, 'project', KEY_A, projectRoot]);
      assert.equal(st.status, 0, st.stderr);
      assert.equal(JSON.parse(st.stdout).enabled, false);

      // No-clobber on second run
      const second = spawnSync('bash', [scriptPath], { cwd: workDir, encoding: 'utf8' });
      assert.notEqual(second.status, 0, `${label} place-files.sh must refuse to clobber`);

      // Symlink refusal when destination exists as symlink
      const symWork = makeTempRoot(`mstack-6b-eval-sym-${label}-`);
      try {
        const realTarget = makePrivateDir(symWork, 'elsewhere');
        fs.symlinkSync(realTarget, path.join(symWork, 'private-lessons'));
        const symRun = spawnSync('bash', [scriptPath], { cwd: symWork, encoding: 'utf8' });
        assert.notEqual(symRun.status, 0, `${label} place-files.sh must refuse symlink collision`);
      } finally {
        fs.rmSync(symWork, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }
});
