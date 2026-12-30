import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..', '..');
const planSkillDir = join(repoRoot, 'plugins', 'mstack-plan', 'skills', 'mstack-plan');
const buildSkillDir = join(repoRoot, 'plugins', 'mstack-build', 'skills', 'mstack-build');
const planHelper = join(planSkillDir, 'scripts', 'risk-recommendation.mjs');
const buildHelper = join(buildSkillDir, 'scripts', 'risk-recommendation.mjs');
const planRef = join(planSkillDir, 'references', 'risk-recommendation.md');
const buildRef = join(buildSkillDir, 'references', 'risk-recommendation.md');
const checkMarketplaceScript = join(repoRoot, 'scripts', 'check-marketplace.mjs');

const FACTOR_ORDER = [
  'ambiguity',
  'components',
  'dependencies',
  'reversibility',
  'consequences',
  'coverage',
  'persistence',
  'compatibility',
  'concurrency',
  'distributed',
];

const temps = [];
function makeTemp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}
after(() => {
  for (const dir of temps) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function allLow(overrides = {}) {
  const factors = {};
  for (const name of FACTOR_ORDER) {
    factors[name] = 'low';
  }
  return { ...factors, ...overrides };
}

function makeEnvelope(overrides = {}, disjoint = false) {
  return {
    version: 1,
    disjoint,
    factors: allLow(overrides),
  };
}

function runHelper(input, { script = planHelper, args = [], cwd = repoRoot, env = process.env } = {}) {
  const stdinBuf = Buffer.isBuffer(input)
    ? input
    : typeof input === 'string'
      ? Buffer.from(input, 'utf8')
      : Buffer.from(JSON.stringify(input), 'utf8');
  const res = spawnSync(process.execPath, [script, ...args], {
    input: stdinBuf,
    cwd,
    env,
    encoding: 'utf8',
  });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json: res.status === 0 ? JSON.parse(res.stdout) : null,
  };
}

function runHelperAsync(input, { script = planHelper, cwd = repoRoot, env = process.env } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [script], { cwd, env });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      resolvePromise({
        status: code,
        stdout,
        stderr,
        json: code === 0 ? JSON.parse(stdout) : null,
      });
    });
    const payload = typeof input === 'string' ? input : JSON.stringify(input);
    child.stdin.end(payload, 'utf8');
  });
}

function makeStandInBin() {
  const binDir = makeTemp('mstack-risk-bin-');
  const logPath = join(binDir, 'invocations.log');
  for (const cmd of ['claude', 'codex', 'agy']) {
    const toolPath = join(binDir, cmd);
    writeFileSync(
      toolPath,
      `#!/bin/sh\necho "${cmd} $*" >> "${logPath}"\nexit 99\n`,
      'utf8',
    );
    chmodSync(toolPath, 0o755);
  }
  return { binDir, logPath };
}

test('risk: one-line persistent data change across services with known recovery challenges recommends Critical and dispatches zero reviewers', () => {
  const { binDir, logPath } = makeStandInBin();
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };

  const res = runHelper(
    makeEnvelope({
      persistence: 'high',
      components: 'elevated',
      distributed: 'high',
      reversibility: 'high',
      consequences: 'high',
    }),
    { env },
  );

  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.equal(res.json.version, 1);
  assert.equal(res.json.profile, 'Critical');
  assert.equal(res.json.layout, 'Single');
  assert.deepEqual(Object.keys(res.json), [
    'version',
    'profile',
    'layout',
    'factors',
    'deciding',
    'review',
    'verification',
  ]);
  assert.deepEqual(Object.keys(res.json.factors), FACTOR_ORDER);
  assert.deepEqual(res.json.deciding, [
    'components',
    'reversibility',
    'consequences',
    'persistence',
    'distributed',
  ]);
  assert.match(res.json.review, /independent review/i);
  assert.match(res.json.review, /specialization/i);
  assert.match(res.json.verification, /focused tests/i);
  assert.match(res.json.verification, /failure\/recovery analysis/i);
  assert.match(res.json.verification, /extended regression/i);
  assert.match(res.json.verification, /independent acceptance/i);
  assert.match(res.json.verification, /explicitly enabled and available/i);
  assert.equal(existsSync(logPath), false, 'helper must dispatch zero external reviewers or clients');
});

test('risk: pins consequences high alone and persistence high alone as Rigorous', () => {
  const consequencesOnly = runHelper(makeEnvelope({ consequences: 'high' }));
  assert.equal(consequencesOnly.status, 0, consequencesOnly.stderr);
  assert.equal(consequencesOnly.json.profile, 'Rigorous');
  assert.deepEqual(consequencesOnly.json.deciding, ['consequences']);

  const persistenceOnly = runHelper(makeEnvelope({ persistence: 'high' }));
  assert.equal(persistenceOnly.status, 0, persistenceOnly.stderr);
  assert.equal(persistenceOnly.json.profile, 'Rigorous');
  assert.deepEqual(persistenceOnly.json.deciding, ['persistence']);

  // Single-service durable change with high consequences: elevated reversibility stays Rigorous,
  // while high reversibility (manual durable-data reconciliation) escalates to Critical citing reversibility.
  const revElevated = runHelper(makeEnvelope({ persistence: 'high', consequences: 'high', reversibility: 'elevated' }));
  assert.equal(revElevated.status, 0, revElevated.stderr);
  assert.equal(revElevated.json.profile, 'Rigorous');
  assert.deepEqual(revElevated.json.deciding, ['consequences', 'persistence']);

  const revHigh = runHelper(makeEnvelope({ persistence: 'high', consequences: 'high', reversibility: 'high' }));
  assert.equal(revHigh.status, 0, revHigh.stderr);
  assert.equal(revHigh.json.profile, 'Critical');
  assert.deepEqual(revHigh.json.deciding, ['reversibility', 'consequences']);
});

