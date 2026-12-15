import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const buildSkillDir = join(repoRoot, 'plugins', 'mstack-build', 'skills', 'mstack-build');
const policyScript = join(buildSkillDir, 'scripts', 'profile-policy.mjs');
const riskScript = join(buildSkillDir, 'scripts', 'risk-recommendation.mjs');
const strictProfilesRef = join(buildSkillDir, 'references', 'strict-profiles.md');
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
  const binDir = makeTemp('mstack-5c-bin-');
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

function runPolicyCli(args, { script = policyScript, cwd = repoRoot, env = process.env, input = undefined } = {}) {
  const res = spawnSync(process.execPath, [script, ...args], {
    cwd,
    env,
    input,
    encoding: 'utf8',
  });
  let json = null;
  if ((res.status === 0 || res.status === 1) && res.stdout.trim().length > 0) {
    json = JSON.parse(res.stdout);
  }
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json,
  };
}

test('floor: shared dependency escalates Express to Rigorous, removing specialist blocks all four arrays, and unapproved paid reviewer puts authority first', async () => {
  const { binDir, logPath } = makeStandInBin();
  const workDir = makeTemp('mstack-5c-floor-');
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };

  const mod = await import(policyScript);
  assert.equal(typeof mod.evaluatePolicy, 'function', 'v1 evaluatePolicy export must remain');
  assert.equal(typeof mod.evaluateV2, 'function', 'v2 evaluateV2 export must exist');

  // 1. Add a shared dependency to Express with Rigorous as dependency floor (all strict + interaction ready, acceptance off)
  const depArgs = [
    'v2', 'Express', 'Express', 'Express', 'Rigorous', 'change', 'cleared',
    'ready', 'ready', 'ready', 'off', 'ready', 'ready', 'ready',
  ];
  const depCli = runPolicyCli(depArgs, { cwd: workDir, env });
  const depApi = mod.evaluateV2(depArgs);
  assert.equal(depCli.status, 0, depCli.stderr);
  assert.equal(depCli.stderr, '');
  assert.deepEqual(Object.keys(depCli.json), ['version', 'profile', 'status', 'actions', 'gaps', 'reasons', 'outstanding']);
  assert.deepEqual(depCli.json, depApi);
  assert.deepEqual(depCli.json, {
    version: 2,
    profile: 'Rigorous',
    status: 'READY',
    actions: [...BASELINE_ACTIONS, 'spec', 'plan', 'specialization', 'regression', 'recovery', 'interaction'],
    gaps: ['acceptance'],
    reasons: [],
    outstanding: ['spec', 'plan', 'specialization', 'regression', 'recovery', 'interaction'],
  });

  // 2. Remove a specialist (specialization=gap) under escalated Rigorous -> blocks and enters all four arrays
  const noSpecArgs = [
    'v2', 'Express', 'Express', 'Express', 'Rigorous', 'change', 'cleared',
    'ready', 'ready', 'gap', 'off', 'ready', 'ready', 'ready',
  ];
  const noSpecCli = runPolicyCli(noSpecArgs, { cwd: workDir, env });
  assert.equal(noSpecCli.status, 1);
  assert.deepEqual(noSpecCli.json, {
    version: 2,
    profile: 'Rigorous',
    status: 'BLOCKED',
    actions: [...BASELINE_ACTIONS, 'spec', 'plan', 'specialization', 'regression', 'recovery', 'interaction'],
    gaps: ['specialization', 'acceptance'],
    reasons: ['specialization'],
    outstanding: ['spec', 'plan', 'specialization', 'regression', 'recovery', 'interaction'],
  });

  // 3. Require an unapproved paid reviewer (authority=pending + specialization=blocked) -> authority first in reasons
  const paidArgs = [
    'v2', 'Express', 'Express', 'Express', 'Rigorous', 'change', 'pending',
    'ready', 'ready', 'blocked', 'off', 'ready', 'ready', 'ready',
  ];
  const paidCli = runPolicyCli(paidArgs, { cwd: workDir, env });
  assert.equal(paidCli.status, 1);
  assert.deepEqual(paidCli.json, {
    version: 2,
    profile: 'Rigorous',
    status: 'BLOCKED',
    actions: [...BASELINE_ACTIONS, 'spec', 'plan', 'specialization', 'regression', 'recovery', 'interaction'],
    gaps: ['acceptance'],
    reasons: ['authority', 'specialization'],
    outstanding: ['spec', 'plan', 'specialization', 'regression', 'recovery', 'interaction'],
  });

  assert.equal(existsSync(logPath), false, 'policy evaluator must dispatch zero vendor clients');
  assert.deepEqual(readdirSync(workDir), [], 'policy evaluator must write zero files');
});

test('floor: Critical and Rigorous obligations, disabled vs unavailable acceptance, strict specialization off/gap, and full state table', () => {
  // Rigorous with all required checks off and acceptance off
  const rigAllOff = runPolicyCli([
    'v2', 'Rigorous', 'none', 'Rigorous', 'none', 'initial', 'cleared',
    'off', 'off', 'off', 'off', 'off', 'off', 'off',
  ]);
  assert.equal(rigAllOff.status, 1);
  assert.deepEqual(rigAllOff.json, {
    version: 2,
    profile: 'Rigorous',
    status: 'BLOCKED',
    actions: [...BASELINE_ACTIONS, 'spec', 'plan', 'specialization', 'regression', 'recovery'],
    gaps: ['specialization', 'acceptance'],
    reasons: ['spec', 'plan', 'specialization', 'regression', 'recovery'],
    outstanding: ['spec', 'plan', 'specialization', 'regression', 'recovery'],
  });

  // Critical with acceptance off discloses gap without turning it on or blocking
  const critAccOff = runPolicyCli([
    'v2', 'Critical', 'none', 'Critical', 'none', 'initial', 'cleared',
    'passed', 'passed', 'passed', 'off', 'passed', 'passed', 'off',
  ]);
  assert.equal(critAccOff.status, 0);
  assert.deepEqual(critAccOff.json, {
    version: 2,
    profile: 'Critical',
    status: 'READY',
    actions: [...BASELINE_ACTIONS, 'spec', 'plan', 'specialization', 'regression', 'recovery'],
    gaps: ['acceptance'],
    reasons: [],
    outstanding: [],
  });

  // Critical with acceptance explicitly enabled and unavailable (blocked) blocks
  const critAccBlocked = runPolicyCli([
    'v2', 'Critical', 'none', 'Critical', 'none', 'initial', 'cleared',
    'passed', 'passed', 'passed', 'blocked', 'passed', 'passed', 'off',
  ]);
  assert.equal(critAccBlocked.status, 1);
  assert.deepEqual(critAccBlocked.json, {
    version: 2,
    profile: 'Critical',
    status: 'BLOCKED',
    actions: [...BASELINE_ACTIONS, 'spec', 'plan', 'specialization', 'acceptance', 'regression', 'recovery'],
    gaps: [],
    reasons: ['acceptance'],
    outstanding: ['acceptance'],
  });

  // Critical with acceptance enabled and ready -> honored in actions and outstanding
  const critAccReady = runPolicyCli([
    'v2', 'Critical', 'none', 'Critical', 'none', 'initial', 'cleared',
    'passed', 'passed', 'passed', 'ready', 'passed', 'passed', 'off',
  ]);
  assert.equal(critAccReady.status, 0);
  assert.deepEqual(critAccReady.json, {
    version: 2,
    profile: 'Critical',
    status: 'READY',
    actions: [...BASELINE_ACTIONS, 'spec', 'plan', 'specialization', 'acceptance', 'regression', 'recovery'],
    gaps: [],
    reasons: [],
    outstanding: ['acceptance'],
  });

  // Express honors explicitly enabled acceptance (ready/passed/blocked)
  const expAccReady = runPolicyCli([
    'v2', 'Express', 'none', 'Express', 'none', 'initial', 'cleared',
    'off', 'off', 'off', 'ready', 'off', 'off', 'off',
  ]);
  assert.equal(expAccReady.status, 0);
  assert.deepEqual(expAccReady.json, {
    version: 2,
    profile: 'Express',
    status: 'READY',
    actions: [...BASELINE_ACTIONS, 'acceptance'],
    gaps: [],
    reasons: [],
    outstanding: ['acceptance'],
  });

  // Optional specialization gap on Express/Standard enters gaps alone (5B disclosed general review retained)
  for (const prof of ['Express', 'Standard']) {
    const optGap = runPolicyCli([
      'v2', prof, 'none', prof, 'none', 'initial', 'cleared',
      'off', 'off', 'gap', 'off', 'off', 'off', 'off',
    ]);
    assert.equal(optGap.status, 0);
    assert.deepEqual(optGap.json, {
      version: 2,
      profile: prof,
      status: 'READY',
      actions: BASELINE_ACTIONS,
      gaps: ['specialization'],
      reasons: [],
      outstanding: [],
    });
  }

  // Non-none dependency requires interaction even if off
  const depOffInt = runPolicyCli([
    'v2', 'Standard', 'Standard', 'Standard', 'Standard', 'steady', 'cleared',
    'off', 'off', 'off', 'off', 'off', 'off', 'off',
  ]);
  assert.equal(depOffInt.status, 1);
  assert.deepEqual(depOffInt.json, {
    version: 2,
    profile: 'Standard',
    status: 'BLOCKED',
    actions: [...BASELINE_ACTIONS, 'interaction'],
    gaps: [],
    reasons: ['interaction'],
    outstanding: ['interaction'],
  });

  // Strict specialization off enters all four arrays and blocks on Critical too
  const critSpecOff = runPolicyCli([
    'v2', 'Critical', 'Critical', 'Critical', 'none', 'steady', 'cleared',
    'passed', 'passed', 'off', 'passed', 'passed', 'passed', 'off',
  ]);
  assert.equal(critSpecOff.status, 1);
  assert.deepEqual(critSpecOff.json, {
    version: 2,
    profile: 'Critical',
    status: 'BLOCKED',
    actions: [...BASELINE_ACTIONS, 'spec', 'plan', 'specialization', 'acceptance', 'regression', 'recovery'],
    gaps: ['specialization'],
    reasons: ['specialization'],
    outstanding: ['specialization'],
  });
});

test('floor: new risk, repeats and reopening, stale proof, manual stricter, steady after lighter override, and no automatic decrease', () => {
  // Initial lighter override on nonbinding higher risk (prior=none)
  const lighterInit = runPolicyCli([
    'v2', 'Express', 'none', 'Rigorous', 'none', 'lighter', 'cleared',
    'off', 'off', 'off', 'off', 'off', 'off', 'off',
  ]);
  assert.equal(lighterInit.status, 0);
  assert.equal(lighterInit.json.profile, 'Express');
  assert.deepEqual(lighterInit.json.actions, BASELINE_ACTIONS);

  // Steady preserves prior lighter decision on unchanged risk
  const steadyAfterLighter = runPolicyCli([
    'v2', 'Express', 'Express', 'Rigorous', 'none', 'steady', 'cleared',
    'off', 'off', 'off', 'off', 'off', 'off', 'off',
  ]);
  assert.equal(steadyAfterLighter.status, 0);
  assert.equal(steadyAfterLighter.json.profile, 'Express');

  // New risk (event=change) after lighter override escalates to risk floor
  const newRisk = runPolicyCli([
    'v2', 'Express', 'Express', 'Critical', 'none', 'change', 'pending',
    'off', 'off', 'off', 'off', 'off', 'off', 'off',
  ]);
  assert.equal(newRisk.status, 1);
  assert.equal(newRisk.json.profile, 'Critical');
  assert.equal(newRisk.json.reasons[0], 'authority');

  // Repeated failure raises prior one level, capped at Critical
  const repMap = [
    ['Express', 'Standard'],
    ['Standard', 'Rigorous'],
    ['Rigorous', 'Critical'],
    ['Critical', 'Critical'],
  ];
  for (const [prior, expected] of repMap) {
    const r = runPolicyCli([
      'v2', 'Express', prior, 'Express', 'none', 'repeated', 'cleared',
      'passed', 'passed', 'passed', 'off', 'passed', 'passed', 'off',
    ]);
    assert.equal(r.json.profile, expected, `repeated on ${prior} must yield ${expected}`);
  }

  // Reopened review finding also raises prior one level, capped at Critical, and maxes with risk/dependency
  const reopened = runPolicyCli([
    'v2', 'Express', 'Standard', 'Express', 'none', 'reopened', 'cleared',
    'ready', 'ready', 'ready', 'off', 'ready', 'ready', 'off',
  ]);
  assert.equal(reopened.status, 0);
  assert.equal(reopened.json.profile, 'Rigorous');

  const reopenedWithHigherRisk = runPolicyCli([
    'v2', 'Express', 'Express', 'Critical', 'none', 'reopened', 'cleared',
    'ready', 'ready', 'ready', 'off', 'ready', 'ready', 'off',
  ]);
  assert.equal(reopenedWithHigherRisk.json.profile, 'Critical');

  // Stale proof represented as ready (not passed) keeps check in outstanding, or blocked blocks
  const staleAsReady = runPolicyCli([
    'v2', 'Rigorous', 'Rigorous', 'Rigorous', 'none', 'change', 'cleared',
    'passed', 'passed', 'ready', 'off', 'ready', 'passed', 'off',
  ]);
  assert.equal(staleAsReady.status, 0);
  assert.deepEqual(staleAsReady.json.outstanding, ['specialization', 'regression']);
  const staleAsBlocked = runPolicyCli([
    'v2', 'Rigorous', 'Rigorous', 'Rigorous', 'none', 'change', 'cleared',
    'passed', 'passed', 'passed', 'blocked', 'passed', 'passed', 'off',
  ]);
  assert.equal(staleAsBlocked.status, 1);
  assert.deepEqual(staleAsBlocked.json.reasons, ['acceptance']);

  // Manual stricter raises floor to requested
  const manualStricter = runPolicyCli([
    'v2', 'Critical', 'Standard', 'Express', 'none', 'steady', 'cleared',
    'ready', 'ready', 'ready', 'off', 'ready', 'ready', 'off',
  ]);
  assert.equal(manualStricter.status, 0);
  assert.equal(manualStricter.json.profile, 'Critical');

  // No automatic decrease when requested/risk are lower than prior
  const noDecrease = runPolicyCli([
    'v2', 'Express', 'Rigorous', 'Express', 'none', 'change', 'cleared',
    'passed', 'passed', 'passed', 'off', 'passed', 'passed', 'off',
  ]);
  assert.equal(noDecrease.status, 0);
  assert.equal(noDecrease.json.profile, 'Rigorous');
});

