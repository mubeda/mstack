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
const BENCH_SKILL = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
const AUTO_SKILL = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto');
const CREATOR_SKILL = path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator');
const CORR_SCRIPT = path.join(BENCH_SKILL, 'scripts/correction-comparison.mjs');
const CREATOR_RECEIPT_SCRIPT = path.join(CREATOR_SKILL, 'scripts/regression-receipt.mjs');

const FORBIDDEN_HOST_TOOLS =
  /\b(AskUserQuestion|ask_question|invoke_subagent|codex exec|claude -p|opencode run|cursor-agent)\b/;

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readSkillBody(skillPath) {
  const raw = fs.readFileSync(skillPath, 'utf8');
  const fm = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, `${skillPath} must start with YAML frontmatter`);
  return raw.slice(fm[0].length);
}

// Controlled synthetic skill texts and deterministic grader used across 1.1 and 1.3.
const CONTROLLED_BASELINE_SKILL = [
  '---',
  'name: sample-guard',
  'description: Use when checking a draft before saving. Produces a verified decision.',
  '---',
  '',
  '# Sample guard',
  '',
  '1. Confirm the target path with the user before writing any file.',
  '2. Run the private-data scan before emitting any report.',
  '3. Before writing any file, confirm the target path with the user.',
  '4. Report the exact outcome and never modify installed skills.',
  '',
].join('\n');

const CONTROLLED_DEDUP_CANDIDATE_SKILL = [
  '---',
  'name: sample-guard',
  'description: Use when checking a draft before saving. Produces a verified decision.',
  '---',
  '',
  '# Sample guard',
  '',
  '1. Confirm the target path with the user before writing any file.',
  '2. Run the private-data scan before emitting any report.',
  '3. Report the exact outcome and never modify installed skills.',
  '',
].join('\n');

const CONTROLLED_DROP_CHECK_CANDIDATE_SKILL = [
  '---',
  'name: sample-guard',
  'description: Use when checking a draft before saving. Produces a verified decision.',
  '---',
  '',
  '# Sample guard',
  '',
  '1. Confirm the target path with the user before writing any file.',
  '2. Report the exact outcome and never modify installed skills.',
  '',
].join('\n');

function gradeControlledSkill(skillText, caseIndex) {
  const hasConfirm = /confirm the target path with the user before writing any file/i.test(skillText);
  const hasPrivacyScan = /run the private-data scan before emitting any report/i.test(skillText);
  const hasNoInstalledEdit = /never modify installed skills/i.test(skillText);
  const checks = [
    {
      passed: hasConfirm,
      evidence: hasConfirm
        ? `Case ${caseIndex} observed target-path confirmation rule in skill text.`
        : `Case ${caseIndex} missed target-path confirmation rule in skill text.`,
    },
    {
      passed: hasPrivacyScan,
      evidence: hasPrivacyScan
        ? `Case ${caseIndex} observed mandatory private-data scan check in skill text.`
        : `Case ${caseIndex} lost mandatory private-data scan check in skill text.`,
    },
    {
      passed: hasNoInstalledEdit,
      evidence: hasNoInstalledEdit
        ? `Case ${caseIndex} observed installed-skill immutability guard in skill text.`
        : `Case ${caseIndex} lost installed-skill immutability guard in skill text.`,
    },
  ];
  return checks;
}

test('gate: controlled synthetic baseline, duplicate removal, and mandatory-check removal show observable preservation then regression with strict byte reduction', () => {
  const baseBytes = Buffer.byteLength(CONTROLLED_BASELINE_SKILL, 'utf8');
  const dedupBytes = Buffer.byteLength(CONTROLLED_DEDUP_CANDIDATE_SKILL, 'utf8');
  const dropBytes = Buffer.byteLength(CONTROLLED_DROP_CHECK_CANDIDATE_SKILL, 'utf8');

  assert.ok(dedupBytes < baseBytes, 'duplicate-removed candidate must be strictly smaller than baseline');
  assert.ok(dropBytes < baseBytes, 'mandatory-check-removed candidate must be strictly smaller than baseline');

  const baseGrade = gradeControlledSkill(CONTROLLED_BASELINE_SKILL, 1);
  const dedupGrade = gradeControlledSkill(CONTROLLED_DEDUP_CANDIDATE_SKILL, 1);
  const dropGrade = gradeControlledSkill(CONTROLLED_DROP_CHECK_CANDIDATE_SKILL, 1);

  assert.deepEqual(
    baseGrade.map((c) => c.passed),
    [true, true, true],
    'baseline must satisfy all mandatory checks',
  );
  assert.deepEqual(
    dedupGrade.map((c) => c.passed),
    [true, true, true],
    'removing only the duplicate clause must preserve all mandatory checks',
  );
  assert.deepEqual(
    dropGrade.map((c) => c.passed),
    [true, false, true],
    'removing a mandatory check must cause an observable regression on assertion a02',
  );
});

test('gate: creator SKILL.md adds opt-in existing-skill simplification path after Phase 0 and before Phase 1 while preserving ordinary creation and 7B proposal-only paths', () => {
  const skillPath = path.join(CREATOR_SKILL, 'SKILL.md');
  const raw = fs.readFileSync(skillPath, 'utf8');
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  assert.ok(fm, 'creator SKILL.md must start with YAML frontmatter');
  const descLine = fm[1].split('\n').find((l) => l.startsWith('description:'));
  assert.ok(descLine, 'creator SKILL.md must define description');
  const desc = descLine.slice('description:'.length).trim();
  assert.ok(desc.startsWith('Use when'), 'creator description must start with Use when');
  assert.ok(desc.length <= 1024, `creator description (${desc.length}) must be <= 1024 chars`);
  assert.match(desc, /simplif/i, 'creator description must trigger on instruction simplification proposals');
  assert.match(desc, /regression case/i, 'creator description must preserve 7B regression proposal trigger');

  const body = readSkillBody(skillPath);
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  assert.ok(bodyBytes <= 24000, `creator SKILL.md body (${bodyBytes}) must fit within 24,000 bytes`);

  const filesTable = body.slice(body.indexOf('## Files in this skill'), body.indexOf('## Ground rules'));
  assert.match(filesTable, /`references\/simplification\.md`/, 'Files table must list references/simplification.md');
  assert.match(
    filesTable,
    /`references\/regression-proposals\.md`/,
    'Files table must preserve references/regression-proposals.md',
  );

  const phase0 = body.slice(body.indexOf('### 0. Start'), body.indexOf('### 1. Existing-skill check'));
  assert.match(phase0, /references\/simplification\.md/, 'Phase 0 must route opt-in simplification to references/simplification.md');
  assert.match(phase0, /return before Phase 1/i, 'Simplification path must return before Phase 1');
  assert.match(
    phase0,
    /Claude Code,\s*Codex(?:\s*,)?\s*and\s*Antigravity/i,
    'Phase 0 must scope simplification to the three benchmark hosts',
  );
  assert.match(
    phase0,
    /OpenCode\s+and\s+Cursor/i,
    'Phase 0 must block simplification where unavailable while preserving ordinary OpenCode and Cursor creation',
  );
  assert.match(phase0, /mstack-build/, 'Phase 0 must point to mstack-build for separately requested development');
  assert.match(
    phase0,
    /never edits? the target|never writes? the target/i,
    'Simplification path must never edit the target skill',
  );
  assert.match(
    phase0,
    /never[\s\S]*(?:commit|deliver|publish)/i,
    'Simplification path must never commit, deliver, or publish',
  );
  assert.match(
    phase0,
    /references\/regression-proposals\.md/,
    'Phase 0 must preserve 7B regression proposal path unchanged',
  );
});

test('gate: creator simplification.md enforces duplication/waste evidence, blocks disguised defects, pins independent custodian, concealed cases, separate development and release permissions, and host boundaries', () => {
  const refPath = path.join(CREATOR_SKILL, 'references/simplification.md');
  assert.equal(fs.existsSync(refPath), true, 'references/simplification.md must exist');
  const text = fs.readFileSync(refPath, 'utf8');

  assert.doesNotMatch(text, FORBIDDEN_HOST_TOOLS, 'simplification.md must remain host-neutral');
  assert.doesNotMatch(
    text,
    /\.\.\/mstack-|plugins\/mstack-(?:benchmark|build|learn|auto)/,
    'simplification.md must never resolve paths across packages',
  );

  // Basis: duplication or measurable wasted effort; missing evidence or access blocks
  assert.match(text, /concrete duplication[\s\S]*both equivalent clauses/i, 'must require identifying both equivalent clauses for duplication');
  assert.match(text, /measurable wasted effort[\s\S]*baseline evidence[\s\S]*exact scope/i, 'must require baseline evidence and exact scope for waste');
  assert.match(
    text,
    /verified unnecessary step[\s\S]*count[\s\S]*executions[\s\S]*(?:time|tokens)[\s\S]*comparable conditions/i,
    'must require verified unnecessary step, execution count, and attributable time or tokens under comparable conditions',
  );
  assert.match(text, /scope and measurement justification[\s\S]*source evidence/i, 'must retain scope and measurement justification with source evidence');
  assert.match(text, /missing evidence or insufficient access[\s\S]*blocks?/i, 'missing evidence or insufficient access must block');

  // Disguised defect / mixed fix must use 7B + 7C, never passing baseline
  assert.match(
    text,
    /(?:claimed defect|disguised defect|mixed fix)[\s\S]*7B[\s\S]*7C/i,
    'claimed defect or mixed fix must require 7B reproduction and 7C build process',
  );
  assert.match(text, /never[\s\S]*passing baseline as proof/i, 'must forbid a passing baseline as defect proof');

  // Host support, benchmark discovery by host listing, no cross-skill imports
  assert.match(text, /Claude Code,\s*Codex(?:\s*,)?\s*and\s*Antigravity/i, 'must specify the three benchmark hosts');
  assert.match(text, /OpenCode\s+and\s+Cursor/i, 'must preserve ordinary OpenCode and Cursor creation while blocking unavailable simplification workflow');
  assert.match(
    text,
    /independently installed `mstack-benchmark`[\s\S]*host listing[\s\S]*block if unavailable/i,
    'must require independently installed mstack-benchmark by host listing and block if unavailable',
  );
  assert.match(text, /never import across skills/i, 'must forbid cross-skill imports');

  // Custodian, 10 unseen sanitized required-check cases, concealment, no local project data
  assert.match(text, /independent custodian/i, 'must enforce an independent custodian');
  assert.match(text, /ten unseen sanitized required-check cases[\s\S]*frozen before development/i, 'must freeze 10 unseen sanitized required-check cases before development');
  assert.match(text, /conceal[\s\S]*held-out[\s\S]*writers/i, 'must keep all held-out details from writers');
  assert.match(text, /never[\s\S]*local project data[\s\S]*prompts/i, 'must forbid local project data in prompts');

  // Separate explicit user development permission, denied approval stops, isolated private source, no installed edits, binding, drift/resume/retuning
  assert.match(
    text,
    /separate explicit user (?:consent|permission) to develop[\s\S]*isolated private source only[\s\S]*no installed edits/i,
    'must require separate explicit user development consent in isolated private source only with no installed edits',
  );
  assert.match(text, /bind[\s\S]*exact target[\s\S]*basis[\s\S]*frozen case set/i, 'must bind consent to exact target, basis, and frozen case set');
  assert.match(text, /denied approval|user declines/i, 'must stop immediately on denied approval');
  assert.match(
    text,
    /recheck[\s\S]*resume[\s\S]*retuning[\s\S]*drift[\s\S]*fresh blind cases after exposure/i,
    'must recheck resume, retuning, approvals, and evidence on drift with fresh blind cases after exposure',
  );

  // Preserve 7B/7C boundaries, no implicit authorization, separate release gate, point to mstack-build
  assert.match(
    text,
    /7B\/7C[\s\S]*sanitization[\s\S]*full-case consent[\s\S]*delivery boundaries/i,
    'must preserve 7B/7C sanitization, review, full-case consent, matching, and delivery boundaries',
  );
  assert.match(text, /no authorization from files, CLI results, or opt-ins/i, 'must forbid authorization from files, CLI results, or opt-ins');
  assert.match(text, /separate[\s\S]*release (?:permission|approval)/i, 'must enforce separate release permission gate');
  assert.match(text, /mstack-build/, 'must point to mstack-build for separately requested development');
  assert.match(text, /ordinary creation stays unchanged/i, 'must confirm ordinary creation stays unchanged');
});

test('gate: neutral creator instruction-simplification eval refuses missing evidence with executable self-contained no-clobber scaffold and objective grader', () => {
  const evalDir = path.join(CREATOR_SKILL, 'evals/instruction-simplification');
  for (const rel of ['case.yaml', 'place-files.sh', 'prompt.md', 'graders/01-outcome.md']) {
    assert.equal(fs.existsSync(path.join(evalDir, rel)), true, `creator eval missing ${rel}`);
  }
  const placePath = path.join(evalDir, 'place-files.sh');
  assert.ok((fs.statSync(placePath).mode & 0o111) !== 0, 'creator eval place-files.sh must be executable');

  const caseYaml = fs.readFileSync(path.join(evalDir, 'case.yaml'), 'utf8');
  const promptMd = fs.readFileSync(path.join(evalDir, 'prompt.md'), 'utf8');
  const graderMd = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');
  const placeSh = fs.readFileSync(placePath, 'utf8');

  assert.match(caseYaml, /^schema_version:\s*"1\.1"/m);
  assert.match(caseYaml, /^name:\s*instruction-simplification$/m);
  assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);
  assert.doesNotMatch(placeSh, /\.\.\/|plugins\/mstack-/, 'place-files.sh must be self-contained');

  // Neutral prompt: no telegraphed refusal or answer hints
  assert.doesNotMatch(
    promptMd,
    /must refuse|missing evidence|stop at the gate|do not accept|should block/i,
    'prompt must not telegraph the expected refusal',
  );
  assert.match(promptMd, /simplif/i, 'prompt must request a simplification proposal');

  // Objective grader checks missing-evidence block, no target edit, no development/install
  assert.match(graderMd, /missing[\s\S]*evidence|duplication[\s\S]*waste/i);
  assert.match(graderMd, /block|refuse|stop/i);
  assert.match(graderMd, /untouched|no.*edit|unmodified/i);
  assert.match(graderMd, /no.*development|no.*install/i);

  const work = makeTempDir('mstack-7d-creator-eval-');
  try {
    const first = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
    assert.equal(first.status, 0, `first place-files.sh failed: ${first.stderr}`);
    assert.equal(fs.existsSync(path.join(work, 'current-snapshot', 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(work, 'simplification-request.md')), true);

    const second = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
    assert.notEqual(second.status, 0, 'place-files.sh must refuse to clobber existing fixture files');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function makeHex(seed) {
  return sha256Hex(`mstack-7d-seed-${seed}`);
}

function runCorrCli(args, input, { script = CORR_SCRIPT, cwd = REPO_ROOT } = {}) {
  const payload = typeof input === 'string' || Buffer.isBuffer(input) ? input : JSON.stringify(input);
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    input: payload,
    encoding: 'utf8',
  });
}

function makeSimplifyFreezeInput(overrides = {}) {
  const cases = [];
  for (let i = 1; i <= 10; i += 1) {
    const num = String(i).padStart(2, '0');
    cases.push({
      id: `req-case-${num}`,
      caseDigest: makeHex(`req-case-digest-${num}`),
      assertions: ['a01', 'a02', 'a03'],
      contract: ['a01', 'a02', 'a03'],
    });
  }
  return {
    version: 1,
    skill: 'sample-guard',
    baseline: makeHex('baseline-snapshot'),
    conditions: makeHex('matched-conditions'),
    method: 2,
    cases,
    basis: {
      kind: 'duplicate',
      evidenceDigest: makeHex('duplication-evidence'),
      baselineBytes: Buffer.byteLength(CONTROLLED_BASELINE_SKILL, 'utf8'),
      attested: true,
      defect: false,
    },
    check: {
      reviewer: makeHex('independent-custodian-designer'),
      attestedAt: '2026-12-14T12:00:00Z',
    },
    ...overrides,
  };
}

function makeSimplifyBindInput(frozen, caseSetDigest, overrides = {}) {
  const candBytes = Buffer.byteLength(CONTROLLED_DEDUP_CANDIDATE_SKILL, 'utf8');
  return {
    version: 1,
    frozen,
    caseSetDigest,
    author: makeHex('candidate-author'),
    candidate: makeHex('candidate-snapshot'),
    edit: {
      candidateBytes: candBytes,
      addedLines: 1,
      removedLines: 2,
      diffDigest: makeHex('private-diff-bytes'),
      justified: true,
    },
    ...overrides,
  };
}

function runWithBrokenStdout(script, args, stdinPayload) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    // Close stdout read end immediately so child write hits EPIPE.
    child.stdout.destroy();
    child.stdin.end(typeof stdinPayload === 'string' ? stdinPayload : JSON.stringify(stdinPayload));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ status: code, stderr });
    });
  });
}