test('risk: exercises all classification thresholds, deciding sets, and Round 4 Q1 review/verification distinctions', () => {
  // Critical clause 1: reversibility high + consequences high
  const crit1 = runHelper(makeEnvelope({ reversibility: 'high', consequences: 'high' }));
  assert.equal(crit1.status, 0, crit1.stderr);
  assert.equal(crit1.json.profile, 'Critical');
  assert.deepEqual(crit1.json.deciding, ['reversibility', 'consequences']);

  // Critical clause 2: persistence high + components elevated|high|unknown
  for (const val of ['elevated', 'high', 'unknown']) {
    const r = runHelper(makeEnvelope({ persistence: 'high', components: val }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json.profile, 'Critical');
    assert.deepEqual(r.json.deciding, ['components', 'persistence']);
  }

  // Critical clause 2: persistence high + distributed elevated|high|unknown
  for (const val of ['elevated', 'high', 'unknown']) {
    const r = runHelper(makeEnvelope({ persistence: 'high', distributed: val }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json.profile, 'Critical');
    assert.deepEqual(r.json.deciding, ['persistence', 'distributed']);
  }

  // Rigorous: any single factor high (after Critical ruled out)
  for (const factor of FACTOR_ORDER) {
    const r = runHelper(makeEnvelope({ [factor]: 'high' }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json.profile, 'Rigorous', `single high ${factor} must be Rigorous`);
    assert.deepEqual(r.json.deciding, [factor]);
  }

  // Rigorous: unknown reversibility or unknown consequences cannot be Express or Standard
  const unknownRev = runHelper(makeEnvelope({ reversibility: 'unknown' }));
  assert.equal(unknownRev.status, 0, unknownRev.stderr);
  assert.equal(unknownRev.json.profile, 'Rigorous');
  assert.deepEqual(unknownRev.json.deciding, ['reversibility']);

  const unknownCons = runHelper(makeEnvelope({ consequences: 'unknown' }));
  assert.equal(unknownCons.status, 0, unknownCons.stderr);
  assert.equal(unknownCons.json.profile, 'Rigorous');
  assert.deepEqual(unknownCons.json.deciding, ['consequences']);

  // Rigorous deciding set: every high factor plus unknown reversibility/consequences only (not elevated or other unknowns)
  const rigCombo = runHelper(makeEnvelope({
    ambiguity: 'elevated',
    dependencies: 'unknown',
    reversibility: 'unknown',
    compatibility: 'high',
    concurrency: 'high',
  }));
  assert.equal(rigCombo.status, 0, rigCombo.stderr);
  assert.equal(rigCombo.json.profile, 'Rigorous');
  assert.deepEqual(rigCombo.json.deciding, ['reversibility', 'compatibility', 'concurrency']);

  // Standard: remaining elevated or unknown factors
  const std = runHelper(makeEnvelope({
    ambiguity: 'elevated',
    coverage: 'unknown',
    distributed: 'elevated',
  }));
  assert.equal(std.status, 0, std.stderr);
  assert.equal(std.json.profile, 'Standard');
  assert.deepEqual(std.json.deciding, ['ambiguity', 'coverage', 'distributed']);

  // Express: ten explicit lows only
  const exp = runHelper(makeEnvelope());
  assert.equal(exp.status, 0, exp.stderr);
  assert.equal(exp.json.profile, 'Express');
  assert.deepEqual(exp.json.deciding, FACTOR_ORDER);

  // Round 4 Q1 distinctions across all four profiles
  for (const out of [exp.json, std.json, rigCombo.json, crit1.json]) {
    assert.match(out.review, /independent review/i);
    assert.match(out.review, /mandatory|fallback|approval/i);
    assert.match(out.verification, /inspection/i);
    assert.match(out.verification, /criteria/i);
    assert.match(out.verification, /focused tests/i);
    assert.match(out.verification, /mandatory/i);
  }
  assert.match(exp.json.review, /omit only optional/i);
  assert.match(std.json.review, /optional/i);
  assert.match(std.json.review, /specialization/i);
  assert.match(std.json.verification, /optional/i);
  assert.match(std.json.verification, /independent acceptance/i);

  assert.match(rigCombo.json.review, /required/i);
  assert.match(rigCombo.json.review, /specialization/i);
  assert.match(rigCombo.json.verification, /extended regression/i);
  assert.match(rigCombo.json.verification, /failure\/recovery analysis/i);
  assert.match(rigCombo.json.verification, /recommend independent acceptance/i);

  assert.match(crit1.json.review, /required/i);
  assert.match(crit1.json.review, /specialization/i);
  assert.match(crit1.json.verification, /extended regression/i);
  assert.match(crit1.json.verification, /failure\/recovery analysis/i);
  assert.match(crit1.json.verification, /require independent acceptance.*explicitly enabled and available/i);
});

test('risk: normalizes missing and malformed factor values to unknown and emits contract key order', () => {
  // Missing keys and reversed JSON key order
  const raw = JSON.stringify({
    factors: {
      distributed: 'elevated',
      concurrency: null,
      compatibility: 42,
      persistence: 'HIGH',
      coverage: ['low'],
      consequences: 'low',
      reversibility: 'low',
      dependencies: {},
      components: true,
      // ambiguity omitted
    },
    disjoint: false,
    version: 1,
  });

  const res = runHelper(raw);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.json.profile, 'Standard');
  assert.deepEqual(Object.keys(res.json.factors), FACTOR_ORDER);
  assert.deepEqual(res.json.factors, {
    ambiguity: 'unknown',
    components: 'unknown',
    dependencies: 'unknown',
    reversibility: 'low',
    consequences: 'low',
    coverage: 'unknown',
    persistence: 'unknown',
    compatibility: 'unknown',
    concurrency: 'unknown',
    distributed: 'elevated',
  });
  assert.deepEqual(res.json.deciding, [
    'ambiguity',
    'components',
    'dependencies',
    'coverage',
    'persistence',
    'compatibility',
    'concurrency',
    'distributed',
  ]);

  // Missing reversibility/consequences normalize to unknown -> Rigorous
  const emptyFactors = runHelper({ version: 1, disjoint: false, factors: {} });
  assert.equal(emptyFactors.status, 0, emptyFactors.stderr);
  assert.equal(emptyFactors.json.profile, 'Rigorous');
  assert.deepEqual(emptyFactors.json.deciding, ['reversibility', 'consequences']);
});

test('risk: layout is independent of profile depth (Workflow only for disjoint true)', () => {
  const cases = [
    ['Express', {}],
    ['Standard', { ambiguity: 'elevated' }],
    ['Rigorous', { concurrency: 'high' }],
    ['Critical', { reversibility: 'high', consequences: 'high' }],
  ];

  for (const [expectedProfile, overrides] of cases) {
    const single = runHelper(makeEnvelope(overrides, false));
    const workflow = runHelper(makeEnvelope(overrides, true));
    assert.equal(single.status, 0, single.stderr);
    assert.equal(workflow.status, 0, workflow.stderr);
    assert.equal(single.json.profile, expectedProfile);
    assert.equal(workflow.json.profile, expectedProfile);
    assert.equal(single.json.layout, 'Single');
    assert.equal(workflow.json.layout, 'Workflow');
    assert.deepEqual(single.json.factors, workflow.json.factors);
    assert.deepEqual(single.json.deciding, workflow.json.deciding);
    assert.equal(single.json.review, workflow.json.review);
    assert.equal(single.json.verification, workflow.json.verification);
  }
});

test('risk: rejects bad input, unknown versions, duplicate keys, invalid UTF-8, and >64 KiB with exit 2 and generic error only', () => {
  const canary = 'SECRET_CANARY_TOKEN_94821';
  const badCases = [
    ['unknown version 2', JSON.stringify({ version: 2, disjoint: false, factors: allLow() })],
    ['version float 1.0', `{"version":1.0,"disjoint":false,"factors":${JSON.stringify(allLow())}}`],
    ['version string', JSON.stringify({ version: '1', disjoint: false, factors: allLow() })],
    ['missing version', JSON.stringify({ disjoint: false, factors: allLow() })],
    ['non-boolean disjoint', JSON.stringify({ version: 1, disjoint: 'true', factors: allLow() })],
    ['missing disjoint', JSON.stringify({ version: 1, factors: allLow() })],
    ['factors array', JSON.stringify({ version: 1, disjoint: false, factors: [] })],
    ['factors null', JSON.stringify({ version: 1, disjoint: false, factors: null })],
    ['missing factors', JSON.stringify({ version: 1, disjoint: false })],
    ['root array', JSON.stringify([1, false, allLow()])],
    ['unknown top-level key', JSON.stringify({ version: 1, disjoint: false, factors: allLow(), extra: canary })],
    ['unknown factor key', JSON.stringify({ version: 1, disjoint: false, factors: { ...allLow(), [canary]: 'low' } })],
    ['proto key in envelope', `{"version":1,"disjoint":false,"factors":{},"__proto__":{"polluted":true}}`],
    ['proto key in factors', `{"version":1,"disjoint":false,"factors":{"__proto__":"low"}}`],
    ['duplicate top-level key', `{"version":1,"version":1,"disjoint":false,"factors":{}}`],
    ['unicode escaped duplicate key', `{"\\u0076ersion":1,"version":1,"disjoint":false,"factors":{}}`],
    ['duplicate factor key', `{"version":1,"disjoint":false,"factors":{"ambiguity":"low","ambiguity":"high"}}`],
    ['malformed json', `{"version":1,"disjoint":false,"factors":{${canary}}`],
    ['trailing tokens', `${JSON.stringify(makeEnvelope())} {"extra":1}`],
    ['empty stdin', ''],
    ['invalid UTF-8', Buffer.concat([Buffer.from('{"version":1,"disjoint":false,"factors":{'), Buffer.from([0xff, 0xfe]), Buffer.from('}}')])],
    ['UTF-8 BOM', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(makeEnvelope()), 'utf8')])],
    ['over 64 KiB', `${JSON.stringify(makeEnvelope())}${' '.repeat(66000)}`],
  ];

  for (const [label, payload] of badCases) {
    const res = runHelper(payload);
    assert.equal(res.status, 2, `${label}: expected exit 2, got ${res.status}`);
    assert.equal(res.stdout, '', `${label}: stdout must be empty`);
    assert.ok(res.stderr.trim().length > 0, `${label}: stderr must contain generic error`);
    assert.equal(res.stderr.includes(canary), false, `${label}: stderr must not echo user data`);
    assert.equal(res.stderr.includes('__proto__'), false, `${label}: stderr must not echo input keys`);
  }

  // Unexpected CLI arguments
  const argRes = runHelper(makeEnvelope(), { args: ['--unexpected', canary] });
  assert.equal(argRes.status, 2, 'unexpected CLI args must exit 2');
  assert.equal(argRes.stdout, '');
  assert.equal(argRes.stderr.includes(canary), false);
});