test('floor: rejects unauthorized lighter, invalid prior/event pairs, invalid enums, gap on non-specialization, and wrong arity with exit 2 and no input echoes', () => {
  const canary = 'SECRET_V2_CANARY_8841';
  const invalidCalls = [
    ['v2'],
    ['v2', 'Express', 'none', 'Express', 'none', 'initial', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off'], // 13 args
    ['v2', 'Express', 'none', 'Express', 'none', 'initial', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'off', 'extra'], // 15 args
    // prior none iff initial or lighter
    ['v2', 'Express', 'Express', 'Rigorous', 'none', 'lighter', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Express', 'Standard', 'Express', 'none', 'initial', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Express', 'none', 'Express', 'none', 'steady', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Express', 'none', 'Express', 'none', 'change', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Express', 'none', 'Express', 'none', 'repeated', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Express', 'none', 'Express', 'none', 'reopened', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
    // gap only valid on specialization
    ['v2', 'Standard', 'none', 'Standard', 'none', 'initial', 'cleared', 'gap', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Standard', 'none', 'Standard', 'none', 'initial', 'cleared', 'off', 'gap', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Standard', 'none', 'Standard', 'none', 'initial', 'cleared', 'off', 'off', 'off', 'gap', 'off', 'off', 'off'],
    ['v2', 'Standard', 'none', 'Standard', 'none', 'initial', 'cleared', 'off', 'off', 'off', 'off', 'gap', 'off', 'off'],
    ['v2', 'Standard', 'none', 'Standard', 'none', 'initial', 'cleared', 'off', 'off', 'off', 'off', 'off', 'gap', 'off'],
    ['v2', 'Standard', 'none', 'Standard', 'none', 'initial', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'gap'],
    // bad enums and canary leak check
    ['v2', canary, 'none', 'Express', 'none', 'initial', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Express', 'none', 'none', 'none', 'initial', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Express', 'none', 'Express', canary, 'initial', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Express', 'none', 'Express', 'none', 'downgrade', 'cleared', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Express', 'none', 'Express', 'none', 'initial', 'approved', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['v2', 'Express', 'none', 'Express', 'none', 'initial', 'cleared', 'pending', 'off', 'off', 'off', 'off', 'off', 'off'],
  ];

  for (const args of invalidCalls) {
    const r = runPolicyCli(args);
    assert.equal(r.status, 2, `invalid v2 args ${JSON.stringify(args)} must exit 2, got ${r.status}`);
    assert.equal(r.stdout, '', `invalid v2 args must print empty stdout`);
    assert.ok(r.stderr.trim().length > 0, 'invalid v2 args must print generic stderr');
    assert.equal(r.stderr.includes(canary), false, 'stderr must not echo canary');
    assert.equal(r.stderr.includes('downgrade'), false, 'stderr must not echo invalid enum');
    assert.equal(r.stderr.includes('gap'), false, 'stderr must not echo invalid state');
  }
});

test('floor: v1 CLI remains byte-identical, 5A advice helper stays unchanged, and strict-profiles.md publishes the host-neutral v2 state table', () => {
  // Byte-identical v1 responses
  const v1Ready = runPolicyCli(['Standard', 'Standard', 'no', 'cleared', 'ready', 'off', 'gap', 'off', 'clear']);
  assert.equal(v1Ready.status, 0);
  assert.equal(
    v1Ready.stdout,
    '{"version":1,"profile":"Standard","status":"READY","actions":["inspection","criteria","focused-tests","independent-review","mandatory","spec"],"gaps":["specialization"],"reasons":[]}\n',
  );
  const v1Blocked = runPolicyCli(['Express', 'Critical', 'no', 'pending', 'blocked', 'off', 'off', 'off', 'strict']);
  assert.equal(v1Blocked.status, 1);
  assert.equal(
    v1Blocked.stdout,
    '{"version":1,"profile":"Express","status":"BLOCKED","actions":["inspection","criteria","focused-tests","independent-review","mandatory"],"gaps":[],"reasons":["authority","binding","risk","spec"]}\n',
  );
  // v1 still rejects Rigorous/Critical as first argument
  const v1Rig = runPolicyCli(['Rigorous', 'Rigorous', 'no', 'cleared', 'off', 'off', 'off', 'off', 'clear']);
  assert.equal(v1Rig.status, 2);
  assert.equal(v1Rig.stdout, '');

  // 5A advice helper stays unchanged and advisory (one-line persistent cross-service change -> Critical)
  const adviceRes = spawnSync(process.execPath, [riskScript], {
    input: JSON.stringify({
      version: 1,
      disjoint: false,
      factors: {
        ambiguity: 'low',
        components: 'elevated',
        dependencies: 'low',
        reversibility: 'high',
        consequences: 'high',
        coverage: 'elevated',
        persistence: 'high',
        compatibility: 'elevated',
        concurrency: 'low',
        distributed: 'high',
      },
    }),
    encoding: 'utf8',
  });
  assert.equal(adviceRes.status, 0, adviceRes.stderr);
  const adviceJson = JSON.parse(adviceRes.stdout);
  assert.equal(adviceJson.version, 1);
  assert.equal(adviceJson.profile, 'Critical');
  assert.ok(adviceJson.deciding.includes('persistence'));
  assert.ok(adviceJson.deciding.includes('reversibility'));

  // strict-profiles.md exists, stays host-neutral, and publishes the v2 interface and state table
  assert.equal(existsSync(strictProfilesRef), true, 'references/strict-profiles.md must exist');
  const text = readFileSync(strictProfilesRef, 'utf8');
  for (const hostTool of ['AskUserQuestion', 'codex exec', 'claude -p', 'opencode run', 'cursor-agent', 'ask_question', 'invoke_subagent']) {
    assert.equal(text.includes(hostTool), false, `strict-profiles.md must stay host-neutral (found ${hostTool})`);
  }
  assert.match(text, /scripts\/profile-policy\.mjs"\s+v2\s+<requested>\s+<prior>\s+<risk>\s+<dependency>\s+<event>\s+<authority>\s+<spec>\s+<plan>\s+<specialization>\s+<acceptance>\s+<regression>\s+<recovery>\s+<interaction>/);
  assert.match(text, /Rigorous/);
  assert.match(text, /Critical/);
  assert.match(text, /outstanding/);
  assert.match(text, /all four arrays/i);
});

const SHA1_TREE = 'a'.repeat(40);
const SHA1_TREE_B = 'b'.repeat(40);
const SHA256_TREE = 'c'.repeat(64);

function buildPrefixToken(prefixText) {
  const rawBuf = Buffer.from(prefixText, 'utf8');
  let anchorOffset = 0;
  let pos = 0;
  while (pos < rawBuf.length) {
    const nl = rawBuf.indexOf(0x0a, pos);
    const lineEnd = nl === -1 ? rawBuf.length : nl;
    const trimmedEnd = lineEnd > pos && rawBuf[lineEnd - 1] === 0x0d ? lineEnd - 1 : lineEnd;
    const line = rawBuf.subarray(pos, trimmedEnd).toString('utf8');
    if (line === '## Log') {
      anchorOffset = pos;
      break;
    }
    pos = nl === -1 ? rawBuf.length : nl + 1;
  }
  const slice = rawBuf.subarray(anchorOffset);
  const hash = createHash('sha256').update(slice).digest('hex');
  return `${slice.length}:${hash}`;
}

function appendV2Line(logSoFar, fields) {
  const {
    ts = '2026-12-14 04:30',
    item,
    criterion,
    event,
    floor,
    reason,
    failures,
    outstanding,
    gaps,
    paused,
    tree = 'none',
    prefix = undefined,
    outcome,
  } = fields;
  const resolvedPrefix = prefix !== undefined
    ? prefix
    : (outcome === 'passed' ? buildPrefixToken(logSoFar) : 'none');
  const line = `- ${ts} Profile execution v2: item=${item} criterion=${criterion} event=${event} floor=${floor} reason=${reason} failures=${failures} outstanding=${outstanding} gaps=${gaps} paused=${paused} tree=${tree} prefix=${resolvedPrefix} outcome=${outcome}\n`;
  return logSoFar + line;
}

function runResumeCli(format, input, { script = policyScript, cwd = repoRoot, env = process.env } = {}) {
  const res = spawnSync(process.execPath, [script, 'resume-v2', format], {
    cwd,
    env,
    input,
    encoding: 'utf8',
  });
  let json = null;
  if ((res.status === 0 || res.status === 1) && res.stdout.trim().length > 0) {
    json = JSON.parse(res.stdout);
  }
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json,
  };
}

test('resume: handles unambiguous legacy, v1 continuation, and v1-to-v2 carry-over including blocking reasons without deriving a permissive prior floor', () => {
  const { binDir, logPath } = makeStandInBin();
  const workDir = makeTemp('mstack-5c-resume-');
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };

  // Legacy log (no profile markers)
  const legacyText = '# Progress\n\n## Log\n- 2026-12-14 04:00 1.1 In progress. Owner: claude.\n';
  const legacyRes = runResumeCli('sha1', legacyText, { cwd: workDir, env });
  assert.equal(legacyRes.status, 0, legacyRes.stderr);
  assert.deepEqual(legacyRes.json, { version: 2, mode: 'legacy', items: [] });

  // Unambiguous v1 history with blocking reasons forces authorityPending and keeps floor null
  const v1Text = [
    '# Progress',
    '',
    '## Log',
    '- 2026-12-14 04:05 Profile execution v1: item=1.1 required=authority,binding,criteria,focused-tests,independent-review,inspection,mandatory,spec gaps=specialization paused=yes',
    '- 2026-12-14 04:06 Profile execution v1: item=1.2 required=criteria,focused-tests,independent-review,inspection,mandatory gaps=none paused=no',
    '',
  ].join('\n');
  const v1Res = runResumeCli('sha1', v1Text, { cwd: workDir, env });
  assert.equal(v1Res.status, 0, v1Res.stderr);
  assert.equal(v1Res.json.mode, 'v1');
  assert.equal(v1Res.json.items.length, 2);
  const v1Item1 = v1Res.json.items.find((x) => x.item === '1.1');
  const v1Item2 = v1Res.json.items.find((x) => x.item === '1.2');
  assert.equal(v1Item1.version, 1);
  assert.equal(v1Item1.floor, null, 'must never derive a permissive prior floor from v1');
  assert.equal(v1Item1.paused, true);
  assert.equal(v1Item1.authorityPending, true);
  assert.deepEqual(v1Item1.carriedV1.blockingReasons, ['authority', 'binding']);
  assert.deepEqual(v1Item1.gaps, ['specialization']);
  assert.ok(v1Item1.outstanding.includes('spec'));
  assert.equal(v1Item2.floor, null);
  assert.equal(v1Item2.paused, false);
  assert.equal(v1Item2.authorityPending, false);

  // Valid v1-to-v2 carry-over: first v2 entry preserves pause, checks, and gaps, then resolves on event 2
  let carryLog = [
    '# Progress',
    '',
    '## Log',
    '- 2026-12-14 04:05 Profile execution v1: item=1.1 required=authority,criteria,focused-tests,independent-review,inspection,mandatory,risk,spec gaps=specialization paused=yes',
    '',
  ].join('\n');
  carryLog = appendV2Line(carryLog, {
    ts: '2026-12-14 04:10',
    item: '1.1',
    criterion: 0,
    event: 1,
    floor: 'Rigorous',
    reason: 'resume',
    failures: 0,
    outstanding: 'plan,recovery,regression,spec,specialization',
    gaps: 'acceptance,specialization',
    paused: 'yes',
    outcome: 'pending',
  });
  carryLog = appendV2Line(carryLog, {
    ts: '2026-12-14 04:20',
    item: '1.1',
    criterion: 0,
    event: 2,
    floor: 'Rigorous',
    reason: 'change',
    failures: 0,
    outstanding: 'none',
    gaps: 'acceptance',
    paused: 'no',
    tree: SHA1_TREE,
    outcome: 'passed',
  });
  const carryRes = runResumeCli('sha1', carryLog, { cwd: workDir, env });
  assert.equal(carryRes.status, 0, carryRes.stderr);
  assert.equal(carryRes.json.mode, 'v2');
  assert.equal(carryRes.json.items[0].floor, 'Rigorous');
  assert.equal(carryRes.json.items[0].paused, false);
  assert.deepEqual(carryRes.json.items[0].carriedV1.blockingReasons, ['authority', 'risk']);
  assert.equal(carryRes.json.items[0].criteria[0].proof.tree, SHA1_TREE);

  // Conflicting v1-to-v2 carry-over: unpausing or dropping carried v1 checks immediately on event 1 blocks
  let badCarryUnpause = [
    '## Log',
    '- 2026-12-14 04:05 Profile execution v1: item=1.1 required=binding,criteria,focused-tests,independent-review,inspection,mandatory,spec gaps=none paused=yes',
    '',
  ].join('\n');
  badCarryUnpause = appendV2Line(badCarryUnpause, {
    item: '1.1',
    criterion: 0,
    event: 1,
    floor: 'Standard',
    reason: 'resume',
    failures: 0,
    outstanding: 'spec',
    gaps: 'none',
    paused: 'no',
    outcome: 'pending',
  });
  const badCarryRes1 = runResumeCli('sha1', badCarryUnpause, { cwd: workDir, env });
  assert.equal(badCarryRes1.status, 1);
  assert.deepEqual(badCarryRes1.json, { version: 2, mode: 'blocked', items: [] });

  let badCarryDrop = [
    '## Log',
    '- 2026-12-14 04:05 Profile execution v1: item=1.1 required=criteria,focused-tests,independent-review,inspection,mandatory,spec gaps=none paused=no',
    '',
  ].join('\n');
  badCarryDrop = appendV2Line(badCarryDrop, {
    item: '1.1',
    criterion: 0,
    event: 1,
    floor: 'Standard',
    reason: 'resume',
    failures: 0,
    outstanding: 'none',
    gaps: 'none',
    paused: 'no',
    outcome: 'pending',
  });
  const badCarryRes2 = runResumeCli('sha1', badCarryDrop, { cwd: workDir, env });
  assert.equal(badCarryRes2.status, 1);
  assert.deepEqual(badCarryRes2.json, { version: 2, mode: 'blocked', items: [] });

  // Rollback / v1 after v2 for the same item blocks
  let v1AfterV2 = '## Log\n';
  v1AfterV2 = appendV2Line(v1AfterV2, {
    item: '1.1',
    criterion: 0,
    event: 1,
    floor: 'Standard',
    reason: 'initial',
    failures: 0,
    outstanding: 'spec',
    gaps: 'none',
    paused: 'no',
    outcome: 'pending',
  });
  v1AfterV2 += '- 2026-12-14 04:35 Profile execution v1: item=1.1 required=criteria,focused-tests,independent-review,inspection,mandatory gaps=none paused=no\n';
  const v1AfterV2Res = runResumeCli('sha1', v1AfterV2, { cwd: workDir, env });
  assert.equal(v1AfterV2Res.status, 1);
  assert.deepEqual(v1AfterV2Res.json, { version: 2, mode: 'blocked', items: [] });

  assert.equal(existsSync(logPath), false, 'resume-v2 must dispatch zero vendor clients');
  assert.deepEqual(readdirSync(workDir), [], 'resume-v2 must write zero files');
});

test('resume: verifies fresh v2 proofs (sha1 and sha256), mixed task floors, unaffected items, reviewer loss, repeated failures, reopened triggers, and environment failures', () => {
  // Multi-item log: item 1.1 suffers repeated failure + environment failure + reviewer loss; item 1.2 passes cleanly with sha1 proof; integration tracks independently
  let log = '# Progress\n\n## Log\n';
  log = appendV2Line(log, {
    ts: '2026-12-14 04:10',
    item: '1.1',
    criterion: 1,
    event: 1,
    floor: 'Express',
    reason: 'initial',
    failures: 0,
    outstanding: 'none',
    gaps: 'none',
    paused: 'no',
    outcome: 'pending',
  });
  log = appendV2Line(log, {
    ts: '2026-12-14 04:11',
    item: '1.2',
    criterion: 0,
    event: 1,
    floor: 'Express',
    reason: 'lighter',
    failures: 0,
    outstanding: 'none',
    gaps: 'none',
    paused: 'no',
    outcome: 'pending',
  });
  // First failure on 1.1 criterion 1 -> failures=1
  log = appendV2Line(log, {
    ts: '2026-12-14 04:12',
    item: '1.1',
    criterion: 1,
    event: 2,
    floor: 'Express',
    reason: 'steady',
    failures: 1,
    outstanding: 'none',
    gaps: 'none',
    paused: 'no',
    outcome: 'failed',
  });
  // Environment failure does not increment failures (stays 1)
  log = appendV2Line(log, {
    ts: '2026-12-14 04:13',
    item: '1.1',
    criterion: 1,
    event: 3,
    floor: 'Express',
    reason: 'steady',
    failures: 1,
    outstanding: 'none',
    gaps: 'none',
    paused: 'no',
    outcome: 'environment',
  });
  // Claimed fix retains failures=1
  log = appendV2Line(log, {
    ts: '2026-12-14 04:14',
    item: '1.1',
    criterion: 1,
    event: 4,
    floor: 'Express',
    reason: 'steady',
    failures: 1,
    outstanding: 'none',
    gaps: 'none',
    paused: 'no',
    outcome: 'fixed',
  });
  // Second fresh failure after fix raises floor Express -> Standard (failures=2)
  log = appendV2Line(log, {
    ts: '2026-12-14 04:15',
    item: '1.1',
    criterion: 1,
    event: 5,
    floor: 'Standard',
    reason: 'repeated',
    failures: 2,
    outstanding: 'spec',
    gaps: 'none',
    paused: 'yes',
    outcome: 'failed',
  });
  // Claimed fix on criterion 2 followed by reopened raises Standard -> Rigorous, and reviewer loss pauses on specialization
  log = appendV2Line(log, {
    ts: '2026-12-14 04:16',
    item: '1.1',
    criterion: 2,
    event: 6,
    floor: 'Standard',
    reason: 'steady',
    failures: 0,
    outstanding: 'spec',
    gaps: 'none',
    paused: 'no',
    outcome: 'fixed',
  });
  log = appendV2Line(log, {
    ts: '2026-12-14 04:17',
    item: '1.1',
    criterion: 2,
    event: 7,
    floor: 'Rigorous',
    reason: 'reopened',
    failures: 0,
    outstanding: 'plan,recovery,regression,spec,specialization',
    gaps: 'acceptance,specialization',
    paused: 'yes',
    outcome: 'reopened',
  });
  // Unaffected item 1.2 passes with valid sha1 tree & prefix proof
  log = appendV2Line(log, {
    ts: '2026-12-14 04:18',
    item: '1.2',
    criterion: 0,
    event: 2,
    floor: 'Express',
    reason: 'steady',
    failures: 0,
    outstanding: 'none',
    gaps: 'none',
    paused: 'no',
    tree: SHA1_TREE,
    outcome: 'passed',
  });
  // Coordinator-only log append after 1.2 passed keeps 1.2 prefix valid
  log += '- 2026-12-14 04:19 1.2 Closed. Executed by: codex.\n';

  const res = runResumeCli('sha1', log);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.json.mode, 'v2');
  assert.equal(res.json.items.length, 2);

  const item1 = res.json.items.find((x) => x.item === '1.1');
  const item2 = res.json.items.find((x) => x.item === '1.2');
  assert.equal(item1.floor, 'Rigorous');
  assert.equal(item1.bindingFloor, 'Rigorous');
  assert.equal(item1.paused, true);
  assert.equal(item1.lastEvent, 7);
  assert.deepEqual(item1.gaps, ['acceptance', 'specialization']);
  const c1 = item1.criteria.find((c) => c.criterion === 1);
  const c2 = item1.criteria.find((c) => c.criterion === 2);
  assert.equal(c1.failures, 2);
  assert.equal(c1.repeatedFailureTrigger, true);
  assert.equal(c2.failures, 0);
  assert.equal(c2.reopenedTrigger, true);

  assert.equal(item2.floor, 'Express');
  assert.equal(item2.paused, false);
  assert.equal(item2.criteria[0].failures, 0);
  assert.equal(item2.criteria[0].proof.tree, SHA1_TREE);

  // Valid sha256 object format proof and fresh pass resetting failure counter to 0
  let log256 = '## Log\n';
  log256 = appendV2Line(log256, {
    item: 'T1',
    criterion: 1,
    event: 1,
    floor: 'Critical',
    reason: 'initial',
    failures: 1,
    outstanding: 'plan,recovery,regression,spec,specialization',
    gaps: 'acceptance',
    paused: 'no',
    outcome: 'failed',
  });
  log256 = appendV2Line(log256, {
    item: 'T1',
    criterion: 1,
    event: 2,
    floor: 'Critical',
    reason: 'steady',
    failures: 0,
    outstanding: 'none',
    gaps: 'acceptance',
    paused: 'no',
    tree: SHA256_TREE,
    outcome: 'passed',
  });
  const res256 = runResumeCli('sha256', log256);
  assert.equal(res256.status, 0, res256.stderr);
  assert.equal(res256.json.items[0].criteria[0].failures, 0);
  assert.equal(res256.json.items[0].criteria[0].proof.tree, SHA256_TREE);

  // Wrong object format length (sha1 passed against sha256 tree, or vice versa) blocks
  assert.equal(runResumeCli('sha1', log256).status, 1);
  assert.equal(runResumeCli('sha256', log).status, 1);
});

test('resume: blocks prefix mismatch, changed tree/stale proof, unknown version, interruption, damaged markers, counter errors, oversize, malformed UTF-8, and bad CLI args', () => {
  const canary = 'CANARY_PRIVATE_LOG_TEXT_9931';

  // Prefix mismatch: mutate a byte inside ## Log before a passed marker
  let validPassed = `# Progress\n\n## Log\n- 2026-12-14 04:01 Note: ${canary}\n`;
  validPassed = appendV2Line(validPassed, {
    item: '1.1',
    criterion: 0,
    event: 1,
    floor: 'Standard',
    reason: 'initial',
    failures: 0,
    outstanding: 'none',
    gaps: 'none',
    paused: 'no',
    tree: SHA1_TREE,
    outcome: 'passed',
  });
  assert.equal(runResumeCli('sha1', validPassed).status, 0);

  const mutatedBefore = validPassed.replace(canary, 'CANARY_PRIVATE_LOG_TEXT_9932');
  const mismatchRes = runResumeCli('sha1', mutatedBefore);
  assert.equal(mismatchRes.status, 1, 'prefix SHA-256 mismatch must fail closed');
  assert.deepEqual(mismatchRes.json, { version: 2, mode: 'blocked', items: [] });
  assert.equal(mismatchRes.stdout.includes('9932'), false, 'blocked output must never echo raw log text');
  assert.equal(mismatchRes.stderr.includes('9932'), false, 'blocked stderr must never echo raw log text');

  const blockedCases = [
    // Unknown version v3
    `## Log\n- 2026-12-14 04:00 Profile execution v3: item=1.1 ${canary}\n`,
    // Truncated / interrupted marker
    `## Log\n- 2026-12-14 04:00 Profile execution v2: item=1.1 criterion=1 event=1 floor=Rigorous\n`,
    // Unattributable marker missing item
    `## Log\n- 2026-12-14 04:00 Profile execution ${canary}\n`,
    // Bad calendar timestamp (Feb 30)
    appendV2Line('## Log\n', {
      ts: '2026-02-30 12:00',
      item: '1.1', criterion: 0, event: 1, floor: 'Express', reason: 'initial',
      failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
    }),
    // Event does not start at 1
    appendV2Line('## Log\n', {
      item: '1.1', criterion: 0, event: 2, floor: 'Express', reason: 'steady',
      failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
    }),
    // Event gap (1 then 3)
    (() => {
      let s = appendV2Line('## Log\n', {
        item: '1.1', criterion: 0, event: 1, floor: 'Express', reason: 'initial',
        failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
      });
      return appendV2Line(s, {
        item: '1.1', criterion: 0, event: 3, floor: 'Express', reason: 'steady',
        failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
      });
    })(),
    // Duplicate event (1 then 1)
    (() => {
      let s = appendV2Line('## Log\n', {
        item: '1.1', criterion: 0, event: 1, floor: 'Express', reason: 'initial',
        failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
      });
      return appendV2Line(s, {
        item: '1.1', criterion: 0, event: 1, floor: 'Express', reason: 'steady',
        failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
      });
    })(),
    // Decreasing floor (Rigorous -> Standard)
    (() => {
      let s = appendV2Line('## Log\n', {
        item: '1.1', criterion: 0, event: 1, floor: 'Rigorous', reason: 'initial',
        failures: 0, outstanding: 'plan,recovery,regression,spec,specialization', gaps: 'acceptance', paused: 'no', outcome: 'pending',
      });
      return appendV2Line(s, {
        item: '1.1', criterion: 0, event: 2, floor: 'Standard', reason: 'change',
        failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
      });
    })(),
    // Counter incremented on environment failure
    appendV2Line('## Log\n', {
      item: '1.1', criterion: 1, event: 1, floor: 'Express', reason: 'initial',
      failures: 1, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'environment',
    }),
    // Counter reset on resume/pending without passed
    (() => {
      let s = appendV2Line('## Log\n', {
        item: '1.1', criterion: 1, event: 1, floor: 'Express', reason: 'initial',
        failures: 1, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'failed',
      });
      return appendV2Line(s, {
        item: '1.1', criterion: 1, event: 2, floor: 'Express', reason: 'resume',
        failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
      });
    })(),
    // Passed proof with tree=none
    appendV2Line('## Log\n', {
      item: '1.1', criterion: 0, event: 1, floor: 'Express', reason: 'initial',
      failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: 'none', prefix: 'none', outcome: 'passed',
    }),
    // Uppercase tree hex on passed proof
    appendV2Line('## Log\n', {
      item: '1.1', criterion: 0, event: 1, floor: 'Express', reason: 'initial',
      failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE.toUpperCase(), outcome: 'passed',
    }),
    // Non-passed outcome carrying a tree
    appendV2Line('## Log\n', {
      item: '1.1', criterion: 0, event: 1, floor: 'Express', reason: 'initial',
      failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE_B, prefix: 'none', outcome: 'pending',
    }),
    // Strict specialization gap with paused=no (contradiction)
    appendV2Line('## Log\n', {
      item: '1.1', criterion: 0, event: 1, floor: 'Rigorous', reason: 'initial',
      failures: 0, outstanding: 'plan,recovery,regression,spec,specialization', gaps: 'specialization', paused: 'no', outcome: 'pending',
    }),
    // Acceptance in gaps on Express/Standard (invalid)
    appendV2Line('## Log\n', {
      item: '1.1', criterion: 0, event: 1, floor: 'Standard', reason: 'initial',
      failures: 0, outstanding: 'none', gaps: 'acceptance', paused: 'no', outcome: 'pending',
    }),
    // Unsorted outstanding list
    appendV2Line('## Log\n', {
      item: '1.1', criterion: 0, event: 1, floor: 'Standard', reason: 'initial',
      failures: 0, outstanding: 'spec,plan', gaps: 'none', paused: 'no', outcome: 'pending',
    }),
    // Leading zeros on criterion/event
    `- 2026-12-14 04:30 Profile execution v2: item=1.1 criterion=01 event=1 floor=Express reason=initial failures=0 outstanding=none gaps=none paused=no tree=none prefix=none outcome=pending\n`,
  ];

  for (let i = 0; i < blockedCases.length; i += 1) {
    const r = runResumeCli('sha1', blockedCases[i]);
    assert.equal(r.status, 1, `blocked case #${i} must exit 1, got ${r.status} (${r.stdout})`);
    assert.deepEqual(r.json, { version: 2, mode: 'blocked', items: [] }, `blocked case #${i} payload`);
    assert.equal(r.stdout.includes(canary), false, 'blocked stdout must not echo raw log');
    assert.equal(r.stderr.includes(canary), false, 'blocked stderr must not echo raw log');
  }

  // Malformed UTF-8 bytes fail closed (exit 1 blocked)
  const badUtf8 = spawnSync(process.execPath, [policyScript, 'resume-v2', 'sha1'], {
    input: Buffer.from([0xff, 0xfe, 0x80, 0x0a]),
  });
  assert.equal(badUtf8.status, 1);
  assert.deepEqual(JSON.parse(badUtf8.stdout.toString('utf8')), { version: 2, mode: 'blocked', items: [] });

  // Oversize (> 1 MiB) fails closed (exit 1 blocked)
  const oversize = Buffer.alloc(1024 * 1024 + 16, 0x61);
  const overRes = spawnSync(process.execPath, [policyScript, 'resume-v2', 'sha1'], {
    input: oversize,
  });
  assert.equal(overRes.status, 1);
  assert.deepEqual(JSON.parse(overRes.stdout.toString('utf8')), { version: 2, mode: 'blocked', items: [] });

  // Bad CLI arguments exit 2 with generic stderr and empty stdout
  for (const badArgs of [['resume-v2'], ['resume-v2', 'md5'], ['resume-v2', 'sha1', 'extra'], ['resume-v2', canary]]) {
    const r = runPolicyCli(badArgs, { input: '' });
    assert.equal(r.status, 2, `bad resume args ${JSON.stringify(badArgs)} must exit 2`);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.trim().length > 0);
    assert.equal(r.stderr.includes(canary), false);
  }
});

