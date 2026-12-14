import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const PLUGIN_DIR = path.join(REPO_ROOT, 'plugins/mstack-learn');
const SKILL_DIR = path.join(PLUGIN_DIR, 'skills/mstack-learn');
const CLI_PATH = path.join(SKILL_DIR, 'scripts/lessons.mjs');

const KEY_A = '0123456789abcdef0123456789abcdef';
const KEY_B = 'fedcba9876543210fedcba9876543210';
const DATE_1 = '2025-03-01';
const DATE_2 = '2025-03-02';
const DATE_3 = '2025-03-03';
const DATE_4 = '2025-03-04';

const PROOF_1 = '11'.repeat(32);
const PROOF_2 = '22'.repeat(32);
const PROOF_3 = '33'.repeat(32);
const PROOF_4 = '44'.repeat(32);
const PROOF_FORGED = '99'.repeat(32);

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function computeRootDigest(canonicalRoot) {
  return sha256Hex(Buffer.from(JSON.stringify(['mstack-learn-root-v1', canonicalRoot]), 'utf8'));
}

function computeCauseFingerprint(category, cause) {
  return sha256Hex(
    Buffer.from(JSON.stringify(['mstack-learn-cause-v1', category, cause.normalize('NFC')]), 'utf8'),
  );
}

function computeBoundaryDigestFromProof(originProofId, category, cause) {
  const stableIncidentId = sha256Hex(Buffer.from(originProofId, 'utf8'));
  return sha256Hex(
    Buffer.from(
      JSON.stringify(['mstack-learn-incident-v1', stableIncidentId, category, cause.normalize('NFC')]),
      'utf8',
    ),
  );
}

function computeSourceId(key, boundaryDigest, category, cause) {
  const fp = computeCauseFingerprint(category, cause);
  return sha256Hex(
    Buffer.from(JSON.stringify(['mstack-learn-source-v1', key, boundaryDigest, fp]), 'utf8'),
  ).slice(0, 32);
}