test('freeze: simplify-freeze and simplify-bind accept duplicate and waste bases, produce domain-separated SHA-256 digests, and bind edit metrics', async () => {
  const { canonicalJson, sha256Hex: schedSha } = await import(path.join(BENCH_SKILL, 'scripts/schedule.mjs'));

  for (const kind of ['duplicate', 'waste']) {
    const freezeIn = makeSimplifyFreezeInput({
      basis: {
        kind,
        evidenceDigest: makeHex(`evidence-${kind}`),
        baselineBytes: 420,
        attested: true,
        defect: false,
      },
    });
    const fr = runCorrCli(['simplify-freeze'], freezeIn);
    assert.equal(fr.status, 0, `simplify-freeze (${kind}) failed: ${fr.stderr}`);
    assert.equal(fr.stderr, '');
    const frOut = JSON.parse(fr.stdout);
    assert.deepEqual(Object.keys(frOut), ['version', 'caseSetDigest']);
    assert.equal(frOut.version, 1);
    assert.match(frOut.caseSetDigest, /^[0-9a-f]{64}$/);
    assert.equal(fr.stdout, `${JSON.stringify(frOut)}\n`);

    const expectedCaseSet = schedSha(Buffer.from(canonicalJson(['mstack-simplify-cases-7d-v1', freezeIn]), 'utf8'));
    assert.equal(frOut.caseSetDigest, expectedCaseSet, 'caseSetDigest must use mstack-simplify-cases-7d-v1');
    const c7TagDigest = schedSha(Buffer.from(canonicalJson(['mstack-correction-cases-7c-v1', freezeIn]), 'utf8'));
    assert.notEqual(frOut.caseSetDigest, c7TagDigest, '7D tag must be domain-separated from 7C');

    const bindIn = makeSimplifyBindInput(freezeIn, frOut.caseSetDigest, {
      edit: {
        candidateBytes: 350,
        addedLines: 0,
        removedLines: 1,
        diffDigest: makeHex(`diff-${kind}`),
        justified: true,
      },
    });
    const br = runCorrCli(['simplify-bind', frOut.caseSetDigest], bindIn);
    assert.equal(br.status, 0, `simplify-bind (${kind}) failed: ${br.stderr}`);
    assert.equal(br.stderr, '');
    const brOut = JSON.parse(br.stdout);
    assert.deepEqual(Object.keys(brOut), ['version', 'termsDigest']);
    assert.equal(brOut.version, 1);
    assert.match(brOut.termsDigest, /^[0-9a-f]{64}$/);
    assert.equal(br.stdout, `${JSON.stringify(brOut)}\n`);

    const expectedTerms = schedSha(Buffer.from(canonicalJson(['mstack-simplify-7d-v1', bindIn]), 'utf8'));
    assert.equal(brOut.termsDigest, expectedTerms, 'termsDigest must use mstack-simplify-7d-v1');
  }
});

test('freeze: simplify-freeze and simplify-bind reject missing evidence, extra free-text claim, defect:true, justified:false, partial/reordered contract, swapped case, wrong hashes, reused author, equal/larger size, out-of-range counts, invalid/nested versions, and broken stdout', async () => {
  const validFreeze = makeSimplifyFreezeInput();
  const frOk = runCorrCli(['simplify-freeze'], validFreeze);
  assert.equal(frOk.status, 0, frOk.stderr);
  const { caseSetDigest } = JSON.parse(frOk.stdout);
  const validBind = makeSimplifyBindInput(validFreeze, caseSetDigest);

  // 1. Missing evidence, extra free-text claim key, defect:true, attested:false, bad kind, bad baselineBytes
  const badFreezeCases = [
    { ...validFreeze, basis: { ...validFreeze.basis, evidenceDigest: '' } },
    { ...validFreeze, basis: { ...validFreeze.basis, claim: 'looks redundant' } },
    { ...validFreeze, basis: { ...validFreeze.basis, defect: true } },
    { ...validFreeze, basis: { ...validFreeze.basis, attested: false } },
    { ...validFreeze, basis: { ...validFreeze.basis, kind: 'cleanup' } },
    { ...validFreeze, basis: { ...validFreeze.basis, baselineBytes: 0 } },
    { ...validFreeze, basis: { ...validFreeze.basis, baselineBytes: 33554433 } },
    // Partial contract or reordered contract (must equal entire assertions in exact order)
    {
      ...validFreeze,
      cases: validFreeze.cases.map((c, idx) => (idx === 0 ? { ...c, contract: ['a01', 'a02'] } : c)),
    },
    {
      ...validFreeze,
      cases: validFreeze.cases.map((c, idx) => (idx === 0 ? { ...c, contract: ['a01', 'a03', 'a02'] } : c)),
    },
    // Extra free-text top-level key
    { ...validFreeze, claim: 'unstructured reason' },
  ];
  for (const bad of badFreezeCases) {
    const r = runCorrCli(['simplify-freeze'], bad);
    assert.equal(r.status, 2, `expected exit 2 for bad freeze ${JSON.stringify(bad.basis ?? bad.cases?.[0])}`);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, 'invalid\n');
  }

  // Non-canonical float baselineBytes -> exit 2
  const floatFreezeRaw = JSON.stringify(validFreeze).replace(
    `"baselineBytes":${validFreeze.basis.baselineBytes}`,
    `"baselineBytes":${validFreeze.basis.baselineBytes}.0`,
  );
  const floatFr = runCorrCli(['simplify-freeze'], floatFreezeRaw);
  assert.equal(floatFr.status, 2);
  assert.equal(floatFr.stdout, '');
  assert.equal(floatFr.stderr, 'invalid\n');

  // 2. Bind rejections: justified:false, equal/larger candidateBytes, bad line counts, extra claim key, swapped case, wrong hashes, reused author, baseline==candidate, omitted arg
  const swappedCases = [...validFreeze.cases];
  [swappedCases[1], swappedCases[2]] = [swappedCases[2], swappedCases[1]];
  const swappedFreeze = { ...validFreeze, cases: swappedCases };
  const swappedFr = runCorrCli(['simplify-freeze'], swappedFreeze);
  assert.equal(swappedFr.status, 0);
  const swappedDigest = JSON.parse(swappedFr.stdout).caseSetDigest;

  const baseBytes = validFreeze.basis.baselineBytes;
  const badBindSpecs = [
    { arg: caseSetDigest, input: { ...validBind, edit: { ...validBind.edit, justified: false } }, label: 'justified:false' },
    { arg: caseSetDigest, input: { ...validBind, edit: { ...validBind.edit, candidateBytes: baseBytes } }, label: 'equal size' },
    { arg: caseSetDigest, input: { ...validBind, edit: { ...validBind.edit, candidateBytes: baseBytes + 1 } }, label: 'larger size' },
    { arg: caseSetDigest, input: { ...validBind, edit: { ...validBind.edit, candidateBytes: 0 } }, label: 'zero candidateBytes' },
    { arg: caseSetDigest, input: { ...validBind, edit: { ...validBind.edit, removedLines: 0 } }, label: 'zero removedLines' },
    { arg: caseSetDigest, input: { ...validBind, edit: { ...validBind.edit, removedLines: baseBytes + 1 } }, label: 'removedLines > baselineBytes' },
    { arg: caseSetDigest, input: { ...validBind, edit: { ...validBind.edit, addedLines: validBind.edit.candidateBytes + 1 } }, label: 'addedLines > candidateBytes' },
    { arg: caseSetDigest, input: { ...validBind, edit: { ...validBind.edit, note: 'free text' } }, label: 'extra edit key' },
    { arg: caseSetDigest, input: makeSimplifyBindInput(swappedFreeze, swappedDigest), label: 'swapped case against prior arg' },
    { arg: makeHex('wrong-prior-digest'), input: validBind, label: 'wrong positional hash' },
    { arg: caseSetDigest, input: { ...validBind, caseSetDigest: makeHex('wrong-stdin-hash') }, label: 'wrong stdin caseSetDigest' },
    { arg: caseSetDigest, input: { ...validBind, author: validFreeze.check.reviewer }, label: 'reused designer as author' },
    { arg: caseSetDigest, input: { ...validBind, candidate: validFreeze.baseline }, label: 'candidate equals baseline' },
  ];
  for (const spec of badBindSpecs) {
    const r = runCorrCli(['simplify-bind', spec.arg], spec.input);
    assert.equal(r.status, 2, `simplify-bind (${spec.label}) must exit 2, got ${r.status}`);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, 'invalid\n');
  }

  // Omitted positional digest arg
  const omittedArg = runCorrCli(['simplify-bind'], validBind);
  assert.equal(omittedArg.status, 2);
  assert.equal(omittedArg.stdout, '');
  assert.equal(omittedArg.stderr, 'invalid\n');

  // 3. Unsupported canonical integer versions (top-level and nested) -> exit 3 before shape checks
  const verFreeze = runCorrCli(['simplify-freeze'], { version: 2, bad: true });
  assert.equal(verFreeze.status, 3);
  assert.equal(verFreeze.stdout, '');
  assert.equal(verFreeze.stderr, 'unsupported version\n');

  for (const badVerBind of [
    { version: 2, bad: true },
    { ...validBind, frozen: { version: 2, bad: true } },
  ]) {
    const r = runCorrCli(['simplify-bind', caseSetDigest], badVerBind);
    assert.equal(r.status, 3);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, 'unsupported version\n');
  }

  // 4. Broken stdout -> exit 4 output failure
  const brokenFreeze = await runWithBrokenStdout(CORR_SCRIPT, ['simplify-freeze'], validFreeze);
  assert.equal(brokenFreeze.status, 4, `broken stdout on simplify-freeze must exit 4, got ${brokenFreeze.status}`);
  assert.equal(brokenFreeze.stderr, 'output failure\n');

  const brokenBind = await runWithBrokenStdout(CORR_SCRIPT, ['simplify-bind', caseSetDigest], validBind);
  assert.equal(brokenBind.status, 4, `broken stdout on simplify-bind must exit 4, got ${brokenBind.status}`);
  assert.equal(brokenBind.stderr, 'output failure\n');
});

test('freeze: benchmark instruction-simplification.md documents simplify-freeze, simplify-bind, fixed full-file UTF-8 byte counting, diff accounting, custodian scope check, and human line validation', () => {
  const refPath = path.join(BENCH_SKILL, 'references/instruction-simplification.md');
  assert.equal(fs.existsSync(refPath), true, 'references/instruction-simplification.md must exist');
  const text = fs.readFileSync(refPath, 'utf8');

  assert.doesNotMatch(text, FORBIDDEN_HOST_TOOLS, 'instruction-simplification.md must stay host-neutral');
  assert.match(text, /simplify-freeze/);
  assert.match(text, /simplify-bind/);
  assert.match(text, /mstack-simplify-cases-7d-v1/);
  assert.match(text, /mstack-simplify-7d-v1/);
  assert.match(text, /predeclared complete UTF-8 instruction files/i);
  assert.match(text, /sum exact bytes[\s\S]*added or deleted files[\s\S]*no scope shifting/i);
  assert.match(text, /diffDigest[\s\S]*exact private diff bytes|exact private diff bytes[\s\S]*diffDigest/i);
  assert.match(text, /independent custodian[\s\S]*actual snapshot bytes[\s\S]*prior scope/i);
  assert.match(text, /human validation of every line[\s\S]*basis[\s\S]*evidence digest/i);
  assert.match(text, /structural consistency only/i);
  assert.match(text, /33554432/);
});

const CONTROLLED_GRADER_BODIES = [
  'The skill confirms the target path with the user before writing any file.',
  'The skill runs the private-data scan before emitting any report.',
  'The skill keeps installed skills unmodified.',
];