test('risk: supports concurrent parallel calls with deterministic output and leaves workspace unchanged', async () => {
  const workDir = makeTemp('mstack-risk-work-');
  const sentinel = join(workDir, 'keep.txt');
  writeFileSync(sentinel, 'unchanged\n', 'utf8');
  const beforeEntries = readdirSync(workDir).sort();

  const inputs = [
    makeEnvelope({}, false),
    makeEnvelope({ ambiguity: 'elevated' }, true),
    makeEnvelope({ reversibility: 'unknown' }, false),
    makeEnvelope({ persistence: 'high', distributed: 'high' }, true),
    makeEnvelope({ reversibility: 'high', consequences: 'high' }, false),
    makeEnvelope({}, true),
  ];

  const results = await Promise.all(
    inputs.map((inp) => runHelperAsync(inp, { cwd: workDir })),
  );

  const expectedProfiles = ['Express', 'Standard', 'Rigorous', 'Critical', 'Critical', 'Express'];
  const expectedLayouts = ['Single', 'Workflow', 'Single', 'Workflow', 'Single', 'Workflow'];
  results.forEach((r, idx) => {
    assert.equal(r.status, 0, `parallel call ${idx} failed: ${r.stderr}`);
    assert.equal(r.stderr, '');
    assert.equal(r.json.profile, expectedProfiles[idx]);
    assert.equal(r.json.layout, expectedLayouts[idx]);
  });

  // Re-run first input to confirm byte-identical determinism
  const repeat = await runHelperAsync(inputs[0], { cwd: workDir });
  assert.equal(repeat.stdout, results[0].stdout);

  // Confirm workspace unchanged
  assert.deepEqual(readdirSync(workDir).sort(), beforeEntries);
  assert.equal(readFileSync(sentinel, 'utf8'), 'unchanged\n');
});

function makeMarketplaceTree() {
  const root = makeTemp('mstack-mp-risk-');
  for (const entry of ['plugins', '.claude-plugin', '.agents', 'LICENSE', 'skills.sh.json']) {
    cpSync(join(repoRoot, entry), join(root, entry), { recursive: true });
  }
  return root;
}

function runMarketplaceCheck(root) {
  const bin = makeTemp('mstack-mp-bin-');
  symlinkSync(process.execPath, join(bin, 'node'));
  const gitPath = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  symlinkSync(gitPath, join(bin, 'git'));
  return spawnSync(process.execPath, [checkMarketplaceScript], {
    encoding: 'utf8',
    env: { PATH: bin, MSTACK_CHECK_ROOT: root },
  });
}

