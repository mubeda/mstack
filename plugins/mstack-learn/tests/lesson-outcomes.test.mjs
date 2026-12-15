import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
const ID_3 = '33333333333333333333333333333333';
const SRC_1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SRC_2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const PROOF_1 = '1'.repeat(64);
const PROOF_2 = '2'.repeat(64);
const PAST_DATE = '2025-02-10';
const EARLIER_DATE = '2025-02-09';
const LATER_DATE = '2025-03-15';

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const YESTERDAY_UTC = '2030-06-14';
const TODAY_UTC = '2030-06-15';
const TOMORROW_UTC = '2030-06-16';
const FIXED_NOW_UTC = `${TODAY_UTC}T12:00:00.000Z`;
const CROSSING_BEFORE_UTC = `${TODAY_UTC}T23:59:59.000Z`;
const CROSSING_AFTER_UTC = `${TOMORROW_UTC}T00:00:01.000Z`;

const CLOCK_PRELOAD_CJS = `'use strict';
const fs = require('node:fs');
const RealDate = Date;
let currentMs = RealDate.parse(process.env.MSTACK_TEST_NOW_UTC || '');
if (!Number.isFinite(currentMs)) {
  throw new Error('invalid MSTACK_TEST_NOW_UTC');
}
const afterLockIso = process.env.MSTACK_TEST_AFTER_LOCK_UTC || '';
const lockPath = process.env.MSTACK_TEST_LOCK_PATH || '';
const observedPath = process.env.MSTACK_TEST_LOCK_OBSERVED_PATH || '';

function FakeDate(...args) {
  if (!(this instanceof FakeDate)) {
    return new RealDate(currentMs).toString();
  }
  if (args.length === 0) {
    return new RealDate(currentMs);
  }
  return new RealDate(...args);
}
FakeDate.UTC = RealDate.UTC;
FakeDate.parse = RealDate.parse;
FakeDate.now = () => currentMs;
FakeDate.prototype = RealDate.prototype;
globalThis.Date = FakeDate;

if (afterLockIso && lockPath) {
  const afterLockMs = RealDate.parse(afterLockIso);
  if (!Number.isFinite(afterLockMs)) {
    throw new Error('invalid MSTACK_TEST_AFTER_LOCK_UTC');
  }
  let crossed = false;
  const origOpenSync = fs.openSync;
  const exclMask = fs.constants.O_CREAT | fs.constants.O_EXCL;
  fs.openSync = function wrappedOpenSync(filePath, flags) {
    const fd = origOpenSync.apply(this, arguments);
    if (
      !crossed &&
      typeof filePath === 'string' &&
      filePath === lockPath &&
      typeof flags === 'number' &&
      (flags & exclMask) === exclMask
    ) {
      crossed = true;
      currentMs = afterLockMs;
      if (observedPath) {
        fs.writeFileSync(observedPath, '1\\n', 'utf8');
      }
    }
    return fd;
  };
}
`;

function computeRootDigest(canonicalRoot) {
  return sha256Hex(Buffer.from(JSON.stringify(['mstack-learn-root-v1', canonicalRoot]), 'utf8'));
}

function computeReverifyReceipt(key, id, expectedStoreDigest, verifiedOn, proofDigest) {
  return sha256Hex(
    Buffer.from(
      JSON.stringify(['mstack-learn-reverify-v1', key, id, expectedStoreDigest, verifiedOn, proofDigest]),
      'utf8',
    ),
  );
}

