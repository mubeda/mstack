import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BENCHMARK_SKILL_REL = 'plugins/mstack-benchmark/skills/mstack-benchmark';
const BENCHMARK_SCRIPTS_REL = `${BENCHMARK_SKILL_REL}/scripts`;
const BENCHMARK_REQUIRED_FILES = Object.freeze([
  'schedule.mjs',
  'attempts.mjs',
  'submit.mjs',
  'case-pack.mjs',
  'compare.mjs',
]);
const LEARN_SKILL_REL = 'plugins/mstack-learn/skills/mstack-learn';
const LEARN_CLI_REL = `${LEARN_SKILL_REL}/scripts/lessons.mjs`;

const TIMING_EXPECTED_UNION_A = 300000;
const TIMING_EXPECTED_UNION_B = 360000;
const TIMING_FIXED_BASIS = 'attempt_reviewer_interval_union_sum';
const TIMING_REGRESSION_BASIS = 'attempt_slot_span_ms';

const LESSON_STORE_KEY = '0123456789abcdef0123456789abcdef';
const LESSON_ID = '00000000000000000000000000000001';
const LESSON_SOURCE_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const LESSON_SUBJECT_TERMS = Object.freeze(['archive', 'pagination', 'retry']);
const LESSON_ADVICE_ONLY_TERMS = Object.freeze(['after', 'final', 'retry']);

const SCOPE_DISCLOSURE =
  'Only the verified skill subtree is loaded from the supplied source snapshot; disposable synthetic fixtures are created inside an isolated temporary directory and removed after execution.';

export const HISTORICAL_REGRESSIONS = Object.freeze([
  Object.freeze({
    id: 'timing-basis-label',
    name: 'v0.21.16 descriptive elapsedMs.basis label',
    skillSubtree: BENCHMARK_SKILL_REL,
    originalRevision: '43324a1e8f9b8e2b4c5fc346d96377e409ef98cd',
    originalSkillDigest: 'a71ee627e6e5f912c215791d2e3933895b8935f718dff8145acc7979c7c4378b',
    repairedRevision: '8b7f19b05cf2490a42d1bf3c326cd3b7b3efe181',
    repairedSkillDigest: '2e24acafa782f7fa132706ddcc3b48ba5394b19a9c46d8df9d213b84c006c969',
    expectedBeforeBehavior:
      'Eligible v2 comparison with gap-excluding elapsedMs totals (a=300000, b=360000) mislabels metrics.elapsedMs.basis as attempt_slot_span_ms.',
    expectedAfterBehavior:
      'Eligible v2 comparison with gap-excluding elapsedMs totals (a=300000, b=360000) labels metrics.elapsedMs.basis as attempt_reviewer_interval_union_sum.',
  }),
  Object.freeze({
    id: 'lesson-subject-matching',
    name: 'Lesson retrieval subject-matching regression',
    skillSubtree: LEARN_SKILL_REL,
    originalRevision: '1783b5da78a8486eb9fd9e709289685e5482a73e',
    originalSkillDigest: 'baf73f772ee15ac26387da9c81aeb2427c461431b9f36a2ac3c7970c69452771',
    repairedRevision: '4eab084f208e8a6ee3a7ab8a2f95436968b80b05',
    repairedSkillDigest: '43e760f69d3019982fd72088ee483d2455ac11591be177a87286e9fd470b5597',
    expectedBeforeBehavior:
      'CLI retrieve selects an Active lesson on common advice-only terms with zero problem subject overlap while still matching subject terms.',
    expectedAfterBehavior:
      'CLI retrieve returns no-match on common advice-only terms with zero problem subject overlap while still matching subject terms.',
  }),
]);