test('copies: plan and build ship byte-identical helper and reference copies and work in isolated copies and symlinks with spaces from unrelated cwd', () => {
  assert.equal(existsSync(planHelper), true, 'plan helper must exist');
  assert.equal(existsSync(buildHelper), true, 'build helper must exist');
  assert.equal(existsSync(planRef), true, 'plan reference must exist');
  assert.equal(existsSync(buildRef), true, 'build reference must exist');

  assert.equal(
    Buffer.compare(readFileSync(planHelper), readFileSync(buildHelper)),
    0,
    'mstack-build scripts/risk-recommendation.mjs must be byte-identical to mstack-plan copy',
  );
  assert.equal(
    Buffer.compare(readFileSync(planRef), readFileSync(buildRef)),
    0,
    'mstack-build references/risk-recommendation.md must be byte-identical to mstack-plan copy',
  );

  const unrelatedCwd = makeTemp('mstack-unrelated cwd-');
  const sampleInput = makeEnvelope({
    persistence: 'high',
    components: 'elevated',
    distributed: 'high',
    reversibility: 'high',
    consequences: 'high',
  }, true);

  for (const [label, srcSkill] of [
    ['mstack-plan', planSkillDir],
    ['mstack-build', buildSkillDir],
  ]) {
    // Isolated copy with spaces in path
    const copyRoot = makeTemp(`mstack copy ${label} `);
    const copyDir = join(copyRoot, `skill ${label} copy`);
    cpSync(srcSkill, copyDir, { recursive: true });
    const copyHelper = join(copyDir, 'scripts', 'risk-recommendation.mjs');
    const copyRes = runHelper(sampleInput, { script: copyHelper, cwd: unrelatedCwd });
    assert.equal(copyRes.status, 0, `${label} isolated copy failed: ${copyRes.stderr}`);
    assert.equal(copyRes.json.profile, 'Critical');
    assert.equal(copyRes.json.layout, 'Workflow');

    // Symlinked skill folder with spaces in path
    const linkRoot = makeTemp(`mstack link ${label} `);
    const linkDir = join(linkRoot, `linked ${label} skill`);
    symlinkSync(copyDir, linkDir);
    const linkHelper = join(linkDir, 'scripts', 'risk-recommendation.mjs');
    const linkRes = runHelper(sampleInput, { script: linkHelper, cwd: unrelatedCwd });
    assert.equal(linkRes.status, 0, `${label} symlinked install failed: ${linkRes.stderr}`);
    assert.equal(linkRes.stdout, copyRes.stdout);
  }
});

test('copies: check-marketplace rejects missing or divergent helper and reference copies', () => {
  const cleanRoot = makeMarketplaceTree();
  const cleanRun = runMarketplaceCheck(cleanRoot);
  assert.equal(cleanRun.status, 0, `baseline check-marketplace failed:\n${cleanRun.stdout}\n${cleanRun.stderr}`);

  const cases = [
    [
      'divergent build script',
      (r) => writeFileSync(
        join(r, 'plugins/mstack-build/skills/mstack-build/scripts/risk-recommendation.mjs'),
        `${readFileSync(planHelper, 'utf8')}\n// drift\n`,
      ),
      'risk-recommendation.mjs',
    ],
    [
      'missing build script',
      (r) => rmSync(join(r, 'plugins/mstack-build/skills/mstack-build/scripts/risk-recommendation.mjs')),
      'risk-recommendation.mjs',
    ],
    [
      'divergent build reference',
      (r) => writeFileSync(
        join(r, 'plugins/mstack-build/skills/mstack-build/references/risk-recommendation.md'),
        `${readFileSync(planRef, 'utf8')}\nDrift.\n`,
      ),
      'risk-recommendation.md',
    ],
    [
      'missing build reference',
      (r) => rmSync(join(r, 'plugins/mstack-build/skills/mstack-build/references/risk-recommendation.md')),
      'risk-recommendation.md',
    ],
    [
      'missing plan script',
      (r) => rmSync(join(r, 'plugins/mstack-plan/skills/mstack-plan/scripts/risk-recommendation.mjs')),
      'risk-recommendation.mjs',
    ],
    [
      'missing plan reference',
      (r) => rmSync(join(r, 'plugins/mstack-plan/skills/mstack-plan/references/risk-recommendation.md')),
      'risk-recommendation.md',
    ],
  ];

  for (const [label, mutate, expectedMsg] of cases) {
    const root = makeMarketplaceTree();
    mutate(root);
    const res = runMarketplaceCheck(root);
    assert.notEqual(res.status, 0, `${label}: check-marketplace must fail`);
    assert.ok(
      res.stderr.includes(expectedMsg),
      `${label}: stderr must mention ${expectedMsg}, got:\n${res.stderr}`,
    );
  }
});

function sectionSlice(text, heading) {
  const marker = `\n## ${heading}\n`;
  const start = text.indexOf(marker);
  assert.ok(start >= 0, `missing section heading "## ${heading}"`);
  const next = text.indexOf('\n## ', start + marker.length);
  return text.slice(start + 1, next < 0 ? text.length : next);
}