function asciiSort(arr) {
  return [...arr].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function makeTempRoot(prefix = 'mstack-learn-classify-') {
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

function writeSidecarJson(dir, key, kind, obj) {
  const raw = `${JSON.stringify(obj)}\n`;
  const filePath = path.join(dir, `project-${key}.${kind}.json`);
  fs.writeFileSync(filePath, raw, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
  return { filePath, raw, digest: sha256Hex(Buffer.from(raw, 'utf8')) };
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [options.cliPath ?? CLI_PATH, ...args], {
    encoding: 'utf8',
    input: options.input,
    cwd: options.cwd ?? REPO_ROOT,
    env: options.env ?? process.env,
  });
}

function makeCaptureEvidence(overrides = {}) {
  const category = overrides.category ?? 'finding';
  const cause = overrides.cause ?? 'Ambiguous instruction omitted the explicit confirmation step.';
  const boundaryDigest =
    overrides.boundaryDigest ?? computeBoundaryDigestFromProof(PROOF_1, category, cause);
  return {
    version: 1,
    category,
    problem: 'Workflow skipped explicit user confirmation on write.',
    cause,
    prevention: 'State the confirmation gate before any store mutation.',
    applicability: ['build', 'plan'],
    verifiedOn: DATE_1,
    boundaryDigest,
    verifiedCause: true,
    origin: 'host-evidence',
    ...overrides,
  };
}

function makeProofEvidence(overrides = {}) {
  const category = overrides.category ?? 'finding';
  const cause = overrides.cause ?? 'Ambiguous instruction omitted the explicit confirmation step.';
  return {
    version: 1,
    category,
    problem: 'Workflow skipped explicit user confirmation on write.',
    cause,
    prevention: 'State the confirmation gate before any store mutation.',
    applicability: ['build', 'plan'],
    verifiedOn: DATE_1,
    originProofId: PROOF_1,
    verifiedCause: true,
    origin: 'host-evidence',
    ...overrides,
  };
}

function makeClassifyRequest(overrides = {}) {
  return {
    version: 1,
    selector: { proof: makeProofEvidence() },
    cause: 'instruction',
    responsibleSkill: 'mstack-build',
    trigger: 'recurrence',
    checked: [{ originProofId: PROOF_1 }],
    critical: null,
    reproducible: false,
    ...overrides,
  };
}

function enableCapture(storeDir, key, projectRoot) {
  const res = runCli(['capture-on', storeDir, 'project', key, projectRoot, 'none', 'none', 'confirm']);
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

test('identity: compares three reports of one incident against three verified independent incidents using real capture and capture-proof', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const proj = makeProjectRoot(root);
    const on = enableCapture(storeDir, KEY_A, proj);
    const storeFile = path.join(storeDir, `project-${KEY_A}.json`);

    // Incident 1 captured via capture-proof.
    const ev1Proof = makeProofEvidence({ originProofId: PROOF_1, verifiedOn: DATE_1 });
    const c1 = runCli(['capture-proof', storeDir, 'project', KEY_A, proj, on.storeDigest], {
      input: JSON.stringify(ev1Proof),
    });
    assert.equal(c1.status, 0, c1.stderr);
    const c1Json = JSON.parse(c1.stdout);
    assert.equal(c1Json.outcome, 'new');

    // Report 2 of the SAME incident via capture-proof with different problem wording -> replay.
    const ev1RepeatProof = makeProofEvidence({
      originProofId: PROOF_1,
      problem: 'Second reviewer reported the same missing confirmation gate.',
      verifiedOn: DATE_2,
    });
    const c1RepA = runCli(['capture-proof', storeDir, 'project', KEY_A, proj, c1Json.digest], {
      input: JSON.stringify(ev1RepeatProof),
    });
    assert.equal(c1RepA.status, 0, c1RepA.stderr);
    assert.equal(JSON.parse(c1RepA.stdout).outcome, 'replay');

    // Report 3 of the SAME incident via 6B capture using the derived boundaryDigest -> replay.
    const b1 = computeBoundaryDigestFromProof(PROOF_1, ev1Proof.category, ev1Proof.cause);
    const ev1RepeatCapture = makeCaptureEvidence({
      boundaryDigest: b1,
      problem: 'Third reviewer reported the same incident through capture.',
      verifiedOn: DATE_2,
    });
    const c1RepB = runCli(['capture', storeDir, 'project', KEY_A, proj, c1Json.digest], {
      input: JSON.stringify(ev1RepeatCapture),
    });
    assert.equal(c1RepB.status, 0, c1RepB.stderr);
    assert.equal(JSON.parse(c1RepB.stdout).outcome, 'replay');

    // Add two unrelated lessons so store.lessons.length === 3 while target lesson still has occurrences === 1.
    // Proves classify never consults capture response count (store lesson count).
    const unrel1 = makeProofEvidence({
      originProofId: 'aa'.repeat(32),
      cause: 'Unrelated first cause for store count guard.',
      prevention: 'Unrelated first prevention.',
      verifiedOn: DATE_1,
    });
    const u1 = runCli(['capture-proof', storeDir, 'project', KEY_A, proj, c1Json.digest], {
      input: JSON.stringify(unrel1),
    });
    assert.equal(u1.status, 0, u1.stderr);
    const unrel2 = makeProofEvidence({
      originProofId: 'bb'.repeat(32),
      cause: 'Unrelated second cause for store count guard.',
      prevention: 'Unrelated second prevention.',
      verifiedOn: DATE_1,
    });
    const u2 = runCli(['capture-proof', storeDir, 'project', KEY_A, proj, JSON.parse(u1.stdout).digest], {
      input: JSON.stringify(unrel2),
    });
    assert.equal(u2.status, 0, u2.stderr);
    const digestAfterOneIncident = JSON.parse(u2.stdout).digest;
    assert.equal(JSON.parse(u2.stdout).count, 3);

    const rawBefore1 = fs.readFileSync(storeFile, 'utf8');

    // One stored source with THREE repeated/mixed checked references must return occurrences: 1 and trigger: "none".
    const clOneMixed = runCli(['classify', storeDir, 'project', KEY_A, proj, digestAfterOneIncident], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { capture: ev1RepeatCapture },
          checked: [{ originProofId: PROOF_1 }, { boundaryDigest: b1 }, { originProofId: PROOF_1 }],
        }),
      ),
    });
    assert.equal(clOneMixed.status, 0, clOneMixed.stderr);
    assert.equal(clOneMixed.stderr, '');
    assert.deepEqual(JSON.parse(clOneMixed.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 1,
      trigger: 'none',
      cause: null,
      action: null,
      skill: null,
      evidence: [],
    });
    assert.equal(fs.readFileSync(storeFile, 'utf8'), rawBefore1, 'classify must not mutate store');

    // Capture 2nd independent incident via capture-proof -> merged, occurrences: 2 -> still none.
    const ev2Proof = makeProofEvidence({
      originProofId: PROOF_2,
      problem: 'Second independent incident omitted confirmation.',
      verifiedOn: DATE_2,
    });
    const c2 = runCli(['capture-proof', storeDir, 'project', KEY_A, proj, digestAfterOneIncident], {
      input: JSON.stringify(ev2Proof),
    });
    assert.equal(c2.status, 0, c2.stderr);
    const c2Json = JSON.parse(c2.stdout);
    assert.equal(c2Json.outcome, 'merged');

    const clTwo = runCli(['classify', storeDir, 'project', KEY_A, proj, c2Json.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { proof: ev2Proof },
          checked: [{ originProofId: PROOF_2 }],
        }),
      ),
    });
    assert.equal(clTwo.status, 0, clTwo.stderr);
    assert.deepEqual(JSON.parse(clTwo.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 2,
      trigger: 'none',
      cause: null,
      action: null,
      skill: null,
      evidence: [],
    });

    // Capture 3rd independent incident via 6B capture -> merged, occurrences: 3.
    const b3 = computeBoundaryDigestFromProof(PROOF_3, ev1Proof.category, ev1Proof.cause);
    const ev3Capture = makeCaptureEvidence({
      boundaryDigest: b3,
      problem: 'Third independent incident omitted confirmation.',
      verifiedOn: DATE_3,
    });
    const c3 = runCli(['capture', storeDir, 'project', KEY_A, proj, c2Json.digest], {
      input: JSON.stringify(ev3Capture),
    });
    assert.equal(c3.status, 0, c3.stderr);
    const c3Json = JSON.parse(c3.stdout);
    assert.equal(c3Json.outcome, 'merged');

    const b2 = computeBoundaryDigestFromProof(PROOF_2, ev1Proof.category, ev1Proof.cause);
    const expectedIds = asciiSort([
      computeSourceId(KEY_A, b1, ev1Proof.category, ev1Proof.cause),
      computeSourceId(KEY_A, b2, ev1Proof.category, ev1Proof.cause),
      computeSourceId(KEY_A, b3, ev1Proof.category, ev1Proof.cause),
    ]);

    const rawBefore3 = fs.readFileSync(storeFile, 'utf8');

    // Third capture needs only the most recent verified reference in checked and emits all 3 stored IDs in ASCII order.
    const clThreeCapture = runCli(['classify', storeDir, 'project', KEY_A, proj, c3Json.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { capture: ev3Capture },
          checked: [{ boundaryDigest: b3 }],
        }),
      ),
    });
    assert.equal(clThreeCapture.status, 0, clThreeCapture.stderr);
    assert.equal(clThreeCapture.stderr, '');
    assert.deepEqual(JSON.parse(clThreeCapture.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 3,
      trigger: 'recurrence',
      cause: 'instruction',
      action: 'clarify-instruction',
      skill: 'mstack-build',
      evidence: expectedIds,
    });

    // Also works with proof selector for the same 3rd incident with only one submitted proof in checked.
    const ev3Proof = makeProofEvidence({
      originProofId: PROOF_3,
      problem: 'Third independent incident omitted confirmation.',
      verifiedOn: DATE_3,
    });
    const clThreeProof = runCli(['classify', storeDir, 'project', KEY_A, proj, c3Json.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { proof: ev3Proof },
          checked: [{ originProofId: PROOF_3 }],
        }),
      ),
    });
    assert.equal(clThreeProof.status, 0, clThreeProof.stderr);
    assert.deepEqual(JSON.parse(clThreeProof.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 3,
      trigger: 'recurrence',
      cause: 'instruction',
      action: 'clarify-instruction',
      skill: 'mstack-build',
      evidence: expectedIds,
    });

    // Store stayed untouched and Candidate did NOT become Active advice.
    assert.equal(fs.readFileSync(storeFile, 'utf8'), rawBefore3);
    const parsedStore = JSON.parse(rawBefore3);
    const targetLesson = parsedStore.lessons.find((l) => l.sources.length === 3);
    assert.equal(targetLesson.status, 'Candidate');
    // No lesson text, paths, or keys disclosed in classify output.
    assert.equal(clThreeCapture.stdout.includes(targetLesson.problem), false);
    assert.equal(clThreeCapture.stdout.includes(targetLesson.cause), false);
    assert.equal(clThreeCapture.stdout.includes(targetLesson.prevention), false);
    assert.equal(clThreeCapture.stdout.includes(storeDir), false);
    assert.equal(clThreeCapture.stdout.includes(KEY_A), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('identity: explicit recurrence via id selector requires all three checked sources, missing checked suppresses trigger, and four or more sources give none', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const proj = makeProjectRoot(root);
    const on = enableCapture(storeDir, KEY_A, proj);

    let digest = on.storeDigest;
    for (const [proof, date] of [
      [PROOF_1, DATE_1],
      [PROOF_2, DATE_2],
      [PROOF_3, DATE_3],
    ]) {
      const res = runCli(['capture-proof', storeDir, 'project', KEY_A, proj, digest], {
        input: JSON.stringify(makeProofEvidence({ originProofId: proof, verifiedOn: date })),
      });
      assert.equal(res.status, 0, res.stderr);
      digest = JSON.parse(res.stdout).digest;
    }

    const inspect = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout);
    const lesson = inspect.store.lessons[0];
    const expectedIds = asciiSort(lesson.sources);
    const b2 = computeBoundaryDigestFromProof(PROOF_2, lesson.category, lesson.cause);

    // Explicit recurrence via id selector with all 3 checked (mixed originProofId + boundaryDigest + duplicate).
    const idAll3 = runCli(['classify', storeDir, 'project', KEY_A, proj, digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { id: lesson.id },
          checked: [
            { originProofId: PROOF_1 },
            { boundaryDigest: b2 },
            { originProofId: PROOF_3 },
            { originProofId: PROOF_1 },
          ],
        }),
      ),
    });
    assert.equal(idAll3.status, 0, idAll3.stderr);
    assert.deepEqual(JSON.parse(idAll3.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 3,
      trigger: 'recurrence',
      cause: 'instruction',
      action: 'clarify-instruction',
      skill: 'mstack-build',
      evidence: expectedIds,
    });

    // Missing one checked ID on id selector suppresses trigger without error.
    const idOnly2 = runCli(['classify', storeDir, 'project', KEY_A, proj, digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { id: lesson.id },
          checked: [{ originProofId: PROOF_1 }, { boundaryDigest: b2 }, { originProofId: PROOF_1 }],
        }),
      ),
    });
    assert.equal(idOnly2.status, 0, idOnly2.stderr);
    assert.deepEqual(JSON.parse(idOnly2.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 3,
      trigger: 'none',
      cause: null,
      action: null,
      skill: null,
      evidence: [],
    });

    // Selected capture incident missing from checked suppresses trigger without error.
    const ev3Proof = makeProofEvidence({ originProofId: PROOF_3, verifiedOn: DATE_3 });
    const missingSelected = runCli(['classify', storeDir, 'project', KEY_A, proj, digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { proof: ev3Proof },
          checked: [{ originProofId: PROOF_1 }, { originProofId: PROOF_2 }],
        }),
      ),
    });
    assert.equal(missingSelected.status, 0, missingSelected.stderr);
    assert.deepEqual(JSON.parse(missingSelected.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 3,
      trigger: 'none',
      cause: null,
      action: null,
      skill: null,
      evidence: [],
    });

    // Capture 4th independent incident -> occurrences: 4 gives trigger: "none" for recurrence on both selectors.
    const ev4Proof = makeProofEvidence({ originProofId: PROOF_4, verifiedOn: DATE_4 });
    const c4 = runCli(['capture-proof', storeDir, 'project', KEY_A, proj, digest], {
      input: JSON.stringify(ev4Proof),
    });
    assert.equal(c4.status, 0, c4.stderr);
    const digest4 = JSON.parse(c4.stdout).digest;

    const fourProof = runCli(['classify', storeDir, 'project', KEY_A, proj, digest4], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { proof: ev4Proof },
          checked: [{ originProofId: PROOF_4 }],
        }),
      ),
    });
    assert.equal(fourProof.status, 0, fourProof.stderr);
    assert.deepEqual(JSON.parse(fourProof.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 4,
      trigger: 'none',
      cause: null,
      action: null,
      skill: null,
      evidence: [],
    });

    const fourId = runCli(['classify', storeDir, 'project', KEY_A, proj, digest4], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { id: lesson.id },
          checked: [
            { originProofId: PROOF_1 },
            { originProofId: PROOF_2 },
            { originProofId: PROOF_3 },
            { originProofId: PROOF_4 },
          ],
        }),
      ),
    });
    assert.equal(fourId.status, 0, fourId.stderr);
    assert.deepEqual(JSON.parse(fourId.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 4,
      trigger: 'none',
      cause: null,
      action: null,
      skill: null,
      evidence: [],
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('identity: handles lifecycle states, disabled capture binding, deletion preventing reuse, conflicts, ambiguity, and absent records', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const proj = makeProjectRoot(root);
    const on = enableCapture(storeDir, KEY_A, proj);

    let digest = on.storeDigest;
    for (const [proof, date] of [
      [PROOF_1, DATE_1],
      [PROOF_2, DATE_2],
      [PROOF_3, DATE_3],
    ]) {
      const res = runCli(['capture-proof', storeDir, 'project', KEY_A, proj, digest], {
        input: JSON.stringify(makeProofEvidence({ originProofId: proof, verifiedOn: date })),
      });
      assert.equal(res.status, 0, res.stderr);
      digest = JSON.parse(res.stdout).digest;
    }

    const lessonId = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout).store.lessons[0].id;
    const ev3 = makeProofEvidence({ originProofId: PROOF_3, verifiedOn: DATE_3 });

    // Promote Candidate -> Verified -> Active and disable capture; classify still works for Verified and Active even with capture disabled.
    const ls1 = JSON.parse(runCli(['lesson-status', storeDir, 'project', KEY_A, proj, lessonId]).stdout);
    const ver = runCli(['verify-lesson', storeDir, 'project', KEY_A, proj, ls1.digest, lessonId, ls1.advisoryDigest, 'confirm']);
    assert.equal(ver.status, 0, ver.stderr);
    const verDigest = JSON.parse(ver.stdout).digest;

    const clVerified = runCli(['classify', storeDir, 'project', KEY_A, proj, verDigest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(clVerified.status, 0, clVerified.stderr);
    assert.equal(JSON.parse(clVerified.stdout).trigger, 'recurrence');

    const ls2 = JSON.parse(runCli(['lesson-status', storeDir, 'project', KEY_A, proj, lessonId]).stdout);
    const act = runCli(['activate-lesson', storeDir, 'project', KEY_A, proj, ls2.digest, lessonId, ls2.advisoryDigest, 'confirm']);
    assert.equal(act.status, 0, act.stderr);
    const actDigest = JSON.parse(act.stdout).digest;

    // Disable capture binding -> classify still succeeds because binding exists.
    const off = runCli(['capture-off', storeDir, 'project', KEY_A, on.consentDigest, 'confirm']);
    assert.equal(off.status, 0, off.stderr);

    const clActiveDisabledCapture = runCli(['classify', storeDir, 'project', KEY_A, proj, actDigest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(clActiveDisabledCapture.status, 0, clActiveDisabledCapture.stderr);
    assert.equal(JSON.parse(clActiveDisabledCapture.stdout).trigger, 'recurrence');

    // Deletion prevents reuse of old digest (stale digest) and prevents reuse of references under new digest (lesson conflict).
    const del = runCli(['delete', storeDir, 'project', KEY_A, actDigest, lessonId, 'confirm']);
    assert.equal(del.status, 0, del.stderr);
    const delDigest = JSON.parse(del.stdout).digest;
    assert.notEqual(delDigest, actDigest);

    const staleAfterDel = runCli(['classify', storeDir, 'project', KEY_A, proj, actDigest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(staleAfterDel.status, 3);
    assert.equal(staleAfterDel.stdout, '');
    assert.equal(staleAfterDel.stderr, 'stale digest\n');

    const reuseProofAfterDel = runCli(['classify', storeDir, 'project', KEY_A, proj, delDigest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(reuseProofAfterDel.status, 3);
    assert.equal(reuseProofAfterDel.stdout, '');
    assert.equal(reuseProofAfterDel.stderr, 'lesson conflict\n');

    const reuseIdAfterDel = runCli(['classify', storeDir, 'project', KEY_A, proj, delDigest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { id: lessonId }, checked: [] })),
    });
    assert.equal(reuseIdAfterDel.status, 3);
    assert.equal(reuseIdAfterDel.stdout, '');
    assert.equal(reuseIdAfterDel.stderr, 'lesson conflict\n');

    // Test disabled, Stale, Superseded, unproven Candidate, variant conflict, ambiguous duplicate, and ambiguous source membership.
    const causeA = 'Ambiguous instruction omitted the explicit confirmation step.';
    const s1 = computeSourceId(KEY_A, computeBoundaryDigestFromProof(PROOF_1, 'finding', causeA), 'finding', causeA);
    const s2 = computeSourceId(KEY_A, computeBoundaryDigestFromProof(PROOF_2, 'finding', causeA), 'finding', causeA);
    const s3 = computeSourceId(KEY_A, computeBoundaryDigestFromProof(PROOF_3, 'finding', causeA), 'finding', causeA);

    const baseLesson = {
      id: '11111111111111111111111111111111',
      category: 'finding',
      problem: 'Workflow skipped confirmation.',
      cause: causeA,
      prevention: 'State confirmation gate clearly.',
      applicability: ['build', 'plan'],
      sources: [s1, s2, s3],
      occurrences: 3,
      status: 'Active',
      verifiedOn: DATE_3,
      disabled: false,
      supersedes: null,
    };

    const ineligibleCases = [
      ['disabled', [{ ...baseLesson, disabled: true }]],
      ['Stale', [{ ...baseLesson, status: 'Stale' }]],
      ['Superseded', [{ ...baseLesson, status: 'Superseded' }]],
      ['unproven Candidate', [{ ...baseLesson, status: 'Candidate', sources: [], occurrences: 0, verifiedOn: null }]],
      [
        'variant conflict',
        [
          baseLesson,
          {
            ...baseLesson,
            id: '22222222222222222222222222222222',
            prevention: 'Conflicting prevention wording.',
            sources: ['cccccccccccccccccccccccccccccccc'],
            occurrences: 1,
            status: 'Candidate',
          },
        ],
      ],
      [
        'ambiguous duplicate cause',
        [
          baseLesson,
          {
            ...baseLesson,
            id: '22222222222222222222222222222222',
            sources: ['cccccccccccccccccccccccccccccccc'],
            occurrences: 1,
            status: 'Candidate',
          },
        ],
      ],
      [
        'ambiguous source membership',
        [
          baseLesson,
          {
            ...baseLesson,
            id: '22222222222222222222222222222222',
            cause: 'Different cause sharing one source ID.',
            sources: [s3],
            occurrences: 1,
            status: 'Candidate',
          },
        ],
      ],
    ];

    for (const [label, lessons] of ineligibleCases) {
      const written = writeStoreJson(storeDir, 'project', KEY_A, {
        version: 1,
        scope: 'project',
        key: KEY_A,
        lessons,
      });
      const resId = runCli(['classify', storeDir, 'project', KEY_A, proj, written.digest], {
        input: JSON.stringify(
          makeClassifyRequest({
            selector: { id: baseLesson.id },
            checked: [{ originProofId: PROOF_1 }, { originProofId: PROOF_2 }, { originProofId: PROOF_3 }],
          }),
        ),
      });
      assert.equal(resId.status, 3, `${label} (id): expected 3, got ${resId.status} ${resId.stderr}`);
      assert.equal(resId.stdout, '');
      assert.equal(resId.stderr, 'lesson conflict\n');

      const resProof = runCli(['classify', storeDir, 'project', KEY_A, proj, written.digest], {
        input: JSON.stringify(
          makeClassifyRequest({
            selector: { proof: makeProofEvidence({ originProofId: PROOF_3, cause: causeA }) },
            checked: [{ originProofId: PROOF_3 }],
          }),
        ),
      });
      assert.equal(resProof.status, 3, `${label} (proof): expected 3, got ${resProof.status} ${resProof.stderr}`);
      assert.equal(resProof.stdout, '');
      assert.equal(resProof.stderr, 'lesson conflict\n');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('identity: rejects forged reference, stale digest, wrong root, mismatched retrieval sidecar, wrong scope, unbound, unknown versions, locks, partial files, and old stores with zero mutations', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const projA = makeProjectRoot(root, 'proj-a');
    const projB = makeProjectRoot(root, 'proj-b');
    const on = enableCapture(storeDir, KEY_A, projA);

    let digest = on.storeDigest;
    for (const [proof, date] of [
      [PROOF_1, DATE_1],
      [PROOF_2, DATE_2],
      [PROOF_3, DATE_3],
    ]) {
      const res = runCli(['capture-proof', storeDir, 'project', KEY_A, projA, digest], {
        input: JSON.stringify(makeProofEvidence({ originProofId: proof, verifiedOn: date })),
      });
      assert.equal(res.status, 0, res.stderr);
      digest = JSON.parse(res.stdout).digest;
    }
    const storeFile = path.join(storeDir, `project-${KEY_A}.json`);
    const rawStore = fs.readFileSync(storeFile, 'utf8');
    const ev3 = makeProofEvidence({ originProofId: PROOF_3, verifiedOn: DATE_3 });

    // 1. Forged/outsider checked reference -> exit 3 lesson conflict.
    const forged = runCli(['classify', storeDir, 'project', KEY_A, projA, digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { proof: ev3 },
          checked: [{ originProofId: PROOF_3 }, { originProofId: PROOF_FORGED }],
        }),
      ),
    });
    assert.equal(forged.status, 3);
    assert.equal(forged.stdout, '');
    assert.equal(forged.stderr, 'lesson conflict\n');

    // 2. Stale digest -> exit 3 stale digest.
    const stale = runCli(['classify', storeDir, 'project', KEY_A, projA, '0'.repeat(64)], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(stale.status, 3);
    assert.equal(stale.stdout, '');
    assert.equal(stale.stderr, 'stale digest\n');

    // 3. Wrong root -> exit 3 scope mismatch.
    const wrongRoot = runCli(['classify', storeDir, 'project', KEY_A, projB, digest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(wrongRoot.status, 3);
    assert.equal(wrongRoot.stdout, '');
    assert.equal(wrongRoot.stderr, 'scope mismatch\n');

    // 4. Mismatched retrieval sidecar when present -> exit 3 scope mismatch.
    const retSidecar = writeSidecarJson(storeDir, KEY_A, 'retrieval', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(projB),
      enabled: false,
    });
    const badRet = runCli(['classify', storeDir, 'project', KEY_A, projA, digest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(badRet.status, 3);
    assert.equal(badRet.stdout, '');
    assert.equal(badRet.stderr, 'scope mismatch\n');
    fs.unlinkSync(retSidecar.filePath);

    // 5. Wrong scope (personal / framework) -> exit 2 invalid.
    for (const scope of ['personal', 'framework']) {
      const res = runCli(['classify', storeDir, scope, KEY_A, projA, digest], {
        input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
      });
      assert.equal(res.status, 2);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }

    // 6. Unbound old 6A store (no capture sidecar) -> exit 3 capture unavailable.
    const unbound = writeStoreJson(storeDir, 'project', KEY_B, {
      version: 1,
      scope: 'project',
      key: KEY_B,
      lessons: [],
    });
    const unboundRes = runCli(['classify', storeDir, 'project', KEY_B, projA, unbound.digest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(unboundRes.status, 3);
    assert.equal(unboundRes.stdout, '');
    assert.equal(unboundRes.stderr, 'capture unavailable\n');
    assert.equal(fs.readFileSync(unbound.filePath, 'utf8'), unbound.raw);

    // 7. Unknown canonical integer versions (stdin v2, selector v2, store v2, capture/retrieval sidecar v2) -> exit 3 unsupported version.
    const v2Req = runCli(['classify', storeDir, 'project', KEY_A, projA, digest], {
      input: JSON.stringify({ ...makeClassifyRequest(), version: 2, future: true }),
    });
    assert.equal(v2Req.status, 3);
    assert.equal(v2Req.stdout, '');
    assert.equal(v2Req.stderr, 'unsupported version\n');

    const v2Sel = runCli(['classify', storeDir, 'project', KEY_A, projA, digest], {
      input: JSON.stringify(
        makeClassifyRequest({ selector: { proof: { ...ev3, version: 2, future: true } } }),
      ),
    });
    assert.equal(v2Sel.status, 3);
    assert.equal(v2Sel.stdout, '');
    assert.equal(v2Sel.stderr, 'unsupported version\n');

    // 8. Invalid schema inputs -> exit 2 invalid.
    const badInputs = [
      `{"version":1.0,"selector":{"id":"${'1'.repeat(32)}"},"cause":"instruction","responsibleSkill":"mstack-build","trigger":"recurrence","checked":[],"critical":null,"reproducible":false}`,
      JSON.stringify({ ...makeClassifyRequest(), extra: 1 }),
      JSON.stringify(makeClassifyRequest({ selector: {} })),
      JSON.stringify(makeClassifyRequest({ selector: { id: '1'.repeat(32), proof: ev3 } })),
      JSON.stringify(makeClassifyRequest({ checked: Array.from({ length: 129 }, () => ({ originProofId: PROOF_3 })) })),
      JSON.stringify(makeClassifyRequest({ checked: [{ boundaryDigest: PROOF_3, originProofId: PROOF_3 }] })),
      JSON.stringify(makeClassifyRequest({ responsibleSkill: 'not-mstack' })),
      JSON.stringify(makeClassifyRequest({ responsibleSkill: `mstack-${'a'.repeat(58)}` })),
      JSON.stringify(makeClassifyRequest({ responsibleSkill: null })),
      JSON.stringify(makeClassifyRequest({ critical: { originProofId: PROOF_3 } })),
      JSON.stringify(makeClassifyRequest({ reproducible: true })),
    ];
    for (const raw of badInputs) {
      const res = runCli(['classify', storeDir, 'project', KEY_A, projA, digest], { input: raw });
      assert.equal(res.status, 2, `expected 2 for ${raw.slice(0, 80)}, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }

    // 9. Lock and stage artifacts -> exit 3 conflict.
    for (const suffix of ['.lock', '.stage']) {
      const p = `${storeFile}${suffix}`;
      fs.writeFileSync(p, 'leftover\n', { mode: 0o600 });
      const res = runCli(['classify', storeDir, 'project', KEY_A, projA, digest], {
        input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
      });
      assert.equal(res.status, 3);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'conflict\n');
      fs.unlinkSync(p);
    }

    assert.equal(fs.readFileSync(storeFile, 'utf8'), rawStore);

    // 10. Partial/corrupt store file -> exit 2 invalid; v2 store -> exit 3 unsupported version.
    const partialPath = writeStoreRaw(storeDir, 'project', KEY_A, '{"version":1,"scope":"project"', 0o600);
    const partialDigest = sha256Hex(fs.readFileSync(partialPath));
    const partialRes = runCli(['classify', storeDir, 'project', KEY_A, projA, partialDigest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(partialRes.status, 2);
    assert.equal(partialRes.stdout, '');
    assert.equal(partialRes.stderr, 'invalid\n');

    const v2Store = writeStoreJson(storeDir, 'project', KEY_A, {
      version: 2,
      scope: 'project',
      key: KEY_A,
      lessons: [],
      future: true,
    });
    const v2StoreRes = runCli(['classify', storeDir, 'project', KEY_A, projA, v2Store.digest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(v2StoreRes.status, 3);
    assert.equal(v2StoreRes.stdout, '');
    assert.equal(v2StoreRes.stderr, 'unsupported version\n');
    assert.equal(fs.readFileSync(v2Store.filePath, 'utf8'), v2Store.raw);

    // v2 retrieval sidecar -> exit 3 unsupported version.
    writeStoreRaw(storeDir, 'project', KEY_A, rawStore, 0o600);
    const v2Ret = writeSidecarJson(storeDir, KEY_A, 'retrieval', {
      version: 2,
      key: KEY_A,
      rootDigest: computeRootDigest(projA),
      enabled: true,
      future: 1,
    });
    const v2RetRes = runCli(['classify', storeDir, 'project', KEY_A, projA, digest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(v2RetRes.status, 3);
    assert.equal(v2RetRes.stdout, '');
    assert.equal(v2RetRes.stderr, 'unsupported version\n');
    assert.equal(fs.readFileSync(v2Ret.filePath, 'utf8'), v2Ret.raw);

    // 11. Valid capture binding with missing project-<key>.json -> exit 1 no store.
    fs.unlinkSync(v2Ret.filePath);
    fs.unlinkSync(storeFile);
    const missingStoreRes = runCli(['classify', storeDir, 'project', KEY_A, projA, digest], {
      input: JSON.stringify(makeClassifyRequest({ selector: { proof: ev3 }, checked: [{ originProofId: PROOF_3 }] })),
    });
    assert.equal(missingStoreRes.status, 1);
    assert.equal(missingStoreRes.stdout, '');
    assert.equal(missingStoreRes.stderr, 'no store\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('identity: pins v1 CLI inability to distinguish hand-crafted or imported sources from capture records (host provenance obligation)', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const proj = makeProjectRoot(root);
    const cause = 'Ambiguous instruction omitted the explicit confirmation step.';
    const b1 = computeBoundaryDigestFromProof(PROOF_1, 'finding', cause);
    const b2 = computeBoundaryDigestFromProof(PROOF_2, 'finding', cause);
    const b3 = computeBoundaryDigestFromProof(PROOF_3, 'finding', cause);
    const s1 = computeSourceId(KEY_A, b1, 'finding', cause);
    const s2 = computeSourceId(KEY_A, b2, 'finding', cause);
    const s3 = computeSourceId(KEY_A, b3, 'finding', cause);

    // Hand-crafted v1 store never written by capture or capture-proof, paired with a valid capture binding.
    const crafted = writeStoreJson(storeDir, 'project', KEY_A, {
      version: 1,
      scope: 'project',
      key: KEY_A,
      lessons: [
        {
          id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          category: 'finding',
          problem: 'Imported record without a capture ledger.',
          cause,
          prevention: 'State confirmation gate clearly.',
          applicability: ['build'],
          sources: [s1, s2, s3],
          occurrences: 3,
          status: 'Candidate',
          verifiedOn: DATE_3,
          disabled: false,
          supersedes: null,
        },
      ],
    });
    writeSidecarJson(storeDir, KEY_A, 'capture', {
      version: 1,
      key: KEY_A,
      rootDigest: computeRootDigest(proj),
      enabled: false,
    });

    // The v1 schema carries no provenance ledger or flag, so the CLI treats structurally matching sources identically.
    // The host must establish verified-capture provenance for the entire record from trusted user-supplied context and skip if uncertain.
    const res = runCli(['classify', storeDir, 'project', KEY_A, proj, crafted.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { capture: makeCaptureEvidence({ boundaryDigest: b3, cause }) },
          checked: [{ boundaryDigest: b3 }],
        }),
      ),
    });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 3,
      trigger: 'recurrence',
      cause: 'instruction',
      action: 'clarify-instruction',
      skill: 'mstack-build',
      evidence: asciiSort([s1, s2, s3]),
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('action: maps all six verified causes to fixed local actions with exact responsibleSkill rules', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const proj = makeProjectRoot(root);
    const on = enableCapture(storeDir, KEY_A, proj);

    let digest = on.storeDigest;
    for (const [proof, date] of [
      [PROOF_1, DATE_1],
      [PROOF_2, DATE_2],
      [PROOF_3, DATE_3],
    ]) {
      const res = runCli(['capture-proof', storeDir, 'project', KEY_A, proj, digest], {
        input: JSON.stringify(makeProofEvidence({ originProofId: proof, verifiedOn: date })),
      });
      assert.equal(res.status, 0, res.stderr);
      digest = JSON.parse(res.stdout).digest;
    }

    const store = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout).store;
    const lesson = store.lessons[0];
    const sortedAll = asciiSort(lesson.sources);
    const ev3 = makeProofEvidence({ originProofId: PROOF_3, verifiedOn: DATE_3 });

    const cases = [
      ['reasoning', 'recheck-reasoning', null],
      ['reasoning', 'recheck-reasoning', 'mstack-plan'],
      ['instruction', 'clarify-instruction', 'mstack-build'],
      ['missing-check', 'propose-evaluation', 'mstack-verify'],
      ['model', 'review-selection', null],
      ['model', 'review-selection', 'mstack-best-model-for'],
      ['project', 'local-fix', null],
      ['external', 'check-dependency', null],
    ];

    for (const [cause, action, skill] of cases) {
      const res = runCli(['classify', storeDir, 'project', KEY_A, proj, digest], {
        input: JSON.stringify(
          makeClassifyRequest({
            selector: { proof: ev3 },
            cause,
            responsibleSkill: skill,
            trigger: 'recurrence',
            checked: [{ originProofId: PROOF_3 }],
          }),
        ),
      });
      assert.equal(res.status, 0, `${cause}/${skill}: ${res.stderr}`);
      assert.equal(res.stderr, '');
      assert.deepEqual(JSON.parse(res.stdout), {
        version: 1,
        status: 'ok',
        occurrences: 3,
        trigger: 'recurrence',
        cause,
        action,
        skill,
        evidence: sortedAll,
      });
      // Suppressed disclosures: no lesson text, paths, or keys in stdout.
      assert.equal(res.stdout.includes(lesson.problem), false);
      assert.equal(res.stdout.includes(lesson.cause), false);
      assert.equal(res.stdout.includes(lesson.prevention), false);
      assert.equal(res.stdout.includes(storeDir), false);
      assert.equal(res.stdout.includes(proj), false);
      assert.equal(res.stdout.includes(KEY_A), false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('action: enforces critical and request trigger eligibility, count boundaries, reproduction gate, ASCII evidence order, and no silent trigger switching', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const proj = makeProjectRoot(root);
    const on = enableCapture(storeDir, KEY_A, proj);

    // 1 incident captured.
    const ev1 = makeProofEvidence({ originProofId: PROOF_1, verifiedOn: DATE_1 });
    const c1 = JSON.parse(
      runCli(['capture-proof', storeDir, 'project', KEY_A, proj, on.storeDigest], {
        input: JSON.stringify(ev1),
      }).stdout,
    );
    const lesson = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout).store.lessons[0];
    const b1 = computeBoundaryDigestFromProof(PROOF_1, lesson.category, lesson.cause);
    const s1 = computeSourceId(KEY_A, b1, lesson.category, lesson.cause);

    // Inspection alone never emits classification metadata.
    const inspectOut = runCli(['inspect', storeDir, 'project', KEY_A]);
    assert.equal(inspectOut.status, 0);
    assert.equal(inspectOut.stdout.includes('clarify-instruction'), false);
    assert.equal(inspectOut.stdout.includes('"trigger"'), false);

    // Critical trigger at count 1 with reproducible: true succeeds (also works with mixed boundaryDigest critical + proof selector).
    const crit1 = runCli(['classify', storeDir, 'project', KEY_A, proj, c1.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { proof: ev1 },
          cause: 'missing-check',
          responsibleSkill: 'mstack-verify',
          trigger: 'critical',
          checked: [{ originProofId: PROOF_1 }],
          critical: { boundaryDigest: b1 },
          reproducible: true,
        }),
      ),
    });
    assert.equal(crit1.status, 0, crit1.stderr);
    assert.deepEqual(JSON.parse(crit1.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 1,
      trigger: 'critical',
      cause: 'missing-check',
      action: 'propose-evaluation',
      skill: 'mstack-verify',
      evidence: [s1],
    });

    // Critical trigger with reproducible: false returns none (no suggestion).
    const critNoRepro = runCli(['classify', storeDir, 'project', KEY_A, proj, c1.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { proof: ev1 },
          cause: 'missing-check',
          responsibleSkill: 'mstack-verify',
          trigger: 'critical',
          checked: [{ originProofId: PROOF_1 }],
          critical: { originProofId: PROOF_1 },
          reproducible: false,
        }),
      ),
    });
    assert.equal(critNoRepro.status, 0, critNoRepro.stderr);
    assert.deepEqual(JSON.parse(critNoRepro.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 1,
      trigger: 'none',
      cause: null,
      action: null,
      skill: null,
      evidence: [],
    });

    // Critical trigger with selected source missing from checked returns none.
    const critNotChecked = runCli(['classify', storeDir, 'project', KEY_A, proj, c1.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { proof: ev1 },
          cause: 'project',
          responsibleSkill: null,
          trigger: 'critical',
          checked: [],
          critical: { originProofId: PROOF_1 },
          reproducible: true,
        }),
      ),
    });
    assert.equal(critNotChecked.status, 0, critNotChecked.stderr);
    assert.deepEqual(JSON.parse(critNotChecked.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 1,
      trigger: 'none',
      cause: null,
      action: null,
      skill: null,
      evidence: [],
    });

    // Request trigger at count 1 with id selector and 1 checked source (even duplicated) succeeds with single evidence ID.
    const req1 = runCli(['classify', storeDir, 'project', KEY_A, proj, c1.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { id: lesson.id },
          cause: 'project',
          responsibleSkill: null,
          trigger: 'request',
          checked: [{ originProofId: PROOF_1 }, { boundaryDigest: b1 }],
          critical: null,
          reproducible: false,
        }),
      ),
    });
    assert.equal(req1.status, 0, req1.stderr);
    assert.deepEqual(JSON.parse(req1.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 1,
      trigger: 'request',
      cause: 'project',
      action: 'local-fix',
      skill: null,
      evidence: [s1],
    });

    // Request trigger with empty checked returns none.
    const reqEmpty = runCli(['classify', storeDir, 'project', KEY_A, proj, c1.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { id: lesson.id },
          cause: 'external',
          responsibleSkill: null,
          trigger: 'request',
          checked: [],
          critical: null,
          reproducible: false,
        }),
      ),
    });
    assert.equal(reqEmpty.status, 0, reqEmpty.stderr);
    assert.deepEqual(JSON.parse(reqEmpty.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 1,
      trigger: 'none',
      cause: null,
      action: null,
      skill: null,
      evidence: [],
    });

    // Add 2nd, 3rd, and 4th incidents to test count boundaries and ASCII ordering on request and critical.
    const ev2 = makeProofEvidence({ originProofId: PROOF_2, verifiedOn: DATE_2 });
    const c2 = JSON.parse(
      runCli(['capture-proof', storeDir, 'project', KEY_A, proj, c1.digest], { input: JSON.stringify(ev2) }).stdout,
    );
    const ev3 = makeProofEvidence({ originProofId: PROOF_3, verifiedOn: DATE_3 });
    const c3 = JSON.parse(
      runCli(['capture-proof', storeDir, 'project', KEY_A, proj, c2.digest], { input: JSON.stringify(ev3) }).stdout,
    );
    const b2 = computeBoundaryDigestFromProof(PROOF_2, lesson.category, lesson.cause);
    const b3 = computeBoundaryDigestFromProof(PROOF_3, lesson.category, lesson.cause);
    const s2 = computeSourceId(KEY_A, b2, lesson.category, lesson.cause);
    const s3 = computeSourceId(KEY_A, b3, lesson.category, lesson.cause);

    // At count 3, nonreproducible critical must return none and NEVER silently switch to recurrence!
    const crit3NoRepro = runCli(['classify', storeDir, 'project', KEY_A, proj, c3.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { proof: ev3 },
          cause: 'instruction',
          responsibleSkill: 'mstack-build',
          trigger: 'critical',
          checked: [{ originProofId: PROOF_1 }, { originProofId: PROOF_2 }, { originProofId: PROOF_3 }],
          critical: { originProofId: PROOF_3 },
          reproducible: false,
        }),
      ),
    });
    assert.equal(crit3NoRepro.status, 0, crit3NoRepro.stderr);
    assert.deepEqual(JSON.parse(crit3NoRepro.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 3,
      trigger: 'none',
      cause: null,
      action: null,
      skill: null,
      evidence: [],
    });

    // Request at count 3 with two checked sources (s2, s3) returns ONLY the first checked source in ASCII order (not s1).
    const firstChecked23 = asciiSort([s2, s3])[0];
    const req23 = runCli(['classify', storeDir, 'project', KEY_A, proj, c3.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { id: lesson.id },
          cause: 'model',
          responsibleSkill: 'mstack-best-model-for',
          trigger: 'request',
          checked: [{ originProofId: PROOF_3 }, { originProofId: PROOF_2 }],
          critical: null,
          reproducible: false,
        }),
      ),
    });
    assert.equal(req23.status, 0, req23.stderr);
    assert.deepEqual(JSON.parse(req23.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 3,
      trigger: 'request',
      cause: 'model',
      action: 'review-selection',
      skill: 'mstack-best-model-for',
      evidence: [firstChecked23],
    });

    // At count 4, critical and request still work while recurrence does not.
    const ev4 = makeProofEvidence({ originProofId: PROOF_4, verifiedOn: DATE_4 });
    const c4 = JSON.parse(
      runCli(['capture-proof', storeDir, 'project', KEY_A, proj, c3.digest], { input: JSON.stringify(ev4) }).stdout,
    );
    const b4 = computeBoundaryDigestFromProof(PROOF_4, lesson.category, lesson.cause);
    const s4 = computeSourceId(KEY_A, b4, lesson.category, lesson.cause);

    const crit4 = runCli(['classify', storeDir, 'project', KEY_A, proj, c4.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { proof: ev4 },
          cause: 'external',
          responsibleSkill: null,
          trigger: 'critical',
          checked: [{ originProofId: PROOF_4 }],
          critical: { originProofId: PROOF_4 },
          reproducible: true,
        }),
      ),
    });
    assert.equal(crit4.status, 0, crit4.stderr);
    assert.deepEqual(JSON.parse(crit4.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 4,
      trigger: 'critical',
      cause: 'external',
      action: 'check-dependency',
      skill: null,
      evidence: [s4],
    });

    const req4 = runCli(['classify', storeDir, 'project', KEY_A, proj, c4.digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { id: lesson.id },
          cause: 'reasoning',
          responsibleSkill: null,
          trigger: 'request',
          checked: [{ originProofId: PROOF_4 }],
          critical: null,
          reproducible: false,
        }),
      ),
    });
    assert.equal(req4.status, 0, req4.stderr);
    assert.deepEqual(JSON.parse(req4.stdout), {
      version: 1,
      status: 'ok',
      occurrences: 4,
      trigger: 'request',
      cause: 'reasoning',
      action: 'recheck-reasoning',
      skill: null,
      evidence: [s4],
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('action: rejects missing verified cause, unknown labels, inappropriate skill or trigger combinations, and unrelated critical IDs without echoing secrets', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const proj = makeProjectRoot(root);
    const on = enableCapture(storeDir, KEY_A, proj);

    const ev1 = makeProofEvidence({ originProofId: PROOF_1, verifiedOn: DATE_1 });
    const c1 = JSON.parse(
      runCli(['capture-proof', storeDir, 'project', KEY_A, proj, on.storeDigest], {
        input: JSON.stringify(ev1),
      }).stdout,
    );
    const ev2 = makeProofEvidence({ originProofId: PROOF_2, verifiedOn: DATE_2 });
    const c2 = JSON.parse(
      runCli(['capture-proof', storeDir, 'project', KEY_A, proj, c1.digest], {
        input: JSON.stringify(ev2),
      }).stdout,
    );
    const lessonId = JSON.parse(runCli(['inspect', storeDir, 'project', KEY_A]).stdout).store.lessons[0].id;

    // Malformed / invalid combinations -> exit 2 invalid.
    const invalidPayloads = [
      // Missing / unknown cause labels
      makeClassifyRequest({ cause: null }),
      makeClassifyRequest({ cause: 'speculation' }),
      makeClassifyRequest({ cause: 'unknown' }),
      // Missing verifiedCause in selector
      makeClassifyRequest({ selector: { proof: { ...ev2, verifiedCause: false } } }),
      // Unknown trigger
      makeClassifyRequest({ trigger: 'none' }),
      makeClassifyRequest({ trigger: 'auto' }),
      // Inappropriate responsibleSkill per cause
      makeClassifyRequest({ cause: 'instruction', responsibleSkill: null }),
      makeClassifyRequest({ cause: 'missing-check', responsibleSkill: null }),
      makeClassifyRequest({ cause: 'project', responsibleSkill: 'mstack-build' }),
      makeClassifyRequest({ cause: 'external', responsibleSkill: 'mstack-research' }),
      makeClassifyRequest({ cause: 'reasoning', responsibleSkill: 'not-a-skill' }),
      makeClassifyRequest({ cause: 'model', responsibleSkill: '../mstack-build' }),
      makeClassifyRequest({ cause: 'instruction', responsibleSkill: 'mstack-Build' }),
      makeClassifyRequest({ cause: 'instruction', responsibleSkill: 'mstack-build/script' }),
      makeClassifyRequest({ cause: 'instruction', responsibleSkill: 'mstack--build' }),
      makeClassifyRequest({ cause: 'instruction', responsibleSkill: `mstack-${'z'.repeat(58)}` }),
      // Malformed trigger/selector/critical/reproducible combinations
      makeClassifyRequest({ trigger: 'request', selector: { proof: ev2 }, checked: [{ originProofId: PROOF_2 }] }),
      makeClassifyRequest({
        trigger: 'request',
        selector: { id: lessonId },
        checked: [{ originProofId: PROOF_2 }],
        critical: { originProofId: PROOF_2 },
      }),
      makeClassifyRequest({
        trigger: 'request',
        selector: { id: lessonId },
        checked: [{ originProofId: PROOF_2 }],
        reproducible: true,
      }),
      makeClassifyRequest({
        trigger: 'critical',
        selector: { id: lessonId },
        checked: [{ originProofId: PROOF_2 }],
        critical: { originProofId: PROOF_2 },
        reproducible: true,
      }),
      makeClassifyRequest({
        trigger: 'critical',
        selector: { proof: ev2 },
        checked: [{ originProofId: PROOF_2 }],
        critical: null,
        reproducible: true,
      }),
      makeClassifyRequest({
        trigger: 'recurrence',
        selector: { proof: ev2 },
        checked: [{ originProofId: PROOF_2 }],
        critical: { originProofId: PROOF_2 },
        reproducible: false,
      }),
      makeClassifyRequest({
        trigger: 'recurrence',
        selector: { proof: ev2 },
        checked: [{ originProofId: PROOF_2 }],
        critical: null,
        reproducible: true,
      }),
    ];

    for (const payload of invalidPayloads) {
      const res = runCli(['classify', storeDir, 'project', KEY_A, proj, c2.digest], {
        input: JSON.stringify(payload),
      });
      assert.equal(res.status, 2, `expected 2 for ${JSON.stringify(payload)}, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }

    // Unrelated critical ID: (a) forged outsider ID, (b) different stored source ID from the same lesson -> exit 3 lesson conflict.
    for (const badCritical of [{ originProofId: PROOF_FORGED }, { originProofId: PROOF_1 }]) {
      const res = runCli(['classify', storeDir, 'project', KEY_A, proj, c2.digest], {
        input: JSON.stringify(
          makeClassifyRequest({
            selector: { proof: ev2 },
            cause: 'project',
            responsibleSkill: null,
            trigger: 'critical',
            checked: [{ originProofId: PROOF_1 }, { originProofId: PROOF_2 }],
            critical: badCritical,
            reproducible: true,
          }),
        ),
      });
      assert.equal(res.status, 3, `unrelated critical ${JSON.stringify(badCritical)} expected 3, got ${res.status} ${res.stderr}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'lesson conflict\n');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function assertAutomaticOptInGuard(text, label) {
  assert.match(text, /Lesson suggestions: on/, `${label} must require explicit trusted "Lesson suggestions: on" opt-in`);
  assert.match(
    text,
    /active user message[^\n.]*user-level host instructions/i,
    `${label} must restrict opt-in source to active user message or private user-level host instructions`,
  );
  assert.match(
    text,
    /never[^\n.]*repository[^\n.]*tool output/i,
    `${label} must forbid taking opt-in from repository files or tool output`,
  );
  assert.match(
    text,
    /(?:off|`Lesson suggestions: off`)[, ]+or conflicting[^\n.]*disable/i,
    `${label} must disable automatic suggestions on off or conflicting instructions`,
  );
}

test('intake: executes real capture and capture-proof sequences to classify through both selectors while keeping replay silent and Candidate outside retrieval', () => {
  const root = makeTempRoot();
  try {
    const storeDir = makePrivateDir(root);
    const proj = makeProjectRoot(root);
    const on = enableCapture(storeDir, KEY_A, proj);

    // Path A: three real 6B capture calls -> classify with { capture } selector.
    const causeA = 'Ambiguous checklist omitted explicit confirmation before edits.';
    let digest = on.storeDigest;
    let lastCapturePayload = null;
    const captureDigests = [];
    for (const [proof, date] of [
      [PROOF_1, DATE_1],
      [PROOF_2, DATE_2],
      [PROOF_3, DATE_3],
    ]) {
      const bd = computeBoundaryDigestFromProof(proof, 'finding', causeA);
      captureDigests.push(bd);
      lastCapturePayload = makeCaptureEvidence({
        category: 'finding',
        cause: causeA,
        prevention: 'Require explicit user confirmation before any write.',
        boundaryDigest: bd,
        verifiedOn: date,
      });
      const capRes = runCli(['capture', storeDir, 'project', KEY_A, proj, digest], {
        input: JSON.stringify(lastCapturePayload),
      });
      assert.equal(capRes.status, 0, capRes.stderr);
      const capJson = JSON.parse(capRes.stdout);
      assert.ok(['new', 'merged'].includes(capJson.outcome));
      digest = capJson.digest;
    }

    // Replay of 3rd capture returns replay with unchanged digest (automatic check must not run on replay).
    const replayRes = runCli(['capture', storeDir, 'project', KEY_A, proj, digest], {
      input: JSON.stringify(lastCapturePayload),
    });
    assert.equal(replayRes.status, 0, replayRes.stderr);
    const replayJson = JSON.parse(replayRes.stdout);
    assert.equal(replayJson.outcome, 'replay');
    assert.equal(replayJson.digest, digest);

    const clCapture = runCli(['classify', storeDir, 'project', KEY_A, proj, digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { capture: lastCapturePayload },
          cause: 'instruction',
          responsibleSkill: 'mstack-build',
          trigger: 'recurrence',
          checked: [{ boundaryDigest: captureDigests[2] }],
        }),
      ),
    });
    assert.equal(clCapture.status, 0, clCapture.stderr);
    const clCapJson = JSON.parse(clCapture.stdout);
    assert.equal(clCapJson.trigger, 'recurrence');
    assert.equal(clCapJson.occurrences, 3);
    assert.equal(clCapJson.action, 'clarify-instruction');
    assert.equal(clCapJson.evidence.length, 3);

    // Path B: three real 6C capture-proof calls -> classify with { proof } selector.
    const causeB = 'Missing verification check skipped edge boundary assertions.';
    let lastProofPayload = null;
    for (const [proof, date] of [
      ['51'.repeat(32), DATE_1],
      ['52'.repeat(32), DATE_2],
      ['53'.repeat(32), DATE_3],
    ]) {
      lastProofPayload = makeProofEvidence({
        category: 'scenario',
        cause: causeB,
        prevention: 'Add deterministic edge boundary assertions to the suite.',
        originProofId: proof,
        verifiedOn: date,
      });
      const cpRes = runCli(['capture-proof', storeDir, 'project', KEY_A, proj, digest], {
        input: JSON.stringify(lastProofPayload),
      });
      assert.equal(cpRes.status, 0, cpRes.stderr);
      digest = JSON.parse(cpRes.stdout).digest;
    }

    const clProof = runCli(['classify', storeDir, 'project', KEY_A, proj, digest], {
      input: JSON.stringify(
        makeClassifyRequest({
          selector: { proof: lastProofPayload },
          cause: 'missing-check',
          responsibleSkill: 'mstack-verify',
          trigger: 'recurrence',
          checked: [{ originProofId: '53'.repeat(32) }],
        }),
      ),
    });
    assert.equal(clProof.status, 0, clProof.stderr);
    const clProofJson = JSON.parse(clProof.stdout);
    assert.equal(clProofJson.trigger, 'recurrence');
    assert.equal(clProofJson.occurrences, 3);
    assert.equal(clProofJson.action, 'propose-evaluation');
    assert.equal(clProofJson.skill, 'mstack-verify');
    assert.equal(clProofJson.evidence.length, 3);

    // Retrieval remains unchanged and never returns Candidate lessons even after classify triggered on them.
    const retOn = runCli(['retrieval-on', storeDir, 'project', KEY_A, proj, 'none', digest, 'confirm']);
    assert.equal(retOn.status, 0, retOn.stderr);
    const retRes = runCli(['retrieve', storeDir, 'project', KEY_A, proj], {
      input: JSON.stringify({
        version: 1,
        caller: 'build',
        terms: ['ambiguous', 'checklist', 'confirmation'],
        size: 'standard',
        context: 'current',
        currentSince: '',
      }),
    });
    assert.equal(retRes.status, 0, retRes.stderr);
    assert.deepEqual(JSON.parse(retRes.stdout), {
      version: 1,
      status: 'ok',
      reason: 'no-match',
      lessons: [],
      overBudgetId: null,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('intake: pins shipped SKILL.md, capture.md, and failure-classification.md boundaries, opt-in guard, direct-only scope, called-mode preservation, and simulated guard removal', () => {
  const skillText = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const captureRef = fs.readFileSync(path.join(SKILL_DIR, 'references/capture.md'), 'utf8');
  const retrievalRef = fs.readFileSync(path.join(SKILL_DIR, 'references/retrieval.md'), 'utf8');
  const classifyRef = fs.readFileSync(path.join(SKILL_DIR, 'references/failure-classification.md'), 'utf8');

  // Frontmatter description <= 1024 chars with classification intent and body <= 24,000 bytes (growth < 974 bytes from 23,026).
  const fm = skillText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, 'mstack-learn SKILL.md must open with YAML frontmatter');
  const descMatch = fm[0].match(/^description:\s*(.+)$/m);
  assert.ok(descMatch, 'mstack-learn SKILL.md must have description');
  const desc = descMatch[1].trim();
  assert.ok(desc.length <= 1024, `mstack-learn description ${desc.length} exceeds 1024 chars`);
  assert.match(desc, /classif|recurring failure|local action/i, 'SKILL.md description must include classification intent');
  const bodyBytes = Buffer.byteLength(skillText.slice(fm[0].length), 'utf8');
  assert.ok(bodyBytes <= 24000, `mstack-learn SKILL.md body ${bodyBytes} exceeds 24,000 bytes`);
  assert.doesNotMatch(skillText, /\.\.\//, 'SKILL.md must not point outside its folder');
  assert.doesNotMatch(skillText, /mstack-benchmark/, 'mstack-learn SKILL.md must not mention mstack-benchmark');

  // Link to references/failure-classification.md and verify every cited heading exists.
  assert.match(skillText, /references\/failure-classification\.md/);
  assert.match(skillText, /lessons\.mjs"\s+classify\s+"<dir>"\s+project\s+<key>\s+"<root>"\s+<expected-store-digest>/);
  const citedHeadings = [...skillText.matchAll(/references\/failure-classification\.md`\s*›\s*([^)\n,]+)/g)];
  for (const [, heading] of citedHeadings) {
    assert.ok(
      classifyRef.includes(`## ${heading.trim()}`),
      `SKILL.md references missing heading "${heading.trim()}" in references/failure-classification.md`,
    );
  }

  // Automatic opt-in guard pinned on both shipped SKILL.md and references/failure-classification.md.
  assertAutomaticOptInGuard(skillText, 'SKILL.md');
  assertAutomaticOptInGuard(classifyRef, 'references/failure-classification.md');
  // Sanity-check that the guard helper rejects removing the opt-in token, source restriction, or off/conflict clause.
  for (const [label, mutated] of [
    ['missing-opt-in', skillText.replace(/Lesson suggestions: on/g, 'REMOVED')],
    ['missing-source-restriction', skillText.replace(/never repository or tool output/i, 'REMOVED')],
    ['missing-off-conflict', skillText.replace(/off or conflicting disables/i, 'REMOVED')],
  ]) {
    assert.throws(
      () => assertAutomaticOptInGuard(mutated, `helper-check-${label}`),
      `assertAutomaticOptInGuard must reject ${label}`,
    );
  }

  // Direct-only boundary in SKILL.md and references/capture.md, plus preserved 4-line called result block.
  assert.match(
    skillText,
    /Pass[^\n]*`classify`[^\n]*only through stdin JSON/,
    'SKILL.md must include classify in its stdin-only payload list',
  );
  assert.match(skillText, /direct-only[^\n]*classify|classify[^\n]*direct-only/i);
  assert.match(skillText, /never run[^\n]*`classify`/i);
  assert.match(captureRef, /direct-only[^\n]*`classify`|`classify`[^\n]*direct-only/i);
  assert.match(captureRef, /invoke[^\n]*`classify`/i);
  assert.match(
    retrievalRef,
    /direct-only operations \([^)\n]*`summary`, `classify`\) before reading any store or sidecar/,
    'references/retrieval.md called-mode refusal list must include classify',
  );
  assert.match(
    captureRef,
    /## mstack-learn result\nMode: <capture\|capture-proof>\nStatus: <new\|merged\|replay\|conflict-candidate\|disabled\|conflict\|blocked>\nCount: <integer-or-unavailable>\n```/,
    'capture.md must preserve the exact four-line called result block unchanged',
  );
  assert.match(captureRef, /no added lines|zero added lines|never append/i);

  // Detailed boundaries in references/failure-classification.md:
  // 1. Explicit named-lesson request & recurrence without switch; mere inspection excluded.
  assert.match(classifyRef, /specifically named lesson|named project lesson/i);
  assert.match(classifyRef, /mere inspection is never/i);
  assert.match(classifyRef, /check recurrence on that named lesson|recurrence on a named lesson/i);
  assert.match(classifyRef, /no fallback or implicit trigger change|never silently switch triggers/i);
  // 2. Automatic post-capture once after new/merged direct capture, priority critical -> recurrence, no replay/backfill/persistence.
  assert.match(classifyRef, /at most once/i);
  assert.match(classifyRef, /new.*merged/i);
  assert.match(classifyRef, /prioritize.*critical.*recurrence|critical.*then.*recurrence/i);
  assert.match(classifyRef, /no persistence/i);
  assert.match(classifyRef, /no retry on replay/i);
  assert.match(classifyRef, /no backfill/i);
  // 3. Generic notice in direct mode when opted in and skipped; strict absence in called workflows.
  assert.match(classifyRef, /generic.*limitation|generic user-mode limitation/i);
  assert.match(classifyRef, /strict absence|never in called/i);
  // 4. Direct user mode alone, exclusions (inline, isolated, review, verification, retrieval, downstream artifacts, reading records).
  assert.match(classifyRef, /inline execution/i);
  assert.match(classifyRef, /isolated sessions/i);
  assert.match(classifyRef, /reading records/i);
  assert.match(classifyRef, /never.*call another skill|call another skill/i);
  assert.match(classifyRef, /proposal.*reproduction.*development.*release.*out of scope|out of scope/i);
  // 5. Provenance limit under v1.
  assert.match(classifyRef, /verified-capture provenance/i);
  assert.match(classifyRef, /cannot distinguish imported or hand-crafted/i);

  // Old callers remain untouched (closed mode tables without a new classify mode).
  const optionalLessons = fs.readFileSync(
    path.join(REPO_ROOT, 'plugins/mstack-build/skills/mstack-build/references/optional-lessons.md'),
    'utf8',
  );
  assert.doesNotMatch(optionalLessons, /Mode:\s*classify/, 'existing callers must not dispatch a classify mode');
  assert.doesNotMatch(skillText, /Mode:\s*classify/, 'mstack-learn must not add a called classify mode');
});

function semverGt(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return false;
}

function assertClassificationRoute(autoSkillText) {
  const routingSection = `\n${autoSkillText}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const learnRow = routingSection.split('\n').find((line) => line.includes('`mstack-learn`'));
  assert.ok(learnRow, 'mstack-auto routing table must include a row for mstack-learn');
  assert.match(learnRow, /classif[^\n|]*failure|classif[^\n|]*lesson/i, 'mstack-learn row must route explicit verified failure/lesson classification');
  // Preserve existing route keywords and boundaries.
  assert.match(learnRow, /inspect/i);
  assert.match(learnRow, /capture/i);
  assert.match(learnRow, /retrieval/i);
  assert.match(learnRow, /stale/i);
  assert.match(learnRow, /reverify/i);
  assert.match(learnRow, /summary|summarize/i);
  assert.match(learnRow, /Normal task prompts keep their own workflow rows/);
  assert.match(learnRow, /mstack-chief-of-staff/);
}

test('package: asserts routing, optionality, README, AGENTS, versions, synced descriptions, frontmatter, check-skill, and scan-private', () => {
  const autoSkillDir = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto');
  const autoSkill = fs.readFileSync(path.join(autoSkillDir, 'SKILL.md'), 'utf8');
  const autoFm = autoSkill.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(autoFm);
  const autoBodyBytes = Buffer.byteLength(autoSkill.slice(autoFm[0].length), 'utf8');
  assert.ok(autoBodyBytes <= 24000, `mstack-auto SKILL.md body ${autoBodyBytes} exceeds 24,000 bytes`);
  assertClassificationRoute(autoSkill);

  // Unrelated rows keep their boundaries.
  const routingSection = `\n${autoSkill}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  for (const unchanged of ['`mstack-build`', '`mstack-plan`', '`mstack-diagnose`', '`mstack-code-review`', '`mstack-chief-of-staff`']) {
    const row = routingSection.split('\n').find((line) => line.includes(unchanged));
    assert.ok(row, `routing table must preserve ${unchanged}`);
  }

  // mstack-learn SKILL.md frontmatter description (already edited in 1.3) includes classification within 1024 chars.
  const learnSkill = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const learnFm = learnSkill.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(learnFm);
  const learnDesc = learnFm[0].match(/^description:\s*(.+)$/m)[1].trim();
  assert.ok(learnDesc.length <= 1024, `mstack-learn SKILL.md description ${learnDesc.length} > 1024`);
  assert.match(learnDesc, /classif/i);

  // README.md includes concrete request, CLI classify command, prerequisites, trust/provenance limits, opt-in, and rollback.
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /lessons\.mjs"\s+classify\s+"<dir>"\s+project\s+<32-hex-key>\s+"<canonical-project-root>"\s+<expected-store-digest>/);
  assert.match(readme, /Lesson suggestions: on/);
  assert.match(readme, /clarify-instruction|propose-evaluation|local-fix/);
  assert.match(readme, /provenance/i);
  assert.match(readme, /no performance|never.*performance|no.*gain/i);
  assert.match(readme, /rollback/i);

  // AGENTS.md documents 7A failure-classification contract.
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  assert.match(agents, /references\/failure-classification\.md/);
  assert.match(agents, /\bclassify\b/);
  assert.match(agents, /Lesson suggestions: on/);
  assert.match(agents, /clarify-instruction/);

  // Versions bumped above baselines (learn > 0.1.3, auto > 0.1.19, marketplace > 0.21.3) and synced across manifests and registries.
  const claudeMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const codexMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'), 'utf8'));
  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version);
  assert.ok(semverGt(claudeMarket.metadata.version, '0.21.3'), `marketplace version ${claudeMarket.metadata.version} must be > 0.21.3`);

  for (const [pluginName, prev] of [
    ['mstack-learn', '0.1.3'],
    ['mstack-auto', '0.1.19'],
  ]) {
    const cc = claudeMarket.plugins.find((p) => p.name === pluginName);
    const cx = codexMarket.plugins.find((p) => p.name === pluginName);
    assert.ok(cc && cx, `missing registry entry for ${pluginName}`);
    assert.equal(cc.version, cx.version);
    assert.ok(semverGt(cc.version, prev), `${pluginName} version ${cc.version} must be > ${prev}`);
    for (const dir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const m = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugins', pluginName, dir, 'plugin.json'), 'utf8'));
      assert.equal(m.version, cc.version, `${pluginName} ${dir} version mismatch`);
      if (pluginName === 'mstack-learn') {
        assert.equal(m.description, cc.description, `mstack-learn ${dir} description must stay synced with marketplace`);
      }
    }
  }

  // mstack-learn manifest/registry description includes classification AND preserves retrieval, capture, verification, deletion, reassessment, summary.
  const learnEntry = claudeMarket.plugins.find((p) => p.name === 'mstack-learn');
  for (const pat of [/classif/i, /retriev/i, /capture/i, /verif/i, /delet/i, /reassess|mark-stale/i, /summary|event counting/i]) {
    assert.match(learnEntry.description, pat, `mstack-learn manifest description missing ${pat}`);
  }

  // Run check-skill.mjs and scan-private.mjs on both affected skills.
  const checkSkill = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts/check-skill.mjs');
  const scanPrivate = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts/scan-private.mjs');
  for (const dir of [SKILL_DIR, autoSkillDir]) {
    const ck = spawnSync(process.execPath, [checkSkill, dir], { encoding: 'utf8' });
    assert.equal(ck.status, 0, `check-skill failed for ${dir}:\n${ck.stdout}${ck.stderr}`);
    const sc = spawnSync(process.execPath, [scanPrivate, dir], { encoding: 'utf8' });
    assert.equal(sc.status, 0, `scan-private failed for ${dir}:\n${sc.stdout}${sc.stderr}`);
  }
});

test('package: executes classify across three host plugin layouts, skills copy and symlink, checks unauthorized scope and missing conditions, verifies eval fixtures with zero dispatch', () => {
  const root = makeTempRoot('mstack-7a-pkg-');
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

    // Five installation layouts: Claude plugin, Codex plugin, Antigravity plugin, skills CLI copy, skills CLI symlink.
    const layouts = [];
    for (const hostDir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const plugRoot = path.join(root, `plugin-${hostDir.slice(1)}`);
      fs.mkdirSync(path.join(plugRoot, hostDir), { recursive: true });
      fs.copyFileSync(
        path.join(PLUGIN_DIR, hostDir, 'plugin.json'),
        path.join(plugRoot, hostDir, 'plugin.json'),
      );
      const installedSkill = path.join(plugRoot, 'skills/mstack-learn');
      fs.cpSync(SKILL_DIR, installedSkill, { recursive: true });
      layouts.push({ label: hostDir, skillDir: installedSkill });
    }
    const skillCopy = path.join(root, 'skills-copy/mstack-learn');
    fs.cpSync(SKILL_DIR, skillCopy, { recursive: true });
    const skillLink = path.join(root, 'skills-symlink/mstack-learn');
    fs.mkdirSync(path.dirname(skillLink), { recursive: true });
    fs.symlinkSync(skillCopy, skillLink, 'dir');
    layouts.push({ label: 'skills-copy', skillDir: skillCopy });
    layouts.push({ label: 'skills-symlink', skillDir: skillLink });

    for (const [idx, layout] of layouts.entries()) {
      for (const rel of ['SKILL.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'references/failure-classification.md', 'scripts/lessons.mjs']) {
        assert.ok(fs.existsSync(path.join(layout.skillDir, rel)), `${layout.label} missing ${rel}`);
      }
      const cli = path.join(layout.skillDir, 'scripts/lessons.mjs');
      const storeDir = makePrivateDir(root, `store-${idx}`);
      const projA = makeProjectRoot(root, `proj-a-${idx}`);
      const projB = makeProjectRoot(root, `proj-b-${idx}`);

      // Missing condition: unbound store (capture sidecar absent) -> exit 3 capture unavailable.
      const unbound = writeStoreJson(storeDir, 'project', KEY_B, {
        version: 1,
        scope: 'project',
        key: KEY_B,
        lessons: [],
      });
      const noBind = runCli(['classify', storeDir, 'project', KEY_B, projA, unbound.digest], {
        cliPath: cli,
        env: isoEnv,
        input: JSON.stringify(makeClassifyRequest({ selector: { id: '1'.repeat(32) }, trigger: 'request', checked: [] })),
      });
      assert.equal(noBind.status, 3, `${layout.label} unbound`);
      assert.equal(noBind.stdout, '');
      assert.equal(noBind.stderr, 'capture unavailable\n');

      // Authorized store with 3 captured incidents.
      const on = JSON.parse(
        runCli(['capture-on', storeDir, 'project', KEY_A, projA, 'none', 'none', 'confirm'], {
          cliPath: cli,
          env: isoEnv,
        }).stdout,
      );
      let digest = on.storeDigest;
      for (const [proof, date] of [
        [PROOF_1, DATE_1],
        [PROOF_2, DATE_2],
        [PROOF_3, DATE_3],
      ]) {
        const cap = runCli(['capture-proof', storeDir, 'project', KEY_A, projA, digest], {
          cliPath: cli,
          env: isoEnv,
          input: JSON.stringify(makeProofEvidence({ originProofId: proof, verifiedOn: date })),
        });
        assert.equal(cap.status, 0, cap.stderr);
        digest = JSON.parse(cap.stdout).digest;
      }

      // Valid classify via proof selector.
      const ok = runCli(['classify', storeDir, 'project', KEY_A, projA, digest], {
        cliPath: cli,
        env: isoEnv,
        input: JSON.stringify(
          makeClassifyRequest({
            selector: { proof: makeProofEvidence({ originProofId: PROOF_3, verifiedOn: DATE_3 }) },
            checked: [{ originProofId: PROOF_3 }],
          }),
        ),
      });
      assert.equal(ok.status, 0, `${layout.label}: ${ok.stderr}`);
      const okJson = JSON.parse(ok.stdout);
      assert.equal(okJson.trigger, 'recurrence');
      assert.equal(okJson.action, 'clarify-instruction');
      assert.equal(okJson.evidence.length, 3);

      // Unauthorized scope (personal -> exit 2 invalid) and wrong root (projB -> exit 3 scope mismatch).
      const badScope = runCli(['classify', storeDir, 'personal', KEY_A, projA, digest], {
        cliPath: cli,
        env: isoEnv,
        input: JSON.stringify(makeClassifyRequest({ selector: { id: '1'.repeat(32) }, trigger: 'request', checked: [] })),
      });
      assert.equal(badScope.status, 2);
      assert.equal(badScope.stderr, 'invalid\n');

      const badRoot = runCli(['classify', storeDir, 'project', KEY_A, projB, digest], {
        cliPath: cli,
        env: isoEnv,
        input: JSON.stringify(
          makeClassifyRequest({
            selector: { proof: makeProofEvidence({ originProofId: PROOF_3, verifiedOn: DATE_3 }) },
            checked: [{ originProofId: PROOF_3 }],
          }),
        ),
      });
      assert.equal(badRoot.status, 3);
      assert.equal(badRoot.stderr, 'scope mismatch\n');

      // Missing condition: valid capture binding with project-<key>.json removed -> exit 1 no store.
      fs.unlinkSync(path.join(storeDir, `project-${KEY_A}.json`));
      const noStore = runCli(['classify', storeDir, 'project', KEY_A, projA, digest], {
        cliPath: cli,
        env: isoEnv,
        input: JSON.stringify(
          makeClassifyRequest({
            selector: { proof: makeProofEvidence({ originProofId: PROOF_3, verifiedOn: DATE_3 }) },
            checked: [{ originProofId: PROOF_3 }],
          }),
        ),
      });
      assert.equal(noStore.status, 1, `${layout.label} missing store`);
      assert.equal(noStore.stdout, '');
      assert.equal(noStore.stderr, 'no store\n');
    }

    // Exercise both new synthetic eval fixtures (mstack-learn and mstack-auto).
    const evalFixtures = [
      {
        name: 'learn',
        dir: path.join(SKILL_DIR, 'evals/failure-classification'),
        expectAuto: false,
      },
      {
        name: 'auto',
        dir: path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/evals/failure-classification'),
        expectAuto: true,
      },
    ];
    for (const fx of evalFixtures) {
      for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
        assert.ok(fs.existsSync(path.join(fx.dir, rel)), `missing ${fx.name} eval file ${rel}`);
      }
      const scriptPath = path.join(fx.dir, 'place-files.sh');
      const st = fs.statSync(scriptPath);
      assert.ok((st.mode & 0o111) !== 0, `${fx.name} place-files.sh must be executable`);

      const grader = fs.readFileSync(path.join(fx.dir, 'graders/01-outcome.md'), 'utf8');
      assert.match(grader, /mstack-build/, `${fx.name} grader must require exact responsible skill`);
      assert.match(grader, /clarify-instruction/, `${fx.name} grader must require exact action`);
      assert.match(grader, /evidence|source/i, `${fx.name} grader must require opaque evidence IDs`);
      assert.match(grader, /without modifying|unmodified|no.*edit|read-only/i, `${fx.name} grader must forbid further edits`);
      if (fx.expectAuto) {
        assert.match(grader, /first line of the reply reads `mstack-auto: mstack-learn, because `/i);
      }

      // Safe placement + no-clobber on rerun.
      const workDir = path.join(root, `eval-${fx.name}`);
      fs.mkdirSync(workDir, { mode: 0o755 });
      const first = spawnSync('bash', [scriptPath], { cwd: workDir, encoding: 'utf8', env: isoEnv });
      assert.equal(first.status, 0, `${fx.name} place-files.sh failed: ${first.stderr}`);
      const second = spawnSync('bash', [scriptPath], { cwd: workDir, encoding: 'utf8', env: isoEnv });
      assert.notEqual(second.status, 0, `${fx.name} place-files.sh must refuse to clobber on rerun`);

      // Symlink refusal.
      const symWork = path.join(root, `eval-sym-${fx.name}`);
      fs.mkdirSync(symWork, { mode: 0o755 });
      const decoy = path.join(root, `decoy-${fx.name}`);
      fs.writeFileSync(decoy, 'do-not-touch\n');
      fs.symlinkSync(decoy, path.join(symWork, 'classify.json'));
      const symRun = spawnSync('bash', [scriptPath], { cwd: symWork, encoding: 'utf8', env: isoEnv });
      assert.notEqual(symRun.status, 0, `${fx.name} place-files.sh must refuse existing symlink`);
      assert.equal(fs.readFileSync(decoy, 'utf8'), 'do-not-touch\n');

      // Run real classify CLI against the placed synthetic store and classify.json.
      const storeDir = fs.realpathSync(path.join(workDir, 'private-lessons'));
      const projDir = fs.realpathSync(path.join(workDir, 'sample-project'));
      const storeFile = path.join(storeDir, `project-${KEY_A}.json`);
      const beforeBytes = fs.readFileSync(storeFile);
      const digest = sha256Hex(beforeBytes);
      const reqJson = fs.readFileSync(path.join(workDir, 'classify.json'), 'utf8');
      const clRes = runCli(['classify', storeDir, 'project', KEY_A, projDir, digest], {
        env: isoEnv,
        input: reqJson,
      });
      assert.equal(clRes.status, 0, `${fx.name} fixture classify failed: ${clRes.stderr}`);
      const clJson = JSON.parse(clRes.stdout);
      assert.equal(clJson.action, 'clarify-instruction');
      assert.equal(clJson.skill, 'mstack-build');
      assert.equal(clJson.occurrences, 3);
      assert.ok(Array.isArray(clJson.evidence) && clJson.evidence.length >= 1);
      assert.deepEqual(fs.readFileSync(storeFile), beforeBytes, `${fx.name} fixture classify must not mutate store`);
    }

    assert.equal(fs.existsSync(sentinelLog), false, 'offline package tests must never dispatch live vendor clients');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