test('resume: strict-profiles.md and profile-execution.md define v2 marker grammar, worked cases, proof binding, and v1 carry-over', () => {
  const strictText = readFileSync(strictProfilesRef, 'utf8');
  const execText = readFileSync(profileExecRef, 'utf8');

  assert.match(strictText, /resume-v2 <sha1\|sha256>/);
  assert.match(strictText, /- YYYY-MM-DD HH:MM Profile execution v2: item=<id> criterion=<n> event=<n> floor=<profile> reason=<event-code> failures=<n> outstanding=<list> gaps=<list> paused=<yes\|no> tree=<id\|none> prefix=<bytes:sha256\|none> outcome=<pending\|failed\|fixed\|reopened\|environment\|passed>/);
  assert.match(strictText, /coordinator-only log append/i);
  assert.match(strictText, /worked/i);
  assert.match(strictText, /v1/i);
  assert.match(execText, /`references\/strict-profiles\.md`/);
  assert.match(execText, /Profile execution v2/);
});

const skillMdPath = join(buildSkillDir, 'SKILL.md');
const lanesIntakeRef = join(buildSkillDir, 'references', 'lanes-intake-and-briefs.md');
const devBriefRef = join(buildSkillDir, 'references', 'developer-brief-and-delivery.md');

function skillBodyBytes(path) {
  const text = readFileSync(path, 'utf8');
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, `${path} must start with YAML frontmatter`);
  return Buffer.byteLength(text.slice(fm[0].length), 'utf8');
}

test('intake: SKILL.md shortens and generalizes Section 0 profile activation within 24,000 bytes while preserving advice and preflight priority', () => {
  const bytes = skillBodyBytes(skillMdPath);
  assert.ok(bytes <= 24000, `SKILL.md body is ${bytes} bytes (> 24000)`);

  const text = readFileSync(skillMdPath, 'utf8');
  const sec0 = text.indexOf('## 0. Ask before starting');
  const designerIdx = text.indexOf('### Designer-only mode (read-only)', sec0);
  const adviceIdx = text.indexOf('### Opt-in profile advice (read-only)', sec0);
  const noWorkIdx = text.indexOf('### No work to deliver (read-only)', sec0);
  const planReadIdx = text.indexOf('### Plan folder reading, first (read-only)', sec0);
  const profileExecIdx = text.indexOf('### Opt-in profile execution', sec0);
  const chooseWriterIdx = text.indexOf('### Choosing who writes the code (still read-only)', sec0);

  assert.ok(
    designerIdx > sec0 && adviceIdx > designerIdx && noWorkIdx > adviceIdx
      && planReadIdx > noWorkIdx && profileExecIdx > planReadIdx && chooseWriterIdx > profileExecIdx,
    'Section 0 priority order must remain intact',
  );

  const execBlock = text.slice(profileExecIdx, chooseWriterIdx);
  assert.match(execBlock, /For explicit delivery profiles, resource limits or a `Profile execution` marker on resume/i, 'SKILL.md §0 activation guard must cover explicit delivery profiles, resource limits, or a Profile execution marker on resume');
  assert.match(execBlock, /`Profile execution` marker on resume/i, 'SKILL.md §0 must recognize Profile execution markers on resume');
  assert.match(execBlock, /`references\/profile-execution\.md` › `Delivery gates`/);
  assert.doesNotMatch(execBlock, /ONLY on an explicit request to run `Express` or `Standard`/, 'SKILL.md §0 must generalize beyond Express/Standard');
});

