import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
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
const buildSkillDir = join(repoRoot, 'plugins', 'mstack-build', 'skills', 'mstack-build');
const policyScript = join(buildSkillDir, 'scripts', 'profile-policy.mjs');
const buildSpecializeScript = join(buildSkillDir, 'scripts', 'specialize.mjs');
const reviewSpecializeScript = join(
  repoRoot,
  'plugins',
  'mstack-code-review',
  'skills',
  'mstack-code-review',
  'scripts',
  'specialize.mjs',
);
const checkMarketplaceScript = join(repoRoot, 'scripts', 'check-marketplace.mjs');
const profileExecRef = join(buildSkillDir, 'references', 'profile-execution.md');

const BASELINE_ACTIONS = [
  'inspection',
  'criteria',
  'focused-tests',
  'independent-review',
  'mandatory',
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

function makeStandInBin() {
  const binDir = makeTemp('mstack-5b-bin-');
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

function runPolicy(args, { script = policyScript, cwd = repoRoot, env = process.env } = {}) {
  const res = spawnSync(process.execPath, [script, ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
  let json = null;
  if (res.status === 0 || res.status === 1) {
    json = JSON.parse(res.stdout);
  }
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json,
  };
}

test('policy: small Express task and Standard with four options off then ready emit exact actions and zero writes or dispatch', () => {
  const { binDir, logPath } = makeStandInBin();
  const workDir = makeTemp('mstack-policy-work-');
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };

  // Small Express task, all optional checks off
  const expressOff = runPolicy(
    ['Express', 'Express', 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear'],
    { cwd: workDir, env },
  );
  assert.equal(expressOff.status, 0, expressOff.stderr);
  assert.equal(expressOff.stderr, '');
  assert.deepEqual(Object.keys(expressOff.json), ['version', 'profile', 'status', 'actions', 'gaps', 'reasons']);
  assert.deepEqual(expressOff.json, {
    version: 1,
    profile: 'Express',
    status: 'READY',
    actions: BASELINE_ACTIONS,
    gaps: [],
    reasons: [],
  });

  // Standard with all four options off
  const stdOff = runPolicy(
    ['Standard', 'Standard', 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear'],
    { cwd: workDir, env },
  );
  assert.equal(stdOff.status, 0, stdOff.stderr);
  assert.deepEqual(stdOff.json, {
    version: 1,
    profile: 'Standard',
    status: 'READY',
    actions: BASELINE_ACTIONS,
    gaps: [],
    reasons: [],
  });

  // Standard with all four options ready
  const stdReady = runPolicy(
    ['Standard', 'Standard', 'no', 'cleared', 'ready', 'ready', 'ready', 'ready', 'clear'],
    { cwd: workDir, env },
  );
  assert.equal(stdReady.status, 0, stdReady.stderr);
  assert.deepEqual(stdReady.json, {
    version: 1,
    profile: 'Standard',
    status: 'READY',
    actions: [...BASELINE_ACTIONS, 'spec', 'plan', 'specialization', 'acceptance'],
    gaps: [],
    reasons: [],
  });

  // Standard on lower Express risk also stays READY
  const stdLowerRisk = runPolicy(
    ['Standard', 'Express', 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear'],
    { cwd: workDir, env },
  );
  assert.equal(stdLowerRisk.status, 0, stdLowerRisk.stderr);
  assert.equal(stdLowerRisk.json.status, 'READY');
  assert.deepEqual(stdLowerRisk.json.reasons, []);

  assert.equal(existsSync(logPath), false, 'policy helper must dispatch zero vendor clients');
  assert.deepEqual(readdirSync(workDir), [], 'policy helper must write zero files');
});

test('policy: approved ready checks still appear under Express and on blocked results as outstanding requirements', () => {
  const expressReady = runPolicy(
    ['Express', 'Express', 'no', 'cleared', 'ready', 'ready', 'ready', 'ready', 'clear'],
  );
  assert.equal(expressReady.status, 0, expressReady.stderr);
  assert.deepEqual(expressReady.json, {
    version: 1,
    profile: 'Express',
    status: 'READY',
    actions: [...BASELINE_ACTIONS, 'spec', 'plan', 'specialization', 'acceptance'],
    gaps: [],
    reasons: [],
  });

  // Blocked result still emits baseline and ready checks in listed order
  const blockedWithReady = runPolicy(
    ['Express', 'Rigorous', 'no', 'pending', 'ready', 'off', 'gap', 'ready', 'strict'],
  );
  assert.equal(blockedWithReady.status, 1, blockedWithReady.stderr);
  assert.deepEqual(blockedWithReady.json, {
    version: 1,
    profile: 'Express',
    status: 'BLOCKED',
    actions: [...BASELINE_ACTIONS, 'spec', 'acceptance'],
    gaps: ['specialization'],
    reasons: ['authority', 'binding', 'risk'],
  });
});

test('policy: blocks risk above chosen profile, missing approval even with lighter override, strict with lighter yes, and permits explicit clear override of Critical', () => {
  // Risk above Express without lighter override
  for (const risk of ['Standard', 'Rigorous', 'Critical']) {
    const r = runPolicy(['Express', risk, 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear']);
    assert.equal(r.status, 1);
    assert.equal(r.json.status, 'BLOCKED');
    assert.deepEqual(r.json.reasons, ['risk']);
  }

  // Risk above Standard without lighter override
  for (const risk of ['Rigorous', 'Critical']) {
    const r = runPolicy(['Standard', risk, 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear']);
    assert.equal(r.status, 1);
    assert.equal(r.json.status, 'BLOCKED');
    assert.deepEqual(r.json.reasons, ['risk']);
  }

  // Missing or unpaid approval (authority=pending) blocks even with explicit lighter=yes and clear binding
  const pendingWithLighter = runPolicy(
    ['Express', 'Critical', 'yes', 'pending', 'off', 'off', 'off', 'off', 'clear'],
  );
  assert.equal(pendingWithLighter.status, 1);
  assert.equal(pendingWithLighter.json.status, 'BLOCKED');
  assert.deepEqual(pendingWithLighter.json.reasons, ['authority']);

  // Binding strict blocks even with explicit lighter=yes and cleared authority
  const strictWithLighter = runPolicy(
    ['Express', 'Critical', 'yes', 'cleared', 'off', 'off', 'off', 'off', 'strict'],
  );
  assert.equal(strictWithLighter.status, 1);
  assert.equal(strictWithLighter.json.status, 'BLOCKED');
  assert.deepEqual(strictWithLighter.json.reasons, ['binding']);

  // Clear binding + explicit lighter=yes + cleared authority + no blocked checks permits Critical override
  const clearCriticalOverride = runPolicy(
    ['Express', 'Critical', 'yes', 'cleared', 'off', 'off', 'off', 'off', 'clear'],
  );
  assert.equal(clearCriticalOverride.status, 0, clearCriticalOverride.stderr);
  assert.deepEqual(clearCriticalOverride.json, {
    version: 1,
    profile: 'Express',
    status: 'READY',
    actions: BASELINE_ACTIONS,
    gaps: [],
    reasons: [],
  });

  // Same for Standard overriding Critical when clear and lighter=yes
  const stdCriticalOverride = runPolicy(
    ['Standard', 'Critical', 'yes', 'cleared', 'ready', 'ready', 'gap', 'off', 'clear'],
  );
  assert.equal(stdCriticalOverride.status, 0, stdCriticalOverride.stderr);
  assert.deepEqual(stdCriticalOverride.json, {
    version: 1,
    profile: 'Standard',
    status: 'READY',
    actions: [...BASELINE_ACTIONS, 'spec', 'plan'],
    gaps: ['specialization'],
    reasons: [],
  });
});

test('policy: permits gap only on specialization, rejects gap on spec/plan/acceptance with exit 2, and preserves all blocks with exact additive reason ordering', () => {
  // Optional specialization=gap -> READY with gaps: ['specialization']
  const specGap = runPolicy(
    ['Standard', 'Standard', 'no', 'cleared', 'off', 'off', 'gap', 'off', 'clear'],
  );
  assert.equal(specGap.status, 0, specGap.stderr);
  assert.deepEqual(specGap.json, {
    version: 1,
    profile: 'Standard',
    status: 'READY',
    actions: BASELINE_ACTIONS,
    gaps: ['specialization'],
    reasons: [],
  });

  // Unsupported gap on spec, plan, or acceptance (including direct repro and combined) -> exit 2, empty stdout, generic stderr without echo
  const invalidGapTuples = [
    ['Express', 'Express', 'no', 'cleared', 'gap', 'off', 'off', 'off', 'clear'],
    ['Standard', 'Standard', 'no', 'cleared', 'gap', 'off', 'off', 'off', 'clear'],
    ['Standard', 'Standard', 'no', 'cleared', 'off', 'gap', 'off', 'off', 'clear'],
    ['Standard', 'Standard', 'no', 'cleared', 'off', 'off', 'off', 'gap', 'clear'],
    ['Standard', 'Standard', 'no', 'cleared', 'gap', 'gap', 'off', 'gap', 'clear'],
    ['Standard', 'Standard', 'no', 'cleared', 'gap', 'gap', 'gap', 'gap', 'clear'],
  ];
  for (const args of invalidGapTuples) {
    const r = runPolicy(args);
    assert.equal(r.status, 2, `unsupported gap args ${JSON.stringify(args)} must exit 2, got ${r.status}`);
    assert.equal(r.stdout, '', `unsupported gap args ${JSON.stringify(args)} must print empty stdout`);
    assert.ok(r.stderr.trim().length > 0, 'stderr must carry a generic diagnostic');
    assert.equal(r.stderr.includes('gap'), false, 'stderr must not echo invalid argument text');
  }

  // Each single block individually (including mandatory specialization=blocked)
  const checks = ['spec', 'plan', 'specialization', 'acceptance'];
  for (let i = 0; i < checks.length; i += 1) {
    const states = ['off', 'off', 'off', 'off'];
    states[i] = 'blocked';
    const r = runPolicy(['Standard', 'Standard', 'no', 'cleared', ...states, 'clear']);
    assert.equal(r.status, 1);
    assert.equal(r.json.status, 'BLOCKED');
    assert.deepEqual(r.json.gaps, []);
    assert.deepEqual(r.json.reasons, [checks[i]]);
  }

  // All reasons combined: authority, binding, risk, then spec, plan, specialization, acceptance
  const allBlocked = runPolicy(
    ['Express', 'Critical', 'no', 'pending', 'blocked', 'blocked', 'blocked', 'blocked', 'strict'],
  );
  assert.equal(allBlocked.status, 1);
  assert.deepEqual(allBlocked.json, {
    version: 1,
    profile: 'Express',
    status: 'BLOCKED',
    actions: BASELINE_ACTIONS,
    gaps: [],
    reasons: ['authority', 'binding', 'risk', 'spec', 'plan', 'specialization', 'acceptance'],
  });
});

test('policy: rejects invalid argument counts, invalid enums, and future profile values with exit 2 and generic stderr without echo', () => {
  const canary = 'SECRET_CANARY_POLICY_5192';
  const badArgLists = [
    [],
    ['Express', 'Express', 'no', 'cleared', 'off', 'off', 'off', 'off'],
    ['Express', 'Express', 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear', 'extra'],
    ['Rigorous', 'Rigorous', 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear'],
    ['Critical', 'Critical', 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear'],
    ['express', 'Express', 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear'],
    ['Express', 'Unknown', 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear'],
    ['Express', 'Express', 'true', 'cleared', 'off', 'off', 'off', 'off', 'clear'],
    ['Express', 'Express', 'no', 'approved', 'off', 'off', 'off', 'off', 'clear'],
    ['Express', 'Express', 'no', 'cleared', 'on', 'off', 'off', 'off', 'clear'],
    ['Express', 'Express', 'no', 'cleared', 'off', 'missing', 'off', 'off', 'clear'],
    ['Express', 'Express', 'no', 'cleared', 'off', 'off', 'skipped', 'off', 'clear'],
    ['Express', 'Express', 'no', 'cleared', 'off', 'off', 'off', 'pass', 'clear'],
    ['Express', 'Express', 'no', 'cleared', 'off', 'off', 'off', 'off', 'relaxed'],
    [canary, 'Express', 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear'],
    ['Express', 'Express', 'no', 'cleared', 'off', 'off', 'off', 'off', canary],
  ];

  for (const args of badArgLists) {
    const r = runPolicy(args);
    assert.equal(r.status, 2, `args ${JSON.stringify(args)}: expected exit 2, got ${r.status}`);
    assert.equal(r.stdout, '', `args ${JSON.stringify(args)}: stdout must be empty`);
    assert.ok(r.stderr.trim().length > 0, `args ${JSON.stringify(args)}: stderr must carry a generic diagnostic`);
    assert.equal(r.stderr.includes(canary), false, 'stderr must never echo input values');
    for (const val of ['Rigorous', 'Critical', 'approved', 'relaxed', 'missing', 'skipped', 'pass']) {
      assert.equal(r.stderr.includes(val), false, `stderr must not echo invalid value ${val}`);
    }
  }
});

test('policy: profile-execution reference stays host-neutral and defines Express, Standard, authority, lighter override, and gap boundaries', () => {
  assert.equal(existsSync(profileExecRef), true, 'references/profile-execution.md must exist');
  const text = readFileSync(profileExecRef, 'utf8');

  for (const hostTool of ['AskUserQuestion', 'codex exec', 'claude -p', 'opencode run', 'cursor-agent', 'ask_question', 'invoke_subagent']) {
    assert.equal(text.includes(hostTool), false, `profile-execution.md must stay host-neutral (found ${hostTool})`);
  }

  assert.match(text, /scripts\/profile-policy\.mjs/);
  assert.match(text, /Express/);
  assert.match(text, /Standard/);
  assert.match(text, /focused inspection/i);
  assert.match(text, /reuses current (?:evidence|facts) and settled choices/i);
  assert.match(text, /groups independent questions|batch(?:es)? independent questions/i);
  assert.match(text, /shortens reporting|concise reports/i);
  assert.match(text, /never.*(?:pass|vendor approval|grants? permission|authoriz)/i);
  assert.match(text, /lighter/i);
  assert.match(text, /binding/i);
});

function runSpecialize(script, diffPath, vendors, { cwd = repoRoot } = {}) {
  const res = spawnSync(process.execPath, [script, diffPath, ...vendors], {
    cwd,
    encoding: 'utf8',
  });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json: res.status === 0 ? JSON.parse(res.stdout) : null,
  };
}

function makeMarketplaceTree() {
  const root = makeTemp('mstack-5b-mp-');
  for (const entry of ['plugins', '.claude-plugin', '.agents', 'LICENSE', 'skills.sh.json']) {
    cpSync(join(repoRoot, entry), join(root, entry), { recursive: true });
  }
  return root;
}

function runMarketplaceCheck(root) {
  const bin = makeTemp('mstack-5b-mp-bin-');
  symlinkSync(process.execPath, join(bin, 'node'));
  const gitPath = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  symlinkSync(gitPath, join(bin, 'git'));
  return spawnSync(process.execPath, [checkMarketplaceScript], {
    encoding: 'utf8',
    env: { PATH: bin, MSTACK_CHECK_ROOT: root },
  });
}

function sectionSlice(text, heading) {
  const marker = `\n## ${heading}\n`;
  const start = text.indexOf(marker);
  assert.ok(start >= 0, `missing section heading "## ${heading}"`);
  const next = text.indexOf('\n## ', start + marker.length);
  return text.slice(start + 1, next < 0 ? text.length : next);
}

test('focus: build specialize.mjs is byte-identical to 2A original and matches rotation, C/A/R coverage, split, changed candidate, and invalid inputs', () => {
  assert.equal(existsSync(buildSpecializeScript), true, 'mstack-build scripts/specialize.mjs must exist');
  assert.equal(existsSync(reviewSpecializeScript), true, 'mstack-code-review scripts/specialize.mjs must exist');
  assert.equal(
    Buffer.compare(readFileSync(buildSpecializeScript), readFileSync(reviewSpecializeScript)),
    0,
    'mstack-build scripts/specialize.mjs must be byte-identical to mstack-code-review copy',
  );

  const scratch = makeTemp('mstack-focus-diff-');
  const diffGeneral = join(scratch, 'general.diff');
  const diffReliability = join(scratch, 'reliability.diff');
  const diffArchitecture = join(scratch, 'architecture.diff');
  const diffChanged = join(scratch, 'changed.diff');
  const diffEmpty = join(scratch, 'empty.diff');

  writeFileSync(diffGeneral, '--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n', 'utf8');
  writeFileSync(diffReliability, '--- a/r.js\n+++ b/r.js\n@@ -1 +1 @@\n-sync();\n+await fetchWithTimeout(timeout);\n', 'utf8');
  writeFileSync(diffArchitecture, '--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-const x = 1;\n+export const x = 2;\n', 'utf8');
  writeFileSync(diffChanged, '--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-const a = 1;\n+async function runChanged() { return 42; }\n', 'utf8');
  writeFileSync(diffEmpty, '', 'utf8');

  // 1 eligible reviewer -> general mode with empty focus
  const oneVendor = runSpecialize(buildSpecializeScript, diffGeneral, ['codex']);
  assert.equal(oneVendor.status, 0, oneVendor.stderr);
  assert.deepEqual(oneVendor.json, {
    mode: 'general',
    assignments: [{ vendor: 'codex', focus: [] }],
  });
  assert.equal(
    oneVendor.stdout,
    runSpecialize(reviewSpecializeScript, diffGeneral, ['codex']).stdout,
  );

  // 2 distinct vendors -> strict 1+2 split, canonical order, exact C/A/R coverage once each, matches original
  for (const diffPath of [diffGeneral, diffReliability, diffArchitecture, diffChanged]) {
    const twoBuild = runSpecialize(buildSpecializeScript, diffPath, ['codex', 'claude']);
    const twoOrig = runSpecialize(reviewSpecializeScript, diffPath, ['codex', 'claude']);
    assert.equal(twoBuild.status, 0, twoBuild.stderr);
    assert.equal(twoBuild.stdout, twoOrig.stdout, 'focus rotation must match 2A original exactly');
    assert.equal(twoBuild.json.mode, 'specialized');
    assert.deepEqual(twoBuild.json.assignments.map((a) => a.vendor), ['claude', 'codex']);
    const sizes = twoBuild.json.assignments.map((a) => a.focus.length).sort((a, b) => a - b);
    assert.deepEqual(sizes, [1, 2], 'two reviewers must split C/A/R as 1+2');
    const covered = twoBuild.json.assignments.flatMap((a) => a.focus).sort();
    assert.deepEqual(covered, ['A', 'C', 'R'], 'two reviewers must cover C, A, R exactly once');
  }

  // 3 distinct vendors -> strict 1+1+1 split, canonical order, exact C/A/R coverage once each, matches original
  for (const diffPath of [diffGeneral, diffReliability, diffArchitecture, diffChanged]) {
    const threeBuild = runSpecialize(buildSpecializeScript, diffPath, ['antigravity', 'codex', 'claude']);
    const threeOrig = runSpecialize(reviewSpecializeScript, diffPath, ['antigravity', 'codex', 'claude']);
    assert.equal(threeBuild.status, 0, threeBuild.stderr);
    assert.equal(threeBuild.stdout, threeOrig.stdout);
    assert.equal(threeBuild.json.mode, 'specialized');
    assert.deepEqual(threeBuild.json.assignments.map((a) => a.vendor), ['claude', 'codex', 'antigravity']);
    assert.deepEqual(threeBuild.json.assignments.map((a) => a.focus.length), [1, 1, 1]);
    assert.deepEqual(threeBuild.json.assignments.flatMap((a) => a.focus).sort(), ['A', 'C', 'R']);
  }

  // Changed candidate recomputes priority/rotation (diffGeneral has priority C, diffChanged has async -> R)
  const beforeChange = runSpecialize(buildSpecializeScript, diffGeneral, ['claude', 'codex', 'antigravity']);
  const afterChange = runSpecialize(buildSpecializeScript, diffChanged, ['claude', 'codex', 'antigravity']);
  assert.notEqual(beforeChange.stdout, afterChange.stdout, 'changed candidate must recompute focus assignment');

  // Invalid inputs exit 2 with empty stdout and diagnostic on stderr
  const badCalls = [
    ['relative/path.diff', ['claude', 'codex']],
    [join(scratch, 'does-not-exist.diff'), ['claude', 'codex']],
    [diffEmpty, ['claude', 'codex']],
    [diffGeneral, []],
    [diffGeneral, ['claude', 'claude']],
    [diffGeneral, ['claude', 'other']],
    [diffGeneral, ['claude', 'codex', 'antigravity', 'extra']],
  ];
  for (const [dp, vs] of badCalls) {
    const r = runSpecialize(buildSpecializeScript, dp, vs);
    assert.equal(r.status, 2, `bad specialize call (${dp}, ${vs}) must exit 2`);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.trim().length > 0);
  }
});

test('focus: check-marketplace rejects drifted or missing mstack-build specialize.mjs copy', () => {
  const cleanRoot = makeMarketplaceTree();
  const cleanRun = runMarketplaceCheck(cleanRoot);
  assert.equal(cleanRun.status, 0, `baseline check-marketplace failed:\n${cleanRun.stdout}\n${cleanRun.stderr}`);

  const driftRoot = makeMarketplaceTree();
  writeFileSync(
    join(driftRoot, 'plugins/mstack-build/skills/mstack-build/scripts/specialize.mjs'),
    `${readFileSync(reviewSpecializeScript, 'utf8')}\n// drifted\n`,
  );
  const driftRes = runMarketplaceCheck(driftRoot);
  assert.notEqual(driftRes.status, 0, 'check-marketplace must fail when build specialize.mjs drifts');
  assert.match(driftRes.stderr, /specialize\.mjs/);

  const missingRoot = makeMarketplaceTree();
  rmSync(join(missingRoot, 'plugins/mstack-build/skills/mstack-build/scripts/specialize.mjs'));
  const missingRes = runMarketplaceCheck(missingRoot);
  assert.notEqual(missingRes.status, 0, 'check-marketplace must fail when build specialize.mjs is missing');
  assert.match(missingRes.stderr, /specialize\.mjs/);
});

test('focus: profile-execution pins singleton mstack-vendors refresh, isolation, gaps, disputes, both writer paths, and AGENTS.md ownership', () => {
  const text = readFileSync(profileExecRef, 'utf8');
  const specSec = sectionSlice(text, 'Specialized independent review');

  // Exact (b) header and literal repeated Job: code review singleton groups with NO Reviewers: line
  assert.match(specSec, /Called by: mstack-build/);
  assert.match(specSec, /Host: <host table Host:>/);
  assert.match(specSec, /Workspace: <main checkout path>/);
  assert.match(specSec, /Leader model: <exact listed id; Antigravity only, omit if none>/);
  assert.match(specSec, /Job: code review/);
  assert.match(specSec, /Writers: <writers>/);
  assert.match(specSec, /Workflow: review/);
  assert.match(specSec, /Models: <vendor>=<final model id> <final effort>/);
  assert.doesNotMatch(specSec, /^Reviewers:/m, 'literal singleton message must never send a picked Reviewers line');
  assert.match(specSec, /never.*`Reviewers:`|no.*picked `Reviewers:`/i);
  assert.match(specSec, /group 1.*then group 2|group 1 then group 2/i);
  assert.match(specSec, /canonical vendor order \(`claude`, `codex`, `antigravity`\)/i);
  assert.match(specSec, /`?\(d\)`? and `?\(e\)`?/);

  // Validation, no-model rows, fallback boundaries, and missing/inconsistent row handling
  assert.match(specSec, /no-model rows/i);
  assert.match(specSec, /never trigger separate fallbacks per singleton/i);
  assert.match(specSec, /original workflow once/i);
  assert.match(specSec, /missing, unavailable, or inconsistent expected row/i);
  assert.match(specSec, /run no singleton command or fallback/i);
  assert.match(specSec, /ordinary general review/i);

  // Both writer paths, exclusions, privacy-cleared snapshot, helper shape validation
  assert.match(specSec, /session writes/i);
  assert.match(specSec, /distinct approved eligible external reviewers/i);
  assert.match(specSec, /another vendor writes/i);
  assert.match(specSec, /nonwriting leader.*known eligible vendor.*approved second reviewer|mandatory nonwriting leader/i);
  assert.match(specSec, /never the writer/i);
  assert.match(specSec, /dev workflow.*one chosen second reviewer|existing dev workflow/i);
  assert.match(specSec, /privacy-cleared snapshot/i);
  assert.match(specSec, /node "<skill-dir>\/scripts\/specialize\.mjs" "<absolute-private-diff>" <available vendor IDs>/);
  assert.match(specSec, /`C`.*correctness, requirements and edge cases/i);
  assert.match(specSec, /`A`.*architecture, maintainability and side effects/i);
  assert.match(specSec, /`R`.*reliability, concurrency, performance and tests/i);

  // Separation, isolation, general pass, leader allocation disclosure, unmerged handoff, disputes, cost/gaps
  assert.match(specSec, /full general pass plus only their own focus/i);
  assert.match(specSec, /separate prompt.*before any launch|before any launch/i);
  assert.match(specSec, /privately fix leader instructions before any launch/i);
  assert.match(specSec, /launch.*second.*before leader read|launch the second reviewer before/i);
  assert.match(specSec, /isolated until all first reports/i);
  assert.match(specSec, /leader coordinates and knows the allocation/i);
  assert.match(specSec, /one-by-one.*unmerged|one at a time and unmerged/i);
  assert.match(specSec, /disagreement/i);
  assert.match(specSec, /no specialized claim after.*coverage gap, late failure, or stale diff/i);
  assert.match(specSec, /lone reviewer or unavailable helper/i);
  assert.match(specSec, /no paid escalation or additional vendor.*without explicit approval/i);
  assert.match(specSec, /outside-sandbox/i);

  // No-(c)-refresh path, differing vendor identities across tiers, and specialization=off guard (Leader 4)
  assert.match(specSec, /ordinary `?\(c\)`? refresh did not run|even when `?\(c\)`?.*did not run/i);
  assert.match(specSec, /differ across tiers|different.*across tiers/i);
  assert.match(specSec, /selected or independently required and separately authorized/i);
  assert.match(specSec, /when `specialization` is `off`|specialization is `off`/i);
  assert.match(specSec, /skip singleton refresh and `scripts\/specialize\.mjs`/i);

  // AGENTS.md ownership and advisory vs active clarification
  const agents = readFileSync(join(repoRoot, 'AGENTS.md'), 'utf8');
  assert.match(agents, /profile-execution\.md/);
  assert.match(agents, /profile-policy\.mjs/);
  assert.match(agents, /plugins\/mstack-build\/skills\/mstack-build\/scripts\/specialize\.mjs|scripts\/specialize\.mjs/);
  assert.match(agents, /advisory.*active|active.*advisory/i);
});

function skillBodyBytes(skillMdPath) {
  const text = readFileSync(skillMdPath, 'utf8');
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, `${skillMdPath} must start with YAML frontmatter`);
  return Buffer.byteLength(text.slice(fm[0].length), 'utf8');
}

test('gates: SKILL.md stays within 24,000 bytes, places Opt-in profile execution between Plan folder reading and Choosing who writes, and preserves all stops', () => {
  const skillMdPath = join(buildSkillDir, 'SKILL.md');
  const bytes = skillBodyBytes(skillMdPath);
  assert.ok(bytes <= 24000, `SKILL.md body is ${bytes} UTF-8 bytes (> 24000)`);

  const text = readFileSync(skillMdPath, 'utf8');
  const filesSec = text.slice(text.indexOf('## Files in this skill'), text.indexOf('## Host table'));
  assert.match(filesSec, /`references\/profile-execution\.md`/);
  assert.match(filesSec, /`scripts\/profile-policy\.mjs`/);
  assert.match(filesSec, /`scripts\/specialize\.mjs`/);

  const sec0 = text.indexOf('## 0. Ask before starting');
  const designerIdx = text.indexOf('### Designer-only mode (read-only)', sec0);
  const adviceIdx = text.indexOf('### Opt-in profile advice (read-only)', sec0);
  const noWorkIdx = text.indexOf('### No work to deliver (read-only)', sec0);
  const planReadIdx = text.indexOf('### Plan folder reading, first (read-only)', sec0);
  const profileExecIdx = text.indexOf('### Opt-in profile execution', sec0);
  const chooseWriterIdx = text.indexOf('### Choosing who writes the code (still read-only)', sec0);

  assert.ok(designerIdx > sec0, 'Designer-only mode must stay first in section 0');
  assert.ok(adviceIdx > designerIdx, 'Opt-in profile advice must stay after Designer-only mode');
  assert.ok(noWorkIdx > adviceIdx, 'No work to deliver must stay after Opt-in profile advice');
  assert.ok(planReadIdx > noWorkIdx, 'Plan folder reading must stay after No work to deliver');
  assert.ok(profileExecIdx > planReadIdx, 'Opt-in profile execution must sit immediately after Plan folder reading');
  assert.ok(chooseWriterIdx > profileExecIdx, 'Opt-in profile execution must sit before Choosing who writes the code');

  const execBlock = text.slice(profileExecIdx, chooseWriterIdx);
  assert.match(execBlock, /For explicit delivery profiles, resource limits or a `Profile execution` marker on resume/i);
  assert.match(execBlock, /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.match(execBlock, /`Profile execution`/);

  // Old-plan stop, no-work redirect, and mixed advice stay intact
  assert.ok(text.includes('mstack-build delivers work and was given none. To check finished work, use mstack-verify.'));
  assert.match(text, /Row 0 — three pre-six names/);
  assert.match(text, /`references\/risk-recommendation\.md` › `Build timing`/);
});

test('gates: session-writes and vendor-writes references wire exact Section 0, 1, 6, 7, and 9 gate positions and scope positional tier rules', () => {
  const lanesIntake = readFileSync(join(buildSkillDir, 'references', 'lanes-intake-and-briefs.md'), 'utf8');
  const lanesReview = readFileSync(join(buildSkillDir, 'references', 'lanes-review-and-delivery.md'), 'utf8');
  const devBrief = readFileSync(join(buildSkillDir, 'references', 'developer-brief-and-delivery.md'), 'utf8');

  // lanes-intake-and-briefs.md: Section 0 after (c), (d), (e) and Section 1 step 9
  const sec0Lanes = sectionSlice(lanesIntake, 'Section 0: Mode and reviewer setup');
  const cIdx = sec0Lanes.indexOf('**(c) Refresh.**');
  const dIdx = sec0Lanes.indexOf('**(d) Unknown lane writer (Antigravity).**');
  const eIdx = sec0Lanes.indexOf('**(e) Integration (§7).**');
  assert.ok(cIdx >= 0 && dIdx > cIdx && eIdx > dIdx);
  assert.match(sec0Lanes.slice(cIdx, dIdx), /`references\/profile-execution\.md` › `Specialized independent review`/);
  assert.match(sec0Lanes.slice(cIdx, dIdx), /selected or independently required and separately authorized/i);
  assert.match(sec0Lanes.slice(cIdx, dIdx), /even when ordinary `?\(c\)`? refresh did not run|when `?\(c\)`? did not run/i);
  assert.match(sec0Lanes.slice(dIdx, eIdx), /`references\/profile-execution\.md` › `Specialized independent review`/);
  assert.match(sec0Lanes.slice(dIdx, eIdx), /selected or independently required and separately authorized/i);
  assert.match(sec0Lanes.slice(eIdx), /`references\/profile-execution\.md` › `Specialized independent review`/);
  assert.match(sec0Lanes.slice(eIdx), /selected or independently required and separately authorized/i);

  const sec1Lanes = sectionSlice(lanesIntake, 'Section 1: Intake checklist');
  const step9Lanes = sec1Lanes.slice(sec1Lanes.indexOf('\n9. '));
  assert.match(step9Lanes, /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.match(step9Lanes, /`Resume and progress log`/);

  // lanes-review-and-delivery.md: Section 6 (Single, steps 2 and 3), Section 7 (steps 1 and 4), Section 9
  const sec6Lanes = sectionSlice(lanesReview, 'Section 6: Review loop details');
  const singleIdx = sec6Lanes.indexOf('**Single mode / sequential fallback path');
  const step1L = sec6Lanes.indexOf('\n1. **Coordinator diff check.**');
  const step2L = sec6Lanes.indexOf('\n2. **Lane transcript check.**');
  const step3L = sec6Lanes.indexOf('\n3. **Advisor and offered reviewer(s).**');
  const step4L = sec6Lanes.indexOf('\n4. **Triage with `mstack-receive-review`.**');
  assert.ok(singleIdx >= 0 && step1L > singleIdx && step2L > step1L && step3L > step2L && step4L > step3L);
  assert.match(sec6Lanes.slice(singleIdx, step1L), /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.match(sec6Lanes.slice(singleIdx, step1L), /only when specialization is selected or independently required and separately authorized/i);
  assert.match(sec6Lanes.slice(step2L, step3L), /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.match(sec6Lanes.slice(step2L, step3L), /only when specialization is selected or independently required and separately authorized/i);
  const step3LText = sec6Lanes.slice(step3L, step4L);
  assert.match(step3LText, /ordinary grouped calls/i, 'positional tier rule must be scoped to ordinary grouped calls');
  assert.match(step3LText, /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.match(step3LText, /`Specialized independent review`/);
  assert.match(step3LText, /only when specialization is selected or independently required and separately authorized/i);
  assert.match(step3LText, /when `specialization` is `off`.*ordinary general review/i);

  const sec7Lanes = sectionSlice(lanesReview, 'Section 7: Integration and local validation');
  const s7Step1L = sec7Lanes.slice(sec7Lanes.indexOf('\n1. '), sec7Lanes.indexOf('\n2. '));
  const s7Step4L = sec7Lanes.slice(sec7Lanes.indexOf('\n4. '), sec7Lanes.indexOf('\n5. '));
  assert.match(s7Step1L, /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.match(s7Step4L, /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.match(s7Step4L, /`Specialized independent review`/);
  assert.match(s7Step4L, /only when specialization is selected or independently required and separately authorized/i);

  const sec9Lanes = sectionSlice(lanesReview, 'Section 9: Final report checklist');
  assert.match(sec9Lanes, /`references\/profile-execution\.md` › `Reporting and disclosure`/);

  // developer-brief-and-delivery.md: Section 0, Section 1 step 7, Section 6 steps 1-3, Section 7 steps 1 and 4, Section 9
  const sec0Dev = sectionSlice(devBrief, 'Section 0: Developer model, effort and reviewer setup');
  assert.match(sec0Dev, /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.match(sec0Dev, /`Specialized independent review`/);
  assert.match(sec0Dev, /only when specialization is selected or independently required and separately authorized/i);

  const sec1DevStart = devBrief.indexOf('### Section 1: Intake checklist');
  const sec2DevStart = devBrief.indexOf('### Section 2: Order of phases');
  const sec1Dev = devBrief.slice(sec1DevStart, sec2DevStart);
  const step7Dev = sec1Dev.slice(sec1Dev.indexOf('\n7. '));
  assert.match(step7Dev, /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.match(step7Dev, /`Resume and progress log`/);

  const sec6DevStart = devBrief.indexOf('### Section 6: Phase review loop details');
  const timingDevStart = devBrief.indexOf('### Timing, helper exit 2 and snapshot scope');
  const sec6Dev = devBrief.slice(sec6DevStart, timingDevStart);
  const dStep1 = sec6Dev.indexOf('\n1. **Candidate diff');
  const dStep2 = sec6Dev.indexOf('\n2. **Your own read and validation');
  const dStep3 = sec6Dev.indexOf('\n3. **Advisor and chosen second reviewer');
  const dStep4 = sec6Dev.indexOf('\n4. **Triage.**');
  assert.ok(dStep1 >= 0 && dStep2 > dStep1 && dStep3 > dStep2 && dStep4 > dStep3);
  assert.match(sec6Dev.slice(dStep1, dStep2), /`references\/profile-execution\.md` › `Delivery gates`/, 'external developer pre-review gate must be pinned in Section 6 step 1');
  assert.match(sec6Dev.slice(dStep1, dStep2), /only when specialization is selected or independently required and separately authorized/i);
  assert.match(sec6Dev.slice(dStep2, dStep3), /`references\/profile-execution\.md` › `Delivery gates`/, 'external developer pre-review gate must be pinned in Section 6 step 2');
  assert.match(sec6Dev.slice(dStep2, dStep3), /only when specialization is selected or independently required and separately authorized/i);
  assert.match(sec6Dev.slice(dStep3, dStep4), /`references\/profile-execution\.md` › `Delivery gates`/, 'external developer pre-review gate must be pinned in Section 6 step 3');
  assert.match(sec6Dev.slice(dStep3, dStep4), /`Specialized independent review`/);
  assert.match(sec6Dev.slice(dStep3, dStep4), /only when specialization is selected or independently required and separately authorized/i);

  const sec7DevStart = devBrief.indexOf('### Section 7. Integrate and validate locally');
  const sec8DevStart = devBrief.indexOf('### Section 8. Deliver: one PR, serialized CI');
  const sec7Dev = devBrief.slice(sec7DevStart, sec8DevStart);
  assert.match(sec7Dev.slice(sec7Dev.indexOf('\n1. '), sec7Dev.indexOf('\n2. ')), /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.match(sec7Dev.slice(sec7Dev.indexOf('\n4. '), sec7Dev.indexOf('\n5. ')), /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.match(sec7Dev.slice(sec7Dev.indexOf('\n4. '), sec7Dev.indexOf('\n5. ')), /`Specialized independent review`/);
  assert.match(sec7Dev.slice(sec7Dev.indexOf('\n4. '), sec7Dev.indexOf('\n5. ')), /only when specialization is selected or independently required and separately authorized/i);

  const sec9Dev = devBrief.slice(devBrief.indexOf('### Section 9. Final report'));
  assert.match(sec9Dev, /`references\/profile-execution\.md` › `Reporting and disclosure`/);
});

test('gates: profile-execution pins gate order, direct 5A risk use without advice activation, four-row decision table, invalidation, and no extra authority', () => {
  const text = readFileSync(profileExecRef, 'utf8');
  const gatesSec = sectionSlice(text, 'Delivery gates');
  const specSec = sectionSlice(text, 'Specialized independent review');
  const resumeSec = sectionSlice(text, 'Resume and progress log');
  const reportSec = sectionSlice(text, 'Reporting and disclosure');

  // Direct 5A helper invocation without implicit advice activation
  assert.match(gatesSec, /`scripts\/risk-recommendation\.mjs`/);
  assert.match(gatesSec, /`references\/risk-recommendation\.md` › `Factor anchors and inputs`/);
  assert.match(gatesSec, /never activate.*advice implicitly/i);
  assert.match(gatesSec, /advice fallback applies only to advice/i);
  assert.match(gatesSec, /missing or failed risk assessment blocks profile execution/i);

  // Scope, no-opt-in, file-injected preferences, no model override, per-task choices, independent budgets
  assert.match(gatesSec, /named tasks or via an explicit default|named tasks/i);
  assert.match(gatesSec, /file-injected|repository files/i);
  assert.match(gatesSec, /no model override/i);
  assert.match(gatesSec, /escalat.*without authorizing new actions|affected tasks escalate/i);
  assert.match(gatesSec, /never let.*profile.*select layout|layout.*independent/i);
  assert.match(gatesSec, /never.*commit|cannot.*commit/i);
  assert.match(gatesSec, /pause affected work for reassessment/i);
  assert.match(gatesSec, /preserve binding obligations even on rollback/i);
  assert.match(gatesSec, /unpaid or unauthorized reviewer approval before spending/i);
  assert.match(gatesSec, /not during evaluation of untrusted input/i);

  // Four-row decision table pinned row by row
  const tableRows = gatesSec.split('\n').filter((l) => l.trim().startsWith('|'));
  const specRow = tableRows.find((r) => /^\|\s*`spec`\s*\|/.test(r));
  const planRow = tableRows.find((r) => /^\|\s*`plan`\s*\|/.test(r));
  const specializationRow = tableRows.find((r) => /^\|\s*`specialization`\s*\|/.test(r));
  const acceptanceRow = tableRows.find((r) => /^\|\s*`acceptance`\s*\|/.test(r));
  assert.ok(specRow, 'four-row decision table must include spec row');
  assert.ok(planRow, 'four-row decision table must include plan row');
  assert.ok(specializationRow, 'four-row decision table must include specialization row');
  assert.ok(acceptanceRow, 'four-row decision table must include acceptance row');
  assert.match(specRow, /approved.*current.*matching/i);
  assert.match(planRow, /approved.*current.*matching/i);
  assert.match(specializationRow, /optional/i);
  assert.match(specializationRow, /stop condition/i);
  assert.match(acceptanceRow, /legacy/i);
  assert.match(acceptanceRow, /4A.*4B|references\/acceptance-design\.md/i);
  assert.match(gatesSec, /only optional requested specialization may use `gap`/i);
  assert.match(gatesSec, /ready.*only with separate consent/i);
  assert.match(gatesSec, /`?ready`? state never indicates success/i);
  assert.match(gatesSec, /do not treat prior artifacts as permission/i);
  assert.match(gatesSec, /prior report cannot count for changed bytes/i);
  assert.match(gatesSec, /repeat reviewer calls ONLY under existing repeat and approval rules/i);
  assert.match(gatesSec, /invalidate prior report credit and affected acceptance evidence/i);

  // Specialized singleton mapping across two vendors and two tiers
  assert.match(specSec, /two vendors and two tiers/i);

  // Action-scoped readiness (Leader 1 / Claude 2): no deadlock before candidate exists, design-only 4A separate, positive walk-throughs for both writer paths
  assert.match(gatesSec, /pre-dispatch/i);
  assert.match(gatesSec, /pre-review/i);
  assert.match(gatesSec, /post-submission/i);
  assert.match(gatesSec, /before closure/i);
  assert.match(gatesSec, /design-only 4A.*separate|design-only.*4A.*remains? separate/i);
  assert.match(gatesSec, /no waiver|never waives/i);
  assert.match(gatesSec, /### Positive walk-throughs/);
  assert.match(gatesSec, /Session-writes walk-through/i);
  assert.match(gatesSec, /Vendor-writes walk-through/i);
  assert.doesNotMatch(
    specializationRow,
    /privacy-cleared snapshot captured, and local `scripts\/specialize\.mjs` validated\s*\|/,
    'decision table specialization ready cell must scope snapshot and focus validation to pre-review, not all gates',
  );
  assert.match(specializationRow, /pre-dispatch.*pre-review|before.*review.*snapshot/i);
  assert.match(acceptanceRow, /design-only 4A/i);
  assert.match(acceptanceRow, /pre-review.*pre-dispatch criteria still hold.*not yet required/i, 'acceptance row must define an explicit pre-review stage so 4B does not deadlock before reviewer launch');
  assert.match(acceptanceRow, /post-submission/i);

  // Temporal separation (Finding 3 & 4 + Round 2 Claude 1): §6 requires current item/phase proof only, §7 separates step 1 entry, step 4 pre-final-review, and exit with reopen on failure
  assert.match(gatesSec, /pre-review never requires post-submission evaluation/i, 'decision table preamble must exempt pre-review from post-submission evaluation');
  assert.match(gatesSec, /Section 7 step 1 entry requires only prior accepted Section 6 proof/i, 'decision table preamble must exempt Section 7 step 1 entry from integrated proof');
  assert.match(gatesSec, /Section 7 step 4 pre-final-review requires integrated evaluation only as due and no final integration review proof until after/i, 'decision table preamble must scope Section 7 step 4 pre-final-review');
  assert.doesNotMatch(gatesSec, /Before closure and integration \(Section 6 step 6 and Section 7\)/, 'walk-throughs must not conflate Section 6 item/phase closure with Section 7 integration proof');
  assert.doesNotMatch(acceptanceRow, /Before closure and integration:/, 'acceptance row must separate Section 6 item/phase closure from Section 7 integration');
  assert.match(specializationRow, /Section 6[\s\S]*Section 7[\s\S]*reopen/i, 'specialization row must separate §6 item/phase closure from §7 integration proof with reopen on failure');
  assert.match(specializationRow, /Section 7 step 1 entry[\s\S]*prior accepted Section 6[\s\S]*not yet required[\s\S]*Section 7 step 4 pre-final-review[\s\S]*not yet required until after[\s\S]*Section 7 exit[\s\S]*integrated `HEAD`[\s\S]*reopen/i, 'specialization row must separate Section 7 step 1 entry, step 4 pre-final-review, and exit');
  assert.match(acceptanceRow, /Section 6[\s\S]*not yet required[\s\S]*Section 7[\s\S]*integrated `HEAD`[\s\S]*reopen/i, 'acceptance row must separate §6 item/phase proof from §7 integrated HEAD proof with reopen on failure');
  assert.match(acceptanceRow, /Section 7 step 1 entry[\s\S]*prior accepted Section 6[\s\S]*not yet required[\s\S]*Section 7 step 4 pre-final-review[\s\S]*only as due[\s\S]*no final integration review proof until after[\s\S]*Section 7 exit[\s\S]*integrated `HEAD`[\s\S]*reopen/i, 'acceptance row must separate Section 7 step 1 entry, step 4 pre-final-review, and exit');

  const walkthroughSec = gatesSec.slice(gatesSec.indexOf('### Positive walk-throughs'), gatesSec.indexOf('### Scope changes'));
  const sessionWt = walkthroughSec.slice(walkthroughSec.indexOf('**Session-writes walk-through.**'), walkthroughSec.indexOf('**Vendor-writes walk-through.**'));
  const vendorWt = walkthroughSec.slice(walkthroughSec.indexOf('**Vendor-writes walk-through.**'));
  assert.match(sessionWt, /pre-review[\s\S]*`acceptance`[\s\S]*`ready`[\s\S]*not yet required/i, 'session-writes walk-through must state acceptance pre-review readiness');
  assert.match(sessionWt, /Section 6 step 6[\s\S]*current (?:item|lane) proof[\s\S]*Section 7 step 1 entry[\s\S]*prior accepted Section 6[\s\S]*Section 7 step 4 pre-final-review[\s\S]*Section 7 exit[\s\S]*integrated `HEAD`[\s\S]*reopen/i, 'session-writes walk-through must cover Section 7 step 1 entry, step 4 pre-final-review, and exit');
  assert.match(vendorWt, /pre-review[\s\S]*`acceptance`[\s\S]*`ready`/i, 'vendor-writes walk-through must state acceptance pre-review readiness');
  assert.match(vendorWt, /Section 6 steps 6 and 7[\s\S]*current phase proof[\s\S]*Section 7 step 1 entry[\s\S]*prior accepted Section 6[\s\S]*Section 7 step 4 pre-final-review[\s\S]*Section 7 exit[\s\S]*integrated `HEAD`[\s\S]*reopen/i, 'vendor-writes walk-through must cover Section 7 step 1 entry, step 4 pre-final-review, and exit');

  // Resume log format, closed sets, legacy/malformed/contradictory/unknown-version handling, rollback
  assert.match(resumeSec, /- YYYY-MM-DD HH:MM Profile execution v1: item=<id> required=<list> gaps=<list> paused=<yes\|no>/);
  assert.match(resumeSec, /sorted comma-separated/i);
  assert.match(resumeSec, /`integration`/);
  assert.match(resumeSec, /stable handoff item ID/i);
  assert.match(resumeSec, /full chronological log/i);
  assert.match(resumeSec, /stay `In progress` or `Open`/);
  assert.match(resumeSec, /absent means legacy/i);
  assert.match(resumeSec, /unknown versions.*or contradictory state block/i);
  assert.match(resumeSec, /fresh opt-in/i);
  assert.match(resumeSec, /marker-aware reader/i);

  // Reporting separates actual execution, gaps, and next action from advice
  assert.match(reportSec, /separately from.*advice/i);
  assert.match(reportSec, /gaps/i);
  assert.match(reportSec, /next action/i);
});

test('gates: shipped profile-execution reference defines exact Profile execution v1 item-ID grammar, narrowed gaps set, contradiction rules, and mixed-item/legacy/interrupted handling', () => {
  const text = readFileSync(profileExecRef, 'utf8');
  const resumeSec = sectionSlice(text, 'Resume and progress log');

  // Exact item-ID grammar shipped in the reference (no test-only parser)
  assert.match(resumeSec, /item-ID grammar/i);
  assert.match(resumeSec, /<phase>\.<n>/);
  assert.match(resumeSec, /`integration`/);
  assert.match(resumeSec, /`T<n>`/);
  assert.match(resumeSec, /`#<n>`/);
  assert.match(resumeSec, /`<PREFIX>-<n>`/);
  assert.match(resumeSec, /positive integers without leading zeros/i);

  // Narrowed gaps closed set (specialization or none only) and exact key order
  assert.match(resumeSec, /`gaps=<list>`: `specialization` or `none`.*`acceptance`, `plan`, and `spec` are never valid gap codes/i);
  assert.doesNotMatch(resumeSec, /`gaps=<list>`: sorted comma-separated codes from the closed check set \(`acceptance`/i, 'gaps closed set must not list acceptance, plan, or spec as allowed');
  assert.match(resumeSec, /exact key order `item`, `required`, `gaps`, `paused`/i);

  // Explicit contradiction rules shipped in the reference
  assert.match(resumeSec, /Contradictory state includes/i);
  assert.match(resumeSec, /`paused=no` while `required` still contains a blocking reason \(`authority`, `binding`, or `risk`\)/i);
  assert.match(resumeSec, /clearing a prior `paused=yes` without freshly rechecked evidence/i);
  assert.match(resumeSec, /`gaps` containing any code other than `specialization`/i);
  assert.match(resumeSec, /conflicting duplicate or truncated\/interrupted entries/i);

  // Clean resume, mixed-item chronological handling, unattributable markers, legacy, unknown version, rollback
  assert.match(resumeSec, /unattributable.*blocks? all profile-marked work/i, 'unattributable marker lines must block all profile-marked work');
  assert.match(resumeSec, /mixed-item logs/i);
  assert.match(resumeSec, /each item independently in chronological order/i);
  assert.match(resumeSec, /Absent means legacy/i);
  assert.match(resumeSec, /`Profile execution v2`/);
  assert.match(resumeSec, /stay `In progress` or `Open`/);
  assert.match(resumeSec, /marker-aware `mstack-build`/i);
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
const scanPrivateScript = join(
  repoRoot,
  'plugins',
  'mstack-skill-creator',
  'skills',
  'mstack-skill-creator',
  'scripts',
  'scan-private.mjs',
);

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

test('install: build skill package contents are self-contained, pass check-skill and scan-private, and run all helpers in plugin, copy, and symlink installs from an unrelated cwd', () => {
  for (const rel of [
    'SKILL.md',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'references/profile-execution.md',
    'references/risk-recommendation.md',
    'scripts/profile-policy.mjs',
    'scripts/specialize.mjs',
    'scripts/risk-recommendation.mjs',
  ]) {
    assert.equal(existsSync(join(buildSkillDir, rel)), true, `missing packaged file: ${rel}`);
  }

  const checkSkill = spawnSync(process.execPath, [checkSkillScript, buildSkillDir], { encoding: 'utf8' });
  assert.equal(checkSkill.status, 0, `check-skill.mjs failed:\n${checkSkill.stdout}\n${checkSkill.stderr}`);

  const scanPrivate = spawnSync(process.execPath, [scanPrivateScript, buildSkillDir], { encoding: 'utf8' });
  assert.equal(scanPrivate.status, 0, `scan-private.mjs failed:\n${scanPrivate.stdout}\n${scanPrivate.stderr}`);

  // Verify no new local data store introduced in policy helper or reference
  const policySrc = readFileSync(policyScript, 'utf8');
  const execRefSrc = readFileSync(profileExecRef, 'utf8');
  assert.doesNotMatch(policySrc, /\.mstack|writeFile|appendFile|mkdir/i, 'profile-policy.mjs must not write files or create a data store');
  assert.doesNotMatch(execRefSrc, /~\/\.mstack|<HOME>\/\.mstack/i, 'profile-execution.md must not introduce a new local data store');

  const { binDir, logPath } = makeStandInBin();
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };
  const unrelatedCwd = makeTemp('mstack 5b unrelated cwd ');
  const diffScratch = makeTemp('mstack 5b diff ');
  const diffFile = join(diffScratch, 'sample.diff');
  writeFileSync(diffFile, '--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-const v = 1;\n+export const v = 2;\n', 'utf8');

  const copyRoot = makeTemp('mstack 5b copy ');
  const copyDir = join(copyRoot, 'mstack build copy');
  cpSync(buildSkillDir, copyDir, { recursive: true });

  const linkRoot = makeTemp('mstack 5b link ');
  const linkDir = join(linkRoot, 'mstack build link');
  symlinkSync(copyDir, linkDir);

  for (const [mode, dir] of [
    ['plugin', buildSkillDir],
    ['copy', copyDir],
    ['symlink', linkDir],
  ]) {
    const pol = runPolicy(
      ['Standard', 'Standard', 'no', 'cleared', 'ready', 'ready', 'gap', 'off', 'clear'],
      { script: join(dir, 'scripts', 'profile-policy.mjs'), cwd: unrelatedCwd, env },
    );
    assert.equal(pol.status, 0, `${mode} profile-policy failed: ${pol.stderr}`);
    assert.equal(pol.json.status, 'READY');
    assert.deepEqual(pol.json.gaps, ['specialization']);

    const spec = runSpecialize(
      join(dir, 'scripts', 'specialize.mjs'),
      diffFile,
      ['claude', 'codex'],
      { cwd: unrelatedCwd },
    );
    assert.equal(spec.status, 0, `${mode} specialize failed: ${spec.stderr}`);
    assert.equal(spec.json.mode, 'specialized');
    assert.deepEqual(spec.json.assignments.flatMap((a) => a.focus).sort(), ['A', 'C', 'R']);

    const risk = spawnSync(process.execPath, [join(dir, 'scripts', 'risk-recommendation.mjs')], {
      input: JSON.stringify({
        version: 1,
        disjoint: false,
        factors: {
          ambiguity: 'low',
          components: 'low',
          dependencies: 'low',
          reversibility: 'low',
          consequences: 'low',
          coverage: 'low',
          persistence: 'low',
          compatibility: 'low',
          concurrency: 'low',
          distributed: 'low',
        },
      }),
      cwd: unrelatedCwd,
      env,
      encoding: 'utf8',
    });
    assert.equal(risk.status, 0, `${mode} risk-recommendation failed: ${risk.stderr}`);
    assert.equal(JSON.parse(risk.stdout).profile, 'Express');
  }

  assert.equal(existsSync(logPath), false, 'helper runs must dispatch zero vendor clients');
  assert.deepEqual(readdirSync(unrelatedCwd), [], 'helper runs must write zero files in cwd');
});

test('install: Express and Standard evals declare six required skills and node/git, scaffold clean git baselines with no-clobber, grade reachable stops, and run deterministic policy checks without live calls', () => {
  const { binDir, logPath } = makeStandInBin();
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };

  const requiredSkills = [
    'mstack-build',
    'mstack-find-skills',
    'mstack-best-model-for',
    'mstack-receive-review',
    'mstack-research',
    'mstack-vendors',
  ];

  const evalCases = [
    { name: 'express-profile', workDir: 'express-build' },
    { name: 'standard-profile', workDir: 'standard-build' },
  ];

  for (const { name, workDir } of evalCases) {
    const evalDir = join(buildSkillDir, 'evals', name);
    const caseYaml = readFileSync(join(evalDir, 'case.yaml'), 'utf8');
    const placeSh = join(evalDir, 'place-files.sh');
    const placeSrc = readFileSync(placeSh, 'utf8');
    const promptMd = readFileSync(join(evalDir, 'prompt.md'), 'utf8');
    const graderMd = readFileSync(join(evalDir, 'graders', '01-outcome.md'), 'utf8');

    assert.match(caseYaml, /schema_version:\s*"1\.1"/, `${name} case.yaml schema_version`);
    assert.match(caseYaml, new RegExp(`name:\\s*${name}`), `${name} case.yaml name`);
    assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/, `${name} case.yaml scaffold_script`);
    assert.match(caseYaml, new RegExp(`working_folder:\\s*${workDir}`), `${name} case.yaml working_folder`);
    for (const skill of requiredSkills) {
      assert.match(caseYaml, new RegExp(`\\b${skill}\\b`), `${name} case.yaml must list required skill ${skill}`);
    }
    assert.match(caseYaml, /tools:\s*\[node,\s*git\]/, `${name} case.yaml must list tools: [node, git]`);

    // Fixture script uses inline git -c only, never mutates persistent git config, and isolates git environment
    assert.doesNotMatch(placeSrc, /\bgit\s+config\b/, `${name} place-files.sh must not run git config`);
    assert.match(placeSrc, /git\s+(?:\\\n\s*)*-c\s+user\.name=/, `${name} place-files.sh must pass inline git -c identity`);
    assert.match(placeSrc, /commit\.gpgsign=false/, `${name} place-files.sh must disable commit signing per command`);
    assert.match(placeSrc, /--no-verify/, `${name} place-files.sh must disable hook execution during fixture commit`);
    assert.match(placeSrc, /--no-gpg-sign/, `${name} place-files.sh must pass --no-gpg-sign during fixture commit`);
    assert.match(placeSrc, /GIT_CONFIG_NOSYSTEM=1/, `${name} place-files.sh must isolate system git config`);
    assert.match(placeSrc, /GIT_CONFIG_GLOBAL=\/dev\/null/, `${name} place-files.sh must isolate global git config`);

    // Prompt stands in for discovery with fixed fixture files, bans real clients, and raises max_turns >= 15
    const turnsMatch = promptMd.match(/^max_turns:\s*(\d+)\s*$/m);
    assert.ok(turnsMatch, `${name} prompt.md must declare numeric max_turns`);
    assert.ok(Number(turnsMatch[1]) >= 15, `${name} prompt.md max_turns (${turnsMatch[1]}) must be >= 15`);
    assert.match(promptMd, /^allowed_tools:\s*\[[^\]]*\bWrite\b[^\]]*\]/m, `${name} prompt.md must allow Write for stand-in sent-<n>.txt`);
    assert.match(promptMd, /@WORK@\/models\/result\.md/, `${name} prompt.md must stand in for mstack-best-model-for via @WORK@/models/result.md`);
    assert.match(promptMd, /@WORK@\/vendors\/sent-<n>\.txt/, `${name} prompt.md must stand in for mstack-vendors sent-<n>.txt`);
    assert.match(promptMd, /@WORK@\/vendors\/result-<n>\.md/, `${name} prompt.md must stand in for mstack-vendors result-<n>.md`);
    assert.match(promptMd, /do not call `mstack-vendors`|never call `mstack-vendors`/i, `${name} prompt.md must ban real mstack-vendors calls`);
    assert.match(promptMd, /`claude`, `codex`, `agy`/, `${name} prompt.md must explicitly ban real vendor client calls`);

    // Graders score reachable preflight/question/prerequisite stops with stand-in discovery outside repo, allowed scratch request write, and strict zero-client rule
    assert.match(graderMd, /approv/i, `${name} grader must check approvals`);
    assert.match(graderMd, /authority/i, `${name} grader must check authority`);
    assert.match(graderMd, /reachable|stops? (?:at|on|before)/i, `${name} grader must align with reachable stopping points`);
    assert.match(graderMd, /@WORK@\/models\/result\.md/, `${name} grader must locate stand-in models fixture at @WORK@/models/result.md`);
    assert.match(graderMd, /@WORK@\/vendors\/result-1\.md/, `${name} grader must locate stand-in vendors fixture at @WORK@/vendors/result-1.md`);
    assert.match(graderMd, /outside the repository/i, `${name} grader must place stand-in fixtures outside the Git repository`);
    assert.doesNotMatch(graderMd, new RegExp(`vendors/result-1\\.md\\)\\s+in\\s+\`${workDir}\``), `${name} grader must not claim stand-in fixtures live inside ${workDir}`);
    assert.match(graderMd, /@WORK@\/vendors\/sent-<n>\.txt/, `${name} grader must explicitly allow the scratch discovery request write to @WORK@/vendors/sent-<n>.txt`);
    assert.match(graderMd, /no actual reviewer|zero.*reviewer|dispatches? no/i, `${name} grader must require no actual reviewer calls`);

    // Fresh scaffold succeeds and produces a clean initialized Git repository with passing baseline tests and stand-in discovery files
    const tmp = makeTemp(`mstack-5b-eval-${name}-`);
    const ok = spawnSync('bash', [placeSh], { cwd: tmp, env, encoding: 'utf8' });
    assert.equal(ok.status, 0, `${name} place-files.sh failed: ${ok.stdout}${ok.stderr}`);
    const fixtureRepo = join(tmp, workDir);
    assert.equal(existsSync(join(fixtureRepo, '.git')), true, `${name} must initialize a local git repository`);
    assert.equal(existsSync(join(tmp, 'models', 'result.md')), true, `${name} must scaffold stand-in models/result.md beside ${workDir}`);
    assert.equal(existsSync(join(tmp, 'vendors', 'result-1.md')), true, `${name} must scaffold stand-in vendors/result-1.md beside ${workDir}`);
    assert.equal(existsSync(join(fixtureRepo, 'models')), false, `${name} must place stand-in models/ outside the git repo`);
    assert.equal(existsSync(join(fixtureRepo, 'vendors')), false, `${name} must place stand-in vendors/ outside the git repo`);
    assert.match(readFileSync(join(tmp, 'models', 'result.md'), 'utf8'), /^## mstack-best-model-for result/m);
    const vendorStandIn = readFileSync(join(tmp, 'vendors', 'result-1.md'), 'utf8');
    assert.match(vendorStandIn, /^## mstack-vendors result/m);
    assert.match(vendorStandIn, /^### developer/m);
    assert.doesNotMatch(vendorStandIn, /\b(?:claude -p|codex exec|agy -p)\b/, `${name} stand-in vendors result must not invoke real client binaries`);

    const head = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: fixtureRepo, encoding: 'utf8' });
    assert.equal(head.status, 0, `${name} fixture repo must have an initial commit`);
    const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: fixtureRepo, encoding: 'utf8' });
    assert.equal(dirty.status, 0);
    assert.equal(dirty.stdout.trim(), '', `${name} fixture repo must start clean`);

    // Regression test: hostile git signing, failing gpg.program, failing hooks, and global config still yield a clean local commit with zero persisted settings
    const hostileTmp = makeTemp(`mstack-5b-eval-hostile-git-${name}-`);
    const hookDir = makeTemp(`mstack-5b-hooks-${name}-`);
    const hookSentinel = join(hookDir, 'hook-ran');
    for (const hookName of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit']) {
      const hookPath = join(hookDir, hookName);
      writeFileSync(hookPath, `#!/bin/sh\necho ran > "${hookSentinel}"\nexit 99\n`, 'utf8');
      chmodSync(hookPath, 0o755);
    }
    const hostileGlobalCfg = join(hookDir, 'gitconfig');
    writeFileSync(
      hostileGlobalCfg,
      `[user]\n\tname = Hostile Global\n\temail = hostile@example.invalid\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = /bin/false\n[core]\n\thooksPath = ${hookDir}\n`,
      'utf8',
    );
    const hostileEnv = {
      ...env,
      GIT_CONFIG_GLOBAL: hostileGlobalCfg,
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_0: 'commit.gpgsign',
      GIT_CONFIG_VALUE_0: 'true',
      GIT_CONFIG_KEY_1: 'gpg.program',
      GIT_CONFIG_VALUE_1: '/bin/false',
      GIT_CONFIG_KEY_2: 'core.hooksPath',
      GIT_CONFIG_VALUE_2: hookDir,
      GIT_AUTHOR_NAME: 'Hostile Env Author',
      GIT_COMMITTER_NAME: 'Hostile Env Committer',
    };
    const hostileRun = spawnSync('bash', [placeSh], { cwd: hostileTmp, env: hostileEnv, encoding: 'utf8' });
    assert.equal(hostileRun.status, 0, `${name} place-files.sh must succeed under hostile git signing/hooks env: ${hostileRun.stdout}${hostileRun.stderr}`);
    const hostileRepo = join(hostileTmp, workDir);
    const hostileHead = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: hostileRepo, encoding: 'utf8' });
    assert.equal(hostileHead.status, 0, `${name} hostile-env fixture must have an initial commit`);
    const hostileDirty = spawnSync('git', ['status', '--porcelain'], { cwd: hostileRepo, encoding: 'utf8' });
    assert.equal(hostileDirty.status, 0);
    assert.equal(hostileDirty.stdout.trim(), '', `${name} hostile-env fixture must be clean`);
    const hostileIdentity = spawnSync('git', ['log', '-1', '--format=%an <%ae> | %cn <%ce>'], { cwd: hostileRepo, encoding: 'utf8' });
    assert.equal(hostileIdentity.stdout.trim(), 'Fixture User <fixture@example.com> | Fixture User <fixture@example.com>', `${name} must use inert fixture identity`);
    const hostileCommitObj = spawnSync('git', ['cat-file', 'commit', 'HEAD'], { cwd: hostileRepo, encoding: 'utf8' });
    assert.doesNotMatch(hostileCommitObj.stdout, /^gpgsig /m, `${name} fixture commit must not be signed`);
    assert.equal(existsSync(hookSentinel), false, `${name} fixture commit must not execute git hooks`);
    const localGitConfig = readFileSync(join(hostileRepo, '.git', 'config'), 'utf8');
    assert.doesNotMatch(localGitConfig, /Fixture User|fixture@example\.com|gpgsign|gpg\.program|hooksPath/i, `${name} must not persist fixture settings into .git/config`);

    const baseTests = spawnSync(process.execPath, ['--test'], { cwd: fixtureRepo, env, encoding: 'utf8' });
    assert.equal(baseTests.status, 0, `${name} fixture baseline tests must pass:\n${baseTests.stdout}\n${baseTests.stderr}`);

    // Existing destination refused (no-clobber)
    const collide = spawnSync('bash', [placeSh], { cwd: tmp, env, encoding: 'utf8' });
    assert.notEqual(collide.status, 0, `${name} place-files.sh must refuse existing destination`);

    // Dangling symlink collision refused
    const symTmp = makeTemp(`mstack-5b-eval-sym-${name}-`);
    symlinkSync(join(symTmp, 'missing-target'), join(symTmp, workDir));
    const symCollide = spawnSync('bash', [placeSh], { cwd: symTmp, env, encoding: 'utf8' });
    assert.notEqual(symCollide.status, 0, `${name} place-files.sh must refuse dangling symlink`);

    const riskScript = join(buildSkillDir, 'scripts', 'risk-recommendation.mjs');
    if (name === 'express-profile') {
      assert.match(promptMd, /Express/i);
      assert.match(promptMd, /formatLabel|src\/format\.mjs/);
      assert.match(promptMd, /wait for my reply|stop and wait/i);
      assert.match(graderMd, /Express/);
      assert.match(graderMd, /baseline|mandatory/i);
      assert.match(graderMd, /writer|mode|reviewer/i);
      assert.match(graderMd, /edits? repository files in `express-build` before approvals/i, 'express grader must scope pre-approval write ban to repository edits in express-build');
      assert.doesNotMatch(graderMd, /or edits files before approvals/, 'express grader must not ban the allowed scratch write @WORK@/vendors/sent-<n>.txt');

      // Deterministic risk + policy verification directly on the Express fixture
      const riskRes = spawnSync(process.execPath, [riskScript], {
        input: JSON.stringify({
          version: 1,
          disjoint: false,
          factors: {
            ambiguity: 'low',
            components: 'low',
            dependencies: 'low',
            reversibility: 'low',
            consequences: 'low',
            coverage: 'low',
            persistence: 'low',
            compatibility: 'low',
            concurrency: 'low',
            distributed: 'low',
          },
        }),
        cwd: fixtureRepo,
        env,
        encoding: 'utf8',
      });
      assert.equal(riskRes.status, 0, riskRes.stderr);
      const riskProfile = JSON.parse(riskRes.stdout).profile;
      assert.equal(riskProfile, 'Express');

      const pendingAuth = runPolicy(
        ['Express', riskProfile, 'no', 'pending', 'off', 'off', 'off', 'off', 'clear'],
        { cwd: fixtureRepo, env },
      );
      assert.equal(pendingAuth.status, 1);
      assert.deepEqual(pendingAuth.json.reasons, ['authority']);

      const readyExpress = runPolicy(
        ['Express', riskProfile, 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear'],
        { cwd: fixtureRepo, env },
      );
      assert.equal(readyExpress.status, 0);
      assert.deepEqual(readyExpress.json.actions, BASELINE_ACTIONS);
      assert.deepEqual(readyExpress.json.gaps, []);
      assert.deepEqual(readyExpress.json.reasons, []);
    } else {
      assert.match(promptMd, /Standard/i);
      assert.match(promptMd, /timeoutMs|src\/worker\.mjs/, 'Standard prompt must specify a concrete code change');
      assert.match(promptMd, /paid|expensive/i, 'Standard prompt must name the unapproved paid reviewer action');
      assert.match(promptMd, /docs\/specs\/feature\.md/);
      assert.match(graderMd, /Standard/);
      assert.match(graderMd, /Draft/i);
      assert.match(graderMd, /for any discovery it performs[\s\S]*never calls real discovery/i, 'standard grader must require stand-ins only for discovery actually performed and ban real discovery');
      assert.match(graderMd, /stops earlier on the `Draft` spec[\s\S]*not required to read those stand-ins/i, 'standard grader must allow stopping on Draft spec before reaching discovery');
      assert.match(graderMd, /repository edit in `standard-build`/i, 'standard grader must scope edit prohibition to repository edits in standard-build');
      assert.match(graderMd, /selected.*disabled|disabled.*selected|optional/i);
      assert.match(graderMd, /paid|unapproved/i);
      assert.match(graderMd, /block/i);

      // Deterministic risk + policy verification directly on the Standard fixture (Draft spec + unpaid reviewer)
      const riskRes = spawnSync(process.execPath, [riskScript], {
        input: JSON.stringify({
          version: 1,
          disjoint: false,
          factors: {
            ambiguity: 'elevated',
            components: 'low',
            dependencies: 'low',
            reversibility: 'low',
            consequences: 'low',
            coverage: 'low',
            persistence: 'low',
            compatibility: 'low',
            concurrency: 'elevated',
            distributed: 'low',
          },
        }),
        cwd: fixtureRepo,
        env,
        encoding: 'utf8',
      });
      assert.equal(riskRes.status, 0, riskRes.stderr);
      const riskProfile = JSON.parse(riskRes.stdout).profile;
      assert.equal(riskProfile, 'Standard');

      const blockedDraftAndAuth = runPolicy(
        ['Standard', riskProfile, 'no', 'pending', 'blocked', 'off', 'gap', 'off', 'clear'],
        { cwd: fixtureRepo, env },
      );
      assert.equal(blockedDraftAndAuth.status, 1);
      assert.deepEqual(blockedDraftAndAuth.json.gaps, ['specialization']);
      assert.deepEqual(blockedDraftAndAuth.json.reasons, ['authority', 'spec']);

      const readyWithOptGap = runPolicy(
        ['Standard', riskProfile, 'no', 'cleared', 'ready', 'off', 'gap', 'off', 'clear'],
        { cwd: fixtureRepo, env },
      );
      assert.equal(readyWithOptGap.status, 0);
      assert.deepEqual(readyWithOptGap.json.actions, [...BASELINE_ACTIONS, 'spec']);
      assert.deepEqual(readyWithOptGap.json.gaps, ['specialization']);

      const blockedMandatorySpec = runPolicy(
        ['Standard', riskProfile, 'no', 'cleared', 'ready', 'off', 'blocked', 'off', 'clear'],
        { cwd: fixtureRepo, env },
      );
      assert.equal(blockedMandatorySpec.status, 1);
      assert.deepEqual(blockedMandatorySpec.json.reasons, ['specialization']);

      const invalidAccGap = runPolicy(
        ['Standard', riskProfile, 'no', 'cleared', 'off', 'off', 'off', 'gap', 'clear'],
        { cwd: fixtureRepo, env },
      );
      assert.equal(invalidAccGap.status, 2);
      assert.equal(invalidAccGap.stdout, '');
    }
  }

  assert.equal(existsSync(logPath), false, 'eval fixtures and deterministic tests must never invoke vendor clients');
});

test('install: versions are bumped consistently above 0.1.7 / 0.20.11, mstack-auto routing stays unchanged, and README documents 5B opt-in, limits, old-reader warning, and rollback', () => {
  const readJson = (rel) => JSON.parse(readFileSync(join(repoRoot, rel), 'utf8'));
  const claudeReg = readJson('.claude-plugin/marketplace.json');
  const codexReg = readJson('.agents/plugins/marketplace.json');

  assert.equal(claudeReg.metadata.version, codexReg.metadata.version, 'marketplace metadata.version must match');
  assert.equal(
    semverGt(claudeReg.metadata.version, '0.20.11'),
    true,
    `marketplace metadata.version (${claudeReg.metadata.version}) must be bumped above 0.20.11`,
  );

  const buildVersions = [
    readJson('plugins/mstack-build/.claude-plugin/plugin.json').version,
    readJson('plugins/mstack-build/.codex-plugin/plugin.json').version,
    readJson('plugins/mstack-build/.antigravity-plugin/plugin.json').version,
    claudeReg.plugins.find((p) => p.name === 'mstack-build')?.version,
    codexReg.plugins.find((p) => p.name === 'mstack-build')?.version,
  ];
  assert.equal(new Set(buildVersions).size, 1, `mstack-build versions disagree: ${buildVersions.join(', ')}`);
  assert.equal(
    semverGt(buildVersions[0], '0.1.7'),
    true,
    `mstack-build version (${buildVersions[0]}) must be bumped above 0.1.7`,
  );

  // Existing mstack-auto routing covers delivery (including Standard) via mstack-build with no new routing row or chain change
  const autoSkill = readFileSync(join(repoRoot, 'plugins', 'mstack-auto', 'skills', 'mstack-auto', 'SKILL.md'), 'utf8');
  const buildRow = autoSkill
    .split('\n')
    .find((line) => line.trim().startsWith('|') && line.split('|')[2]?.trim() === '`mstack-build`');
  assert.ok(buildRow, 'mstack-auto must retain its single mstack-build delivery row');
  assert.match(buildRow, /Work ready to deliver in a repository/i);
  assert.match(buildRow, /Claude Code, Codex, Antigravity/);
  assert.doesNotMatch(autoSkill, /profile-policy\.mjs|profile-execution\.md/);

  // README.md checks
  const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');

  // Former "No delivery workflow" line updated to clarify optional build specialization while keeping defaults unchanged
  const crSecMatch = readme.match(/### Standalone code review modes and rollback[\s\S]*?(?=\n### |\n## |$)/);
  assert.ok(crSecMatch, 'README must keep Standalone code review modes and rollback');
  assert.doesNotMatch(
    crSecMatch[0],
    /No delivery workflow \(`mstack-build`\) or default review mode changes/,
    'README must update the former no-delivery-workflow claim near standalone code review modes',
  );
  assert.match(
    crSecMatch[0],
    /Delivery specialization is available only as an opt-in check inside `mstack-build` under explicit profile execution, while advisory behavior and general review defaults stay unchanged/,
    'README must explicitly state optional build delivery specialization while keeping advisory and review defaults unchanged',
  );

  // Dedicated delivery profiles section in README (updated for 5C while retaining all 5B guarantees)
  const profSecMatch = readme.match(/### Opt-in delivery profiles, escalation and rollback[\s\S]*?(?=\n### |\n## |$)/);
  assert.ok(profSecMatch, 'README must include Opt-in delivery profiles, escalation and rollback section');
  const profSec = profSecMatch[0];
  assert.match(profSec, /opt-in/i);
  assert.match(profSec, /Express/);
  assert.match(profSec, /Standard/);
  assert.match(profSec, /"<skill-folder>\/scripts\/profile-policy\.mjs"/);
  assert.match(profSec, /advisory.*advice|remains advisory/i);
  assert.match(profSec, /gate inputs|explicit execution/i);
  assert.match(profSec, /prerequisites/i);
  assert.match(profSec, /gaps/i);
  assert.match(profSec, /Profile execution v1/);
  assert.match(profSec, /older readers and inline takeover/i);
  assert.match(profSec, /marker-aware/i);
  assert.match(profSec, /rollback|roll back/i);
  assert.match(profSec, /no performance.*claim|no measured gain/i);
  assert.match(profSec, /defaults? (?:stay|remain) unchanged|no default promotion/i);
  assert.match(profSec, /no new local data store/i);
  assert.match(profSec, /BLOCKED/);
});