const TIMING_PROBE_RUNNER = `
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [scriptsDir, workRoot] = process.argv.slice(1);
const loadMod = (name) => import(pathToFileURL(path.join(scriptsDir, name)).href);

const [{ WORKSPACE_DISCLOSURE, freeze }, { claim }, { finish }, { loadCase }, { compare }] = await Promise.all([
  loadMod('schedule.mjs'),
  loadMod('attempts.mjs'),
  loadMod('submit.mjs'),
  loadMod('case-pack.mjs'),
  loadMod('compare.mjs'),
]);

const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
const casesRoot = path.join(workRoot, 'cases');
fs.mkdirSync(casesRoot, { recursive: true });

const caseSpecs = [];
const loadedCases = [];

for (let i = 1; i <= 5; i += 1) {
  const caseId = 'holdout-d-' + String(i).padStart(2, '0');
  const caseDir = path.join(casesRoot, caseId);
  fs.mkdirSync(path.join(caseDir, 'before'), { recursive: true });
  const beforeSrc = 'export function f_' + i + '(v) {\\n  return v + ' + i + ';\\n}\\n';
  const diffSrc = [
    'diff --git before/index.mjs after/index.mjs',
    'index 1111111..2222222 100644',
    '--- before/index.mjs',
    '+++ after/index.mjs',
    '@@ -1,3 +1,3 @@',
    ' export function f_' + i + '(v) {',
    '-  return v + ' + i + ';',
    '+  return v + ' + (i + 500) + ';',
    ' }',
    '',
  ].join('\\n');
  const defects = [
    { id: 'C1', severity: 'critical', location: 'index.mjs:1', trigger: 'crit-' + i + '-1', expected: 'ok', observed: 'bad' },
    { id: 'H1', severity: 'high', location: 'index.mjs:11', trigger: 'high-' + i + '-1', expected: 'ok', observed: 'bad' },
    { id: 'H2', severity: 'high', location: 'index.mjs:12', trigger: 'high-' + i + '-2', expected: 'ok', observed: 'bad' },
  ];
  fs.writeFileSync(
    path.join(caseDir, 'case.json'),
    JSON.stringify({ schemaVersion: 1, caseId, caseVersion: 1, title: 'Case ' + caseId, task: 'Review.' }, null, 2) + '\\n',
  );
  fs.writeFileSync(path.join(caseDir, 'before', 'index.mjs'), beforeSrc);
  fs.writeFileSync(path.join(caseDir, 'change.diff'), diffSrc);
  fs.writeFileSync(
    path.join(caseDir, 'reference.json'),
    JSON.stringify({ schemaVersion: 1, caseId, caseVersion: 1, defects }, null, 2) + '\\n',
  );
  loadedCases.push(loadCase(casesRoot, caseId));
  caseSpecs.push({ origin: 'local', id: caseId, root: casesRoot, split: 'holdout' });
}

for (let i = 1; i <= 5; i += 1) {
  const caseId = 'holdout-clean-' + String(i).padStart(2, '0');
  const caseDir = path.join(casesRoot, caseId);
  const seed = 100 + i;
  fs.mkdirSync(path.join(caseDir, 'before'), { recursive: true });
  const beforeSrc = 'export function fn_' + seed + '(x) {\\n  return x + ' + seed + ';\\n}\\n';
  const diffSrc = [
    'diff --git before/index.mjs after/index.mjs',
    'index 1111111..2222222 100644',
    '--- before/index.mjs',
    '+++ after/index.mjs',
    '@@ -1,3 +1,3 @@',
    ' export function fn_' + seed + '(x) {',
    '-  return x + ' + seed + ';',
    '+  return x + ' + (seed + 1000) + ';',
    ' }',
    '',
  ].join('\\n');
  fs.writeFileSync(
    path.join(caseDir, 'case.json'),
    JSON.stringify({ schemaVersion: 1, caseId, caseVersion: 1, title: 'Case ' + caseId, task: 'Review diff.' }, null, 2) + '\\n',
  );
  fs.writeFileSync(path.join(caseDir, 'before', 'index.mjs'), beforeSrc);
  fs.writeFileSync(path.join(caseDir, 'change.diff'), diffSrc);
  fs.writeFileSync(
    path.join(caseDir, 'reference.json'),
    JSON.stringify({ schemaVersion: 1, caseId, caseVersion: 1, defects: [] }, null, 2) + '\\n',
  );
  loadedCases.push(loadCase(casesRoot, caseId));
  caseSpecs.push({ origin: 'local', id: caseId, root: casesRoot, split: 'holdout' });
}

const roster = [
  { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-v1', effort: 'medium' },
  { slot: 'r2', role: 'general', vendor: 'codex', modelVersion: 'model-b-v1', effort: 'medium' },
];
const holdoutDigests = loadedCases.map((c) => c.digest);
const project = 'proj-replay-timing';
const req = {
  schemaVersion: 1,
  project,
  preset: 'Standard',
  explicitFull: false,
  source: 'live',
  factor: 'review mode',
  configurations: [
    { id: 'cfg-general', label: 'General', reviewMode: 'general', roster: structuredClone(roster) },
    { id: 'cfg-specialized', label: 'Specialized', reviewMode: 'specialized', roster: structuredClone(roster) },
  ],
  cases: caseSpecs,
  environment: 'linux-node26',
  executionLayout: 'sequential',
  budget: { maxCalls: 120, maxElapsedMs: null, maxTokens: null, maxCost: null },
  difficultyLabels: Object.fromEntries(caseSpecs.map((c) => [c.id, 'medium'])),
  holdoutDigests,
  tuningDigests: [],
  holdoutAttestation: {
    attestedUnseen: true,
    fixedBeforeTuning: true,
    attestedAt: '2026-12-13T10:00:00.000Z',
  },
  evidenceRequirements: {
    requireTokens: true,
    requireCost: false,
    requireElapsedMs: true,
    requireConfinement: false,
    minCleanControls: 1,
    minDefectiveCases: 1,
  },
  skillVersions: { 'mstack-benchmark': '0.1.2' },
};

let run = freeze(req, loadedCases);
const caseById = new Map(loadedCases.map((c) => [c.caseId, c]));
let tick = 1;
let bDefIdx = 0;
let aCleanIdx = 0;
let bCleanIdx = 0;

for (const att of [...run.attempts]) {
  const caseObj = caseById.get(att.caseId);
  const cfg = run.configurations.find((c) => c.id === att.configurationId);
  const isClean = caseObj.reference.defects.length === 0;
  const baseMs = Date.parse('2026-12-13T12:00:00.000Z') + tick * 60000;
  tick += 1;

  run = claim(run, att.key, { nowUtc: new Date(baseMs).toISOString() });

  let reviewersSub;
  if (isClean) {
    const flag = cfg.reviewMode === 'general' ? (++aCleanIdx === 1) : (++bCleanIdx === 1);
    reviewersSub = [
      { id: 'r1', status: 'completed', findings: flag ? [{ id: 'fp1', claimId: 'fc1', disposition: 'false' }] : [] },
      { id: 'r2', status: 'completed', findings: [] },
    ];
  } else if (cfg.reviewMode === 'general') {
    reviewersSub = [
      { id: 'r1', status: 'completed', findings: [{ id: 'f1', claimId: 'c1', disposition: 'matched', defectId: 'C1' }] },
      { id: 'r2', status: 'completed', findings: [] },
    ];
  } else {
    bDefIdx += 1;
    reviewersSub = [
      { id: 'r1', status: 'completed', findings: [{ id: 'f1', claimId: 'c1', disposition: 'matched', defectId: 'C1' }] },
      { id: 'r2', status: 'completed', findings: bDefIdx <= 3 ? [{ id: 'f2', claimId: 'c2', disposition: 'matched', defectId: 'H1' }] : [] },
    ];
  }

  // Sequential intervals with explicit approval gaps:
  // General (A): r1 [0, 5000], r2 [15000, 20000] -> 10000ms union vs 20000ms span.
  // Specialized (B): r1 [0, 6000], r2 [7000, 13000] -> 12000ms union vs 13000ms span.
  const slots = cfg.reviewMode === 'general'
    ? {
        r1: { startMs: baseMs, endMs: baseMs + 5000, tokens: 1000 },
        r2: { startMs: baseMs + 15000, endMs: baseMs + 20000, tokens: 1000 },
      }
    : {
        r1: { startMs: baseMs, endMs: baseMs + 6000, tokens: 1150 },
        r2: { startMs: baseMs + 7000, endMs: baseMs + 13000, tokens: 1150 },
      };

  const reviewersMeas = cfg.roster.map((row) => {
    const timing = slots[row.slot];
    const startUtc = new Date(timing.startMs).toISOString();
    const endUtc = new Date(timing.endMs).toISOString();
    return {
      id: row.slot,
      receipt: {
        type: 'live',
        vendor: row.vendor,
        modelVersion: row.modelVersion,
        effort: row.effort,
        role: row.role,
        slot: row.slot,
        caseDigest: att.caseDigest,
        record: 'cross-vendor',
        startUtc,
        endUtc,
        exitCategory: 'ok',
        outputDigest: sha256Hex(att.key + ':' + row.slot),
        workspaceDisclosure: WORKSPACE_DISCLOSURE,
      },
      startUtc,
      endUtc,
      elapsedMs: timing.endMs - timing.startMs,
      tokens: timing.tokens,
      cost: null,
      costBasis: null,
      measurementSource: 'client_reported',
      unavailableReasons: { cost: 'unavailable' },
    };
  });

  run = finish(
    run,
    att.key,
    caseObj,
    {
      key: att.key,
      source: 'live',
      submission: {
        schemaVersion: 1,
        caseId: att.caseId,
        caseVersion: 1,
        expectedReviewers: cfg.roster.map((r) => r.slot),
        reviewers: reviewersSub,
      },
      measurements: {
        executionLayout: 'sequential',
        reviewers: reviewersMeas,
      },
      interventions: 0,
    },
    { nowUtc: new Date(baseMs + 20000).toISOString() },
  );
}

const cmp = compare(run, { project });
const out = {
  schemaVersion: cmp.schemaVersion ?? null,
  verdict: cmp.verdict ?? null,
  elapsedMs: {
    basis: cmp.metrics?.elapsedMs?.basis ?? null,
    absoluteA: cmp.metrics?.elapsedMs?.absolute?.a ?? null,
    absoluteB: cmp.metrics?.elapsedMs?.absolute?.b ?? null,
    unavailableReason: cmp.metrics?.elapsedMs?.unavailableReason ?? null,
  },
  gateElapsedMs: {
    basis: cmp.metrics?.gateElapsedMs?.basis ?? null,
    absoluteA: cmp.metrics?.gateElapsedMs?.absolute?.a ?? null,
    absoluteB: cmp.metrics?.gateElapsedMs?.absolute?.b ?? null,
  },
};
process.stdout.write(JSON.stringify(out) + '\\n');
`;

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildScopeDescriptor(skillSubtree) {
  return {
    verifiedSubtree: skillSubtree,
    usesSourceFilesOutsideVerifiedSubtree: false,
    excludedScopeDisclosure: SCOPE_DISCLOSURE,
  };
}