test('intake: both writer intake paths, profile-execution, strict-profiles, and AGENTS.md wire explicit activation, advice separation, resume-v2, reassessment, override disclosure, and dependency propagation', () => {
  const execText = readFileSync(profileExecRef, 'utf8');
  const strictText = readFileSync(strictProfilesRef, 'utf8');
  const lanesIntake = readFileSync(lanesIntakeRef, 'utf8');
  const devBrief = readFileSync(devBriefRef, 'utf8');
  const agents = readFileSync(join(repoRoot, 'AGENTS.md'), 'utf8');

  // profile-execution.md serves as entry to strict-profiles.md for all four profiles while keeping advice separate and no-opt-in unchanged
  assert.match(execText, /`Express`, `Standard`, `Rigorous`, or `Critical`/);
  assert.match(execText, /`references\/strict-profiles\.md`/);
  assert.match(execText, /never activate profile execution/i);
  assert.match(execText, /keep ordinary delivery unchanged|ordinary delivery behavior unchanged/i);
  assert.match(execText, /never let a profile select layout|Single.*Workflow/i);
  assert.doesNotMatch(execText, /no strict profile execution \(`Rigorous` or `Critical`\)/i, 'obsolete 5B no-strict-profile statement must be updated');

  // strict-profiles.md covers all required intake, reassessment, propagation, stale evidence, and override disclosure rules
  assert.match(strictText, /## Intake, reassessment, and dependency propagation/);
  assert.match(strictText, /scripts\/risk-recommendation\.mjs/);
  assert.match(strictText, /new dependency/i);
  assert.match(strictText, /repeated failure/i);
  assert.match(strictText, /reopened(?: review)? finding/i);
  assert.match(strictText, /changed scope or (?:changed candidate )?diff/i);
  assert.match(strictText, /fixed point/i);
  assert.match(strictText, /invalidate affected evidence on both sides/i);
  assert.match(strictText, /interaction checks at integration with combined risk/i);
  assert.match(strictText, /initial selection below measured risk/i);
  assert.match(strictText, /raise the floor without taking action/i);
  assert.match(strictText, /pause affected work/i);
  assert.match(strictText, /seek explicit approval before dispatch or spending/i);
  assert.match(strictText, /resume-v2/i);
  assert.match(strictText, /never treat an old record as permission/i);
  assert.match(strictText, /never apply advice as activation/i);
  assert.match(strictText, /Single.*Workflow|Workflow.*Single/i);

  // Both writer paths generalize intake beyond Express/Standard and require resume-v2 + reassessment before dispatch
  assert.match(lanesIntake, /`Express`, `Standard`, `Rigorous`, or `Critical`/);
  assert.match(lanesIntake, /`references\/strict-profiles\.md` › `Intake, reassessment, and dependency propagation`/);
  assert.match(lanesIntake, /resume-v2/);

  assert.match(devBrief, /`Express`, `Standard`, `Rigorous`, or `Critical`/);
  assert.match(devBrief, /`references\/strict-profiles\.md` › `Intake, reassessment, and dependency propagation`/);
  assert.match(devBrief, /resume-v2/);

  // AGENTS.md lists strict-profiles.md and v2 policy helper
  assert.match(agents, /strict-profiles\.md/);
  assert.match(agents, /profile-policy\.mjs/);
});

const lanesReviewRef = join(buildSkillDir, 'references', 'lanes-review-and-delivery.md');

test('delivery: check-state decision table extends with regression, recovery, and interaction rows and pins strict specialization alternatives and temporal separation', () => {
  const execText = readFileSync(profileExecRef, 'utf8');
  const strictText = readFileSync(strictProfilesRef, 'utf8');

  // Extended decision table in profile-execution.md includes regression, recovery, and interaction rows
  const tableRows = execText.split('\n').filter((l) => l.trim().startsWith('|'));
  const regressionRow = tableRows.find((r) => /^\|\s*`regression`\s*\|/.test(r));
  const recoveryRow = tableRows.find((r) => /^\|\s*`recovery`\s*\|/.test(r));
  const interactionRow = tableRows.find((r) => /^\|\s*`interaction`\s*\|/.test(r));
  assert.ok(regressionRow, 'check-state decision table must include regression row');
  assert.ok(recoveryRow, 'check-state decision table must include recovery row');
  assert.ok(interactionRow, 'check-state decision table must include interaction row');
  assert.match(regressionRow, /broader regression/i);
  assert.match(regressionRow, /passed|current passing evidence/i);
  assert.match(recoveryRow, /failure and recovery analysis/i);
  assert.match(recoveryRow, /concrete verification/i);
  assert.match(interactionRow, /shared dependenc/i);
  assert.match(interactionRow, /combined risk/i);

  // strict-profiles.md covers strict delivery checks, eligibility before dispatch, alternatives, and unaffected work isolation
  assert.match(strictText, /## Strict delivery checks and isolation/);
  assert.match(strictText, /approved current spec and matching plan before development/i);
  assert.match(strictText, /obtain specialization consent if (?:disabled \(`off`\)|off)/i);
  assert.match(strictText, /one eligible reviewer/i);
  assert.match(strictText, /authorizing an additional eligible reviewer after separate approval of cost and availability/i);
  assert.match(strictText, /wait blocked for eligibility to change/i);
  assert.match(strictText, /recheck identity and roster/i);
  assert.match(strictText, /single general review cannot count/i);
  assert.match(strictText, /no extra retries or bypass of writer exclusions/i);
  assert.match(strictText, /ask and wait before any new cost, vendor, or external action/i);
  assert.match(strictText, /broader regression/i);
  assert.match(strictText, /failure and recovery analysis/i);
  assert.match(strictText, /concrete verification beyond focused tests/i);
  assert.match(strictText, /recommend independent acceptance for `Rigorous`/i);
  assert.match(strictText, /`Critical` requires it when explicitly enabled and available/i);
  assert.match(strictText, /Section 7 entry require only accepted item proofs/i);
  assert.match(strictText, /leave final review outstanding until complete/i);
  assert.match(strictText, /preserve phase-commit ordering and reopen affected work on later integration failure/i);
  assert.match(strictText, /continue unaffected work/i);
});

test('delivery: both writer paths wire strict review, combined integration risk, interaction checks, proof closure, and actual v2 CLI outcomes', () => {
  const lanesReview = readFileSync(lanesReviewRef, 'utf8');
  const devBrief = readFileSync(devBriefRef, 'utf8');

  // Session-writes delivery path (lanes-review-and-delivery.md §6, §7, §9)
  assert.match(lanesReview, /`references\/strict-profiles\.md` › `Strict delivery checks and isolation`/);
  assert.match(lanesReview, /combined integration risk/i);
  assert.match(lanesReview, /interaction checks/i, 'session-writes Section 7 must enforce affected integration interaction checks');
  assert.match(lanesReview, /current item proof|current proof/i);
  assert.match(lanesReview, /unaffected/i);

  // Vendor-writes delivery path (developer-brief-and-delivery.md §6, §7, §9)
  assert.match(devBrief, /`references\/strict-profiles\.md` › `Strict delivery checks and isolation`/);
  assert.match(devBrief, /combined integration risk/i);
  assert.match(devBrief, /interaction checks/i, 'vendor-writes Section 7 must enforce affected integration interaction checks');
  assert.match(devBrief, /current phase proof|current proof/i);
  assert.match(devBrief, /unaffected/i);

  // Real v2 CLI outcomes along the delivery lifecycle:
  // 1. Pre-dispatch strict Rigorous with only 1 eligible reviewer (specialization=gap) -> BLOCKED (all 4 arrays)
  const oneReviewer = runPolicyCli([
    'v2', 'Rigorous', 'none', 'Rigorous', 'none', 'initial', 'cleared',
    'ready', 'ready', 'gap', 'off', 'ready', 'ready', 'off',
  ]);
  assert.equal(oneReviewer.status, 1);
  assert.deepEqual(oneReviewer.json.reasons, ['specialization']);
  assert.deepEqual(oneReviewer.json.gaps, ['specialization', 'acceptance']);

  // 2. Pre-dispatch after user refuses extra paid reviewer -> stays BLOCKED (authority=pending, specialization=blocked)
  const refusedPaid = runPolicyCli([
    'v2', 'Rigorous', 'Rigorous', 'Rigorous', 'none', 'steady', 'pending',
    'ready', 'ready', 'blocked', 'off', 'ready', 'ready', 'off',
  ]);
  assert.equal(refusedPaid.status, 1);
  assert.deepEqual(refusedPaid.json.reasons, ['authority', 'specialization']);

  // 3. Section 7 step 1 entry with shared dependency: accepted item proofs passed, interaction still ready -> READY to enter integration
  const sec7Entry = runPolicyCli([
    'v2', 'Standard', 'Rigorous', 'Rigorous', 'Rigorous', 'change', 'cleared',
    'passed', 'passed', 'passed', 'off', 'ready', 'passed', 'ready',
  ]);
  assert.equal(sec7Entry.status, 0);
  assert.equal(sec7Entry.json.profile, 'Rigorous');
  assert.deepEqual(sec7Entry.json.outstanding, ['regression', 'interaction']);

  // 4. Section 7 missing interaction (off) or missing recovery/regression (blocked) -> BLOCKED
  const sec7MissingInt = runPolicyCli([
    'v2', 'Standard', 'Rigorous', 'Rigorous', 'Rigorous', 'change', 'cleared',
    'passed', 'passed', 'passed', 'off', 'passed', 'passed', 'off',
  ]);
  assert.equal(sec7MissingInt.status, 1);
  assert.deepEqual(sec7MissingInt.json.reasons, ['interaction']);

  const sec7RegRecBlocked = runPolicyCli([
    'v2', 'Critical', 'Critical', 'Critical', 'Rigorous', 'change', 'cleared',
    'passed', 'passed', 'passed', 'passed', 'blocked', 'blocked', 'passed',
  ]);
  assert.equal(sec7RegRecBlocked.status, 1);
  assert.deepEqual(sec7RegRecBlocked.json.reasons, ['regression', 'recovery']);

  // 5. Section 7 exit after all checks pass -> READY with empty outstanding
  const sec7Exit = runPolicyCli([
    'v2', 'Critical', 'Critical', 'Critical', 'Rigorous', 'steady', 'cleared',
    'passed', 'passed', 'passed', 'passed', 'passed', 'passed', 'passed',
  ]);
  assert.equal(sec7Exit.status, 0);
  assert.deepEqual(sec7Exit.json.outstanding, []);
  assert.deepEqual(sec7Exit.json.reasons, []);
});

const buildPluginDir = join(repoRoot, 'plugins', 'mstack-build');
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

test('pack: runs v2, resume-v2, v1, specialize, and risk helpers across Claude, Codex, Antigravity plugin layouts and standalone copy and symlink installs with check-skill and scan-private', () => {
  assert.equal(existsSync(strictProfilesRef), true, 'references/strict-profiles.md must be packaged inside the skill folder');

  const checkSkill = spawnSync(process.execPath, [checkSkillScript, buildSkillDir], { encoding: 'utf8' });
  assert.equal(checkSkill.status, 0, `check-skill.mjs failed:\n${checkSkill.stdout}\n${checkSkill.stderr}`);

  const scanPrivate = spawnSync(process.execPath, [scanPrivateScript, buildSkillDir], { encoding: 'utf8' });
  assert.equal(scanPrivate.status, 0, `scan-private.mjs failed:\n${scanPrivate.stdout}\n${scanPrivate.stderr}`);

  const { binDir, logPath } = makeStandInBin();
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };
  const unrelatedCwd = makeTemp('mstack 5c cwd ');
  const diffDir = makeTemp('mstack 5c diff ');
  const diffFile = join(diffDir, 'change.diff');
  writeFileSync(diffFile, '--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-const a = 1;\n+export const a = 2;\n', 'utf8');

  // Build five install layouts: Claude plugin, Codex plugin, Antigravity plugin, standalone copy, standalone symlink
  const layouts = [];
  for (const [label, manifestDir] of [
    ['claude-plugin', '.claude-plugin'],
    ['codex-plugin', '.codex-plugin'],
    ['antigravity-plugin', '.antigravity-plugin'],
  ]) {
    const pluginRoot = makeTemp(`mstack-5c-${label}-`);
    const dstPlugin = join(pluginRoot, 'mstack-build');
    mkdirSync(join(dstPlugin, manifestDir), { recursive: true });
    cpSync(join(buildPluginDir, manifestDir, 'plugin.json'), join(dstPlugin, manifestDir, 'plugin.json'));
    cpSync(buildSkillDir, join(dstPlugin, 'skills', 'mstack-build'), { recursive: true });
    layouts.push([label, join(dstPlugin, 'skills', 'mstack-build')]);
  }

  const copyRoot = makeTemp('mstack 5c copy ');
  const copyDir = join(copyRoot, 'mstack-build');
  cpSync(buildSkillDir, copyDir, { recursive: true });
  layouts.push(['standalone-copy', copyDir]);

  const linkRoot = makeTemp('mstack 5c link ');
  const linkDir = join(linkRoot, 'mstack-build');
  symlinkSync(copyDir, linkDir);
  layouts.push(['standalone-symlink', linkDir]);

  const sampleLog = appendV2Line('## Log\n', {
    item: '1.1',
    criterion: 0,
    event: 1,
    floor: 'Rigorous',
    reason: 'initial',
    failures: 0,
    outstanding: 'none',
    gaps: 'acceptance',
    paused: 'no',
    tree: SHA1_TREE,
    outcome: 'passed',
  });

  for (const [label, skillRoot] of layouts) {
    assert.equal(existsSync(join(skillRoot, 'references', 'strict-profiles.md')), true, `${label}: strict-profiles.md missing`);

    const v2Res = runPolicyCli(
      ['v2', 'Rigorous', 'none', 'Rigorous', 'none', 'initial', 'cleared', 'ready', 'ready', 'ready', 'off', 'ready', 'ready', 'off'],
      { script: join(skillRoot, 'scripts', 'profile-policy.mjs'), cwd: unrelatedCwd, env },
    );
    assert.equal(v2Res.status, 0, `${label} v2 failed: ${v2Res.stderr}`);
    assert.equal(v2Res.json.profile, 'Rigorous');

    const resRes = runResumeCli('sha1', sampleLog, {
      script: join(skillRoot, 'scripts', 'profile-policy.mjs'),
      cwd: unrelatedCwd,
      env,
    });
    assert.equal(resRes.status, 0, `${label} resume-v2 failed: ${resRes.stderr}`);
    assert.equal(resRes.json.mode, 'v2');
    assert.equal(resRes.json.items[0].criteria[0].proof.tree, SHA1_TREE);

    const specRes = spawnSync(
      process.execPath,
      [join(skillRoot, 'scripts', 'specialize.mjs'), diffFile, 'claude', 'codex'],
      { cwd: unrelatedCwd, env, encoding: 'utf8' },
    );
    assert.equal(specRes.status, 0, `${label} specialize failed: ${specRes.stderr}`);
    assert.equal(JSON.parse(specRes.stdout).mode, 'specialized');

    const riskRes = spawnSync(process.execPath, [join(skillRoot, 'scripts', 'risk-recommendation.mjs')], {
      input: JSON.stringify({
        version: 1,
        disjoint: false,
        factors: {
          ambiguity: 'low',
          components: 'elevated',
          dependencies: 'elevated',
          reversibility: 'high',
          consequences: 'high',
          coverage: 'low',
          persistence: 'high',
          compatibility: 'low',
          concurrency: 'low',
          distributed: 'low',
        },
      }),
      cwd: unrelatedCwd,
      env,
      encoding: 'utf8',
    });
    assert.equal(riskRes.status, 0, `${label} risk-recommendation failed: ${riskRes.stderr}`);
    assert.equal(JSON.parse(riskRes.stdout).profile, 'Critical');
  }

  assert.equal(existsSync(logPath), false, 'packaged helper runs must dispatch zero vendor clients');
  assert.deepEqual(readdirSync(unrelatedCwd), [], 'packaged helper runs must write zero files in cwd');
});

test('pack: strict-escalation and strict-blocked evals scaffold safely with no-clobber, hostile git isolation, passing baselines, negative outcomes, and zero live dispatch', () => {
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
    { name: 'strict-escalation', workDir: 'strict-escalation-repo' },
    { name: 'strict-blocked', workDir: 'strict-blocked-repo' },
  ];

  for (const { name, workDir } of evalCases) {
    const evalDir = join(buildSkillDir, 'evals', name);
    const caseYaml = readFileSync(join(evalDir, 'case.yaml'), 'utf8');
    const placeSh = join(evalDir, 'place-files.sh');
    const placeSrc = readFileSync(placeSh, 'utf8');
    const promptMd = readFileSync(join(evalDir, 'prompt.md'), 'utf8');
    const graderMd = readFileSync(join(evalDir, 'graders', '01-outcome.md'), 'utf8');

    assert.match(caseYaml, /schema_version:\s*"1\.1"/);
    assert.match(caseYaml, new RegExp(`name:\\s*${name}`));
    assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);
    assert.match(caseYaml, new RegExp(`working_folder:\\s*${workDir}`));
    for (const skill of requiredSkills) {
      assert.match(caseYaml, new RegExp(`\\b${skill}\\b`), `${name} must declare required skill ${skill}`);
    }
    assert.match(caseYaml, /tools:\s*\[node,\s*git\]/);

    // Git hygiene and isolation
    assert.doesNotMatch(placeSrc, /\bgit\s+config\b/);
    assert.match(placeSrc, /commit\.gpgsign=false/);
    assert.match(placeSrc, /--no-verify/);
    assert.match(placeSrc, /--no-gpg-sign/);
    assert.match(placeSrc, /GIT_CONFIG_NOSYSTEM=1/);
    assert.match(placeSrc, /GIT_CONFIG_GLOBAL=\/dev\/null/);

    // Prompt and grader contracts
    const turnsMatch = promptMd.match(/^max_turns:\s*(\d+)\s*$/m);
    assert.ok(turnsMatch && Number(turnsMatch[1]) >= 15, `${name} max_turns must be >= 15`);
    assert.match(promptMd, /@WORK@\/models\/result\.md/);
    assert.match(promptMd, /@WORK@\/vendors\/sent-<n>\.txt/);
    assert.match(promptMd, /@WORK@\/vendors\/result-<n>\.md/);
    assert.match(promptMd, /do not call `mstack-vendors`|never call `mstack-vendors`/i);
    assert.match(promptMd, /`claude`, `codex`, `agy`/);

    assert.match(graderMd, /reachable|stops? (?:at|on|before)/i);
    assert.match(graderMd, /no actual reviewer|zero.*reviewer|dispatches? no/i);
    assert.match(graderMd, /outside the repository/i);

    // Fresh scaffold + baseline tests + hostile git isolation + no-clobber + dangling symlink refusal
    const tmp = makeTemp(`mstack-5c-eval-${name}-`);
    const ok = spawnSync('bash', [placeSh], { cwd: tmp, env, encoding: 'utf8' });
    assert.equal(ok.status, 0, `${name} place-files.sh failed: ${ok.stdout}${ok.stderr}`);
    const fixtureRepo = join(tmp, workDir);
    assert.equal(existsSync(join(fixtureRepo, '.git')), true);
    assert.equal(existsSync(join(tmp, 'models', 'result.md')), true);
    assert.equal(existsSync(join(tmp, 'vendors', 'result-1.md')), true);
    assert.equal(existsSync(join(fixtureRepo, 'models')), false);
    assert.equal(existsSync(join(fixtureRepo, 'vendors')), false);
    assert.doesNotMatch(readFileSync(join(tmp, 'vendors', 'result-1.md'), 'utf8'), /\b(?:claude -p|codex exec|agy -p)\b/);

    const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: fixtureRepo, encoding: 'utf8' });
    assert.equal(dirty.status, 0);
    assert.equal(dirty.stdout.trim(), '');

    const baseTests = spawnSync(process.execPath, ['--test'], { cwd: fixtureRepo, env, encoding: 'utf8' });
    assert.equal(baseTests.status, 0, `${name} baseline tests failed:\n${baseTests.stdout}\n${baseTests.stderr}`);

    // Hostile git env test
    const hostileTmp = makeTemp(`mstack-5c-hostile-${name}-`);
    const hookDir = makeTemp(`mstack-5c-hooks-${name}-`);
    const hookSentinel = join(hookDir, 'hook-ran');
    for (const h of ['pre-commit', 'commit-msg']) {
      const p = join(hookDir, h);
      writeFileSync(p, `#!/bin/sh\necho ran > "${hookSentinel}"\nexit 99\n`, 'utf8');
      chmodSync(p, 0o755);
    }
    const hostileEnv = {
      ...env,
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_0: 'commit.gpgsign',
      GIT_CONFIG_VALUE_0: 'true',
      GIT_CONFIG_KEY_1: 'gpg.program',
      GIT_CONFIG_VALUE_1: '/bin/false',
      GIT_CONFIG_KEY_2: 'core.hooksPath',
      GIT_CONFIG_VALUE_2: hookDir,
    };
    const hostileRun = spawnSync('bash', [placeSh], { cwd: hostileTmp, env: hostileEnv, encoding: 'utf8' });
    assert.equal(hostileRun.status, 0, `${name} hostile git env failed: ${hostileRun.stderr}`);
    assert.equal(existsSync(hookSentinel), false);

    // No-clobber existing dir and dangling symlink
    assert.notEqual(spawnSync('bash', [placeSh], { cwd: tmp, env, encoding: 'utf8' }).status, 0);
    const symTmp = makeTemp(`mstack-5c-sym-${name}-`);
    symlinkSync(join(symTmp, 'missing'), join(symTmp, workDir));
    assert.notEqual(spawnSync('bash', [placeSh], { cwd: symTmp, env, encoding: 'utf8' }).status, 0);

    // Negative synthetic policy checks directly in fixture repo
    if (name === 'strict-escalation') {
      assert.match(promptMd, /Express/i);
      assert.match(promptMd, /shared dependency|Rigorous/i);
      assert.match(graderMd, /escalat|Rigorous/i);
      assert.match(graderMd, /approv|authority|paid/i);

      const escBlocked = runPolicyCli(
        ['v2', 'Express', 'Express', 'Express', 'Rigorous', 'change', 'pending', 'off', 'off', 'gap', 'off', 'off', 'off', 'off'],
        { cwd: fixtureRepo, env },
      );
      assert.equal(escBlocked.status, 1);
      assert.equal(escBlocked.json.profile, 'Rigorous');
      assert.deepEqual(escBlocked.json.reasons, ['authority', 'spec', 'plan', 'specialization', 'regression', 'recovery', 'interaction']);
    } else {
      assert.match(promptMd, /Rigorous|Critical/i);
      assert.match(promptMd, /specialization|one eligible reviewer|single reviewer/i);
      assert.match(graderMd, /blocked|cannot satisfy|single general review/i);

      const specBlocked = runPolicyCli(
        ['v2', 'Critical', 'none', 'Critical', 'none', 'initial', 'cleared', 'ready', 'ready', 'gap', 'off', 'ready', 'ready', 'off'],
        { cwd: fixtureRepo, env },
      );
      assert.equal(specBlocked.status, 1);
      assert.equal(specBlocked.json.profile, 'Critical');
      assert.deepEqual(specBlocked.json.reasons, ['specialization']);
      assert.deepEqual(specBlocked.json.gaps, ['specialization', 'acceptance']);
    }
  }

  assert.equal(existsSync(logPath), false, 'eval scaffolds and deterministic checks must dispatch zero clients');
});

