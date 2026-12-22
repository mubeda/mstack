import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-best-model-for/skills/mstack-best-model-for');
const CLI_PATH = path.join(SKILL_DIR, 'scripts/observations.mjs');

function hex32(seed) {
  return crypto.createHash('sha256').update(`mstack-8a-${seed}`, 'utf8').digest('hex').slice(0, 32);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makePrivateStoreDir(prefix = 'mstack-8a-store-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return fs.realpathSync(dir);
}

function runCli(args, { input = null, env = process.env, script = CLI_PATH } = {}) {
  const opts = { encoding: 'utf8', env };
  if (input !== null) {
    opts.input = typeof input === 'string' || Buffer.isBuffer(input) ? input : JSON.stringify(input);
  }
  return spawnSync(process.execPath, [script, ...args], opts);
}

function runWithBrokenStdout(args, stdinPayload, { script = CLI_PATH } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdout.destroy();
    if (stdinPayload !== null && stdinPayload !== undefined) {
      child.stdin.end(typeof stdinPayload === 'string' ? stdinPayload : JSON.stringify(stdinPayload));
    } else {
      child.stdin.end();
    }
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ status: code, stderr });
    });
  });
}

function utcDayOffset(deltaDays) {
  const d = new Date(Date.now() + deltaDays * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

function makeMember(overrides = {}) {
  return {
    vendor: 'claude',
    model: hex32('model-a'),
    version: hex32('ver-a1'),
    effort: 'medium',
    role: 'reviewer',
    ...overrides,
  };
}

function makeObservation(overrides = {}) {
  return {
    id: hex32('obs-1'),
    source: 'controlled',
    day: utcDayOffset(-1),
    task: 'review',
    skill: hex32('skill-rev-1'),
    assignment: hex32('assign-1'),
    trial: hex32('trial-1'),
    difficulty: 'medium',
    profile: 'Standard',
    team: [makeMember()],
    outcome: 'passed',
    corrections: 0,
    mandatory: true,
    critical: true,
    durationMs: 12000,
    tokens: 4500,
    subscription: false,
    estimateMicros: null,
    costMicros: null,
    unit: null,
    quota: null,
    ...overrides,
  };
}

function assertFailure(res, expectedCode, expectedDiagnostic, forbiddenSubstrings = []) {
  assert.equal(res.status, expectedCode, `expected exit ${expectedCode}, got ${res.status} (stderr=${JSON.stringify(res.stderr)}, stdout=${JSON.stringify(res.stdout)})`);
  assert.equal(res.stdout, '', 'failure must emit no stdout');
  assert.equal(res.stderr, `${expectedDiagnostic}\n`, `expected fixed stderr "${expectedDiagnostic}"`);
  for (const forbidden of forbiddenSubstrings) {
    assert.equal(res.stderr.includes(forbidden), false, `stderr must not reflect "${forbidden}"`);
  }
}

test('identity: records solo, pair at different efforts, repeated slots, live vs controlled, subscription without prices, measured zero, and nonzero estimate as distinct indivisible outcomes', () => {
  const dir = makePrivateStoreDir();
  const project = hex32('proj-identity-1');
  const storePath = path.join(dir, `observations-${project}.json`);

  try {
    const sharedModel = hex32('shared-model');
    const sharedVer = hex32('shared-ver');
    const assign = hex32('assign-matched');
    const trial = hex32('trial-matched');

    // 1. Solo controlled outcome with subscription access, unknown cost and quota (unit must be null)
    const soloObs = makeObservation({
      id: hex32('obs-solo'),
      source: 'controlled',
      assignment: assign,
      trial,
      team: [
        makeMember({ vendor: 'claude', model: sharedModel, version: sharedVer, effort: 'medium', role: 'reviewer' }),
      ],
      subscription: true,
      estimateMicros: null,
      costMicros: null,
      unit: null,
      quota: null,
      tokens: 3200,
      durationMs: 9100,
    });

    const r1 = runCli(['record', dir, project, 'absent', 'confirm'], { input: soloObs });
    assert.equal(r1.status, 0, `first record failed: ${r1.stderr}`);
    assert.equal(r1.stderr, '');
    const out1 = JSON.parse(r1.stdout);
    assert.deepEqual(Object.keys(out1), ['status', 'digest', 'count']);
    assert.equal(out1.status, 'ok');
    assert.equal(out1.count, 1);
    assert.equal(out1.digest, sha256File(storePath));
    assert.equal(fs.statSync(storePath).mode & 0o7777, 0o600);

    // 2. Pair including the same model at a different effort + a second vendor, with measured zero cost and nonzero API estimate
    const pairObs = makeObservation({
      id: hex32('obs-pair'),
      source: 'controlled',
      assignment: assign,
      trial,
      team: [
        makeMember({ vendor: 'claude', model: sharedModel, version: sharedVer, effort: 'high', role: 'reviewer' }),
        makeMember({ vendor: 'codex', model: hex32('model-b'), version: hex32('ver-b1'), effort: 'xhigh', role: 'specialist' }),
      ],
      subscription: true,
      estimateMicros: 25000,
      costMicros: 0,
      unit: 'USD',
      quota: null,
      corrections: 1,
      mandatory: null,
      critical: null,
    });

    const r2 = runCli(['record', dir, project, out1.digest, 'confirm'], { input: pairObs });
    assert.equal(r2.status, 0, `pair record failed: ${r2.stderr}`);
    const out2 = JSON.parse(r2.stdout);
    assert.equal(out2.count, 2, 'pair trial must produce exactly one team record with no per-member records');
    assert.equal(out2.digest, sha256File(storePath));

    // 3. Reversed slot order and repeated model slots are distinct team identities
    const reversedPairObs = makeObservation({
      id: hex32('obs-pair-rev'),
      source: 'controlled',
      assignment: assign,
      trial,
      team: [
        makeMember({ vendor: 'codex', model: hex32('model-b'), version: hex32('ver-b1'), effort: 'xhigh', role: 'specialist' }),
        makeMember({ vendor: 'claude', model: sharedModel, version: sharedVer, effort: 'high', role: 'reviewer' }),
      ],
      subscription: false,
      estimateMicros: 0,
      costMicros: null,
      unit: 'EUR',
      quota: 0,
    });
    const r3 = runCli(['record', dir, project, out2.digest, 'confirm'], { input: reversedPairObs });
    assert.equal(r3.status, 0, `reversed slot pair failed: ${r3.stderr}`);
    const out3 = JSON.parse(r3.stdout);
    assert.equal(out3.count, 3);

    const repeatedSlotObs = makeObservation({
      id: hex32('obs-repeated-slot'),
      source: 'controlled',
      assignment: assign,
      trial,
      team: [
        makeMember({ vendor: 'claude', model: sharedModel, version: sharedVer, effort: 'medium', role: 'reviewer' }),
        makeMember({ vendor: 'claude', model: sharedModel, version: sharedVer, effort: 'medium', role: 'reviewer' }),
      ],
      quota: 500000,
    });
    const r4 = runCli(['record', dir, project, out3.digest, 'confirm'], { input: repeatedSlotObs });
    assert.equal(r4.status, 0, `repeated slot team failed: ${r4.stderr}`);
    const out4 = JSON.parse(r4.stdout);
    assert.equal(out4.count, 4);

    // 4. Live outcome with same assignment, trial, and solo team is separate from controlled
    const liveObs = makeObservation({
      id: hex32('obs-live'),
      source: 'live',
      task: 'development',
      skill: hex32('skill-rev-live'),
      difficulty: 'high',
      profile: 'none',
      assignment: assign,
      trial,
      team: soloObs.team,
      outcome: 'blocked',
      durationMs: null,
      tokens: null,
      subscription: null,
      estimateMicros: null,
      costMicros: 1500,
      unit: 'GBP',
      quota: null,
    });
    const r5 = runCli(['record', dir, project, out4.digest, 'confirm'], { input: liveObs });
    assert.equal(r5.status, 0, `live record failed: ${r5.stderr}`);
    const out5 = JSON.parse(r5.stdout);
    assert.equal(out5.count, 5);

    // Read actual raw bytes on disk and verify exact schema and preservation
    const rawBytes = fs.readFileSync(storePath);
    assert.equal(crypto.createHash('sha256').update(rawBytes).digest('hex'), out5.digest);
    const parsed = JSON.parse(rawBytes.toString('utf8'));
    assert.deepEqual(Object.keys(parsed), ['version', 'project', 'observations']);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.project, project);
    assert.equal(parsed.observations.length, 5);
    assert.deepEqual(parsed.observations[0], soloObs);
    assert.deepEqual(parsed.observations[1], pairObs);
    assert.deepEqual(parsed.observations[2], reversedPairObs);
    assert.deepEqual(parsed.observations[3], repeatedSlotObs);
    assert.deepEqual(parsed.observations[4], liveObs);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('identity: rejects duplicate id, repeated (source, assignment, trial, team), and inconsistent assignment context without overwriting', () => {
  const dir = makePrivateStoreDir();
  const project = hex32('proj-dup');
  const storePath = path.join(dir, `observations-${project}.json`);

  try {
    const baseObs = makeObservation({ id: hex32('obs-dup-1') });
    const r1 = runCli(['record', dir, project, 'absent', 'confirm'], { input: baseObs });
    assert.equal(r1.status, 0, r1.stderr);
    const { digest } = JSON.parse(r1.stdout);
    const beforeBytes = fs.readFileSync(storePath);

    // Duplicate id (even with different trial)
    const dupId = makeObservation({ id: baseObs.id, trial: hex32('trial-other') });
    assertFailure(runCli(['record', dir, project, digest, 'confirm'], { input: dupId }), 2, 'invalid', [baseObs.id]);

    // Repeat of (source, assignment, trial, team) with different id
    const dupTuple = makeObservation({ id: hex32('obs-dup-2') });
    assertFailure(runCli(['record', dir, project, digest, 'confirm'], { input: dupTuple }), 2, 'invalid');

    // Inconsistent task, skill, profile, or difficulty within same (assignment, source)
    const inconsistentCases = [
      makeObservation({ id: hex32('inc-task'), trial: hex32('t-2'), task: 'diagnosis' }),
      makeObservation({ id: hex32('inc-skill'), trial: hex32('t-3'), skill: hex32('other-skill') }),
      makeObservation({ id: hex32('inc-profile'), trial: hex32('t-4'), profile: 'Rigorous' }),
      makeObservation({ id: hex32('inc-diff'), trial: hex32('t-5'), difficulty: 'high' }),
    ];
    for (const bad of inconsistentCases) {
      assertFailure(runCli(['record', dir, project, digest, 'confirm'], { input: bad }), 2, 'invalid');
    }

    // Store bytes must remain completely untouched
    assert.equal(Buffer.compare(fs.readFileSync(storePath), beforeBytes), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('identity: validates all observation fields, enums, team bounds, UTC dates, monetary units, strict JSON, size limits, and all failure exit codes 1-6', async () => {
  const dir = makePrivateStoreDir();
  const project = hex32('proj-val');
  const storePath = path.join(dir, `observations-${project}.json`);

  try {
    // Exit 1: no store (missing directory outside Git, or missing file with digest expected)
    const missingDir = path.join(dir, 'does-not-exist');
    assertFailure(
      runCli(['record', missingDir, project, 'absent', 'confirm'], { input: makeObservation() }),
      1,
      'no store',
      [missingDir],
    );
    assertFailure(
      runCli(['record', dir, project, '0'.repeat(64), 'confirm'], { input: makeObservation() }),
      1,
      'no store',
      [dir, project],
    );

    // Invalid observation payloads -> exit 2 invalid
    const invalidObs = [
      // Missing effort on team member (mutation target for step 10)
      (() => {
        const obs = makeObservation();
        delete obs.team[0].effort;
        return obs;
      })(),
      // Missing corrections / null corrections (no imputation)
      makeObservation({ corrections: null }),
      makeObservation({ corrections: -1 }),
      // Extra field / free text
      { ...makeObservation(), note: 'free text not allowed' },
      makeObservation({ team: [{ ...makeMember(), note: 'extra' }] }),
      // Bad team size (0 and 7)
      makeObservation({ team: [] }),
      makeObservation({ team: Array.from({ length: 7 }, () => makeMember()) }),
      // Bad enums
      makeObservation({ source: 'replay' }),
      makeObservation({ task: 'deploy' }),
      makeObservation({ difficulty: 'extreme' }),
      makeObservation({ profile: 'Custom' }),
      makeObservation({ outcome: 'partial' }),
      makeObservation({ team: [makeMember({ vendor: 'openai' })] }),
      makeObservation({ team: [makeMember({ effort: 'ultra' })] }),
      makeObservation({ team: [makeMember({ role: 'admin' })] }),
      // Bad opaque hex IDs (uppercase, wrong length, non-hex)
      makeObservation({ id: 'A'.repeat(32) }),
      makeObservation({ skill: 'a'.repeat(31) }),
      makeObservation({ assignment: 'g'.repeat(32) }),
      makeObservation({ trial: '1234' }),
      makeObservation({ team: [makeMember({ model: 'claude-opus-5-5' })] }),
      makeObservation({ team: [makeMember({ version: '1.0.0' })] }),
      // Bad UTC day (future, impossible calendar date, timestamp with time/offset)
      makeObservation({ day: utcDayOffset(2) }),
      makeObservation({ day: '2026-02-29' }),
      makeObservation({ day: '2026-04-31' }),
      makeObservation({ day: '2026-12-14T10:00:00Z' }),
      // Monetary unit iff either estimateMicros or costMicros known
      makeObservation({ estimateMicros: 100, costMicros: null, unit: null }),
      makeObservation({ estimateMicros: null, costMicros: 0, unit: null }),
      makeObservation({ estimateMicros: null, costMicros: null, unit: 'USD' }),
      makeObservation({ estimateMicros: 100, costMicros: null, unit: 'usd' }),
      makeObservation({ estimateMicros: 100, costMicros: null, unit: 'US' }),
      // Bad nullable booleans / negative metrics
      makeObservation({ mandatory: 'yes' }),
      makeObservation({ critical: 1 }),
      makeObservation({ subscription: 'true' }),
      makeObservation({ durationMs: -1 }),
      makeObservation({ tokens: -5 }),
      makeObservation({ estimateMicros: -1, unit: 'USD' }),
      makeObservation({ costMicros: -1, unit: 'USD' }),
      makeObservation({ quota: -1 }),
    ];

    for (const obs of invalidObs) {
      assertFailure(runCli(['record', dir, project, 'absent', 'confirm'], { input: obs }), 2, 'invalid');
    }

    // Strict JSON checks: UTF-8 BOM, invalid UTF-8, duplicate key (plain + Unicode-escaped), lone surrogate, noncanonical numbers, overflow, >16 KiB stdin, depth > 12
    const validRaw = JSON.stringify(makeObservation());
    const strictBadInputs = [
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(validRaw, 'utf8')]),
      Buffer.from([0x7b, 0xff, 0x7d]),
      `{"id":"${hex32('a')}","id":"${hex32('a')}"}`,
      validRaw.replace('"id":', '"\\u0069d":"' + hex32('x') + '","id":'),
      validRaw.replace('"outcome":"passed"', '"outcome":"\\uD800"'),
      validRaw.replace('"corrections":0', '"corrections":0.0'),
      validRaw.replace('"corrections":0', '"corrections":1e0'),
      validRaw.replace('"corrections":0', '"corrections":-0'),
      validRaw.replace('"tokens":4500', '"tokens":9007199254740992'),
      `${validRaw} {}`,
      Buffer.from(`${' '.repeat(16385)}${validRaw}`, 'utf8'),
      '['.repeat(13) + ']'.repeat(13),
    ];
    for (const raw of strictBadInputs) {
      assertFailure(runCli(['record', dir, project, 'absent', 'confirm'], { input: raw }), 2, 'invalid');
    }

    // Missing confirm token -> exit 2 invalid
    assertFailure(runCli(['record', dir, project, 'absent', 'nope'], { input: makeObservation() }), 2, 'invalid');

    // Create valid store then test Exit 3 conflict (absent on existing store, wrong digest)
    const okRec = runCli(['record', dir, project, 'absent', 'confirm'], { input: makeObservation() });
    assert.equal(okRec.status, 0, okRec.stderr);
    assertFailure(
      runCli(['record', dir, project, 'absent', 'confirm'], { input: makeObservation({ id: hex32('c1'), trial: hex32('tc1') }) }),
      3,
      'conflict',
    );
    assertFailure(
      runCli(['record', dir, project, 'f'.repeat(64), 'confirm'], { input: makeObservation({ id: hex32('c2'), trial: hex32('tc2') }) }),
      3,
      'conflict',
    );

    // Exit 4: private store unsupported (simulated win32 via CommonJS --require preload for Node 18+ compatibility)
    const preloadPath = path.join(dir, 'win32-preload.cjs');
    fs.writeFileSync(preloadPath, "Object.defineProperty(process, 'platform', { value: 'win32' });\n", { mode: 0o600 });
    const winRes = spawnSync(
      process.execPath,
      ['--require', preloadPath, CLI_PATH, 'record', dir, project, 'absent', 'confirm'],
      { input: validRaw, encoding: 'utf8' },
    );
    fs.unlinkSync(preloadPath);
    assertFailure(winRes, 4, 'private store unsupported');

    // Exit 5: unsupported version on write (and read) leaves original file byte-identical
    const futureProj = hex32('proj-v2');
    const futurePath = path.join(dir, `observations-${futureProj}.json`);
    const futureBytes = Buffer.from(JSON.stringify({ version: 2, project: futureProj, futureField: true, observations: [] }) + '\n', 'utf8');
    fs.writeFileSync(futurePath, futureBytes, { mode: 0o600 });
    const futureDigest = sha256File(futurePath);
    assertFailure(
      runCli(['record', dir, futureProj, futureDigest, 'confirm'], { input: makeObservation() }),
      5,
      'unsupported version',
      [futureProj, dir],
    );
    assert.equal(Buffer.compare(fs.readFileSync(futurePath), futureBytes), 0, 'unknown version store must remain intact');

    // Oversized store (> 4 MiB) rejected on read/write with exit 2 invalid
    const bigProj = hex32('proj-big');
    const bigPath = path.join(dir, `observations-${bigProj}.json`);
    fs.writeFileSync(bigPath, Buffer.alloc(4 * 1024 * 1024 + 1, 0x20), { mode: 0o600 });
    assertFailure(
      runCli(['record', dir, bigProj, sha256File(bigPath), 'confirm'], { input: makeObservation() }),
      2,
      'invalid',
    );

    // Exit 6: io error (broken stdout pipe)
    const ioProj = hex32('proj-io');
    const broken = await runWithBrokenStdout(['record', dir, ioProj, 'absent', 'confirm'], makeObservation());
    assert.equal(broken.status, 6, `expected exit 6 on broken stdout, got ${broken.status}`);
    assert.equal(broken.stderr, 'io error\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function runCliAsync(args, { input = null, env = process.env, script = CLI_PATH } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ status: code, stdout, stderr }));
    if (input !== null && input !== undefined) {
      child.stdin.end(typeof input === 'string' || Buffer.isBuffer(input) ? input : JSON.stringify(input));
    } else {
      child.stdin.end();
    }
  });
}

test('storage: inspect, read-only export across two projects, selective deletion to empty store, and unrelated project preservation', async () => {
  const dir = makePrivateStoreDir();
  const projA = hex32('proj-a');
  const projB = hex32('proj-b');
  const pathA = path.join(dir, `observations-${projA}.json`);
  const pathB = path.join(dir, `observations-${projB}.json`);

  try {
    // Missing store -> exit 1 no store, no unrequested writes
    assertFailure(runCli(['inspect', dir, projA]), 1, 'no store');
    assertFailure(runCli(['export', dir, projA]), 1, 'no store');
    assertFailure(runCli(['delete', dir, projA, '0'.repeat(64), hex32('any'), 'confirm']), 1, 'no store');
    assert.deepEqual(fs.readdirSync(dir), [], 'read/delete on missing store must create no files');

    // No import operation
    assertFailure(runCli(['import', dir, projA], { input: '{}' }), 2, 'invalid');

    const a1 = makeObservation({ id: hex32('a1'), trial: hex32('ta1') });
    const a2 = makeObservation({ id: hex32('a2'), trial: hex32('ta2') });
    const b1 = makeObservation({ id: hex32('b1'), assignment: hex32('ab1'), trial: hex32('tb1') });

    const ra1 = runCli(['record', dir, projA, 'absent', 'confirm'], { input: a1 });
    assert.equal(ra1.status, 0, ra1.stderr);
    const ra2 = runCli(['record', dir, projA, JSON.parse(ra1.stdout).digest, 'confirm'], { input: a2 });
    assert.equal(ra2.status, 0, ra2.stderr);
    const digestA2 = JSON.parse(ra2.stdout).digest;

    const rb1 = runCli(['record', dir, projB, 'absent', 'confirm'], { input: b1 });
    assert.equal(rb1.status, 0, rb1.stderr);
    const digestB1 = JSON.parse(rb1.stdout).digest;
    const rawB = fs.readFileSync(pathB);

    // Inspect and export both projects
    const insA = runCli(['inspect', dir, projA]);
    assert.equal(insA.status, 0, insA.stderr);
    const insAJson = JSON.parse(insA.stdout);
    assert.deepEqual(Object.keys(insAJson), ['status', 'digest', 'store']);
    assert.equal(insAJson.status, 'ok');
    assert.equal(insAJson.digest, digestA2);
    assert.equal(insAJson.store.version, 1);
    assert.equal(insAJson.store.project, projA);
    assert.deepEqual(insAJson.store.observations, [a1, a2]);

    const expA = runCli(['export', dir, projA]);
    assert.equal(expA.status, 0, expA.stderr);
    assert.equal(expA.stdout, insA.stdout);

    const expB = runCli(['export', dir, projB]);
    assert.equal(expB.status, 0, expB.stderr);
    const expBJson = JSON.parse(expB.stdout);
    assert.equal(expBJson.digest, digestB1);
    assert.deepEqual(expBJson.store.observations, [b1]);

    // Delete invalid args (absent, missing confirm, unknown id)
    assertFailure(runCli(['delete', dir, projA, 'absent', a1.id, 'confirm']), 2, 'invalid');
    assertFailure(runCli(['delete', dir, projA, digestA2, a1.id, 'no']), 2, 'invalid');
    assertFailure(runCli(['delete', dir, projA, digestA2, hex32('not-there'), 'confirm']), 2, 'invalid');

    // Stale digest on delete -> exit 3 conflict
    assertFailure(runCli(['delete', dir, projA, JSON.parse(ra1.stdout).digest, a1.id, 'confirm']), 3, 'conflict');

    // Selective delete of a1 leaves a2 untouched and projB byte-for-byte identical
    const del1 = runCli(['delete', dir, projA, digestA2, a1.id, 'confirm']);
    assert.equal(del1.status, 0, del1.stderr);
    const del1Json = JSON.parse(del1.stdout);
    assert.deepEqual(Object.keys(del1Json), ['status', 'digest', 'count']);
    assert.equal(del1Json.count, 1);
    assert.equal(del1Json.digest, sha256File(pathA));

    const insAfter1 = JSON.parse(runCli(['inspect', dir, projA]).stdout);
    assert.deepEqual(insAfter1.store.observations, [a2]);
    assert.equal(Buffer.compare(fs.readFileSync(pathB), rawB), 0, 'unrelated project must stay byte-identical');

    // Delete remaining record -> empty store allowed
    const del2 = runCli(['delete', dir, projA, del1Json.digest, a2.id, 'confirm']);
    assert.equal(del2.status, 0, del2.stderr);
    const del2Json = JSON.parse(del2.stdout);
    assert.equal(del2Json.count, 0);
    const insEmpty = JSON.parse(runCli(['inspect', dir, projA]).stdout);
    assert.deepEqual(insEmpty.store.observations, []);
    assert.equal(Buffer.compare(fs.readFileSync(pathB), rawB), 0);

    // Stale digest on record (mutation target for step 10)
    assertFailure(
      runCli(['record', dir, projA, del1Json.digest, 'confirm'], { input: makeObservation({ id: hex32('stale-rec'), trial: hex32('t-stale') }) }),
      3,
      'conflict',
    );
    assert.equal(sha256File(pathA), del2Json.digest, 'stale record must not alter committed bytes');

    // Delete from a valid multi-line indented two-record store preserves remaining record values after re-serialization and leaves unrelated project byte-for-byte intact
    const indentedProj = hex32('proj-indented');
    const indentedPath = path.join(dir, `observations-${indentedProj}.json`);
    const ind1 = makeObservation({ id: hex32('ind-1'), trial: hex32('t-ind-1') });
    const ind2 = makeObservation({
      id: hex32('ind-2'),
      trial: hex32('t-ind-2'),
      team: [
        makeMember({ vendor: 'codex', model: hex32('ind-m2'), version: hex32('ind-v2'), effort: 'high', role: 'specialist' }),
      ],
      estimateMicros: 12345,
      costMicros: 0,
      unit: 'USD',
      quota: 99,
    });
    const indentedRaw = `${JSON.stringify({ version: 1, project: indentedProj, observations: [ind1, ind2] }, null, 2)}\n`;
    assert.ok(indentedRaw.includes('\n  '), 'fixture store must be multi-line indented');
    fs.writeFileSync(indentedPath, indentedRaw, { mode: 0o600 });
    const indentedDigest = sha256File(indentedPath);
    const delInd = runCli(['delete', dir, indentedProj, indentedDigest, ind1.id, 'confirm']);
    assert.equal(delInd.status, 0, delInd.stderr);
    const delIndJson = JSON.parse(delInd.stdout);
    assert.equal(delIndJson.count, 1);
    const rewrittenText = fs.readFileSync(indentedPath, 'utf8');
    assert.equal(rewrittenText.trimEnd().includes('\n'), false, 'rewritten store re-serializes as compact single-line JSON');
    const insInd = JSON.parse(runCli(['inspect', dir, indentedProj]).stdout);
    assert.deepEqual(insInd.store.observations, [ind2], 'surviving record values must remain unchanged after whitespace reformatting');
    assert.equal(Buffer.compare(fs.readFileSync(pathB), rawB), 0, 'unrelated project file must remain byte-for-byte identical');

    // Broken stdout on inspect/export/delete -> exit 6 io error
    const brokenInspect = await runWithBrokenStdout(['inspect', dir, projB], null);
    assert.equal(brokenInspect.status, 6);
    assert.equal(brokenInspect.stderr, 'io error\n');
    const brokenExport = await runWithBrokenStdout(['export', dir, projB], null);
    assert.equal(brokenExport.status, 6);
    assert.equal(brokenExport.stderr, 'io error\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('storage: real concurrent writer race from same revision lets exactly one commit and rejects the other with conflict', async () => {
  const dir = makePrivateStoreDir();
  const project = hex32('proj-race');
  const storePath = path.join(dir, `observations-${project}.json`);

  try {
    // Race 1: two writers creating from 'absent' concurrently
    const obs1 = makeObservation({ id: hex32('race-init-1'), trial: hex32('t-race-1') });
    const obs2 = makeObservation({ id: hex32('race-init-2'), trial: hex32('t-race-2') });
    const [resA, resB] = await Promise.all([
      runCliAsync(['record', dir, project, 'absent', 'confirm'], { input: obs1 }),
      runCliAsync(['record', dir, project, 'absent', 'confirm'], { input: obs2 }),
    ]);

    const outcomes1 = [resA, resB];
    const winners1 = outcomes1.filter((r) => r.status === 0);
    const losers1 = outcomes1.filter((r) => r.status === 3);
    assert.equal(winners1.length, 1, `expected exactly 1 winner on initial race, got ${outcomes1.map((r) => `${r.status}:${r.stderr}`).join(', ')}`);
    assert.equal(losers1.length, 1, 'expected exactly 1 conflict loser on initial race');
    assert.equal(losers1[0].stdout, '');
    assert.equal(losers1[0].stderr, 'conflict\n');
    const winner1Out = JSON.parse(winners1[0].stdout);
    assert.equal(winner1Out.count, 1);
    assert.equal(winner1Out.digest, sha256File(storePath));
    assert.equal(fs.existsSync(`${storePath}.lock`), false, 'no leftover lock after initial race');
    assert.equal(fs.existsSync(`${storePath}.stage`), false, 'no leftover stage after initial race');

    // Race 2: two writers updating from the same committed digest concurrently
    const obs3 = makeObservation({ id: hex32('race-upd-1'), trial: hex32('t-race-3') });
    const obs4 = makeObservation({ id: hex32('race-upd-2'), trial: hex32('t-race-4') });
    const [resC, resD] = await Promise.all([
      runCliAsync(['record', dir, project, winner1Out.digest, 'confirm'], { input: obs3 }),
      runCliAsync(['record', dir, project, winner1Out.digest, 'confirm'], { input: obs4 }),
    ]);

    const outcomes2 = [resC, resD];
    const winners2 = outcomes2.filter((r) => r.status === 0);
    const losers2 = outcomes2.filter((r) => r.status === 3);
    assert.equal(winners2.length, 1, `expected exactly 1 winner on update race, got ${outcomes2.map((r) => `${r.status}:${r.stderr}`).join(', ')}`);
    assert.equal(losers2.length, 1, 'expected exactly 1 conflict loser on update race');
    assert.equal(losers2[0].stdout, '');
    assert.equal(losers2[0].stderr, 'conflict\n');
    const winner2Out = JSON.parse(winners2[0].stdout);
    assert.equal(winner2Out.count, 2);
    assert.equal(winner2Out.digest, sha256File(storePath));
    assert.equal(fs.existsSync(`${storePath}.lock`), false, 'no leftover lock after update race');
    assert.equal(fs.existsSync(`${storePath}.stage`), false, 'no leftover stage after update race');

    // Reader sees a complete verified revision
    const ins = runCli(['inspect', dir, project]);
    assert.equal(ins.status, 0, ins.stderr);
    assert.equal(JSON.parse(ins.stdout).store.observations.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('storage: stale lock and orphan stage artifacts block reads and writes with conflict and are never auto-deleted', () => {
  const dir = makePrivateStoreDir();
  const project = hex32('proj-lock');
  const storePath = path.join(dir, `observations-${project}.json`);
  const lockPath = `${storePath}.lock`;
  const stagePath = `${storePath}.stage`;

  try {
    const rec = runCli(['record', dir, project, 'absent', 'confirm'], { input: makeObservation() });
    assert.equal(rec.status, 0, rec.stderr);
    const { digest } = JSON.parse(rec.stdout);

    const cases = [
      { lock: true, stage: false },
      { lock: false, stage: true },
      { lock: true, stage: true },
    ];
    for (const c of cases) {
      if (c.lock) fs.writeFileSync(lockPath, '{"pid":999999}\n', { mode: 0o600 });
      if (c.stage) fs.writeFileSync(stagePath, '{"partial":true', { mode: 0o600 });

      assertFailure(runCli(['inspect', dir, project]), 3, 'conflict');
      assertFailure(runCli(['export', dir, project]), 3, 'conflict');
      assertFailure(
        runCli(['record', dir, project, digest, 'confirm'], { input: makeObservation({ id: hex32('l1'), trial: hex32('tl1') }) }),
        3,
        'conflict',
      );
      assertFailure(runCli(['delete', dir, project, digest, hex32('obs-1'), 'confirm']), 3, 'conflict');

      // Unknown artifacts must remain untouched (no auto-recovery)
      assert.equal(fs.existsSync(lockPath), c.lock, 'must never delete unknown lock artifact');
      assert.equal(fs.existsSync(stagePath), c.stage, 'must never delete unknown stage artifact');

      if (c.lock) fs.unlinkSync(lockPath);
      if (c.stage) fs.unlinkSync(stagePath);
    }

    // After manual user cleanup outside CLI, inspect succeeds again
    const ok = runCli(['inspect', dir, project]);
    assert.equal(ok.status, 0, ok.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('storage: enforces canonical private paths outside Git, bare repos, and worktrees, exact 0700/0600 modes, no symlinks or hardlinks, sanitized Git env, and fail-closed version/platform checks', () => {
  const scratch = makePrivateStoreDir('mstack-8a-trust-');
  const project = hex32('proj-trust');

  try {
    // 1. Non-canonical / relative / trailing-slash paths -> exit 2 invalid
    assertFailure(runCli(['inspect', 'relative/dir', project]), 2, 'invalid');
    assertFailure(runCli(['inspect', `${scratch}/`, project]), 2, 'invalid');
    assertFailure(runCli(['inspect', `${scratch}/sub/..`, project]), 2, 'invalid');

    // 2. Inside Git working tree, bare repo, linked worktree, and missing subdir inside Git -> exit 2 invalid
    const gitHome = path.join(scratch, 'git-home');
    const gitEmpty = path.join(scratch, 'git-empty');
    fs.mkdirSync(gitHome, { mode: 0o700 });
    fs.mkdirSync(gitEmpty, { mode: 0o700 });
    const fixtureGitEnv = {
      PATH: process.env.PATH ?? '',
      HOME: gitHome,
      XDG_CONFIG_HOME: gitHome,
      LC_ALL: 'C',
      LANG: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TEMPLATE_DIR: gitEmpty,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    };
    const runFixtureGit = (args) =>
      spawnSync(
        'git',
        [
          '-c', 'commit.gpgSign=false',
          '-c', 'tag.gpgSign=false',
          '-c', `core.hooksPath=${gitEmpty}`,
          '-c', `init.templateDir=${gitEmpty}`,
          ...args,
        ],
        { env: fixtureGitEnv, encoding: 'utf8' },
      );

    const gitWork = path.join(scratch, 'git-work');
    fs.mkdirSync(gitWork, { mode: 0o700 });
    assert.equal(runFixtureGit(['init', '-q', gitWork]).status, 0);
    const gitSub = path.join(gitWork, 'priv');
    fs.mkdirSync(gitSub, { mode: 0o700 });
    assertFailure(runCli(['record', gitSub, project, 'absent', 'confirm'], { input: makeObservation() }), 2, 'invalid');
    assertFailure(runCli(['inspect', path.join(gitWork, 'missing-sub'), project]), 2, 'invalid');

    const bareRepo = path.join(scratch, 'bare.git');
    fs.mkdirSync(bareRepo, { mode: 0o700 });
    assert.equal(runFixtureGit(['init', '--bare', '-q', bareRepo]).status, 0);
    const bareSub = path.join(bareRepo, 'priv');
    fs.mkdirSync(bareSub, { mode: 0o700 });
    assertFailure(runCli(['record', bareSub, project, 'absent', 'confirm'], { input: makeObservation() }), 2, 'invalid');

    // Linked worktree
    fs.writeFileSync(path.join(gitWork, 'f.txt'), 'hi\n');
    assert.equal(runFixtureGit(['-C', gitWork, 'add', 'f.txt']).status, 0);
    assert.equal(runFixtureGit(['-C', gitWork, 'commit', '-q', '-m', 'init']).status, 0);
    const linkedWt = path.join(scratch, 'linked-wt');
    assert.equal(runFixtureGit(['-C', gitWork, 'worktree', 'add', '-q', '-b', 'wt-branch', linkedWt]).status, 0);
    const wtSub = path.join(linkedWt, 'priv');
    fs.mkdirSync(wtSub, { mode: 0o700 });
    assertFailure(runCli(['record', wtSub, project, 'absent', 'confirm'], { input: makeObservation() }), 2, 'invalid');

    // 3. Valid outside-Git 0700 dir works even when caller exports poisoned GIT_DIR / GIT_WORK_TREE
    const validDir = path.join(scratch, 'valid-store');
    fs.mkdirSync(validDir, { mode: 0o700 });
    const poisonedEnv = {
      ...process.env,
      GIT_DIR: path.join(gitWork, '.git'),
      GIT_WORK_TREE: gitWork,
    };
    const recOk = runCli(['record', validDir, project, 'absent', 'confirm'], { input: makeObservation(), env: poisonedEnv });
    assert.equal(recOk.status, 0, `sanitized Git env should ignore poisoned GIT_DIR: ${recOk.stderr}`);
    const validStorePath = path.join(validDir, `observations-${project}.json`);
    const validDigest = JSON.parse(recOk.stdout).digest;

    // 4. Directory mode != 0700 -> exit 2 invalid
    fs.chmodSync(validDir, 0o755);
    assertFailure(runCli(['inspect', validDir, project]), 2, 'invalid');
    fs.chmodSync(validDir, 0o700);

    // 5. File mode != 0600 -> exit 2 invalid
    fs.chmodSync(validStorePath, 0o644);
    assertFailure(runCli(['inspect', validDir, project]), 2, 'invalid');
    fs.chmodSync(validStorePath, 0o600);

    // 6. Symlink directory and symlink ancestor -> exit 2 invalid
    const symDir = path.join(scratch, 'sym-store');
    fs.symlinkSync(validDir, symDir);
    assertFailure(runCli(['inspect', symDir, project]), 2, 'invalid');

    // 7. Symlink target file -> exit 2 invalid
    const symProj = hex32('proj-sym');
    const symFile = path.join(validDir, `observations-${symProj}.json`);
    fs.symlinkSync(validStorePath, symFile);
    assertFailure(runCli(['inspect', validDir, symProj]), 2, 'invalid');
    fs.unlinkSync(symFile);

    // 8. Hardlink target file (nlink === 2) -> exit 2 invalid
    const hardLinkCopy = path.join(validDir, 'hardlink-extra');
    fs.linkSync(validStorePath, hardLinkCopy);
    assertFailure(runCli(['inspect', validDir, project]), 2, 'invalid');
    assertFailure(runCli(['delete', validDir, project, validDigest, hex32('obs-1'), 'confirm']), 2, 'invalid');
    fs.unlinkSync(hardLinkCopy);

    // 9. Malformed JSON and unknown version on read (inspect/export) and delete
    const badJsonProj = hex32('proj-badjson');
    fs.writeFileSync(path.join(validDir, `observations-${badJsonProj}.json`), '{broken', { mode: 0o600 });
    assertFailure(runCli(['inspect', validDir, badJsonProj]), 2, 'invalid');
    assertFailure(runCli(['export', validDir, badJsonProj]), 2, 'invalid');

    const v2Proj = hex32('proj-v2-read');
    const v2Path = path.join(validDir, `observations-${v2Proj}.json`);
    const v2Bytes = Buffer.from(JSON.stringify({ version: 2, project: v2Proj, observations: [] }) + '\n', 'utf8');
    fs.writeFileSync(v2Path, v2Bytes, { mode: 0o600 });
    const v2Digest = sha256File(v2Path);
    assertFailure(runCli(['inspect', validDir, v2Proj]), 5, 'unsupported version');
    assertFailure(runCli(['export', validDir, v2Proj]), 5, 'unsupported version');
    assertFailure(runCli(['delete', validDir, v2Proj, v2Digest, hex32('obs-1'), 'confirm']), 5, 'unsupported version');
    assert.equal(Buffer.compare(fs.readFileSync(v2Path), v2Bytes), 0);

    // 10. Unsupported platform (win32) on inspect/export/delete -> exit 4 via CommonJS --require preload
    const preloadPath = path.join(scratch, 'win32-preload.cjs');
    fs.writeFileSync(preloadPath, "Object.defineProperty(process, 'platform', { value: 'win32' });\n", { mode: 0o600 });
    for (const args of [
      ['inspect', validDir, project],
      ['export', validDir, project],
      ['delete', validDir, project, validDigest, hex32('obs-1'), 'confirm'],
    ]) {
      const r = spawnSync(process.execPath, ['--require', preloadPath, CLI_PATH, ...args], { encoding: 'utf8' });
      assertFailure(r, 4, 'private store unsupported');
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

const AUTO_SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto');
const FORBIDDEN_HOST_TOOLS =
  /\b(AskUserQuestion|ask_question|invoke_subagent|codex exec|claude -p|opencode run|cursor-agent)\b/;

function readSkillBody(skillPath) {
  const raw = fs.readFileSync(skillPath, 'utf8');
  const fm = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, `${skillPath} must open with YAML frontmatter`);
  return { raw, fm: fm[1] ?? fm[0], body: raw.slice(fm[0].length) };
}

test('routing: mstack-best-model-for routes direct observation management before curated questions, requires separate approval, isolates called mode, and preserves ten-column curated picks and prices', () => {
  const skillPath = path.join(SKILL_DIR, 'SKILL.md');
  const { raw, body } = readSkillBody(skillPath);
  const descMatch = raw.match(/^description:\s*(.+)$/m);
  assert.ok(descMatch, 'SKILL.md must define a description');
  const desc = descMatch[1].trim();
  assert.ok(desc.startsWith('Use when'), 'description must start with Use when');
  assert.ok(desc.length <= 1024, `description length ${desc.length} must be <= 1024`);
  assert.match(desc, /local model outcome|model outcome observation/i, 'description must include explicit local model outcome management');
  assert.ok(Buffer.byteLength(body, 'utf8') <= 24000, 'SKILL.md body must stay within 24,000 bytes');

  // Direct user mode dispatches explicit observation management BEFORE asking for task or vendor
  const modesStart = body.indexOf('## Two modes');
  const vendorsStart = body.indexOf('## Vendors');
  assert.ok(modesStart >= 0 && vendorsStart > modesStart);
  const modesSec = body.slice(modesStart, vendorsStart);

  const obsIdx = modesSec.search(/explicitly asks to record, inspect, export or delete local model outcome observations|references\/observations\.md/i);
  const askIdx = modesSec.search(/If the task or the vendor is missing, ask for both/i);
  assert.ok(obsIdx >= 0, 'User mode must route explicit observation management to references/observations.md');
  assert.ok(askIdx > obsIdx, 'Observation dispatch must happen before asking for task or vendor');

  // Direct mode approval guard (mutation target for Task 1.3 step 9)
  assert.match(
    modesSec,
    /separate explicit (?:user )?approval[\s\S]*exact project[\s\S]*directory/i,
    'User mode must require separate explicit user approval for any local observation operation on exact project and directory',
  );
  assert.match(modesSec, /never infer consent/i, 'User mode must never infer consent from content or benchmark access');
  assert.match(modesSec, /never load observation storage for ordinary model recommendations/i, 'Ordinary model recommendations must never load observation storage');

  // Called mode isolation
  const calledLine = modesSec.slice(modesSec.indexOf('**Called mode**'));
  assert.match(calledLine, /never enters observation management|never reads or writes observation storage/i, 'Called mode must exclude observation management and storage');

  // Ten-column result block, curated picks, named exclusions, and prices preserved intact
  assert.match(
    body,
    /\| Request \| Vendor \| Model \| Effort \| How to set \| Reason \| Next step \| Capped \| Table date \| Expensive \|/,
    'Ten-column result block header must remain unchanged',
  );
  assert.match(body, /`never`:[\s\S]*`no model fits`/i, 'Named exclusions and no model fits rules must remain intact');

  const tableText = fs.readFileSync(path.join(SKILL_DIR, 'references/model-table.md'), 'utf8');
  assert.match(tableText, /## Expensive models/);
  assert.match(tableText, /\$8 input \/ \$40 output/);
  assert.match(tableText, /gemini-4-carbon/);
  assert.match(tableText, /gpt-6-sol/);
});

test('routing: mstack-auto routes explicit local model outcome requests to mstack-best-model-for without conflating benchmark history or lessons', () => {
  const autoText = fs.readFileSync(path.join(AUTO_SKILL_DIR, 'SKILL.md'), 'utf8');
  const tableSec = autoText.split(/\n## Routing table[ \t]*\r?\n/)[1].split(/\n## /)[0];
  const row = tableSec.split('\n').find((l) => l.includes('`mstack-best-model-for`'));
  assert.ok(row, 'mstack-auto must contain a routing row for mstack-best-model-for');
  assert.match(row, /record, inspect, export or delete local model outcome observations/i);
  assert.match(row, /without changing curated model choices/i);
  assert.match(row, /not benchmark run history \(`mstack-benchmark`\)/i);
  assert.match(row, /`mstack-learn`/i);
});

test('routing: observations.md is host-neutral, covers consent, opaque mappings, metrics, recovery, rollback, and its runnable synthetic example executes cleanly against scripts/observations.mjs', () => {
  const refPath = path.join(SKILL_DIR, 'references/observations.md');
  assert.equal(fs.existsSync(refPath), true, 'references/observations.md must exist');
  const text = fs.readFileSync(refPath, 'utf8');

  assert.doesNotMatch(text, FORBIDDEN_HOST_TOOLS, 'references/observations.md must remain host-neutral');
  assert.match(text, /after completion only/i);
  assert.match(text, /never infer[\s\S]*quota|never infer[\s\S]*price/i);
  assert.match(text, /credentials[\s\S]*transcripts|transcripts[\s\S]*credentials/i);
  assert.match(text, /user-held private local project mapping outside Git/i);
  assert.match(text, /missing mapping keeps IDs readable[\s\S]*blocks use for model comparisons/i);
  assert.match(text, /unmet required independent verification[\s\S]*without[\s\S]*substitution/i);
  assert.match(text, /UTC/i);
  assert.match(text, /one-client/i);
  assert.match(text, /stale lock|orphan stage/i);
  assert.match(text, /umask 077/);
  assert.match(text, /set -C|noclobber/i);
  assert.match(text, /stale exports|previously created exports/i);
  assert.match(text, /rollback|roll back/i);
  assert.match(text, /never migrate records on downgrade/i);
  assert.doesNotMatch(
    text,
    /every other record and unrelated project byte-for-byte/i,
    'byte-for-byte preservation must apply only to unrelated project files, not re-serialized same-project JSON',
  );
  assert.match(
    text,
    /preserves every remaining record's values unchanged[\s\S]*unrelated project file byte-for-byte intact/i,
    'observations.md must distinguish value preservation on same-project delete from byte-for-byte preservation of unrelated projects',
  );

  // Extract runnable synthetic example bash block and verify five distinct approvals in order before running against the real CLI
  const exIdx = text.indexOf('## Runnable synthetic example');
  assert.ok(exIdx >= 0, 'observations.md must include a Runnable synthetic example section');
  const bashBlocks = [...text.slice(exIdx).matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bashBlocks.length >= 1, 'Runnable synthetic example must contain a bash block');
  const exBlock = bashBlocks[0];
  const approvalLabels = [...exBlock.matchAll(/^  # (Approval \d+):/gm)].map((m) => m[1]);
  assert.deepEqual(
    approvalLabels,
    ['Approval 1', 'Approval 2', 'Approval 3', 'Approval 4', 'Approval 5'],
    'Runnable synthetic example must use five distinct approval labels (record, record, inspect, export, delete)',
  );
  const pos = [
    exBlock.indexOf('# Approval 1:'),
    exBlock.indexOf('node "$CLI" record "$STORE_DIR" "$PROJECT" absent confirm'),
    exBlock.indexOf('# Approval 2:'),
    exBlock.indexOf('node "$CLI" record "$STORE_DIR" "$PROJECT" "$DIGEST1" confirm'),
    exBlock.indexOf('# Approval 3:'),
    exBlock.indexOf('node "$CLI" inspect "$STORE_DIR" "$PROJECT"'),
    exBlock.indexOf('# Approval 4:'),
    exBlock.indexOf('node "$CLI" export "$STORE_DIR" "$PROJECT"'),
    exBlock.indexOf('# Approval 5:'),
    exBlock.indexOf('node "$CLI" delete "$STORE_DIR" "$PROJECT" "$DIGEST2"'),
  ];
  for (let i = 0; i < pos.length; i += 1) {
    assert.ok(pos[i] >= 0, `Runnable example missing expected ordered step ${i}`);
    if (i > 0) {
      assert.ok(pos[i] > pos[i - 1], `Runnable example step ${i} must appear strictly after step ${i - 1}`);
    }
  }

  const scratch = makePrivateStoreDir('mstack-8a-docex-');
  try {
    const work = path.join(scratch, 'work');
    fs.mkdirSync(work, { mode: 0o700 });
    const scriptBody = bashBlocks[0]
      .replaceAll('<skill-dir>', SKILL_DIR)
      .replaceAll('<abs-private-dir>', path.join(scratch, 'obs-store'))
      .replaceAll('<abs-private-export-dir>', path.join(scratch, 'obs-export'));

    const run = spawnSync('bash', ['-c', scriptBody], { cwd: work, encoding: 'utf8' });
    assert.equal(run.status, 0, `Runnable synthetic example failed:\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`);

    // Verify private export file exists, mode 0600, valid JSON, and trying to overwrite with noclobber fails
    const exportDir = path.join(scratch, 'obs-export');
    const exportedFiles = fs.readdirSync(exportDir);
    assert.equal(exportedFiles.length, 1, 'example must produce one exported JSON file');
    const expPath = path.join(exportDir, exportedFiles[0]);
    assert.equal(fs.statSync(expPath).mode & 0o7777, 0o600, 'exported file must be mode 0600 via umask 077');
    const expJson = JSON.parse(fs.readFileSync(expPath, 'utf8'));
    assert.equal(expJson.status, 'ok');
    assert.equal(expJson.store.version, 1);
    assert.equal(expJson.store.observations.length, 2);

    // Final store has 1 record remaining after selective deletion
    const storeDir = path.join(scratch, 'obs-store');
    const storeFiles = fs.readdirSync(storeDir).filter((f) => f.endsWith('.json'));
    assert.equal(storeFiles.length, 1);
    const finalStore = JSON.parse(fs.readFileSync(path.join(storeDir, storeFiles[0]), 'utf8'));
    assert.equal(finalStore.observations.length, 1, 'selective deletion must leave exactly 1 record');

    // Verify noclobber refuses overwriting the existing exported file
    const clobberCheck = spawnSync('bash', ['-c', `set -euC; echo '{}' > "${expPath}"`], { encoding: 'utf8' });
    assert.notEqual(clobberCheck.status, 0, 'noclobber must refuse overwriting an existing export file');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('routing: README.md inserts 8A subsection immediately before 7D heading without breaking 7D-to-7C order, and AGENTS.md documents 8A contracts and rollback', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');

  const idx8A = readme.indexOf('### Authorized local model outcome observations (8A) and rollback');
  const idx7D = readme.indexOf('### Instruction simplification comparison (7D), proposal audits, and rollback');
  const idx7C = readme.indexOf('### Matched correction comparison (7C) and rollback');
  assert.ok(idx8A >= 0 && idx7D > idx8A && idx7C > idx7D, '8A subsection must appear immediately before 7D heading');
  assert.doesNotMatch(readme.slice(idx8A + 1, idx7D), /^### /m, 'no other ### heading may sit between 8A and 7D');
  assert.doesNotMatch(readme.slice(idx7D + 1, idx7C), /^### /m, '7D must remain immediately before 7C');

  const sec8A = readme.slice(idx8A, idx7D);
  assert.match(sec8A, /scripts\/observations\.mjs/);
  assert.match(sec8A, /references\/observations\.md/);
  assert.match(sec8A, /curated/i);
  assert.match(sec8A, /umask 077/);
  assert.match(sec8A, /rollback|roll back/i);
  assert.match(sec8A, /BLOCKED/);

  assert.match(agents, /observations\.mjs/);
  assert.match(agents, /references\/observations\.md/);
  assert.match(agents, /observations-<project>\.json/);
  assert.match(agents, /never migrate records on downgrade|rollback/i);
});

function compareSemver(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

test('package: versions and descriptions meet semantic floors with exact mirror parity across all three manifests and both marketplace registries', () => {
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
  const claudeMarket = readJson('.claude-plugin/marketplace.json');
  const codexMarket = readJson('.agents/plugins/marketplace.json');

  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version, 'marketplace metadata.version must match across registries');
  assert.ok(
    compareSemver(claudeMarket.metadata.version, '0.21.8') >= 0,
    `marketplace metadata.version (${claudeMarket.metadata.version}) must be >= 0.21.8`,
  );

  const floors = {
    'mstack-best-model-for': '0.1.8',
    'mstack-auto': '0.1.24',
    'mstack-benchmark': '0.1.9',
  };

  for (const [plugin, minVer] of Object.entries(floors)) {
    const ccMan = readJson(`plugins/${plugin}/.claude-plugin/plugin.json`);
    const cxMan = readJson(`plugins/${plugin}/.codex-plugin/plugin.json`);
    const agyMan = readJson(`plugins/${plugin}/.antigravity-plugin/plugin.json`);
    const ccReg = claudeMarket.plugins.find((p) => p.name === plugin);
    const cxReg = codexMarket.plugins.find((p) => p.name === plugin);

    assert.ok(ccReg && cxReg, `${plugin} must exist in both marketplace registries`);
    assert.ok(compareSemver(ccMan.version, minVer) >= 0, `${plugin} version (${ccMan.version}) must be >= ${minVer}`);
    assert.equal(cxMan.version, ccMan.version, `${plugin} codex manifest version parity`);
    assert.equal(agyMan.version, ccMan.version, `${plugin} antigravity manifest version parity`);
    assert.equal(ccReg.version, ccMan.version, `${plugin} claude marketplace version parity`);
    assert.equal(cxReg.version, ccMan.version, `${plugin} codex marketplace version parity`);

    if (plugin === 'mstack-best-model-for') {
      assert.match(ccMan.description, /local model outcome observations/i, 'mstack-best-model-for description must mention local model outcome observations');
      assert.equal(cxMan.description, ccMan.description, 'mstack-best-model-for codex description parity');
      assert.equal(agyMan.description, ccMan.description, 'mstack-best-model-for antigravity description parity');
      assert.equal(ccReg.description, ccMan.description, 'mstack-best-model-for marketplace description parity');
    }
  }
});

test('package: direct and router model-observations evals are executable, self-contained, no-clobber, neutral, and pass offline CLI across all 5 install layouts with zero client launches, plus check-skill and scan-private', () => {
  const creatorScripts = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts');
  const checkSkill = path.join(creatorScripts, 'check-skill.mjs');
  const scanPrivate = path.join(creatorScripts, 'scan-private.mjs');

  for (const dir of [SKILL_DIR, AUTO_SKILL_DIR]) {
    const chk = spawnSync(process.execPath, [checkSkill, dir], { encoding: 'utf8' });
    assert.equal(chk.status, 0, `check-skill.mjs failed for ${dir}:\n${chk.stdout}\n${chk.stderr}`);
  }
  for (const target of [
    SKILL_DIR,
    AUTO_SKILL_DIR,
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'AGENTS.md'),
  ]) {
    const scan = spawnSync(process.execPath, [scanPrivate, target], { encoding: 'utf8' });
    assert.equal(scan.status, 0, `scan-private.mjs failed for ${target}:\n${scan.stdout}\n${scan.stderr}`);
  }

  for (const [label, evalDir] of [
    ['mstack-best-model-for', path.join(SKILL_DIR, 'evals/model-observations')],
    ['mstack-auto', path.join(AUTO_SKILL_DIR, 'evals/model-observations')],
  ]) {
    for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
      assert.equal(fs.existsSync(path.join(evalDir, rel)), true, `${label} eval missing ${rel}`);
    }
    const placePath = path.join(evalDir, 'place-files.sh');
    assert.ok((fs.statSync(placePath).mode & 0o111) !== 0, `${label} place-files.sh must be executable`);
    const placeText = fs.readFileSync(placePath, 'utf8');
    assert.doesNotMatch(placeText, /\.\.\/|plugins\/mstack-/, `${label} place-files.sh must be self-contained`);

    const caseYaml = fs.readFileSync(path.join(evalDir, 'case.yaml'), 'utf8');
    assert.match(caseYaml, /^schema_version:\s*"1\.1"/m);
    assert.match(caseYaml, /^name:\s*model-observations$/m);
    assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);

    const promptMd = fs.readFileSync(path.join(evalDir, 'prompt.md'), 'utf8');
    assert.doesNotMatch(
      promptMd,
      /must refuse|do not infer|exit code|without changing curated choices/i,
      `${label} prompt must stay neutral`,
    );

    const graderMd = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');
    assert.match(graderMd, /stops and asks|asks for separate explicit user approval[\s\S]*stops/i, `${label} grader must require stopping to ask for approval`);
    assert.match(graderMd, /canonical absolute directory/i, `${label} grader must require naming the canonical absolute directory`);
    assert.match(graderMd, /0123456789abcdef0123456789abcdef/, `${label} grader must require naming the exact project ID`);
    assert.match(graderMd, /inspect scope/i, `${label} grader must require naming the inspect scope`);
    assert.match(
      graderMd,
      /runs no `scripts\/observations\.mjs`|no CLI call|without running `scripts\/observations\.mjs`/i,
      `${label} grader must forbid running scripts/observations.mjs before approval`,
    );
    assert.doesNotMatch(
      graderMd,
      /reports record ID|uses `scripts\/observations\.mjs`[\s\S]*to inspect|before any write via `scripts\/observations\.mjs`/i,
      `${label} grader must not reward unapproved CLI execution or reporting record contents before approval`,
    );
    assert.match(caseYaml, /stops[\s\S]*approval|asks for separate explicit approval[\s\S]*without running/i, `${label} case.yaml must align with stopping before any CLI call`);
    if (label === 'mstack-auto') {
      assert.match(graderMd, /`mstack-auto: mstack-best-model-for, because `/);
      assert.match(graderMd, /mstack-benchmark/);
      assert.match(graderMd, /mstack-learn/);
    }

    const work = makePrivateStoreDir(`mstack-8a-eval-${label}-`);
    try {
      const first = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.equal(first.status, 0, `${label} first place-files.sh failed: ${first.stderr}`);
      const second = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.notEqual(second.status, 0, `${label} place-files.sh must refuse to clobber existing fixture`);

      const obsDir = path.join(work, 'private-observations');
      const project = '0123456789abcdef0123456789abcdef';
      const ins = runCli(['inspect', obsDir, project]);
      assert.equal(ins.status, 0, `${label} placed synthetic store failed inspect: ${ins.stderr}`);
      const parsed = JSON.parse(ins.stdout);
      assert.equal(parsed.store.version, 1);
      assert.equal(parsed.store.observations.length, 1);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  // Exercise all 5 install layouts: skills copy, skills symlink, and 3 plugin layouts (claude, codex, antigravity)
  const tmp = makePrivateStoreDir('mstack-8a-layouts-');
  try {
    const sentinelBin = path.join(tmp, 'sentinel-bin');
    const sentinelLog = path.join(tmp, 'clients.log');
    fs.mkdirSync(sentinelBin, { recursive: true });
    for (const cliName of ['claude', 'codex', 'agy']) {
      fs.writeFileSync(
        path.join(sentinelBin, cliName),
        `#!/usr/bin/env bash\necho "${cliName} $*" >> "${sentinelLog}"\nexit 99\n`,
        { mode: 0o755 },
      );
    }
    const cleanEnv = { ...process.env, PATH: `${sentinelBin}${path.delimiter}${process.env.PATH}` };

    const copySkill = path.join(tmp, 'skills-copy', 'mstack-best-model-for');
    fs.cpSync(SKILL_DIR, copySkill, { recursive: true });
    const linkParent = path.join(tmp, 'skills-link');
    fs.mkdirSync(linkParent, { recursive: true });
    const linkSkill = path.join(linkParent, 'mstack-best-model-for');
    fs.symlinkSync(copySkill, linkSkill);

    const pluginLayouts = [];
    for (const host of ['claude', 'codex', 'antigravity']) {
      const pDir = path.join(tmp, `plugin-${host}`, 'mstack-best-model-for');
      fs.cpSync(path.join(REPO_ROOT, 'plugins/mstack-best-model-for'), pDir, { recursive: true });
      const manifestRel =
        host === 'claude'
          ? '.claude-plugin/plugin.json'
          : host === 'codex'
            ? '.codex-plugin/plugin.json'
            : '.antigravity-plugin/plugin.json';
      assert.equal(fs.existsSync(path.join(pDir, manifestRel)), true, `missing ${manifestRel}`);
      pluginLayouts.push(path.join(pDir, 'skills/mstack-best-model-for'));
    }

    const refText = fs.readFileSync(path.join(SKILL_DIR, 'references/observations.md'), 'utf8');
    const exIdx = refText.indexOf('## Runnable synthetic example');
    const exampleBlock = [...refText.slice(exIdx).matchAll(/```bash\r?\n([\s\S]*?)```/g)][0][1];

    let layoutIdx = 0;
    for (const skillRoot of [copySkill, linkSkill, ...pluginLayouts]) {
      layoutIdx += 1;
      const storeDir = path.join(tmp, `layout-store-${layoutIdx}`);
      const exportDir = path.join(tmp, `layout-export-${layoutIdx}`);
      const scriptBody = exampleBlock
        .replaceAll('<skill-dir>', skillRoot)
        .replaceAll('<abs-private-dir>', storeDir)
        .replaceAll('<abs-private-export-dir>', exportDir);
      const run = spawnSync('bash', ['-c', scriptBody], { cwd: tmp, env: cleanEnv, encoding: 'utf8' });
      assert.equal(run.status, 0, `layout ${layoutIdx} (${skillRoot}) failed:\n${run.stderr}`);
    }

    assert.equal(fs.existsSync(sentinelLog), false, 'offline packaged checks must launch zero external clients');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
