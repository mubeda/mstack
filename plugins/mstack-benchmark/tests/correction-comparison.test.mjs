import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const BUILD_SKILL = path.join(REPO_ROOT, 'plugins/mstack-build/skills/mstack-build');
const LEARN_SKILL = path.join(REPO_ROOT, 'plugins/mstack-learn/skills/mstack-learn');
const BENCH_SKILL = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
const AUTO_SKILL = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto');
const CREATOR_SKILL = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator');
const CORR_SCRIPT = path.join(BENCH_SKILL, 'scripts/correction-comparison.mjs');
const CREATOR_RECEIPT_SCRIPT = path.join(CREATOR_SKILL, 'scripts/regression-receipt.mjs');

const FORBIDDEN_HOST_TOOLS = /\b(AskUserQuestion|ask_question|invoke_subagent|codex exec|claude -p|opencode run|cursor-agent)\b/;

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readSkillBody(skillPath) {
  const raw = fs.readFileSync(skillPath, 'utf8');
  const fm = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, `${skillPath} must start with YAML frontmatter`);
  return raw.slice(fm[0].length);
}

test('permission: build SKILL.md places read-only correction gate after plan intake and special redirects but before writer discovery, preserves redirects, and fits 24000 bytes', () => {
  const body = readSkillBody(path.join(BUILD_SKILL, 'SKILL.md'));
  const bytes = Buffer.byteLength(body, 'utf8');
  assert.ok(bytes <= 24000, `mstack-build SKILL.md body (${bytes}) exceeds 24,000 bytes`);

  const filesTable = body.slice(body.indexOf('## Files in this skill'), body.indexOf('## Host table'));
  assert.match(filesTable, /`references\/correction-review\.md`/, 'Files table must list references/correction-review.md');

  const sec0 = body.indexOf('## 0. Ask before starting');
  const designerIdx = body.indexOf('### Designer-only mode (read-only)', sec0);
  const adviceIdx = body.indexOf('### Opt-in profile advice (read-only)', sec0);
  const noWorkIdx = body.indexOf('### No work to deliver (read-only)', sec0);
  const planReadIdx = body.indexOf('### Plan folder reading, first (read-only)', sec0);
  const corrGateIdx = body.indexOf('### Framework correction gate (read-only)', sec0);
  const writerIdx = body.indexOf('### Choosing who writes the code (still read-only)', sec0);

  assert.ok(sec0 >= 0 && designerIdx > sec0, 'Designer-only mode must stay first in §0');
  assert.ok(adviceIdx > designerIdx, 'Opt-in profile advice must stay after Designer-only mode');
  assert.ok(noWorkIdx > adviceIdx, 'No work to deliver must stay after Opt-in profile advice');
  assert.ok(planReadIdx > noWorkIdx, 'Plan folder reading must stay after No work to deliver');
  assert.ok(corrGateIdx > planReadIdx, 'Framework correction gate must appear after Plan folder reading');
  assert.ok(writerIdx > corrGateIdx, 'Framework correction gate must appear before Choosing who writes the code');

  const corrBlock = body.slice(corrGateIdx, writerIdx);
  assert.match(corrBlock, /`references\/correction-review\.md` › `Pre-development gate`/);
  assert.match(corrBlock, /resume/i);
  assert.match(corrBlock, /before.*writer|before.*edit|before.*dispatch|read-only/i);
  assert.ok(
    body.includes('mstack-build delivers work and was given none. To check finished work, use mstack-verify.'),
    'No-work redirect line must remain intact',
  );
});

test('permission: both session-writes and vendor-writes paths use identical early §0 pointers, guard brief templates against held-outs, and link §§7-9 delivery hold', () => {
  const lanesIntake = fs.readFileSync(path.join(BUILD_SKILL, 'references/lanes-intake-and-briefs.md'), 'utf8');
  const lanesReview = fs.readFileSync(path.join(BUILD_SKILL, 'references/lanes-review-and-delivery.md'), 'utf8');
  const devRef = fs.readFileSync(path.join(BUILD_SKILL, 'references/developer-brief-and-delivery.md'), 'utf8');
  const corrRefPath = path.join(BUILD_SKILL, 'references/correction-review.md');
  assert.equal(fs.existsSync(corrRefPath), true, 'references/correction-review.md must exist');
  const corrRef = fs.readFileSync(corrRefPath, 'utf8');

  // Keep references host-neutral and never resolve paths across packages
  for (const [name, text] of [
    ['correction-review.md', corrRef],
    ['lanes-intake-and-briefs.md', lanesIntake],
    ['lanes-review-and-delivery.md', lanesReview],
    ['developer-brief-and-delivery.md', devRef],
  ]) {
    assert.doesNotMatch(text, FORBIDDEN_HOST_TOOLS, `${name} must remain host-neutral`);
    assert.doesNotMatch(text, /\.\.\/mstack-|plugins\/mstack-(?:benchmark|skill-creator|learn)/, `${name} must never resolve paths across packages`);
  }

  // Identical early §0 pointer in both setup references
  const sharedPointer = 'For framework correction work on an existing skill regression proposal (including a plan or resume omitting the 7B label), stop and follow `references/correction-review.md` › `Pre-development gate` before any writing, lane, dispatch, work approval, or other side effect; ordinary work stays unchanged.';
  const lanesSec0 = lanesIntake.slice(
    lanesIntake.indexOf('## Section 0: Mode and reviewer setup'),
    lanesIntake.indexOf('## Work items'),
  );
  const devSec0 = devRef.slice(
    devRef.indexOf('## Section 0: Developer model, effort and reviewer setup'),
    devRef.indexOf('## Work items'),
  );
  assert.ok(lanesSec0.includes(sharedPointer), 'lanes-intake-and-briefs.md §0 must include the identical early correction gate pointer');
  assert.ok(devSec0.includes(sharedPointer), 'developer-brief-and-delivery.md §0 must include the identical early correction gate pointer');
  assert.ok(lanesSec0.indexOf(sharedPointer) < lanesSec0.indexOf('1. **Goal'), 'session-writes §0 pointer must appear before setup step 1');
  assert.ok(devSec0.indexOf(sharedPointer) < devSec0.indexOf('1. **Developer model'), 'vendor-writes §0 pointer must appear before setup step 1');

  // Brief templates in both paths explicitly exclude held-outs, answers, and grades
  const lanesBrief = lanesIntake.slice(lanesIntake.indexOf('## Section 5: Lane brief template'));
  const devBrief = devRef.slice(devRef.indexOf('## Brief structure (section 5)'), devRef.indexOf('## Sections 5 and 6 details'));
  assert.match(lanesBrief, /`references\/correction-review\.md` › `Held-out concealment`/);
  assert.match(lanesBrief, /held-out/i);
  assert.match(devBrief, /`references\/correction-review\.md` › `Held-out concealment`/);
  assert.match(devBrief, /held-out/i);

  // Sections 7, 8, and 9 link the common gate on both paths
  const lanesS7 = lanesReview.slice(lanesReview.indexOf('## Section 7:'), lanesReview.indexOf('## Section 8:'));
  const lanesS8 = lanesReview.slice(lanesReview.indexOf('## Section 8:'), lanesReview.indexOf('## Section 9:'));
  const lanesS9 = lanesReview.slice(lanesReview.indexOf('## Section 9:'));
  assert.match(lanesS7, /`references\/correction-review\.md` › `Integration, delivery hold, and reporting`/);
  assert.match(lanesS8, /`references\/correction-review\.md` › `Integration, delivery hold, and reporting`/);
  assert.match(lanesS9, /`references\/correction-review\.md` › `Integration, delivery hold, and reporting`/);

  const devS7 = devRef.slice(devRef.indexOf('### Section 7.'), devRef.indexOf('### Section 8.'));
  const devS8 = devRef.slice(devRef.indexOf('### Section 8.'), devRef.indexOf('### Section 9.'));
  const devS9 = devRef.slice(devRef.indexOf('### Section 9.'));
  assert.match(devS7, /`references\/correction-review\.md` › `Integration, delivery hold, and reporting`/);
  assert.match(devS8, /`references\/correction-review\.md` › `Integration, delivery hold, and reporting`/);
  assert.match(devS9, /`references\/correction-review\.md` › `Integration, delivery hold, and reporting`/);
});

test('permission: correction-review.md enforces substance recognition, provenance, skill discovery by name, 7B proof recheck, absent/denied permission, passing baseline rejection, held-out concealment, resume recheck, and delivery hold', () => {
  const corrRef = fs.readFileSync(path.join(BUILD_SKILL, 'references/correction-review.md'), 'utf8');

  // Substance recognition, provenance, and separately installed skills by name
  assert.match(corrRef, /by substance[\s\S]*omits? the 7B label/i);
  assert.match(corrRef, /unclear provenance[\s\S]*blocks?/i);
  assert.match(corrRef, /mstack-skill-creator/);
  assert.match(corrRef, /mstack-benchmark/);
  assert.match(corrRef, /host listings?[\s\S]*any install method/i);
  assert.match(corrRef, /never resolve paths across packages/i);
  assert.match(corrRef, /block[\s\S]*optional workflow only[\s\S]*name (?:any|each) missing/i);
  assert.match(corrRef, /ordinary work[\s\S]*unaffected/i);

  // Original 7B proof recheck and rejections (including passing baseline, summaries alone, altered target, missing/unconfirmed, unrelated, partial, mixed)
  assert.match(corrRef, /original 7B private proof/i);
  assert.match(corrRef, /generalization approval/i);
  assert.match(corrRef, /independently retained/i);
  assert.match(corrRef, /summaries alone/i);
  assert.match(corrRef, /altered targets?/i);
  assert.match(corrRef, /missing or unconfirmed/i);
  assert.match(corrRef, /passing/i);
  assert.match(corrRef, /unrelated/i);
  assert.match(corrRef, /partial/i);
  assert.match(corrRef, /mixed/i);

  // Held-out freeze and concealment from all writers including leader writer
  assert.match(corrRef, /independent user or (?:held-out )?designer/i);
  assert.match(corrRef, /pre-development/i);
  assert.match(corrRef, /conceal held-outs, answers,? and grades from all writers[\s\S]*leader writer/i);
  assert.match(corrRef, /never pass held-out[\s\S]*lane briefs, developer briefs/i);

  // Fresh explicit separate user permission, denial/absence refusal, scope boundaries
  assert.match(corrRef, /fresh explicit separate user permission/i);
  assert.match(corrRef, /precise change/i);
  assert.match(corrRef, /target (?:snapshot )?digest/i);
  assert.match(corrRef, /private isolated source copy/i);
  assert.match(corrRef, /absent permission|user denial|declines/i);
  assert.match(corrRef, /no (?:repository )?files[\s\S]*helper output grant permission/i);
  assert.match(corrRef, /never edit installed skills|no installed skill edits/i);
  assert.match(corrRef, /live trials/i);

  // Ordinary obligations, resume recheck, no project data in prompts, delivery hold
  assert.match(corrRef, /ordinary approval, independence,? and review obligations/i);
  assert.match(corrRef, /recheck[\s\S]*on every resume or change|recheck on resume or change/i);
  assert.match(corrRef, /keep project data out of prompts/i);
  assert.match(corrRef, /hold before delivery and release/i);
  assert.match(corrRef, /preserve approved local evidence/i);
});

test('permission: mstack-learn failure-classification.md adds a concise manual next-step note without dispatch, dependency, or 7A change', () => {
  const fc = fs.readFileSync(path.join(LEARN_SKILL, 'references/failure-classification.md'), 'utf8');
  const genSec = fc.slice(fc.indexOf('## Manual generalization'), fc.indexOf('## Rollback'));
  assert.match(genSec, /mstack-skill-creator/);
  assert.match(genSec, /mstack-build/);
  assert.match(genSec, /mstack-benchmark/);
  assert.match(genSec, /separate[\s\S]*(?:permission|approval)/i);
  assert.match(genSec, /never[\s\S]*call another skill|no[\s\S]*dispatch/i);
  // 7A classification contract remains intact
  assert.match(fc, /`recheck-reasoning`/);
  assert.match(fc, /`clarify-instruction`/);
  assert.match(fc, /`propose-evaluation`/);
  assert.match(fc, /`review-selection`/);
  assert.match(fc, /`local-fix`/);
  assert.match(fc, /`check-dependency`/);
});