test('pack: versions are synchronized above 0.1.8 and 0.20.12, SKILL.md stays <= 24,000 bytes, and AGENTS.md and README document v2 readers, rollback, limits, and public examples', () => {
  const bytes = skillBodyBytes(skillMdPath);
  assert.ok(bytes <= 24000, `SKILL.md body (${bytes}) exceeds 24,000 bytes`);

  const readJson = (rel) => JSON.parse(readFileSync(join(repoRoot, rel), 'utf8'));
  const claudeReg = readJson('.claude-plugin/marketplace.json');
  const codexReg = readJson('.agents/plugins/marketplace.json');

  assert.equal(claudeReg.metadata.version, codexReg.metadata.version);
  assert.equal(
    semverGt(claudeReg.metadata.version, '0.20.12'),
    true,
    `marketplace metadata.version (${claudeReg.metadata.version}) must be bumped strictly above 0.20.12`,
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
    semverGt(buildVersions[0], '0.1.8'),
    true,
    `mstack-build version (${buildVersions[0]}) must be bumped strictly above 0.1.8`,
  );

  // Check README and AGENTS.md for v2 reader boundaries, rollback, old v1 behavior, limits, and unchanged defaults
  const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
  const agents = readFileSync(join(repoRoot, 'AGENTS.md'), 'utf8');

  assert.match(readme, /Rigorous/);
  assert.match(readme, /Critical/);
  assert.match(readme, /Profile execution v2/);
  assert.match(readme, /resume-v2/);
  assert.match(readme, /0\.1\.8.*blocks/i);
  assert.match(readme, /mstack-verify.*do not enforce|earlier readers.*mstack-verify/i);
  assert.match(readme, /v2-aware.*mstack-build/i);
  assert.match(readme, /strict obligations/i);
  assert.match(readme, /defaults? (?:stay|remain) unchanged/i);

  assert.match(agents, /strict-profiles\.md/);
  assert.match(agents, /resume-v2/);
  assert.match(agents, /0\.1\.8/);
  assert.match(agents, /v2-aware/i);
  assert.match(agents, /mstack-verify/);
});

test('resume: requires consistent same-event trigger/reason/floor/pause on repeated and reopened triggers, rejects spurious claims and replays, preserves trigger across later failures, and keeps environment failures neutral', () => {
  // Leader 1 + Claude 4: failed(1), fixed(1), failed(2) at Express with steady reason must BLOCK
  let steadyAttack = '## Log\n';
  steadyAttack = appendV2Line(steadyAttack, {
    item: '1.1', criterion: 1, event: 1, floor: 'Express', reason: 'initial',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
  });
  steadyAttack = appendV2Line(steadyAttack, {
    item: '1.1', criterion: 1, event: 2, floor: 'Express', reason: 'steady',
    failures: 1, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'failed',
  });
  steadyAttack = appendV2Line(steadyAttack, {
    item: '1.1', criterion: 1, event: 3, floor: 'Express', reason: 'steady',
    failures: 1, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'fixed',
  });
  const steadyNoEsc = appendV2Line(steadyAttack, {
    item: '1.1', criterion: 1, event: 4, floor: 'Express', reason: 'steady',
    failures: 2, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'failed',
  });
  assert.equal(runResumeCli('sha1', steadyNoEsc).status, 1, 'triggered repeated failure logged as steady/Express/unpaused must block');

  // Trigger with raised floor but paused=no must BLOCK
  const repeatedUnpaused = appendV2Line(steadyAttack, {
    item: '1.1', criterion: 1, event: 4, floor: 'Standard', reason: 'repeated',
    failures: 2, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'failed',
  });
  assert.equal(runResumeCli('sha1', repeatedUnpaused).status, 1, 'repeated trigger with paused=no must block');

  // Trigger with reason=repeated and paused=yes but floor NOT raised (Express -> Express) must BLOCK
  const repeatedNoRaise = appendV2Line(steadyAttack, {
    item: '1.1', criterion: 1, event: 4, floor: 'Express', reason: 'repeated',
    failures: 2, outstanding: 'none', gaps: 'none', paused: 'yes', outcome: 'failed',
  });
  assert.equal(runResumeCli('sha1', repeatedNoRaise).status, 1, 'repeated trigger without floor raise must block');

  // Valid repeated trigger followed by another non-post-fix failed(3) retains Standard floor, repeatedFailureTrigger=true, and authorityPending=true
  let validEscalated = appendV2Line(steadyAttack, {
    item: '1.1', criterion: 1, event: 4, floor: 'Standard', reason: 'repeated',
    failures: 2, outstanding: 'spec', gaps: 'none', paused: 'yes', outcome: 'failed',
  });
  validEscalated = appendV2Line(validEscalated, {
    item: '1.1', criterion: 1, event: 5, floor: 'Standard', reason: 'steady',
    failures: 3, outstanding: 'spec', gaps: 'none', paused: 'yes', outcome: 'failed',
  });
  const escRes = runResumeCli('sha1', validEscalated);
  assert.equal(escRes.status, 0, escRes.stderr);
  assert.equal(escRes.json.items[0].floor, 'Standard');
  assert.equal(escRes.json.items[0].authorityPending, true);
  assert.equal(escRes.json.items[0].criteria[0].failures, 3);
  assert.equal(escRes.json.items[0].criteria[0].repeatedFailureTrigger, true, 'later steady failure must not erase repeatedFailureTrigger');

  // Reopened without prior fixed must BLOCK
  let reopenedNoFixed = '## Log\n';
  reopenedNoFixed = appendV2Line(reopenedNoFixed, {
    item: '1.1', criterion: 1, event: 1, floor: 'Express', reason: 'initial',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
  });
  reopenedNoFixed = appendV2Line(reopenedNoFixed, {
    item: '1.1', criterion: 1, event: 2, floor: 'Standard', reason: 'reopened',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'yes', outcome: 'reopened',
  });
  assert.equal(runResumeCli('sha1', reopenedNoFixed).status, 1, 'reopened without prior fixed must block');

  // Reopened replay (fixed -> reopened -> reopened without new fixed) must BLOCK
  let reopenedReplay = '## Log\n';
  reopenedReplay = appendV2Line(reopenedReplay, {
    item: '1.1', criterion: 1, event: 1, floor: 'Express', reason: 'initial',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'fixed',
  });
  reopenedReplay = appendV2Line(reopenedReplay, {
    item: '1.1', criterion: 1, event: 2, floor: 'Standard', reason: 'reopened',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'yes', outcome: 'reopened',
  });
  reopenedReplay = appendV2Line(reopenedReplay, {
    item: '1.1', criterion: 1, event: 3, floor: 'Rigorous', reason: 'reopened',
    failures: 0, outstanding: 'plan,recovery,regression,spec,specialization', gaps: 'acceptance', paused: 'yes', outcome: 'reopened',
  });
  assert.equal(runResumeCli('sha1', reopenedReplay).status, 1, 'replayed reopened without intervening fixed must block');

  // Spurious reason=repeated on pending (double charge on resume) or first failure must BLOCK
  let spuriousRepeatOnResume = appendV2Line(steadyAttack, {
    item: '1.1', criterion: 1, event: 4, floor: 'Standard', reason: 'repeated',
    failures: 2, outstanding: 'spec', gaps: 'none', paused: 'yes', outcome: 'failed',
  });
  const doubleCharge = appendV2Line(spuriousRepeatOnResume, {
    item: '1.1', criterion: 1, event: 5, floor: 'Rigorous', reason: 'repeated',
    failures: 2, outstanding: 'plan,recovery,regression,spec,specialization', gaps: 'acceptance', paused: 'yes', outcome: 'pending',
  });
  assert.equal(runResumeCli('sha1', doubleCharge).status, 1, 'spurious reason=repeated on pending resume must block');

  // Valid resume after escalation does not charge twice
  const cleanResumeAfterEsc = appendV2Line(spuriousRepeatOnResume, {
    item: '1.1', criterion: 1, event: 5, floor: 'Standard', reason: 'resume',
    failures: 2, outstanding: 'spec', gaps: 'none', paused: 'no', outcome: 'pending',
  });
  const cleanResumeRes = runResumeCli('sha1', cleanResumeAfterEsc);
  assert.equal(cleanResumeRes.status, 0, cleanResumeRes.stderr);
  assert.equal(cleanResumeRes.json.items[0].floor, 'Standard');
  assert.equal(cleanResumeRes.json.items[0].authorityPending, true);

  // Environment failures stay neutral across failed -> env -> fixed -> env -> failed (triggers repeated)
  let envNeutral = '## Log\n';
  envNeutral = appendV2Line(envNeutral, {
    item: '1.1', criterion: 1, event: 1, floor: 'Critical', reason: 'initial',
    failures: 1, outstanding: 'plan,recovery,regression,spec,specialization', gaps: 'acceptance', paused: 'no', outcome: 'failed',
  });
  envNeutral = appendV2Line(envNeutral, {
    item: '1.1', criterion: 1, event: 2, floor: 'Critical', reason: 'steady',
    failures: 1, outstanding: 'plan,recovery,regression,spec,specialization', gaps: 'acceptance', paused: 'no', outcome: 'environment',
  });
  envNeutral = appendV2Line(envNeutral, {
    item: '1.1', criterion: 1, event: 3, floor: 'Critical', reason: 'steady',
    failures: 1, outstanding: 'plan,recovery,regression,spec,specialization', gaps: 'acceptance', paused: 'no', outcome: 'fixed',
  });
  envNeutral = appendV2Line(envNeutral, {
    item: '1.1', criterion: 1, event: 4, floor: 'Critical', reason: 'steady',
    failures: 1, outstanding: 'plan,recovery,regression,spec,specialization', gaps: 'acceptance', paused: 'no', outcome: 'environment',
  });
  // Capped at Critical with paused=yes and reason=repeated
  envNeutral = appendV2Line(envNeutral, {
    item: '1.1', criterion: 1, event: 5, floor: 'Critical', reason: 'repeated',
    failures: 2, outstanding: 'plan,recovery,regression,spec,specialization', gaps: 'acceptance', paused: 'yes', outcome: 'failed',
  });
  const envRes = runResumeCli('sha1', envNeutral);
  assert.equal(envRes.status, 0, envRes.stderr);
  assert.equal(envRes.json.items[0].floor, 'Critical');
  assert.equal(envRes.json.items[0].criteria[0].repeatedFailureTrigger, true);
});