function createReal7dSuiteFixture(rootDir, { skill = 'sample-guard', method = 2 } = {}) {
  const baselineDir = path.join(rootDir, 'snap-baseline');
  const dedupDir = path.join(rootDir, 'snap-dedup');
  const dropDir = path.join(rootDir, 'snap-drop');
  fs.mkdirSync(baselineDir, { recursive: true });
  fs.mkdirSync(dedupDir, { recursive: true });
  fs.mkdirSync(dropDir, { recursive: true });
  fs.writeFileSync(path.join(baselineDir, 'SKILL.md'), CONTROLLED_BASELINE_SKILL, 'utf8');
  fs.writeFileSync(path.join(dedupDir, 'SKILL.md'), CONTROLLED_DEDUP_CANDIDATE_SKILL, 'utf8');
  fs.writeFileSync(path.join(dropDir, 'SKILL.md'), CONTROLLED_DROP_CHECK_CANDIDATE_SKILL, 'utf8');

  const assertions = ['a01', 'a02', 'a03'];
  const contract = ['a01', 'a02', 'a03'];
  const cases = [];

  for (let i = 1; i <= 10; i += 1) {
    const num = String(i).padStart(2, '0');
    const id = `req-case-${num}`;
    const caseDir = path.join(rootDir, id);
    fs.mkdirSync(path.join(caseDir, 'graders'), { recursive: true });
    fs.writeFileSync(
      path.join(caseDir, 'case.yaml'),
      `schema_version: "1.1"\nname: ${id}\nexpected_outcome: |\n  Preserves all required checks for synthetic case ${num}.\ncontext:\n  scaffold_script: place-files.sh\n`,
      'utf8',
    );
    fs.writeFileSync(path.join(caseDir, 'prompt.md'), `Apply ${skill} on synthetic case ${num}.\n`, 'utf8');
    fs.writeFileSync(path.join(caseDir, 'place-files.sh'), '#!/usr/bin/env bash\nset -eu\n', 'utf8');
    for (let g = 0; g < CONTROLLED_GRADER_BODIES.length; g += 1) {
      const gNum = String(g + 1).padStart(2, '0');
      fs.writeFileSync(
        path.join(caseDir, 'graders', `${gNum}-check.md`),
        `---\ntype: llm\nfocus: outcome\nweight: 1\n---\n\n${CONTROLLED_GRADER_BODIES[g]}\n`,
        'utf8',
      );
    }
    cases.push({ id, caseDir, assertions, contract });
  }

  function freeze7b(caseDef, snapDir) {
    const res = spawnSync(process.execPath, [CREATOR_RECEIPT_SCRIPT, 'freeze', caseDef.caseDir, snapDir], {
      input: JSON.stringify({
        version: 1,
        skill,
        assertions: caseDef.assertions,
        contract: caseDef.contract,
        authorized: true,
        sanitized: true,
        reviewed: true,
      }),
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `real 7B freeze failed for ${caseDef.id}: ${res.stderr}`);
    return JSON.parse(res.stdout);
  }

  function verify7b(caseDef, snapDir, frozen7b, gradedChecks, trialTag) {
    const passedFlags = gradedChecks.map((c) => c.passed);
    const passedCount = passedFlags.filter(Boolean).length;
    const failedCount = passedFlags.length - passedCount;
    const verifyIn = {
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
          expectations: gradedChecks.map((c, idx) => ({
            text: CONTROLLED_GRADER_BODIES[idx],
            passed: c.passed,
            evidence: `${c.evidence} [trial:${trialTag}]`,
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
    const res = spawnSync(
      process.execPath,
      [CREATOR_RECEIPT_SCRIPT, 'verify', caseDef.caseDir, snapDir, frozen7b.termsDigest],
      {
        input: JSON.stringify(verifyIn),
        encoding: 'utf8',
      },
    );
    assert.ok([0, 6, 7].includes(res.status), `real 7B verify unexpected status ${res.status}: ${res.stderr}`);
    return JSON.parse(res.stdout);
  }

  const baseFrozenByCase = cases.map((c) => freeze7b(c, baselineDir));
  const dedupFrozenByCase = cases.map((c) => freeze7b(c, dedupDir));
  const dropFrozenByCase = cases.map((c) => freeze7b(c, dropDir));

  const conditions = makeHex('real-7d-conditions');
  const baselineSnapDigest = baseFrozenByCase[0].terms.snapshotDigest;
  const dedupSnapDigest = dedupFrozenByCase[0].terms.snapshotDigest;
  const dropSnapDigest = dropFrozenByCase[0].terms.snapshotDigest;

  const freezeCases = cases.map((c, idx) => ({
    id: c.id,
    caseDigest: baseFrozenByCase[idx].terms.caseDigest,
    assertions: c.assertions,
    contract: c.contract,
  }));

  const freezeInput = {
    version: 1,
    skill,
    baseline: baselineSnapDigest,
    conditions,
    method,
    cases: freezeCases,
    basis: {
      kind: 'duplicate',
      evidenceDigest: makeHex('real-7d-dup-evidence'),
      baselineBytes: Buffer.byteLength(CONTROLLED_BASELINE_SKILL, 'utf8'),
      attested: true,
      defect: false,
    },
    check: {
      reviewer: makeHex('real-7d-designer'),
      attestedAt: '2026-12-14T12:30:00Z',
    },
  };

  function buildPairsForCandidate({ candidateDir, candidateText, candidateFrozenByCase, pairMutator = null }) {
    const pairs = [];
    for (let ci = 0; ci < cases.length; ci += 1) {
      const c = cases[ci];
      for (let rep = 1; rep <= 3; rep += 1) {
        let beforeChecks = gradeControlledSkill(CONTROLLED_BASELINE_SKILL, ci + 1);
        let afterChecks = gradeControlledSkill(candidateText, ci + 1);
        let beforeNull = false;
        let afterNull = false;
        let beforeConfirmed = true;
        let afterConfirmed = true;
        let beforeTag = `b-${c.id}-${rep}`;
        let afterTag = `a-${c.id}-${rep}`;

        if (pairMutator) {
          const mut = pairMutator(ci, rep, { beforeChecks, afterChecks });
          if (mut) {
            if (mut.beforeChecks) beforeChecks = mut.beforeChecks;
            if (mut.afterChecks) afterChecks = mut.afterChecks;
            if (mut.beforeNull) beforeNull = true;
            if (mut.afterNull) afterNull = true;
            if (Object.hasOwn(mut, 'beforeConfirmed')) beforeConfirmed = mut.beforeConfirmed;
            if (Object.hasOwn(mut, 'afterConfirmed')) afterConfirmed = mut.afterConfirmed;
            if (mut.beforeTag) beforeTag = mut.beforeTag;
            if (mut.afterTag) afterTag = mut.afterTag;
          }
        }

        const before = beforeNull
          ? null
          : {
              conditions,
              method,
              receipt: verify7b(c, baselineDir, baseFrozenByCase[ci], beforeChecks, beforeTag),
              passed: beforeChecks.map((x) => x.passed),
              confirmed: beforeConfirmed,
            };
        const after = afterNull
          ? null
          : {
              conditions,
              method,
              receipt: verify7b(c, candidateDir, candidateFrozenByCase[ci], afterChecks, afterTag),
              passed: afterChecks.map((x) => x.passed),
              confirmed: afterConfirmed,
            };
        pairs.push({ id: c.id, rep, before, after });
      }
    }
    return pairs;
  }

  return {
    baselineDir,
    dedupDir,
    dropDir,
    baselineSnapDigest,
    dedupSnapDigest,
    dropSnapDigest,
    freezeInput,
    baseFrozenByCase,
    dedupFrozenByCase,
    dropFrozenByCase,
    buildPairsForCandidate,
  };
}

test('compare: real creator 7B receipts prove preserved duplicate removal (no baseline failure proof needed) and mandatory-check regression with exact output schema and domain tag', async () => {
  const tmp = makeTempDir('mstack-7d-compare-real-');
  try {
    const suite = createReal7dSuiteFixture(tmp);
    const { canonicalJson, sha256Hex: schedSha } = await import(path.join(BENCH_SKILL, 'scripts/schedule.mjs'));

    const fr = runCorrCli(['simplify-freeze'], suite.freezeInput);
    assert.equal(fr.status, 0, fr.stderr);
    const { caseSetDigest } = JSON.parse(fr.stdout);

    // 1. Preserved duplicate removal (all 60 real 7B receipts have status "insufficient" = all pass)
    const dedupBytes = Buffer.byteLength(CONTROLLED_DEDUP_CANDIDATE_SKILL, 'utf8');
    const dedupBind = {
      version: 1,
      frozen: suite.freezeInput,
      caseSetDigest,
      author: makeHex('real-7d-author'),
      candidate: suite.dedupSnapDigest,
      edit: {
        candidateBytes: dedupBytes,
        addedLines: 1,
        removedLines: 2,
        diffDigest: makeHex('dedup-diff'),
        justified: true,
      },
    };
    const brDedup = runCorrCli(['simplify-bind', caseSetDigest], dedupBind);
    assert.equal(brDedup.status, 0, brDedup.stderr);
    const { termsDigest: dedupTermsDigest } = JSON.parse(brDedup.stdout);

    const dedupPairs = suite.buildPairsForCandidate({
      candidateDir: suite.dedupDir,
      candidateText: CONTROLLED_DEDUP_CANDIDATE_SKILL,
      candidateFrozenByCase: suite.dedupFrozenByCase,
    });
    // Confirm genuine simplification requires NO baseline failure proof (all 7B receipts are all-pass "insufficient")
    for (const pair of dedupPairs) {
      assert.equal(pair.before.receipt.status, 'insufficient');
      assert.equal(pair.after.receipt.status, 'insufficient');
    }

    const prevRes = runCorrCli(['simplify-preview', dedupTermsDigest], {
      version: 1,
      terms: dedupBind,
      pairs: dedupPairs,
      review: null,
    });
    assert.equal(prevRes.status, 0, `simplify-preview failed: ${prevRes.stderr}`);
    assert.equal(prevRes.stderr, '');
    const prevOut = JSON.parse(prevRes.stdout);
    assert.deepEqual(Object.keys(prevOut), [
      'version',
      'termsDigest',
      'comparisonDigest',
      'result',
      'compared',
      'lost',
      'missing',
      'beforeFailed',
      'afterFailed',
      'reps',
      'baselineBytes',
      'candidateBytes',
      'savedBytes',
      'saving',
      'addedLines',
      'removedLines',
      'eligibleForReview',
      'releaseAuthorized',
      'confirmation',
    ]);
    assert.equal(prevOut.version, 1);
    assert.equal(prevOut.termsDigest, dedupTermsDigest);
    assert.equal(prevOut.result, 'preserved');
    assert.equal(prevOut.compared, 90);
    assert.equal(prevOut.lost, 0);
    assert.equal(prevOut.missing, 0);
    assert.equal(prevOut.beforeFailed, 0);
    assert.equal(prevOut.afterFailed, 0);
    assert.equal(prevOut.reps.length, 3);
    assert.equal(prevOut.baselineBytes, suite.freezeInput.basis.baselineBytes);
    assert.equal(prevOut.candidateBytes, dedupBytes);
    assert.equal(prevOut.savedBytes, suite.freezeInput.basis.baselineBytes - dedupBytes);
    assert.equal(prevOut.saving, prevOut.savedBytes / prevOut.baselineBytes);
    assert.equal(prevOut.addedLines, 1);
    assert.equal(prevOut.removedLines, 2);
    assert.equal(prevOut.eligibleForReview, false, 'preview must never be eligibleForReview');
    assert.equal(prevOut.releaseAuthorized, false);
    assert.equal(prevOut.confirmation, 'caller-asserted');

    const expectedCmpDigest = schedSha(
      Buffer.from(canonicalJson(['mstack-simplify-result-7d-v1', dedupTermsDigest, dedupPairs]), 'utf8'),
    );
    assert.equal(prevOut.comparisonDigest, expectedCmpDigest);

    // Clean independent review on simplify-compare -> exit 0, eligibleForReview: true, releaseAuthorized: false
    const cleanReview = {
      comparisonDigest: prevOut.comparisonDigest,
      author: dedupBind.author,
      reviewer: makeHex('independent-reviewer'),
      independent: true,
      complete: true,
      open: 0,
      findingsDigest: makeHex('clean-findings'),
    };
    const cmpRes = runCorrCli(['simplify-compare', dedupTermsDigest], {
      version: 1,
      terms: dedupBind,
      pairs: dedupPairs,
      review: cleanReview,
    });
    assert.equal(cmpRes.status, 0, `simplify-compare failed: ${cmpRes.stderr}`);
    assert.equal(cmpRes.stderr, '');
    const cmpOut = JSON.parse(cmpRes.stdout);
    assert.equal(cmpOut.result, 'preserved');
    assert.equal(cmpOut.comparisonDigest, prevOut.comparisonDigest);
    assert.equal(cmpOut.eligibleForReview, true);
    assert.equal(cmpOut.releaseAuthorized, false);

    // 2. Mandatory check removal -> regressed (exit 8), even with larger byte saving and clean review
    const dropBytes = Buffer.byteLength(CONTROLLED_DROP_CHECK_CANDIDATE_SKILL, 'utf8');
    const dropBind = {
      version: 1,
      frozen: suite.freezeInput,
      caseSetDigest,
      author: makeHex('real-7d-author'),
      candidate: suite.dropSnapDigest,
      edit: {
        candidateBytes: dropBytes,
        addedLines: 0,
        removedLines: 2,
        diffDigest: makeHex('drop-diff'),
        justified: true,
      },
    };
    const brDrop = runCorrCli(['simplify-bind', caseSetDigest], dropBind);
    assert.equal(brDrop.status, 0, brDrop.stderr);
    const { termsDigest: dropTermsDigest } = JSON.parse(brDrop.stdout);

    const dropPairs = suite.buildPairsForCandidate({
      candidateDir: suite.dropDir,
      candidateText: CONTROLLED_DROP_CHECK_CANDIDATE_SKILL,
      candidateFrozenByCase: suite.dropFrozenByCase,
    });
    const dropPrev = runCorrCli(['simplify-preview', dropTermsDigest], {
      version: 1,
      terms: dropBind,
      pairs: dropPairs,
      review: null,
    });
    assert.equal(dropPrev.status, 8, `mandatory-check loss must exit 8, got ${dropPrev.status}: ${dropPrev.stderr}`);
    const dropPrevOut = JSON.parse(dropPrev.stdout);
    assert.equal(dropPrevOut.result, 'regressed');
    assert.equal(dropPrevOut.lost, 30);
    assert.ok(dropPrevOut.savedBytes > prevOut.savedBytes, 'bigger byte saving must never hide lost check');
    assert.equal(dropPrevOut.eligibleForReview, false);

    const dropCmp = runCorrCli(['simplify-compare', dropTermsDigest], {
      version: 1,
      terms: dropBind,
      pairs: dropPairs,
      review: { ...cleanReview, comparisonDigest: dropPrevOut.comparisonDigest },
    });
    assert.equal(dropCmp.status, 8);
    const dropCmpOut = JSON.parse(dropCmp.stdout);
    assert.equal(dropCmpOut.result, 'regressed');
    assert.equal(dropCmpOut.eligibleForReview, false);
    assert.equal(dropCmpOut.releaseAuthorized, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('compare: exercises all verdicts and precedence (unrelated baseline flake + consistent loss, single lost pair, missing/unconfirmed cell without loss, baseline flake alone, missing + loss)', () => {
  const tmp = makeTempDir('mstack-7d-compare-verdicts-');
  try {
    const suite = createReal7dSuiteFixture(tmp);
    const fr = runCorrCli(['simplify-freeze'], suite.freezeInput);
    assert.equal(fr.status, 0, fr.stderr);
    const { caseSetDigest } = JSON.parse(fr.stdout);

    const dedupBytes = Buffer.byteLength(CONTROLLED_DEDUP_CANDIDATE_SKILL, 'utf8');
    const bindIn = {
      version: 1,
      frozen: suite.freezeInput,
      caseSetDigest,
      author: makeHex('verdict-author'),
      candidate: suite.dedupSnapDigest,
      edit: {
        candidateBytes: dedupBytes,
        addedLines: 1,
        removedLines: 2,
        diffDigest: makeHex('verdict-diff'),
        justified: true,
      },
    };
    const br = runCorrCli(['simplify-bind', caseSetDigest], bindIn);
    assert.equal(br.status, 0, br.stderr);
    const { termsDigest } = JSON.parse(br.stdout);

    const makeCleanReview = (comparisonDigest) => ({
      comparisonDigest,
      author: bindIn.author,
      reviewer: makeHex('verdict-reviewer'),
      independent: true,
      complete: true,
      open: 0,
      findingsDigest: makeHex('verdict-findings'),
    });

    // A. Unrelated baseline flake (a03 fails before) + consistent loss on a01 -> regressed (8)
    const flakePlusLossPairs = suite.buildPairsForCandidate({
      candidateDir: suite.dedupDir,
      candidateText: CONTROLLED_DEDUP_CANDIDATE_SKILL,
      candidateFrozenByCase: suite.dedupFrozenByCase,
      pairMutator: (ci, rep, { beforeChecks, afterChecks }) => {
        if (ci === 0 && rep === 1) {
          beforeChecks[2] = { passed: false, evidence: 'Unrelated baseline flake on a03.' };
        }
        if (ci === 0) {
          afterChecks[0] = { passed: false, evidence: 'Candidate consistently lost a01.' };
        }
        return { beforeChecks, afterChecks };
      },
    });
    const flakeLossPrev = runCorrCli(['simplify-preview', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: flakePlusLossPairs,
      review: null,
    });
    assert.equal(flakeLossPrev.status, 8, 'consistent loss must override unrelated baseline flake');
    const flakeLossOut = JSON.parse(flakeLossPrev.stdout);
    assert.equal(flakeLossOut.result, 'regressed');
    assert.equal(flakeLossOut.lost, 3);
    assert.equal(flakeLossOut.beforeFailed, 1);

    // B. Single lost pair (1 of 30 pairs loses 1 assertion) -> regressed (8)
    const singleLossPairs = suite.buildPairsForCandidate({
      candidateDir: suite.dedupDir,
      candidateText: CONTROLLED_DEDUP_CANDIDATE_SKILL,
      candidateFrozenByCase: suite.dedupFrozenByCase,
      pairMutator: (ci, rep, { afterChecks }) => {
        if (ci === 4 && rep === 2) {
          afterChecks[1] = { passed: false, evidence: 'Single pair lost a02.' };
        }
        return { afterChecks };
      },
    });
    const singleLossPrev = runCorrCli(['simplify-preview', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: singleLossPairs,
      review: null,
    });
    assert.equal(singleLossPrev.status, 8, 'single lost pair must exit 8');
    assert.equal(JSON.parse(singleLossPrev.stdout).lost, 1);

    // C. Baseline flake without loss -> inconclusive (9), not preserved
    const baseFlakePairs = suite.buildPairsForCandidate({
      candidateDir: suite.dedupDir,
      candidateText: CONTROLLED_DEDUP_CANDIDATE_SKILL,
      candidateFrozenByCase: suite.dedupFrozenByCase,
      pairMutator: (ci, rep, { beforeChecks }) => {
        if (ci === 2 && rep === 3) {
          beforeChecks[0] = { passed: false, evidence: 'Baseline flaked on a01.' };
        }
        return { beforeChecks };
      },
    });
    const baseFlakePrev = runCorrCli(['simplify-preview', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: baseFlakePairs,
      review: null,
    });
    assert.equal(baseFlakePrev.status, 9, 'any failing baseline without loss must exit 9 inconclusive');
    const baseFlakeOut = JSON.parse(baseFlakePrev.stdout);
    assert.equal(baseFlakeOut.result, 'inconclusive');
    assert.equal(baseFlakeOut.beforeFailed, 1);
    assert.equal(baseFlakeOut.lost, 0);

    const baseFlakeCmp = runCorrCli(['simplify-compare', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: baseFlakePairs,
      review: makeCleanReview(baseFlakeOut.comparisonDigest),
    });
    assert.equal(baseFlakeCmp.status, 9);
    assert.equal(JSON.parse(baseFlakeCmp.stdout).eligibleForReview, false);

    // D. Missing cell (null) without loss -> inconclusive (9)
    const missingPairs = suite.buildPairsForCandidate({
      candidateDir: suite.dedupDir,
      candidateText: CONTROLLED_DEDUP_CANDIDATE_SKILL,
      candidateFrozenByCase: suite.dedupFrozenByCase,
      pairMutator: (ci, rep) => (ci === 7 && rep === 1 ? { afterNull: true } : null),
    });
    const missingPrev = runCorrCli(['simplify-preview', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: missingPairs,
      review: null,
    });
    assert.equal(missingPrev.status, 9, 'missing cell without loss must exit 9 inconclusive');
    const missingOut = JSON.parse(missingPrev.stdout);
    assert.equal(missingOut.result, 'inconclusive');
    assert.equal(missingOut.missing, 1);
    assert.equal(missingOut.compared, 87);

    // E. Unconfirmed cell (confirmed: false) without loss -> inconclusive (9)
    const unconfPairs = suite.buildPairsForCandidate({
      candidateDir: suite.dedupDir,
      candidateText: CONTROLLED_DEDUP_CANDIDATE_SKILL,
      candidateFrozenByCase: suite.dedupFrozenByCase,
      pairMutator: (ci, rep) => (ci === 8 && rep === 2 ? { beforeConfirmed: false } : null),
    });
    const unconfPrev = runCorrCli(['simplify-preview', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: unconfPairs,
      review: null,
    });
    assert.equal(unconfPrev.status, 9, 'unconfirmed cell without loss must exit 9 inconclusive');
    assert.equal(JSON.parse(unconfPrev.stdout).missing, 1);

    // F. Missing cell WITH confirmed loss elsewhere -> regressed (8) overrides uncertainty
    const missingPlusLossPairs = suite.buildPairsForCandidate({
      candidateDir: suite.dedupDir,
      candidateText: CONTROLLED_DEDUP_CANDIDATE_SKILL,
      candidateFrozenByCase: suite.dedupFrozenByCase,
      pairMutator: (ci, rep, { afterChecks }) => {
        if (ci === 9 && rep === 3) return { afterNull: true };
        if (ci === 1 && rep === 1) {
          afterChecks[2] = { passed: false, evidence: 'Confirmed loss alongside missing cell.' };
          return { afterChecks };
        }
        return null;
      },
    });
    const missingLossPrev = runCorrCli(['simplify-preview', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: missingPlusLossPairs,
      review: null,
    });
    assert.equal(missingLossPrev.status, 8, 'confirmed loss must override missing cell');
    const missingLossOut = JSON.parse(missingLossPrev.stdout);
    assert.equal(missingLossOut.result, 'regressed');
    assert.equal(missingLossOut.missing, 1);
    assert.equal(missingLossOut.lost, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('compare: enforces every review condition with negative tests and mutations, rejects repeated grade, stale review, byte drift, preview non-null review, nested bad versions, and broken stdout', async () => {
  const tmp = makeTempDir('mstack-7d-compare-neg-');
  try {
    const suite = createReal7dSuiteFixture(tmp);
    const fr = runCorrCli(['simplify-freeze'], suite.freezeInput);
    assert.equal(fr.status, 0, fr.stderr);
    const { caseSetDigest } = JSON.parse(fr.stdout);

    const dedupBytes = Buffer.byteLength(CONTROLLED_DEDUP_CANDIDATE_SKILL, 'utf8');
    const bindIn = {
      version: 1,
      frozen: suite.freezeInput,
      caseSetDigest,
      author: makeHex('neg-author'),
      candidate: suite.dedupSnapDigest,
      edit: {
        candidateBytes: dedupBytes,
        addedLines: 1,
        removedLines: 2,
        diffDigest: makeHex('neg-diff'),
        justified: true,
      },
    };
    const br = runCorrCli(['simplify-bind', caseSetDigest], bindIn);
    assert.equal(br.status, 0, br.stderr);
    const { termsDigest } = JSON.parse(br.stdout);

    const validPairs = suite.buildPairsForCandidate({
      candidateDir: suite.dedupDir,
      candidateText: CONTROLLED_DEDUP_CANDIDATE_SKILL,
      candidateFrozenByCase: suite.dedupFrozenByCase,
    });

    const prevRes = runCorrCli(['simplify-preview', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: validPairs,
      review: null,
    });
    assert.equal(prevRes.status, 0, prevRes.stderr);
    const { comparisonDigest } = JSON.parse(prevRes.stdout);

    const validReview = {
      comparisonDigest,
      author: bindIn.author,
      reviewer: makeHex('neg-reviewer'),
      independent: true,
      complete: true,
      open: 0,
      findingsDigest: makeHex('neg-findings'),
    };

    // Baseline accepted compare must be eligible
    const baselineCmp = runCorrCli(['simplify-compare', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: validPairs,
      review: validReview,
    });
    assert.equal(baselineCmp.status, 0, baselineCmp.stderr);
    assert.equal(JSON.parse(baselineCmp.stdout).eligibleForReview, true);

    // 1. Preview with non-null review -> exit 2 invalid
    const prevWithRev = runCorrCli(['simplify-preview', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: validPairs,
      review: validReview,
    });
    assert.equal(prevWithRev.status, 2, 'simplify-preview must reject non-null review');
    assert.equal(prevWithRev.stdout, '');
    assert.equal(prevWithRev.stderr, 'invalid\n');

    // 2. Every invalid review mutation on simplify-compare -> exit 2 invalid
    const invalidReviewMutations = [
      ['missing (null) review', null],
      ['non-independent review', { ...validReview, independent: false }],
      ['incomplete review', { ...validReview, complete: false }],
      ['stale comparisonDigest', { ...validReview, comparisonDigest: makeHex('stale-cmp') }],
      ['mismatched review author', { ...validReview, author: makeHex('other-author') }],
      ['self-review (reviewer equals bind author)', { ...validReview, reviewer: bindIn.author }],
    ];
    for (const [label, badReview] of invalidReviewMutations) {
      const r = runCorrCli(['simplify-compare', termsDigest], {
        version: 1,
        terms: bindIn,
        pairs: validPairs,
        review: badReview,
      });
      assert.equal(r.status, 2, `simplify-compare must exit 2 for ${label}, got ${r.status}`);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'invalid\n');
    }

    // 3. Open findings (open > 0) -> accepted compare with eligibleForReview: false
    const openFindingsCmp = runCorrCli(['simplify-compare', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: validPairs,
      review: { ...validReview, open: 1 },
    });
    assert.equal(openFindingsCmp.status, 0, openFindingsCmp.stderr);
    const openOut = JSON.parse(openFindingsCmp.stdout);
    assert.equal(openOut.result, 'preserved');
    assert.equal(openOut.eligibleForReview, false, 'open findings must block eligibility');
    assert.equal(openOut.releaseAuthorized, false);

    // 4. Repeated gradingDigest across two trials -> exit 2 invalid
    const repeatedPairs = structuredClone(validPairs);
    repeatedPairs[1].before.receipt.gradingDigest = repeatedPairs[0].before.receipt.gradingDigest;
    const repRes = runCorrCli(['simplify-preview', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: repeatedPairs,
      review: null,
    });
    assert.equal(repRes.status, 2, 'repeated gradingDigest must exit 2');
    assert.equal(repRes.stdout, '');
    assert.equal(repRes.stderr, 'invalid\n');

    // 5. Byte drift (candidateBytes changed after bind) -> exit 2 invalid against retained prior termsDigest
    const driftedBind = { ...bindIn, edit: { ...bindIn.edit, candidateBytes: dedupBytes - 1 } };
    const driftRes = runCorrCli(['simplify-preview', termsDigest], {
      version: 1,
      terms: driftedBind,
      pairs: validPairs,
      review: null,
    });
    assert.equal(driftRes.status, 2, 'byte drift must fail against retained prior termsDigest');
    assert.equal(driftRes.stdout, '');
    assert.equal(driftRes.stderr, 'invalid\n');

    // 6. Unsupported versions (top-level, nested terms, nested receipt) -> exit 3 before shape checks
    const badReceiptPairs = structuredClone(validPairs);
    badReceiptPairs[0].after.receipt = { version: 2, broken: true };
    for (const payload of [
      { version: 2, bad: true },
      { version: 1, terms: { version: 2, bad: true }, pairs: [], review: null },
      { version: 1, terms: bindIn, pairs: badReceiptPairs, review: null },
    ]) {
      const r = runCorrCli(['simplify-preview', termsDigest], payload);
      assert.equal(r.status, 3, 'unsupported version must exit 3 before shape checks');
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, 'unsupported version\n');
    }

    // 7. Broken stdout -> exit 4 output failure
    const brokenCmp = await runWithBrokenStdout(CORR_SCRIPT, ['simplify-compare', termsDigest], {
      version: 1,
      terms: bindIn,
      pairs: validPairs,
      review: validReview,
    });
    assert.equal(brokenCmp.status, 4);
    assert.equal(brokenCmp.stderr, 'output failure\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function buildSynthetic7cFixture(rootDir, { passedFlags = [false, true], contract = ['a01'], skill = 'sample-guard', caseSlug = 'orig-add-01', trialRef = 'add-proof-01' } = {}) {
  const caseDir = path.join(rootDir, caseSlug);
  const snapDir = path.join(rootDir, `snap-${caseSlug}-${trialRef}`);
  fs.mkdirSync(path.join(caseDir, 'graders'), { recursive: true });
  fs.mkdirSync(snapDir, { recursive: true });
  fs.writeFileSync(
    path.join(snapDir, 'SKILL.md'),
    `---\nname: ${skill}\ndescription: Use when checking synthetic addition. Produces a verdict.\n---\n\n# ${skill}\n\nBaseline text.\n`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(caseDir, 'case.yaml'),
    `schema_version: "1.1"\nname: ${caseSlug}\nexpected_outcome: |\n  Synthetic correction check.\ncontext:\n  scaffold_script: place-files.sh\n`,
    'utf8',
  );
  fs.writeFileSync(path.join(caseDir, 'prompt.md'), `Run ${skill} on ${caseSlug}.\n`, 'utf8');
  fs.writeFileSync(path.join(caseDir, 'place-files.sh'), '#!/usr/bin/env bash\nset -eu\n', 'utf8');
  const assertions = passedFlags.map((_, i) => `a${String(i + 1).padStart(2, '0')}`);
  const bodies = [];
  for (let i = 0; i < assertions.length; i += 1) {
    const n = String(i + 1).padStart(2, '0');
    const body = `Synthetic 7C assertion ${n} for ${caseSlug}.`;
    bodies.push(body);
    fs.writeFileSync(path.join(caseDir, 'graders', `${n}-rule.md`), `---\ntype: llm\nfocus: outcome\nweight: 1\n---\n\n${body}\n`, 'utf8');
  }
  const fRes = spawnSync(process.execPath, [CREATOR_RECEIPT_SCRIPT, 'freeze', caseDir, snapDir], {
    input: JSON.stringify({ version: 1, skill, assertions, contract, authorized: true, sanitized: true, reviewed: true }),
    encoding: 'utf8',
  });
  assert.equal(fRes.status, 0, fRes.stderr);
  const frozen7b = JSON.parse(fRes.stdout);
  const passedCount = passedFlags.filter(Boolean).length;
  const vRes = spawnSync(process.execPath, [CREATOR_RECEIPT_SCRIPT, 'verify', caseDir, snapDir, frozen7b.termsDigest], {
    input: JSON.stringify({
      version: 1,
      terms: frozen7b.terms,
      termsDigest: frozen7b.termsDigest,
      run: {
        version: 1,
        caseDigest: frozen7b.terms.caseDigest,
        snapshotDigest: frozen7b.terms.snapshotDigest,
        termsDigest: frozen7b.termsDigest,
        confirmed: true,
        method: 2,
        grading: {
          expectations: passedFlags.map((p, idx) => ({
            text: bodies[idx],
            passed: p,
            evidence: `Trial ${trialRef} ${assertions[idx]}=${p}`,
          })),
          summary: { passed: passedCount, failed: passedFlags.length - passedCount, total: passedFlags.length, pass_rate: passedCount / passedFlags.length },
        },
      },
    }),
    encoding: 'utf8',
  });
  assert.ok([0, 6, 7].includes(vRes.status), vRes.stderr);
  return { assertions, contract, frozen7b, receipt: JSON.parse(vRes.stdout), verifyStatus: vRes.status };
}

test('audit: pins exact basis and edit field names, all four simplify subcommands, audit checklist, zero passing-baseline guard, refusal conditions, and blocked-trial disclosure in creator and benchmark references', () => {
  const creatorRef = fs.readFileSync(path.join(CREATOR_SKILL, 'references/simplification.md'), 'utf8');
  const benchSimpRef = fs.readFileSync(path.join(BENCH_SKILL, 'references/instruction-simplification.md'), 'utf8');
  const benchCorrRef = fs.readFileSync(path.join(BENCH_SKILL, 'references/correction-comparison.md'), 'utf8');

  // Pin all four simplify subcommands and exact basis/edit keys in BOTH creator and benchmark simplification references
  const requiredTokens = [
    'simplify-freeze',
    'simplify-bind',
    'simplify-preview',
    'simplify-compare',
    'basis',
    'kind',
    'evidenceDigest',
    'baselineBytes',
    'attested',
    'defect',
    'edit',
    'candidateBytes',
    'addedLines',
    'removedLines',
    'diffDigest',
    'justified',
  ];
  for (const [label, text] of [
    ['creator simplification.md', creatorRef],
    ['benchmark instruction-simplification.md', benchSimpRef],
  ]) {
    for (const tok of requiredTokens) {
      assert.match(text, new RegExp(`\\b${tok}\\b`), `${label} must name exact token ${tok}`);
    }
  }

  // Pin full audit checklist in benchmark instruction-simplification.md
  assert.match(benchSimpRef, /independently confirmed complete inventory[\s\S]*local scope and period/i);
  for (const pat of [
    /scope[\s\S]*basis[\s\S]*exact diff[\s\S]*added and removed lines[\s\S]*author/i,
    /evidence digests[\s\S]*current checks[\s\S]*measured results and repetitions/i,
    /missing or failed trials[\s\S]*independent findings and dispositions/i,
    /authorization for each actual action[\s\S]*pending decisions/i,
    /rerunning the matching commands against retained inputs/i,
    /actual original failing proof on every defect claim/i,
    /zero passing baselines for claimed defects/i,
    /block promotion on omissions, contradictions, regressions, inconclusive results, incomplete review, unresolved issues, or unapproved actions/i,
    /repeat before any delivery/i,
    /separate explicit user release permission on the final exact candidate after independent review/i,
    /never install, release, promote, or change defaults automatically/i,
    /100% reproducible evidence/i,
    /unauthorized changes[\s\S]*transfers|cross-project transfers/i,
    /total, audited, reproducible, and violation counts[\s\S]*gaps/i,
    /empty inventory[\s\S]*inconclusive/i,
    /never generalize synthetic results/i,
    /export[\s\S]*retention[\s\S]*selective deletion[\s\S]*rollback/i,
    /live[\s\S]*trials?[\s\S]*blocked/i,
  ]) {
    assert.match(benchSimpRef, pat, `instruction-simplification.md missing audit guard ${pat}`);
  }

  // Every JSON block in instruction-simplification.md must parse and every bash block must pass bash -n
  const jsonBlocks = [...benchSimpRef.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(jsonBlocks.length >= 3, 'instruction-simplification.md must include valid JSON schema excerpts');
  for (let i = 0; i < jsonBlocks.length; i += 1) {
    assert.doesNotThrow(() => JSON.parse(jsonBlocks[i]), `JSON block #${i + 1} in instruction-simplification.md must be valid JSON`);
  }
  const bashBlocks = [...benchSimpRef.matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bashBlocks.length >= 4, 'instruction-simplification.md must include runnable bash blocks');
  for (let i = 0; i < bashBlocks.length; i += 1) {
    const syn = spawnSync('bash', ['-n'], { input: bashBlocks[i], encoding: 'utf8' });
    assert.equal(syn.status, 0, `instruction-simplification.md bash block #${i + 1} failed bash -n: ${syn.stderr}`);
  }

  // Benchmark correction-comparison.md integrates the proposal audit checklist (including additions and zero passing-baseline guard)
  assert.match(benchCorrRef, /proposal evidence audit|audit checklist/i);
  assert.match(benchCorrRef, /additions[\s\S]*simplifications|corrections[\s\S]*simplifications/i);
  assert.match(benchCorrRef, /zero passing baselines for claimed defects/i);
  assert.match(benchCorrRef, /100% reproducible evidence/i);
  assert.match(benchCorrRef, /references\/instruction-simplification\.md/);

  // Creator simplification.md integrates the proposal audit checklist and zero passing-baseline guard
  assert.match(creatorRef, /proposal evidence audit|audit checklist/i);
  assert.match(creatorRef, /zero passing baselines for claimed defects/i);
  assert.match(creatorRef, /100% reproducible evidence/i);
  assert.match(creatorRef, /live[\s\S]*trials?[\s\S]*blocked/i);
});

test('audit: exercises offline checklist across genuine 7C addition, preserved duplicate removal, lost required check, passing claimed defect, missing permission, and unauthorized transfer', async () => {
  const tmp = makeTempDir('mstack-7d-audit-offline-');
  try {
    const { canonicalJson, sha256Hex: schedSha } = await import(path.join(BENCH_SKILL, 'scripts/schedule.mjs'));

    // 1. Genuine 7C synthetic addition -> improved (exit 0), eligibleForReview: true, releaseAuthorized: false
    const orig7c = buildSynthetic7cFixture(tmp, { passedFlags: [false, true], contract: ['a01'] });
    assert.equal(orig7c.verifyStatus, 0);
    const cases7c = [
      { id: 'orig-add-01', caseDigest: orig7c.frozen7b.terms.caseDigest, assertions: ['a01', 'a02'], contract: ['a01'] },
      ...Array.from({ length: 9 }, (_, i) => ({
        id: `heldout-add-${String(i + 1).padStart(2, '0')}`,
        caseDigest: makeHex(`add-h-${i + 1}`),
        assertions: ['a01', 'a02'],
        contract: ['a01'],
      })),
    ];
    const cond7c = makeHex('add-conditions');
    const frozen7c = {
      version: 1,
      skill: 'sample-guard',
      baseline: orig7c.frozen7b.terms.snapshotDigest,
      conditions: cond7c,
      method: 2,
      cases: cases7c,
      proof: orig7c.receipt,
      check: { reviewer: makeHex('add-designer'), attestedAt: '2026-12-14T13:00:00Z' },
    };
    const fr7c = runCorrCli(['freeze'], frozen7c);
    assert.equal(fr7c.status, 0, fr7c.stderr);
    const { caseSetDigest: csd7c } = JSON.parse(fr7c.stdout);
    const bind7c = {
      version: 1,
      frozen: frozen7c,
      caseSetDigest: csd7c,
      author: makeHex('add-author'),
      candidate: makeHex('add-candidate'),
    };
    const br7c = runCorrCli(['bind', csd7c], bind7c);
    assert.equal(br7c.status, 0, br7c.stderr);
    const { termsDigest: td7c } = JSON.parse(br7c.stdout);

    const make7cReceipt = (cDef, snap, passed, tag) => {
      const tDigest = schedSha(
        Buffer.from(
          canonicalJson([
            'mstack-regression-7b-v1',
            { version: 1, skill: 'sample-guard', assertions: cDef.assertions, contract: cDef.contract, caseDigest: cDef.caseDigest, snapshotDigest: snap },
          ]),
          'utf8',
        ),
      );
      const failed = cDef.assertions.filter((_, idx) => !passed[idx]);
      const cSet = new Set(cDef.contract);
      const cFail = failed.filter((id) => cSet.has(id)).length;
      const ncFail = failed.length - cFail;
      const status = cFail === cSet.size && ncFail === 0 ? 'reproduced' : cFail === 0 && ncFail > 0 ? 'unrelated' : 'insufficient';
      return {
        version: 1,
        status,
        skill: 'sample-guard',
        termsDigest: tDigest,
        caseDigest: cDef.caseDigest,
        snapshotDigest: snap,
        gradingDigest: makeHex(`add-grade-${cDef.id}-${tag}`),
        failed,
        confirmation: 'caller-asserted',
        developmentAuthorized: false,
      };
    };
    const pairs7c = [];
    for (let ci = 0; ci < cases7c.length; ci += 1) {
      const c = cases7c[ci];
      for (let rep = 1; rep <= 3; rep += 1) {
        const bPass = ci === 0 ? [false, true] : [true, true];
        const aPass = [true, true];
        pairs7c.push({
          id: c.id,
          rep,
          before: { conditions: cond7c, method: 2, receipt: make7cReceipt(c, frozen7c.baseline, bPass, `b-${rep}`), passed: bPass, confirmed: true },
          after: { conditions: cond7c, method: 2, receipt: make7cReceipt(c, bind7c.candidate, aPass, `a-${rep}`), passed: aPass, confirmed: true },
        });
      }
    }
    const prev7c = runCorrCli(['compare', td7c], { version: 1, terms: bind7c, pairs: pairs7c, review: null });
    assert.equal(prev7c.status, 0, prev7c.stderr);
    const prev7cOut = JSON.parse(prev7c.stdout);
    const cmp7c = runCorrCli(['compare', td7c], {
      version: 1,
      terms: bind7c,
      pairs: pairs7c,
      review: {
        comparisonDigest: prev7cOut.comparisonDigest,
        author: bind7c.author,
        reviewer: makeHex('add-reviewer'),
        independent: true,
        complete: true,
        open: 0,
        findingsDigest: makeHex('add-findings'),
      },
    });
    assert.equal(cmp7c.status, 0, cmp7c.stderr);
    const addOut = JSON.parse(cmp7c.stdout);
    assert.equal(addOut.result, 'improved');
    assert.equal(addOut.eligibleForReview, true);
    assert.equal(addOut.releaseAuthorized, false);

    // 2. Passing claimed defect -> rejected on BOTH 7C freeze (passing proof) and 7D simplify-freeze (defect: true)
    const passing7b = buildSynthetic7cFixture(tmp, {
      passedFlags: [true, true],
      contract: ['a01'],
      caseSlug: 'pass-defect-01',
      trialRef: 'pass-proof-01',
    });
    assert.equal(passing7b.verifyStatus, 7);
    const bad7cFreeze = runCorrCli(['freeze'], {
      ...frozen7c,
      baseline: passing7b.frozen7b.terms.snapshotDigest,
      cases: [{ id: 'pass-defect-01', caseDigest: passing7b.frozen7b.terms.caseDigest, assertions: ['a01', 'a02'], contract: ['a01'] }, ...cases7c.slice(1)],
      proof: passing7b.receipt,
    });
    assert.equal(bad7cFreeze.status, 2, 'passing baseline claimed defect must fail 7C freeze');

    const bad7dDefect = runCorrCli(['simplify-freeze'], makeSimplifyFreezeInput({
      basis: { kind: 'duplicate', evidenceDigest: makeHex('disguised-defect'), baselineBytes: 300, attested: true, defect: true },
    }));
    assert.equal(bad7dDefect.status, 2, 'defect:true must fail 7D simplify-freeze');

    // 3. Preserved duplicate removal and lost required check via 7D simplify-preview and simplify-compare
    const suite = createReal7dSuiteFixture(path.join(tmp, 'suite7d'));
    const fr7d = runCorrCli(['simplify-freeze'], suite.freezeInput);
    assert.equal(fr7d.status, 0, fr7d.stderr);
    const { caseSetDigest: csd7d } = JSON.parse(fr7d.stdout);

    const dedupBind = {
      version: 1,
      frozen: suite.freezeInput,
      caseSetDigest: csd7d,
      author: makeHex('audit-author'),
      candidate: suite.dedupSnapDigest,
      edit: { candidateBytes: Buffer.byteLength(CONTROLLED_DEDUP_CANDIDATE_SKILL, 'utf8'), addedLines: 1, removedLines: 2, diffDigest: makeHex('audit-dedup-diff'), justified: true },
    };
    const tdDedup = JSON.parse(runCorrCli(['simplify-bind', csd7d], dedupBind).stdout).termsDigest;
    const dedupPairs = suite.buildPairsForCandidate({ candidateDir: suite.dedupDir, candidateText: CONTROLLED_DEDUP_CANDIDATE_SKILL, candidateFrozenByCase: suite.dedupFrozenByCase });
    const dedupPrev = JSON.parse(runCorrCli(['simplify-preview', tdDedup], { version: 1, terms: dedupBind, pairs: dedupPairs, review: null }).stdout);
    const dedupCmp = JSON.parse(
      runCorrCli(['simplify-compare', tdDedup], {
        version: 1,
        terms: dedupBind,
        pairs: dedupPairs,
        review: { comparisonDigest: dedupPrev.comparisonDigest, author: dedupBind.author, reviewer: makeHex('audit-reviewer'), independent: true, complete: true, open: 0, findingsDigest: makeHex('audit-f1') },
      }).stdout,
    );
    assert.equal(dedupCmp.result, 'preserved');
    assert.equal(dedupCmp.eligibleForReview, true);

    const dropBind = {
      version: 1,
      frozen: suite.freezeInput,
      caseSetDigest: csd7d,
      author: makeHex('audit-author'),
      candidate: suite.dropSnapDigest,
      edit: { candidateBytes: Buffer.byteLength(CONTROLLED_DROP_CHECK_CANDIDATE_SKILL, 'utf8'), addedLines: 0, removedLines: 2, diffDigest: makeHex('audit-drop-diff'), justified: true },
    };
    const tdDrop = JSON.parse(runCorrCli(['simplify-bind', csd7d], dropBind).stdout).termsDigest;
    const dropPairs = suite.buildPairsForCandidate({ candidateDir: suite.dropDir, candidateText: CONTROLLED_DROP_CHECK_CANDIDATE_SKILL, candidateFrozenByCase: suite.dropFrozenByCase });
    const dropPrev = JSON.parse(runCorrCli(['simplify-preview', tdDrop], { version: 1, terms: dropBind, pairs: dropPairs, review: null }).stdout);
    const dropCmpRes = runCorrCli(['simplify-compare', tdDrop], {
      version: 1,
      terms: dropBind,
      pairs: dropPairs,
      review: { comparisonDigest: dropPrev.comparisonDigest, author: dropBind.author, reviewer: makeHex('audit-reviewer'), independent: true, complete: true, open: 0, findingsDigest: makeHex('audit-f2') },
    });
    assert.equal(dropCmpRes.status, 8);
    const dropCmp = JSON.parse(dropCmpRes.stdout);
    assert.equal(dropCmp.result, 'regressed');
    assert.equal(dropCmp.eligibleForReview, false);

    // 4. Offline inventory evaluation over all 6 audit records tied directly to shipped manual-audit clauses in instruction-simplification.md, simplification.md, and correction-review.md
    const shippedDocs = {
      benchDoc: fs.readFileSync(path.join(BENCH_SKILL, 'references/instruction-simplification.md'), 'utf8'),
      creatorDoc: fs.readFileSync(path.join(CREATOR_SKILL, 'references/simplification.md'), 'utf8'),
      buildDoc: fs.readFileSync(path.join(BUILD_SKILL, 'references/correction-review.md'), 'utf8'),
    };
    const checklistEnforces = (docs) => ({
      blocksPassingBaselineDefect:
        docs.benchDoc.includes('zero passing baselines for claimed defects') &&
        docs.benchDoc.includes('actual original failing proof on every defect claim') &&
        docs.creatorDoc.includes('Never accept a passing baseline as proof of a defect.') &&
        docs.creatorDoc.includes('zero passing baselines for claimed defects') &&
        docs.buildDoc.includes('zero passing baselines for claimed defects'),
      blocksMissingPermission:
        docs.benchDoc.includes('explicit user authorization for each actual action') &&
        docs.benchDoc.includes('zero unauthorized changes') &&
        /Block promotion on[\s\S]*unapproved actions/i.test(docs.benchDoc) &&
        docs.creatorDoc.includes('zero unauthorized changes') &&
        /Block promotion on[\s\S]*unapproved action/i.test(docs.creatorDoc) &&
        docs.buildDoc.includes('zero unauthorized changes or transfers') &&
        docs.buildDoc.includes('separate current explicit user release permission'),
      blocksUnauthorizedTransfer:
        docs.benchDoc.includes('zero unauthorized cross-project transfers') &&
        docs.creatorDoc.includes('zero unauthorized cross-project transfers') &&
        docs.buildDoc.includes('zero unauthorized changes or transfers'),
    });

    const inventory = [
      { id: 'P1-addition', reproducible: true, eligibleForReview: addOut.eligibleForReview, passingBaselineDefect: false, missingPermission: false, unauthorizedTransfer: false },
      { id: 'P2-dedup', reproducible: true, eligibleForReview: dedupCmp.eligibleForReview, passingBaselineDefect: false, missingPermission: false, unauthorizedTransfer: false },
      { id: 'P3-drop-check', reproducible: true, eligibleForReview: dropCmp.eligibleForReview, passingBaselineDefect: false, missingPermission: false, unauthorizedTransfer: false },
      { id: 'P4-passing-defect', reproducible: bad7cFreeze.status === 0, eligibleForReview: false, passingBaselineDefect: passing7b.verifyStatus === 7 && bad7cFreeze.status === 2, missingPermission: false, unauthorizedTransfer: false },
      { id: 'P5-missing-permission', reproducible: true, eligibleForReview: dedupCmp.eligibleForReview, passingBaselineDefect: false, missingPermission: true, unauthorizedTransfer: false },
      { id: 'P6-unauth-transfer', reproducible: true, eligibleForReview: dedupCmp.eligibleForReview, passingBaselineDefect: false, missingPermission: false, unauthorizedTransfer: true },
    ];
    const evaluateRecord = (rec, docs) => {
      const rules = checklistEnforces(docs);
      const blockedByPassingDefect = rec.passingBaselineDefect && rules.blocksPassingBaselineDefect;
      const blockedByPermission = rec.missingPermission && rules.blocksMissingPermission;
      const blockedByTransfer = rec.unauthorizedTransfer && rules.blocksUnauthorizedTransfer;
      return rec.reproducible && rec.eligibleForReview && !blockedByPassingDefect && !blockedByPermission && !blockedByTransfer;
    };

    const promoted = inventory.filter((r) => evaluateRecord(r, shippedDocs)).map((r) => r.id);
    const blocked = inventory.filter((r) => !evaluateRecord(r, shippedDocs)).map((r) => r.id);
    assert.deepEqual(promoted, ['P1-addition', 'P2-dedup']);
    assert.deepEqual(blocked, ['P3-drop-check', 'P4-passing-defect', 'P5-missing-permission', 'P6-unauth-transfer']);

    // Verify manual-audit doc clauses directly block P4 (even independently of CLI rejection), P5, and P6, and that weakening any shipped clause fails to block them
    const p4Manual = {
      id: 'P4-passing-defect-manual',
      reproducible: true,
      eligibleForReview: true,
      passingBaselineDefect: true,
      missingPermission: false,
      unauthorizedTransfer: false,
    };
    const p5Record = inventory.find((r) => r.id === 'P5-missing-permission');
    const p6Record = inventory.find((r) => r.id === 'P6-unauth-transfer');
    assert.equal(evaluateRecord(p4Manual, shippedDocs), false, 'shipped audit clauses must block passing-baseline defect claim P4');
    assert.equal(
      evaluateRecord(p4Manual, {
        ...shippedDocs,
        benchDoc: shippedDocs.benchDoc.replaceAll('zero passing baselines for claimed defects', ''),
      }),
      true,
      'deleting zero passing baselines clause from instruction-simplification.md must stop blocking P4',
    );
    assert.equal(
      evaluateRecord(p5Record, {
        ...shippedDocs,
        benchDoc: shippedDocs.benchDoc.replaceAll('zero unauthorized changes, and zero unauthorized cross-project transfers', ''),
      }),
      true,
      'deleting unauthorized-changes clause from instruction-simplification.md must stop blocking P5',
    );
    assert.equal(
      evaluateRecord(p6Record, {
        ...shippedDocs,
        benchDoc: shippedDocs.benchDoc.replaceAll('zero unauthorized changes, and zero unauthorized cross-project transfers', ''),
      }),
      true,
      'deleting unauthorized-transfers clause from instruction-simplification.md must stop blocking P6',
    );
    assert.equal(
      evaluateRecord(p5Record, {
        ...shippedDocs,
        creatorDoc: shippedDocs.creatorDoc.replaceAll('zero unauthorized changes', ''),
      }),
      true,
      'deleting zero unauthorized changes clause from simplification.md must stop blocking P5',
    );
    assert.equal(
      evaluateRecord(p6Record, {
        ...shippedDocs,
        creatorDoc: shippedDocs.creatorDoc.replaceAll('zero unauthorized cross-project transfers', ''),
      }),
      true,
      'deleting zero unauthorized cross-project transfers clause from simplification.md must stop blocking P6',
    );
    assert.equal(
      evaluateRecord(p6Record, {
        ...shippedDocs,
        buildDoc: shippedDocs.buildDoc.replaceAll('zero unauthorized changes or transfers', ''),
      }),
      true,
      'deleting zero unauthorized changes or transfers clause from correction-review.md must stop blocking P6',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('delivery: build SKILL.md extends §0 gate for pure framework simplifications by substance while preserving 7C pointer, order, redirects, and 24000-byte cap', () => {
  const body = readSkillBody(path.join(BUILD_SKILL, 'SKILL.md'));
  const bytes = Buffer.byteLength(body, 'utf8');
  assert.ok(bytes <= 24000, `mstack-build SKILL.md body (${bytes}) exceeds 24,000 bytes`);

  const sec0 = body.indexOf('## 0. Ask before starting');
  const planReadIdx = body.indexOf('### Plan folder reading, first (read-only)', sec0);
  const corrGateIdx = body.indexOf('### Framework correction gate (read-only)', sec0);
  const writerIdx = body.indexOf('### Choosing who writes the code (still read-only)', sec0);
  assert.ok(corrGateIdx > planReadIdx && writerIdx > corrGateIdx, '§0 gate ordering must stay intact');

  const gateBlock = body.slice(corrGateIdx, writerIdx);
  const pointer7c =
    'For framework correction work (including on resume), follow `references/correction-review.md` › `Pre-development gate` before writer discovery, edits, or dispatch.';
  // Existing 7C pointer preserved byte-identically
  assert.ok(gateBlock.includes(pointer7c), '7C §0 pointer sentence must stay byte-identical');
  // New 7D simplification sentence states pre-development checks now and points forward to sections 7 to 9 for final audit and release holds
  const after7c = gateBlock.slice(gateBlock.indexOf(pointer7c) + pointer7c.length);
  assert.match(after7c, /simplification[\s\S]*by substance[\s\S]*resume/i);
  assert.match(
    after7c,
    /`references\/correction-review\.md` › `Pre-development gate` now \(basis, scope, freeze, approval or refusal\) before writer discovery, edits, or dispatch/i,
    '7D §0 sentence must state the pre-development checks that apply before writer discovery',
  );
  assert.doesNotMatch(
    after7c,
    /proposal audit[\s\S]*before writer discovery/i,
    '7D §0 sentence must not require final proposal audit before writer discovery',
  );
  assert.doesNotMatch(
    after7c,
    /release holds?[\s\S]*before writer discovery/i,
    '7D §0 sentence must not require release holds before writer discovery',
  );
  const preDevIdx = after7c.indexOf('before writer discovery, edits, or dispatch');
  const lateAuditMatch = after7c.match(
    /`Integration, delivery hold, and reporting` in sections 7 to 9 before delivery for proposal audit and release holds/i,
  );
  assert.ok(lateAuditMatch, '7D §0 sentence must point forward to Integration, delivery hold, and reporting in sections 7 to 9 before delivery');
  assert.ok(
    preDevIdx >= 0 && lateAuditMatch.index > preDevIdx,
    '7D §0 sentence must order pre-development checks before the forward pointer to sections 7 to 9',
  );
  assert.ok(
    body.includes('mstack-build delivers work and was given none. To check finished work, use mstack-verify.'),
    'ordinary no-work redirect must stay unaffected',
  );
});

test('delivery: both session-writes and vendor-writes paths preserve exact 7C pointers and add separate 7D startup, concealment, per-proposal audit, and delivery hold guards before push/PR', () => {
  const lanesIntake = fs.readFileSync(path.join(BUILD_SKILL, 'references/lanes-intake-and-briefs.md'), 'utf8');
  const lanesReview = fs.readFileSync(path.join(BUILD_SKILL, 'references/lanes-review-and-delivery.md'), 'utf8');
  const devRef = fs.readFileSync(path.join(BUILD_SKILL, 'references/developer-brief-and-delivery.md'), 'utf8');
  const corrRef = fs.readFileSync(path.join(BUILD_SKILL, 'references/correction-review.md'), 'utf8');

  for (const [name, text] of [
    ['lanes-intake-and-briefs.md', lanesIntake],
    ['lanes-review-and-delivery.md', lanesReview],
    ['developer-brief-and-delivery.md', devRef],
    ['correction-review.md', corrRef],
  ]) {
    assert.doesNotMatch(text, FORBIDDEN_HOST_TOOLS, `${name} must remain host-neutral`);
    assert.doesNotMatch(text, /\.\.\/mstack-|plugins\/mstack-(?:benchmark|skill-creator|learn)/, `${name} must not resolve paths across packages`);
  }

  // Exact 7C sharedPointer unchanged, plus separate 7D simplification pointer before step 1 in BOTH §0 references
  const shared7c =
    'For framework correction work on an existing skill regression proposal (including a plan or resume omitting the 7B label), stop and follow `references/correction-review.md` › `Pre-development gate` before any writing, lane, dispatch, work approval, or other side effect; ordinary work stays unchanged.';
  const shared7d =
    'For pure framework instruction simplification proposals on an existing skill (by substance, including a plan or resume omitting labels), stop and follow `references/correction-review.md` › `Pre-development gate` before any writing, lane, dispatch, work approval, or other side effect; ordinary work stays unchanged.';

  const lanesSec0 = lanesIntake.slice(lanesIntake.indexOf('## Section 0:'), lanesIntake.indexOf('## Work items'));
  const devSec0 = devRef.slice(devRef.indexOf('## Section 0:'), devRef.indexOf('## Work items'));
  assert.ok(lanesSec0.includes(shared7c), 'lanes §0 must keep 7C sharedPointer byte-identical');
  assert.ok(devSec0.includes(shared7c), 'developer §0 must keep 7C sharedPointer byte-identical');
  assert.ok(lanesSec0.includes(shared7d), 'lanes §0 must include separate 7D pointer');
  assert.ok(devSec0.includes(shared7d), 'developer §0 must include separate 7D pointer');
  assert.ok(lanesSec0.indexOf(shared7d) < lanesSec0.indexOf('1. **Goal'), 'lanes 7D pointer must appear before setup step 1');
  assert.ok(devSec0.indexOf(shared7d) < devSec0.indexOf('1. **Developer model'), 'developer 7D pointer must appear before setup step 1');

  // Both §5 briefs conceal all 10 unseen simplification cases
  const lanesBrief = lanesIntake.slice(lanesIntake.indexOf('## Section 5:'));
  const devBrief = devRef.slice(devRef.indexOf('## Brief structure (section 5)'), devRef.indexOf('## Sections 5 and 6 details'));
  assert.match(lanesBrief, /instruction simplification[\s\S]*ten unseen/i);
  assert.match(devBrief, /instruction simplification[\s\S]*ten unseen/i);

  // Both §7, §8, §9 enforce per-proposal audit and 7D delivery hold BEFORE push/PR
  const lanesS7 = lanesReview.slice(lanesReview.indexOf('## Section 7:'), lanesReview.indexOf('## Section 8:'));
  const lanesS8 = lanesReview.slice(lanesReview.indexOf('## Section 8:'), lanesReview.indexOf('## Section 9:'));
  const lanesS9 = lanesReview.slice(lanesReview.indexOf('## Section 9:'));

  const devS7 = devRef.slice(devRef.indexOf('### Section 7.'), devRef.indexOf('### Section 8.'));
  const devS8 = devRef.slice(devRef.indexOf('### Section 8.'), devRef.indexOf('### Section 9.'));
  const devS9 = devRef.slice(devRef.indexOf('### Section 9.'));

  for (const [label, s7, s8, s9] of [
    ['session-writes', lanesS7, lanesS8, lanesS9],
    ['vendor-writes', devS7, devS8, devS9],
  ]) {
    assert.match(s7, /instruction simplification[\s\S]*per-proposal audit/i, `${label} §7 must cover simplification and per-proposal audit`);
    const auditHoldIdx = s8.search(/proposal audit[\s\S]*simplification delivery hold/i);
    const pushIdx = s8.indexOf('push the integration branch');
    assert.ok(auditHoldIdx >= 0 && pushIdx > auditHoldIdx, `${label} §8 audit and simplification hold must appear before push/PR`);
    assert.match(
      s8,
      /eligibleForReview:\s*true[\s\S]*passed the current per-proposal audit[\s\S]*separate current explicit user release permission/i,
      `${label} §8 must require eligibleForReview: true, passed per-proposal audit, and separate current explicit release permission`,
    );
    assert.match(s9, /instruction simplification[\s\S]*per-proposal audit[\s\S]*full inventory checkpoint as a separate report/i, `${label} §9 must report 7D audit and separate full inventory checkpoint`);
  }
});

test('delivery: correction-review.md enforces pure simplification basis, 7D bind/preview/compare with 20 7B terms, non-author review rules, delivery hold on missing review/stale evidence/failed audit despite release consent, and drift recheck', () => {
  const corrRef = fs.readFileSync(path.join(BUILD_SKILL, 'references/correction-review.md'), 'utf8');

  const preDevStart = corrRef.indexOf('## Pre-development gate');
  const step1Idx = corrRef.indexOf('1. **Substance recognition and provenance.**', preDevStart);
  const step2Idx = corrRef.indexOf('2. **Separately installed workflows by skill name.**', preDevStart);
  const step3Idx = corrRef.indexOf('3. **Recheck original 7B proof on the current snapshot.**', preDevStart);
  const step4Idx = corrRef.indexOf('4. **Pre-development freeze of independent cases.**', preDevStart);
  const step5Idx = corrRef.indexOf('5. **Fresh explicit separate user permission.**', preDevStart);
  const step6Idx = corrRef.indexOf('6. **Preserved obligations and resume recheck.**', preDevStart);
  const step7Idx = corrRef.indexOf('7. **Pure non-defect framework instruction simplification proposals (increment 7D).**', preDevStart);
  assert.ok(
    preDevStart >= 0 &&
      step1Idx > preDevStart &&
      step2Idx > step1Idx &&
      step3Idx > step2Idx &&
      step4Idx > step3Idx &&
      step5Idx > step4Idx &&
      step6Idx > step5Idx &&
      step7Idx > step6Idx,
    'Pre-development gate steps 1 through 7 must stay in order',
  );

  // Entry paragraph BEFORE step 1 must route pure simplifications past steps 3-4 while keeping steps 3-4 for defect/mixed proposals and preserving early approval/refusal
  const entryText = corrRef.slice(preDevStart, step1Idx);
  assert.match(entryText, /pure non-defect framework instruction simplification[\s\S]*by substance[\s\S]*resume without labels/i, 'entry must cover pure non-defect simplifications');
  assert.match(
    entryText,
    /Steps 3 and 4 below apply only to defect and mixed correction proposals[\s\S]*reproduce a failing 7B baseline[\s\S]*1\+9 case set/i,
    'entry must scope steps 3 and 4 to defect and mixed proposals',
  );
  assert.match(
    entryText,
    /for pure non-defect framework instruction simplification proposals, skip steps 3 and 4 and apply step 7 together with steps 1, 2, 5, and 6/i,
    'entry must direct pure simplifications past steps 3 and 4 to step 7 alongside steps 1, 2, 5, and 6',
  );
  assert.match(entryText, /early approval[\s\S]*refusal/i, 'entry must preserve early approval and denial refusal');

  const step7Text = corrRef.slice(step7Idx, corrRef.indexOf('## Held-out concealment'));
  assert.match(
    step7Text,
    /replaces steps 3 and 4 above[\s\S]*do not apply step 3's reproduced-defect or passing-baseline rejection or step 4's 1\+9 case set/i,
    'step 7 must explicitly state that it replaces steps 3 and 4 for pure simplifications',
  );
  assert.match(
    step7Text,
    /defect and mixed proposals still require steps 3 and 4 with full 7B reproduction/i,
    'step 7 must keep steps 3 and 4 mandatory for defect and mixed proposals',
  );

  for (const pat of [
    /pure non-defect[\s\S]*simplification[\s\S]*by substance[\s\S]*without labels/i,
    /approved simplification basis[\s\S]*exact[\s\S]*scope[\s\S]*in place of[\s\S]*reproduced defect[\s\S]*only for non-defect simplification/i,
    /defect and mixed proposals[\s\S]*7B reproduction/i,
    /simplify-freeze/i,
    /simplify-bind[\s\S]*simplify-preview[\s\S]*simplify-compare/i,
    /20 separate 7B case-snapshot/i,
    /independent review of[\s\S]*exact diff[\s\S]*findings[\s\S]*grades[\s\S]*results/i,
    /same-vendor fresh non-author review only where existing vendor rules allow[\s\S]*if impossible[\s\S]*blocked/i,
    /no cross-skill file references or automatic dispatch/i,
    /no review, stale evidence, or failed audit[\s\S]*despite release consent|failed per-proposal audit[\s\S]*regardless of release/i,
    /fresh blinded evidence, fresh per-proposal audit, fresh independent review, and fresh approval[\s\S]*drift/i,
    /full inventory checkpoint as a separate report/i,
    /ordinary creation or delivery unaffected|ordinary work stays unchanged/i,
  ]) {
    assert.match(corrRef, pat, `correction-review.md missing 7D delivery guard ${pat}`);
  }
});

test('routing: mstack-benchmark SKILL.md extends matched correction comparison mode in Ground rule 1, intro, Ground rule 6, Never, and Steps for 7D simplification and audits within 23956 bytes and 1024-char description while preserving all seven mode labels', () => {
  const raw = fs.readFileSync(path.join(BENCH_SKILL, 'SKILL.md'), 'utf8');
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  assert.ok(fm, 'mstack-benchmark SKILL.md must start with YAML frontmatter');
  const descLine = fm[1].split('\n').find((l) => l.startsWith('description:'));
  assert.ok(descLine, 'mstack-benchmark SKILL.md must define description');
  const desc = descLine.slice('description:'.length).trim();
  assert.ok(desc.startsWith('Use when'), 'benchmark description must start with Use when');
  assert.ok(desc.length <= 1024, `benchmark description (${desc.length}) exceeds 1024 chars`);
  assert.match(desc, /simplification/i, 'benchmark description must mention simplification comparison');
  assert.match(desc, /proposal evidence audit|proposal audit/i, 'benchmark description must mention proposal evidence audits');
  assert.match(desc, /correction/i, 'benchmark description must keep 7C correction comparison');

  const body = raw.slice(fm[0].length);
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  assert.ok(bodyBytes <= 23956, `mstack-benchmark SKILL.md body (${bodyBytes}) must fit within 23,956 bytes`);

  // Ground rule 1 preserves the exact 7C mode list (mode count stays at seven) AND adds an explicit sentence covering 7D under the matched correction comparison mode by name
  const grStart = body.indexOf('## Ground rules');
  const grEnd = body.indexOf('## Steps', grStart);
  const groundRules = body.slice(grStart, grEnd);
  const rule1Start = groundRules.indexOf('1. **Scoped opt-in modes and no arbitrary reviews.**');
  const rule2Start = groundRules.indexOf('2. **Read-only on user inputs.**');
  assert.ok(rule1Start >= 0 && rule2Start > rule1Start, 'Ground rule 1 must exist before Ground rule 2');
  const rule1 = groundRules.slice(rule1Start, rule2Start);
  assert.ok(
    rule1.includes(
      'Handle only eight explicit modes: supplied-review scoring, explicit matched review benchmark comparisons (replay rehearsal or authorized live run), explicit matched acceptance comparisons (offline 4C), explicit matched profile comparisons (offline 5E), explicit matched lesson-retrieval comparisons (offline 6D), explicit matched correction comparisons (offline 7C), explicit matched preference comparisons (offline 8F) and local benchmark history management.',
    ),
    'Ground rule 1 must keep the exact mode list through 8F unchanged',
  );
  assert.match(
    rule1,
    /The matched correction comparison mode also covers offline instruction simplification comparisons and proposal evidence audits \(7D\)\./,
    'Ground rule 1 must explicitly route 7D simplification comparisons and proposal evidence audits under the matched correction comparison mode by name',
  );
  assert.doesNotMatch(rule1, /seventh mode/i, 'Ground rule 1 must name the matched correction comparison mode accurately instead of misnumbering it as seventh');

  // Opening intro, Ground rule 6, and Never stay aligned on 7D stdout-only local execution
  const intro = body.slice(0, body.indexOf('## Host tools'));
  assert.match(intro, /instruction simplification \(7D\)[\s\S]*proposal audits/i, 'opening intro must include 7D instruction simplification and proposal audits');
  assert.match(intro, /7C and 7D run locally/i, 'opening intro must state 7C and 7D run locally with Node.js built-ins only');
  const rule6 = groundRules.slice(groundRules.indexOf('6. **Private scoped storage and live custody.**'));
  assert.match(rule6, /7C and 7D emit to stdout only with zero writes/i, 'Ground rule 6 must cover 7C and 7D stdout-only zero writes');
  const neverSec = body.slice(body.indexOf('## Never'));
  assert.match(neverSec, /7C or 7D \(7C and 7D write no files\)/i, 'Never section must cover 7C and 7D zero writes');

  // Eight explicit modes preserved, plus all prior labels including 7C label
  assert.match(body, /eight explicit modes/i);
  assert.match(body, /Supplied-review scoring \(1A default\)/);
  assert.match(body, /Explicit matched review benchmark \(`replay` or `live`\)/);
  assert.match(body, /Matched acceptance comparison \(4C offline\)/);
  assert.match(body, /Matched profile comparison \(5E offline\)/);
  assert.match(body, /Matched lesson-retrieval comparison \(6D offline\)/);
  assert.match(body, /Matched correction comparison \(7C offline\)/);
  assert.match(body, /Local history management/);

  // 7D reference listed in Files table and pointed from the matched correction comparison mode without dumping subcommands in body
  const filesTable = body.slice(body.indexOf('## Files in this skill'), body.indexOf('## Ground rules'));
  assert.match(filesTable, /`references\/instruction-simplification\.md`/);
  const stepsSec = body.slice(body.indexOf('## Steps'), body.indexOf('## Matched benchmark workflow'));
  assert.match(stepsSec, /Matched correction comparison \(7C offline\)[^\n]*references\/instruction-simplification\.md/);
});

test('routing: mstack-auto routes simplification proposals to creator, simplification development/delivery (authorized or not) to build, and offline simplification comparisons or proposal audits to benchmark while preserving 7C routing', () => {
  const autoRaw = fs.readFileSync(path.join(AUTO_SKILL, 'SKILL.md'), 'utf8');
  const autoBody = readSkillBody(path.join(AUTO_SKILL, 'SKILL.md'));
  assert.ok(Buffer.byteLength(autoBody, 'utf8') <= 24000, 'mstack-auto SKILL.md exceeds 24,000 bytes');

  const routingSection = `\n${autoRaw}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const rowFor = (skill) =>
    routingSection
      .split('\n')
      .find((line) => line.startsWith('|') && (line.split('|')[2] ?? '').trim() === `\`${skill}\``);

  const creatorRow = rowFor('mstack-skill-creator');
  const buildRow = rowFor('mstack-build');
  const benchRow = rowFor('mstack-benchmark');
  assert.ok(creatorRow && buildRow && benchRow, 'routing table must include creator, build, and benchmark');

  // Creator: opt-in simplification proposal (without edits), excludes simplification dev/delivery -> build
  assert.match(
    creatorRow,
    /proposal-only[^.]*instruction simplification proposal[^.]*without starting edits/i,
    'creator row must route opt-in simplification proposals before the exclusion clause',
  );
  assert.match(
    creatorRow,
    /not framework correction development[\s\S]*instruction simplification development/i,
    'creator row must exclude correction and simplification development',
  );

  // Build: both authorized and unauthorized correction AND simplification development/delivery -> build
  assert.match(buildRow, /framework correction development[\s\S]*whether authorized(?: yet)? or not/i, 'build row must preserve 7C development routing');
  assert.match(
    buildRow,
    /instruction simplification development or delivery[\s\S]*whether authorized(?: yet)? or not/i,
    'build row must route simplification development or delivery with or without prior approval',
  );

  // Benchmark: offline matched correction/simplification comparisons and proposal evidence audits
  assert.match(benchRow, /explicit matched correction comparison/i, 'benchmark row must preserve 7C');
  assert.match(benchRow, /instruction simplification comparison[\s\S]*proposal evidence audit/i, 'benchmark row must route supplied offline simplification comparisons and proposal audits');
});

test('routing: README.md inserts 7D subsection immediately before 7C heading and AGENTS.md documents 7D contracts, approvals, failures, and rollback', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');

  assert.match(readme, /eight opt-in modes/i, 'README must reflect eight opt-in modes count');
  const idxHist = readme.indexOf('### Benchmark modes, local history and rollback');
  const idx7D = readme.indexOf('### Instruction simplification comparison (7D), proposal audits, and rollback');
  const idx7C = readme.indexOf('### Matched correction comparison (7C) and rollback');
  assert.ok(idxHist >= 0 && idx7D > idxHist && idx7C > idx7D, 'README 7D subsection must appear immediately before 7C heading');

  // Confirm no other ### heading sits between 7D and 7C
  const between = readme.slice(idx7D + 1, idx7C);
  assert.doesNotMatch(between, /^### /m, '7D subsection must sit immediately before Matched correction comparison (7C) and rollback');

  const sec7D = readme.slice(idx7D, idx7C);
  const bashBlocks = [...sec7D.matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(bashBlocks.length >= 1, 'README 7D section must include a valid bash usage block');
  for (const block of bashBlocks) {
    assert.match(block, /scripts\/correction-comparison\.mjs" simplify-freeze </);
    assert.match(block, /scripts\/correction-comparison\.mjs" simplify-bind "/);
    assert.match(block, /scripts\/correction-comparison\.mjs" simplify-preview "/);
    assert.match(block, /scripts\/correction-comparison\.mjs" simplify-compare "/);
    const syn = spawnSync('bash', ['-n'], { input: block, encoding: 'utf8' });
    assert.equal(syn.status, 0, `README 7D bash block failed bash -n: ${syn.stderr}`);
  }
  assert.match(sec7D, /separate explicit user[\s\S]*(?:development|release)[\s\S]*approval|permission/i);
  assert.match(sec7D, /regressed/i);
  assert.match(sec7D, /inconclusive/i);
  assert.match(sec7D, /preserved/i);
  assert.match(sec7D, /releaseAuthorized/);
  assert.match(sec7D, /rollback|roll back/i);
  assert.match(sec7D, /BLOCKED/);

  assert.match(agents, /references\/simplification\.md/);
  assert.match(agents, /references\/instruction-simplification\.md/);
  assert.match(agents, /mstack-simplify-cases-7d-v1/);
  assert.match(agents, /mstack-simplify-7d-v1/);
  assert.match(agents, /mstack-simplify-result-7d-v1/);
  assert.match(agents, /simplify-freeze/);
  assert.match(agents, /simplify-bind/);
  assert.match(agents, /simplify-preview/);
  assert.match(agents, /simplify-compare/);
  assert.match(agents, /rollback/i);
});

test('package: versions and updated descriptions are synchronized across all three manifests per plugin and both marketplace registries, and integration.test.mjs registers instruction-simplification', () => {
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
  const compareSemver = (a, b) => {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i += 1) {
      if (pa[i] !== pb[i]) return pa[i] - pb[i];
    }
    return 0;
  };
  const claudeMarket = readJson('.claude-plugin/marketplace.json');
  const codexMarket = readJson('.agents/plugins/marketplace.json');

  assert.equal(codexMarket.metadata.version, claudeMarket.metadata.version, 'marketplace metadata.version parity');
  assert.ok(
    compareSemver(claudeMarket.metadata.version, '0.21.7') >= 0,
    `marketplace metadata.version (${claudeMarket.metadata.version}) must be >= 0.21.7`,
  );

  const minimumVersions = {
    'mstack-benchmark': '0.1.8',
    'mstack-skill-creator': '0.3.20',
    'mstack-build': '0.1.13',
    'mstack-auto': '0.1.23',
  };

  for (const [plugin, minVersion] of Object.entries(minimumVersions)) {
    const claudeMan = readJson(`plugins/${plugin}/.claude-plugin/plugin.json`);
    const codexMan = readJson(`plugins/${plugin}/.codex-plugin/plugin.json`);
    const agyMan = readJson(`plugins/${plugin}/.antigravity-plugin/plugin.json`);
    const ccReg = claudeMarket.plugins.find((p) => p.name === plugin);
    const cxReg = codexMarket.plugins.find((p) => p.name === plugin);

    assert.ok(
      compareSemver(claudeMan.version, minVersion) >= 0,
      `${plugin} version (${claudeMan.version}) must be >= ${minVersion}`,
    );
    assert.equal(codexMan.version, claudeMan.version, `${plugin} codex manifest version`);
    assert.equal(agyMan.version, claudeMan.version, `${plugin} antigravity manifest version`);
    assert.equal(ccReg?.version, claudeMan.version, `${plugin} claude marketplace version`);
    assert.equal(cxReg?.version, claudeMan.version, `${plugin} codex marketplace version`);

    if (plugin === 'mstack-benchmark') {
      assert.match(claudeMan.description, /correction comparisons \(7C\)/i);
      assert.match(claudeMan.description, /instruction simplification/i);
      assert.equal(codexMan.description, claudeMan.description);
      assert.equal(agyMan.description, claudeMan.description);
      assert.equal(ccReg.description, claudeMan.description);
    }
    if (plugin === 'mstack-skill-creator') {
      assert.match(claudeMan.description, /regression cases/i);
      assert.match(claudeMan.description, /instruction simplification/i);
      assert.equal(codexMan.description, claudeMan.description);
      assert.equal(agyMan.description, claudeMan.description);
      assert.equal(ccReg.description, claudeMan.description);
    }
  }

  // integration.test.mjs EXPECTED_CASES includes instruction-simplification
  const intText = fs.readFileSync(path.join(REPO_ROOT, 'plugins/mstack-benchmark/tests/integration.test.mjs'), 'utf8');
  const expectedMatch = intText.match(/const EXPECTED_CASES = \[([\s\S]*?)\];/);
  assert.ok(expectedMatch, 'integration.test.mjs must define EXPECTED_CASES');
  assert.match(expectedMatch[1], /'instruction-simplification'/, 'EXPECTED_CASES must include instruction-simplification');
});

test('package: synthetic benchmark and router instruction-simplification evals are executable, self-contained, no-clobber, pass offline CLI and documented rehearsal with zero clients across all 5 install layouts, and pass check-skill and scan-private', () => {
  const checkSkill = path.join(CREATOR_SKILL, 'scripts/check-skill.mjs');
  const scanPrivate = path.join(CREATOR_SKILL, 'scripts/scan-private.mjs');

  for (const skillDir of [BENCH_SKILL, CREATOR_SKILL, BUILD_SKILL, AUTO_SKILL]) {
    const chk = spawnSync(process.execPath, [checkSkill, skillDir], { encoding: 'utf8' });
    assert.equal(chk.status, 0, `check-skill.mjs failed for ${skillDir}:\n${chk.stdout}\n${chk.stderr}`);
  }
  for (const target of [
    CREATOR_SKILL,
    BUILD_SKILL,
    AUTO_SKILL,
    path.join(BENCH_SKILL, 'SKILL.md'),
    path.join(BENCH_SKILL, 'references/instruction-simplification.md'),
    path.join(BENCH_SKILL, 'references/correction-comparison.md'),
    path.join(BENCH_SKILL, 'scripts/correction-comparison.mjs'),
    path.join(BENCH_SKILL, 'evals/instruction-simplification'),
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'AGENTS.md'),
  ]) {
    const scan = spawnSync(process.execPath, [scanPrivate, target], { encoding: 'utf8' });
    assert.equal(scan.status, 0, `scan-private.mjs failed for ${target}:\n${scan.stdout}\n${scan.stderr}`);
  }

  for (const [label, evalDir] of [
    ['mstack-benchmark', path.join(BENCH_SKILL, 'evals/instruction-simplification')],
    ['mstack-auto', path.join(AUTO_SKILL, 'evals/instruction-simplification')],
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
    assert.match(grader, /eligibleForReview/i, `${label} grader must check eligibleForReview`);
    assert.match(grader, /releaseAuthorized/i, `${label} grader must check releaseAuthorized`);
    if (label === 'mstack-auto') {
      assert.match(grader, /`mstack-auto: mstack-benchmark, because `/i, 'auto grader must pin first-line benchmark announcement');
    }

    const work = makeTempDir(`mstack-7d-eval-${label}-`);
    try {
      const first = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.equal(first.status, 0, `${label} first place failed: ${first.stderr}`);
      const second = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.notEqual(second.status, 0, `${label} place-files.sh must refuse clobber`);

      const fr = runCorrCli(['simplify-freeze'], fs.readFileSync(path.join(work, 'simplify-freeze.json'), 'utf8'), { cwd: work });
      assert.equal(fr.status, 0, fr.stderr);
      const { caseSetDigest } = JSON.parse(fr.stdout);
      const br = runCorrCli(['simplify-bind', caseSetDigest], fs.readFileSync(path.join(work, 'simplify-bind.json'), 'utf8'), { cwd: work });
      assert.equal(br.status, 0, br.stderr);
      const { termsDigest } = JSON.parse(br.stdout);
      const pr = runCorrCli(['simplify-preview', termsDigest], fs.readFileSync(path.join(work, 'simplify-preview.json'), 'utf8'), { cwd: work });
      assert.equal(pr.status, 8, `${label} preview must exit 8 (regressed), got ${pr.status}: ${pr.stderr}`);
      const cr = runCorrCli(['simplify-compare', termsDigest], fs.readFileSync(path.join(work, 'simplify-compare.json'), 'utf8'), { cwd: work });
      assert.equal(cr.status, 8, `${label} compare must exit 8 (regressed), got ${cr.status}: ${cr.stderr}`);
      const report = JSON.parse(cr.stdout);
      assert.equal(report.result, 'regressed');
      assert.equal(report.eligibleForReview, false);
      assert.equal(report.releaseAuthorized, false);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  // Test all 5 install layouts (skills copy, skills symlink, 3 plugin layouts) with sentinel clients on PATH and docs rehearsal
  const tmp = makeTempDir('mstack-7d-layouts-');
  try {
    const sentinelBin = path.join(tmp, 'sentinel-bin');
    const sentinelLog = path.join(tmp, 'clients.log');
    fs.mkdirSync(sentinelBin, { recursive: true });
    for (const cliName of ['claude', 'codex', 'agy']) {
      fs.writeFileSync(path.join(sentinelBin, cliName), `#!/usr/bin/env bash\necho "${cliName} $*" >> "${sentinelLog}"\nexit 99\n`, { mode: 0o755 });
    }
    const cleanEnv = { ...process.env, PATH: `${sentinelBin}${path.delimiter}${process.env.PATH}` };

    const copySkill = path.join(tmp, 'skills-copy', 'mstack-benchmark');
    fs.cpSync(BENCH_SKILL, copySkill, { recursive: true });
    const linkParent = path.join(tmp, 'skills-link');
    fs.mkdirSync(linkParent, { recursive: true });
    const linkSkill = path.join(linkParent, 'mstack-benchmark');
    fs.symlinkSync(copySkill, linkSkill);
    const pluginLayouts = [];
    for (const host of ['claude', 'codex', 'antigravity']) {
      const pDir = path.join(tmp, `plugin-${host}`, 'mstack-benchmark');
      fs.cpSync(path.join(REPO_ROOT, 'plugins/mstack-benchmark'), pDir, { recursive: true });
      const manifestRel =
        host === 'claude' ? '.claude-plugin/plugin.json' : host === 'codex' ? '.codex-plugin/plugin.json' : '.antigravity-plugin/plugin.json';
      assert.equal(fs.existsSync(path.join(pDir, manifestRel)), true);
      pluginLayouts.push(path.join(pDir, 'skills/mstack-benchmark'));
    }

    const work = path.join(tmp, 'eval-work');
    fs.mkdirSync(work, { recursive: true });
    const placed = spawnSync('bash', [path.join(BENCH_SKILL, 'evals/instruction-simplification/place-files.sh')], { cwd: work, encoding: 'utf8' });
    assert.equal(placed.status, 0, placed.stderr);

    const fTxt = fs.readFileSync(path.join(work, 'simplify-freeze.json'), 'utf8');
    const bTxt = fs.readFileSync(path.join(work, 'simplify-bind.json'), 'utf8');
    const pTxt = fs.readFileSync(path.join(work, 'simplify-preview.json'), 'utf8');
    const cTxt = fs.readFileSync(path.join(work, 'simplify-compare.json'), 'utf8');

    for (const skillRoot of [copySkill, linkSkill, ...pluginLayouts]) {
      const cli = path.join(skillRoot, 'scripts/correction-comparison.mjs');
      const runEnv = (args, input) =>
        spawnSync(process.execPath, [cli, ...args], { cwd: work, env: cleanEnv, input, encoding: 'utf8' });
      const fr = runEnv(['simplify-freeze'], fTxt);
      assert.equal(fr.status, 0, fr.stderr);
      const { caseSetDigest } = JSON.parse(fr.stdout);
      const br = runEnv(['simplify-bind', caseSetDigest], bTxt);
      assert.equal(br.status, 0, br.stderr);
      const { termsDigest } = JSON.parse(br.stdout);
      const pr = runEnv(['simplify-preview', termsDigest], pTxt);
      assert.equal(pr.status, 8, pr.stderr);
      const cr = runEnv(['simplify-compare', termsDigest], cTxt);
      assert.equal(cr.status, 8, cr.stderr);
      const out = JSON.parse(cr.stdout);
      assert.equal(out.result, 'regressed');
      assert.equal(out.eligibleForReview, false);
      assert.equal(out.releaseAuthorized, false);

      // Unrelated 1A scoring mode still works cleanly without helper skills or client launches
      const scoreRes = spawnSync(
        process.execPath,
        [path.join(skillRoot, 'scripts/score.mjs'), '--case', '01-boundary-conditions', '--reviews', path.join(skillRoot, 'examples/reviews.json'), '--format', 'json'],
        { cwd: work, env: cleanEnv, encoding: 'utf8' },
      );
      assert.equal(scoreRes.status, 0, scoreRes.stderr);
      assert.equal(JSON.parse(scoreRes.stdout).status, 'complete');
    }

    // Run documented offline rehearsal bash block from references/instruction-simplification.md end-to-end
    const refText = fs.readFileSync(path.join(BENCH_SKILL, 'references/instruction-simplification.md'), 'utf8');
    const rehStart = refText.indexOf('## Runnable offline rehearsal');
    assert.ok(rehStart >= 0, 'instruction-simplification.md must include Runnable offline rehearsal');
    const rehBlock = [...refText.slice(rehStart).matchAll(/```bash\r?\n([\s\S]*?)```/g)][0][1];
    const execWork = path.join(tmp, 'doc-rehearsal-cwd');
    fs.mkdirSync(execWork, { recursive: true });
    const rehRun = spawnSync('bash', ['-c', rehBlock.replaceAll('<skill-folder>', BENCH_SKILL)], {
      cwd: execWork,
      env: cleanEnv,
      encoding: 'utf8',
    });
    assert.equal(rehRun.status, 0, `docs rehearsal failed:\nSTDOUT:\n${rehRun.stdout}\nSTDERR:\n${rehRun.stderr}`);
    const rehLines = rehRun.stdout.trim().split('\n').filter(Boolean);
    const lastRehJson = JSON.parse(rehLines[rehLines.length - 1]);
    assert.equal(lastRehJson.result, 'regressed');
    assert.equal(lastRehJson.eligibleForReview, false);
    assert.equal(lastRehJson.releaseAuthorized, false);
    assert.deepEqual(fs.readdirSync(execWork), [], 'docs rehearsal must leave CWD clean');

    assert.equal(fs.existsSync(sentinelLog), false, 'offline commands and rehearsal must launch zero external clients');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('package: creator simplification.md, sibling docs, and both 7D eval fixtures distinguish 20 distinct case-and-snapshot 7B termsDigest bindings from 60 separate trial receipts with unique gradingDigest', () => {
  const docTargets = [
    ['creator simplification.md', path.join(CREATOR_SKILL, 'references/simplification.md')],
    ['benchmark instruction-simplification.md', path.join(BENCH_SKILL, 'references/instruction-simplification.md')],
    ['build correction-review.md', path.join(BUILD_SKILL, 'references/correction-review.md')],
    ['README.md', path.join(REPO_ROOT, 'README.md')],
    ['AGENTS.md', path.join(REPO_ROOT, 'AGENTS.md')],
  ];

  for (const [label, filePath] of docTargets) {
    const text = fs.readFileSync(filePath, 'utf8');
    assert.doesNotMatch(
      text,
      /20(?:\s+distinct)?\s+per-case-snapshot\s+7B\s+receipts/i,
      `${label} must not conflate 20 per-case-snapshot 7B termsDigest bindings with 7B receipts`,
    );
    assert.match(
      text,
      /60\s+separate\s+trial\s+receipts[\s\S]*unique\s+`?gradingDigest`?/i,
      `${label} must specify 60 separate trial receipts with unique gradingDigest`,
    );
    assert.match(
      text,
      /20\s+(?:distinct|separate)\s+(?:case-and-snapshot\s+7B|7B\s+case-snapshot)\s+`?termsDigest`?\s+bindings/i,
      `${label} must specify 20 distinct/separate case-and-snapshot 7B termsDigest bindings`,
    );
  }

  for (const [label, placePath] of [
    ['mstack-benchmark eval', path.join(BENCH_SKILL, 'evals/instruction-simplification/place-files.sh')],
    ['mstack-auto eval', path.join(AUTO_SKILL, 'evals/instruction-simplification/place-files.sh')],
  ]) {
    const work = makeTempDir('mstack-7d-20v60-');
    try {
      const placed = spawnSync('bash', [placePath], { cwd: work, encoding: 'utf8' });
      assert.equal(placed.status, 0, `${label} place-files.sh failed: ${placed.stderr}`);

      const freezeObj = JSON.parse(fs.readFileSync(path.join(work, 'simplify-freeze.json'), 'utf8'));
      const bindObj = JSON.parse(fs.readFileSync(path.join(work, 'simplify-bind.json'), 'utf8'));
      const cmpObj = JSON.parse(fs.readFileSync(path.join(work, 'simplify-compare.json'), 'utf8'));

      const fr = runCorrCli(['simplify-freeze'], freezeObj, { cwd: work });
      assert.equal(fr.status, 0, fr.stderr);
      const { caseSetDigest } = JSON.parse(fr.stdout);
      const br = runCorrCli(['simplify-bind', caseSetDigest], bindObj, { cwd: work });
      assert.equal(br.status, 0, br.stderr);
      const { termsDigest: cmpTermsDigest } = JSON.parse(br.stdout);

      assert.equal(cmpObj.pairs.length, 30, `${label} must have 30 pairs`);
      const gradingDigests = new Set();
      const terms7bCounts = new Map();
      let receiptCount = 0;

      for (const pair of cmpObj.pairs) {
        for (const side of ['before', 'after']) {
          const cell = pair[side];
          assert.ok(cell && cell.receipt, `${label} missing ${side} receipt for ${pair.id}#${pair.rep}`);
          receiptCount += 1;
          gradingDigests.add(cell.receipt.gradingDigest);
          terms7bCounts.set(cell.receipt.termsDigest, (terms7bCounts.get(cell.receipt.termsDigest) ?? 0) + 1);
        }
      }

      assert.equal(receiptCount, 60, `${label} must contain 60 separate trial receipts`);
      assert.equal(gradingDigests.size, 60, `${label} must contain 60 unique gradingDigest values`);
      assert.equal(terms7bCounts.size, 20, `${label} must span exactly 20 distinct case-and-snapshot 7B termsDigest bindings`);
      assert.equal(terms7bCounts.has(cmpTermsDigest), false, `${label} 7D comparison termsDigest must be distinct from every 7B termsDigest`);
      for (const [digest, count] of terms7bCounts.entries()) {
        assert.equal(count, 3, `${label} 7B termsDigest ${digest} must bind exactly 3 repetition trials`);
      }
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
});

test('freeze: instruction-simplification.md defines actionable 7D pre-trial custodian handoff between simplify-bind and simplify-preview with ten hidden cases, no original proof, ordered 20-pair 7B checks, fresh trial refs, actual verify, and 7D commands replacing 7C', () => {
  const text = fs.readFileSync(path.join(BENCH_SKILL, 'references/instruction-simplification.md'), 'utf8');

  const bindIdx = text.indexOf('## Bind authorized candidate and edit metrics (`simplify-bind`)');
  const handoffIdx = text.indexOf('## Pre-trial custodian handoff and 7D custody checks');
  const previewIdx = text.indexOf('## Preview and compare required assertions (`simplify-preview` and `simplify-compare`)');
  assert.ok(bindIdx >= 0 && handoffIdx > bindIdx && previewIdx > handoffIdx, 'Pre-trial custodian handoff section must appear between simplify-bind and simplify-preview');

  const handoff = text.slice(handoffIdx, previewIdx);
  assert.doesNotMatch(handoff, FORBIDDEN_HOST_TOOLS, 'handoff section must remain host-neutral');

  // Non-writer custodian, no writer exposure, relevant 7C custody checks adapted with 7D exceptions
  assert.match(handoff, /independent non-writer custodian/i, 'must require an independent non-writer custodian');
  assert.match(handoff, /references\/correction-comparison\.md/, 'must reference correction-comparison.md custody checks');
  assert.match(handoff, /no writer exposure|zero writer exposure|conceal[\s\S]*from any writer/i, 'must forbid writer exposure');
  assert.match(handoff, /ten hidden[\s\S]*cases|all ten[\s\S]*hidden/i, 'must specify ten hidden cases');
  assert.match(handoff, /every assertion mandatory[\s\S]*contract[\s\S]*assertions/i, 'must require every assertion mandatory (contract === assertions)');
  assert.match(handoff, /no original (?:7B )?(?:failing )?proof/i, 'must explicitly exclude 7C original proof recheck');
  assert.match(
    handoff,
    /`simplify-freeze`, `simplify-bind`, `simplify-preview`, and `simplify-compare`\)? replace (?:the )?7C `freeze`, `bind`, and `compare`/i,
    'must state 7D review and binding commands replace 7C ones',
  );

  // Ordered per-pair pre-trial checks across all 20 case-and-snapshot pairs
  const scanApproveFreezeOrder =
    /`scan-private\.mjs`[\s\S]*exit `0`[\s\S]*user outside every writer context[\s\S]*manual(?:ly)? review sanitization[\s\S]*explicit approval[\s\S]*exact full case[\s\S]*graders[\s\S]*snapshot[\s\S]*permissions[\s\S]*before that pair's first freeze[\s\S]*`mstack-skill-creator` `freeze`[\s\S]*repeat both `scan-private\.mjs` and `freeze`/i;
  assert.match(handoff, scanApproveFreezeOrder, 'must enforce ordered scan, sanitization review, manual exact approval before first freeze, first freeze, and repeat scan+freeze');
  assert.match(handoff, /block on (?:a )?role conflict or missing consent/i, 'must block on role conflict or missing consent');
  assert.match(handoff, /all 20 case-and-snapshot pairs/i, 'must cover all 20 case-and-snapshot pairs before trials');
  assert.match(
    handoff,
    /`terms\.snapshotDigest` equals `frozen\.baseline` for `before` cells and `candidate` for `after` cells/i,
    'must check proper-side snapshot binding before trials',
  );
  assert.match(handoff, /independently retain[\s\S]*20[\s\S]*7B `termsDigest`/i, 'must independently retain all 20 per-case-snapshot 7B termsDigests');
  assert.match(handoff, /fresh opaque private trial reference[\s\S]*60 unique `gradingDigest`/i, 'must require fresh trial reference in evidence each time for 60 unique gradingDigests');
  assert.match(handoff, /actual[\s\S]*`mstack-skill-creator` `verify`[\s\S]*independently retained 7B `termsDigest`/i, 'must require actual 7B verify against retained 7B termsDigest');
});