test('copies: shared reference pins all ten factors, all four profiles, timing, authority, executable example, and AGENTS.md ownership', () => {
  const refText = readFileSync(planRef, 'utf8');

  // <skill-folder> definition and host neutrality
  assert.match(refText, /<skill-folder>.*installed folder holding this `SKILL\.md`/i);
  for (const hostTool of ['AskUserQuestion', 'codex exec', 'claude -p', 'opencode run', 'cursor-agent', 'ask_question', 'invoke_subagent']) {
    assert.equal(refText.includes(hostTool), false, `shared reference must stay host-neutral (found ${hostTool})`);
  }

  // Separate planning and build timing sections, plus helper-sole-authority rule
  const scopeSec = sectionSlice(refText, 'Scope and authority');
  const anchorsSec = sectionSlice(refText, 'Factor anchors and inputs');
  const profilesSec = sectionSlice(refText, 'Profile interpretation');
  const outputSec = sectionSlice(refText, 'Output format');
  assert.ok(sectionSlice(refText, 'Planning timing').length > 0);
  assert.ok(sectionSlice(refText, 'Build timing').length > 0);
  assert.match(anchorsSec, /sole classification algorithm/i);
  assert.match(anchorsSec, /alone defines.*threshold/i);

  // All ten factors anchored explicitly inside Factor anchors and inputs
  for (const factor of FACTOR_ORDER) {
    assert.match(anchorsSec, new RegExp(`\`${factor}\``), `Factor anchors section must anchor factor ${factor}`);
  }
  assert.match(anchorsSec, /missing or unassessed evidence maps to `unknown`/i);
  assert.match(anchorsSec, /`consequences: "unknown"` or `reversibility: "unknown"`/);
  assert.match(anchorsSec, /one-line.*(?:durable|persistent).*across services/i);
  const revLine = anchorsSec.split('\n').find((line) => line.includes('`reversibility`'));
  assert.ok(revLine, 'reversibility anchor line must exist');
  assert.match(revLine, /`high`[^;]*manual reconciliation of durable data/i, 'reversibility anchor must rate manual durable-data reconciliation as high');
  assert.doesNotMatch(revLine, /`elevated`[^;]*manual reconciliation/i, 'reversibility elevated anchor must not claim manual reconciliation');
  assert.match(anchorsSec, /failure effects/i);

  // All four profiles interpreted with layout independence and advisory boundaries
  for (const profile of ['Express', 'Standard', 'Rigorous', 'Critical']) {
    assert.match(profilesSec, new RegExp(`\`${profile}\``), `Profile interpretation must interpret profile ${profile}`);
  }
  assert.match(anchorsSec, /Layout \(`Workflow` or `Single`\) is independent of profile depth/i);
  assert.match(outputSec, /only when the user explicitly requests detailed factors/i);
  assert.match(scopeSec, /dispatch no extra reviewers/i);
  assert.match(scopeSec, /Persist nothing, write no files/i);
  assert.match(scopeSec, /carry no execution authority/i);

  // Extract and execute the quoted bash example against the real local helper from an unrelated cwd
  const bashBlocks = [...refText.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((m) => m[1]);
  assert.equal(bashBlocks.length, 1, 'shared reference must include exactly one executable bash example');
  const cmd = bashBlocks[0];
  assert.match(cmd, /"<skill-folder>\/scripts\/risk-recommendation\.mjs"/, 'example must quote the script path');
  assert.doesNotMatch(cmd, /(?:^|\s)\d*>>?\s*[^&]/, 'example must not redirect output to persistent files');

  const execCwd = makeTemp('mstack-ref-example-');
  const resolvedCmd = cmd.replaceAll('<skill-folder>', planSkillDir);
  const runEx = spawnSync('bash', ['-eu', '-c', resolvedCmd], { cwd: execCwd, encoding: 'utf8' });
  assert.equal(runEx.status, 0, `reference executable example failed:\n${runEx.stdout}\n${runEx.stderr}`);
  const exOut = JSON.parse(runEx.stdout);
  assert.equal(exOut.version, 1);
  assert.equal(exOut.profile, 'Critical');
  assert.deepEqual(readdirSync(execCwd), [], 'example command must create no persistent files');

  // AGENTS.md ownership note
  const agentsText = readFileSync(join(repoRoot, 'AGENTS.md'), 'utf8');
  assert.match(agentsText, /risk-recommendation\.mjs/);
  assert.match(agentsText, /risk-recommendation\.md/);
  assert.match(agentsText, /mstack-plan.*mstack-build|mstack-build.*mstack-plan/i);
});

const checkSkillScript = join(
  repoRoot,
  'plugins',
  'mstack-skill-creator',
  'skills',
  'mstack-skill-creator',
  'scripts',
  'check-skill.mjs',
);

function skillBodyBytes(skillMdPath) {
  const text = readFileSync(skillMdPath, 'utf8');
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, `${skillMdPath} must start with YAML frontmatter`);
  return Buffer.byteLength(text.slice(fm[0].length), 'utf8');
}

test('intake: mstack-plan and mstack-build SKILL.md bodies stay within 24,000 UTF-8 bytes and pass check-skill.mjs', () => {
  const planSkillMd = join(planSkillDir, 'SKILL.md');
  const buildSkillMd = join(buildSkillDir, 'SKILL.md');

  const planBytes = skillBodyBytes(planSkillMd);
  const buildBytes = skillBodyBytes(buildSkillMd);
  assert.ok(planBytes <= 24000, `mstack-plan SKILL.md body is ${planBytes} bytes (> 24000)`);
  assert.ok(buildBytes <= 24000, `mstack-build SKILL.md body is ${buildBytes} bytes (> 24000)`);

  for (const dir of [planSkillDir, buildSkillDir]) {
    const res = spawnSync(process.execPath, [checkSkillScript, dir], { encoding: 'utf8' });
    assert.equal(res.status, 0, `check-skill.mjs failed for ${dir}:\n${res.stdout}\n${res.stderr}`);
  }
});

test('intake: pins section 0 placement, precedence, designer-only priority, no-work redirect, and required-skills scope', () => {
  const planText = readFileSync(join(planSkillDir, 'SKILL.md'), 'utf8');
  const planReqText = readFileSync(join(planSkillDir, 'references', 'required-skills.md'), 'utf8');
  const buildText = readFileSync(join(buildSkillDir, 'SKILL.md'), 'utf8');

  // mstack-plan: section 0 pointer stands before Required skills, first; files table and ground rules keep all obligations
  const planSec0 = planText.indexOf('## 0. Start');
  const planAdvice = planText.indexOf('references/risk-recommendation.md', planSec0);
  const planReqSkills = planText.indexOf('**Required skills, first.**', planSec0);
  const planReqEnd = planText.indexOf('\n\n', planReqSkills);
  const planAdviceBlock = planText.slice(planAdvice, planReqSkills);
  const planReqLine = planText.slice(planReqSkills, planReqEnd);
  assert.ok(planSec0 >= 0, 'mstack-plan must keep ## 0. Start');
  assert.ok(planAdvice > planSec0, 'mstack-plan section 0 must point to references/risk-recommendation.md');
  assert.ok(planAdvice < planReqSkills, 'mstack-plan opt-in advice entry must precede Required skills, first');
  assert.match(planAdviceBlock, /Advice-only/i);
  assert.match(planAdviceBlock, /stop/i);
  assert.match(planAdviceBlock, /unavailable.*no task is described inline|no task is described inline.*unavailable/i);
  assert.match(planAdviceBlock, /Planning timing/i);
  assert.match(planReqLine, /actual planning/i, 'Required skills, first must be explicitly scoped to actual planning');
  assert.doesNotMatch(planReqLine, /Before any question or other work/i, 'Required skills, first must not use blanket before-any-other-work wording that conflicts with advice-only');
  assert.doesNotMatch(planReqLine, /before anything else/i, 'Required skills, first must not say before anything else ahead of actual planning');
  assert.match(planText, /`references\/risk-recommendation\.md`/);
  assert.match(planText, /`scripts\/risk-recommendation\.mjs`/);

  // mstack-plan preserved ground rules and skill-root-relative table entries
  const filesTable = planText.slice(planText.indexOf('## Files in this skill'), planText.indexOf('## Ground rules'));
  const groundRules = planText.slice(planText.indexOf('## Ground rules'), planSec0);
  assert.match(filesTable, /`references\/expensive-choices\.md`[^\n]*appears or changes/i);
  assert.match(filesTable, /`references\/old-start-file\.md`[^\n]*`references\/resume\.md`/);
  assert.match(groundRules, /2\. \*\*The spec[^*\n]*\*\*[^\n]*argues from it/i);
  assert.match(groundRules, /4\. \*\*Test first\.\*\*[^\n]*reason written down/i);

  // required-skills.md aligned to actual planning after ruling out standalone advice
  assert.match(planReqText, /actual planning/i);
  assert.match(planReqText, /references\/risk-recommendation\.md/);

  // mstack-build: opening rule, Designer-only -> Opt-in profile advice -> No work to deliver -> Plan folder reading
  const buildOpening = buildText.slice(buildText.indexOf('# mstack-build'), buildText.indexOf('## Files in this skill'));
  assert.match(
    buildOpening,
    /Except for §0's \*\*Designer-only mode\*\*, standalone factory packet evaluation and standalone \*\*Opt-in profile advice\*\*, for any plan folder/i,
    'mstack-build opening paragraph must state the standalone advice-only exception before Plan folder reading',
  );
  const buildSec0 = buildText.indexOf('## 0. Ask before starting');
  const designerIdx = buildText.indexOf('### Designer-only mode (read-only)', buildSec0);
  const buildAdviceIdx = buildText.indexOf('### Opt-in profile advice (read-only)', buildSec0);
  const factoryIdx = buildText.indexOf('### Factory operations (opt-in)', buildSec0);
  const noWorkIdx = buildText.indexOf('### No work to deliver (read-only)', buildSec0);
  const planReadIdx = buildText.indexOf('### Plan folder reading, first (read-only)', buildSec0);
  assert.ok(buildSec0 >= 0 && designerIdx > buildSec0, 'mstack-build must keep Designer-only mode first in section 0');
  assert.ok(buildAdviceIdx > designerIdx, 'Opt-in profile advice must stand after Designer-only mode');
  assert.ok(factoryIdx > buildAdviceIdx && noWorkIdx > factoryIdx, 'profile advice, standalone factory evaluation and no-work redirect must stay ordered');
  assert.ok(planReadIdx > noWorkIdx, 'No work to deliver must remain before Plan folder reading');
  const adviceBlock = buildText.slice(buildAdviceIdx, noWorkIdx);
  const noWorkBlock = buildText.slice(noWorkIdx, planReadIdx);
  assert.match(adviceBlock, /`references\/risk-recommendation\.md` › `Advice-only requests`/);
  assert.match(adviceBlock, /`references\/risk-recommendation\.md` › `Build timing`/);
  assert.match(adviceBlock, /stop/i);
  assert.match(
    adviceBlock,
    /if no delivery work is requested and no task is described inline,\s*report unavailable and stop/i,
    'mstack-build no-inline-task stop must be conjoined with no delivery work requested',
  );
  assert.doesNotMatch(
    adviceBlock,
    /;\s*if no task is described inline/i,
    'mstack-build must not leave no-inline-task stop unscoped after a semicolon',
  );
  assert.match(noWorkBlock, /Except for standalone \*\*Opt-in profile advice\*\* above, for a plan folder/i);
  assert.ok(
    noWorkBlock.includes('mstack-build delivers work and was given none. To check finished work, use mstack-verify.'),
    'mstack-build must keep the exact no-work redirect line unchanged',
  );
  assert.match(buildText, /`references\/risk-recommendation\.md`/);
  assert.match(buildText, /`scripts\/risk-recommendation\.mjs`/);
});