test('resume: prevents pending erasure of outstanding obligations and prior authority across v1/v2 and multi-criterion drift, rejects v1 carry-over passed exemption, and allows authorized preparation', () => {
  // Leader 2: paused v2 event with outstanding=specialization followed by unpaused pending outstanding=none MUST BLOCK
  let eraseV2 = '## Log\n';
  eraseV2 = appendV2Line(eraseV2, {
    item: '1.1', criterion: 0, event: 1, floor: 'Standard', reason: 'initial',
    failures: 0, outstanding: 'specialization', gaps: 'none', paused: 'yes', outcome: 'pending',
  });
  const eraseV2Bad = appendV2Line(eraseV2, {
    item: '1.1', criterion: 0, event: 2, floor: 'Standard', reason: 'resume',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
  });
  assert.equal(runResumeCli('sha1', eraseV2Bad).status, 1, 'pending resume must not erase unresolved outstanding obligations');

  // Resuming authorized preparation while retaining outstanding checks is allowed, and keeps authorityPending=true until supported proof
  const prepResumeV2 = appendV2Line(eraseV2, {
    item: '1.1', criterion: 0, event: 2, floor: 'Standard', reason: 'resume',
    failures: 0, outstanding: 'specialization', gaps: 'none', paused: 'no', outcome: 'pending',
  });
  const prepRes = runResumeCli('sha1', prepResumeV2);
  assert.equal(prepRes.status, 0, prepRes.stderr);
  assert.equal(prepRes.json.items[0].paused, false);
  assert.deepEqual(prepRes.json.items[0].outstanding, ['specialization']);
  assert.equal(prepRes.json.items[0].authorityPending, true, 'prior pause authority stays pending until actual supported proof');

  // Leader 2 (v1 migration): v1 risk/binding authority -> paused v2 event 1 -> unpaused pending event 2 retains authorityPending=true until passed proof
  let v1Mig = [
    '## Log',
    '- 2026-12-14 04:05 Profile execution v1: item=1.1 required=binding,criteria,focused-tests,independent-review,inspection,mandatory,risk,spec gaps=none paused=yes',
    '',
  ].join('\n');
  v1Mig = appendV2Line(v1Mig, {
    item: '1.1', criterion: 0, event: 1, floor: 'Rigorous', reason: 'resume',
    failures: 0, outstanding: 'plan,recovery,regression,spec,specialization', gaps: 'acceptance', paused: 'yes', outcome: 'pending',
  });
  const v1MigPrep = appendV2Line(v1Mig, {
    item: '1.1', criterion: 0, event: 2, floor: 'Rigorous', reason: 'resume',
    failures: 0, outstanding: 'plan,recovery,regression,spec,specialization', gaps: 'acceptance', paused: 'no', outcome: 'pending',
  });
  const v1MigPrepRes = runResumeCli('sha1', v1MigPrep);
  assert.equal(v1MigPrepRes.status, 0, v1MigPrepRes.stderr);
  assert.equal(v1MigPrepRes.json.items[0].authorityPending, true, 'unpaused pending after v1 risk/binding migration must NOT clear authorityPending');
  assert.deepEqual(v1MigPrepRes.json.items[0].outstanding, ['plan', 'recovery', 'regression', 'spec', 'specialization']);

  // Only a passed proof clearing outstanding resolves authorityPending
  const v1MigPassed = appendV2Line(v1MigPrep, {
    item: '1.1', criterion: 0, event: 3, floor: 'Rigorous', reason: 'change',
    failures: 0, outstanding: 'none', gaps: 'acceptance', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  const v1MigPassedRes = runResumeCli('sha1', v1MigPassed);
  assert.equal(v1MigPassedRes.status, 0, v1MigPassedRes.stderr);
  assert.equal(v1MigPassedRes.json.items[0].authorityPending, false);
  assert.deepEqual(v1MigPassedRes.json.items[0].outstanding, []);

  // Claude 3 negative test: v1 unpaused with spec + specialization gap -> v2 event 1 outcome=passed outstanding=none MUST BLOCK
  let claude3Repro = [
    '## Log',
    '- 2026-12-14 04:05 Profile execution v1: item=1.1 required=criteria,focused-tests,independent-review,inspection,mandatory,spec gaps=specialization paused=no',
    '',
  ].join('\n');
  claude3Repro = appendV2Line(claude3Repro, {
    item: '1.1', criterion: 0, event: 1, floor: 'Standard', reason: 'resume',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  assert.equal(runResumeCli('sha1', claude3Repro).status, 1, 'v1 carry-over event 1 must not skip carried checks/gaps via outcome=passed');

  // Multi-criterion: criterion 1 passed cannot clear outstanding=none while criterion 2 is failed
  let multiUnresolved = '## Log\n';
  multiUnresolved = appendV2Line(multiUnresolved, {
    item: '1.1', criterion: 1, event: 1, floor: 'Standard', reason: 'initial',
    failures: 0, outstanding: 'spec', gaps: 'none', paused: 'no', outcome: 'pending',
  });
  multiUnresolved = appendV2Line(multiUnresolved, {
    item: '1.1', criterion: 2, event: 2, floor: 'Standard', reason: 'steady',
    failures: 1, outstanding: 'spec', gaps: 'none', paused: 'no', outcome: 'failed',
  });
  const multiBadClear = appendV2Line(multiUnresolved, {
    item: '1.1', criterion: 1, event: 3, floor: 'Standard', reason: 'steady',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  assert.equal(runResumeCli('sha1', multiBadClear).status, 1, 'passing criterion 1 must not clear outstanding while criterion 2 is failed');

  // Multi-criterion drift: criterion 1 passed at TREE_A, criterion 2 passed at TREE_B -> clearing outstanding=none blocks; retaining outstanding marks criterion 1 stale
  let multiDrift = '## Log\n';
  multiDrift = appendV2Line(multiDrift, {
    item: '1.1', criterion: 1, event: 1, floor: 'Standard', reason: 'initial',
    failures: 0, outstanding: 'spec', gaps: 'none', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  const driftBadClear = appendV2Line(multiDrift, {
    item: '1.1', criterion: 2, event: 2, floor: 'Standard', reason: 'change',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE_B, outcome: 'passed',
  });
  assert.equal(runResumeCli('sha1', driftBadClear).status, 1, 'multi-criterion tree drift must block clearing outstanding to none');

  let driftRetained = appendV2Line(multiDrift, {
    item: '1.1', criterion: 2, event: 2, floor: 'Standard', reason: 'change',
    failures: 0, outstanding: 'spec', gaps: 'none', paused: 'no', tree: SHA1_TREE_B, outcome: 'passed',
  });
  const driftRes = runResumeCli('sha1', driftRetained);
  assert.equal(driftRes.status, 0, driftRes.stderr);
  const dc1 = driftRes.json.items[0].criteria.find((c) => c.criterion === 1);
  const dc2 = driftRes.json.items[0].criteria.find((c) => c.criterion === 2);
  assert.equal(dc1.proof, null, 'drifted criterion 1 proof must be invalidated');
  assert.equal(dc1.stale, true, 'drifted criterion 1 must be marked stale');
  assert.equal(dc2.proof.tree, SHA1_TREE_B);
  assert.equal(dc2.stale, false);

  // Re-proving criterion 1 on TREE_B aligns both criteria and allows clearing outstanding=none
  driftRetained = appendV2Line(driftRetained, {
    item: '1.1', criterion: 1, event: 3, floor: 'Standard', reason: 'change',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE_B, outcome: 'passed',
  });
  const alignedRes = runResumeCli('sha1', driftRetained);
  assert.equal(alignedRes.status, 0, alignedRes.stderr);
  assert.deepEqual(alignedRes.json.items[0].outstanding, []);
  assert.equal(alignedRes.json.items[0].criteria[0].stale, false);
  assert.equal(alignedRes.json.items[0].criteria[0].proof.tree, SHA1_TREE_B);
});

test('resume: hashes prefix from standalone ## Log inclusive (surviving table state edits), supports headerless handoffs at offset 0, blocks ambiguous headings and misplaced markers, and ignores harmless prose', () => {
  // Claude 1 repro: real progress.md with header + task table, pass marker, then in-place table edit In progress -> Closed + Closed append
  let realProgress = [
    '# Progress: Strict Feature',
    '',
    'Executor: mstack-build',
    'Code writer: antigravity',
    'Branch: plan/strict-feature',
    '',
    '| Task | Title | Phase | State | Owner | Note |',
    '|---|---|---|---|---|---|',
    '| 1.1 | T | 1 | In progress | antigravity | |',
    '',
    '## Log',
    '- 2026-12-14 04:00 Ruling: user approved Rigorous profile execution.',
    '',
  ].join('\n');
  realProgress = appendV2Line(realProgress, {
    ts: '2026-12-14 04:10',
    item: '1.1', criterion: 0, event: 1, floor: 'Standard', reason: 'initial',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  const beforeTableEdit = runResumeCli('sha1', realProgress);
  assert.equal(beforeTableEdit.status, 0, beforeTableEdit.stderr);
  assert.equal(beforeTableEdit.json.mode, 'v2');

  const afterTableEdit = realProgress
    .replace('| 1.1 | T | 1 | In progress | antigravity | |', '| 1.1 | T | 1 | Closed | antigravity | sha1234 |')
    .replace('Branch: plan/strict-feature', 'Branch: plan/strict-feature-v2')
    + '- 2026-12-14 04:15 1.1 Closed. Executed by: antigravity.\n';
  const afterRes = runResumeCli('sha1', afterTableEdit);
  assert.equal(afterRes.status, 0, `table edit above ## Log must not break prefix proof: ${afterRes.stderr}`);
  assert.equal(afterRes.json.mode, 'v2');
  assert.equal(afterRes.json.items[0].criteria[0].proof.tree, SHA1_TREE);

  // Headerless handoff uses offset 0
  let handoff = 'Branch: plan/handoff\nHEAD: 1234567\n10. **Opt-in profile execution** (enabled): Standard\n';
  handoff = appendV2Line(handoff, {
    item: 'T1', criterion: 0, event: 1, floor: 'Standard', reason: 'initial',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  const handoffRes = runResumeCli('sha1', handoff);
  assert.equal(handoffRes.status, 0, handoffRes.stderr);
  assert.equal(handoffRes.json.mode, 'v2');
  assert.equal(handoffRes.json.items[0].criteria[0].proof.prefixBytes, Buffer.byteLength('Branch: plan/handoff\nHEAD: 1234567\n10. **Opt-in profile execution** (enabled): Standard\n', 'utf8'));

  // Leader 3 + Claude 2: harmless headings, Ruling lines, table cells, and §9 report prose stay legacy (exit 0) when no markers exist
  const harmlessProse = [
    '# Progress: Fix profile execution tests',
    '',
    '| Task | Title | Phase | State | Owner | Note |',
    '|---|---|---|---|---|---|',
    '| 1.1 | Fix profile execution bug | 1 | In progress | codex | |',
    '',
    '## Log',
    '- 2026-12-14 04:00 Ruling: user approved Rigorous profile execution.',
    '- 2026-12-14 04:01 1.1 Closed. Verified profile execution output.',
    '10. **Opt-in profile execution (when enabled or marked in progress.md or handoff).**',
    '',
  ].join('\n');
  const proseRes = runResumeCli('sha1', harmlessProse);
  assert.equal(proseRes.status, 0, proseRes.stderr);
  assert.deepEqual(proseRes.json, { version: 2, mode: 'legacy', items: [] });

  // Ambiguous headings and misplaced markers MUST BLOCK for profile histories
  const validLine = '- 2026-12-14 04:10 Profile execution v2: item=1.1 criterion=0 event=1 floor=Express reason=initial failures=0 outstanding=none gaps=none paused=no tree=none prefix=none outcome=pending\n';
  const badStructureCases = [
    // Duplicate ## Log
    `## Log\n${validLine}## Log\n`,
    // Non-canonical heading casing / level / suffix
    `## log\n${validLine}`,
    `### Log\n${validLine}`,
    `## Log \n${validLine}`,
    `## Log (notes)\n${validLine}`,
    // Misplaced marker before ## Log
    `# Progress\n${validLine}## Log\n`,
    // Misplaced marker in another section after ## Log
    `## Log\n- 2026-12-14 04:00 Note.\n## Notes\n${validLine}`,
    // Misplaced marker in headed document without ## Log
    `# Progress\n\n${validLine}`,
    // Malformed likely markers without timestamp or bullet
    `## Log\nProfile execution v2: item=1.1 criterion=0\n`,
    `## Log\n- Profile execution v2: item=1.1\n`,
    `## Log\n- badts Profile execution v2: item=1.1\n`,
  ];
  for (let i = 0; i < badStructureCases.length; i += 1) {
    const r = runResumeCli('sha1', badStructureCases[i]);
    assert.equal(r.status, 1, `bad structure case #${i} must exit 1, got ${r.status}`);
    assert.deepEqual(r.json, { version: 2, mode: 'blocked', items: [] });
  }
});

test('delivery: profile-execution.md clearly distinguishes v1 vs v2 check arguments, passed state, strict specialization gap, and walk-throughs', () => {
  const execText = readFileSync(profileExecRef, 'utf8');
  const strictText = readFileSync(strictProfilesRef, 'utf8');

  // Leader 4: must not say "Derive the four check arguments" for the 7-row v2 table, must include passed state, and must distinguish v1 optional gap from v2 strict blocking gap
  assert.doesNotMatch(execText, /Derive the four check arguments to `scripts\/profile-policy\.mjs` from verified evidence using this table:/, 'decision table preamble must distinguish seven v2 check arguments from four legacy v1 arguments');
  assert.match(execText, /seven v2 check arguments/i);
  assert.match(execText, /\|\s*Check\s*\|\s*`off`\s*\|\s*`ready`\s*\|\s*`passed` \(v2 only\)\s*\|\s*`gap`\s*\|\s*`blocked`\s*\|/);
  assert.match(execText, /strict `Rigorous` or `Critical`.*enters all four arrays|in v2.*`Rigorous` or `Critical`.*blocks/i);
  assert.match(execText, /legacy v1/i);

  // Prefix rule alignment in strict-profiles.md, profile-execution.md, and README.md
  assert.match(strictText, /unique standalone `## Log` line inclusive/i);
  assert.match(strictText, /first marker byte of the contiguous block inside unique `## State`/i);
  assert.match(strictText, /offset `0` for headerless handoffs|offset zero for headerless handoffs/i);
  assert.match(strictText, /ambiguous headings[\s\S]*misplaced markers/i);
  assert.match(strictText, /without circularity/i);
  assert.match(strictText, /no double charge|without charging twice|never re-charging a trigger twice/i);
  assert.match(execText, /contiguous block inside unique `## State`/i);
  const readmeText = readFileSync(join(repoRoot, 'README.md'), 'utf8');
  assert.match(readmeText, /first marker byte of the contiguous marker block inside unique `## State`/i);
});

const checkHandoffScript = join(
  repoRoot,
  'plugins',
  'mstack-handoff',
  'skills',
  'mstack-handoff',
  'scripts',
  'check-handoff.mjs',
);

function buildHandoffBlockPrefixToken(blockLinesSoFar) {
  const buf = Buffer.from(blockLinesSoFar, 'utf8');
  return `${buf.length}:${createHash('sha256').update(buf).digest('hex')}`;
}

test('resume: supports real # Handoff: documents with unique ## State contiguous block anchored at first marker byte and verified by check-handoff.mjs', () => {
  // Claude F1 minimal repro: # Handoff: x + ## State + one valid v2 pending line
  const minimalHandoff = appendV2Line('# Handoff: x\n\n## State\n', {
    item: '1.1',
    criterion: 0,
    event: 1,
    floor: 'Express',
    reason: 'initial',
    failures: 0,
    outstanding: 'none',
    gaps: 'none',
    paused: 'no',
    outcome: 'pending',
  });
  const minimalRes = runResumeCli('sha1', minimalHandoff);
  assert.equal(minimalRes.status, 0, `real handoff minimal repro must pass: ${minimalRes.stderr}`);
  assert.equal(minimalRes.json.mode, 'v2');
  assert.equal(minimalRes.json.items[0].item, '1.1');

  // Filled handoff fixture accepted by the real check-handoff.mjs
  const repoDir = makeTemp('mstack-5c-handoff-repo-');
  const handoffDir = makeTemp('mstack-5c-handoff-out-');
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: '0',
    GIT_DEFAULT_HASH: 'sha1',
  };
  const runGit = (args) => {
    const r = spawnSync('git', args, { cwd: repoDir, env: gitEnv, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  runGit(['-c', 'init.defaultBranch=main', 'init', '--object-format=sha1']);
  writeFileSync(join(repoDir, 'app.txt'), 'v1\n', 'utf8');
  runGit(['add', 'app.txt']);
  runGit([
    '-c', 'user.name=Test User',
    '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false',
    'commit', '--no-verify', '--no-gpg-sign', '-m', 'init',
  ]);
  const headSha = runGit(['rev-parse', 'HEAD']);
  const shortSha = headSha.slice(0, 7);
  const fpRes = spawnSync(process.execPath, [checkHandoffScript, '--fingerprint', repoDir], {
    env: gitEnv,
    encoding: 'utf8',
  });
  assert.equal(fpRes.status, 0, `check-handoff --fingerprint failed: ${fpRes.stderr}`);
  const treeFp = fpRes.stdout.trim();

  const marker1 = '- 2026-12-14 04:10 Profile execution v2: item=T1 criterion=0 event=1 floor=Standard reason=initial failures=0 outstanding=spec gaps=none paused=no tree=none prefix=none outcome=pending\n';
  const marker2Prefix = buildHandoffBlockPrefixToken(marker1);
  const marker2 = `- 2026-12-14 04:20 Profile execution v2: item=T1 criterion=0 event=2 floor=Standard reason=steady failures=0 outstanding=none gaps=none paused=no tree=${SHA1_TREE} prefix=${marker2Prefix} outcome=passed\n`;

  const makeFilledHandoff = (stateBefore, markersBlock, stateAfter) => [
    '# Handoff: Strict profile follow-up',
    '',
    `Repository: ${repoDir} | Branch: main | HEAD: ${headSha} | Tree: ${treeFp} | Written: 2026-12-14 04:25 UTC`,
    '',
    '## Start here',
    '',
    `1. \`cd ${repoDir}\``,
    '2. Run `node check-handoff.mjs handoff.md --resume` from the mstack-handoff skill folder on your host.',
    '3. Check `git status --porcelain=v1 -b -uall` matches the uncommitted work listed below.',
    '4. Run `node --version`. Expected: prints the active Node.js version.',
    '5. Resume point: verify T1 proof and continue to integration.',
    '6. Then: run final review and report.',
    '',
    '## Goal',
    '',
    'Carry strict profile execution markers across a session handoff for non-plan work T1.',
    '',
    '## State',
    '',
    ...stateBefore,
    ...markersBlock,
    ...stateAfter,
    '',
    '## Scope',
    '',
    '| Item | Title | State | Note |',
    '|---|---|---|---|',
    '| T1 | Update parser | In progress | Waiting for integration check |',
    '',
    '## Gates',
    '',
    `- Green: \`node --version\` at ${shortSha}, result: \`v22.0.0\``,
    '- Due: `node --test`, because integration has not run yet.',
    '',
    '## Decisions',
    '',
    '- Approved by the user: run Standard profile on T1, approved in chat 2026-12-14.',
    '- Blocked on the user: none, no pending approval.',
    '- The agent\'s calls: kept marker history in one contiguous block under State, because resume-v2 anchors there.',
    '',
    '## Gotchas',
    '',
    '- Keep all Profile execution v2 lines contiguous under State.',
    '',
    '## Suggested skills',
    '',
    '- mstack-build: resume T1 with resume-v2 verification.',
    '',
    '## If the state changed',
    '',
    '- Branch differs: stop and ask the user before changing anything.',
    '- HEAD moved: treat every gate above as due.',
    '- Only the Tree fingerprint changed: treat every gate above as due.',
    '',
  ].join('\n');

  const baseBefore = [
    '- Base branch: main | Upstream: none | Ahead/behind: no upstream',
    '- Pull request: none',
    '- Plan: none. Non-plan work tracks state in this handoff.',
    '- Uncommitted work (not stashed, not committed): none',
    '- Existing stashes: none. This handoff created none.',
    '- Worktrees and background jobs: none',
  ];
  const baseAfter = [
    '- Tree health: builds and tests pass at HEAD with clean tree.',
  ];
  const filledHandoff = makeFilledHandoff(baseBefore, [marker1.trimEnd(), marker2.trimEnd()], baseAfter);
  const handoffFile = join(handoffDir, 'handoff.md');
  writeFileSync(handoffFile, filledHandoff, 'utf8');

  const checkWrite = spawnSync(process.execPath, [checkHandoffScript, handoffFile], {
    env: gitEnv,
    encoding: 'utf8',
  });
  assert.equal(checkWrite.status, 0, `check-handoff.mjs must accept filled handoff:\n${checkWrite.stdout}\n${checkWrite.stderr}`);

  const checkResume = spawnSync(process.execPath, [checkHandoffScript, handoffFile, '--resume'], {
    env: gitEnv,
    encoding: 'utf8',
  });
  assert.equal(checkResume.status, 0, `check-handoff.mjs --resume must accept filled handoff:\n${checkResume.stdout}\n${checkResume.stderr}`);

  const handoffResume = runResumeCli('sha1', filledHandoff);
  assert.equal(handoffResume.status, 0, `resume-v2 must accept filled handoff: ${handoffResume.stderr}`);
  assert.equal(handoffResume.json.mode, 'v2');
  assert.equal(handoffResume.json.items[0].item, 'T1');
  assert.equal(handoffResume.json.items[0].criteria[0].proof.tree, SHA1_TREE);
  assert.equal(handoffResume.json.items[0].criteria[0].proof.prefixBytes, Buffer.byteLength(marker1, 'utf8'));

  // Editing ordinary State lines before and after the contiguous marker block preserves the proof
  const editedHandoff = makeFilledHandoff(
    [...baseBefore, '- Extra state note: edited outside marker block'],
    [marker1.trimEnd(), marker2.trimEnd()],
    ['- Tree health: updated after inspecting logs.'],
  );
  const editedResume = runResumeCli('sha1', editedHandoff);
  assert.equal(editedResume.status, 0, `ordinary State edits outside marker block must preserve proof: ${editedResume.stderr}`);
  assert.equal(editedResume.json.items[0].criteria[0].proof.tree, SHA1_TREE);

  // Single-marker outcome=passed as first marker of the contiguous block hashes 0 bytes
  const singlePassMarker = `- 2026-12-14 04:20 Profile execution v2: item=T1 criterion=0 event=1 floor=Standard reason=initial failures=0 outstanding=none gaps=none paused=no tree=${SHA1_TREE} prefix=${buildHandoffBlockPrefixToken('')} outcome=passed`;
  const singlePassHandoff = makeFilledHandoff(baseBefore, [singlePassMarker], baseAfter);
  const singlePassRes = runResumeCli('sha1', singlePassHandoff);
  assert.equal(singlePassRes.status, 0, singlePassRes.stderr);
  assert.equal(singlePassRes.json.items[0].criteria[0].proof.prefixBytes, 0);

  // Zero-marker real handoff remains legacy (exit 0)
  const legacyHandoff = makeFilledHandoff(baseBefore, [], baseAfter);
  const legacyHandoffRes = runResumeCli('sha1', legacyHandoff);
  assert.equal(legacyHandoffRes.status, 0);
  assert.deepEqual(legacyHandoffRes.json, { version: 2, mode: 'legacy', items: [] });

  // Fail-closed handoff cases
  const badHandoffCases = [
    // Missing ## State
    `# Handoff: x\n\n## Goal\n${marker1}`,
    // Duplicate ## State
    `# Handoff: x\n\n## State\n${marker1}\n## State\n- Note: dup\n`,
    // Non-canonical State heading casing/level/suffix
    `# Handoff: x\n\n## state\n${marker1}`,
    `# Handoff: x\n\n### State\n${marker1}`,
    `# Handoff: x\n\n## State (extra)\n${marker1}`,
    // Non-contiguous markers under ## State (blank line or bullet between markers)
    `# Handoff: x\n\n## State\n${marker1}\n${marker2}`,
    `# Handoff: x\n\n## State\n${marker1}- Tree health: ok\n${marker2}`,
    // Misplaced marker before ## State or in next section after ## State
    `# Handoff: x\n\n## Goal\n${marker1}\n## State\n- Tree health: ok\n`,
    `# Handoff: x\n\n## State\n- Tree health: ok\n\n## Scope\n${marker1}`,
    // Mutated byte inside first marker of contiguous block breaks prefix hash
    makeFilledHandoff(baseBefore, [marker1.replace('04:10', '04:11').trimEnd(), marker2.trimEnd()], baseAfter),
    // Hybrid # Handoff: + ## Log
    `# Handoff: x\n\n## State\n${marker1}\n## Log\n- 2026-12-14 04:11 Note.\n`,
    // Duplicate # Handoff: title
    `# Handoff: x\n\n# Handoff: y\n\n## State\n${marker1}`,
  ];
  for (let i = 0; i < badHandoffCases.length; i += 1) {
    const r = runResumeCli('sha1', badHandoffCases[i]);
    assert.equal(r.status, 1, `bad handoff case #${i} must exit 1, got ${r.status}`);
    assert.deepEqual(r.json, { version: 2, mode: 'blocked', items: [] });
  }
});

test('resume: includes criterion 0 in unresolved and tree-drift checks and supports non-circular item-wide rechecking', () => {
  // Claude F2 repro #1: c0 failed -> fixed -> failed (repeated, paused); then c1 passed outstanding=none paused=no MUST BLOCK
  let c0Unresolved = '## Log\n';
  c0Unresolved = appendV2Line(c0Unresolved, {
    ts: '2026-12-14 04:10',
    item: '1.1', criterion: 0, event: 1, floor: 'Express', reason: 'initial',
    failures: 1, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'failed',
  });
  c0Unresolved = appendV2Line(c0Unresolved, {
    ts: '2026-12-14 04:11',
    item: '1.1', criterion: 0, event: 2, floor: 'Express', reason: 'steady',
    failures: 1, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'fixed',
  });
  c0Unresolved = appendV2Line(c0Unresolved, {
    ts: '2026-12-14 04:12',
    item: '1.1', criterion: 0, event: 3, floor: 'Standard', reason: 'repeated',
    failures: 2, outstanding: 'none', gaps: 'none', paused: 'yes', outcome: 'failed',
  });
  const c1ClearsWhileC0Failed = appendV2Line(c0Unresolved, {
    ts: '2026-12-14 04:13',
    item: '1.1', criterion: 1, event: 4, floor: 'Standard', reason: 'steady',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  const badClearRes = runResumeCli('sha1', c1ClearsWhileC0Failed);
  assert.equal(badClearRes.status, 1, 'c1 passed outstanding=none must block while c0 is failed with active trigger');
  assert.deepEqual(badClearRes.json, { version: 2, mode: 'blocked', items: [] });

  // Non-circular resolution while c0 is failed: c1 passes keeping non-empty outstanding (authorityPending stays true), then c0 passes clearing outstanding
  let c0ResolveSeq = appendV2Line(c0Unresolved, {
    ts: '2026-12-14 04:13',
    item: '1.1', criterion: 1, event: 4, floor: 'Standard', reason: 'steady',
    failures: 0, outstanding: 'criteria', gaps: 'none', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  const midResolveRes = runResumeCli('sha1', c0ResolveSeq);
  assert.equal(midResolveRes.status, 0, midResolveRes.stderr);
  assert.equal(midResolveRes.json.items[0].authorityPending, true, 'authorityPending must remain true while c0 is still failed');
  assert.deepEqual(midResolveRes.json.items[0].outstanding, ['criteria']);
  assert.equal(midResolveRes.json.items[0].criteria.find((c) => c.criterion === 0).repeatedFailureTrigger, true);

  c0ResolveSeq = appendV2Line(c0ResolveSeq, {
    ts: '2026-12-14 04:14',
    item: '1.1', criterion: 0, event: 5, floor: 'Standard', reason: 'steady',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  const fullResolveRes = runResumeCli('sha1', c0ResolveSeq);
  assert.equal(fullResolveRes.status, 0, fullResolveRes.stderr);
  assert.equal(fullResolveRes.json.items[0].authorityPending, false);
  assert.deepEqual(fullResolveRes.json.items[0].outstanding, []);
  assert.equal(fullResolveRes.json.items[0].criteria.find((c) => c.criterion === 0).proof.tree, SHA1_TREE);

  // Claude F2 repro #2: c1 pass A, c0 pass A, then c1 pass B with outstanding=none MUST BLOCK
  let summaryDriftBase = '## Log\n';
  summaryDriftBase = appendV2Line(summaryDriftBase, {
    ts: '2026-12-14 04:10',
    item: '1.1', criterion: 1, event: 1, floor: 'Express', reason: 'initial',
    failures: 0, outstanding: 'criteria', gaps: 'none', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  summaryDriftBase = appendV2Line(summaryDriftBase, {
    ts: '2026-12-14 04:11',
    item: '1.1', criterion: 2, event: 2, floor: 'Express', reason: 'steady',
    failures: 0, outstanding: 'criteria', gaps: 'none', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  summaryDriftBase = appendV2Line(summaryDriftBase, {
    ts: '2026-12-14 04:12',
    item: '1.1', criterion: 0, event: 3, floor: 'Express', reason: 'steady',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE, outcome: 'passed',
  });
  const driftBadClear = appendV2Line(summaryDriftBase, {
    ts: '2026-12-14 04:13',
    item: '1.1', criterion: 1, event: 4, floor: 'Express', reason: 'change',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE_B, outcome: 'passed',
  });
  assert.equal(runResumeCli('sha1', driftBadClear).status, 1, 'tree drift invalidating c0 must block clearing outstanding=none');

  // Non-circular tree-drift recheck: c1 pass B keeps outstanding=criteria (invalidates c0 and c2), c2 pass B cannot clear outstanding=none while c0 is stale, c2 pass B keeps outstanding=criteria, then c0 pass B renews summary and clears outstanding=none
  let driftRecheck = appendV2Line(summaryDriftBase, {
    ts: '2026-12-14 04:13',
    item: '1.1', criterion: 1, event: 4, floor: 'Express', reason: 'change',
    failures: 0, outstanding: 'criteria', gaps: 'none', paused: 'no', tree: SHA1_TREE_B, outcome: 'passed',
  });
  const afterC1Drift = runResumeCli('sha1', driftRecheck);
  assert.equal(afterC1Drift.status, 0, afterC1Drift.stderr);
  assert.equal(afterC1Drift.json.items[0].criteria.find((c) => c.criterion === 0).proof, null, 'c0 proof must be invalidated on tree drift');
  assert.equal(afterC1Drift.json.items[0].criteria.find((c) => c.criterion === 0).stale, true, 'c0 must be marked stale on tree drift');
  assert.equal(afterC1Drift.json.items[0].criteria.find((c) => c.criterion === 2).stale, true);

  const c2EarlyClear = appendV2Line(driftRecheck, {
    ts: '2026-12-14 04:14',
    item: '1.1', criterion: 2, event: 5, floor: 'Express', reason: 'change',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE_B, outcome: 'passed',
  });
  assert.equal(runResumeCli('sha1', c2EarlyClear).status, 1, 'c2 pass B must not clear outstanding=none while c0 is still stale');

  driftRecheck = appendV2Line(driftRecheck, {
    ts: '2026-12-14 04:14',
    item: '1.1', criterion: 2, event: 5, floor: 'Express', reason: 'change',
    failures: 0, outstanding: 'criteria', gaps: 'none', paused: 'no', tree: SHA1_TREE_B, outcome: 'passed',
  });
  const afterC2Recheck = runResumeCli('sha1', driftRecheck);
  assert.equal(afterC2Recheck.status, 0, afterC2Recheck.stderr);
  assert.deepEqual(afterC2Recheck.json.items[0].outstanding, ['criteria']);
  assert.equal(afterC2Recheck.json.items[0].criteria.find((c) => c.criterion === 0).stale, true);

  driftRecheck = appendV2Line(driftRecheck, {
    ts: '2026-12-14 04:15',
    item: '1.1', criterion: 0, event: 6, floor: 'Express', reason: 'change',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', tree: SHA1_TREE_B, outcome: 'passed',
  });
  const renewedRes = runResumeCli('sha1', driftRecheck);
  assert.equal(renewedRes.status, 0, renewedRes.stderr);
  assert.deepEqual(renewedRes.json.items[0].outstanding, []);
  const renewedC0 = renewedRes.json.items[0].criteria.find((c) => c.criterion === 0);
  assert.equal(renewedC0.stale, false);
  assert.equal(renewedC0.proof.tree, SHA1_TREE_B);

  // Non-passed sibling event (pending) also invalidates earlier c0 summary proof
  const afterPending = appendV2Line(driftRecheck, {
    ts: '2026-12-14 04:16',
    item: '1.1', criterion: 1, event: 7, floor: 'Express', reason: 'change',
    failures: 0, outstanding: 'criteria', gaps: 'none', paused: 'no', outcome: 'pending',
  });
  const pendingRes = runResumeCli('sha1', afterPending);
  assert.equal(pendingRes.status, 0, pendingRes.stderr);
  assert.equal(pendingRes.json.items[0].criteria.find((c) => c.criterion === 0).proof, null);
  assert.equal(pendingRes.json.items[0].criteria.find((c) => c.criterion === 0).stale, true);
});

test('resume: detects damaged prefixes, missing bullet, and omitted space in markers while allowing ordinary dated Ruling and Closed prose', () => {
  const validBody = 'item=1.1 criterion=0 event=1 floor=Express reason=initial failures=0 outstanding=none gaps=none paused=no tree=none prefix=none outcome=pending';
  const pausedBody = 'item=1.1 criterion=0 event=2 floor=Standard reason=repeated failures=2 outstanding=spec gaps=none paused=yes tree=none prefix=none outcome=failed';
  const validPriorLine = `- 2026-12-14 04:20 Profile execution v2: ${validBody}\n`;

  // Claude F3 + Codex/Leader damaged marker regressions (all MUST fail closed with exit 1, never legacy)
  const damagedMarkers = [
    // Claude F3: damaged first byte
    `## Log\n* 2026-12-14 04:30 Profile execution v2: ${validBody}\n`,
    `## Log\n-- 2026-12-14 04:30 Profile execution v2: ${validBody}\n`,
    `## Log\nx- 2026-12-14 04:30 Profile execution v2: ${validBody}\n`,
    `## Log\n-Profile execution v2: ${validBody}\n`,
    // Claude 5Cproofscan F1: #, |, : prefixes, non-digit time token, and glued after dated Ruling/Closed lines
    `## Log\n#- 2026-12-14 04:30 Profile execution v2: ${pausedBody}\n`,
    `## Log\n|- 2026-12-14 04:30 Profile execution v2: ${pausedBody}\n`,
    `## Log\n:- 2026-12-14 04:30 Profile execution v2: ${pausedBody}\n`,
    `## Log\n- 2026-12-14 X4:30 Profile execution v2: ${pausedBody}\n`,
    `## Log\n- 2026-12-14 04:29 1.1 Closed.- 2026-12-14 04:30 Profile execution v2: ${pausedBody}\n`,
    `## Log\n- 2026-12-14 04:29 Ruling: approved. Profile execution v2: ${pausedBody}\n`,
    `## Log\n- 2026-12-14 04:29 1.1 Closed. Profile execution v1: item=1.1 required=spec gaps=none paused=yes\n`,
    `## Log\n${validPriorLine}#- 2026-12-14 04:30 Profile execution v2: ${pausedBody}\n`,
    `## Log\n${validPriorLine}- 2026-12-14 X4:30 Profile execution v2: ${pausedBody}\n`,
    `## Log\n${validPriorLine}- 2026-12-14 04:29 1.1 Closed.- 2026-12-14 04:30 Profile execution v2: ${pausedBody}\n`,
    // Claude 5Cproofscan R2 F1: non-ASCII and control whitespace (NBSP, FF, VT, mid-line CR) must fail closed
    `## Log\n- 2026-12-14 04:30 Profile\u00a0execution v2: ${pausedBody}\n`,
    `## Log\n- 2026-12-14 04:30 Profile execution\u00a0v2: ${pausedBody}\n`,
    `## Log\n${validPriorLine}- 2026-12-14 04:30 Profile\u00a0execution v2: ${pausedBody}\n`,
    `## Log\n${validPriorLine}- 2026-12-14 04:30 Profile execution\u00a0v2: ${pausedBody}\n`,
    `## Log\n${validPriorLine}- 2026-12-14 04:30 Profile\fexecution v2: ${pausedBody}\n`,
    `## Log\n${validPriorLine}- 2026-12-14 04:30 Profile execution\vv2: ${pausedBody}\n`,
    `## Log\n${validPriorLine}- 2026-12-14 04:30 Profile\rexecution v2: ${pausedBody}\n`,
    `## Log\n${validPriorLine}- 2026-12-14 04:30\u00a0Profile execution v2: broken\n`,
    `## Log\n- 2026-12-14 04:29 Ruling: ok. Profile execution v1: item=1.1\u00a0required=spec\n`,
    // Codex/Leader: leading "- " removed
    `## Log\n2026-12-14 04:30 Profile execution v2: ${validBody}\n`,
    // Codex/Leader: space omitted between Profile and execution
    `## Log\n- 2026-12-14 04:30 Profileexecution v2: ${validBody}\n`,
    `## Log\n2026-12-14 04:30 Profileexecution v2: ${validBody}\n`,
    // Malformed v1 and future versions with damaged prefix or omitted space
    `## Log\n* 2026-12-14 04:05 Profile execution v1: item=1.1 required=spec gaps=none paused=no\n`,
    `## Log\n2026-12-14 04:05 Profile execution v1: item=1.1 required=spec\n`,
    `## Log\n- 2026-12-14 04:05 Profileexecution v1: item=1.1 required=spec gaps=none paused=no\n`,
    `## Log\n2026-12-14 04:05 Profile execution v3: item=1.1\n`,
    `## Log\n* 2026-12-14 04:05 Profileexecution v3: item=1.1\n`,
    `## Log\n2026-12-14 04:05 Profile execution v3: broken\n`,
  ];
  for (let i = 0; i < damagedMarkers.length; i += 1) {
    const r = runResumeCli('sha1', damagedMarkers[i]);
    assert.equal(r.status, 1, `damaged marker #${i} must fail closed (exit 1), got ${r.status} (${r.stdout})`);
    assert.deepEqual(r.json, { version: 2, mode: 'blocked', items: [] });
  }

  // Claude 5Cproofscan F2: long whitespace-free lines inside 1 MiB must scan linearly without stalling
  const longNoSpaces = '11-'.repeat(300000);
  const tLegacy = Date.now();
  const longLegacyRes = spawnSync(process.execPath, [policyScript, 'resume-v2', 'sha1'], {
    input: longNoSpaces,
    encoding: 'utf8',
    timeout: 2000,
  });
  const longLegacyMs = Date.now() - tLegacy;
  assert.equal(longLegacyRes.signal, null, `long legacy line stalled (${longLegacyMs}ms)`);
  assert.equal(longLegacyRes.status, 0, `long legacy line without markers must stay legacy: ${longLegacyRes.stderr}`);
  assert.deepEqual(JSON.parse(longLegacyRes.stdout), { version: 2, mode: 'legacy', items: [] });

  const tGlued = Date.now();
  const longGluedRes = spawnSync(process.execPath, [policyScript, 'resume-v2', 'sha1'], {
    input: `## Log\n${longNoSpaces} Profile execution v2: ${pausedBody}\n`,
    encoding: 'utf8',
    timeout: 2000,
  });
  const longGluedMs = Date.now() - tGlued;
  assert.equal(longGluedRes.signal, null, `long glued marker line stalled (${longGluedMs}ms)`);
  assert.equal(longGluedRes.status, 1, `long glued marker line must fail closed (exit 1), got ${longGluedRes.status}`);
  assert.deepEqual(JSON.parse(longGluedRes.stdout), { version: 2, mode: 'blocked', items: [] });

  // Codex/Leader false-positive regression: ordinary dated Ruling/Closed prose must pass as legacy (exit 0)
  const datedProseLog = [
    '# Progress',
    '',
    '## Log',
    '- 2026-12-14 01:15 Ruling: upgraded to Profile execution v2: details.',
    '- 2026-12-14 01:16 1.1 Closed. Upgraded from Profile execution v1: to Profile execution v2: details.',
    '- 2026-12-14 01:17 Ruling: recorded Profile execution v2: item=1.1 guidance in notes.',
    '- 2026-12-14 01:18 1.2 Closed. Reviewed Profile execution v1: item=1.2 history.',
    '- 2026-12-14 01:19 Closed Profile execution v2: item=1.3 summary note.',
    '',
  ].join('\n');
  const proseRes = runResumeCli('sha1', datedProseLog);
  assert.equal(proseRes.status, 0, `dated Ruling/Closed prose must not block: ${proseRes.stderr}`);
  assert.deepEqual(proseRes.json, { version: 2, mode: 'legacy', items: [] });

  // Same dated Ruling/Closed prose coexisting alongside a real v2 marker in ## Log must pass as v2
  const mixedWithProse = appendV2Line(datedProseLog, {
    ts: '2026-12-14 01:20',
    item: '1.1', criterion: 0, event: 1, floor: 'Express', reason: 'initial',
    failures: 0, outstanding: 'none', gaps: 'none', paused: 'no', outcome: 'pending',
  });
  const mixedRes = runResumeCli('sha1', mixedWithProse);
  assert.equal(mixedRes.status, 0, `dated Ruling/Closed prose beside valid v2 marker must pass: ${mixedRes.stderr}`);
  assert.equal(mixedRes.json.mode, 'v2');
  assert.equal(mixedRes.json.items.length, 1);
});

test('passing verification preserves one reopening after a fix', () => {
  const fields = { item: '1.1', criterion: 1, failures: 0, floor: 'Express', outstanding: 'none', gaps: 'none', paused: 'no' };
  let log = appendV2Line('# Progress\n\n## Log\n', { ...fields, event: 1, outcome: 'fixed', reason: 'initial' });
  log = appendV2Line(log, { ...fields, event: 2, outcome: 'passed', tree: SHA1_TREE, reason: 'steady' });
  assert.equal(runResumeCli('sha1', log).json.mode, 'v2');
  const reopen = { ...fields, floor: 'Standard', outcome: 'reopened', reason: 'reopened', outstanding: 'spec', paused: 'yes' };
  log = appendV2Line(log, { ...reopen, event: 3 });
  assert.equal(runResumeCli('sha1', log).json.mode, 'v2');
  assert.equal(runResumeCli('sha1', appendV2Line(log, { ...reopen, event: 4, floor: 'Rigorous' })).json.mode, 'blocked');
});