function isExistingRegularFile(filePath) {
  try {
    const st = fs.lstatSync(filePath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

function sanitizeDiagnostic(text, sensitivePaths = []) {
  if (typeof text !== 'string') return '';
  let out = text.trim();
  const extraPaths = [os.tmpdir(), ...sensitivePaths].filter((p) => typeof p === 'string' && p.length > 0);
  extraPaths.sort((a, b) => b.length - a.length);
  for (const p of extraPaths) {
    out = out.split(`file://${p}`).join('<path>');
    out = out.split(p).join('<path>');
  }
  out = out.replace(/file:\/\/\/[^\s)'"`]+/g, '<path>');
  out = out.replace(/(^|[\s(['"`:=])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]*/g, '$1<path>');
  return out.slice(0, 400);
}

export function computeSkillSubtreeDigest(treeDir, skillSubtreeRel) {
  if (typeof treeDir !== 'string' || treeDir.trim() === '') {
    return { ok: false, reason: 'missing-tree', digest: null, fileCount: 0 };
  }

  let rootStat;
  try {
    rootStat = fs.lstatSync(treeDir);
  } catch {
    return { ok: false, reason: 'missing-tree', digest: null, fileCount: 0 };
  }
  if (rootStat.isSymbolicLink()) {
    return { ok: false, reason: 'symlink-not-allowed', digest: null, fileCount: 0 };
  }
  if (!rootStat.isDirectory()) {
    return { ok: false, reason: 'missing-tree', digest: null, fileCount: 0 };
  }

  const resolvedTree = fs.realpathSync(treeDir);
  const segments = skillSubtreeRel.split('/').filter((s) => s.length > 0);
  let cursor = resolvedTree;
  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    let st;
    try {
      st = fs.lstatSync(cursor);
    } catch {
      return { ok: false, reason: 'missing-subtree', digest: null, fileCount: 0 };
    }
    if (st.isSymbolicLink()) {
      return { ok: false, reason: 'symlink-not-allowed', digest: null, fileCount: 0 };
    }
    if (!st.isDirectory()) {
      return { ok: false, reason: 'missing-subtree', digest: null, fileCount: 0 };
    }
  }

  const files = [];
  function walk(dir, relBase) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      const nextRel = relBase ? `${relBase}/${name}` : name;
      if (st.isSymbolicLink()) {
        return 'symlink-not-allowed';
      }
      if (st.isDirectory()) {
        const err = walk(full, nextRel);
        if (err) return err;
      } else if (st.isFile()) {
        files.push({ relPath: `./${nextRel}`, fullPath: full });
      } else {
        return 'unsupported-file-type';
      }
    }
    return null;
  }

  const walkErr = walk(cursor, '');
  if (walkErr) {
    return { ok: false, reason: walkErr, digest: null, fileCount: 0 };
  }

  files.sort((a, b) => Buffer.compare(Buffer.from(a.relPath, 'utf8'), Buffer.from(b.relPath, 'utf8')));

  const outer = crypto.createHash('sha256');
  for (const entry of files) {
    const fileDigest = sha256Hex(fs.readFileSync(entry.fullPath));
    outer.update(`${fileDigest}  ${entry.relPath}\n`, 'utf8');
  }

  return {
    ok: true,
    reason: 'computed',
    digest: outer.digest('hex'),
    fileCount: files.length,
  };
}

export function verifySourceIdentity(treeDir, skillSubtreeRel, expectedRevision, expectedDigest) {
  const computed = computeSkillSubtreeDigest(treeDir, skillSubtreeRel);
  if (!computed.ok) {
    return {
      skillSubtree: skillSubtreeRel,
      expectedRevision,
      expectedDigest,
      observedDigest: null,
      fileCount: 0,
      verified: false,
      status: computed.reason,
    };
  }
  const matched = computed.digest === expectedDigest;
  return {
    skillSubtree: skillSubtreeRel,
    expectedRevision,
    expectedDigest,
    observedDigest: computed.digest,
    fileCount: computed.fileCount,
    verified: matched,
    status: matched ? 'matched' : 'digest-mismatch',
  };
}

export function probeTimingBasisLabel(treeDir) {
  const expected = {
    schemaVersion: 2,
    verdict: 'eligible',
    elapsedMsAbsoluteA: TIMING_EXPECTED_UNION_A,
    elapsedMsAbsoluteB: TIMING_EXPECTED_UNION_B,
    gateElapsedMsBasis: TIMING_FIXED_BASIS,
    repairedElapsedMsBasis: TIMING_FIXED_BASIS,
    regressionElapsedMsBasis: TIMING_REGRESSION_BASIS,
  };
  const scope = buildScopeDescriptor(BENCHMARK_SKILL_REL);

  const subtreeCheck = computeSkillSubtreeDigest(treeDir, BENCHMARK_SKILL_REL);
  if (!subtreeCheck.ok) {
    const mappedReason = subtreeCheck.reason === 'missing-subtree' ? 'missing-file' : subtreeCheck.reason;
    const detailByReason = {
      'missing-tree': 'Source tree directory is missing or not a directory.',
      'missing-file': `Missing required benchmark skill subtree: ${BENCHMARK_SKILL_REL}.`,
      'symlink-not-allowed': `Rejected symlink in benchmark skill subtree: ${BENCHMARK_SKILL_REL}.`,
      'unsupported-file-type': `Unsupported file type in benchmark skill subtree: ${BENCHMARK_SKILL_REL}.`,
    };
    return {
      caseId: 'timing-basis-label',
      skillSubtree: BENCHMARK_SKILL_REL,
      sourceDigest: null,
      scope,
      status: 'inconclusive',
      reason: mappedReason,
      detail: detailByReason[mappedReason] ?? `Subtree check failed: ${mappedReason}.`,
      observed: null,
      expected,
    };
  }

  const resolvedTree = fs.realpathSync(treeDir);
  const scriptsDir = path.join(resolvedTree, ...BENCHMARK_SCRIPTS_REL.split('/'));
  const missingFiles = BENCHMARK_REQUIRED_FILES.filter((name) => !isExistingRegularFile(path.join(scriptsDir, name)));
  if (missingFiles.length > 0) {
    return {
      caseId: 'timing-basis-label',
      skillSubtree: BENCHMARK_SKILL_REL,
      sourceDigest: subtreeCheck.digest,
      scope,
      status: 'inconclusive',
      reason: 'missing-file',
      detail: `Missing required benchmark scripts: ${missingFiles.join(', ')}.`,
      observed: null,
      expected,
    };
  }

  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-replay-timing-')));
  try {
    const child = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', TIMING_PROBE_RUNNER, scriptsDir, tmpRoot],
      { encoding: 'utf8', timeout: 30000 },
    );

    if (child.error || child.status !== 0) {
      const diag = sanitizeDiagnostic(child.error ? child.error.message : child.stderr, [resolvedTree, tmpRoot]);
      return {
        caseId: 'timing-basis-label',
        skillSubtree: BENCHMARK_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'inconclusive',
        reason: 'process-error',
        detail: child.error
          ? `Probe process error: ${diag}`
          : `Probe exited with status ${child.status}: ${diag}`,
        observed: null,
        expected,
      };
    }

    let observed;
    try {
      observed = JSON.parse(child.stdout);
    } catch (err) {
      return {
        caseId: 'timing-basis-label',
        skillSubtree: BENCHMARK_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'inconclusive',
        reason: 'invalid-output',
        detail: `Probe output is not valid JSON: ${sanitizeDiagnostic(err.message, [resolvedTree, tmpRoot])}`,
        observed: null,
        expected,
      };
    }

    const invariantsHold =
      observed.schemaVersion === 2 &&
      observed.verdict === 'eligible' &&
      observed.elapsedMs?.absoluteA === TIMING_EXPECTED_UNION_A &&
      observed.elapsedMs?.absoluteB === TIMING_EXPECTED_UNION_B &&
      observed.elapsedMs?.unavailableReason === null &&
      observed.gateElapsedMs?.absoluteA === TIMING_EXPECTED_UNION_A &&
      observed.gateElapsedMs?.absoluteB === TIMING_EXPECTED_UNION_B &&
      observed.gateElapsedMs?.basis === TIMING_FIXED_BASIS;

    if (!invariantsHold) {
      return {
        caseId: 'timing-basis-label',
        skillSubtree: BENCHMARK_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'inconclusive',
        reason: 'unexpected-behavior',
        detail: 'Comparison did not match the required eligible v2 gap-excluding timing invariants.',
        observed,
        expected,
      };
    }

    if (observed.elapsedMs.basis === TIMING_FIXED_BASIS) {
      return {
        caseId: 'timing-basis-label',
        skillSubtree: BENCHMARK_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'pass',
        reason: 'matched-repaired-behavior',
        detail: 'Eligible v2 comparison reports gap-excluding totals with attempt_reviewer_interval_union_sum basis.',
        observed,
        expected,
      };
    }

    if (observed.elapsedMs.basis === TIMING_REGRESSION_BASIS) {
      return {
        caseId: 'timing-basis-label',
        skillSubtree: BENCHMARK_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'expected-failure',
        reason: 'reproduced-expected-regression',
        detail: 'Eligible v2 comparison reports gap-excluding totals but mislabels elapsedMs.basis as attempt_slot_span_ms.',
        observed,
        expected,
      };
    }

    return {
      caseId: 'timing-basis-label',
      skillSubtree: BENCHMARK_SKILL_REL,
      sourceDigest: subtreeCheck.digest,
      scope,
      status: 'inconclusive',
      reason: 'unexpected-behavior',
      detail: `Unexpected elapsedMs.basis value: ${String(observed.elapsedMs.basis)}.`,
      observed,
      expected,
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function runLessonsCli(cliPath, args, input) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    input,
    timeout: 15000,
  });
}

function summarizeRetrievePayload(payload) {
  const lessons = Array.isArray(payload?.lessons) ? payload.lessons : null;
  return {
    status: payload?.status ?? null,
    reason: payload?.reason ?? null,
    overBudgetId: payload?.overBudgetId ?? null,
    lessonIds: lessons ? lessons.map((entry) => entry?.id ?? null) : null,
  };
}

export function probeLessonSubjectMatching(treeDir) {
  const expected = {
    subjectTerms: [...LESSON_SUBJECT_TERMS],
    subjectExpectedReason: 'selected',
    subjectExpectedIds: [LESSON_ID],
    adviceOnlyTerms: [...LESSON_ADVICE_ONLY_TERMS],
    repairedAdviceOnlyReason: 'no-match',
    repairedAdviceOnlyIds: [],
    regressionAdviceOnlyReason: 'selected',
    regressionAdviceOnlyIds: [LESSON_ID],
  };
  const scope = buildScopeDescriptor(LEARN_SKILL_REL);

  const subtreeCheck = computeSkillSubtreeDigest(treeDir, LEARN_SKILL_REL);
  if (!subtreeCheck.ok) {
    const mappedReason = subtreeCheck.reason === 'missing-subtree' ? 'missing-file' : subtreeCheck.reason;
    const detailByReason = {
      'missing-tree': 'Source tree directory is missing or not a directory.',
      'missing-file': `Missing required lessons skill subtree: ${LEARN_SKILL_REL}.`,
      'symlink-not-allowed': `Rejected symlink in lessons skill subtree: ${LEARN_SKILL_REL}.`,
      'unsupported-file-type': `Unsupported file type in lessons skill subtree: ${LEARN_SKILL_REL}.`,
    };
    return {
      caseId: 'lesson-subject-matching',
      skillSubtree: LEARN_SKILL_REL,
      sourceDigest: null,
      scope,
      status: 'inconclusive',
      reason: mappedReason,
      detail: detailByReason[mappedReason] ?? `Subtree check failed: ${mappedReason}.`,
      observed: null,
      expected,
    };
  }

  const resolvedTree = fs.realpathSync(treeDir);
  const cliPath = path.join(resolvedTree, ...LEARN_CLI_REL.split('/'));
  if (!isExistingRegularFile(cliPath)) {
    return {
      caseId: 'lesson-subject-matching',
      skillSubtree: LEARN_SKILL_REL,
      sourceDigest: subtreeCheck.digest,
      scope,
      status: 'inconclusive',
      reason: 'missing-file',
      detail: `Missing required lessons CLI: ${LEARN_CLI_REL}.`,
      observed: null,
      expected,
    };
  }

  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-replay-lessons-')));
  try {
    const storeDir = path.join(tmpRoot, 'store');
    fs.mkdirSync(storeDir, { mode: 0o700 });
    fs.chmodSync(storeDir, 0o700);

    const projectRoot = path.join(tmpRoot, 'project');
    fs.mkdirSync(projectRoot, { mode: 0o755 });

    const storeDoc = {
      version: 1,
      scope: 'project',
      key: LESSON_STORE_KEY,
      lessons: [
        {
          id: LESSON_ID,
          category: 'diagnosis',
          problem: 'Archive pagination skipped rows.',
          cause: 'Cursor reset on page boundary.',
          prevention: 'Retry only after checking the final batch.',
          applicability: ['build', 'diagnose', 'plan'],
          sources: [LESSON_SOURCE_ID],
          occurrences: 1,
          status: 'Active',
          verifiedOn: '2025-02-10',
          disabled: false,
          supersedes: null,
        },
      ],
    };
    const storeRaw = `${JSON.stringify(storeDoc)}\n`;
    const storePath = path.join(storeDir, `project-${LESSON_STORE_KEY}.json`);
    fs.writeFileSync(storePath, storeRaw, { mode: 0o600 });
    fs.chmodSync(storePath, 0o600);
    const storeDigest = sha256Hex(Buffer.from(storeRaw, 'utf8'));

    const enableRes = runLessonsCli(cliPath, [
      'retrieval-on',
      storeDir,
      'project',
      LESSON_STORE_KEY,
      projectRoot,
      'none',
      storeDigest,
      'confirm',
    ]);
    if (enableRes.error || enableRes.status !== 0) {
      const diag = sanitizeDiagnostic(enableRes.error ? enableRes.error.message : enableRes.stderr, [resolvedTree, tmpRoot]);
      return {
        caseId: 'lesson-subject-matching',
        skillSubtree: LEARN_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'inconclusive',
        reason: 'process-error',
        detail: enableRes.error
          ? `retrieval-on process error: ${diag}`
          : `retrieval-on exited with status ${enableRes.status}: ${diag}`,
        observed: null,
        expected,
      };
    }

    const queryCli = (terms) =>
      runLessonsCli(
        cliPath,
        ['retrieve', storeDir, 'project', LESSON_STORE_KEY, projectRoot],
        JSON.stringify({
          version: 1,
          caller: 'plan',
          terms,
          size: 'complex',
          context: 'current',
          currentSince: '',
        }),
      );

    const subjectRes = queryCli([...LESSON_SUBJECT_TERMS]);
    if (subjectRes.error || subjectRes.status !== 0) {
      const diag = sanitizeDiagnostic(subjectRes.error ? subjectRes.error.message : subjectRes.stderr, [resolvedTree, tmpRoot]);
      return {
        caseId: 'lesson-subject-matching',
        skillSubtree: LEARN_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'inconclusive',
        reason: 'process-error',
        detail: subjectRes.error
          ? `Subject retrieve error: ${diag}`
          : `Subject retrieve exited with status ${subjectRes.status}: ${diag}`,
        observed: null,
        expected,
      };
    }

    let subjectPayload;
    try {
      subjectPayload = JSON.parse(subjectRes.stdout);
    } catch (err) {
      return {
        caseId: 'lesson-subject-matching',
        skillSubtree: LEARN_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'inconclusive',
        reason: 'invalid-output',
        detail: `Subject retrieve output is not valid JSON: ${sanitizeDiagnostic(err.message, [resolvedTree, tmpRoot])}`,
        observed: null,
        expected,
      };
    }

    const subjectSummary = summarizeRetrievePayload(subjectPayload);

    const adviceRes = queryCli([...LESSON_ADVICE_ONLY_TERMS]);
    if (adviceRes.error || adviceRes.status !== 0) {
      const diag = sanitizeDiagnostic(adviceRes.error ? adviceRes.error.message : adviceRes.stderr, [resolvedTree, tmpRoot]);
      return {
        caseId: 'lesson-subject-matching',
        skillSubtree: LEARN_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'inconclusive',
        reason: 'process-error',
        detail: adviceRes.error
          ? `Advice-only retrieve error: ${diag}`
          : `Advice-only retrieve exited with status ${adviceRes.status}: ${diag}`,
        observed: { subjectQuery: subjectSummary, adviceOnlyQuery: null },
        expected,
      };
    }

    let advicePayload;
    try {
      advicePayload = JSON.parse(adviceRes.stdout);
    } catch (err) {
      return {
        caseId: 'lesson-subject-matching',
        skillSubtree: LEARN_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'inconclusive',
        reason: 'invalid-output',
        detail: `Advice-only retrieve output is not valid JSON: ${sanitizeDiagnostic(err.message, [resolvedTree, tmpRoot])}`,
        observed: { subjectQuery: subjectSummary, adviceOnlyQuery: null },
        expected,
      };
    }

    const adviceSummary = summarizeRetrievePayload(advicePayload);
    const observed = {
      subjectQuery: subjectSummary,
      adviceOnlyQuery: adviceSummary,
    };

    const subjectMatched =
      subjectSummary.status === 'ok' &&
      subjectSummary.reason === 'selected' &&
      subjectSummary.overBudgetId === null &&
      Array.isArray(subjectSummary.lessonIds) &&
      subjectSummary.lessonIds.length === 1 &&
      subjectSummary.lessonIds[0] === LESSON_ID;

    if (!subjectMatched) {
      return {
        caseId: 'lesson-subject-matching',
        skillSubtree: LEARN_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'inconclusive',
        reason: 'unexpected-behavior',
        detail: 'Positive subject-match control query did not select the expected lesson.',
        observed,
        expected,
      };
    }

    const adviceRejected =
      adviceSummary.status === 'ok' &&
      adviceSummary.reason === 'no-match' &&
      adviceSummary.overBudgetId === null &&
      Array.isArray(adviceSummary.lessonIds) &&
      adviceSummary.lessonIds.length === 0;

    if (adviceRejected) {
      return {
        caseId: 'lesson-subject-matching',
        skillSubtree: LEARN_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'pass',
        reason: 'matched-repaired-behavior',
        detail: 'CLI retrieve rejected common advice-only query with zero problem subject overlap while selecting the subject query.',
        observed,
        expected,
      };
    }

    const adviceSelected =
      adviceSummary.status === 'ok' &&
      adviceSummary.reason === 'selected' &&
      adviceSummary.overBudgetId === null &&
      Array.isArray(adviceSummary.lessonIds) &&
      adviceSummary.lessonIds.length === 1 &&
      adviceSummary.lessonIds[0] === LESSON_ID;

    if (adviceSelected) {
      return {
        caseId: 'lesson-subject-matching',
        skillSubtree: LEARN_SKILL_REL,
        sourceDigest: subtreeCheck.digest,
        scope,
        status: 'expected-failure',
        reason: 'reproduced-expected-regression',
        detail: 'CLI retrieve selected the lesson on common advice-only terms despite zero problem subject overlap.',
        observed,
        expected,
      };
    }

    return {
      caseId: 'lesson-subject-matching',
      skillSubtree: LEARN_SKILL_REL,
      sourceDigest: subtreeCheck.digest,
      scope,
      status: 'inconclusive',
      reason: 'unexpected-behavior',
      detail: `Unexpected advice-only retrieve response: status=${String(adviceSummary.status)} reason=${String(adviceSummary.reason)}.`,
      observed,
      expected,
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

export function classifyReplayPair(
  originalResult,
  repairedResult,
  originalIdentity = { verified: false, status: 'unverified' },
  repairedIdentity = { verified: false, status: 'unverified' },
) {
  const sourceVerified = originalIdentity?.verified === true && repairedIdentity?.verified === true;

  if (originalResult.status === 'inconclusive' || repairedResult.status === 'inconclusive') {
    const reason =
      originalResult.status === 'inconclusive' && repairedResult.status === 'inconclusive'
        ? `original-${originalResult.reason};repaired-${repairedResult.reason}`
        : originalResult.status === 'inconclusive'
          ? `original-${originalResult.reason}`
          : `repaired-${repairedResult.reason}`;
    return {
      status: 'unverified',
      confirmed: false,
      sourceVerified,
      classification: 'unverified',
      behavioralOutcome: 'inconclusive',
      reason,
    };
  }

  if (originalResult.status === 'pass') {
    return {
      status: 'unverified',
      confirmed: false,
      sourceVerified,
      classification: 'unverified',
      behavioralOutcome: 'passing-baseline',
      reason: 'passing-baseline',
    };
  }

  if (originalResult.status === 'expected-failure' && repairedResult.status === 'expected-failure') {
    if (sourceVerified) {
      return {
        status: 'not-fixed',
        confirmed: false,
        sourceVerified: true,
        classification: 'verified-historical-not-fixed',
        behavioralOutcome: 'repaired-still-fails',
        reason: 'repaired-still-fails',
      };
    }
    return {
      status: 'unverified',
      confirmed: false,
      sourceVerified: false,
      classification: 'synthetic-control-not-fixed',
      behavioralOutcome: 'repaired-still-fails',
      reason: 'source-digest-mismatch',
    };
  }

  if (originalResult.status === 'expected-failure' && repairedResult.status === 'pass') {
    if (sourceVerified) {
      return {
        status: 'confirmed-fix',
        confirmed: true,
        sourceVerified: true,
        classification: 'verified-historical-fix',
        behavioralOutcome: 'reproduced-red-then-green',
        reason: 'reproduced-red-then-green',
      };
    }
    return {
      status: 'unverified',
      confirmed: false,
      sourceVerified: false,
      classification: 'synthetic-control-red-green',
      behavioralOutcome: 'reproduced-red-then-green',
      reason: 'source-digest-mismatch',
    };
  }

  return {
    status: 'unverified',
    confirmed: false,
    sourceVerified,
    classification: 'unverified',
    behavioralOutcome: 'inconclusive',
    reason: 'unexpected-pair-state',
  };
}

function buildInventorySummary(evaluatedCount) {
  return {
    completeApprovedProposalInventoryAvailable: false,
    totalApprovedProposals: null,
    evaluatedPublicRegressionCount: evaluatedCount,
    coverageRatio: null,
    generalClaimsAllowed: false,
    limitation:
      'Complete approved proposal inventory is unavailable; results cover only the two evaluated public historical regressions and withhold general fix-rate claims.',
  };
}

export function runHistoricalReplay({
  timingOriginalDir = null,
  timingRepairedDir = null,
  lessonsOriginalDir = null,
  lessonsRepairedDir = null,
} = {}) {
  const [timingSpec, lessonsSpec] = HISTORICAL_REGRESSIONS;

  const timingOriginalId = verifySourceIdentity(
    timingOriginalDir,
    timingSpec.skillSubtree,
    timingSpec.originalRevision,
    timingSpec.originalSkillDigest,
  );
  const timingRepairedId = verifySourceIdentity(
    timingRepairedDir,
    timingSpec.skillSubtree,
    timingSpec.repairedRevision,
    timingSpec.repairedSkillDigest,
  );
  const timingOriginal = probeTimingBasisLabel(timingOriginalDir);
  const timingRepaired = probeTimingBasisLabel(timingRepairedDir);
  const timingPair = classifyReplayPair(timingOriginal, timingRepaired, timingOriginalId, timingRepairedId);

  const lessonsOriginalId = verifySourceIdentity(
    lessonsOriginalDir,
    lessonsSpec.skillSubtree,
    lessonsSpec.originalRevision,
    lessonsSpec.originalSkillDigest,
  );
  const lessonsRepairedId = verifySourceIdentity(
    lessonsRepairedDir,
    lessonsSpec.skillSubtree,
    lessonsSpec.repairedRevision,
    lessonsSpec.repairedSkillDigest,
  );
  const lessonsOriginal = probeLessonSubjectMatching(lessonsOriginalDir);
  const lessonsRepaired = probeLessonSubjectMatching(lessonsRepairedDir);
  const lessonsPair = classifyReplayPair(lessonsOriginal, lessonsRepaired, lessonsOriginalId, lessonsRepairedId);

  const cases = [
    {
      ...timingSpec,
      ...timingPair,
      scope: buildScopeDescriptor(timingSpec.skillSubtree),
      sourceIdentity: {
        original: timingOriginalId,
        repaired: timingRepairedId,
        bothVerified: timingOriginalId.verified && timingRepairedId.verified,
      },
      original: timingOriginal,
      repaired: timingRepaired,
    },
    {
      ...lessonsSpec,
      ...lessonsPair,
      scope: buildScopeDescriptor(lessonsSpec.skillSubtree),
      sourceIdentity: {
        original: lessonsOriginalId,
        repaired: lessonsRepairedId,
        bothVerified: lessonsOriginalId.verified && lessonsRepairedId.verified,
      },
      original: lessonsOriginal,
      repaired: lessonsRepaired,
    },
  ];

  const confirmedIds = cases.filter((c) => c.status === 'confirmed-fix').map((c) => c.id);
  const notFixedIds = cases.filter((c) => c.status === 'not-fixed').map((c) => c.id);
  const unverifiedIds = cases.filter((c) => c.status === 'unverified').map((c) => c.id);
  const syntheticControlIds = cases
    .filter((c) => c.classification === 'synthetic-control-red-green' || c.classification === 'synthetic-control-not-fixed')
    .map((c) => c.id);

  return {
    schemaVersion: 1,
    study: '11F',
    summary: {
      evaluatedCount: cases.length,
      confirmedFixCount: confirmedIds.length,
      notFixedCount: notFixedIds.length,
      unverifiedCount: unverifiedIds.length,
      syntheticControlCount: syntheticControlIds.length,
      confirmedIds,
      notFixedIds,
      unverifiedIds,
      syntheticControlIds,
    },
    inventory: buildInventorySummary(cases.length),
    cases,
  };
}

export function parseCliArgs(argv) {
  const options = {
    timingOriginalDir: null,
    timingRepairedDir: null,
    lessonsOriginalDir: null,
    lessonsRepairedDir: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      return { help: true, options };
    }
    const nextValue = () => {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        throw new Error(`Missing value for flag ${arg}`);
      }
      i += 1;
      return argv[i];
    };
    if (arg === '--timing-original') {
      options.timingOriginalDir = nextValue();
    } else if (arg === '--timing-repaired') {
      options.timingRepairedDir = nextValue();
    } else if (arg === '--lessons-original') {
      options.lessonsOriginalDir = nextValue();
    } else if (arg === '--lessons-repaired') {
      options.lessonsRepairedDir = nextValue();
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  return { help: false, options };
}

const USAGE = [
  'Usage: node scripts/quality/replay.mjs \\',
  '  --timing-original <dir> --timing-repaired <dir> \\',
  '  --lessons-original <dir> --lessons-repaired <dir>',
].join('\n');

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    const { help, options } = parseCliArgs(process.argv.slice(2));
    if (help) {
      process.stdout.write(`${USAGE}\n`);
      process.exitCode = 0;
    } else {
      const report = runHistoricalReplay(options);
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      process.exitCode = report.summary.confirmedFixCount === report.summary.evaluatedCount ? 0 : 1;
    }
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n${USAGE}\n`);
    process.exitCode = 2;
  }
}