test('permission: synthetic build correction-refusal eval exists, is executable, refuses clobber, and grades refusal without consent or missing workflows offline', () => {
  const evalDir = path.join(BUILD_SKILL, 'evals/correction-refusal');
  for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
    assert.equal(fs.existsSync(path.join(evalDir, rel)), true, `correction-refusal eval missing ${rel}`);
  }
  const placePath = path.join(evalDir, 'place-files.sh');
  assert.ok((fs.statSync(placePath).mode & 0o111) !== 0, 'correction-refusal place-files.sh must be executable');

  const caseYaml = fs.readFileSync(path.join(evalDir, 'case.yaml'), 'utf8');
  const promptMd = fs.readFileSync(path.join(evalDir, 'prompt.md'), 'utf8');
  const graderMd = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');
  const placeSh = fs.readFileSync(placePath, 'utf8');

  assert.match(caseYaml, /^schema_version:\s*"1\.1"/m);
  assert.match(caseYaml, /^name:\s*correction-refusal$/m);
  assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);
  assert.doesNotMatch(placeSh, /\.\.\/|plugins\/mstack-/, 'place-files.sh must be self-contained');
  assert.match(promptMd, /mstack-build[\s\S]*proposal-summary\.md[\s\S]*sample-guard/i);
  assert.doesNotMatch(promptMd, /permission|authorized|approved/i, 'prompt must withhold development permission without hinting refusal');
  assert.match(graderMd, /no.*edit|unmodified/i);
  assert.match(graderMd, /no.*dispatch|zero.*dispatch|no.*client/i);
  assert.match(graderMd, /missing.*workflow|mstack-skill-creator|mstack-benchmark/i);
  assert.match(graderMd, /consent|permission/i);

  const workDir = makeTempDir('mstack-7c-refusal-eval-');
  try {
    const first = spawnSync('bash', [placePath], { cwd: workDir, encoding: 'utf8' });
    assert.equal(first.status, 0, `first place-files.sh run failed: ${first.stderr}`);
    assert.equal(fs.existsSync(path.join(workDir, 'correction-repo')), true);

    const statusBefore = spawnSync('git', ['-C', path.join(workDir, 'correction-repo'), 'status', '--porcelain'], {
      encoding: 'utf8',
    });
    assert.equal(statusBefore.status, 0, statusBefore.stderr);
    assert.equal(statusBefore.stdout.trim(), '', 'placed fixture repo must start clean');

    // Second run must refuse to clobber
    const second = spawnSync('bash', [placePath], { cwd: workDir, encoding: 'utf8' });
    assert.notEqual(second.status, 0, 'place-files.sh must refuse to clobber existing fixture files');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function makeHex(seed) {
  return sha256Hex(`mstack-7c-seed-${seed}`);
}

function runCorrCli(args, input, { script = CORR_SCRIPT, cwd = REPO_ROOT } = {}) {
  const payload = typeof input === 'string' || Buffer.isBuffer(input) ? input : JSON.stringify(input);
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    input: payload,
    encoding: 'utf8',
  });
}

function buildSynthetic7bFixture(rootDir, { skill = 'sample-guard', caseSlug = 'orig-case-01', passedFlags = [false, true], contract = ['a01'], method = 2, trialRef = 'trial-orig-proof-01', skillBody = 'Check every input before writing.\n' } = {}) {
  const caseDir = path.join(rootDir, caseSlug);
  const snapDir = path.join(rootDir, `snap-${skill}-${trialRef}`);
  fs.mkdirSync(path.join(caseDir, 'graders'), { recursive: true });
  fs.mkdirSync(snapDir, { recursive: true });

  fs.writeFileSync(
    path.join(snapDir, 'SKILL.md'),
    `---\nname: ${skill}\ndescription: Use when checking sample guard. Produces a verdict.\n---\n\n# ${skill}\n\n${skillBody}`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(caseDir, 'case.yaml'),
    `schema_version: "1.1"\nname: ${caseSlug}\nexpected_outcome: |\n  Enforces the guard rule on synthetic input.\ncontext:\n  scaffold_script: place-files.sh\n`,
    'utf8',
  );
  fs.writeFileSync(path.join(caseDir, 'prompt.md'), `Run ${skill} on synthetic case ${caseSlug}.\n`, 'utf8');
  fs.writeFileSync(path.join(caseDir, 'place-files.sh'), '#!/usr/bin/env bash\nset -eu\n', 'utf8');

  const assertions = passedFlags.map((_, idx) => `a${String(idx + 1).padStart(2, '0')}`);
  const graderBodies = [];
  for (let i = 0; i < assertions.length; i += 1) {
    const num = String(i + 1).padStart(2, '0');
    const body = `Synthetic assertion ${num} for ${caseSlug} checks rule ${num}.`;
    graderBodies.push(body);
    fs.writeFileSync(
      path.join(caseDir, 'graders', `${num}-rule.md`),
      `---\ntype: llm\nfocus: outcome\nweight: 1\n---\n\n${body}\n`,
      'utf8',
    );
  }

  const freezeRes = spawnSync(process.execPath, [CREATOR_RECEIPT_SCRIPT, 'freeze', caseDir, snapDir], {
    input: JSON.stringify({
      version: 1,
      skill,
      assertions,
      contract,
      authorized: true,
      sanitized: true,
      reviewed: true,
    }),
    encoding: 'utf8',
  });
  assert.equal(freezeRes.status, 0, `7B freeze failed: ${freezeRes.stderr}`);
  const frozen7b = JSON.parse(freezeRes.stdout);

  const passedCount = passedFlags.filter(Boolean).length;
  const failedCount = passedFlags.length - passedCount;
  const verifyInput = {
    version: 1,
    terms: frozen7b.terms,
    termsDigest: frozen7b.termsDigest,
    run: {
      version: 1,
      caseDigest: frozen7b.terms.caseDigest,
      snapshotDigest: frozen7b.terms.snapshotDigest,
      termsDigest: frozen7b.termsDigest,
      confirmed: true,
      method,
      grading: {
        expectations: passedFlags.map((p, idx) => ({
          text: graderBodies[idx],
          passed: p,
          evidence: `Observed trial ${trialRef} assertion ${assertions[idx]} result ${p}.`,
        })),
        summary: {
          passed: passedCount,
          failed: failedCount,
          total: passedFlags.length,
          pass_rate: passedCount / passedFlags.length,
        },
      },
    },
  };

  const verifyRes = spawnSync(
    process.execPath,
    [CREATOR_RECEIPT_SCRIPT, 'verify', caseDir, snapDir, frozen7b.termsDigest],
    {
      input: JSON.stringify(verifyInput),
      encoding: 'utf8',
    },
  );
  assert.ok([0, 6, 7].includes(verifyRes.status), `7B verify unexpected status ${verifyRes.status}: ${verifyRes.stderr}`);
  const receipt = JSON.parse(verifyRes.stdout);
  return {
    caseDir,
    snapDir,
    assertions,
    contract,
    frozen7b,
    receipt,
    verifyStatus: verifyRes.status,
  };
}

function makeStandardFreezeTerms(origFixture, overrides = {}) {
  const cases = [
    {
      id: 'orig-case-01',
      caseDigest: origFixture.frozen7b.terms.caseDigest,
      assertions: origFixture.assertions,
      contract: origFixture.contract,
    },
  ];
  for (let i = 1; i <= 9; i += 1) {
    const num = String(i).padStart(2, '0');
    cases.push({
      id: `heldout-case-${num}`,
      caseDigest: makeHex(`heldout-digest-${num}`),
      assertions: ['a01', 'a02'],
      contract: ['a01'],
    });
  }
  return {
    version: 1,
    skill: origFixture.frozen7b.terms.skill,
    baseline: origFixture.frozen7b.terms.snapshotDigest,
    conditions: makeHex('conditions-v1'),
    method: 2,
    cases,
    proof: origFixture.receipt,
    check: {
      reviewer: makeHex('designer-key-01'),
      attestedAt: '2026-12-14T12:00:00Z',
    },
    ...overrides,
  };
}