function makeTempRoot(prefix = 'mstack-learn-outcomes-') {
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
    problem: 'Parser rejected compact query syntax after dependency update.',
    cause: 'Legacy parser required spaces around every comma separator.',
    prevention: 'Format compact query arguments with spaces before calling parser.',
    applicability: ['build', 'diagnose', 'plan'],
    sources: [SRC_1, SRC_2],
    occurrences: 2,
    status: 'Active',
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

function makeReverifyPayload(overrides = {}) {
  return {
    version: 1,
    verifiedOn: TODAY_UTC,
    proofDigest: PROOF_1,
    current: true,
    verifiedCause: true,
    ...overrides,
  };
}

function makeRetrieveRequest(overrides = {}) {
  return {
    version: 1,
    caller: 'build',
    terms: ['compact', 'parser', 'query'],
    size: 'standard',
    context: 'current',
    currentSince: '',
    ...overrides,
  };
}

function writeClockPreload(dir) {
  const filePath = path.join(dir, 'fixed-clock.cjs');
  fs.writeFileSync(filePath, CLOCK_PRELOAD_CJS, 'utf8');
  return filePath;
}

function buildClockSpawn(clock, baseEnv = process.env) {
  const env = { ...baseEnv };
  env.MSTACK_TEST_NOW_UTC = clock.nowUtc ?? FIXED_NOW_UTC;
  if (clock.afterLockUtc) env.MSTACK_TEST_AFTER_LOCK_UTC = clock.afterLockUtc;
  else delete env.MSTACK_TEST_AFTER_LOCK_UTC;
  if (clock.lockPath) env.MSTACK_TEST_LOCK_PATH = clock.lockPath;
  else delete env.MSTACK_TEST_LOCK_PATH;
  if (clock.observedPath) env.MSTACK_TEST_LOCK_OBSERVED_PATH = clock.observedPath;
  else delete env.MSTACK_TEST_LOCK_OBSERVED_PATH;
  return {
    nodeArgs: ['--require', clock.preloadPath],
    env,
  };
}

function runCli(args, options = {}) {
  const clockSpawn = options.clock ? buildClockSpawn(options.clock, options.env ?? process.env) : null;
  const nodeArgs = [
    ...(clockSpawn ? clockSpawn.nodeArgs : []),
    ...(options.nodeArgs ?? []),
    options.cliPath ?? CLI_PATH,
    ...args,
  ];
  return spawnSync(process.execPath, nodeArgs, {
    encoding: 'utf8',
    input: options.input,
    cwd: options.cwd ?? REPO_ROOT,
    env: clockSpawn ? clockSpawn.env : (options.env ?? process.env),
  });
}

function makeClockRunner(root, clockOverrides = {}) {
  const clock = { preloadPath: writeClockPreload(root), ...clockOverrides };
  return (args, options = {}) => runCli(args, { clock, ...options });
}

test('maintenance: changed dependency withdraws obsolete advice, excludes retrieval, reverifies to inactive Verified, and requires separate activation', () => {
  const root = makeTempRoot();
  try {
    const run = makeClockRunner(root);
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'proj-a');
    const projB = makeProjectRoot(root, 'proj-b');

    const unrelated = makeLesson({
      id: ID_2,
      category: 'ci',
      problem: 'Timeout flag reset during pipeline retry.',
      cause: 'Default runner option cleared custom timeout setting.',
      prevention: 'Pass explicit timeout flag on every retry command.',
      applicability: ['build'],
      sources: ['cccccccccccccccccccccccccccccccc'],
      occurrences: 1,
      status: 'Active',
      verifiedOn: PAST_DATE,
    });
    const storeA = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [makeLesson(), unrelated]));
    const storeB = writeStoreJson(storeDir, 'project', KEY_B, makeStore('project', KEY_B, [makeLesson()]));
    const capA = writeSidecarJson(storeDir, KEY_A, 'capture', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: false,
    });
    const retA = writeSidecarJson(storeDir, KEY_A, 'retrieval', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: false,
    });
    const capB = writeSidecarJson(storeDir, KEY_B, 'capture', {
      version: 1,
      key: KEY_B,
      rootDigest: computeRootDigest(projB),
      enabled: true,
    });

    // Compare retrieve disabled versus selected on recurring task with retrieval off then on.
    const retOffRes = run(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest()),
    });
    assert.equal(retOffRes.status, 0, retOffRes.stderr);
    assert.deepEqual(JSON.parse(retOffRes.stdout), {
      version: 1,
      status: 'ok',
      reason: 'disabled',
      lessons: [],
      overBudgetId: null,
    });

    const retOnRes = run(['retrieval-on', storeDir, 'project', KEY_A, projA, retA.digest, storeA.digest, 'confirm']);
    assert.equal(retOnRes.status, 0, retOnRes.stderr);

    const retSelected = run(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest()),
    });
    assert.equal(retSelected.status, 0, retSelected.stderr);
    const selectedJson = JSON.parse(retSelected.stdout);
    assert.equal(selectedJson.reason, 'selected');
    assert.equal(selectedJson.lessons.length, 1);
    assert.equal(selectedJson.lessons[0].id, ID_1);

    // Changed dependency with stale context excludes read-only without mutating store.
    const staleContextRes = run(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest({ context: 'stale' })),
    });
    assert.equal(staleContextRes.status, 0, staleContextRes.stderr);
    assert.deepEqual(JSON.parse(staleContextRes.stdout), {
      version: 1,
      status: 'ok',
      reason: 'context',
      lessons: [],
      overBudgetId: null,
    });
    assert.equal(sha256Hex(fs.readFileSync(storeA.filePath)), storeA.digest);

    // Cross-project reuse refusal: projB cannot mark or reverify KEY_A.
    const crossMark = run(['mark-stale', storeDir, 'project', KEY_A, projB, storeA.digest, ID_1, 'confirm']);
    assert.equal(crossMark.status, 3);
    assert.equal(crossMark.stdout, '');
    assert.equal(crossMark.stderr, 'scope mismatch\n');

    // Direct mark-stale in projA (even with capture disabled).
    const markRes = run(['mark-stale', storeDir, 'project', KEY_A, projA, storeA.digest, ID_1, 'confirm']);
    assert.equal(markRes.status, 0, markRes.stderr);
    assert.equal(markRes.stderr, '');
    const markJson = JSON.parse(markRes.stdout);
    assert.deepEqual(Object.keys(markJson).sort(), ['digest', 'receipt', 'state', 'status']);
    assert.equal(markJson.status, 'ok');
    assert.equal(markJson.state, 'Stale');
    assert.equal(markJson.receipt, null);
    assert.notEqual(markJson.digest, storeA.digest);

    // Retrieval now returns zero lessons even with current context.
    const afterMarkRet = run(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest()),
    });
    assert.equal(afterMarkRet.status, 0, afterMarkRet.stderr);
    assert.deepEqual(JSON.parse(afterMarkRet.stdout), {
      version: 1,
      status: 'ok',
      reason: 'no-match',
      lessons: [],
      overBudgetId: null,
    });

    // Reverify with fresh evidence -> transitions to Verified (inactive), updates verifiedOn only, preserves counts/sources.
    const reverifyPayload = makeReverifyPayload({ verifiedOn: TODAY_UTC, proofDigest: PROOF_1 });
    const reverifyRes = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, markJson.digest, ID_1, 'confirm'], {
      input: JSON.stringify(reverifyPayload),
    });
    assert.equal(reverifyRes.status, 0, reverifyRes.stderr);
    assert.equal(reverifyRes.stderr, '');
    const reverifyJson = JSON.parse(reverifyRes.stdout);
    const expectedReceipt = computeReverifyReceipt(KEY_A, ID_1, markJson.digest, TODAY_UTC, PROOF_1);
    assert.deepEqual(reverifyJson, {
      status: 'ok',
      digest: sha256Hex(fs.readFileSync(storeA.filePath)),
      state: 'Verified',
      receipt: expectedReceipt,
    });

    // Store preserves occurrences, sources, unrelated record, and saves neither proofDigest nor receipt.
    const rawAfterReverify = fs.readFileSync(storeA.filePath, 'utf8');
    assert.equal(rawAfterReverify.includes(PROOF_1), false);
    assert.equal(rawAfterReverify.includes(expectedReceipt), false);
    const parsedStore = JSON.parse(rawAfterReverify);
    const lesson1 = parsedStore.lessons.find((l) => l.id === ID_1);
    const lesson2 = parsedStore.lessons.find((l) => l.id === ID_2);
    assert.equal(lesson1.status, 'Verified');
    assert.equal(lesson1.verifiedOn, TODAY_UTC);
    assert.deepEqual(lesson1.sources, [SRC_1, SRC_2]);
    assert.equal(lesson1.occurrences, 2);
    assert.deepEqual(lesson2, unrelated);

    // No new sidecars created and capture sidecar / project B untouched.
    const dirEntries = fs.readdirSync(storeDir).sort();
    assert.deepEqual(dirEntries, [
      `project-${KEY_A}.capture.json`,
      `project-${KEY_A}.json`,
      `project-${KEY_A}.retrieval.json`,
      `project-${KEY_B}.capture.json`,
      `project-${KEY_B}.json`,
    ]);
    assert.equal(fs.readFileSync(capA.filePath, 'utf8'), capA.raw);
    assert.equal(fs.readFileSync(storeB.filePath, 'utf8'), storeB.raw);
    assert.equal(fs.readFileSync(capB.filePath, 'utf8'), capB.raw);

    // Verified lesson stays inactive in retrieval until separate activation.
    const whileVerifiedRet = run(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest()),
    });
    assert.equal(whileVerifiedRet.status, 0, whileVerifiedRet.stderr);
    assert.equal(JSON.parse(whileVerifiedRet.stdout).reason, 'no-match');
    assert.deepEqual(JSON.parse(whileVerifiedRet.stdout).lessons, []);

    // Separate activation via lesson-status + activate-lesson (works even with capture disabled).
    const lsRes = run(['lesson-status', storeDir, 'project', KEY_A, projA, ID_1]);
    assert.equal(lsRes.status, 0, lsRes.stderr);
    const lsJson = JSON.parse(lsRes.stdout);
    assert.equal(lsJson.state, 'Verified');
    assert.equal(lsJson.conflict, false);

    const actRes = run([
      'activate-lesson',
      storeDir,
      'project',
      KEY_A,
      projA,
      lsJson.digest,
      ID_1,
      lsJson.advisoryDigest,
      'confirm',
    ]);
    assert.equal(actRes.status, 0, actRes.stderr);

    // Same-day currentSince cutoff still excludes a lesson reverified today UTC.
    const sameDayCutoff = run(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest({ currentSince: TODAY_UTC })),
    });
    assert.equal(sameDayCutoff.status, 0, sameDayCutoff.stderr);
    assert.equal(JSON.parse(sameDayCutoff.stdout).reason, 'no-match');

    // Empty or earlier currentSince selects the reactivated lesson again.
    const earlierCutoff = run(['retrieve', storeDir, 'project', KEY_A, projA], {
      input: JSON.stringify(makeRetrieveRequest({ currentSince: PAST_DATE })),
    });
    assert.equal(earlierCutoff.status, 0, earlierCutoff.stderr);
    const reactivated = JSON.parse(earlierCutoff.stdout);
    assert.equal(reactivated.reason, 'selected');
    assert.equal(reactivated.lessons.length, 1);
    assert.equal(reactivated.lessons[0].id, ID_1);
    assert.equal(reactivated.lessons[0].verifiedOn, TODAY_UTC);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('maintenance: retrieval-only binding allows mark-stale and reverify-lesson even when disabled, but lesson-status and activate-lesson refuse without capture binding', () => {
  const root = makeTempRoot();
  try {
    const run = makeClockRunner(root);
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'proj-ret-only');
    const storeA = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [makeLesson({ status: 'Verified' })]));
    const retA = writeSidecarJson(storeDir, KEY_A, 'retrieval', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: false,
    });

    // mark-stale succeeds on Verified with retrieval-only disabled binding.
    const markRes = run(['mark-stale', storeDir, 'project', KEY_A, projA, storeA.digest, ID_1, 'confirm']);
    assert.equal(markRes.status, 0, markRes.stderr);
    const markJson = JSON.parse(markRes.stdout);
    assert.equal(markJson.state, 'Stale');
    assert.equal(markJson.receipt, null);

    // reverify-lesson succeeds with retrieval-only binding -> lands on Verified with today UTC.
    const revRes = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, markJson.digest, ID_1, 'confirm'], {
      input: JSON.stringify(makeReverifyPayload({ verifiedOn: TODAY_UTC, proofDigest: PROOF_1 })),
    });
    assert.equal(revRes.status, 0, revRes.stderr);
    const revJson = JSON.parse(revRes.stdout);
    assert.equal(revJson.state, 'Verified');
    assert.equal(JSON.parse(fs.readFileSync(storeA.filePath, 'utf8')).lessons[0].verifiedOn, TODAY_UTC);

    // No capture sidecar was created automatically, and retrieval sidecar stayed unchanged.
    assert.equal(fs.existsSync(path.join(storeDir, `project-${KEY_A}.capture.json`)), false);
    assert.equal(fs.readFileSync(retA.filePath, 'utf8'), retA.raw);

    // 6B lesson-status and activate-lesson refuse without a separately authorized capture binding.
    const lsRes = run(['lesson-status', storeDir, 'project', KEY_A, projA, ID_1]);
    assert.equal(lsRes.status, 3);
    assert.equal(lsRes.stdout, '');
    assert.equal(lsRes.stderr, 'capture unavailable\n');

    const actRes = run([
      'activate-lesson',
      storeDir,
      'project',
      KEY_A,
      projA,
      revJson.digest,
      ID_1,
      'a'.repeat(64),
      'confirm',
    ]);
    assert.equal(actRes.status, 3);
    assert.equal(actRes.stdout, '');
    assert.equal(actRes.stderr, 'capture unavailable\n');
    assert.equal(fs.existsSync(path.join(storeDir, `project-${KEY_A}.capture.json`)), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('maintenance: neither binding, contradictory sidecars, invalid sidecars, personal/framework scopes, stale digests, and missing confirm refuse cleanly', () => {
  const root = makeTempRoot();
  try {
    const run = makeClockRunner(root);
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'proj-a');
    const projB = makeProjectRoot(root, 'proj-b');

    const storeActive = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [makeLesson()]));
    const personalStore = writeStoreJson(storeDir, 'personal', KEY_A, makeStore('personal', KEY_A, [makeLesson()]));
    const frameworkStore = writeStoreJson(storeDir, 'framework', KEY_A, makeStore('framework', KEY_A, [makeLesson()]));

    // Personal and framework scopes refused with exit 2 invalid.
    for (const scope of ['personal', 'framework']) {
      const digest = scope === 'personal' ? personalStore.digest : frameworkStore.digest;
      const m = run(['mark-stale', storeDir, scope, KEY_A, projA, digest, ID_1, 'confirm']);
      assert.equal(m.status, 2);
      assert.equal(m.stdout, '');
      assert.equal(m.stderr, 'invalid\n');

      const r = run(['reverify-lesson', storeDir, scope, KEY_A, projA, digest, ID_1, 'confirm'], {
        input: JSON.stringify(makeReverifyPayload()),
      });
      assert.equal(r.status, 2);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'invalid\n');
    }

    // Neither binding exists -> exit 3 capture unavailable, store unchanged.
    const noBindMark = run(['mark-stale', storeDir, 'project', KEY_A, projA, storeActive.digest, ID_1, 'confirm']);
    assert.equal(noBindMark.status, 3);
    assert.equal(noBindMark.stdout, '');
    assert.equal(noBindMark.stderr, 'capture unavailable\n');

    const noBindRev = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, storeActive.digest, ID_1, 'confirm'], {
      input: JSON.stringify(makeReverifyPayload()),
    });
    assert.equal(noBindRev.status, 3);
    assert.equal(noBindRev.stdout, '');
    assert.equal(noBindRev.stderr, 'capture unavailable\n');
    assert.equal(fs.readFileSync(storeActive.filePath, 'utf8'), storeActive.raw);

    // Contradictory sidecars (capture matches projA, retrieval matches projB) -> exit 3 scope mismatch.
    writeSidecarJson(storeDir, KEY_A, 'capture', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: true,
    });
    writeSidecarJson(storeDir, KEY_A, 'retrieval', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projB),
      enabled: false,
    });

    const mismatchMark = run(['mark-stale', storeDir, 'project', KEY_A, projA, storeActive.digest, ID_1, 'confirm']);
    assert.equal(mismatchMark.status, 3);
    assert.equal(mismatchMark.stderr, 'scope mismatch\n');
    const mismatchRev = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, storeActive.digest, ID_1, 'confirm'], {
      input: JSON.stringify(makeReverifyPayload()),
    });
    assert.equal(mismatchRev.status, 3);
    assert.equal(mismatchRev.stderr, 'scope mismatch\n');

    // Invalid sidecar (corrupt JSON) -> exit 2 invalid.
    writeSidecarRaw(storeDir, KEY_A, 'retrieval', '{not-json', 0o600);
    const badSidecarMark = run(['mark-stale', storeDir, 'project', KEY_A, projA, storeActive.digest, ID_1, 'confirm']);
    assert.equal(badSidecarMark.status, 2);
    assert.equal(badSidecarMark.stderr, 'invalid\n');
    const badSidecarRev = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, storeActive.digest, ID_1, 'confirm'], {
      input: JSON.stringify(makeReverifyPayload()),
    });
    assert.equal(badSidecarRev.status, 2);
    assert.equal(badSidecarRev.stderr, 'invalid\n');

    // Fix retrieval sidecar, test stale digest and missing confirm.
    writeSidecarJson(storeDir, KEY_A, 'retrieval', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: true,
    });
    const staleMark = run(['mark-stale', storeDir, 'project', KEY_A, projA, '0'.repeat(64), ID_1, 'confirm']);
    assert.equal(staleMark.status, 3);
    assert.equal(staleMark.stderr, 'stale digest\n');

    const noConfirm = run(['mark-stale', storeDir, 'project', KEY_A, projA, storeActive.digest, ID_1, 'yes']);
    assert.equal(noConfirm.status, 2);
    assert.equal(noConfirm.stderr, 'invalid\n');
    assert.equal(fs.readFileSync(storeActive.filePath, 'utf8'), storeActive.raw);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('maintenance: conflicts, ambiguity, ineligible states, invalid dates, speculative payloads, and lock/stage artifacts', () => {
  const root = makeTempRoot();
  try {
    const run = makeClockRunner(root);
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'proj-states');
    writeSidecarJson(storeDir, KEY_A, 'capture', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: true,
    });

    // 1. Conflicting variant: mark-stale SUCCEEDS even if evidence conflicts, reverify-lesson REFUSES.
    const primary = makeLesson({ id: ID_1, status: 'Active' });
    const conflictingVariant = makeLesson({
      id: ID_2,
      prevention: 'Use a different escaping routine when invoking legacy parser.',
      sources: ['cccccccccccccccccccccccccccccccc'],
      occurrences: 1,
      status: 'Candidate',
    });
    const conflictStore = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [primary, conflictingVariant]));

    const markConflict = run(['mark-stale', storeDir, 'project', KEY_A, projA, conflictStore.digest, ID_1, 'confirm']);
    assert.equal(markConflict.status, 0, markConflict.stderr);
    const afterConflictMark = JSON.parse(markConflict.stdout);
    assert.equal(afterConflictMark.state, 'Stale');

    const revConflict = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, afterConflictMark.digest, ID_1, 'confirm'], {
      input: JSON.stringify(makeReverifyPayload()),
    });
    assert.equal(revConflict.status, 3);
    assert.equal(revConflict.stdout, '');
    assert.equal(revConflict.stderr, 'lesson conflict\n');

    // 2. Ambiguous exact duplicate (same cause, same prevention, same applicability) refuses reverify-lesson.
    const staleLesson = makeLesson({ id: ID_1, status: 'Stale' });
    const dupLesson = makeLesson({
      id: ID_2,
      status: 'Candidate',
      sources: ['dddddddddddddddddddddddddddddddd'],
      occurrences: 1,
    });
    const ambigStore = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [staleLesson, dupLesson]));
    const revAmbig = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, ambigStore.digest, ID_1, 'confirm'], {
      input: JSON.stringify(makeReverifyPayload()),
    });
    assert.equal(revAmbig.status, 3);
    assert.equal(revAmbig.stderr, 'lesson conflict\n');

    // 3. Disabled and ineligible states refuse with exit 3 lesson conflict (including no-op mark-stale on Stale).
    const disabledActive = makeLesson({ id: ID_1, status: 'Active', disabled: true });
    const candLesson = makeLesson({ id: ID_2, status: 'Candidate', cause: 'Unique candidate cause.' });
    const supLesson = makeLesson({ id: ID_3, status: 'Superseded', cause: 'Unique superseded cause.' });
    const staleNoProof = makeLesson({
      id: '44444444444444444444444444444444',
      status: 'Stale',
      cause: 'Stale lesson without prior proof.',
      sources: [],
      occurrences: 0,
      verifiedOn: null,
    });
    const staleDisabled = makeLesson({
      id: '55555555555555555555555555555555',
      status: 'Stale',
      disabled: true,
      cause: 'Stale disabled lesson.',
    });
    const staleOk = makeLesson({
      id: '66666666666666666666666666666666',
      status: 'Stale',
      cause: 'Valid stale lesson ready for reverification.',
    });
    const statesStore = writeStoreJson(
      storeDir,
      'project',
      KEY_A,
      makeStore('project', KEY_A, [disabledActive, candLesson, supLesson, staleNoProof, staleDisabled, staleOk]),
    );

    // mark-stale refuses disabled, Candidate, Superseded, and Stale (no-op).
    for (const badId of [disabledActive.id, candLesson.id, supLesson.id, staleOk.id]) {
      const m = run(['mark-stale', storeDir, 'project', KEY_A, projA, statesStore.digest, badId, 'confirm']);
      assert.equal(m.status, 3, `mark-stale on ${badId} expected 3, got ${m.status} ${m.stderr}`);
      assert.equal(m.stderr, 'lesson conflict\n');
    }

    // reverify-lesson refuses disabled, Candidate, Superseded, Stale without prior date/sources.
    for (const badId of [disabledActive.id, candLesson.id, supLesson.id, staleNoProof.id, staleDisabled.id]) {
      const r = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, statesStore.digest, badId, 'confirm'], {
        input: JSON.stringify(makeReverifyPayload()),
      });
      assert.equal(r.status, 3, `reverify on ${badId} expected 3, got ${r.status} ${r.stderr}`);
      assert.equal(r.stderr, 'lesson conflict\n');
    }

    // Invalid dates (malformed, future, yesterday newer than stored, past newer than stored, equal-to-prior past, earlier than stored)
    // and speculative / malformed reverification payloads -> exit 2 invalid with store bytes unchanged.
    const badPayloads = [
      makeReverifyPayload({ verifiedOn: '2025-02-29' }),
      makeReverifyPayload({ verifiedOn: TOMORROW_UTC }),
      makeReverifyPayload({ verifiedOn: YESTERDAY_UTC }),
      makeReverifyPayload({ verifiedOn: LATER_DATE }),
      makeReverifyPayload({ verifiedOn: PAST_DATE }),
      makeReverifyPayload({ verifiedOn: EARLIER_DATE }),
      makeReverifyPayload({ current: false }),
      makeReverifyPayload({ verifiedCause: false }),
      makeReverifyPayload({ proofDigest: 'not-hex' }),
      { ...makeReverifyPayload(), extra: true },
    ];
    for (const payload of badPayloads) {
      const r = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, statesStore.digest, staleOk.id, 'confirm'], {
        input: JSON.stringify(payload),
      });
      assert.equal(r.status, 2, `payload ${JSON.stringify(payload)} expected 2, got ${r.status} ${r.stderr}`);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'invalid\n');
      assert.equal(fs.readFileSync(statesStore.filePath, 'utf8'), statesStore.raw);
    }

    // Version 2 stdin payload -> exit 3 unsupported version.
    const v2Input = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, statesStore.digest, staleOk.id, 'confirm'], {
      input: JSON.stringify({ ...makeReverifyPayload(), version: 2, futureField: 'x' }),
    });
    assert.equal(v2Input.status, 3);
    assert.equal(v2Input.stdout, '');
    assert.equal(v2Input.stderr, 'unsupported version\n');

    // Lock and stage artifacts refuse with exit 3 conflict and leave store bytes unchanged.
    for (const suffix of ['.lock', '.stage']) {
      const artifactPath = `${statesStore.filePath}${suffix}`;
      fs.writeFileSync(artifactPath, 'interrupted\n', { mode: 0o600 });
      const m = run(['mark-stale', storeDir, 'project', KEY_A, projA, statesStore.digest, staleOk.id, 'confirm']);
      assert.equal(m.status, 3);
      assert.equal(m.stderr, 'conflict\n');
      const r = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, statesStore.digest, staleOk.id, 'confirm'], {
        input: JSON.stringify(makeReverifyPayload()),
      });
      assert.equal(r.status, 3);
      assert.equal(r.stderr, 'conflict\n');
      fs.unlinkSync(artifactPath);
    }

    assert.equal(fs.readFileSync(statesStore.filePath, 'utf8'), statesStore.raw);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('maintenance: version 2 store and version 2 capture or retrieval sidecar exit 3 unsupported version with unchanged bytes on both operations', () => {
  const root = makeTempRoot();
  try {
    const run = makeClockRunner(root);
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'proj-v2');
    const v1Cap = { version: 1, key: KEY_A, rootDigest: computeRootDigest(projA), enabled: true };
    const v1Ret = { version: 1, key: KEY_A, rootDigest: computeRootDigest(projA), enabled: true };
    const v2Cap = { version: 2, key: KEY_A, rootDigest: computeRootDigest(projA), enabled: true, future: 1 };
    const v2Ret = { version: 2, key: KEY_A, rootDigest: computeRootDigest(projA), enabled: true, future: 1 };

    // Case A: version 2 store
    const v2Store = writeStoreJson(storeDir, 'project', KEY_A, {
      version: 2,
      scope: 'project',
      key: KEY_A,
      lessons: [],
      future: true,
    });
    writeSidecarJson(storeDir, KEY_A, 'capture', v1Cap);
    writeSidecarJson(storeDir, KEY_A, 'retrieval', v1Ret);
    for (const op of ['mark-stale', 'reverify-lesson']) {
      const res = run([op, storeDir, 'project', KEY_A, projA, v2Store.digest, ID_1, 'confirm'], {
        input: op === 'reverify-lesson' ? JSON.stringify(makeReverifyPayload()) : undefined,
      });
      assert.equal(res.status, 3, `${op} on v2 store expected 3, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'unsupported version\n');
      assert.equal(fs.readFileSync(v2Store.filePath, 'utf8'), v2Store.raw);
    }

    // Case B: version 2 capture sidecar (with v1 store and v1 retrieval sidecar)
    const v1Store = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [makeLesson({ status: 'Stale' })]));
    const capV2Written = writeSidecarJson(storeDir, KEY_A, 'capture', v2Cap);
    for (const op of ['mark-stale', 'reverify-lesson']) {
      const res = run([op, storeDir, 'project', KEY_A, projA, v1Store.digest, ID_1, 'confirm'], {
        input: op === 'reverify-lesson' ? JSON.stringify(makeReverifyPayload()) : undefined,
      });
      assert.equal(res.status, 3, `${op} on v2 capture sidecar expected 3, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'unsupported version\n');
      assert.equal(fs.readFileSync(v1Store.filePath, 'utf8'), v1Store.raw);
      assert.equal(fs.readFileSync(capV2Written.filePath, 'utf8'), capV2Written.raw);
    }

    // Case C: version 2 retrieval sidecar (with v1 store and v1 capture sidecar)
    writeSidecarJson(storeDir, KEY_A, 'capture', v1Cap);
    const retV2Written = writeSidecarJson(storeDir, KEY_A, 'retrieval', v2Ret);
    for (const op of ['mark-stale', 'reverify-lesson']) {
      const res = run([op, storeDir, 'project', KEY_A, projA, v1Store.digest, ID_1, 'confirm'], {
        input: op === 'reverify-lesson' ? JSON.stringify(makeReverifyPayload()) : undefined,
      });
      assert.equal(res.status, 3, `${op} on v2 retrieval sidecar expected 3, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'unsupported version\n');
      assert.equal(fs.readFileSync(v1Store.filePath, 'utf8'), v1Store.raw);
      assert.equal(fs.readFileSync(retV2Written.filePath, 'utf8'), retV2Written.raw);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('maintenance: proof digest reuse across separate mark-stale cycles is not detected by v1 CLI because no proof ledger is persisted (pins caller replay-rejection obligation)', () => {
  const root = makeTempRoot();
  try {
    const run = makeClockRunner(root);
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'proj-replay-limit');
    const storeA = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [makeLesson({ status: 'Active' })]));
    writeSidecarJson(storeDir, KEY_A, 'capture', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: true,
    });

    // Cycle 1: Active (PAST_DATE) -> Stale -> Verified using TODAY_UTC and PROOF_1.
    const mark1 = JSON.parse(run(['mark-stale', storeDir, 'project', KEY_A, projA, storeA.digest, ID_1, 'confirm']).stdout);
    const rev1 = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, mark1.digest, ID_1, 'confirm'], {
      input: JSON.stringify(makeReverifyPayload({ verifiedOn: TODAY_UTC, proofDigest: PROOF_1 })),
    });
    assert.equal(rev1.status, 0, rev1.stderr);
    const rev1Json = JSON.parse(rev1.stdout);
    assert.equal(rev1Json.state, 'Verified');

    // Cycle 2: Same-day reverification when prior verifiedOn is already TODAY_UTC with new differing PROOF_2 succeeds.
    const mark2Res = run(['mark-stale', storeDir, 'project', KEY_A, projA, rev1Json.digest, ID_1, 'confirm']);
    assert.equal(mark2Res.status, 0, mark2Res.stderr);
    const mark2 = JSON.parse(mark2Res.stdout);

    const rev2Res = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, mark2.digest, ID_1, 'confirm'], {
      input: JSON.stringify(makeReverifyPayload({ verifiedOn: TODAY_UTC, proofDigest: PROOF_2 })),
    });
    assert.equal(rev2Res.status, 0, rev2Res.stderr);
    const rev2Json = JSON.parse(rev2Res.stdout);
    assert.equal(rev2Json.state, 'Verified');
    assert.equal(
      rev2Json.receipt,
      computeReverifyReceipt(KEY_A, ID_1, mark2.digest, TODAY_UTC, PROOF_2),
    );

    // Cycle 3: Verified -> Stale -> Verified reusing PROOF_1 on TODAY_UTC. CLI has no proof ledger under v1 so it
    // accepts structurally; caller is responsible for verifying freshness and rejecting replay with a differing proofDigest.
    const mark3Res = run(['mark-stale', storeDir, 'project', KEY_A, projA, rev2Json.digest, ID_1, 'confirm']);
    assert.equal(mark3Res.status, 0, mark3Res.stderr);
    const mark3 = JSON.parse(mark3Res.stdout);

    const rev3Res = run(['reverify-lesson', storeDir, 'project', KEY_A, projA, mark3.digest, ID_1, 'confirm'], {
      input: JSON.stringify(makeReverifyPayload({ verifiedOn: TODAY_UTC, proofDigest: PROOF_1 })),
    });
    assert.equal(rev3Res.status, 0, rev3Res.stderr);
    const rev3Json = JSON.parse(rev3Res.stdout);
    assert.equal(rev3Json.state, 'Verified');
    assert.equal(
      rev3Json.receipt,
      computeReverifyReceipt(KEY_A, ID_1, mark3.digest, TODAY_UTC, PROOF_1),
    );
    // Neither proofDigest nor receipt is persisted in the v1 store.
    const rawStore = fs.readFileSync(storeA.filePath, 'utf8');
    assert.equal(rawStore.includes(PROOF_1), false);
    assert.equal(rawStore.includes(PROOF_2), false);
    assert.equal(rawStore.includes(rev3Json.receipt), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('maintenance: reverify-lesson rejects with exit 2 and unchanged store bytes when UTC day crosses after exclusive lock acquisition', () => {
  const root = makeTempRoot('mstack-learn-midnight-');
  try {
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'proj-midnight');
    const storeA = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [makeLesson({ status: 'Stale' })]));
    writeSidecarJson(storeDir, KEY_A, 'capture', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: true,
    });

    const lockPath = `${storeA.filePath}.lock`;
    const observedPath = path.join(root, 'lock-observed.txt');
    const runCrossing = makeClockRunner(root, {
      nowUtc: CROSSING_BEFORE_UTC,
      afterLockUtc: CROSSING_AFTER_UTC,
      lockPath,
      observedPath,
    });

    const res = runCrossing(['reverify-lesson', storeDir, 'project', KEY_A, projA, storeA.digest, ID_1, 'confirm'], {
      input: JSON.stringify(makeReverifyPayload({ verifiedOn: TODAY_UTC, proofDigest: PROOF_1 })),
    });
    assert.equal(fs.existsSync(observedPath), true, 'exclusive lock acquisition must trigger the UTC day crossing');
    assert.equal(res.status, 2, `expected exit 2 after UTC day crossing under lock, got ${res.status} ${res.stderr}`);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'invalid\n');
    assert.equal(fs.readFileSync(storeA.filePath, 'utf8'), storeA.raw);
    assert.equal(sha256Hex(fs.readFileSync(storeA.filePath)), storeA.digest);
    assert.equal(fs.existsSync(lockPath), false, 'lock artifact must be cleaned up on refusal');
    assert.equal(fs.existsSync(`${storeA.filePath}.stage`), false, 'stage artifact must not remain');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('summary: collapses repeated supplied events, counts all five local kinds with transferred zero, and echoes no keys or event IDs', () => {
  const ev1 = 'a1'.repeat(16);
  const ev2 = 'b2'.repeat(16);
  const ev3 = 'c3'.repeat(16);
  const ev4 = 'd4'.repeat(16);
  const ev5 = 'e5'.repeat(16);
  const ev6 = 'f6'.repeat(16);

  const payload = {
    version: 1,
    scope: 'project',
    key: KEY_A,
    events: [
      { id: ev1, kind: 'applied' },
      { id: ev1, kind: 'applied' },
      { id: ev2, kind: 'new' },
      { id: ev3, kind: 'merged' },
      { id: ev3, kind: 'merged' },
      { id: ev4, kind: 'stale' },
      { id: ev5, kind: 'proposed' },
      { id: ev6, kind: 'applied' },
    ],
  };

  const res = runCli(['summary'], { input: JSON.stringify(payload) });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), {
    version: 1,
    applied: 2,
    new: 1,
    merged: 1,
    stale: 1,
    proposed: 1,
    transferred: 0,
  });
  for (const secret of [KEY_A, ev1, ev2, ev3, ev4, ev5, ev6]) {
    assert.equal(res.stdout.includes(secret), false);
    assert.equal(res.stderr.includes(secret), false);
  }

  // Empty event list succeeds with all zeros.
  const emptyRes = runCli(['summary'], {
    input: JSON.stringify({ version: 1, scope: 'project', key: KEY_A, events: [] }),
  });
  assert.equal(emptyRes.status, 0, emptyRes.stderr);
  assert.equal(emptyRes.stderr, '');
  assert.deepEqual(JSON.parse(emptyRes.stdout), {
    version: 1,
    applied: 0,
    new: 0,
    merged: 0,
    stale: 0,
    proposed: 0,
    transferred: 0,
  });
});

test('summary: rejects unknown version, extra fields, ambiguous IDs, other scopes, transferred kind, wrong kind, bad IDs, and path operands without echoing inputs', () => {
  const ev1 = '12'.repeat(16);

  // Unknown canonical integer version -> exit 3 unsupported version (even with future fields).
  const v2Res = runCli(['summary'], {
    input: JSON.stringify({ version: 2, scope: 'project', key: KEY_A, events: [], future: 'x' }),
  });
  assert.equal(v2Res.status, 3);
  assert.equal(v2Res.stdout, '');
  assert.equal(v2Res.stderr, 'unsupported version\n');

  // Noncanonical version -> exit 2 invalid.
  const nonCanon = runCli(['summary'], {
    input: `{"version":1.0,"scope":"project","key":"${KEY_A}","events":[]}`,
  });
  assert.equal(nonCanon.status, 2);
  assert.equal(nonCanon.stdout, '');
  assert.equal(nonCanon.stderr, 'invalid\n');

  // Extra CLI operands (no path operands allowed) -> exit 2 invalid.
  const extraArg = runCli(['summary', '/tmp'], {
    input: JSON.stringify({ version: 1, scope: 'project', key: KEY_A, events: [] }),
  });
  assert.equal(extraArg.status, 2);
  assert.equal(extraArg.stdout, '');
  assert.equal(extraArg.stderr, 'invalid\n');

  const badInputs = [
    // Extra top-level field
    { version: 1, scope: 'project', key: KEY_A, events: [], note: 'secret-text' },
    // Extra event field
    { version: 1, scope: 'project', key: KEY_A, events: [{ id: ev1, kind: 'applied', text: 'raw-note' }] },
    // Ambiguous ID with different kinds
    {
      version: 1,
      scope: 'project',
      key: KEY_A,
      events: [
        { id: ev1, kind: 'applied' },
        { id: ev1, kind: 'stale' },
      ],
    },
    // Other scopes
    { version: 1, scope: 'personal', key: KEY_A, events: [] },
    { version: 1, scope: 'framework', key: KEY_A, events: [] },
    // Transferred event refused
    { version: 1, scope: 'project', key: KEY_A, events: [{ id: ev1, kind: 'transferred' }] },
    // Wrong kind
    { version: 1, scope: 'project', key: KEY_A, events: [{ id: ev1, kind: 'activated' }] },
    // 64-hex receipt is not a valid 32-hex event ID
    { version: 1, scope: 'project', key: KEY_A, events: [{ id: PROOF_1, kind: 'applied' }] },
    // Bad key
    { version: 1, scope: 'project', key: 'NOTHEX', events: [] },
  ];

  for (const bad of badInputs) {
    const res = runCli(['summary'], { input: JSON.stringify(bad) });
    assert.equal(res.status, 2, `expected 2 for ${JSON.stringify(bad)}, got ${res.status} ${res.stderr}`);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'invalid\n');
    assert.equal(res.stderr.includes(ev1), false);
    assert.equal(res.stderr.includes('secret-text'), false);
    assert.equal(res.stderr.includes('raw-note'), false);
  }
});

test('summary: retains Windows platform refusal exit 4 private store unsupported', () => {
  const root = makeTempRoot('mstack-learn-summary-win32-');
  try {
    const preloadPath = path.join(root, 'win32-preload.mjs');
    fs.writeFileSync(
      preloadPath,
      "Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });\n",
      'utf8',
    );
    const res = runCli(['summary'], {
      nodeArgs: ['--import', pathToFileURL(preloadPath).href],
      input: JSON.stringify({ version: 1, scope: 'project', key: KEY_A, events: [] }),
    });
    assert.equal(res.status, 4);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'private store unsupported\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function skillBodyBytes(markdownText) {
  const m = markdownText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(m, 'SKILL.md must open with YAML frontmatter');
  return Buffer.byteLength(markdownText.slice(m[0].length), 'utf8');
}

function semverGt(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return false;
}

test('package: routing, references, SKILL.md byte caps, read-only workflow exclusions, rollback docs, and version parity across three manifests and both registries', () => {
  // 1. mstack-learn SKILL.md and references/outcomes.md
  const learnSkill = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  assert.ok(skillBodyBytes(learnSkill) <= 24000, 'mstack-learn SKILL.md exceeds 24,000 bytes');
  assert.match(learnSkill, /references\/outcomes\.md/);
  assert.match(learnSkill, /mark-stale/);
  assert.match(learnSkill, /reverify-lesson/);
  assert.match(learnSkill, /summary/);
  assert.match(learnSkill, /retrieval(?:-only| binding alone)/i);
  assert.match(learnSkill, /rollback/i);
  assert.doesNotMatch(learnSkill, /mstack-benchmark/, 'mstack-learn SKILL.md must not reference mstack-benchmark');

  const outcomesRef = fs.readFileSync(path.join(SKILL_DIR, 'references/outcomes.md'), 'utf8');
  assert.match(outcomesRef, /evals\/lesson-outcomes\//);
  assert.match(outcomesRef, /rollback/i);
  assert.match(outcomesRef, /same-day|later UTC day/i);

  // 2. mstack-benchmark SKILL.md (under 23,956 cap) and references/lesson-comparison.md
  const benchSkillDir = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
  const benchSkill = fs.readFileSync(path.join(benchSkillDir, 'SKILL.md'), 'utf8');
  const benchBodyBytes = skillBodyBytes(benchSkill);
  assert.ok(benchBodyBytes <= 23956, `mstack-benchmark SKILL.md body ${benchBodyBytes} exceeds 23,956 bytes`);
  assert.match(benchSkill, /eight explicit modes/i);
  assert.match(benchSkill, /references\/lesson-comparison\.md/);
  assert.match(benchSkill, /scripts\/lesson-comparison\.mjs/);

  const benchRef = fs.readFileSync(path.join(benchSkillDir, 'references/lesson-comparison.md'), 'utf8');
  assert.match(benchRef, /evals\/lesson-comparison\//);
  assert.match(benchRef, /rollback/i);

  // 3. mstack-auto routing rows for mstack-learn and mstack-benchmark
  const autoSkill = fs.readFileSync(path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/SKILL.md'), 'utf8');
  assert.ok(skillBodyBytes(autoSkill) <= 24000, 'mstack-auto SKILL.md exceeds 24,000 bytes');
  const routingSection = `\n${autoSkill}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const learnRow = routingSection.split('\n').find((line) => line.includes('`mstack-learn`'));
  const benchRow = routingSection.split('\n').find((line) => line.includes('`mstack-benchmark`'));
  assert.ok(learnRow && benchRow, 'routing table must include mstack-learn and mstack-benchmark');
  assert.match(learnRow, /stale|reverify|reassess/i);
  assert.match(learnRow, /summary|event/i);
  assert.match(benchRow, /lesson(?:-retrieval| retrieval)|recurrence/i);

  // 4. README.md and AGENTS.md
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /eight opt-in modes/i);
  assert.match(readme, /mark-stale/);
  assert.match(readme, /reverify-lesson/);
  assert.match(readme, /lessons\.mjs"\s+summary/);
  assert.match(readme, /scripts\/lesson-comparison\.mjs/);
  assert.match(readme, /### Matched lesson-retrieval comparison \(6D\) and rollback/);

  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  assert.match(agents, /mark-stale/);
  assert.match(agents, /reverify-lesson/);
  assert.match(agents, /references\/outcomes\.md/);
  assert.match(agents, /scripts\/lesson-comparison\.mjs/);
  assert.match(agents, /lesson-comparison-6d-v1/);

  // 5. Version parity across all three manifests and both marketplace registries.
  const claudeMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const codexMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'), 'utf8'));
  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version);
  assert.ok(semverGt(claudeMarket.metadata.version, '0.21.2'), `marketplace version ${claudeMarket.metadata.version} must be > 0.21.2`);

  for (const [pluginName, prev] of [
    ['mstack-learn', '0.1.2'],
    ['mstack-benchmark', '0.1.5'],
    ['mstack-auto', '0.1.18'],
  ]) {
    const cc = claudeMarket.plugins.find((p) => p.name === pluginName);
    const cx = codexMarket.plugins.find((p) => p.name === pluginName);
    assert.ok(cc && cx, `missing registry entry for ${pluginName}`);
    assert.equal(cc.version, cx.version);
    assert.ok(semverGt(cc.version, prev), `${pluginName} version ${cc.version} must be > ${prev}`);
    for (const dir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'plugins', pluginName, dir, 'plugin.json'), 'utf8'),
      );
      assert.equal(manifest.version, cc.version, `${pluginName} ${dir} version mismatch`);
    }
  }
});