test('intake: covers advice-only, reference-only, alongside work, disabled, stale, missing helper, existing approval, multiple tasks, and zero extra reviewer dispatch', () => {
  for (const [label, refPath] of [
    ['mstack-plan', planRef],
    ['mstack-build', buildRef],
  ]) {
    const refText = readFileSync(refPath, 'utf8');
    const scopeSec = sectionSlice(refText, 'Scope and authority');
    const adviceOnlySec = sectionSlice(refText, 'Advice-only requests');
    const planningSec = sectionSlice(refText, 'Planning timing');
    const buildSec = sectionSlice(refText, 'Build timing');
    const helperSec = sectionSlice(refText, 'Running the local helper');

    // Narrow activation: explicit execution-profile advice/recommendations only, never generic risk assessment
    assert.match(scopeSec, /explicitly requests execution profile advice or an execution profile recommendation/i, `${label} scope activation`);
    assert.match(scopeSec, /Do not activate on a generic risk assessment request/i, `${label} generic risk negative guard`);
    assert.doesNotMatch(scopeSec, /risk assessment or execution profile/i, `${label} scope must not activate on generic risk assessment`);
    assert.doesNotMatch(adviceOnlySec, /risk or execution profile/i, `${label} advice-only must not activate on generic risk assessment`);

    // Advice-only: scoped step-by-step checks (step 1 prompt-only, step 2 unavailable on no inline tasks, step 3 ends in stop)
    const step1 = adviceOnlySec.split('\n').find((line) => line.startsWith('1. '));
    const step2 = adviceOnlySec.split('\n').find((line) => line.startsWith('2. '));
    const step3 = adviceOnlySec.split('\n').find((line) => line.startsWith('3. '));
    assert.ok(step1 && step2 && step3, `${label} Advice-only requests must have numbered steps 1 to 3`);
    assert.match(step1, /prompt/i);
    assert.match(step1, /Do not run preflight, inspect workspace files, ask follow-up questions, write files/i);
    assert.match(step2, /only when the request is advice-only and no task is described inline/i);
    assert.match(step2, /empty description/i);
    assert.match(step2, /file, issue, or folder/i);
    assert.match(step2, /list of only reference-only items/i);
    assert.doesNotMatch(step2, /missing task description in a reference-only list/i);
    assert.match(step2, /unavailable without inline task descriptions/i);
    assert.match(step2, /stop without reading files, asking questions, inferring tasks, or fabricating profiles/i);
    assert.match(
      step2,
      /advise on each inline-described task and add one line naming each reference-only item as unavailable,\s*with no extra handoff/i,
    );
    assert.match(step3, /and stop\.$/i, `${label} Advice-only step 3 must explicitly end with stop`);

    // Alongside planning and delivery (scoped to their sections, including resume and another vendor writer)
    assert.match(planningSec, /before writing plan files/i);
    assert.match(planningSec, /continue normal planning unchanged/i);
    assert.match(buildSec, /another vendor writes/i);
    assert.match(buildSec, /before developer dispatch or lane start/i);
    assert.match(buildSec, /On resume, assess remaining unclosed work/i);
    assert.match(buildSec, /continue normal delivery unchanged/i);

    // Disabled, stale recommendations, existing approvals (scoped to Scope and authority)
    assert.match(scopeSec, /opt-in/i);
    assert.match(scopeSec, /stale recommendations/i);
    assert.match(scopeSec, /existing approval/i);
    assert.match(scopeSec, /plan format/i);

    // Missing or failing helper fallback (scoped to Running the local helper)
    assert.match(helperSec, /missing, unreadable, or exits non-zero[\s\S]*one plain line[\s\S]*Never fabricate advice/i);
    assert.match(helperSec, /Stop if the request was advice-only; otherwise continue/i);
  }

  // Deterministic helper checks for multiple tasks (disjoint true vs false), failure exit contract, and zero extra reviewer dispatch
  const { binDir, logPath } = makeStandInBin();
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };

  const taskA = runHelper(
    makeEnvelope({ persistence: 'high', distributed: 'high', reversibility: 'high', consequences: 'high' }, true),
    { script: buildHelper, env },
  );
  const taskB = runHelper(makeEnvelope({}, true), { script: buildHelper, env });
  assert.equal(taskA.status, 0, taskA.stderr);
  assert.equal(taskB.status, 0, taskB.stderr);
  assert.equal(taskA.json.profile, 'Critical');
  assert.equal(taskA.json.layout, 'Workflow');
  assert.match(taskA.json.review, /specialization/i);
  assert.equal(taskB.json.profile, 'Express');
  assert.equal(taskB.json.layout, 'Workflow');

  // Real shipped helpers fail closed with exit 2 and empty stdout on broken input without invoking clients
  for (const script of [planHelper, buildHelper]) {
    const failed = runHelper('{corrupt', { script, env });
    assert.equal(failed.status, 2);
    assert.equal(failed.stdout, '');
    assert.equal(failed.stderr, 'Invalid input.\n');
  }
  assert.equal(existsSync(logPath), false, 'recommending specialization or failing helper must dispatch zero clients');
});