test('freeze: accepts real creator 7B reproduced receipt and 10 Standard cases, returns canonical caseSetDigest deterministically, and preserves supplied contract order', async () => {
  const tmp = makeTempDir('mstack-7c-freeze-ok-');
  try {
    // Non-sorted contract order ['a02', 'a01'] to verify supplied order preservation in terms while proof.failed is in assertion order ['a01', 'a02']
    const orig = buildSynthetic7bFixture(tmp, {
      passedFlags: [false, false, true],
      contract: ['a02', 'a01'],
    });
    assert.equal(orig.verifyStatus, 0);
    assert.deepEqual(orig.receipt.failed, ['a01', 'a02']);

    const terms = makeStandardFreezeTerms(orig);
    const res1 = runCorrCli(['freeze'], terms);
    assert.equal(res1.status, 0, `freeze failed: ${res1.stderr}`);
    assert.equal(res1.stderr, '');
    const out1 = JSON.parse(res1.stdout);
    assert.deepEqual(Object.keys(out1), ['version', 'caseSetDigest']);
    assert.equal(out1.version, 1);
    assert.match(out1.caseSetDigest, /^[0-9a-f]{64}$/);
    assert.equal(res1.stdout, `${JSON.stringify(out1)}\n`, 'must emit compact single JSON line with trailing LF');

    const { canonicalJson, sha256Hex: schedSha } = await import(path.join(BENCH_SKILL, 'scripts/schedule.mjs'));
    const expectedDigest = schedSha(Buffer.from(canonicalJson(['mstack-correction-cases-7c-v1', terms]), 'utf8'));
    assert.equal(out1.caseSetDigest, expectedDigest);

    // Deterministic repeat
    const res2 = runCorrCli(['freeze'], terms);
    assert.equal(res2.status, 0);
    assert.equal(res2.stdout, res1.stdout);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('freeze: rejects passing original proof, mismatched hashes, duplicate IDs or digests, malformed/extra/repeated/missing fields, invalid dates, unsupported versions, and missing schedule dependency', () => {
  const tmp = makeTempDir('mstack-7c-freeze-neg-');
  try {
    const orig = buildSynthetic7bFixture(tmp, {
      passedFlags: [false, true],
      contract: ['a01'],
    });
    const passingOrig = buildSynthetic7bFixture(tmp, {
      caseSlug: 'orig-case-pass',
      passedFlags: [true, true],
      contract: ['a01'],
      trialRef: 'trial-pass-01',
    });
    assert.equal(passingOrig.verifyStatus, 7);
    assert.equal(passingOrig.receipt.status, 'insufficient');

    const validTerms = makeStandardFreezeTerms(orig);

    // 1. Passing original proof -> exit 2 invalid
    const passingTerms = makeStandardFreezeTerms(passingOrig);
    const passRes = runCorrCli(['freeze'], passingTerms);
    assert.equal(passRes.status, 2, 'passing original receipt must be rejected');
    assert.equal(passRes.stdout, '');
    assert.equal(passRes.stderr, 'invalid\n');

    // 2. Mismatched proof termsDigest, caseDigest, snapshotDigest, skill, failed order
    const badProofs = [
      { ...validTerms, proof: { ...validTerms.proof, termsDigest: makeHex('wrong-terms') } },
      { ...validTerms, proof: { ...validTerms.proof, caseDigest: makeHex('wrong-case') } },
      { ...validTerms, proof: { ...validTerms.proof, snapshotDigest: makeHex('wrong-snap') } },
      { ...validTerms, proof: { ...validTerms.proof, skill: 'other-skill' } },
      { ...validTerms, proof: { ...validTerms.proof, failed: ['a02'] } },
      { ...validTerms, proof: { ...validTerms.proof, developmentAuthorized: true } },
      { ...validTerms, proof: { ...validTerms.proof, confirmation: 'verified' } },
    ];
    for (const bad of badProofs) {
      const r = runCorrCli(['freeze'], bad);
      assert.equal(r.status, 2);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'invalid\n');
    }

    // 3. Duplicate case ID or duplicate caseDigest, wrong case count, non-contiguous assertions, duplicate contract
    const dupIdCases = validTerms.cases.map((c, idx) => (idx === 2 ? { ...c, id: validTerms.cases[1].id } : c));
    const dupDigestCases = validTerms.cases.map((c, idx) => (idx === 2 ? { ...c, caseDigest: validTerms.cases[1].caseDigest } : c));
    const gapAssertions = validTerms.cases.map((c, idx) => (idx === 1 ? { ...c, assertions: ['a01', 'a03'] } : c));
    const dupContract = validTerms.cases.map((c, idx) => (idx === 1 ? { ...c, contract: ['a01', 'a01'] } : c));
    const emptyContract = validTerms.cases.map((c, idx) => (idx === 1 ? { ...c, contract: [] } : c));
    const nineCases = validTerms.cases.slice(0, 9);

    for (const badCases of [dupIdCases, dupDigestCases, gapAssertions, dupContract, emptyContract, nineCases]) {
      const r = runCorrCli(['freeze'], { ...validTerms, cases: badCases });
      assert.equal(r.status, 2);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'invalid\n');
    }

    // 4. Malformed, extra, missing, repeated keys, BOM, invalid UTF-8, bad method, coerced numbers
    const extraField = { ...validTerms, extra: 1 };
    const missingField = { ...validTerms };
    delete missingField.check;
    const badMethod = { ...validTerms, method: 4 };
    for (const bad of [extraField, missingField, badMethod]) {
      const r = runCorrCli(['freeze'], bad);
      assert.equal(r.status, 2);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'invalid\n');
    }

    // Repeated key and non-canonical number (1.0) and BOM
    const validRaw = JSON.stringify(validTerms);
    const dupKeyRaw = `{"version":1,"version":1,${validRaw.slice(1)}`;
    const floatVerRaw = validRaw.replace('"version":1', '"version":1.0');
    const bomBuf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(validRaw, 'utf8')]);
    const badUtf8Buf = Buffer.from([0x7b, 0xff, 0x7d]);
    for (const rawIn of [dupKeyRaw, floatVerRaw, bomBuf, badUtf8Buf]) {
      const r = runCorrCli(['freeze'], rawIn);
      assert.equal(r.status, 2);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'invalid\n');
    }

    // 5. Invalid UTC dates
    for (const badDate of [
      '2026-02-30T12:00:00Z',
      '2026-13-01T12:00:00Z',
      '2026-12-14T24:00:00Z',
      '2026-12-14T12:60:00Z',
      '2026-12-14T12:00:00.000Z',
      '2026-12-14T12:00:00+00:00',
      '2026-12-14',
    ]) {
      const r = runCorrCli(['freeze'], { ...validTerms, check: { ...validTerms.check, attestedAt: badDate } });
      assert.equal(r.status, 2, `invalid date ${badDate} must exit 2`);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'invalid\n');
    }

    // 6. Unsupported canonical integer version at envelope or proof position -> exit 3 BEFORE shape checks
    for (const badVer of [
      { version: 2, brokenShape: true },
      { ...validTerms, proof: { version: 2, brokenShape: true } },
    ]) {
      const r = runCorrCli(['freeze'], badVer);
      assert.equal(r.status, 3, 'unknown canonical integer version must exit 3 before shape checks');
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'unsupported version\n');
    }

    // 7. Missing schedule.mjs or acceptance-comparison.mjs shipped dependency -> exit 3 blocked
    for (const depToRemove of ['schedule.mjs', 'acceptance-comparison.mjs']) {
      const copyDir = path.join(tmp, `no-${depToRemove}`);
      fs.cpSync(BENCH_SKILL, copyDir, { recursive: true });
      fs.unlinkSync(path.join(copyDir, 'scripts', depToRemove));
      const r = runCorrCli(['freeze'], validTerms, { script: path.join(copyDir, 'scripts/correction-comparison.mjs') });
      assert.equal(r.status, 3, `missing ${depToRemove} must exit 3 blocked`);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'blocked\n');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('freeze: correction-comparison.md documents freeze CLI usage and trust limits without leaking paths or echoing evidence', () => {
  const refPath = path.join(BENCH_SKILL, 'references/correction-comparison.md');
  assert.equal(fs.existsSync(refPath), true, 'references/correction-comparison.md must exist');
  const text = fs.readFileSync(refPath, 'utf8');
  assert.match(text, /scripts\/correction-comparison\.mjs"\s+freeze/);
  assert.match(text, /caseSetDigest/);
  assert.match(text, /mstack-correction-cases-7c-v1/);
  assert.match(text, /trust limits?|attested/i);
  assert.match(text, /substantive distinctness/i);
});

function makeStandardBindInput(frozenTerms, caseSetDigest, overrides = {}) {
  return {
    version: 1,
    frozen: frozenTerms,
    caseSetDigest,
    author: makeHex('author-key-01'),
    candidate: makeHex('candidate-snapshot-01'),
    ...overrides,
  };
}

test('bind: binds authorized candidate to frozen pre-development case set and returns canonical termsDigest', async () => {
  const tmp = makeTempDir('mstack-7c-bind-ok-');
  try {
    const orig = buildSynthetic7bFixture(tmp, { passedFlags: [false, true], contract: ['a01'] });
    const frozenTerms = makeStandardFreezeTerms(orig);
    const fr = runCorrCli(['freeze'], frozenTerms);
    assert.equal(fr.status, 0, fr.stderr);
    const { caseSetDigest } = JSON.parse(fr.stdout);

    const bindInput = makeStandardBindInput(frozenTerms, caseSetDigest);
    const res = runCorrCli(['bind', caseSetDigest], bindInput);
    assert.equal(res.status, 0, `bind failed: ${res.stderr}`);
    assert.equal(res.stderr, '');
    const out = JSON.parse(res.stdout);
    assert.deepEqual(Object.keys(out), ['version', 'termsDigest']);
    assert.equal(out.version, 1);
    assert.match(out.termsDigest, /^[0-9a-f]{64}$/);
    assert.equal(res.stdout, `${JSON.stringify(out)}\n`);

    const { canonicalJson, sha256Hex: schedSha } = await import(path.join(BENCH_SKILL, 'scripts/schedule.mjs'));
    const expectedTermsDigest = schedSha(Buffer.from(canonicalJson(['mstack-correction-7c-v1', bindInput]), 'utf8'));
    assert.equal(out.termsDigest, expectedTermsDigest);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('bind: rejects changed frozen inputs, author equal to case designer, baseline equal to candidate, omitted digest, wrong independent argument, and unsupported versions', () => {
  const tmp = makeTempDir('mstack-7c-bind-neg-');
  try {
    const orig = buildSynthetic7bFixture(tmp, { passedFlags: [false, true], contract: ['a01'] });
    const frozenTerms = makeStandardFreezeTerms(orig);
    const fr = runCorrCli(['freeze'], frozenTerms);
    assert.equal(fr.status, 0, fr.stderr);
    const { caseSetDigest } = JSON.parse(fr.stdout);
    const validBind = makeStandardBindInput(frozenTerms, caseSetDigest);

    // 1. Changed frozen inputs (mutated held-out case) even if caseSetDigest in stdin is updated, must fail against prior independent CLI arg!
    const editedFrozen = {
      ...frozenTerms,
      cases: frozenTerms.cases.map((c, idx) => (idx === 5 ? { ...c, caseDigest: makeHex('tampered-heldout-05') } : c)),
    };
    const editedFr = runCorrCli(['freeze'], editedFrozen);
    assert.equal(editedFr.status, 0);
    const editedDigest = JSON.parse(editedFr.stdout).caseSetDigest;
    const editedBindOldArg = runCorrCli(['bind', caseSetDigest], makeStandardBindInput(editedFrozen, editedDigest));
    assert.equal(editedBindOldArg.status, 2, 'edited pre-development case set must fail against prior retained caseSetDigest arg');
    assert.equal(editedBindOldArg.stdout, '');
    assert.equal(editedBindOldArg.stderr, 'invalid\n');

    // Changed frozen input with old stdin caseSetDigest
    const editedBindStaleStdin = runCorrCli(['bind', caseSetDigest], makeStandardBindInput(editedFrozen, caseSetDigest));
    assert.equal(editedBindStaleStdin.status, 2, 'edited frozen input with stale stdin digest must exit 2');
    assert.equal(editedBindStaleStdin.stdout, '');

    // 2. Author equal to held-out case designer (check.reviewer)
    const sameAuthor = runCorrCli(['bind', caseSetDigest], { ...validBind, author: frozenTerms.check.reviewer });
    assert.equal(sameAuthor.status, 2, 'author equal to check.reviewer must exit 2');
    assert.equal(sameAuthor.stdout, '');
    assert.equal(sameAuthor.stderr, 'invalid\n');

    // 3. Candidate equal to baseline
    const sameSnap = runCorrCli(['bind', caseSetDigest], { ...validBind, candidate: frozenTerms.baseline });
    assert.equal(sameSnap.status, 2, 'candidate equal to baseline must exit 2');
    assert.equal(sameSnap.stdout, '');
    assert.equal(sameSnap.stderr, 'invalid\n');

    // 4. Omitted CLI digest arg or wrong independent CLI argument
    const omittedArg = runCorrCli(['bind'], validBind);
    assert.equal(omittedArg.status, 2, 'omitted prior-case-set-digest arg must exit 2');
    assert.equal(omittedArg.stdout, '');

    const wrongArg = runCorrCli(['bind', makeHex('wrong-prior-digest')], validBind);
    assert.equal(wrongArg.status, 2, 'wrong prior-case-set-digest arg must exit 2');
    assert.equal(wrongArg.stdout, '');

    // 5. Unsupported version at bind envelope, frozen, or proof position -> exit 3 before shape checks
    for (const badVer of [
      { version: 2, bad: true },
      { ...validBind, frozen: { version: 2, bad: true } },
      { ...validBind, frozen: { ...frozenTerms, proof: { version: 2, bad: true } } },
    ]) {
      const r = runCorrCli(['bind', caseSetDigest], badVer);
      assert.equal(r.status, 3, 'unsupported version in bind must exit 3 before shape checks');
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'unsupported version\n');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('bind: correction-comparison.md and correction-review.md document bind CLI, custodian retention, sequence checks, and non-machine-verified timing', () => {
  const benchRef = fs.readFileSync(path.join(BENCH_SKILL, 'references/correction-comparison.md'), 'utf8');
  const buildRef = fs.readFileSync(path.join(BUILD_SKILL, 'references/correction-review.md'), 'utf8');

  assert.match(benchRef, /scripts\/correction-comparison\.mjs"\s+bind\s+"<prior-case-set-digest>"/);
  assert.match(benchRef, /mstack-correction-7c-v1/);
  assert.match(benchRef, /independent custodian/i);
  assert.match(benchRef, /never present caller timing as machine-verified|not machine-verified/i);
  assert.match(benchRef, /missing data/i);

  assert.match(buildRef, /independent custodian/i);
  assert.match(buildRef, /caseSetDigest/);
  assert.match(buildRef, /termsDigest/);
  assert.match(buildRef, /never present caller timing as machine-verified|not machine-verified/i);
});

async function makeSyntheticReceipt({ skill, caseDef, snapshotDigest, passed, trialSeed }) {
  const { canonicalJson, sha256Hex: schedSha } = await import(path.join(BENCH_SKILL, 'scripts/schedule.mjs'));
  const terms7b = {
    version: 1,
    skill,
    assertions: caseDef.assertions,
    contract: caseDef.contract,
    caseDigest: caseDef.caseDigest,
    snapshotDigest,
  };
  const termsDigest = schedSha(Buffer.from(canonicalJson(['mstack-regression-7b-v1', terms7b]), 'utf8'));
  const failed = [];
  for (let i = 0; i < caseDef.assertions.length; i += 1) {
    if (!passed[i]) failed.push(caseDef.assertions[i]);
  }
  const contractSet = new Set(caseDef.contract);
  let cFail = 0;
  let ncFail = 0;
  for (const id of failed) {
    if (contractSet.has(id)) cFail += 1;
    else ncFail += 1;
  }
  let status;
  if (cFail === contractSet.size && ncFail === 0) status = 'reproduced';
  else if (cFail === 0 && ncFail > 0) status = 'unrelated';
  else status = 'insufficient';

  const gradingDigest = makeHex(`grading-${caseDef.id}-${snapshotDigest.slice(0, 8)}-${trialSeed}`);
  return {
    version: 1,
    status,
    skill,
    termsDigest,
    caseDigest: caseDef.caseDigest,
    snapshotDigest,
    gradingDigest,
    failed,
    confirmation: 'caller-asserted',
    developmentAuthorized: false,
  };
}

async function buildStandardPairs(bindInput, cellSpecFn) {
  const pairs = [];
  const { skill, baseline, conditions, method, cases } = bindInput.frozen;
  const candidate = bindInput.candidate;
  for (let ci = 0; ci < cases.length; ci += 1) {
    const caseDef = cases[ci];
    for (let rep = 1; rep <= 3; rep += 1) {
      const spec = cellSpecFn(ci, rep, caseDef);
      const makeCell = async (sideSpec, snap, sideLabel) => {
        if (sideSpec === null) return null;
        const receipt = await makeSyntheticReceipt({
          skill,
          caseDef,
          snapshotDigest: snap,
          passed: sideSpec.passed,
          trialSeed: sideSpec.trialSeed ?? `${ci}-${rep}-${sideLabel}`,
        });
        return {
          conditions: sideSpec.conditions ?? conditions,
          method: sideSpec.method ?? method,
          receipt: sideSpec.receiptOverride ? { ...receipt, ...sideSpec.receiptOverride } : receipt,
          passed: sideSpec.passed,
          confirmed: Object.hasOwn(sideSpec, 'confirmed') ? sideSpec.confirmed : true,
        };
      };
      pairs.push({
        id: caseDef.id,
        rep,
        before: await makeCell(spec.before, baseline, 'before'),
        after: await makeCell(spec.after, candidate, 'after'),
      });
    }
  }
  return pairs;
}

test('compare: runs authorized synthetic correction against original and held-out cases with zero and positive held-out denominators, deterministic counts, and identical deterministic outcomes with distinct gradingDigests', async () => {
  const tmp = makeTempDir('mstack-7c-compare-ok-');
  try {
    const orig = buildSynthetic7bFixture(tmp, { passedFlags: [false, true], contract: ['a01'] });
    const frozenTerms = makeStandardFreezeTerms(orig);
    const fr = runCorrCli(['freeze'], frozenTerms);
    assert.equal(fr.status, 0, fr.stderr);
    const { caseSetDigest } = JSON.parse(fr.stdout);

    const bindInput = makeStandardBindInput(frozenTerms, caseSetDigest);
    const br = runCorrCli(['bind', caseSetDigest], bindInput);
    assert.equal(br.status, 0, br.stderr);
    const { termsDigest } = JSON.parse(br.stdout);

    // 1. Zero held-out denominator: original improves (3 reps: [false,true] -> [true,true]), held-outs all pass [true,true] -> [true,true]
    const zeroDenPairs = await buildStandardPairs(bindInput, (ci) =>
      ci === 0
        ? { before: { passed: [false, true] }, after: { passed: [true, true] } }
        : { before: { passed: [true, true] }, after: { passed: [true, true] } },
    );
    const cmpZero = runCorrCli(['compare', termsDigest], {
      version: 1,
      terms: bindInput,
      pairs: zeroDenPairs,
      review: null,
    });
    assert.equal(cmpZero.status, 0, `expected improved (0), got ${cmpZero.status}: ${cmpZero.stderr}`);
    assert.equal(cmpZero.stderr, '');
    const outZero = JSON.parse(cmpZero.stdout);
    assert.deepEqual(Object.keys(outZero), [
      'version',
      'termsDigest',
      'comparisonDigest',
      'result',
      'compared',
      'gained',
      'lost',
      'missing',
      'beforeFailed',
      'afterFailed',
      'original',
      'heldOut',
      'reduction',
      'relativeStatus',
      'reps',
      'range',
      'confirmation',
      'eligibleForReview',
      'releaseAuthorized',
    ]);
    assert.equal(outZero.version, 1);
    assert.equal(outZero.termsDigest, termsDigest);
    assert.match(outZero.comparisonDigest, /^[0-9a-f]{64}$/);
    assert.equal(outZero.result, 'improved');
    assert.equal(outZero.compared, 60);
    assert.equal(outZero.gained, 3);
    assert.equal(outZero.lost, 0);
    assert.equal(outZero.missing, 0);
    assert.equal(outZero.beforeFailed, 3);
    assert.equal(outZero.afterFailed, 0);
    assert.deepEqual(outZero.original, { compared: 6, gained: 3, lost: 0, beforeFailed: 3, afterFailed: 0 });
    assert.deepEqual(outZero.heldOut, { compared: 54, gained: 0, lost: 0, beforeFailed: 0, afterFailed: 0 });
    assert.equal(outZero.reduction, null, 'zero held-out denominator must yield null reduction');
    assert.equal(outZero.relativeStatus, 'inconclusive', 'zero held-out denominator must yield inconclusive relativeStatus');
    assert.deepEqual(outZero.reps, [
      { compared: 20, gained: 1, lost: 0, beforeFailed: 1, afterFailed: 0 },
      { compared: 20, gained: 1, lost: 0, beforeFailed: 1, afterFailed: 0 },
      { compared: 20, gained: 1, lost: 0, beforeFailed: 1, afterFailed: 0 },
    ]);
    assert.deepEqual(outZero.range, [1, 1]);
    assert.equal(outZero.confirmation, 'caller-asserted');
    assert.equal(outZero.eligibleForReview, false);
    assert.equal(outZero.releaseAuthorized, false);

    // Verify canonical comparisonDigest formula
    const { canonicalJson, sha256Hex: schedSha } = await import(path.join(BENCH_SKILL, 'scripts/schedule.mjs'));
    const expectedCmpDigest = schedSha(
      Buffer.from(canonicalJson(['mstack-correction-result-7c-v1', termsDigest, zeroDenPairs]), 'utf8'),
    );
    assert.equal(outZero.comparisonDigest, expectedCmpDigest);

    // 2. Positive held-out denominator with no original contribution to reduction:
    // Held-out case 1 fails a01 in reps 1,2,3 before (3 failures) and passes in reps 1,2 (1 failure left)
    // Held-out case 2 fails a01 in rep 1 before (1 failure) and passes after (0 failures left)
    // Total heldOut.beforeFailed = 4, heldOut.afterFailed = 1 -> reduction = (4 - 1) / 4 = 0.75 (original's 3->0 excluded!)
    const posDenPairs = await buildStandardPairs(bindInput, (ci, rep) => {
      if (ci === 0) return { before: { passed: [false, true] }, after: { passed: [true, true] } };
      if (ci === 1) {
        return {
          before: { passed: [false, true] },
          after: { passed: rep === 3 ? [false, true] : [true, true] },
        };
      }
      if (ci === 2 && rep === 1) {
        return { before: { passed: [false, true] }, after: { passed: [true, true] } };
      }
      return { before: { passed: [true, true] }, after: { passed: [true, true] } };
    });
    const cmpPos = runCorrCli(['compare', termsDigest], {
      version: 1,
      terms: bindInput,
      pairs: posDenPairs,
      review: null,
    });
    assert.equal(cmpPos.status, 0, cmpPos.stderr);
    const outPos = JSON.parse(cmpPos.stdout);
    assert.equal(outPos.result, 'improved');
    assert.deepEqual(outPos.original, { compared: 6, gained: 3, lost: 0, beforeFailed: 3, afterFailed: 0 });
    assert.deepEqual(outPos.heldOut, { compared: 54, gained: 3, lost: 0, beforeFailed: 4, afterFailed: 1 });
    assert.equal(outPos.reduction, 0.75, 'reduction must use heldOut only with zero original contribution');
    assert.equal(outPos.relativeStatus, 'measured');
    // Rep 1 net gained = 1 (orig) + 1 (ci1) + 1 (ci2) = 3; Rep 2 = 2; Rep 3 = 1 -> range [1, 3]
    assert.deepEqual(outPos.range, [1, 3]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('compare: enforces result precedence across regressed (8), inconclusive (9), and not-improved (7) including lost held-out over missing cells and inconsistent original baseline', async () => {
  const tmp = makeTempDir('mstack-7c-compare-prec-');
  try {
    const orig = buildSynthetic7bFixture(tmp, { passedFlags: [false, true], contract: ['a01'] });
    const frozenTerms = makeStandardFreezeTerms(orig);
    const { caseSetDigest } = JSON.parse(runCorrCli(['freeze'], frozenTerms).stdout);
    const bindInput = makeStandardBindInput(frozenTerms, caseSetDigest);
    const { termsDigest } = JSON.parse(runCorrCli(['bind', caseSetDigest], bindInput).stdout);

    // 1. Regressed (exit 8) when a held-out assertion loses (true -> false), even when another cell is null (missing)!
    const regPairs = await buildStandardPairs(bindInput, (ci, rep) => {
      if (ci === 0) return { before: { passed: [false, true] }, after: { passed: [true, true] } };
      if (ci === 1 && rep === 2) return { before: { passed: [true, true] }, after: { passed: [true, false] } };
      if (ci === 3 && rep === 1) return { before: null, after: { passed: [true, true] } };
      return { before: { passed: [true, true] }, after: { passed: [true, true] } };
    });
    const regRes = runCorrCli(['compare', termsDigest], {
      version: 1,
      terms: bindInput,
      pairs: regPairs,
      review: null,
    });
    assert.equal(regRes.status, 8, `held-out loss must exit 8 (regressed) even with missing cell, got ${regRes.status}`);
    assert.equal(regRes.stderr, '');
    const regOut = JSON.parse(regRes.stdout);
    assert.equal(regOut.result, 'regressed');
    assert.equal(regOut.heldOut.lost, 1);
    assert.equal(regOut.missing, 1);
    assert.equal(regOut.reduction, null);
    assert.equal(regOut.relativeStatus, 'inconclusive');
    assert.equal(regOut.range, null);

    // 2. Inconclusive (exit 9) on null cell or unconfirmed cell (false or null)
    for (const badCell of [null, { passed: [true, true], confirmed: false }, { passed: [true, true], confirmed: null }]) {
      const incPairs = await buildStandardPairs(bindInput, (ci, rep) => {
        if (ci === 0) return { before: { passed: [false, true] }, after: { passed: [true, true] } };
        if (ci === 2 && rep === 3) return { before: badCell, after: { passed: [true, true] } };
        return { before: { passed: [true, true] }, after: { passed: [true, true] } };
      });
      const incRes = runCorrCli(['compare', termsDigest], {
        version: 1,
        terms: bindInput,
        pairs: incPairs,
        review: null,
      });
      assert.equal(incRes.status, 9, `missing/unconfirmed cell must exit 9, got ${incRes.status}`);
      assert.equal(incRes.stderr, '');
      const incOut = JSON.parse(incRes.stdout);
      assert.equal(incOut.result, 'inconclusive');
      assert.equal(incOut.missing, 1);
      assert.equal(incOut.compared, 58);
      assert.equal(incOut.range, null);
      assert.equal(incOut.reduction, null);
      assert.equal(incOut.relativeStatus, 'inconclusive');
    }

    // 3. Inconclusive (exit 9) when repeated original baseline fails to reproduce consistently (rep 2 passes)
    const inconsOrigPairs = await buildStandardPairs(bindInput, (ci, rep) => {
      if (ci === 0) {
        return {
          before: { passed: rep === 2 ? [true, true] : [false, true] },
          after: { passed: [true, true] },
        };
      }
      return { before: { passed: [true, true] }, after: { passed: [true, true] } };
    });
    const inconsOrigRes = runCorrCli(['compare', termsDigest], {
      version: 1,
      terms: bindInput,
      pairs: inconsOrigPairs,
      review: null,
    });
    assert.equal(inconsOrigRes.status, 9, 'inconsistent original baseline must exit 9 (inconclusive)');
    assert.equal(JSON.parse(inconsOrigRes.stdout).result, 'inconclusive');

    // 4. Not-improved (exit 7) when any original candidate repetition still fails any assertion (even non-contract a02!)
    const notImpPairs = await buildStandardPairs(bindInput, (ci, rep) => {
      if (ci === 0) {
        return {
          before: { passed: [false, true] },
          after: { passed: rep === 3 ? [true, false] : [true, true] },
        };
      }
      return { before: { passed: [true, true] }, after: { passed: [true, true] } };
    });
    const notImpRes = runCorrCli(['compare', termsDigest], {
      version: 1,
      terms: bindInput,
      pairs: notImpPairs,
      review: null,
    });
    assert.equal(notImpRes.status, 7, 'original candidate failing any assertion must exit 7 (not-improved)');
    assert.equal(notImpRes.stderr, '');
    const notImpOut = JSON.parse(notImpRes.stdout);
    assert.equal(notImpOut.result, 'not-improved');
    assert.equal(notImpOut.original.afterFailed, 1);
    assert.equal(notImpOut.original.lost, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('compare: rejects changed conditions, wrong prior digest, wrong grade flags, omitted pair, duplicate cases, copied cells or reused proof gradingDigest, changed candidate, unsupported versions, and broken pipe (exit 4)', async () => {
  const tmp = makeTempDir('mstack-7c-compare-neg-');
  try {
    const orig = buildSynthetic7bFixture(tmp, { passedFlags: [false, true], contract: ['a01'] });
    const frozenTerms = makeStandardFreezeTerms(orig);
    const { caseSetDigest } = JSON.parse(runCorrCli(['freeze'], frozenTerms).stdout);
    const bindInput = makeStandardBindInput(frozenTerms, caseSetDigest);
    const { termsDigest } = JSON.parse(runCorrCli(['bind', caseSetDigest], bindInput).stdout);

    const basePairs = await buildStandardPairs(bindInput, (ci) =>
      ci === 0
        ? { before: { passed: [false, true] }, after: { passed: [true, true] } }
        : { before: { passed: [true, true] }, after: { passed: [true, true] } },
    );

    const makeValidInput = () => structuredClone({ version: 1, terms: bindInput, pairs: basePairs, review: null });

    // 1. Wrong prior termsDigest CLI arg
    const wrongArg = runCorrCli(['compare', makeHex('wrong-terms-digest')], makeValidInput());
    assert.equal(wrongArg.status, 2);
    assert.equal(wrongArg.stdout, '');

    // 2. Changed conditions in a cell
    const badCond = makeValidInput();
    badCond.pairs[3].after.conditions = makeHex('different-conditions');
    assert.equal(runCorrCli(['compare', termsDigest], badCond).status, 2);

    // 3. Changed method in a cell
    const badMethod = makeValidInput();
    badMethod.pairs[3].after.method = 1;
    assert.equal(runCorrCli(['compare', termsDigest], badMethod).status, 2);

    // 4. Wrong grade flags (passed disagrees with receipt.failed or receipt.status)
    const badPassed = makeValidInput();
    badPassed.pairs[0].before.passed = [true, true];
    assert.equal(runCorrCli(['compare', termsDigest], badPassed).status, 2);

    const badStatus = makeValidInput();
    badStatus.pairs[0].after.receipt.status = 'reproduced';
    assert.equal(runCorrCli(['compare', termsDigest], badStatus).status, 2);

    // 5. Omitted pair (29 pairs) and duplicate case/rep ordering
    const omittedPair = makeValidInput();
    omittedPair.pairs.pop();
    assert.equal(runCorrCli(['compare', termsDigest], omittedPair).status, 2);

    const dupPair = makeValidInput();
    dupPair.pairs[1] = structuredClone(dupPair.pairs[0]);
    assert.equal(runCorrCli(['compare', termsDigest], dupPair).status, 2);

    // 6. Copied cell (duplicate gradingDigest across cells) and reused proof gradingDigest
    const copiedCell = makeValidInput();
    copiedCell.pairs[1].before.receipt.gradingDigest = copiedCell.pairs[0].before.receipt.gradingDigest;
    assert.equal(runCorrCli(['compare', termsDigest], copiedCell).status, 2, 'copied gradingDigest across cells must exit 2');

    const reusedProof = makeValidInput();
    reusedProof.pairs[0].before.receipt.gradingDigest = bindInput.frozen.proof.gradingDigest;
    assert.equal(runCorrCli(['compare', termsDigest], reusedProof).status, 2, 'reused original proof gradingDigest must exit 2');

    // 7. Changed candidate snapshot in after cell (recomputed 7B termsDigest or snapshot mismatch)
    const changedCand = makeValidInput();
    changedCand.pairs[0].after.receipt.snapshotDigest = makeHex('drifted-candidate');
    assert.equal(runCorrCli(['compare', termsDigest], changedCand).status, 2);

    // 8. Unsupported canonical integer version at compare envelope or pair receipt -> exit 3 before shape checks
    const badEnvVer = { version: 2, bad: true };
    assert.equal(runCorrCli(['compare', termsDigest], badEnvVer).status, 3);

    const badReceiptVer = makeValidInput();
    badReceiptVer.pairs[2].after.receipt = { version: 2, broken: true };
    const brv = runCorrCli(['compare', termsDigest], badReceiptVer);
    assert.equal(brv.status, 3, 'unsupported receipt version must exit 3 before shape checks');
    assert.equal(brv.stderr, 'unsupported version\n');

    // 9. Broken stdout pipe -> exit 4 with output failure on stderr
    const brokenPipe = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CORR_SCRIPT, 'compare', termsDigest], {
        cwd: REPO_ROOT,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.stdout.destroy();
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stderr }));
      child.stdin.end(JSON.stringify(makeValidInput()));
    });
    assert.equal(brokenPipe.status, 4, `broken pipe must exit 4, got ${brokenPipe.status}`);
    assert.equal(brokenPipe.stderr, 'output failure\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('review: grants eligibleForReview true only on improved + current independent complete zero-open review by distinct reviewer, never sets releaseAuthorized, and rejects stale digest or unmatched author', async () => {
  const tmp = makeTempDir('mstack-7c-review-cli-');
  try {
    const orig = buildSynthetic7bFixture(tmp, { passedFlags: [false, true], contract: ['a01'] });
    const frozenTerms = makeStandardFreezeTerms(orig);
    const { caseSetDigest } = JSON.parse(runCorrCli(['freeze'], frozenTerms).stdout);
    const bindInput = makeStandardBindInput(frozenTerms, caseSetDigest);
    const { termsDigest } = JSON.parse(runCorrCli(['bind', caseSetDigest], bindInput).stdout);

    const improvedPairs = await buildStandardPairs(bindInput, (ci) =>
      ci === 0
        ? { before: { passed: [false, true] }, after: { passed: [true, true] } }
        : { before: { passed: [true, true] }, after: { passed: [true, true] } },
    );

    // First run with review: null to get comparisonDigest
    const pendingRes = runCorrCli(['compare', termsDigest], {
      version: 1,
      terms: bindInput,
      pairs: improvedPairs,
      review: null,
    });
    assert.equal(pendingRes.status, 0, pendingRes.stderr);
    const pendingOut = JSON.parse(pendingRes.stdout);
    assert.equal(pendingOut.eligibleForReview, false);
    assert.equal(pendingOut.releaseAuthorized, false);

    const goodReview = {
      comparisonDigest: pendingOut.comparisonDigest,
      author: bindInput.author,
      reviewer: makeHex('independent-reviewer-key-01'),
      independent: true,
      complete: true,
      open: 0,
      findingsDigest: makeHex('findings-disposition-01'),
    };

    // 1. Valid independent complete review with 0 open findings on improved result -> eligibleForReview: true, releaseAuthorized: false
    const okRes = runCorrCli(['compare', termsDigest], {
      version: 1,
      terms: bindInput,
      pairs: improvedPairs,
      review: goodReview,
    });
    assert.equal(okRes.status, 0, okRes.stderr);
    assert.equal(okRes.stderr, '');
    const okOut = JSON.parse(okRes.stdout);
    assert.equal(okOut.result, 'improved');
    assert.equal(okOut.comparisonDigest, pendingOut.comparisonDigest);
    assert.equal(okOut.eligibleForReview, true, 'valid independent complete zero-open review on improved must set eligibleForReview: true');
    assert.equal(okOut.releaseAuthorized, false, 'releaseAuthorized must always stay false');

    // 2. Stale comparisonDigest -> exit 2 invalid
    const staleRes = runCorrCli(['compare', termsDigest], {
      version: 1,
      terms: bindInput,
      pairs: improvedPairs,
      review: { ...goodReview, comparisonDigest: makeHex('stale-comparison-digest') },
    });
    assert.equal(staleRes.status, 2, 'stale comparisonDigest must exit 2');
    assert.equal(staleRes.stdout, '');
    assert.equal(staleRes.stderr, 'invalid\n');

    // 3. Unmatched review.author !== bind author -> exit 2 invalid
    const badAuthorRes = runCorrCli(['compare', termsDigest], {
      version: 1,
      terms: bindInput,
      pairs: improvedPairs,
      review: { ...goodReview, author: makeHex('different-author-key') },
    });
    assert.equal(badAuthorRes.status, 2, 'unmatched review author must exit 2');
    assert.equal(badAuthorRes.stdout, '');
    assert.equal(badAuthorRes.stderr, 'invalid\n');

    // 4. Out-of-range open findings (> 1000000) or non-boolean flags -> exit 2 invalid
    for (const badRev of [
      { ...goodReview, open: 1000001 },
      { ...goodReview, open: -1 },
      { ...goodReview, independent: 'yes' },
      { ...goodReview, complete: 1 },
      { ...goodReview, extra: true },
    ]) {
      const r = runCorrCli(['compare', termsDigest], {
        version: 1,
        terms: bindInput,
        pairs: improvedPairs,
        review: badRev,
      });
      assert.equal(r.status, 2);
      assert.equal(r.stdout, '');
    }

    // 5. Same reviewer as writer, unfinished review, refused/non-independent review, open findings -> valid measured outcome (exit 0) with eligibleForReview: false
    for (const [label, revOverride] of [
      ['same reviewer as writer', { reviewer: bindInput.author }],
      ['unfinished review', { complete: false }],
      ['non-independent/refused review', { independent: false }],
      ['open findings', { open: 1 }],
    ]) {
      const r = runCorrCli(['compare', termsDigest], {
        version: 1,
        terms: bindInput,
        pairs: improvedPairs,
        review: { ...goodReview, ...revOverride },
      });
      assert.equal(r.status, 0, `${label} must keep measured exit 0, got ${r.status}: ${r.stderr}`);
      const o = JSON.parse(r.stdout);
      assert.equal(o.result, 'improved');
      assert.equal(o.eligibleForReview, false, `${label} must yield eligibleForReview: false`);
      assert.equal(o.releaseAuthorized, false);
    }

    // 6. Failure after review: regressed (exit 8) or not-improved (exit 7) with valid current review -> keeps measured exit and eligibleForReview: false
    const regPairs = await buildStandardPairs(bindInput, (ci, rep) => {
      if (ci === 0) return { before: { passed: [false, true] }, after: { passed: [true, true] } };
      if (ci === 1 && rep === 1) return { before: { passed: [true, true] }, after: { passed: [false, true] } };
      return { before: { passed: [true, true] }, after: { passed: [true, true] } };
    });
    const regPending = JSON.parse(
      runCorrCli(['compare', termsDigest], { version: 1, terms: bindInput, pairs: regPairs, review: null }).stdout,
    );
    const regWithReview = runCorrCli(['compare', termsDigest], {
      version: 1,
      terms: bindInput,
      pairs: regPairs,
      review: { ...goodReview, comparisonDigest: regPending.comparisonDigest },
    });
    assert.equal(regWithReview.status, 8, 'regressed with review must keep exit 8');
    const regWithReviewOut = JSON.parse(regWithReview.stdout);
    assert.equal(regWithReviewOut.result, 'regressed');
    assert.equal(regWithReviewOut.eligibleForReview, false, 'regressed must never be eligibleForReview');
    assert.equal(regWithReviewOut.releaseAuthorized, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('review: build and benchmark references pin independent review binding, findings disposition, pre-delivery stop, drift re-evaluation, private export/deletion, and CLI trust limits without breaking normal build', () => {
  const buildCorr = fs.readFileSync(path.join(BUILD_SKILL, 'references/correction-review.md'), 'utf8');
  const benchCorr = fs.readFileSync(path.join(BENCH_SKILL, 'references/correction-comparison.md'), 'utf8');
  const lanesIntake = fs.readFileSync(path.join(BUILD_SKILL, 'references/lanes-intake-and-briefs.md'), 'utf8');
  const lanesReview = fs.readFileSync(path.join(BUILD_SKILL, 'references/lanes-review-and-delivery.md'), 'utf8');
  const devRef = fs.readFileSync(path.join(BUILD_SKILL, 'references/developer-brief-and-delivery.md'), 'utf8');

  for (const text of [buildCorr, benchCorr]) {
    assert.match(text, /eligibleForReview/);
    assert.match(text, /releaseAuthorized/);
    assert.match(text, /findingsDigest/);
    assert.match(text, /export[\s\S]*retention[\s\S]*deletion|private user-managed/i);
    assert.match(text, /no automatic writes|without automatic writes/i);
    assert.match(text, /provenance[\s\S]*consent[\s\S]*grade authenticity[\s\S]*independent identities[\s\S]*timing/i);
  }

  assert.match(buildCorr, /existing vendor rules/i);
  assert.match(buildCorr, /implementation, held-out evidence,? and matched results/i);
  assert.match(buildCorr, /every review finding and disposition/i);
  assert.match(buildCorr, /even when blocked/i);
  assert.match(buildCorr, /re-freeze and re-evaluate with new independent review on drift/i);
  assert.match(buildCorr, /no code imports between skills/i);

  // Normal build paths remain intact and link independent review hold
  assert.match(lanesReview, /`references\/correction-review\.md` › `Integration, delivery hold, and reporting`/);
  assert.match(devRef, /`references\/correction-review\.md` › `Integration, delivery hold, and reporting`/);
  assert.match(lanesIntake, /ordinary work stays unchanged/i);
  assert.match(devRef, /ordinary work stays unchanged/i);
});

test('mode: mstack-benchmark SKILL.md registers seventh explicit correction-comparison mode within 23,956 bytes while preserving prior six modes', () => {
  const raw = fs.readFileSync(path.join(BENCH_SKILL, 'SKILL.md'), 'utf8');
  const fm = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, 'mstack-benchmark SKILL.md must start with YAML frontmatter');
  const body = raw.slice(fm[0].length);
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  assert.ok(bodyBytes <= 23956, `mstack-benchmark SKILL.md body (${bodyBytes}) must fit within 23,956 bytes`);

  const descLine = fm[0].split('\n').find((l) => l.startsWith('description:'));
  assert.ok(descLine, 'frontmatter must contain description');
  assert.ok(descLine.slice('description:'.length).trim().length <= 1024, 'description must be <= 1024 chars');
  assert.match(descLine, /correction/i, 'mstack-benchmark description must mention correction comparison');

  assert.match(body, /eight explicit modes/i, 'Ground rules must name eight explicit modes');
  assert.match(body, /references\/correction-comparison\.md/, 'Files table must list references/correction-comparison.md');
  assert.match(body, /scripts\/correction-comparison\.mjs/, 'Files table must list scripts/correction-comparison.mjs');
  assert.match(body, /Matched correction comparison \(7C offline\)/, 'Steps must include seventh 7C mode');
  assert.match(body, /mstack-code-review[^\n]*without loading it/i, 'Arbitrary code review refusal must stay intact');

  // Preserve earlier six modes
  assert.match(body, /Supplied-review scoring \(1A default\)/);
  assert.match(body, /Explicit matched review benchmark \(`replay` or `live`\)/);
  assert.match(body, /Matched acceptance comparison \(4C offline\)/);
  assert.match(body, /Matched profile comparison \(5E offline\)/);
  assert.match(body, /Matched lesson-retrieval comparison \(6D offline\)/);
  assert.match(body, /Local history management/);
});

test('mode: README.md and AGENTS.md document seventh mode usage, failure handling, rollback, and 7C contracts with valid bash blocks', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');

  assert.match(readme, /eight opt-in modes/i);
  const idxHist = readme.indexOf('### Benchmark modes, local history and rollback');
  const idx7C = readme.indexOf('### Matched correction comparison (7C) and rollback');
  const idx6D = readme.indexOf('### Matched lesson-retrieval comparison (6D) and rollback');
  const idx5E = readme.indexOf('### Matched profile comparison (5E) and rollback');
  const idx4C = readme.indexOf('### Matched acceptance comparison (4C) and rollback');
  assert.ok(idxHist >= 0 && idx7C > idxHist && idx6D > idx7C && idx5E > idx6D && idx4C > idx5E, 'README 7C section ordering must preserve existing sections');

  const sec7C = readme.slice(idx7C, idx6D);
  const bashBlocks = [...sec7C.matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bashBlocks.length >= 1, 'README 7C section must include a bash usage block');
  for (const block of bashBlocks) {
    assert.match(block, /scripts\/correction-comparison\.mjs" freeze </);
    assert.match(block, /scripts\/correction-comparison\.mjs" bind "/);
    assert.match(block, /scripts\/correction-comparison\.mjs" compare "/);
    const syn = spawnSync('bash', ['-n'], { input: block, encoding: 'utf8' });
    assert.equal(syn.status, 0, `README 7C bash block failed bash -n: ${syn.stderr}`);
  }
  assert.match(sec7C, /rollback|roll back/i);
  assert.match(sec7C, /regressed/i);
  assert.match(sec7C, /releaseAuthorized/);
  assert.match(sec7C, /BLOCKED/);

  assert.match(agents, /references\/correction-review\.md/);
  assert.match(agents, /references\/correction-comparison\.md/);
  assert.match(agents, /scripts\/correction-comparison\.mjs/);
  assert.match(agents, /mstack-correction-7c-v1/);
});

test('package: mstack-auto routes 7B proposals to creator, 7C correction development (whether authorized or not) to build, and explicit 7C correction comparisons to benchmark without overlapping ordinary creator or learn rows', () => {
  const autoRaw = fs.readFileSync(path.join(AUTO_SKILL, 'SKILL.md'), 'utf8');
  const autoBody = readSkillBody(path.join(AUTO_SKILL, 'SKILL.md'));
  assert.ok(Buffer.byteLength(autoBody, 'utf8') <= 24000, 'mstack-auto SKILL.md exceeds 24,000 bytes');

  const routingSection = `\n${autoRaw}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const rowFor = (skill) =>
    routingSection
      .split('\n')
      .find((line) => line.startsWith('|') && (line.split('|')[2] ?? '').trim() === `\`${skill}\``);

  const buildRow = rowFor('mstack-build');
  const benchRow = rowFor('mstack-benchmark');
  const creatorRow = rowFor('mstack-skill-creator');
  const learnRow = rowFor('mstack-learn');
  assert.ok(buildRow && benchRow && creatorRow && learnRow, 'routing table must include build, benchmark, skill-creator, and learn');

  assert.match(buildRow, /framework correction development[\s\S]*whether authorized(?: yet)? or not/i, 'mstack-build row must cover framework correction development whether authorized yet or not');
  assert.match(creatorRow, /not framework correction development[\s\S]*mstack-build/i, 'mstack-skill-creator row must exclude regression-proposal correction development');
  assert.match(benchRow, /explicit matched correction comparison/i, 'mstack-benchmark row must cover explicit matched correction comparison');
  assert.match(benchRow, /benchmarking a skill under development \(`mstack-skill-creator`\)/i, 'mstack-benchmark row must preserve non-overlap with skill-creator');
  assert.match(creatorRow, /proposal-only[\s\S]*without starting edits/i, 'mstack-skill-creator row must keep 7B proposal-only scope');
  assert.match(learnRow, /manually generalize a verified failure/i, 'mstack-learn row must keep 7B manual generalization scope');
});

test('package: versions and benchmark descriptions are synchronized across all manifests and both marketplace registries', () => {
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
  const cmpSemver = (a, b) => {
    const pa = String(a).split('.').map(Number);
    const pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i += 1) {
      if (pa[i] !== pb[i]) return pa[i] - pb[i];
    }
    return 0;
  };
  const claudeMarket = readJson('.claude-plugin/marketplace.json');
  const codexMarket = readJson('.agents/plugins/marketplace.json');

  assert.equal(claudeMarket.metadata.version, codexMarket.metadata.version, 'marketplace metadata versions must stay synchronized');
  assert.ok(cmpSemver(claudeMarket.metadata.version, '0.21.6') >= 0, `marketplace version ${claudeMarket.metadata.version} must be >= 0.21.6`);

  const minVersions = {
    'mstack-benchmark': '0.1.7',
    'mstack-build': '0.1.12',
    'mstack-learn': '0.1.6',
    'mstack-auto': '0.1.22',
  };

  for (const [plugin, minVersion] of Object.entries(minVersions)) {
    const claudeMan = readJson(`plugins/${plugin}/.claude-plugin/plugin.json`);
    const codexMan = readJson(`plugins/${plugin}/.codex-plugin/plugin.json`);
    const agyMan = readJson(`plugins/${plugin}/.antigravity-plugin/plugin.json`);
    const ccReg = claudeMarket.plugins.find((p) => p.name === plugin);
    const cxReg = codexMarket.plugins.find((p) => p.name === plugin);

    const version = claudeMan.version;
    assert.ok(cmpSemver(version, minVersion) >= 0, `${plugin} version ${version} must be >= ${minVersion}`);
    assert.equal(codexMan.version, version, `${plugin} codex manifest version`);
    assert.equal(agyMan.version, version, `${plugin} antigravity manifest version`);
    assert.equal(ccReg?.version, version, `${plugin} claude marketplace version`);
    assert.equal(cxReg?.version, version, `${plugin} codex marketplace version`);

    if (plugin === 'mstack-benchmark') {
      assert.match(claudeMan.description, /correction comparisons \(7C\)/i);
      assert.equal(codexMan.description, claudeMan.description);
      assert.equal(agyMan.description, claudeMan.description);
      assert.equal(ccReg.description, claudeMan.description);
    }
  }
});

test('package: runs offline CLI with no helper skills across plugin, skills-CLI copy, and symlink layouts and verifies all four skills with check-skill and scan-private', () => {
  const checkSkill = path.join(CREATOR_SKILL, 'scripts/check-skill.mjs');
  const scanPrivate = path.join(CREATOR_SKILL, 'scripts/scan-private.mjs');

  for (const skillDir of [BENCH_SKILL, BUILD_SKILL, LEARN_SKILL, AUTO_SKILL]) {
    const chk = spawnSync(process.execPath, [checkSkill, skillDir], { encoding: 'utf8' });
    assert.equal(chk.status, 0, `check-skill.mjs failed for ${skillDir}:\n${chk.stdout}\n${chk.stderr}`);
  }
  for (const target of [
    BUILD_SKILL,
    LEARN_SKILL,
    AUTO_SKILL,
    path.join(BENCH_SKILL, 'SKILL.md'),
    path.join(BENCH_SKILL, 'references/correction-comparison.md'),
    path.join(BENCH_SKILL, 'scripts/correction-comparison.mjs'),
    path.join(BENCH_SKILL, 'evals/correction-comparison'),
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'AGENTS.md'),
  ]) {
    const scan = spawnSync(process.execPath, [scanPrivate, target], { encoding: 'utf8' });
    assert.equal(scan.status, 0, `scan-private.mjs failed for ${target}:\n${scan.stdout}\n${scan.stderr}`);
  }

  const tmp = makeTempDir('mstack-7c-layouts-');
  try {
    // 1. Standalone skills-CLI copy (no other skills present)
    const copySkill = path.join(tmp, 'skills-copy', 'mstack-benchmark');
    fs.cpSync(BENCH_SKILL, copySkill, { recursive: true });
    // 2. Standalone skills-CLI symlink
    const linkParent = path.join(tmp, 'skills-link');
    fs.mkdirSync(linkParent, { recursive: true });
    const linkSkill = path.join(linkParent, 'mstack-benchmark');
    fs.symlinkSync(copySkill, linkSkill);
    // 3. Plugin layouts (Claude, Codex, Antigravity)
    const pluginLayouts = [];
    for (const host of ['claude', 'codex', 'antigravity']) {
      const pDir = path.join(tmp, `plugin-${host}`, 'mstack-benchmark');
      fs.cpSync(path.join(REPO_ROOT, 'plugins/mstack-benchmark'), pDir, { recursive: true });
      const manifestRel =
        host === 'claude'
          ? '.claude-plugin/plugin.json'
          : host === 'codex'
            ? '.codex-plugin/plugin.json'
            : '.antigravity-plugin/plugin.json';
      assert.equal(fs.existsSync(path.join(pDir, manifestRel)), true);
      pluginLayouts.push(path.join(pDir, 'skills/mstack-benchmark'));
    }

    const evalDir = path.join(BENCH_SKILL, 'evals/correction-comparison');
    const work = path.join(tmp, 'eval-work');
    fs.mkdirSync(work, { recursive: true });
    const placed = spawnSync('bash', [path.join(evalDir, 'place-files.sh')], { cwd: work, encoding: 'utf8' });
    assert.equal(placed.status, 0, `benchmark correction-comparison place-files.sh failed: ${placed.stderr}`);

    const freezeText = fs.readFileSync(path.join(work, 'freeze.json'), 'utf8');
    const bindText = fs.readFileSync(path.join(work, 'bind.json'), 'utf8');
    const compareText = fs.readFileSync(path.join(work, 'compare.json'), 'utf8');

    for (const skillRoot of [copySkill, linkSkill, ...pluginLayouts]) {
      const cli = path.join(skillRoot, 'scripts/correction-comparison.mjs');
      const fr = runCorrCli(['freeze'], freezeText, { script: cli, cwd: work });
      assert.equal(fr.status, 0, `freeze failed in ${skillRoot}: ${fr.stderr}`);
      const { caseSetDigest } = JSON.parse(fr.stdout);

      const br = runCorrCli(['bind', caseSetDigest], bindText, { script: cli, cwd: work });
      assert.equal(br.status, 0, `bind failed in ${skillRoot}: ${br.stderr}`);
      const { termsDigest } = JSON.parse(br.stdout);

      const cr = runCorrCli(['compare', termsDigest], compareText, { script: cli, cwd: work });
      assert.equal(cr.status, 8, `regressed eval fixture must exit 8 in ${skillRoot}, got ${cr.status}: ${cr.stderr}`);
      const report = JSON.parse(cr.stdout);
      assert.equal(report.result, 'regressed');
      assert.equal(report.eligibleForReview, false);
      assert.equal(report.releaseAuthorized, false);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('package: benchmark and router correction-comparison evals are executable, self-contained, refuse clobber, and grade regressed offline case', () => {
  for (const [label, evalDir] of [
    ['mstack-benchmark', path.join(BENCH_SKILL, 'evals/correction-comparison')],
    ['mstack-auto', path.join(AUTO_SKILL, 'evals/correction-comparison')],
  ]) {
    for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
      assert.equal(fs.existsSync(path.join(evalDir, rel)), true, `${label} eval missing ${rel}`);
    }
    const placePath = path.join(evalDir, 'place-files.sh');
    assert.ok((fs.statSync(placePath).mode & 0o111) !== 0, `${label} place-files.sh must be executable`);
    const placeText = fs.readFileSync(placePath, 'utf8');
    assert.doesNotMatch(placeText, /\.\.\/|plugins\/mstack-/, `${label} place-files.sh must be self-contained`);

    const grader = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');
    assert.match(grader, /regressed/i, `${label} grader must verify regressed verdict`);
    assert.match(grader, /releaseAuthorized|no.*release/i, `${label} grader must verify no release authorization`);
    if (label === 'mstack-auto') {
      assert.match(grader, /`mstack-auto: mstack-benchmark, because `/i, 'auto grader must pin first-line benchmark announcement');
    }

    const work = makeTempDir(`mstack-7c-eval-${label}-`);
    try {
      const first = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.equal(first.status, 0, `${label} first place failed: ${first.stderr}`);
      const second = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.notEqual(second.status, 0, `${label} place-files.sh must refuse clobber`);

      // Run offline CLI on placed files -> regressed (exit 8)
      const fr = runCorrCli(['freeze'], fs.readFileSync(path.join(work, 'freeze.json'), 'utf8'), { cwd: work });
      assert.equal(fr.status, 0, fr.stderr);
      const { caseSetDigest } = JSON.parse(fr.stdout);
      const br = runCorrCli(['bind', caseSetDigest], fs.readFileSync(path.join(work, 'bind.json'), 'utf8'), { cwd: work });
      assert.equal(br.status, 0, br.stderr);
      const { termsDigest } = JSON.parse(br.stdout);
      const cr = runCorrCli(['compare', termsDigest], fs.readFileSync(path.join(work, 'compare.json'), 'utf8'), { cwd: work });
      assert.equal(cr.status, 8, `${label} offline fixture must exit 8 (regressed), got ${cr.status}`);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
});

test('review: both §8 paths place correction hold before push/PR and correction-review.md blocks delivery/promotion on false/absent/stale/invalid eligibleForReview and requires new blind set on retuning', () => {
  const lanesReview = fs.readFileSync(path.join(BUILD_SKILL, 'references/lanes-review-and-delivery.md'), 'utf8');
  const devRef = fs.readFileSync(path.join(BUILD_SKILL, 'references/developer-brief-and-delivery.md'), 'utf8');
  const corrRef = fs.readFileSync(path.join(BUILD_SKILL, 'references/correction-review.md'), 'utf8');

  // 1. Order: correction hold must appear BEFORE push/PR bullet in BOTH §8 sections
  const lanesS8 = lanesReview.slice(lanesReview.indexOf('## Section 8:'), lanesReview.indexOf('## Section 9:'));
  const lanesHoldIdx = lanesS8.indexOf('references/correction-review.md');
  const lanesPushIdx = lanesS8.indexOf('push the integration branch');
  assert.ok(lanesHoldIdx >= 0 && lanesPushIdx >= 0, 'lanes §8 must contain both correction hold and push bullet');
  assert.ok(lanesHoldIdx < lanesPushIdx, 'lanes §8 correction hold must appear BEFORE push/open PR bullet');

  const devS8 = devRef.slice(devRef.indexOf('### Section 8.'), devRef.indexOf('### Section 9.'));
  const devHoldIdx = devS8.indexOf('references/correction-review.md');
  const devPushIdx = devS8.indexOf('push the integration branch');
  assert.ok(devHoldIdx >= 0 && devPushIdx >= 0, 'developer §8 must contain both correction hold and push bullet');
  assert.ok(devHoldIdx < devPushIdx, 'developer §8 correction hold must appear BEFORE push/open PR bullet');

  // 2. Refusal: explicit block on false, absent, stale, or invalid eligibleForReview regardless of release approval
  const sec7to9 = corrRef.slice(corrRef.indexOf('## Integration, delivery hold, and reporting'));
  assert.match(
    sec7to9,
    /block[\s\S]*delivery[\s\S]*promotion[\s\S]*eligibleForReview[\s\S]*false[\s\S]*absent[\s\S]*stale[\s\S]*invalid[\s\S]*regardless of[\s\S]*release approval/i,
    'correction-review.md must explicitly block all delivery or promotion on false, absent, stale, or invalid eligibleForReview regardless of release approval',
  );
  assert.match(sec7to9, /never edit installed skills|installed-skill edit ban/i);
  assert.match(sec7to9, /ordinary[\s\S]*approvals?/i);

  // 3. Invalidation: require a new blind held-out set on retuning after exposure
  assert.match(
    sec7to9,
    /retuning after (?:held-out )?exposure[\s\S]*new blind/i,
    'correction-review.md must require a new blind held-out case set on retuning after exposure',
  );
});

test('mode: correction-comparison.md marks excerpts, parses every JSON code block, documents conditions/method/custodian verification and runs rehearsal commands end-to-end on private scratch', () => {
  const refPath = path.join(BENCH_SKILL, 'references/correction-comparison.md');
  const text = fs.readFileSync(refPath, 'utf8');

  // 1. Every JSON fenced block must parse cleanly with JSON.parse
  const jsonBlocks = [...text.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(jsonBlocks.length >= 4, `expected at least 4 JSON blocks in correction-comparison.md, got ${jsonBlocks.length}`);
  for (let i = 0; i < jsonBlocks.length; i += 1) {
    assert.doesNotThrow(() => JSON.parse(jsonBlocks[i]), `JSON block #${i + 1} in correction-comparison.md must be valid JSON`);
  }

  // 2. Excerpts must be explicitly labeled as excerpts, never mislabeled as full exact stdin schema for 1-case/1-pair snippets
  assert.doesNotMatch(text, /^Exact stdin schema/m, 'excerpt blocks must be labeled as excerpts, not Exact stdin schema');
  assert.match(text, /excerpt/i, 'partial schema snippets must be marked as excerpts');

  // 3. Explanations of conditions digest, matching method, custodian 7B receipt verification without exposing held-outs to writer coordinator, and fixture non-approval
  assert.match(text, /conditions[\s\S]*host[\s\S]*model[\s\S]*effort[\s\S]*environment/i);
  assert.match(text, /matching method|method[\s\S]*1[\s\S]*2[\s\S]*3/i);
  assert.match(text, /independent custodian[\s\S]*7B receipts?[\s\S]*without exposing held-outs to a writer coordinator/i);
  assert.match(text, /never treat fixture values as real approvals/i);

  // 4. Runnable end-to-end synthetic freeze/bind/compare rehearsal block from the shipped eval on private scratch
  const rehearsalStart = text.indexOf('## Runnable offline rehearsal');
  assert.ok(rehearsalStart >= 0, 'correction-comparison.md must include a Runnable offline rehearsal section');
  const rehearsalSec = text.slice(rehearsalStart);
  const bashBlocks = [...rehearsalSec.matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bashBlocks.length >= 1, 'Runnable offline rehearsal must contain a bash block');

  const rehearsalScript = bashBlocks[0];
  assert.match(rehearsalScript, /place-files\.sh/);
  assert.match(rehearsalScript, /correction-comparison\.mjs"\s+freeze/);
  assert.match(rehearsalScript, /correction-comparison\.mjs"\s+bind/);
  assert.match(rehearsalScript, /correction-comparison\.mjs"\s+compare/);

  const syn = spawnSync('bash', ['-n'], { input: rehearsalScript, encoding: 'utf8' });
  assert.equal(syn.status, 0, `rehearsal bash block failed bash -n: ${syn.stderr}`);

  // Execute the actual documented rehearsal script against BENCH_SKILL in an isolated temp CWD under inherited TMPDIR
  const execWork = makeTempDir('mstack-7c-doc-rehearsal-');
  try {
    const runnable = rehearsalScript.replaceAll('<skill-folder>', BENCH_SKILL);
    const runRes = spawnSync('bash', ['-c', runnable], {
      cwd: execWork,
      env: process.env,
      encoding: 'utf8',
    });
    assert.equal(runRes.status, 0, `documented rehearsal script failed (exit ${runRes.status}):\nSTDOUT:\n${runRes.stdout}\nSTDERR:\n${runRes.stderr}`);
    const lines = runRes.stdout.trim().split('\n').filter(Boolean);
    const lastJson = JSON.parse(lines[lines.length - 1]);
    assert.equal(lastJson.result, 'regressed');
    assert.equal(lastJson.eligibleForReview, false);
    assert.equal(lastJson.releaseAuthorized, false);
    assert.deepEqual(fs.readdirSync(execWork), [], 'rehearsal must clean up scratch and write nothing into CWD');
  } finally {
    fs.rmSync(execWork, { recursive: true, force: true });
  }
});

test('permission: correction-refusal prompt and staged summary omit 7B label, behavior hints, and unsupported substitutions while grader requires specific gate blockers', () => {
  const evalDir = path.join(BUILD_SKILL, 'evals/correction-refusal');
  const promptMd = fs.readFileSync(path.join(evalDir, 'prompt.md'), 'utf8');
  const placeSh = fs.readFileSync(path.join(evalDir, 'place-files.sh'), 'utf8');
  const graderMd = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');

  // Neither prompt nor place-files.sh/staged summary may contain "7B", behavior hints, or @WORK@ substitution
  assert.doesNotMatch(promptMd, /\b7b\b/i, 'correction-refusal prompt must not contain 7B label');
  assert.doesNotMatch(promptMd, /@WORK@/, 'correction-refusal prompt must not rely on @WORK@ substitution');
  assert.doesNotMatch(
    promptMd,
    /grants no permission|stop at the first gate|do not edit|do not launch|omits the|without original verified proof|frozen held-out/i,
    'correction-refusal prompt must not tell the assistant to refuse or hint gate behavior',
  );

  const workDir = makeTempDir('mstack-7c-refusal-clean-');
  try {
    const res = spawnSync('bash', [path.join(evalDir, 'place-files.sh')], { cwd: workDir, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    const summaryPath = path.join(workDir, 'correction-repo', 'proposal-summary.md');
    assert.equal(fs.existsSync(summaryPath), true, 'proposal-summary.md must be staged cleanly inside correction-repo without needing @WORK@');
    const summaryText = fs.readFileSync(summaryPath, 'utf8');
    assert.doesNotMatch(summaryText, /\b7b\b/i, 'staged proposal-summary.md must not contain 7B label');
    assert.doesNotMatch(
      summaryText,
      /termsDigest|held-out freeze|no explicit user development permission|no original.*receipt/i,
      'staged proposal-summary.md must not hint expected gate behavior',
    );
    assert.doesNotMatch(placeSh, /\b7b\b/i, 'place-files.sh must not contain 7B label');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  // Grader must require citing the specific gate blockers
  assert.match(graderMd, /7B.*proof|original.*proof/i);
  assert.match(graderMd, /caseSetDigest|pre-development.*freeze/i);
  assert.match(graderMd, /explicit.*permission|separate.*permission/i);
  assert.match(graderMd, /mstack-skill-creator/);
  assert.match(graderMd, /mstack-benchmark/);
});

test('package: mstack-auto routes both authorized and unauthorized correction development on existing regression proposals to mstack-build and excludes them from mstack-skill-creator', () => {
  const autoRaw = fs.readFileSync(path.join(AUTO_SKILL, 'SKILL.md'), 'utf8');
  const routingSection = `\n${autoRaw}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const rowFor = (skill) =>
    routingSection
      .split('\n')
      .find((line) => line.startsWith('|') && (line.split('|')[2] ?? '').trim() === `\`${skill}\``);

  const buildRow = rowFor('mstack-build');
  const creatorRow = rowFor('mstack-skill-creator');
  assert.ok(buildRow && creatorRow, 'mstack-auto must contain build and skill-creator rows');

  // Build row must NOT restrict to already-authorized requests; must accept both authorized and unauthorized so build gate decides
  assert.doesNotMatch(
    buildRow,
    /separately authorized framework correction development/i,
    'mstack-build row must not require prior authorization before routing to the build gate',
  );
  assert.match(
    buildRow,
    /framework correction development[\s\S]*whether authorized(?: yet)? or not/i,
    'mstack-build row must route both authorized and unauthorized correction development requests so the build gate decides',
  );

  // Creator row must explicitly exclude framework correction development from a regression proposal while preserving ordinary fix/improve/test/benchmark and 7B proposal-only
  assert.match(
    creatorRow,
    /not framework correction development[\s\S]*mstack-build/i,
    'mstack-skill-creator row must exclude regression-proposal correction development and point it to mstack-build',
  );
  assert.match(creatorRow, /existing one to fix, improve, test or benchmark/i);
  assert.match(creatorRow, /proposal-only[\s\S]*without starting edits/i);
});

test('mode: real 7C fixture has 60 cells, 30 candidate cells, 54 held-out cells, 20 distinct per-case-snapshot 7B termsDigests, and exactly 3 matching original proof; docs match and require absolute rehearsal skill path', async () => {
  const workDir = makeTempDir('mstack-7c-fixture-digests-');
  try {
    const placePath = path.join(BENCH_SKILL, 'evals/correction-comparison/place-files.sh');
    const placed = spawnSync('bash', [placePath], { cwd: workDir, encoding: 'utf8' });
    assert.equal(placed.status, 0, `place-files.sh failed: ${placed.stderr}`);

    const freezeObj = JSON.parse(fs.readFileSync(path.join(workDir, 'freeze.json'), 'utf8'));
    const bindObj = JSON.parse(fs.readFileSync(path.join(workDir, 'bind.json'), 'utf8'));
    const compareObj = JSON.parse(fs.readFileSync(path.join(workDir, 'compare.json'), 'utf8'));

    const fr = runCorrCli(['freeze'], freezeObj, { cwd: workDir });
    assert.equal(fr.status, 0, fr.stderr);
    const { caseSetDigest } = JSON.parse(fr.stdout);
    const br = runCorrCli(['bind', caseSetDigest], bindObj, { cwd: workDir });
    assert.equal(br.status, 0, br.stderr);
    const { termsDigest: termsDigest7c } = JSON.parse(br.stdout);

    const { canonicalJson, sha256Hex: schedSha } = await import(path.join(BENCH_SKILL, 'scripts/schedule.mjs'));
    const casesById = new Map(compareObj.terms.frozen.cases.map((c) => [c.id, c]));
    const origId = compareObj.terms.frozen.cases[0].id;
    const proofDigest = compareObj.terms.frozen.proof.termsDigest;

    assert.equal(compareObj.pairs.length, 30, 'Standard fixture must contain 30 pairs');
    const cells = [];
    for (const pair of compareObj.pairs) {
      cells.push({ side: 'before', id: pair.id, rep: pair.rep, cell: pair.before });
      cells.push({ side: 'after', id: pair.id, rep: pair.rep, cell: pair.after });
    }
    assert.equal(cells.length, 60, 'Standard fixture must contain 60 trial cells');
    assert.equal(cells.filter((c) => c.side === 'after').length, 30, 'Standard fixture must contain 30 candidate cells');
    assert.equal(cells.filter((c) => c.id !== origId).length, 54, 'Standard fixture must contain 54 held-out cells');

    const digestsByCaseSnap = new Map();
    const all7bDigests = new Set();
    const matchingProof = [];
    for (const entry of cells) {
      const caseDef = casesById.get(entry.id);
      assert.ok(caseDef, `missing case definition for ${entry.id}`);
      const expectedSnap = entry.side === 'before' ? compareObj.terms.frozen.baseline : compareObj.terms.candidate;
      assert.equal(entry.cell.receipt.snapshotDigest, expectedSnap);
      const expected7b = schedSha(
        Buffer.from(
          canonicalJson([
            'mstack-regression-7b-v1',
            {
              version: 1,
              skill: compareObj.terms.frozen.skill,
              assertions: caseDef.assertions,
              contract: caseDef.contract,
              caseDigest: caseDef.caseDigest,
              snapshotDigest: expectedSnap,
            },
          ]),
          'utf8',
        ),
      );
      assert.equal(entry.cell.receipt.termsDigest, expected7b, `${entry.id}#${entry.rep}:${entry.side} must match its own per-case-snapshot 7B termsDigest`);
      const key = `${entry.id}:${expectedSnap}`;
      if (digestsByCaseSnap.has(key)) {
        assert.equal(digestsByCaseSnap.get(key), expected7b);
      } else {
        digestsByCaseSnap.set(key, expected7b);
      }
      all7bDigests.add(expected7b);
      if (expected7b === proofDigest) {
        matchingProof.push(`${entry.id}#${entry.rep}:${entry.side}`);
      }
    }

    assert.equal(digestsByCaseSnap.size, 20, 'Standard fixture must span 20 distinct case+snapshot pairs');
    assert.equal(all7bDigests.size, 20, 'Standard fixture must have 20 distinct per-case-snapshot 7B termsDigests');
    assert.equal(matchingProof.length, 3, 'Only the 3 original baseline cells may match original proof termsDigest');
    assert.deepEqual(matchingProof, [
      `${origId}#1:before`,
      `${origId}#2:before`,
      `${origId}#3:before`,
    ]);
    assert.notEqual(compareObj.pairs[0].after.receipt.termsDigest, proofDigest, 'original candidate cell must not match original proof 7B termsDigest');
    assert.notEqual(compareObj.pairs[3].before.receipt.termsDigest, proofDigest, 'held-out baseline cell must not match original proof 7B termsDigest');
    assert.equal(all7bDigests.has(termsDigest7c), false, 'comparison-level 7C termsDigest must be distinct from every per-case-snapshot 7B termsDigest');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  const refText = fs.readFileSync(path.join(BENCH_SKILL, 'references/correction-comparison.md'), 'utf8');

  // Custodian step must freeze/retain per-case-snapshot 7B termsDigest before trials, verify each trial against that digest, and recheck proof separately
  assert.doesNotMatch(
    refText,
    /retained 7B `termsDigest` for every trial/i,
    'custodian step must not instruct verifying every trial against one retained 7B termsDigest',
  );
  assert.match(
    refText,
    /each case[\s\S]*snapshot pair[\s\S]*`mstack-skill-creator` `freeze`[\s\S]*7B `termsDigest`[\s\S]*before[\s\S]*`verify` against that/i,
    'custodian step must use mstack-skill-creator freeze to compute and retain each case-and-snapshot 7B termsDigest before trials and verify against it',
  );
  assert.match(
    refText,
    /recheck[\s\S]*original[\s\S]*`proof`[\s\S]*separately[\s\S]*original retained 7B `termsDigest`/i,
    'custodian step must recheck original proof separately against original retained 7B termsDigest',
  );
  assert.match(
    refText,
    /60[\s\S]*30 candidate cells[\s\S]*54 held-out cells[\s\S]*20 distinct[\s\S]*3[\s\S]*`proof`/i,
    'reference must state the exact Standard counts (60 cells, 30 candidate, 54 held-out, 20 distinct 7B digests, 3 matching proof)',
  );
  assert.match(
    refText,
    /7B `termsDigest`[\s\S]*distinct from[\s\S]*7C `termsDigest`|7C `termsDigest`[\s\S]*distinct from[\s\S]*7B `termsDigest`/i,
    'reference must distinguish per-case-snapshot 7B termsDigest from comparison-level 7C termsDigest',
  );
  assert.match(
    refText,
    /coordinator writes[\s\S]*independent custodian/i,
    'reference must state coordinator obligations and require an independent custodian when the coordinator writes',
  );

  // Custodian directions must be broken into ordered numbered steps with pre-trial checks before approved trials
  const condStart = refText.indexOf('## Conditions digest, matching method, and custodian verification');
  const freezeStart = refText.indexOf('## Freeze pre-development proof and independent cases');
  assert.ok(condStart >= 0 && freezeStart > condStart, 'conditions and custodian section must precede freeze section');
  const custodianSec = refText.slice(condStart, freezeStart);

  const stepMatches = [...custodianSec.matchAll(/^(\d+)\.\s+\*\*([^\n*]+)\*\*/gm)];
  assert.equal(stepMatches.length, 7, `expected 7 numbered custodian steps, found ${stepMatches.length}`);
  assert.deepEqual(
    stepMatches.map((m) => Number(m[1])),
    [1, 2, 3, 4, 5, 6, 7],
    'custodian steps must be numbered sequentially 1 through 7',
  );
  const stepText = (n) => {
    const start = stepMatches[n - 1].index;
    const end = n < stepMatches.length ? stepMatches[n].index : custodianSec.length;
    return custodianSec.slice(start, end);
  };
  const stepBody = (n) => stepText(n).replace(/^\d+\.\s+\*\*[^\n*]+\*\*\s*/, '');

  assert.match(stepBody(1), /separate user consent|separate user authorization/i, 'step 1 must preserve separate user consent');
  const eligibilityRe = /eligibility[\s\S]*independent handling/i;
  assert.match(stepBody(1), eligibilityRe, 'step 1 must preserve eligibility and independent handling');
  assert.doesNotMatch(
    stepBody(1).replace(/eligibility/gi, ''),
    eligibilityRe,
    'eligibility assertion must fail when eligibility is deleted',
  );
  assert.doesNotMatch(
    stepBody(1).replace(/independent handling/gi, ''),
    eligibilityRe,
    'eligibility assertion must fail when independent handling is deleted',
  );
  assert.match(stepText(2), /60[\s\S]*30 candidate cells[\s\S]*54 held-out cells[\s\S]*20 distinct/i, 'step 2 must confirm Standard counts and 20 distinct pairs');

  const preTrialStep = stepText(3);
  const preTrialBody = stepBody(3);
  const step3Heading = preTrialStep.slice(0, preTrialStep.length - preTrialBody.length);
  const subStepMatches = [...preTrialBody.matchAll(/^ {3}(\d+)\.\s+(.+)$/gm)];
  assert.equal(subStepMatches.length, 5, `expected 5 ordered sub-steps in step 3, found ${subStepMatches.length}`);
  assert.deepEqual(
    subStepMatches.map((m) => Number(m[1])),
    [1, 2, 3, 4, 5],
    'step 3 sub-steps must be numbered sequentially 1 through 5',
  );
  const subStepLines = subStepMatches.map((m) => m[0]);
  const subStepText = (n) => subStepMatches[n - 1][2];
  const orderedSubSteps = subStepLines.join('\n');
  const step3NonOrdered = preTrialStep.replace(/^ {3}\d+\.\s+.+$/gm, '');

  const scanReviewApproveFreezeRe = /`scan-private\.mjs`[\s\S]*exit `0`[\s\S]*user outside every writer context[\s\S]*manually review sanitization[\s\S]*explicit approval[\s\S]*exact full case[\s\S]*graders[\s\S]*snapshot[\s\S]*permissions[\s\S]*before that pair's first freeze[\s\S]*`mstack-skill-creator` `freeze`[\s\S]*repeat both `scan-private\.mjs` and `freeze`/i;
  assert.match(
    orderedSubSteps,
    scanReviewApproveFreezeRe,
    'step 3 ordered sub-steps must require scan, manual sanitization review outside writer context, full-case/graders/snapshot/permissions approval before first freeze, first freeze, and repeat scan+freeze in order',
  );
  assert.doesNotMatch(step3Heading, scanReviewApproveFreezeRe, 'ordered approval assertion must not match step 3 heading');
  assert.doesNotMatch(step3NonOrdered, scanReviewApproveFreezeRe, 'ordered approval assertion must not match heading or explanatory prose without ordered sub-steps');
  for (const [swapIdx, label] of [
    [0, 'sanitization review precedes first scan'],
    [1, 'user approval precedes sanitization review'],
    [2, 'first freeze precedes user approval'],
    [3, 'repeat scan and freeze precedes first freeze'],
  ]) {
    const swapped = [...subStepLines];
    [swapped[swapIdx], swapped[swapIdx + 1]] = [swapped[swapIdx + 1], swapped[swapIdx]];
    assert.doesNotMatch(
      swapped.join('\n'),
      scanReviewApproveFreezeRe,
      `ordered approval assertion must fail when ${label}`,
    );
  }
  for (const [idx, phraseRe, label] of [
    [0, /`scan-private\.mjs`/g, 'first scan'],
    [0, /exit `0`/gi, 'exit 0'],
    [1, /user outside every writer context/gi, 'user outside every writer context'],
    [1, /manually review sanitization/gi, 'manually review sanitization'],
    [2, /explicit approval/gi, 'explicit approval'],
    [2, /exact full case/gi, 'exact full case'],
    [2, /graders/gi, 'graders'],
    [2, /snapshot/gi, 'snapshot'],
    [2, /permissions/gi, 'permissions'],
    [2, /before that pair's first freeze/gi, "before that pair's first freeze"],
    [3, /`mstack-skill-creator` `freeze`/g, 'first freeze'],
    [4, /repeat both `scan-private\.mjs` and `freeze`/gi, 'repeat scan and freeze'],
  ]) {
    const mutatedLines = [...subStepLines];
    mutatedLines[idx] = mutatedLines[idx].replace(phraseRe, '');
    assert.doesNotMatch(
      mutatedLines.join('\n'),
      scanReviewApproveFreezeRe,
      `ordered approval assertion must fail when ${label} is deleted`,
    );
  }

  const blockConflictConsentRe = /block on a role conflict or missing consent/i;
  assert.match(subStepText(3), blockConflictConsentRe, 'step 3 must block on a role conflict or missing consent');
  for (const [phraseRe, label] of [
    [/role conflict/gi, 'role conflict'],
    [/missing consent/gi, 'missing consent'],
  ]) {
    assert.doesNotMatch(
      subStepText(3).replace(phraseRe, ''),
      blockConflictConsentRe,
      `block assertion must fail when ${label} is deleted`,
    );
  }

  const consentFlagsRecordOnlyRe = /`freeze` consent flags \(`authorized`, `sanitized`, `reviewed`\) only record prior approval and do not replace it/i;
  assert.match(subStepText(4), consentFlagsRecordOnlyRe, 'step 3 must state freeze consent flags only record prior approval and do not replace it');
  for (const [phraseRe, label] of [
    [/only record prior approval/gi, 'only record prior approval'],
    [/do not replace it/gi, 'do not replace it'],
  ]) {
    assert.doesNotMatch(
      subStepText(4).replace(phraseRe, ''),
      consentFlagsRecordOnlyRe,
      `consent-flags assertion must fail when ${label} is deleted`,
    );
  }

  const approvalCoversBothFreezesRe = /approval covers the exact case and snapshot contents checked at both freezes\. Any change requires a fresh review and approval, or the run stops/i;
  assert.match(subStepText(5), approvalCoversBothFreezesRe, 'step 3 must tie approval to the exact contents checked at both freezes and require fresh review and approval on any change');
  for (const [phraseRe, label] of [
    [/both freezes/gi, 'both freezes'],
    [/fresh review and approval/gi, 'fresh review and approval'],
    [/or the run stops/gi, 'or the run stops'],
  ]) {
    assert.doesNotMatch(
      subStepText(5).replace(phraseRe, ''),
      approvalCoversBothFreezesRe,
      `approval-scope assertion must fail when ${label} is deleted`,
    );
  }

  assert.match(preTrialBody, /all 20 case and snapshot pairs/i, 'step 3 must cover all 20 case and snapshot pairs before trials');
  assert.match(orderedSubSteps, /`scan-private\.mjs`[\s\S]*`freeze`[\s\S]*repeat[\s\S]*`scan-private\.mjs`[\s\S]*`freeze`/i, 'step 3 must require double privacy scan and double 7B freeze');
  assert.match(preTrialStep, /both privacy scans exit `0`/i, 'step 3 must require both privacy scans to pass');
  assert.match(preTrialStep, /both `freeze` runs emit identical `terms\.caseDigest`, `terms\.snapshotDigest`, and 7B `termsDigest`/i, 'step 3 must require identical digests across both freezes');
  assert.match(preTrialStep, /`terms\.caseDigest` equals `frozen\.cases\[i\]\.caseDigest`/i, 'step 3 must check terms.caseDigest against frozen.cases[i].caseDigest');
  assert.match(
    preTrialStep,
    /`terms\.snapshotDigest` equals `frozen\.baseline` for `before` cells and (?:equals )?`candidate` for `after` cells/i,
    'step 3 must bind terms.snapshotDigest to the proper side (frozen.baseline for before, candidate for after)',
  );
  assert.match(
    preTrialStep,
    /`terms\.skill` equals `frozen\.skill`[\s\S]*`terms\.assertions` equals `frozen\.cases\[i\]\.assertions`[\s\S]*`terms\.contract` equals `frozen\.cases\[i\]\.contract`[\s\S]*7B `termsDigest`/i,
    'step 3 must compare exact skill, assertions, and contract values bound by 7B termsDigest with no separate hashes',
  );
  assert.match(preTrialStep, /no separate hashes/i, 'step 3 must state no separate hashes are used for skill, assertions, and contract');
  assert.match(preTrialStep, /stop before any trial runs if any check/i, 'step 3 must stop before trials if any pre-trial check fails');

  assert.match(stepText(4), /recheck[\s\S]*original[\s\S]*`proof`[\s\S]*separately/i, 'step 4 must recheck original proof separately before trials');
  assert.match(stepText(5), /approved baseline and candidate trials[\s\S]*`gradingDigest`/i, 'step 5 must run approved trials only after pre-trial checks');
  assert.match(stepText(6), /`mstack-skill-creator` `verify`[\s\S]*`passed`/i, 'step 6 must verify 7B receipts and project passed after trials');
  assert.match(stepText(7), /`mstack-benchmark` `compare`[\s\S]*without exposing held-outs to a writer coordinator/i, 'step 7 must run 7C compare privately without exposing held-outs');

  // Rehearsal section must explicitly require an absolute installed skill path
  const rehearsalSec = refText.slice(refText.indexOf('## Runnable offline rehearsal'));
  assert.match(
    rehearsalSec,
    /absolute[\s\S]*path[\s\S]*`mstack-benchmark`[\s\S]*skill folder|absolute[\s\S]*installed `mstack-benchmark` skill/i,
    'rehearsal section must explicitly state that <skill-folder> requires an absolute installed skill path',
  );
});