test('package: standalone skills copy and symlink installs execute both actual commands offline with zero external dispatch and verify eval fixtures', () => {
  const root = makeTempRoot('mstack-6d-pkg-');
  try {
    const sentinelBin = path.join(root, 'sentinel-bin');
    const sentinelLog = path.join(root, 'dispatched.log');
    fs.mkdirSync(sentinelBin, { mode: 0o755 });
    for (const tool of ['claude', 'codex', 'agy']) {
      const p = path.join(sentinelBin, tool);
      fs.writeFileSync(p, `#!/usr/bin/env bash\necho "${tool} $*" >> "${sentinelLog}"\nexit 99\n`, { mode: 0o755 });
    }
    const isoEnv = {
      ...process.env,
      PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
    };

    // Standalone copy + symlink of mstack-learn and mstack-benchmark
    const learnCopy = path.join(root, 'learn-copy');
    const learnLink = path.join(root, 'learn-link');
    fs.cpSync(SKILL_DIR, learnCopy, { recursive: true });
    fs.symlinkSync(learnCopy, learnLink, 'dir');

    const benchSrc = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
    const benchCopy = path.join(root, 'bench-copy');
    const benchLink = path.join(root, 'bench-link');
    fs.cpSync(benchSrc, benchCopy, { recursive: true });
    fs.symlinkSync(benchCopy, benchLink, 'dir');

    // Verify all three eval fixtures exist, place cleanly, and refuse to clobber on rerun.
    const evalDirs = [
      path.join(SKILL_DIR, 'evals/lesson-outcomes'),
      path.join(benchSrc, 'evals/lesson-comparison'),
      path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/evals/lesson-outcomes'),
    ];
    for (const [i, evalDir] of evalDirs.entries()) {
      for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
        assert.ok(fs.existsSync(path.join(evalDir, rel)), `missing ${evalDir}/${rel}`);
      }
      const workDir = path.join(root, `eval-work-${i}`);
      fs.mkdirSync(workDir, { mode: 0o755 });
      const first = spawnSync('bash', [path.join(evalDir, 'place-files.sh')], {
        cwd: workDir,
        encoding: 'utf8',
      });
      assert.equal(first.status, 0, `${evalDir} place-files.sh failed: ${first.stderr}`);
      const second = spawnSync('bash', [path.join(evalDir, 'place-files.sh')], {
        cwd: workDir,
        encoding: 'utf8',
      });
      assert.notEqual(second.status, 0, `${evalDir} place-files.sh must refuse to clobber`);
    }

    // Run actual lessons.mjs commands via both copy and symlink installs on synthetic store.
    const runAtFixedUtc = makeClockRunner(root);
    for (const [idx, dirPath] of [learnCopy, learnLink].entries()) {
      const cli = path.join(dirPath, 'scripts/lessons.mjs');
      const storeDir = makePrivateDir(root, `store-${idx}`);
      const projDir = makeProjectRoot(root, `proj-${idx}`);
      const store = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [makeLesson()]));
      writeSidecarJson(storeDir, KEY_A, 'capture', {
        version: 1,
        key: KEY_A,
        rootDigest: computeRootDigest(projDir),
        enabled: false,
      });

      const mk = runAtFixedUtc(['mark-stale', storeDir, 'project', KEY_A, projDir, store.digest, ID_1, 'confirm'], {
        cliPath: cli,
        env: isoEnv,
      });
      assert.equal(mk.status, 0, mk.stderr);
      const mkJson = JSON.parse(mk.stdout);
      assert.equal(mkJson.state, 'Stale');

      const rv = runAtFixedUtc(['reverify-lesson', storeDir, 'project', KEY_A, projDir, mkJson.digest, ID_1, 'confirm'], {
        cliPath: cli,
        env: isoEnv,
        input: JSON.stringify(makeReverifyPayload()),
      });
      assert.equal(rv.status, 0, rv.stderr);
      assert.equal(JSON.parse(rv.stdout).state, 'Verified');

      const sm = spawnSync(process.execPath, [cli, 'summary'], {
        encoding: 'utf8',
        env: isoEnv,
        input: JSON.stringify({
          version: 1,
          scope: 'project',
          key: KEY_A,
          events: [{ id: 'ab'.repeat(16), kind: 'stale' }],
        }),
      });
      assert.equal(sm.status, 0, sm.stderr);
      assert.equal(JSON.parse(sm.stdout).stale, 1);
      assert.equal(JSON.parse(sm.stdout).transferred, 0);
    }

    // Run actual lesson-comparison.mjs commands via copy and symlink against the placed benchmark eval fixture.
    const benchEvalWork = path.join(root, 'eval-work-1');
    const termsRaw = fs.readFileSync(path.join(benchEvalWork, 'terms.json'), 'utf8');
    const attemptsRaw = JSON.parse(fs.readFileSync(path.join(benchEvalWork, 'attempts.json'), 'utf8'));
    for (const dirPath of [benchCopy, benchLink]) {
      const cli = path.join(dirPath, 'scripts/lesson-comparison.mjs');
      const fr = spawnSync(process.execPath, [cli, 'freeze'], {
        encoding: 'utf8',
        env: isoEnv,
        input: termsRaw,
      });
      assert.equal(fr.status, 0, fr.stderr);
      const frozen = JSON.parse(fr.stdout);
      const cmpInput = {
        terms: frozen.terms,
        termsDigest: frozen.termsDigest,
        attempts: attemptsRaw.map((a) => ({ ...a, termsDigest: frozen.termsDigest })),
      };
      const cm = spawnSync(process.execPath, [cli, 'compare'], {
        encoding: 'utf8',
        env: isoEnv,
        input: JSON.stringify(cmpInput),
      });
      assert.ok([0, 1, 3].includes(cm.status), `unexpected compare exit ${cm.status}: ${cm.stderr}`);
      const rep = JSON.parse(cm.stdout);
      assert.equal(rep.policy, 'lesson-comparison-6d-v1');
      assert.equal(rep.defaultChanged, false);
    }

    assert.equal(fs.existsSync(sentinelLog), false, 'offline CLI execution must never dispatch external vendor clients');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