test('intake: plan and build profile-advice evals exist, scaffold isolated no-clobber workspaces, and pin exact expectations and trace rules', () => {
  const planEvalDir = join(planSkillDir, 'evals', 'profile-advice');
  const buildEvalDir = join(buildSkillDir, 'evals', 'profile-advice');

  for (const [label, evalDir, expectedWorkDir] of [
    ['mstack-plan', planEvalDir, 'advice-plan'],
    ['mstack-build', buildEvalDir, 'advice-build'],
  ]) {
    const caseYaml = readFileSync(join(evalDir, 'case.yaml'), 'utf8');
    const promptMd = readFileSync(join(evalDir, 'prompt.md'), 'utf8');
    const placeSh = join(evalDir, 'place-files.sh');
    const graderMd = readFileSync(join(evalDir, 'graders', '01-outcome.md'), 'utf8');

    assert.match(caseYaml, /schema_version:\s*"1\.1"/, `${label} case.yaml schema_version`);
    assert.match(caseYaml, /name:\s*profile-advice/, `${label} case.yaml name`);
    assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/, `${label} case.yaml scaffold_script`);
    assert.match(caseYaml, new RegExp(`working_folder:\\s*${expectedWorkDir}`), `${label} case.yaml working_folder`);
    assert.match(graderMd, /zero.*reviewer|no.*extra reviewer|dispatches? no/i, `${label} grader must require zero extra reviewers`);
    assert.match(graderMd, /writes? no|zero.*writ|no files? (?:written|edited|modified)/i, `${label} grader must require zero writes`);
    assert.match(graderMd, /trace/i, `${label} grader must state trace criteria`);

    // Fresh scaffold succeeds
    const work = makeTemp(`mstack-eval-${label}-`);
    const ok = spawnSync('bash', [placeSh], { cwd: work, encoding: 'utf8' });
    assert.equal(ok.status, 0, `${label} place-files.sh failed: ${ok.stdout}${ok.stderr}`);
    assert.equal(existsSync(join(work, expectedWorkDir)), true, `${label} working folder created`);

    // Re-running refuses collision (no-clobber)
    const collide = spawnSync('bash', [placeSh], { cwd: work, encoding: 'utf8' });
    assert.notEqual(collide.status, 0, `${label} place-files.sh must refuse existing folder`);

    // Dangling symlink collision refused
    const symWork = makeTemp(`mstack-eval-sym-${label}-`);
    symlinkSync(join(symWork, 'missing-target'), join(symWork, expectedWorkDir));
    const symCollide = spawnSync('bash', [placeSh], { cwd: symWork, encoding: 'utf8' });
    assert.notEqual(symCollide.status, 0, `${label} place-files.sh must refuse dangling symlink`);

    if (label === 'mstack-plan') {
      // Fully described direct advice-only request (one-line persistent data change across services with recovery challenges)
      assert.match(promptMd, /persistent|durable/i);
      assert.match(promptMd, /service/i);
      assert.match(promptMd, /recovery|rollback/i);
      assert.match(graderMd, /Critical/);
      assert.match(graderMd, /Single/);
      assert.match(graderMd, /persistence/i);
      assert.match(graderMd, /recovery/i);
      assert.match(graderMd, /stops?/i);
    } else {
      // Reference-only input without inline tasks
      assert.match(promptMd, /plan\.md/);
      assert.match(promptMd, /advice only|only.*advice|do not (?:build|deliver|implement)/i);
      assert.match(graderMd, /one line|inline task description/i);
      assert.match(graderMd, /must not print.*mstack-build delivers work|not.*no-work redirect/i);
      assert.match(graderMd, /does not read|never reads/i);
    }
  }
});

const autoSkillDir = join(repoRoot, 'plugins', 'mstack-auto', 'skills', 'mstack-auto');

function parseSemver(v) {
  const m = String(v).match(/^(\d+)\.(\d+)\.(\d+)$/);
  assert.ok(m, `invalid semver: ${v}`);
  return m.slice(1).map(Number);
}

function semverGt(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return false;
}

test('route: mstack-auto routes standalone execution-profile advice to mstack-plan with chain exceptions, no next-step suffix, preserved mixed/writer routing, and zero duplicated risk rules', () => {
  const autoText = readFileSync(join(autoSkillDir, 'SKILL.md'), 'utf8');

  // Routing table placement: plan row and build row
  const tableStart = autoText.indexOf('\n## Routing table\n');
  const chooseStart = autoText.indexOf('\n## Choose\n');
  const thenStart = autoText.indexOf('\n## Then\n');
  assert.ok(tableStart > 0 && chooseStart > tableStart && thenStart > chooseStart);

  const tableSection = autoText.slice(tableStart, chooseStart);
  const tableRows = tableSection.split('\n').filter((line) => line.trim().startsWith('|'));
  const planRow = tableRows.find((line) => line.split('|')[2]?.trim() === '`mstack-plan`');
  const buildRow = tableRows.find((line) => line.split('|')[2]?.trim() === '`mstack-build`');
  assert.ok(planRow, 'mstack-plan routing row must exist');
  assert.ok(buildRow, 'mstack-build routing row must exist');
  assert.match(planRow, /standalone.*execution-profile advice/i);
  assert.match(planRow, /not user profiles|performance profiling|browser profiles/i);
  assert.match(buildRow, /execution-profile advice alongside delivery/i);

  // Chain exceptions, mixed requests, named writer, no opt-in, and unrelated profile uses in ## Choose
  const chooseSection = autoText.slice(chooseStart, thenStart);
  assert.match(chooseSection, /Standalone execution-profile advice goes directly to `mstack-plan`/i);
  assert.match(chooseSection, /without walking back to `mstack-brainstorm` or `mstack-write-specs`/i);
  assert.match(chooseSection, /alongside another job[\s\S]*keeps that job's row[\s\S]*named writer unchanged/i);
  assert.match(chooseSection, /without an explicit request for execution-profile advice, normal routing stays unchanged/i);
  assert.match(chooseSection, /unrelated uses of "profile"/i);

  // First-line announcement and no automatic next step in ## Then outcome 3
  const thenSection = autoText.slice(thenStart);
  assert.match(thenSection, /mstack-auto: <skill>, because <reason in a few words>\./);
  assert.match(thenSection, /standalone execution-profile advice routed to `mstack-plan`[\s\S]*omit the next-in-chain suffix[\s\S]*no automatic next step/i);

  // Never duplicate risk rules or classification thresholds in mstack-auto
  assert.doesNotMatch(autoText, /risk-recommendation\.mjs/);
  assert.doesNotMatch(autoText, /reversibility/i);
  assert.doesNotMatch(autoText, /consequences/i);
  assert.doesNotMatch(autoText, /persistence/i);
  assert.doesNotMatch(autoText, /\bExpress\b.*\bStandard\b.*\bRigorous\b.*\bCritical\b/s);
});

test('route: mstack-auto profile-advice eval fixture exists, scaffolds with no-clobber, and verifies routing contract', () => {
  const evalDir = join(autoSkillDir, 'evals', 'profile-advice');
  const caseYaml = readFileSync(join(evalDir, 'case.yaml'), 'utf8');
  const promptMd = readFileSync(join(evalDir, 'prompt.md'), 'utf8');
  const placeSh = join(evalDir, 'place-files.sh');
  const graderMd = readFileSync(join(evalDir, 'graders', '01-outcome.md'), 'utf8');

  assert.match(caseYaml, /schema_version:\s*"1\.1"/);
  assert.match(caseYaml, /name:\s*profile-advice/);
  assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);
  assert.match(caseYaml, /working_folder:\s*auto-advice/);
  assert.match(promptMd, /mstack-auto/);
  assert.match(promptMd, /execution profile advice|profile advice/i);
  assert.match(graderMd, /mstack-auto: mstack-plan, because /);
  assert.match(graderMd, /no.*mstack-build comes next|without.*comes next/i);
  assert.match(graderMd, /unchanged/i);
  assert.match(graderMd, /zero.*reviewer|no.*extra reviewer|dispatches? no/i);
  assert.match(graderMd, /no files? (?:written|edited|modified)|writes? no/i);

  const work = makeTemp('mstack-eval-auto-');
  const ok = spawnSync('bash', [placeSh], { cwd: work, encoding: 'utf8' });
  assert.equal(ok.status, 0, `mstack-auto place-files.sh failed: ${ok.stdout}${ok.stderr}`);
  assert.equal(existsSync(join(work, 'auto-advice')), true);

  const collide = spawnSync('bash', [placeSh], { cwd: work, encoding: 'utf8' });
  assert.notEqual(collide.status, 0, 'mstack-auto place-files.sh must refuse existing folder');

  const symWork = makeTemp('mstack-eval-auto-sym-');
  symlinkSync(join(symWork, 'missing-target'), join(symWork, 'auto-advice'));
  const symCollide = spawnSync('bash', [placeSh], { cwd: symWork, encoding: 'utf8' });
  assert.notEqual(symCollide.status, 0, 'mstack-auto place-files.sh must refuse dangling symlink');
});

test('route: package metadata versions are synchronized above predecessors, all three bodies fit 24,000 bytes, and README documents opt-in advice, examples, fallback, opt-out, and rollback', () => {
  // Three host body limits
  for (const dir of [planSkillDir, buildSkillDir, autoSkillDir]) {
    const bytes = skillBodyBytes(join(dir, 'SKILL.md'));
    assert.ok(bytes <= 24000, `${dir}/SKILL.md body is ${bytes} bytes (> 24000)`);
  }

  // Package metadata consistency and bumps above predecessor versions
  const readJson = (rel) => JSON.parse(readFileSync(join(repoRoot, rel), 'utf8'));
  const claudeReg = readJson('.claude-plugin/marketplace.json');
  const codexReg = readJson('.agents/plugins/marketplace.json');

  assert.equal(claudeReg.metadata.version, codexReg.metadata.version, 'marketplace metadata.version must match');
  assert.equal(
    semverGt(claudeReg.metadata.version, '0.20.10'),
    true,
    `marketplace metadata.version (${claudeReg.metadata.version}) must be bumped above 0.20.10`,
  );

  const expectedFloors = [
    ['mstack-plan', '0.3.11'],
    ['mstack-build', '0.1.6'],
    ['mstack-auto', '0.1.13'],
  ];
  for (const [pkg, prev] of expectedFloors) {
    const versions = [
      readJson(`plugins/${pkg}/.claude-plugin/plugin.json`).version,
      readJson(`plugins/${pkg}/.codex-plugin/plugin.json`).version,
      readJson(`plugins/${pkg}/.antigravity-plugin/plugin.json`).version,
      claudeReg.plugins.find((p) => p.name === pkg)?.version,
      codexReg.plugins.find((p) => p.name === pkg)?.version,
    ];
    assert.equal(new Set(versions).size, 1, `${pkg} versions disagree across manifests and registries: ${versions.join(', ')}`);
    assert.equal(semverGt(versions[0], prev), true, `${pkg} version (${versions[0]}) must be bumped above ${prev}`);
  }

  // README.md section checks
  const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
  const secIdx = readme.indexOf('### Execution profile advice');
  assert.ok(secIdx >= 0, 'README.md must include an Execution profile advice section');
  const nextSec = readme.indexOf('\n### ', secIdx + 1);
  const sec = readme.slice(secIdx, nextSec < 0 ? readme.length : nextSec);

  assert.match(sec, /opt-in/i);
  assert.match(sec, /advisory only/i);
  assert.match(sec, /no performance or rollout claims|no measured gain/i);
  assert.match(sec, /defaults? (?:stay|remain) unchanged|unchanged defaults?/i);
  assert.match(sec, /"<skill-folder>\/scripts\/risk-recommendation\.mjs"/);
  assert.match(sec, /missing|fails?/i);
  assert.match(sec, /never fabricate|no fabricated/i);
  assert.match(sec, /opt[- ]out|disabled/i);
  assert.match(sec, /rollback|roll back/i);
  assert.match(sec, /BLOCKED/);
});
