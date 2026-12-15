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
const budgetScript = join(buildSkillDir, 'scripts', 'budget.mjs');
const policyScript = join(buildSkillDir, 'scripts', 'profile-policy.mjs');
const budgetsRef = join(buildSkillDir, 'references', 'budgets.md');
const profileExecRef = join(buildSkillDir, 'references', 'profile-execution.md');
const strictProfilesRef = join(buildSkillDir, 'references', 'strict-profiles.md');
const checkHandoffScript = join(
  repoRoot,
  'plugins',
  'mstack-handoff',
  'skills',
  'mstack-handoff',
  'scripts',
  'check-handoff.mjs',
);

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
  const binDir = makeTemp('mstack-5d-bin-');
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

function runBudgetCli(args, { script = budgetScript, cwd = repoRoot, env = process.env, input = undefined } = {}) {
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

test('limit: reserving a third agent at cap 2 returns WAIT, failing after last correction returns PAUSE, and pure API matches decide and stdin modes with zero writes or dispatch', async () => {
  const { binDir, logPath } = makeStandInBin();
  const workDir = makeTemp('mstack-5d-limit-work-');
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };

  const mod = await import(budgetScript);
  assert.equal(typeof mod.evaluateBudget, 'function', 'budget.mjs must export evaluateBudget');

  // R15-S1: concurrency cap 2 with 2 running, requesting 3rd agent -> WAIT
  const waitArgs = ['decide', '2:2:0:1', 'off', 'off', 'off', 'off', 'off'];
  const waitApi = mod.evaluateBudget(waitArgs);
  const waitCli = runBudgetCli(waitArgs, { cwd: workDir, env });
  const waitStdin = runBudgetCli(['stdin'], { cwd: workDir, env, input: `${waitArgs.join(' ')}\n` });
  assert.equal(waitCli.status, 1, waitCli.stderr);
  assert.equal(waitCli.stderr, '');
  assert.deepEqual(Object.keys(waitCli.json), ['version', 'status', 'reasons']);
  assert.deepEqual(waitCli.json, {
    version: 1,
    status: 'WAIT',
    reasons: ['agents:exhausted'],
  });
  assert.deepEqual(waitApi, waitCli.json);
  assert.equal(waitStdin.status, 1);
  assert.deepEqual(waitStdin.json, waitCli.json);

  // Also test WAIT when agents has 1 running and requests 2 slots (cap 2, next <= cap -> agents:insufficient -> WAIT)
  const waitInsuff = runBudgetCli(['decide', '2:1:0:2', 'off', 'off', 'off', 'off', 'off'], { cwd: workDir, env });
  assert.equal(waitInsuff.status, 1);
  assert.deepEqual(waitInsuff.json, {
    version: 1,
    status: 'WAIT',
    reasons: ['agents:insufficient'],
  });

  // R15-S2: last allowed correction round failed (2 used of cap 2), trying another correction -> PAUSE
  const corrPauseArgs = ['decide', '2:0:0:1', 'off', '2:2:0:1', 'off', 'off', 'off'];
  const corrPause = runBudgetCli(corrPauseArgs, { cwd: workDir, env });
  assert.equal(corrPause.status, 1);
  assert.deepEqual(corrPause.json, {
    version: 1,
    status: 'PAUSE',
    reasons: ['corrections:exhausted'],
  });

  // Stdin without trailing LF also works
  const corrStdin = runBudgetCli(['stdin'], { cwd: workDir, env, input: corrPauseArgs.join(' ') });
  assert.equal(corrStdin.status, 1);
  assert.deepEqual(corrStdin.json, corrPause.json);

  assert.equal(existsSync(logPath), false, 'budget helper must dispatch zero vendor clients');
  assert.deepEqual(readdirSync(workDir), [], 'budget helper must write zero files');
});

test('limit: enforces exact classification order, exact cap fits, zero caps, no-op on round/agent dimensions, and PAUSE dominance over WAIT and FIT', () => {
  // All off (empty configuration) -> FIT
  const allOff = runBudgetCli(['decide', 'off', 'off', 'off', 'off', 'off', 'off']);
  assert.equal(allOff.status, 0, allOff.stderr);
  assert.deepEqual(allOff.json, { version: 1, status: 'FIT', reasons: [] });

  // Exact next fit allowed across all six dimensions
  const exactFit = runBudgetCli([
    'decide',
    '2:1:0:1',
    '3:1:1:1',
    '2:1:0:1',
    '60000:20000:10000:30000',
    '10000:4000:1000:5000',
    '5000000:1000000:2000000:2000000',
  ]);
  assert.equal(exactFit.status, 0, exactFit.stderr);
  assert.deepEqual(exactFit.json, { version: 1, status: 'FIT', reasons: [] });

  // No-op (next=0) on already-reserved agents/reviews/corrections at exact cap does not double count
  const noopReserved = runBudgetCli([
    'decide',
    '2:0:2:0',
    '1:0:1:0',
    '2:1:1:0',
    'off',
    'off',
    'off',
  ]);
  assert.equal(noopReserved.status, 0, noopReserved.stderr);
  assert.deepEqual(noopReserved.json, { version: 1, status: 'FIT', reasons: [] });

  // Zero cap on elapsed, tokens, or cost pauses even with next=0
  for (const [idx, dim] of [[4, 'elapsed'], [5, 'tokens'], [6, 'cost']]) {
    const args = ['decide', 'off', 'off', 'off', 'off', 'off', 'off'];
    args[idx] = '0:0:0:0';
    const r = runBudgetCli(args);
    assert.equal(r.status, 1);
    assert.deepEqual(r.json, { version: 1, status: 'PAUSE', reasons: [`${dim}:exhausted`] });
  }

  // Zero cap on agents with next=1 pauses (not WAIT because cap is not positive)
  const zeroAgentCap = runBudgetCli(['decide', '0:0:0:1', 'off', 'off', 'off', 'off', 'off']);
  assert.equal(zeroAgentCap.status, 1);
  assert.deepEqual(zeroAgentCap.json, { version: 1, status: 'PAUSE', reasons: ['agents:exhausted'] });

  // Agents next > cap pauses (requested slots by themselves cannot fit)
  const tooManyAgents = runBudgetCli(['decide', '2:0:0:3', 'off', 'off', 'off', 'off', 'off']);
  assert.equal(tooManyAgents.status, 1);
  assert.deepEqual(tooManyAgents.json, { version: 1, status: 'PAUSE', reasons: ['agents:insufficient'] });

  // Classification precedence per dimension: unknown > overrun > committed > exhausted > insufficient
  const prec = runBudgetCli([
    'decide',
    '2:3:1:?',      // unknown beats overrun
    '2:3:1:1',      // overrun beats committed
    '2:1:2:1',      // committed beats insufficient
    '100:50:50:0',  // exhausted on elapsed even with next=0
    '100:40:20:50', // insufficient (40+20+50=110 > 100)
    '100:?:0:10',   // unknown on used
  ]);
  assert.equal(prec.status, 1);
  assert.deepEqual(prec.json, {
    version: 1,
    status: 'PAUSE',
    reasons: [
      'agents:unknown',
      'reviews:overrun',
      'corrections:committed',
      'elapsed:exhausted',
      'tokens:insufficient',
      'cost:unknown',
    ],
  });

  // Mixed WAIT (agents:exhausted) + PAUSE (cost:insufficient) -> PAUSE dominates, ordered reasons preserved
  const mixed = runBudgetCli([
    'decide',
    '2:2:0:1',
    'off',
    'off',
    'off',
    'off',
    '500000:400000:0:200000',
  ]);
  assert.equal(mixed.status, 1);
  assert.deepEqual(mixed.json, {
    version: 1,
    status: 'PAUSE',
    reasons: ['agents:exhausted', 'cost:insufficient'],
  });
});

test('limit: supports two-item shared round where only second item is exhausted, and uses exact BigInt arithmetic near MAX_SAFE_INTEGER', () => {
  // Two-item shared review round: identical global inputs (agents, elapsed, tokens, cost), item 1 fits, item 2 exhausted
  const item1 = runBudgetCli([
    'decide',
    '2:0:0:1',
    '2:1:0:1',
    'off',
    '60000:10000:0:5000',
    '10000:2000:0:1000',
    '1000000:100000:0:50000',
  ]);
  const item2 = runBudgetCli([
    'decide',
    '2:0:0:1',
    '2:2:0:1',
    'off',
    '60000:10000:0:5000',
    '10000:2000:0:1000',
    '1000000:100000:0:50000',
  ]);
  assert.equal(item1.status, 0);
  assert.equal(item1.json.status, 'FIT');
  assert.equal(item2.status, 1);
  assert.deepEqual(item2.json, {
    version: 1,
    status: 'PAUSE',
    reasons: ['reviews:exhausted'],
  });

  // Safe arithmetic near Number.MAX_SAFE_INTEGER (9007199254740991) using BigInt sums without float rounding
  const maxSafe = String(Number.MAX_SAFE_INTEGER); // 9007199254740991
  const halfFloor = '4503599627370495';
  const halfCeil = '4503599627370496';
  // halfFloor + halfCeil == maxSafe -> exact FIT
  const bigFit = runBudgetCli(['decide', 'off', 'off', 'off', `${maxSafe}:${halfFloor}:0:${halfCeil}`, 'off', 'off']);
  assert.equal(bigFit.status, 0, bigFit.stderr);
  assert.equal(bigFit.json.status, 'FIT');

  // halfCeil + halfCeil == maxSafe + 1 (would round in float if not BigInt) -> insufficient
  const bigOver = runBudgetCli(['decide', 'off', 'off', 'off', `${maxSafe}:${halfCeil}:0:${halfCeil}`, 'off', 'off']);
  assert.equal(bigOver.status, 1);
  assert.deepEqual(bigOver.json, { version: 1, status: 'PAUSE', reasons: ['elapsed:insufficient'] });

  // used + reserved exceeding MAX_SAFE_INTEGER -> committed (no float precision loss)
  const bigCommitted = runBudgetCli(['decide', 'off', 'off', 'off', `${maxSafe}:${halfCeil}:${halfCeil}:0`, 'off', 'off']);
  assert.equal(bigCommitted.status, 1);
  assert.deepEqual(bigCommitted.json, { version: 1, status: 'PAUSE', reasons: ['elapsed:committed'] });
});

test('limit: rejects malformed, coerced, unsafe, oversized, or non-ASCII inputs with exit 2, empty stdout, generic stderr, and null API', async () => {
  const mod = await import(budgetScript);
  const canary = 'CANARY_BUDGET_SECRET_7741';

  const badArgLists = [
    [],
    ['decide'],
    ['decide', 'off', 'off', 'off', 'off', 'off'], // 6 args
    ['decide', 'off', 'off', 'off', 'off', 'off', 'off', 'off'], // 8 args
    ['other', 'off', 'off', 'off', 'off', 'off', 'off'],
    ['decide', '?:0:0:1', 'off', 'off', 'off', 'off', 'off'], // cap cannot be ?
    ['decide', '02:0:0:1', 'off', 'off', 'off', 'off', 'off'], // leading zero
    ['decide', '2:00:0:1', 'off', 'off', 'off', 'off', 'off'], // leading zero on used
    ['decide', '-1:0:0:1', 'off', 'off', 'off', 'off', 'off'], // negative
    ['decide', '+2:0:0:1', 'off', 'off', 'off', 'off', 'off'], // plus sign
    ['decide', '2.5:0:0:1', 'off', 'off', 'off', 'off', 'off'], // decimal
    ['decide', '1e3:0:0:1', 'off', 'off', 'off', 'off', 'off'], // scientific
    ['decide', '2:0:0', 'off', 'off', 'off', 'off', 'off'], // wrong tuple arity
    ['decide', '2:0:0:1:0', 'off', 'off', 'off', 'off', 'off'], // wrong tuple arity
    ['decide', '9007199254740992:0:0:1', 'off', 'off', 'off', 'off', 'off'], // > MAX_SAFE_INTEGER
    ['decide', '10:9007199254740992:0:0', 'off', 'off', 'off', 'off', 'off'], // unsafe used
    ['decide', 'OFF', 'off', 'off', 'off', 'off', 'off'], // wrong case
    ['decide', ' 2:0:0:1', 'off', 'off', 'off', 'off', 'off'], // leading space
    ['decide', canary, 'off', 'off', 'off', 'off', 'off'],
  ];

  for (const args of badArgLists) {
    assert.equal(mod.evaluateBudget(args), null, `evaluateBudget must return null for ${JSON.stringify(args)}`);
    const r = runBudgetCli(args);
    assert.equal(r.status, 2, `args ${JSON.stringify(args)} must exit 2, got ${r.status}`);
    assert.equal(r.stdout, '', 'invalid CLI input must emit empty stdout');
    assert.ok(r.stderr.trim().length > 0, 'invalid CLI input must emit generic stderr');
    assert.equal(r.stderr.includes(canary), false, 'stderr must never echo input');
  }

  // Non-array / non-string API inputs return null
  assert.equal(mod.evaluateBudget(null), null);
  assert.equal(mod.evaluateBudget('decide off off off off off off'), null);
  assert.equal(mod.evaluateBudget(['decide', 1, 'off', 'off', 'off', 'off', 'off']), null);

  // Bad stdin inputs: empty, double space, trailing space, CR, two lines, non-ASCII, > 1 KiB, extra CLI arg
  const badStdins = [
    '',
    '\n',
    'decide  off off off off off off\n',
    'decide off off off off off off \n',
    ' decide off off off off off off\n',
    'decide off off off off off off\r\n',
    'decide off off off off off off\ndecide off off off off off off\n',
    'decide off off off off off off\n\n',
    'decide\toff off off off off off\n',
    `decide ${canary} off off off off off\n`,
    'decide off off off off off \u00e9\n',
    `decide ${'1'.repeat(1025)} off off off off off\n`,
  ];
  for (const payload of badStdins) {
    const r = runBudgetCli(['stdin'], { input: payload });
    assert.equal(r.status, 2, `bad stdin ${JSON.stringify(payload.slice(0, 40))} must exit 2, got ${r.status}`);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.trim().length > 0);
    assert.equal(r.stderr.includes(canary), false);
  }

  const extraStdinArg = runBudgetCli(['stdin', 'extra'], { input: 'decide off off off off off off\n' });
  assert.equal(extraStdinArg.status, 2);
  assert.equal(extraStdinArg.stdout, '');
});

test('limit: budgets.md stays host-neutral and documents integer units, CLI modes, classification order, and exit semantics', () => {
  assert.equal(existsSync(budgetsRef), true, 'references/budgets.md must exist');
  const text = readFileSync(budgetsRef, 'utf8');
  for (const hostTool of ['AskUserQuestion', 'codex exec', 'claude -p', 'opencode run', 'cursor-agent', 'ask_question', 'invoke_subagent']) {
    assert.equal(text.includes(hostTool), false, `budgets.md must stay host-neutral (found ${hostTool})`);
  }
  assert.match(text, /scripts\/budget\.mjs"\s+decide\s+<agents>\s+<reviews>\s+<corrections>\s+<elapsed>\s+<tokens>\s+<cost>/);
  assert.match(text, /scripts\/budget\.mjs"\s+stdin/);
  assert.match(text, /milliseconds/i);
  assert.match(text, /millionths/i);
  assert.match(text, /FIT/);
  assert.match(text, /WAIT/);
  assert.match(text, /PAUSE/);
  assert.match(text, /exit\s+`?0`?/i);
  assert.match(text, /exit\s+`?1`?/i);
  assert.match(text, /exit\s+`?2`?/i);
});

const SHA1_TREE = 'a'.repeat(40);
const SHA256_TREE = 'c'.repeat(64);

function buildLogPrefixToken(prefixText) {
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
  return `${slice.length}:${createHash('sha256').update(slice).digest('hex')}`;
}

function buildBlockPrefixToken(blockSoFar) {
  const buf = Buffer.from(blockSoFar, 'utf8');
  return `${buf.length}:${createHash('sha256').update(buf).digest('hex')}`;
}

function makeV3Line({
  ts = '2026-12-14 04:30',
  seq = 1,
  epoch = 1,
  change = 'regular',
  limits = 'agents,corrections',
  queue = 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3',
  active = 'none',
  counts = '1.1:0:0,1.2:0:0,1.3:0:0',
  status = 'fit',
  reason = 'none',
  next = 'launch',
} = {}) {
  return `- ${ts} Profile execution v3: seq=${seq} epoch=${epoch} change=${change} limits=${limits} queue=${queue} active=${active} counts=${counts} status=${status} reason=${reason} next=${next}\n`;
}

function runResumeV3(format, input, { script = budgetScript, cwd = repoRoot, env = process.env } = {}) {
  return runBudgetCli(['resume-v3', format], { script, cwd, env, input });
}

function runResumeV2(format, input, { script = policyScript, cwd = repoRoot, env = process.env } = {}) {
  return runBudgetCli(['resume-v2', format], { script, cwd, env, input });
}

test('history: reads ordinary, v1, v2, v3-only, and mixed v2/v3 logs while preserving exact v2 prefix proofs and keeping public resume-v2 blocking on v3', () => {
  const { binDir, logPath } = makeStandInBin();
  const workDir = makeTemp('mstack-5d-history-');
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };

  // Ordinary legacy log with no profile or budget markers -> profiles legacy, budget null (missing marker detectable on known budgeted run)
  const ordinary = '# Progress\n\n## Log\n- 2026-12-14 04:00 1.1 In progress. Owner: codex.\n';
  const ordRes = runResumeV3('sha1', ordinary, { cwd: workDir, env });
  assert.equal(ordRes.status, 0, ordRes.stderr);
  assert.deepEqual(ordRes.json, {
    version: 3,
    profiles: { version: 2, mode: 'legacy', items: [] },
    budget: null,
  });

  // v1 history alone
  const v1Log = [
    '# Progress',
    '',
    '## Log',
    '- 2026-12-14 04:05 Profile execution v1: item=1.1 required=criteria,focused-tests,independent-review,inspection,mandatory,spec gaps=specialization paused=no',
    '',
  ].join('\n');
  const v1Res = runResumeV3('sha1', v1Log, { cwd: workDir, env });
  assert.equal(v1Res.status, 0, v1Res.stderr);
  assert.equal(v1Res.json.profiles.mode, 'v1');
  assert.equal(v1Res.json.profiles.items.length, 1);
  assert.equal(v1Res.json.budget, null);

  // v3 alone in ## Log
  const v3Only = `# Progress\n\n## Log\n${makeV3Line()}`;
  const v3OnlyRes = runResumeV3('sha1', v3Only, { cwd: workDir, env });
  assert.equal(v3OnlyRes.status, 0, v3OnlyRes.stderr);
  assert.deepEqual(v3OnlyRes.json, {
    version: 3,
    profiles: { version: 2, mode: 'legacy', items: [] },
    budget: {
      seq: 1,
      epoch: 1,
      change: 'regular',
      limits: ['agents', 'corrections'],
      queue: ['J1:launch:1.1', 'J2:launch:1.2', 'J3:launch:1.3'],
      active: [],
      counts: ['1.1:0:0', '1.2:0:0', '1.3:0:0'],
      status: 'fit',
      reason: [],
      next: 'launch',
    },
  });

  // Public 5C resume-v2 reader MUST still block on v3 markers
  const oldReaderRes = runResumeV2('sha1', v3Only, { cwd: workDir, env });
  assert.equal(oldReaderRes.status, 1, 'old resume-v2 reader must block on v3 markers');
  assert.deepEqual(oldReaderRes.json, { version: 2, mode: 'blocked', items: [] });

  // Mixed v2 + v3 in ## Log: v2 passed prefix MUST include preceding v3 marker bytes (sha1 and sha256)
  let mixed = '# Progress\n\n| Task | State |\n|---|---|\n| 1.1 | In progress |\n\n## Log\n';
  mixed += makeV3Line({
    seq: 1,
    limits: 'agents,corrections,reviews',
    queue: 'J1:launch:1.1,J2:launch:1.2',
    active: 'none',
    counts: '1.1:0:0,1.2:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  });
  mixed += '- 2026-12-14 04:31 Profile execution v2: item=1.1 criterion=0 event=1 floor=Standard reason=initial failures=0 outstanding=spec gaps=none paused=no tree=none prefix=none outcome=pending\n';
  mixed += makeV3Line({
    ts: '2026-12-14 04:32',
    seq: 2,
    limits: 'agents,corrections,reviews',
    queue: 'J2:launch:1.2',
    active: 'J1:launch:1.1',
    counts: '1.1:0:0,1.2:0:0',
    status: 'fit',
    reason: 'none',
    next: 'settle',
  });
  const passPrefix = buildLogPrefixToken(mixed);
  const v2PassLine = `- 2026-12-14 04:35 Profile execution v2: item=1.1 criterion=0 event=2 floor=Standard reason=steady failures=0 outstanding=none gaps=none paused=no tree=${SHA1_TREE} prefix=${passPrefix} outcome=passed\n`;
  mixed += v2PassLine;
  mixed += makeV3Line({
    ts: '2026-12-14 04:36',
    seq: 3,
    limits: 'agents,corrections,reviews',
    queue: 'J2:launch:1.2',
    active: 'none',
    counts: '1.1:0:0,1.2:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  });
  mixed += makeV3Line({
    ts: '2026-12-14 04:37',
    seq: 4,
    limits: 'agents,corrections,reviews',
    queue: 'J2:launch:1.2,J3:review:1.1',
    active: 'none',
    counts: '1.1:0:0,1.2:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  });
  mixed += makeV3Line({
    ts: '2026-12-14 04:38',
    seq: 5,
    limits: 'agents,corrections,reviews',
    queue: 'none',
    active: 'J2:launch:1.2,J3:review:1.1',
    counts: '1.1:1:0,1.2:0:0',
    status: 'wait',
    reason: 'agents:exhausted',
    next: 'wait',
  });

  const mixedRes = runResumeV3('sha1', mixed, { cwd: workDir, env });
  assert.equal(mixedRes.status, 0, mixedRes.stderr);
  assert.equal(mixedRes.json.profiles.mode, 'v2');
  assert.equal(mixedRes.json.profiles.items[0].item, '1.1');
  assert.equal(mixedRes.json.profiles.items[0].criteria[0].proof.tree, SHA1_TREE);
  assert.deepEqual(mixedRes.json.budget, {
    seq: 5,
    epoch: 1,
    change: 'regular',
    limits: ['agents', 'corrections', 'reviews'],
    queue: [],
    active: ['J2:launch:1.2', 'J3:review:1.1'],
    counts: ['1.1:1:0', '1.2:0:0'],
    status: 'wait',
    reason: ['agents:exhausted'],
    next: 'wait',
  });

  // Mutating a byte in the v3 line before the v2 pass marker MUST invalidate the v2 proof prefix
  const tamperedV3 = mixed.replace('04:32', '04:33');
  const tamperedRes = runResumeV3('sha1', tamperedV3, { cwd: workDir, env });
  assert.equal(tamperedRes.status, 1, 'tampering with v3 line before v2 pass must break prefix proof');
  assert.deepEqual(tamperedRes.json, { version: 3, profiles: null, budget: null });

  // Public resume-v2 blocks on mixed v2+v3
  assert.equal(runResumeV2('sha1', mixed, { cwd: workDir, env }).status, 1);

  // sha256 object format works on mixed v2+v3
  let mixed256 = '## Log\n';
  mixed256 += makeV3Line({
    seq: 1,
    limits: 'agents',
    queue: 'J1:launch:T1',
    active: 'none',
    counts: 'T1:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  });
  const p256 = buildLogPrefixToken(mixed256);
  mixed256 += `- 2026-12-14 04:35 Profile execution v2: item=T1 criterion=0 event=1 floor=Express reason=initial failures=0 outstanding=none gaps=none paused=no tree=${SHA256_TREE} prefix=${p256} outcome=passed\n`;
  const res256 = runResumeV3('sha256', mixed256, { cwd: workDir, env });
  assert.equal(res256.status, 0, res256.stderr);
  assert.equal(res256.json.profiles.items[0].criteria[0].proof.tree, SHA256_TREE);
  assert.equal(res256.json.budget.seq, 1);

  // Headerless handoff at offset 0 with v3 + v2 pass
  let headerless = 'Branch: plan/budget\nHEAD: 1234567\n';
  headerless += makeV3Line({
    seq: 1,
    limits: 'agents',
    queue: 'J1:launch:T1',
    active: 'none',
    counts: 'T1:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  });
  const hp = buildBlockPrefixToken(headerless);
  headerless += `- 2026-12-14 04:35 Profile execution v2: item=T1 criterion=0 event=1 floor=Express reason=initial failures=0 outstanding=none gaps=none paused=no tree=${SHA1_TREE} prefix=${hp} outcome=passed\n`;
  const headerlessRes = runResumeV3('sha1', headerless, { cwd: workDir, env });
  assert.equal(headerlessRes.status, 0, headerlessRes.stderr);
  assert.equal(headerlessRes.json.profiles.items[0].criteria[0].proof.prefixBytes, Buffer.byteLength(headerless.slice(0, headerless.indexOf('- 2026-12-14 04:35')), 'utf8'));
  assert.equal(headerlessRes.json.budget.seq, 1);

  assert.equal(existsSync(logPath), false, 'resume-v3 must dispatch zero vendor clients');
  assert.deepEqual(readdirSync(workDir), [], 'resume-v3 must write zero files');
});

test('history: validates a real filled # Handoff: document with check-handoff.mjs and contiguous mixed v2/v3 block under ## State', () => {
  const repoDir = makeTemp('mstack-5d-handoff-repo-');
  const handoffDir = makeTemp('mstack-5d-handoff-out-');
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
  assert.equal(fpRes.status, 0, fpRes.stderr);
  const treeFp = fpRes.stdout.trim();

  const v3Line1 = makeV3Line({
    ts: '2026-12-14 04:10',
    seq: 1,
    limits: 'agents,corrections',
    queue: 'J1:launch:T1,J2:launch:T2',
    active: 'none',
    counts: 'T1:0:0,T2:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  });
  const v2Line1 = '- 2026-12-14 04:11 Profile execution v2: item=T1 criterion=0 event=1 floor=Standard reason=initial failures=0 outstanding=spec gaps=none paused=no tree=none prefix=none outcome=pending\n';
  const v2PassPrefix = buildBlockPrefixToken(v3Line1 + v2Line1);
  const v2Line2 = `- 2026-12-14 04:20 Profile execution v2: item=T1 criterion=0 event=2 floor=Standard reason=steady failures=0 outstanding=none gaps=none paused=no tree=${SHA1_TREE} prefix=${v2PassPrefix} outcome=passed\n`;
  const v3Line2 = makeV3Line({
    ts: '2026-12-14 04:21',
    seq: 2,
    limits: 'agents,corrections',
    queue: 'J2:launch:T2',
    active: 'J1:launch:T1',
    counts: 'T1:0:0,T2:0:0',
    status: 'fit',
    reason: 'none',
    next: 'settle',
  });
  const v3Line3 = makeV3Line({
    ts: '2026-12-14 04:22',
    seq: 3,
    limits: 'agents,corrections',
    queue: 'J2:launch:T2',
    active: 'none',
    counts: 'T1:0:0,T2:0:0',
    status: 'pause',
    reason: 'corrections:exhausted',
    next: 'reconcile',
  });

  const makeFilledHandoff = (stateBefore, markersBlock, stateAfter) => [
    '# Handoff: Budgeted profile delivery',
    '',
    `Repository: ${repoDir} | Branch: main | HEAD: ${headSha} | Tree: ${treeFp} | Written: 2026-12-14 04:25 UTC`,
    '',
    '## Start here',
    '',
    `1. \`cd ${repoDir}\``,
    '2. Run `node check-handoff.mjs handoff.md --resume` from the mstack-handoff skill folder on your host.',
    '3. Check `git status --porcelain=v1 -b -uall` matches the uncommitted work listed below.',
    '4. Run `node --version`. Expected: prints the active Node.js version.',
    '5. Resume point: reconcile paused corrections cap and continue T2.',
    '6. Then: finish T2 and run integration checks.',
    '',
    '## Goal',
    '',
    'Carry mixed v2 and v3 profile and budget snapshots in one handoff for T1 and T2.',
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
    '| T1 | Update parser | Closed | Proof recorded |',
    '| T2 | Update formatter | Open | Queued behind T1 |',
    '',
    '## Gates',
    '',
    `- Green: \`node --version\` at ${shortSha}, result: \`v22.0.0\``,
    '- Due: `node --test`, because T2 is still queued.',
    '',
    '## Decisions',
    '',
    '- Approved by the user: run Standard on T1 and Express on T2 with agents cap 2 and corrections cap 2, approved in chat 2026-12-14.',
    '- Blocked on the user: confirm whether to increase corrections cap or stop. Recommended: stop and inspect findings.',
    '- The agent\'s calls: kept v2 and v3 markers in one contiguous block under State, because resume-v3 anchors at the first marker byte.',
    '',
    '## Gotchas',
    '',
    '- Keep raw amounts only in this untracked local handoff outside the marker block.',
    '',
    '## Suggested skills',
    '',
    '- mstack-build: verify history with resume-v3 before resuming.',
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
    '- Private budget ledger (local untracked handoff only): agents cap 2 used 0 reserved 0; corrections cap 2.',
  ];
  const filled = makeFilledHandoff(
    baseBefore,
    [v3Line1.trimEnd(), v2Line1.trimEnd(), v2Line2.trimEnd(), v3Line2.trimEnd(), v3Line3.trimEnd()],
    baseAfter,
  );
  const handoffFile = join(handoffDir, 'handoff.md');
  writeFileSync(handoffFile, filled, 'utf8');

  const checkWrite = spawnSync(process.execPath, [checkHandoffScript, handoffFile], { env: gitEnv, encoding: 'utf8' });
  assert.equal(checkWrite.status, 0, `check-handoff.mjs failed:\n${checkWrite.stdout}\n${checkWrite.stderr}`);

  const checkResume = spawnSync(process.execPath, [checkHandoffScript, handoffFile, '--resume'], { env: gitEnv, encoding: 'utf8' });
  assert.equal(checkResume.status, 0, `check-handoff.mjs --resume failed:\n${checkResume.stdout}\n${checkResume.stderr}`);

  const res = runResumeV3('sha1', filled);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.json.profiles.mode, 'v2');
  assert.equal(res.json.profiles.items[0].criteria[0].proof.tree, SHA1_TREE);
  assert.equal(res.json.profiles.items[0].criteria[0].proof.prefixBytes, Buffer.byteLength(v3Line1 + v2Line1, 'utf8'));
  assert.equal(res.json.budget.seq, 3);
  assert.equal(res.json.budget.status, 'pause');
  assert.deepEqual(res.json.budget.reason, ['corrections:exhausted']);
  assert.equal(res.json.budget.next, 'reconcile');

  // Editing ordinary State lines outside the contiguous marker block preserves the v2 proof
  const edited = makeFilledHandoff(
    [...baseBefore, '- Extra state note: outside marker block'],
    [v3Line1.trimEnd(), v2Line1.trimEnd(), v2Line2.trimEnd(), v3Line2.trimEnd(), v3Line3.trimEnd()],
    ['- Tree health: still clean after inspection.'],
  );
  const editedRes = runResumeV3('sha1', edited);
  assert.equal(editedRes.status, 0, editedRes.stderr);
  assert.equal(editedRes.json.profiles.items[0].criteria[0].proof.tree, SHA1_TREE);
});

test('history: blocks malformed, overlong, unknown-version, damaged, glued, and ambiguous-anchor inputs without echoing raw text, while allowing ordinary prose', () => {
  const canary = 'CANARY_PRIVATE_V3_9823';
  const validV3 = makeV3Line();

  // Ordinary dated Ruling/Closed prose mentioning Profile execution v3 stays legacy (exit 0)
  const ordinaryProse = [
    '# Progress',
    '',
    '## Log',
    '- 2026-12-14 04:00 Ruling: upgraded to Profile execution v3: details.',
    '- 2026-12-14 04:01 1.1 Closed. Reviewed Profile execution v3: seq=1 guidance in notes.',
    '',
  ].join('\n');
  const proseRes = runResumeV3('sha1', ordinaryProse);
  assert.equal(proseRes.status, 0, proseRes.stderr);
  assert.deepEqual(proseRes.json, {
    version: 3,
    profiles: { version: 2, mode: 'legacy', items: [] },
    budget: null,
  });

  // Overlong v3 line (> 8 KiB) fails closed while an otherwise valid item-ID-sorted line at exact 8192 bytes passes
  function makeSortedV3Counts(itemCount, extraTailId = null) {
    const ids = Array.from({ length: itemCount }, (_, i) => `T${i + 1}`);
    if (extraTailId) ids.push(extraTailId);
    ids.sort();
    for (let i = 1; i < ids.length; i += 1) {
      assert.ok(ids[i - 1] < ids[i], `item IDs must be strictly ASCII-sorted (${ids[i - 1]} < ${ids[i]})`);
    }
    return ids.map((id) => `${id}:0:0`).join(',');
  }
  const base800Counts = makeSortedV3Counts(800);
  const base800Line = makeV3Line({ queue: 'J1:launch:T1', counts: base800Counts }).trimEnd();
  const base800Bytes = Buffer.byteLength(base800Line, 'utf8');
  assert.ok(base800Bytes < 8192 - 16, `expected base 800-item line comfortably below 8192 bytes, got ${base800Bytes}`);
  const exactPadLen = 8192 - base800Bytes - ',Z-1:0:0'.length;
  assert.ok(exactPadLen >= 1, `expected positive pad length, got ${exactPadLen}`);
  const exact8192Line = makeV3Line({
    queue: 'J1:launch:T1',
    counts: makeSortedV3Counts(800, `Z${'A'.repeat(exactPadLen)}-1`),
  });
  assert.equal(Buffer.byteLength(exact8192Line.trimEnd(), 'utf8'), 8192);
  const exact8192Res = runResumeV3('sha1', `## Log\n${exact8192Line}`);
  assert.equal(exact8192Res.status, 0, `valid item-ID-sorted v3 line at exact 8192 bytes must pass: ${exact8192Res.stderr}`);
  assert.equal(exact8192Res.json.budget.counts.length, 801);

  const exact8193Line = makeV3Line({
    queue: 'J1:launch:T1',
    counts: makeSortedV3Counts(800, `Z${'A'.repeat(exactPadLen + 1)}-1`),
  });
  assert.equal(Buffer.byteLength(exact8193Line.trimEnd(), 'utf8'), 8193);
  const exact8193V3 = `## Log\n${exact8193Line}`;

  const overlongLine = makeV3Line({ queue: 'J1:launch:T1', counts: makeSortedV3Counts(1200) });
  assert.ok(Buffer.byteLength(overlongLine.trimEnd(), 'utf8') > 8192);
  const overlongV3 = `## Log\n${overlongLine}`;

  const blockedCases = [
    // Unsupported future version v4
    `## Log\n- 2026-12-14 04:30 Profile execution v4: seq=1 ${canary}\n`,
    // Non-consecutive seq (starts at 2, gap 1 -> 3, duplicate 1 -> 1)
    `## Log\n${makeV3Line({ seq: 2 })}`,
    `## Log\n${makeV3Line({ seq: 1 })}${makeV3Line({ seq: 3 })}`,
    `## Log\n${makeV3Line({ seq: 1 })}${makeV3Line({ seq: 1 })}`,
    // Bad timestamp (Feb 30)
    `## Log\n${makeV3Line({ ts: '2026-02-30 12:00' })}`,
    // Invalid change enum
    `## Log\n${makeV3Line({ change: 'reset' })}`,
    // Empty or unsorted or duplicate limits
    `## Log\n${makeV3Line({ limits: 'none' })}`,
    `## Log\n${makeV3Line({ limits: 'reviews,agents' })}`,
    `## Log\n${makeV3Line({ limits: 'agents,agents' })}`,
    // Duplicate job ID across queue and active (not disjoint)
    `## Log\n${makeV3Line({ queue: 'J1:launch:1.1', active: 'J1:review:1.1', counts: '1.1:0:0' })}`,
    // Duplicate job ID inside queue
    `## Log\n${makeV3Line({ queue: 'J1:launch:1.1,J1:launch:1.2', counts: '1.1:0:0,1.2:0:0' })}`,
    // Bad job syntax: J0, leading zero J01, bad action, unsorted items, item missing from counts
    `## Log\n${makeV3Line({ queue: 'J0:launch:1.1', counts: '1.1:0:0' })}`,
    `## Log\n${makeV3Line({ queue: 'J01:launch:1.1', counts: '1.1:0:0' })}`,
    `## Log\n${makeV3Line({ queue: 'J1:deploy:1.1', counts: '1.1:0:0' })}`,
    `## Log\n${makeV3Line({ queue: 'J1:review:1.2+1.1', counts: '1.1:0:0,1.2:0:0' })}`,
    `## Log\n${makeV3Line({ queue: 'J1:review:1.1+1.1', counts: '1.1:0:0' })}`,
    `## Log\n${makeV3Line({ queue: 'J1:launch:1.9', counts: '1.1:0:0' })}`,
    // Bad counts: none, unsorted, duplicate, negative, leading zero
    `## Log\n${makeV3Line({ queue: 'none', counts: 'none' })}`,
    `## Log\n${makeV3Line({ queue: 'none', counts: '1.2:0:0,1.1:0:0' })}`,
    `## Log\n${makeV3Line({ queue: 'none', counts: '1.1:0:0,1.1:0:0' })}`,
    `## Log\n${makeV3Line({ queue: 'none', counts: '1.1:01:0' })}`,
    // Status / reason / next mismatches
    `## Log\n${makeV3Line({ status: 'fit', reason: 'agents:exhausted', next: 'launch' })}`,
    `## Log\n${makeV3Line({ status: 'fit', reason: 'none', next: 'wait' })}`,
    `## Log\n${makeV3Line({ status: 'wait', reason: 'none', next: 'wait' })}`,
    `## Log\n${makeV3Line({ status: 'wait', reason: 'corrections:exhausted', next: 'wait' })}`,
    `## Log\n${makeV3Line({ status: 'wait', reason: 'agents:exhausted', next: 'launch' })}`,
    `## Log\n${makeV3Line({ limits: 'corrections', status: 'wait', reason: 'agents:exhausted', next: 'wait' })}`,
    `## Log\n${makeV3Line({ status: 'pause', reason: 'none', next: 'stop' })}`,
    `## Log\n${makeV3Line({ status: 'pause', reason: 'corrections:exhausted', next: 'launch' })}`,
    `## Log\n${makeV3Line({ limits: 'agents,corrections', status: 'pause', reason: 'cost:exhausted', next: 'stop' })}`, // cost not enabled
    `## Log\n${makeV3Line({ limits: 'agents,corrections', status: 'pause', reason: 'corrections:exhausted,agents:exhausted', next: 'stop' })}`, // wrong decide order
    `## Log\n${makeV3Line({ status: 'pause', reason: 'unknown,agents:exhausted', next: 'stop' })}`, // mixed special pause code
    // Damaged separators, glued lines, missing bullet, omitted space, NBSP
    `## Log\n* 2026-12-14 04:30 Profile execution v3: seq=1 epoch=1 change=regular limits=agents queue=none active=none counts=1.1:0:0 status=fit reason=none next=launch\n`,
    `## Log\n- 2026-12-14 04:30 Profile execution v3: seq=1\u00a0epoch=1 change=regular limits=agents queue=none active=none counts=1.1:0:0 status=fit reason=none next=launch\n`,
    `## Log\n- 2026-12-14 04:30 Profileexecution v3: seq=1 epoch=1 change=regular limits=agents queue=none active=none counts=1.1:0:0 status=fit reason=none next=launch\n`,
    `## Log\n- 2026-12-14 04:29 1.1 Closed. Profile execution v3: seq=1 epoch=1 change=regular limits=agents queue=none active=none counts=1.1:0:0 status=fit reason=none next=launch\n`,
    `## Log\n- 2026-12-14 04:29 1.1 Closed.- 2026-12-14 04:30 Profile execution v3: seq=1 epoch=1 change=regular limits=agents queue=none active=none counts=1.1:0:0 status=fit reason=none next=launch\n`,
    `## Log\n${validV3.trimEnd()}1.1 Closed.\n`,
    // Ambiguous anchors & non-contiguous handoff block
    `## Log\n${validV3}## Log\n`,
    `# Progress\n${validV3}## Log\n`,
    `# Handoff: x\n\n## State\n${validV3}\n## Log\n- Note.\n`,
    `# Handoff: x\n\n## State\n${validV3}\n${makeV3Line({ seq: 2 })}`,
    `# Handoff: x\n\n## Goal\n${validV3}\n## State\n- ok\n`,
    // Overlong v3 lines (exact 8193 bytes and 1200 item-ID-sorted counts)
    exact8193V3,
    overlongV3,
  ];

  for (let i = 0; i < blockedCases.length; i += 1) {
    const r = runResumeV3('sha1', blockedCases[i]);
    assert.equal(r.status, 1, `blocked history case #${i} must exit 1, got ${r.status} (${r.stdout})`);
    assert.deepEqual(r.json, { version: 3, profiles: null, budget: null }, `blocked history case #${i} payload`);
    assert.equal(r.stdout.includes(canary), false, 'blocked stdout must not echo raw log');
    assert.equal(r.stderr.includes(canary), false, 'blocked stderr must not echo raw log');
  }

  // Malformed UTF-8 and oversize (> 1 MiB) fail closed
  const badUtf8 = spawnSync(process.execPath, [budgetScript, 'resume-v3', 'sha1'], {
    input: Buffer.from([0xff, 0xfe, 0x80, 0x0a]),
  });
  assert.equal(badUtf8.status, 1);
  assert.deepEqual(JSON.parse(badUtf8.stdout.toString('utf8')), { version: 3, profiles: null, budget: null });

  const oversize = Buffer.alloc(1024 * 1024 + 16, 0x61);
  const overRes = spawnSync(process.execPath, [budgetScript, 'resume-v3', 'sha1'], { input: oversize });
  assert.equal(overRes.status, 1);
  assert.deepEqual(JSON.parse(overRes.stdout.toString('utf8')), { version: 3, profiles: null, budget: null });

  // Bad CLI args exit 2 with generic stderr and empty stdout
  for (const badArgs of [['resume-v3'], ['resume-v3', 'md5'], ['resume-v3', 'sha1', 'extra'], ['resume-v3', canary]]) {
    const r = runBudgetCli(badArgs, { input: '' });
    assert.equal(r.status, 2, `bad resume-v3 args ${JSON.stringify(badArgs)} must exit 2`);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.trim().length > 0);
    assert.equal(r.stderr.includes(canary), false);
  }
});

test('history: budgets.md, profile-execution.md, and strict-profiles.md document v3 grammar, privacy boundaries, anchors, and private resume fields', () => {
  const budgetsText = readFileSync(budgetsRef, 'utf8');
  const execText = readFileSync(profileExecRef, 'utf8');
  const strictText = readFileSync(strictProfilesRef, 'utf8');

  assert.match(budgetsText, /resume-v3 <sha1\|sha256>/);
  assert.match(budgetsText, /- YYYY-MM-DD HH:MM Profile execution v3: seq=N epoch=E change=D limits=L queue=Q active=A counts=C status=S reason=R next=X/);
  assert.match(budgetsText, /percent of cap/i);
  assert.match(budgetsText, /never reset (?:cumulative )?usage/i);
  assert.match(budgetsText, /## Log/);
  assert.match(budgetsText, /## State/);
  assert.match(budgetsText, /offset `0`|offset 0/i);
  assert.match(budgetsText, /privately/i);
  assert.match(execText, /Profile execution v3/);
  assert.match(strictText, /resume-v3/);
});

test('queue: accepts runnable three-job FIFO trace with shared multi-item review, lost settle with no refund, last failed correction, and all three anchors', () => {
  // Three-job FIFO trace at agent cap 2, including shared multi-item review J4 spending +1 review on both 1.1 and 1.2
  const threeJobLines = [
    makeV3Line({
      ts: '2026-12-14 04:30',
      seq: 1,
      epoch: 1,
      change: 'regular',
      limits: 'agents,corrections,reviews',
      queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3',
      active: 'none',
      counts: '1.1:0:0,1.2:0:0,1.3:0:0',
      status: 'fit',
      reason: 'none',
      next: 'launch',
    }),
    // Transfer FIFO head prefix J1, J2 -> J3 waits for agent capacity
    makeV3Line({
      ts: '2026-12-14 04:31',
      seq: 2,
      epoch: 1,
      change: 'regular',
      limits: 'agents,corrections,reviews',
      queue: 'J3:launch:1.3',
      active: 'J1:launch:1.1,J2:launch:1.2',
      counts: '1.1:0:0,1.2:0:0,1.3:0:0',
      status: 'wait',
      reason: 'agents:exhausted',
      next: 'wait',
    }),
    // Settle J1 (J2 survives in order), capacity now open
    makeV3Line({
      ts: '2026-12-14 04:32',
      seq: 3,
      epoch: 1,
      change: 'regular',
      limits: 'agents,corrections,reviews',
      queue: 'J3:launch:1.3',
      active: 'J2:launch:1.2',
      counts: '1.1:0:0,1.2:0:0,1.3:0:0',
      status: 'fit',
      reason: 'none',
      next: 'launch',
    }),
    // Transfer FIFO head J3 to active tail
    makeV3Line({
      ts: '2026-12-14 04:33',
      seq: 4,
      epoch: 1,
      change: 'regular',
      limits: 'agents,corrections,reviews',
      queue: 'none',
      active: 'J2:launch:1.2,J3:launch:1.3',
      counts: '1.1:0:0,1.2:0:0,1.3:0:0',
      status: 'fit',
      reason: 'none',
      next: 'settle',
    }),
    // Settle both J2 and J3
    makeV3Line({
      ts: '2026-12-14 04:34',
      seq: 5,
      epoch: 1,
      change: 'regular',
      limits: 'agents,corrections,reviews',
      queue: 'none',
      active: 'none',
      counts: '1.1:0:0,1.2:0:0,1.3:0:0',
      status: 'fit',
      reason: 'none',
      next: 'review',
    }),
    // Append shared multi-item review J4:review:1.1+1.2 at queue tail
    makeV3Line({
      ts: '2026-12-14 04:35',
      seq: 6,
      epoch: 1,
      change: 'regular',
      limits: 'agents,corrections,reviews',
      queue: 'J4:review:1.1+1.2',
      active: 'none',
      counts: '1.1:0:0,1.2:0:0,1.3:0:0',
      status: 'fit',
      reason: 'none',
      next: 'review',
    }),
    // Transfer J4 -> charges +1 review on BOTH 1.1 and 1.2 on reservation
    makeV3Line({
      ts: '2026-12-14 04:36',
      seq: 7,
      epoch: 1,
      change: 'regular',
      limits: 'agents,corrections,reviews',
      queue: 'none',
      active: 'J4:review:1.1+1.2',
      counts: '1.1:1:0,1.2:1:0,1.3:0:0',
      status: 'fit',
      reason: 'none',
      next: 'settle',
    }),
    // Settle J4 and finish cleanly
    makeV3Line({
      ts: '2026-12-14 04:37',
      seq: 8,
      epoch: 1,
      change: 'regular',
      limits: 'agents,corrections,reviews',
      queue: 'none',
      active: 'none',
      counts: '1.1:1:0,1.2:1:0,1.3:0:0',
      status: 'fit',
      reason: 'none',
      next: 'stop',
    }),
  ];

  // Validate across all three anchors: ## Log, headerless offset 0, and # Handoff: ## State
  const logDoc = `# Progress\n\n## Log\n${threeJobLines.join('')}`;
  const headerlessDoc = `Branch: plan/fifo\n${threeJobLines.join('')}`;
  const handoffDoc = `# Handoff: FIFO trace\n\n## State\n- Base: main\n${threeJobLines.join('')}- Tree health: ok\n`;

  for (const [label, doc] of [['log', logDoc], ['headerless', headerlessDoc], ['handoff', handoffDoc]]) {
    const res = runResumeV3('sha1', doc);
    assert.equal(res.status, 0, `${label} three-job FIFO trace failed: ${res.stderr}`);
    assert.equal(res.json.budget.seq, 8);
    assert.deepEqual(res.json.budget.counts, ['1.1:1:0', '1.2:1:0', '1.3:0:0']);
    assert.equal(res.json.budget.next, 'stop');
  }

  // Lost settle (interrupted while active): retains active job and spent counter with status=pause reason=interrupted, then drains active while paused
  const lostSettleDoc = [
    '## Log',
    makeV3Line({ seq: 1, limits: 'agents,reviews', queue: 'J1:review:1.1', active: 'none', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'review' }).trimEnd(),
    makeV3Line({ seq: 2, limits: 'agents,reviews', queue: 'none', active: 'J1:review:1.1', counts: '1.1:1:0', status: 'fit', reason: 'none', next: 'settle' }).trimEnd(),
    makeV3Line({ seq: 3, limits: 'agents,reviews', queue: 'none', active: 'J1:review:1.1', counts: '1.1:1:0', status: 'pause', reason: 'interrupted', next: 'reconcile' }).trimEnd(),
    // Draining the active job keeps status=pause and retains spent count 1 (no refund!)
    makeV3Line({ seq: 4, limits: 'agents,reviews', queue: 'none', active: 'none', counts: '1.1:1:0', status: 'pause', reason: 'interrupted', next: 'reconcile' }).trimEnd(),
    '',
  ].join('\n');
  const lostRes = runResumeV3('sha1', lostSettleDoc);
  assert.equal(lostRes.status, 0, lostRes.stderr);
  assert.equal(lostRes.json.budget.status, 'pause');
  assert.deepEqual(lostRes.json.budget.reason, ['interrupted']);
  assert.deepEqual(lostRes.json.budget.counts, ['1.1:1:0']);

  // Last failed correction: item spends correction 1 (at cap 1), fails check, pauses with corrections:exhausted, no extra round
  const lastCorrectionDoc = [
    '## Log',
    makeV3Line({ seq: 1, limits: 'agents,corrections', queue: 'J1:correct:1.1', active: 'none', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'correct' }).trimEnd(),
    makeV3Line({ seq: 2, limits: 'agents,corrections', queue: 'none', active: 'J1:correct:1.1', counts: '1.1:0:1', status: 'fit', reason: 'none', next: 'settle' }).trimEnd(),
    makeV3Line({ seq: 3, limits: 'agents,corrections', queue: 'none', active: 'none', counts: '1.1:0:1', status: 'pause', reason: 'corrections:exhausted', next: 'stop' }).trimEnd(),
    '',
  ].join('\n');
  const lastCorrRes = runResumeV3('sha1', lastCorrectionDoc);
  assert.equal(lastCorrRes.status, 0, lastCorrRes.stderr);
  assert.equal(lastCorrRes.json.budget.status, 'pause');
  assert.deepEqual(lastCorrRes.json.budget.reason, ['corrections:exhausted']);
  assert.deepEqual(lastCorrRes.json.budget.counts, ['1.1:0:1']);
});

test('queue: supports authorized reconciliation (cancellation, added unknown limit pause, lowered cap overrun stop, new zero-count item, interrupted trace preservation) and clean new epochs while keeping J numbers monotonic', () => {
  const reconcileAndNewEpoch = [
    '## Log',
    makeV3Line({ seq: 1, epoch: 1, change: 'regular', limits: 'agents,corrections', queue: 'J1:correct:1.1,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'correct' }).trimEnd(),
    makeV3Line({ seq: 2, epoch: 1, change: 'regular', limits: 'agents,corrections', queue: 'J2:launch:1.2,J3:launch:1.3', active: 'J1:correct:1.1', counts: '1.1:0:1,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'settle' }).trimEnd(),
    makeV3Line({ seq: 3, epoch: 1, change: 'regular', limits: 'agents,corrections', queue: 'J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:0:1,1.2:0:0,1.3:0:0', status: 'pause', reason: 'corrections:exhausted', next: 'reconcile' }).trimEnd(),
    // Reconcile with nothing active: cancel J2 while keeping J3, add cost limit -> unknown prior consumption pauses cleanly, keep exact counts and initialize newly added item 1.4 at 0:0
    makeV3Line({ seq: 4, epoch: 1, change: 'reconcile', limits: 'agents,corrections,cost', queue: 'J3:launch:1.3', active: 'none', counts: '1.1:0:1,1.2:0:0,1.3:0:0,1.4:0:0', status: 'pause', reason: 'cost:unknown', next: 'reconcile' }).trimEnd(),
    // Reconcile again: cancel J3, lower corrections cap below already-spent 1.1:0:1 -> valid overrun stop preserving exact counts (never a parse failure)
    makeV3Line({ seq: 5, epoch: 1, change: 'reconcile', limits: 'agents,corrections,cost', queue: 'none', active: 'none', counts: '1.1:0:1,1.2:0:0,1.3:0:0,1.4:0:0', status: 'pause', reason: 'corrections:overrun', next: 'stop' }).trimEnd(),
    // New epoch after queue=none, active=none, next=stop: increments epoch to 2, resets counts to 0:0, continues seq=6 and J4
    makeV3Line({ seq: 6, epoch: 2, change: 'new', limits: 'agents,reviews', queue: 'J4:launch:2.1', active: 'none', counts: '2.1:0:0', status: 'fit', reason: 'none', next: 'launch' }).trimEnd(),
    '',
  ].join('\n');

  const res = runResumeV3('sha1', reconcileAndNewEpoch);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(res.json.budget, {
    seq: 6,
    epoch: 2,
    change: 'new',
    limits: ['agents', 'reviews'],
    queue: ['J4:launch:2.1'],
    active: [],
    counts: ['2.1:0:0'],
    status: 'fit',
    reason: [],
    next: 'launch',
  });

  // Interrupted review trace drained and reconciled preserves already-spent count 1.1:1:0 without double-charging
  const interruptedReconcile = [
    '## Log',
    makeV3Line({ seq: 1, limits: 'agents,reviews', queue: 'J1:review:1.1', active: 'none', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'review' }).trimEnd(),
    makeV3Line({ seq: 2, limits: 'agents,reviews', queue: 'none', active: 'J1:review:1.1', counts: '1.1:1:0', status: 'pause', reason: 'interrupted', next: 'reconcile' }).trimEnd(),
    makeV3Line({ seq: 3, limits: 'agents,reviews', queue: 'none', active: 'none', counts: '1.1:1:0', status: 'pause', reason: 'interrupted', next: 'reconcile' }).trimEnd(),
    makeV3Line({ seq: 4, epoch: 1, change: 'reconcile', limits: 'agents,reviews', queue: 'none', active: 'none', counts: '1.1:1:0', status: 'fit', reason: 'none', next: 'review' }).trimEnd(),
    '',
  ].join('\n');
  const intRes = runResumeV3('sha1', interruptedReconcile);
  assert.equal(intRes.status, 0, intRes.stderr);
  assert.deepEqual(intRes.json.budget.counts, ['1.1:1:0']);
  assert.equal(intRes.json.budget.status, 'fit');

  // budgets.md explicitly documents exact unchanged counters on reconcile and 0:0 for new items
  const budgetsText = readFileSync(budgetsRef, 'utf8');
  assert.match(budgetsText, /change=reconcile[\s\S]*exact unchanged `reviews` and `corrections` counters[\s\S]*`0:0` initial counters for any newly introduced items/i);
});

test('queue: rejects non-head transfer, reordering, dropped jobs, changed labels, conflicting counts, refund after interruption, bad reconcile, and illegal new epochs', () => {
  const s1 = makeV3Line({ seq: 1, epoch: 1, change: 'regular', limits: 'agents,corrections,reviews', queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' });

  const invalidTraces = [
    // 0: Initial snapshot with active non-empty
    `## Log\n${makeV3Line({ seq: 1, queue: 'none', active: 'J1:launch:1.1', counts: '1.1:0:0' })}`,
    // 1: Initial snapshot with nonzero count
    `## Log\n${makeV3Line({ seq: 1, queue: 'J1:launch:1.1', active: 'none', counts: '1.1:1:0' })}`,
    // 2: Initial snapshot not starting at epoch 1 or change=regular
    `## Log\n${makeV3Line({ seq: 1, epoch: 2, change: 'regular', queue: 'J1:launch:1.1', active: 'none', counts: '1.1:0:0' })}`,
    `## Log\n${makeV3Line({ seq: 1, epoch: 1, change: 'reconcile', queue: 'J1:launch:1.1', active: 'none', counts: '1.1:0:0' })}`,
    // 4: Initial snapshot J numbers not starting at J1 or non-consecutive
    `## Log\n${makeV3Line({ seq: 1, queue: 'J2:launch:1.1', active: 'none', counts: '1.1:0:0' })}`,
    `## Log\n${makeV3Line({ seq: 1, queue: 'J1:launch:1.1,J3:launch:1.2', active: 'none', counts: '1.1:0:0,1.2:0:0' })}`,
    // 6: Non-head transfer (skipping J1 to transfer J2)
    `## Log\n${s1}${makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'J1:launch:1.1,J3:launch:1.3', active: 'J2:launch:1.2', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'settle' })}`,
    // 7: Reordered queued jobs
    `## Log\n${s1}${makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'J2:launch:1.2,J1:launch:1.1,J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 8: Dropped queued job on regular transition
    `## Log\n${s1}${makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'J1:launch:1.1,J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 9: Changed action label on existing queued job
    `## Log\n${s1}${makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'J1:review:1.1,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 10: Changed action label when transferring to active
    `## Log\n${s1}${makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'J2:launch:1.2,J3:launch:1.3', active: 'J1:verify:1.1', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'settle' })}`,
    // 11: Changed item mapping on existing job
    `## Log\n${s1}${makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'J1:launch:1.2,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 12: Limits changed on regular transition
    `## Log\n${s1}${makeV3Line({ seq: 2, limits: 'agents,corrections', queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 13: Reordered active survivors on settle
    `## Log\n${s1}`
      + makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'none', active: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'settle' })
      + makeV3Line({ seq: 3, limits: 'agents,corrections,reviews', queue: 'none', active: 'J3:launch:1.3,J1:launch:1.1', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'settle' }),
    // 14: Conflicting counts: review job transferred without charging review counter on both items
    `## Log\n`
      + makeV3Line({ seq: 1, limits: 'agents,reviews', queue: 'J1:review:1.1+1.2', active: 'none', counts: '1.1:0:0,1.2:0:0', status: 'fit', reason: 'none', next: 'review' })
      + makeV3Line({ seq: 2, limits: 'agents,reviews', queue: 'none', active: 'J1:review:1.1+1.2', counts: '1.1:1:0,1.2:0:0', status: 'fit', reason: 'none', next: 'settle' }),
    // 15: Conflicting counts: review counter incremented without transferring a review job
    `## Log\n${s1}${makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'J2:launch:1.2,J3:launch:1.3', active: 'J1:launch:1.1', counts: '1.1:1:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'settle' })}`,
    // 16: Refund after interruption (count decreases 1 -> 0)
    `## Log\n`
      + makeV3Line({ seq: 1, limits: 'agents,reviews', queue: 'J1:review:1.1', active: 'none', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'review' })
      + makeV3Line({ seq: 2, limits: 'agents,reviews', queue: 'none', active: 'J1:review:1.1', counts: '1.1:1:0', status: 'pause', reason: 'interrupted', next: 'reconcile' })
      + makeV3Line({ seq: 3, limits: 'agents,reviews', queue: 'none', active: 'none', counts: '1.1:0:0', status: 'pause', reason: 'interrupted', next: 'reconcile' }),
    // 17: Prior item dropped from counts
    `## Log\n${s1}${makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 18: In-flight loss: active job disappears and reappears in queue
    `## Log\n${s1}`
      + makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'J2:launch:1.2,J3:launch:1.3', active: 'J1:launch:1.1', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'settle' })
      + makeV3Line({ seq: 3, limits: 'agents,corrections,reviews', queue: 'J2:launch:1.2,J3:launch:1.3,J1:launch:1.1', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' }),
    // 19: Transfer while paused without reconciling first
    `## Log\n`
      + makeV3Line({ seq: 1, limits: 'agents', queue: 'J1:launch:1.1', active: 'none', counts: '1.1:0:0', status: 'pause', reason: 'unknown', next: 'reconcile' })
      + makeV3Line({ seq: 2, limits: 'agents', queue: 'none', active: 'J1:launch:1.1', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'settle' }),
    // 20: Reconcile while active job is running before
    `## Log\n${s1}`
      + makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'J2:launch:1.2,J3:launch:1.3', active: 'J1:launch:1.1', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'pause', reason: 'interrupted', next: 'reconcile' })
      + makeV3Line({ seq: 3, epoch: 1, change: 'reconcile', limits: 'agents,corrections', queue: 'J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' }),
    // 21: Reconcile trying to add a new job or reorder queue
    `## Log\n${s1}${makeV3Line({ seq: 2, epoch: 1, change: 'reconcile', limits: 'agents,corrections', queue: 'J3:launch:1.3,J1:launch:1.1', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    `## Log\n${s1}${makeV3Line({ seq: 2, epoch: 1, change: 'reconcile', limits: 'agents,corrections', queue: 'J1:launch:1.1,J4:launch:1.2', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 23: change=new while queue is non-empty
    `## Log\n${makeV3Line({ seq: 1, epoch: 1, change: 'regular', limits: 'agents', queue: 'J1:launch:1.1', active: 'none', counts: '1.1:0:0', status: 'pause', reason: 'unknown', next: 'stop' })}`
      + makeV3Line({ seq: 2, epoch: 2, change: 'new', limits: 'agents', queue: 'J2:launch:1.2', active: 'none', counts: '1.2:0:0', status: 'fit', reason: 'none', next: 'launch' }),
    // 24: change=new when prev.next is not stop
    `## Log\n${makeV3Line({ seq: 1, epoch: 1, change: 'regular', limits: 'agents', queue: 'none', active: 'none', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'launch' })}`
      + makeV3Line({ seq: 2, epoch: 2, change: 'new', limits: 'agents', queue: 'J1:launch:1.2', active: 'none', counts: '1.2:0:0', status: 'fit', reason: 'none', next: 'launch' }),
    // 25: change=new resetting J numbers back to J1 after J1 was used in epoch 1
    `## Log\n`
      + makeV3Line({ seq: 1, epoch: 1, change: 'regular', limits: 'agents', queue: 'J1:launch:1.1', active: 'none', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'launch' })
      + makeV3Line({ seq: 2, epoch: 1, change: 'regular', limits: 'agents', queue: 'none', active: 'J1:launch:1.1', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'settle' })
      + makeV3Line({ seq: 3, epoch: 1, change: 'regular', limits: 'agents', queue: 'none', active: 'none', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'stop' })
      + makeV3Line({ seq: 4, epoch: 2, change: 'new', limits: 'agents', queue: 'J1:launch:2.1', active: 'none', counts: '2.1:0:0', status: 'fit', reason: 'none', next: 'launch' }),
    // 26: change=new jumping epoch 1 -> 3
    `## Log\n${makeV3Line({ seq: 1, epoch: 1, change: 'regular', limits: 'agents', queue: 'none', active: 'none', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'stop' })}`
      + makeV3Line({ seq: 2, epoch: 3, change: 'new', limits: 'agents', queue: 'J1:launch:2.1', active: 'none', counts: '2.1:0:0', status: 'fit', reason: 'none', next: 'launch' }),
    // 27: Non-consecutive append (J1,J2,J3 -> append J5 skipping J4)
    `## Log\n${s1}${makeV3Line({ seq: 2, limits: 'agents,corrections,reviews', queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3,J5:verify:1.1', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 28: Reconcile fabricating an increase on an existing item's corrections (0:0 -> 0:1)
    `## Log\n${s1}${makeV3Line({ seq: 2, epoch: 1, change: 'reconcile', limits: 'agents,corrections,reviews', queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:0:1,1.2:0:0,1.3:0:0', status: 'pause', reason: 'corrections:overrun', next: 'stop' })}`,
    // 29: Reconcile fabricating arbitrary charges on an existing item (0:0 -> 5:7)
    `## Log\n${s1}${makeV3Line({ seq: 2, epoch: 1, change: 'reconcile', limits: 'agents,corrections,reviews', queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:5:7,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 30: Reconcile fabricating a review increase on an existing item (0:0 -> 1:0)
    `## Log\n${s1}${makeV3Line({ seq: 2, epoch: 1, change: 'reconcile', limits: 'agents,corrections,reviews', queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:1:0,1.2:0:0,1.3:0:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 31: Reconcile adding a new item with nonzero review count (1.4:1:0)
    `## Log\n${s1}${makeV3Line({ seq: 2, epoch: 1, change: 'reconcile', limits: 'agents,corrections,reviews', queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0,1.4:1:0', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 32: Reconcile adding a new item with nonzero correction count (1.4:0:1)
    `## Log\n${s1}${makeV3Line({ seq: 2, epoch: 1, change: 'reconcile', limits: 'agents,corrections,reviews', queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0,1.4:0:1', status: 'fit', reason: 'none', next: 'launch' })}`,
    // 33: Reconcile lowering an already-spent counter (refund 1.1:0:1 -> 1.1:0:0)
    `## Log\n`
      + makeV3Line({ seq: 1, limits: 'agents,corrections', queue: 'J1:correct:1.1', active: 'none', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'correct' })
      + makeV3Line({ seq: 2, limits: 'agents,corrections', queue: 'none', active: 'J1:correct:1.1', counts: '1.1:0:1', status: 'fit', reason: 'none', next: 'settle' })
      + makeV3Line({ seq: 3, limits: 'agents,corrections', queue: 'none', active: 'none', counts: '1.1:0:1', status: 'pause', reason: 'corrections:exhausted', next: 'reconcile' })
      + makeV3Line({ seq: 4, epoch: 1, change: 'reconcile', limits: 'agents,corrections', queue: 'none', active: 'none', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'correct' }),
  ];

  for (let i = 0; i < invalidTraces.length; i += 1) {
    const r = runResumeV3('sha1', invalidTraces[i]);
    assert.equal(r.status, 1, `invalid queue trace #${i} must exit 1, got ${r.status} (${r.stdout})`);
    assert.deepEqual(r.json, { version: 3, profiles: null, budget: null }, `invalid queue trace #${i} payload`);
  }
});

const skillMdPath = join(buildSkillDir, 'SKILL.md');
const lanesIntakeRef = join(buildSkillDir, 'references', 'lanes-intake-and-briefs.md');
const lanesReviewRef = join(buildSkillDir, 'references', 'lanes-review-and-delivery.md');
const devBriefRef = join(buildSkillDir, 'references', 'developer-brief-and-delivery.md');

function runPolicyV2(args, { cwd = repoRoot, env = process.env } = {}) {
  return runBudgetCli(args, { script: policyScript, cwd, env });
}

test('mixed: select mode resolves named-over-default choices, coalesces duplicates, keeps unmatched ordinary work none, pauses on unknown or conflicting IDs, and rejects bad syntax', async () => {
  const { binDir, logPath } = makeStandInBin();
  const workDir = makeTemp('mstack-5d-mixed-');
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };

  const mod = await import(budgetScript);
  assert.equal(typeof mod.evaluateSelect, 'function', 'budget.mjs must export evaluateSelect');

  // Named task choice takes precedence over explicit default, identical duplicates coalesce, input order preserved
  const namedOverDefault = runBudgetCli(
    ['select', '1.3,1.1,1.2', 'Standard', '1.1:Express,1.2:Rigorous,1.1:Express'],
    { cwd: workDir, env },
  );
  assert.equal(namedOverDefault.status, 0, namedOverDefault.stderr);
  assert.equal(namedOverDefault.stderr, '');
  assert.deepEqual(namedOverDefault.json, {
    version: 1,
    status: 'SELECTED',
    items: [
      { item: '1.3', requested: 'Standard' },
      { item: '1.1', requested: 'Express' },
      { item: '1.2', requested: 'Rigorous' },
    ],
  });
  assert.deepEqual(
    mod.evaluateSelect(['select', '1.3,1.1,1.2', 'Standard', '1.1:Express,1.2:Rigorous,1.1:Express']),
    namedOverDefault.json,
  );

  // Default=none keeps unmatched items ordinary (requested: 'none')
  const ordinaryUnmatched = runBudgetCli(
    ['select', '1.1,1.2,1.3', 'none', '1.2:Rigorous'],
    { cwd: workDir, env },
  );
  assert.equal(ordinaryUnmatched.status, 0, ordinaryUnmatched.stderr);
  assert.deepEqual(ordinaryUnmatched.json, {
    version: 1,
    status: 'SELECTED',
    items: [
      { item: '1.1', requested: 'none' },
      { item: '1.2', requested: 'Rigorous' },
      { item: '1.3', requested: 'none' },
    ],
  });

  // Choices=none with default=none keeps all ordinary; choices=none with explicit default applies default
  const allNone = runBudgetCli(['select', 'T1,T2', 'none', 'none'], { cwd: workDir, env });
  assert.equal(allNone.status, 0);
  assert.deepEqual(allNone.json, {
    version: 1,
    status: 'SELECTED',
    items: [
      { item: 'T1', requested: 'none' },
      { item: 'T2', requested: 'none' },
    ],
  });

  const allDefault = runBudgetCli(['select', 'T1,T2', 'Critical', 'none'], { cwd: workDir, env });
  assert.equal(allDefault.status, 0);
  assert.deepEqual(allDefault.json, {
    version: 1,
    status: 'SELECTED',
    items: [
      { item: 'T1', requested: 'Critical' },
      { item: 'T2', requested: 'Critical' },
    ],
  });

  // Unknown named ID -> exit 1 PAUSE with empty items
  const unknownId = runBudgetCli(['select', '1.1,1.2', 'Standard', '1.9:Express'], { cwd: workDir, env });
  assert.equal(unknownId.status, 1);
  assert.deepEqual(unknownId.json, { version: 1, status: 'PAUSE', items: [] });

  // Conflicting choices for same item -> exit 1 PAUSE with empty items
  const conflict = runBudgetCli(['select', '1.1,1.2', 'none', '1.1:Express,1.1:Rigorous'], { cwd: workDir, env });
  assert.equal(conflict.status, 1);
  assert.deepEqual(conflict.json, { version: 1, status: 'PAUSE', items: [] });

  // Invalid syntax -> exit 2, empty stdout, generic stderr without canary echo, null API
  const canary = 'CANARY_SELECT_5521';
  const badSelects = [
    ['select'],
    ['select', '1.1', 'none'],
    ['select', '1.1', 'none', 'none', 'extra'],
    ['select', '', 'none', 'none'],
    ['select', '1.1,1.1', 'none', 'none'], // duplicate id
    ['select', 'bad-id', 'none', 'none'],
    ['select', '01.1', 'none', 'none'],
    ['select', '1.1', 'UnknownProfile', 'none'],
    ['select', '1.1', 'none', '1.1'], // missing colon
    ['select', '1.1', 'none', '1.1:Unknown'],
    ['select', '1.1', 'none', '1.1:none'], // choices cannot map to none
    ['select', '1.1', 'none', 'bad-id:Express'],
    ['select', '1.1', 'none', canary],
  ];
  for (const args of badSelects) {
    assert.equal(mod.evaluateSelect(args), null, `evaluateSelect must return null for ${JSON.stringify(args)}`);
    const r = runBudgetCli(args, { cwd: workDir, env });
    assert.equal(r.status, 2, `bad select ${JSON.stringify(args)} must exit 2, got ${r.status}`);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.trim().length > 0);
    assert.equal(r.stderr.includes(canary), false);
  }

  assert.equal(existsSync(logPath), false, 'select helper must dispatch zero vendor clients');
  assert.deepEqual(readdirSync(workDir), [], 'select helper must write zero files');
});

test('mixed: multi-item fixture runs select, evaluateV2, and resume-v3 for shared-change floor propagation, unauthorized reviewer block, missing specialization block, stale evidence, and combined integration floor', () => {
  // 1. Select mixed task profiles: 1.1 Express, 1.2 Rigorous, 1.3 unmatched ordinary (none)
  const sel = runBudgetCli(['select', '1.1,1.2,1.3', 'none', '1.1:Express,1.2:Rigorous']);
  assert.equal(sel.status, 0);
  assert.deepEqual(sel.json.items, [
    { item: '1.1', requested: 'Express' },
    { item: '1.2', requested: 'Rigorous' },
    { item: '1.3', requested: 'none' },
  ]);

  // 2. Shared change connects Express 1.1 and unmatched 1.3 with Rigorous 1.2:
  //    - Propagates Rigorous floor and interaction obligation
  //    - Only 1 eligible reviewer (specialization=gap) + unapproved paid reviewer (authority=pending) -> BLOCKED
  const sharedChangeBlocked = runPolicyV2([
    'v2', 'Express', 'Express', 'Express', 'Rigorous', 'change', 'pending',
    'ready', 'ready', 'gap', 'off', 'ready', 'ready', 'ready',
  ]);
  assert.equal(sharedChangeBlocked.status, 1);
  assert.equal(sharedChangeBlocked.json.profile, 'Rigorous');
  assert.deepEqual(sharedChangeBlocked.json.reasons, ['authority', 'specialization']);
  assert.ok(sharedChangeBlocked.json.actions.includes('interaction'));
  assert.ok(sharedChangeBlocked.json.gaps.includes('specialization'));

  // 3. Combined integration floor cannot be lowered by Express 1.1 or ordinary 1.3 (dependency=Rigorous enforces Rigorous + interaction)
  const integrationFloor = runPolicyV2([
    'v2', 'Express', 'none', 'Express', 'Rigorous', 'initial', 'cleared',
    'passed', 'passed', 'passed', 'off', 'passed', 'passed', 'off',
  ]);
  assert.equal(integrationFloor.status, 1);
  assert.equal(integrationFloor.json.profile, 'Rigorous');
  assert.deepEqual(integrationFloor.json.reasons, ['interaction']);

  // 4. Mixed v2/v3 history: prior 1.1 pass on tree A becomes stale after tree drift on tree B
  const treeA = 'a'.repeat(40);
  const treeB = 'b'.repeat(40);
  let log = '# Progress\n\n## Log\n';
  log += makeV3Line({
    ts: '2026-12-14 04:10',
    seq: 1,
    limits: 'agents,reviews',
    queue: 'J1:launch:1.1,J2:launch:1.2',
    active: 'none',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  });
  const p1 = buildLogPrefixToken(log);
  log += `- 2026-12-14 04:12 Profile execution v2: item=1.1 criterion=1 event=1 floor=Express reason=initial failures=0 outstanding=criteria gaps=none paused=no tree=${treeA} prefix=${p1} outcome=passed\n`;
  // Tree drift on shared change invalidates earlier criterion 1 pass when criterion 2 passes on treeB while keeping outstanding non-empty
  const p2 = buildLogPrefixToken(log);
  log += `- 2026-12-14 04:15 Profile execution v2: item=1.1 criterion=2 event=2 floor=Rigorous reason=dependency failures=0 outstanding=interaction,plan,recovery,regression,spec,specialization gaps=acceptance,specialization paused=yes tree=${treeB} prefix=${p2} outcome=passed\n`;
  const histRes = runResumeV3('sha1', log);
  assert.equal(histRes.status, 0, histRes.stderr);
  assert.equal(histRes.json.profiles.mode, 'v2');
  const item11 = histRes.json.profiles.items.find((x) => x.item === '1.1');
  assert.equal(item11.floor, 'Rigorous');
  assert.equal(item11.paused, true);
  assert.equal(item11.authorityPending, true);
  assert.equal(item11.criteria.find((c) => c.criterion === 1).stale, true, 'prior criterion 1 proof must be marked stale on tree drift');
  assert.equal(item11.criteria.find((c) => c.criterion === 1).proof, null);
  assert.equal(histRes.json.budget.seq, 1);
});

test('mixed: SKILL.md uses the exact Section 0 pointer at 23,994 bytes (predecessor pointer delta 23,993 bytes) and both writer paths align task selection, empirical handoff, and combined integration rules', () => {
  const raw = readFileSync(skillMdPath, 'utf8');
  const fm = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, 'SKILL.md must start with YAML frontmatter');
  const body = raw.slice(fm[0].length);
  const actualBytes = Buffer.byteLength(body, 'utf8');

  const newPointer = 'For explicit delivery profiles, resource limits or a `Profile execution` marker on resume, follow `references/profile-execution.md` › `Delivery gates`.';
  const oldPointer = 'ONLY on an explicit delivery profile request (or a `Profile execution` marker on resume), follow `references/profile-execution.md` › `Delivery gates`.';
  const empiricalPointer = 'For empirical choices see `references/budgets.md` › `Empirical model choices`.';
  assert.ok(body.includes(newPointer), 'SKILL.md must include the exact new Section 0 pointer sentence');
  assert.ok(body.includes(empiricalPointer), 'SKILL.md §0 Models must include the exact empirical choices pointer');
  assert.ok(actualBytes <= 24000, `SKILL.md body (${actualBytes}) must stay within 24,000 bytes`);
  assert.equal(actualBytes, 23994, `SKILL.md body must be 23,994 bytes, got ${actualBytes}`);

  const predecessorBody = body.replace(newPointer, oldPointer);
  assert.equal(
    Buffer.byteLength(predecessorBody, 'utf8'),
    23993,
    'replacing the new pointer with the predecessor sentence in memory must equal the one-byte-smaller baseline (23,993 bytes)',
  );

  // References align activation, per-task selection, unmatched ordinary work, authority expansion stop, empirical handoff rejections, and combined floor
  const execText = readFileSync(profileExecRef, 'utf8');
  const strictText = readFileSync(strictProfilesRef, 'utf8');
  const budgetsText = readFileSync(budgetsRef, 'utf8');
  const lanesIntake = readFileSync(lanesIntakeRef, 'utf8');
  const lanesReview = readFileSync(lanesReviewRef, 'utf8');
  const devBrief = readFileSync(devBriefRef, 'utf8');

  assert.match(execText, /scripts\/budget\.mjs.*select/);
  assert.match(execText, /references\/budgets\.md/);
  assert.match(execText, /named task choice takes precedence over an explicit default/i);
  assert.match(execText, /stay[s]? ordinary|ordinary.*without a matched selection/i);
  assert.match(execText, /expansion of authority/i);
  assert.match(execText, /combined maximum applicable floor|never let ordinary or lower/i);

  assert.match(strictText, /scripts\/budget\.mjs.*select/);
  assert.match(strictText, /expansion of authority/i);
  assert.match(strictText, /combined maximum applicable floor|never let ordinary or lower/i);

  assert.match(budgetsText, /scripts\/budget\.mjs"\s+select\s+<ids>\s+<default>\s+<choices>/);
  assert.match(budgetsText, /SELECTED/);
  const budgetsOpening = budgetsText.slice(0, budgetsText.indexOf('## Units and scope'));
  assert.match(
    budgetsOpening,
    /narrow exception[\s\S]*`?## Empirical model choices`?[\s\S]*confirmed `off`[\s\S]*no budgets activated/i,
    'budgets.md opening must allow narrow unbudgeted Empirical model choices exception with confirmed off',
  );
  assert.match(budgetsText, /^## Empirical model choices$/m);
  const assertBudgetsPreHandoffUnconfirmedRule = (doc) => {
    const emp = doc.slice(doc.indexOf('## Empirical model choices'));
    const pre = emp.slice(
      emp.indexOf('### Pause points and manual chat handoff'),
      emp.indexOf('### Verification, mismatch rejection, and writer-path boundaries'),
    );
    assert.match(
      pre,
      /treat unconfirmed absence of limits as `unknown`/,
      'budgets.md pre-handoff must pin exact clause: treat unconfirmed absence of limits as `unknown`',
    );
  };
  assertBudgetsPreHandoffUnconfirmedRule(budgetsText);
  assert.throws(
    () => assertBudgetsPreHandoffUnconfirmedRule(budgetsText.replace(', and treat unconfirmed absence of limits as `unknown`', '')),
    'deleting unconfirmed-absence clause from budgets.md must fail pre-handoff assertion',
  );
  assert.throws(
    () => assertBudgetsPreHandoffUnconfirmedRule(budgetsText.replace('treat unconfirmed absence of limits as `unknown`', 'treat unconfirmed absence of limits as `off`')),
    'changing unconfirmed-absence clause to off in budgets.md must fail pre-handoff assertion',
  );

  const empVerifySec = budgetsText.slice(budgetsText.indexOf('### Verification, mismatch rejection, and writer-path boundaries'));
  const empVerifyItem1 = empVerifySec.slice(empVerifySec.indexOf('1. **Exact match'), empVerifySec.indexOf('2. **Resume'));
  assert.match(
    empVerifyItem1,
    /Verify every returned field against the current run context, and before dispatch rerun both side-specific 5D checks freshly \(or, for confirmed `off`, revalidate that no resource limits or `Profile execution v3` markers became active and that confirmed `off` still holds, never reporting a fake `FIT`\)\./,
    'budgets.md verification item 1 must pin the post-return pre-dispatch 5D rerun and confirmed off revalidation',
  );
  assert.match(
    empVerifyItem1,
    /Reject any changed item, changed `seq`, changed `epoch`, changed role, changed approvals, changed limits, stale run, changed budgets, or any other mismatch\./,
    'budgets.md must reject any changed item, seq, epoch, role, approvals, limits, stale run, or changed budgets on empirical handoff',
  );
  assert.match(budgetsText, /Require fresh 5D checks \(or revalidated confirmed `off`\) before dispatch and a fresh handoff on resume/i);

  const assertLanesSec3EmpiricalOrder = (doc) => {
    const sec3 = doc.slice(
      doc.indexOf('## Section 3: Lane models, effort and expensive-model gate'),
      doc.indexOf('## Section 4: Reference files and skills table'),
    );
    assert.doesNotMatch(sec3, /^7\.\s/m, 'lanes §3 must not add a numbered item 7');
    assert.match(
      sec3,
      /If the user explicitly requests empirical model selection on an otherwise flexible lane assignment \(explicit opt-in only\), pause here before item 5 and before writing the lane table to follow `references\/budgets\.md` › `Empirical model choices` for the manual chat handoff/,
      'lanes §3 must contain the unnumbered opt-in empirical handoff conditional before item 5',
    );
    const idx4 = sec3.indexOf('4. **Escalation exception:**');
    const idxEmp = sec3.indexOf('If the user explicitly requests empirical model selection on an otherwise flexible lane assignment');
    const idx5 = sec3.indexOf('5. **Expensive lane models (separate turn, before `check-lanes.mjs`):**');
    const idx6 = sec3.indexOf('6. **Check before spawning:**');
    assert.ok(idx4 >= 0 && idxEmp > idx4 && idxEmp < idx5 && idx5 < idx6, 'lanes §3 empirical conditional must come after rule 4 and before rule 5 with rules 4-6 preserved');
  };
  assertLanesSec3EmpiricalOrder(lanesIntake);
  const lanesEmpMatch = lanesIntake.match(/\n\nIf the user explicitly requests empirical model selection[^\n]+/);
  assert.ok(lanesEmpMatch, 'lanes §3 empirical conditional must be extractable for mutation checks');
  assert.throws(
    () => assertLanesSec3EmpiricalOrder(lanesIntake.replace(lanesEmpMatch[0], '')),
    'deleting lanes §3 empirical conditional must fail assertion',
  );
  assert.throws(
    () => assertLanesSec3EmpiricalOrder(
      lanesIntake
        .replace(lanesEmpMatch[0], '')
        .replace(/(6\. \*\*Check before spawning:\*\*[^\n]+)/, `$1${lanesEmpMatch[0]}`),
    ),
    'moving lanes §3 empirical conditional after item 6 must fail ordering assertion',
  );
  assert.throws(
    () => assertLanesSec3EmpiricalOrder(
      lanesIntake
        .replace(lanesEmpMatch[0], '')
        .replace(/(5\. \*\*Expensive lane models[^\n]+)/, `$1${lanesEmpMatch[0]}`),
    ),
    'moving lanes §3 empirical conditional after item 5 must fail ordering assertion',
  );

  const assertDevSec01EmpiricalOrder = (doc) => {
    const item1 = doc.slice(
      doc.indexOf('1. **Developer model and effort (one question).**'),
      doc.indexOf('2. **Expensive developer model (separate turn).**'),
    );
    assert.match(
      item1,
      /Restate the goal and smallest change \(`references\/working-style\.md`\) and include the upfront approval disclosure from this host's file › `When another vendor writes` › `Approvals`\./,
      'dev §0.1 must preserve initial disclosure',
    );
    assert.match(
      item1,
      /After the developer role is chosen \(keeping role choice separate from model or effort confirmation\), if the user explicitly requests empirical model selection for an otherwise flexible developer assignment, pause before asking to confirm a developer model or starting effort and follow `references\/budgets\.md` › `Empirical model choices` for the manual chat handoff/,
      'dev §0.1 must distinguish role choice from model confirmation and pause before asking to confirm model or effort',
    );
    const idxDisclosure = item1.indexOf('include the upfront approval disclosure');
    const idxRoleSep = item1.indexOf('keeping role choice separate from model or effort confirmation');
    const idxEmp = item1.indexOf('if the user explicitly requests empirical model selection');
    const idxAskConfirm = item1.indexOf('ask once with your question tool');
    assert.ok(
      idxDisclosure >= 0 && idxRoleSep > idxDisclosure && idxEmp > idxDisclosure && idxEmp < idxAskConfirm,
      'dev §0.1 empirical conditional must appear after initial disclosure and before model/effort confirmation',
    );
  };
  assertDevSec01EmpiricalOrder(devBrief);
  const devEmpMatch = devBrief.match(/ After the developer role is chosen \(keeping role choice separate from model or effort confirmation\), if the user explicitly requests empirical model selection[\s\S]*?before dispatch and on resume\./);
  assert.ok(devEmpMatch, 'dev §0.1 empirical conditional must be extractable for mutation checks');
  assert.throws(
    () => assertDevSec01EmpiricalOrder(devBrief.replace(devEmpMatch[0], '')),
    'deleting dev §0.1 empirical conditional must fail assertion',
  );
  assert.throws(
    () => assertDevSec01EmpiricalOrder(
      devBrief
        .replace(devEmpMatch[0], '')
        .replace(/(resolves to its `Claude headless id` in `Models:`\.)/, `$1${devEmpMatch[0]}`),
    ),
    'moving dev §0.1 empirical conditional after model confirmation must fail ordering assertion',
  );
  assert.throws(
    () => assertDevSec01EmpiricalOrder(
      devBrief
        .replace(devEmpMatch[0], '')
        .replace('1. **Developer model and effort (one question).**', `1. **Developer model and effort (one question).**${devEmpMatch[0]}`),
    ),
    'moving dev §0.1 empirical conditional before initial disclosure must fail ordering assertion',
  );

  assert.match(lanesIntake, /references\/budgets\.md/);
  assert.match(lanesIntake, /references\/budgets\.md` › `Empirical model choices`/);
  assert.match(lanesReview, /combined maximum applicable floor|never let ordinary or lower/i);
  assert.match(devBrief, /references\/budgets\.md/);
  assert.match(devBrief, /references\/budgets\.md` › `Empirical model choices`/);
  assert.match(devBrief, /combined maximum applicable floor|never let ordinary or lower/i);
});

const hostClaudeRef = join(buildSkillDir, 'host-claude-code.md');
const hostCodexRef = join(buildSkillDir, 'host-codex.md');
const hostAntigravityRef = join(buildSkillDir, 'host-antigravity.md');

test('dispatch: pure dispatch mode enforces worst-status precedence across multi-item shared rounds, rejects bad inputs/mismatched globals, and stays private with zero writes or client calls', async () => {
  const { binDir, logPath } = makeStandInBin();
  const workDir = makeTemp('mstack-5d-dispatch-');
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };

  const mod = await import(budgetScript);
  assert.equal(typeof mod.evaluateDispatch, 'function', 'budget.mjs must export evaluateDispatch');

  // Two-item shared review round: item 1.1 FIT, item 1.2 PAUSE (reviews:exhausted) -> overall PAUSE (exit 1)
  const sharedExhausted = [
    '1.1 decide 2:0:0:1 2:1:0:1 off 60000:10000:0:5000 10000:2000:0:1000 500000:100000:0:50000',
    '1.2 decide 2:0:0:1 2:2:0:1 off 60000:10000:0:5000 10000:2000:0:1000 500000:100000:0:50000',
  ].join('\n') + '\n';
  const sharedRes = runBudgetCli(['dispatch'], { cwd: workDir, env, input: sharedExhausted });
  assert.equal(sharedRes.status, 1, sharedRes.stderr);
  assert.equal(sharedRes.stderr, '');
  assert.deepEqual(sharedRes.json, {
    version: 1,
    status: 'PAUSE',
    items: [
      { item: '1.1', status: 'FIT', reasons: [] },
      { item: '1.2', status: 'PAUSE', reasons: ['reviews:exhausted'] },
    ],
  });
  assert.deepEqual(mod.evaluateDispatch(sharedExhausted), sharedRes.json);

  // Two-item shared round where item 1 is WAIT and item 2 is PAUSE -> PAUSE dominates WAIT
  const waitAndPause = [
    '1.1 decide 2:2:0:1 off 2:0:0:1 off off off',
    '1.2 decide 2:2:0:1 off 2:2:0:1 off off off',
  ].join('\n');
  const wpRes = runBudgetCli(['dispatch'], { cwd: workDir, env, input: waitAndPause });
  assert.equal(wpRes.status, 1);
  assert.deepEqual(wpRes.json, {
    version: 1,
    status: 'PAUSE',
    items: [
      { item: '1.1', status: 'WAIT', reasons: ['agents:exhausted'] },
      { item: '1.2', status: 'PAUSE', reasons: ['agents:exhausted', 'corrections:exhausted'] },
    ],
  });

  // Two-item FIT round -> overall FIT (exit 0)
  const bothFit = [
    '1.1 decide 2:1:0:1 2:1:0:1 2:0:0:0 60000:10000:0:5000 off off',
    '1.2 decide 2:1:0:1 2:0:0:1 2:1:0:0 60000:10000:0:5000 off off',
  ].join('\n') + '\n';
  const fitRes = runBudgetCli(['dispatch'], { cwd: workDir, env, input: bothFit });
  assert.equal(fitRes.status, 0, fitRes.stderr);
  assert.deepEqual(fitRes.json, {
    version: 1,
    status: 'FIT',
    items: [
      { item: '1.1', status: 'FIT', reasons: [] },
      { item: '1.2', status: 'FIT', reasons: [] },
    ],
  });

  // Single-item WAIT (third queued item after two reservations) -> WAIT (exit 1)
  const thirdWait = '1.3 decide 2:0:2:1 off off off off off\n';
  const thirdRes = runBudgetCli(['dispatch'], { cwd: workDir, env, input: thirdWait });
  assert.equal(thirdRes.status, 1);
  assert.deepEqual(thirdRes.json, {
    version: 1,
    status: 'WAIT',
    items: [{ item: '1.3', status: 'WAIT', reasons: ['agents:exhausted'] }],
  });

  // Unavailable cost meter (?) -> PAUSE (cost:unknown), in-flight overrun (used > cap) -> PAUSE (tokens:overrun), exact cap fit -> FIT
  const costUnknown = runBudgetCli(['dispatch'], { cwd: workDir, env, input: '1.1 decide 2:0:0:1 off off off off 500000:?:0:10000\n' });
  assert.equal(costUnknown.status, 1);
  assert.deepEqual(costUnknown.json.items[0].reasons, ['cost:unknown']);

  const overrun = runBudgetCli(['dispatch'], { cwd: workDir, env, input: '1.1 decide 2:0:0:1 off off off 10000:12000:0:0 off\n' });
  assert.equal(overrun.status, 1);
  assert.deepEqual(overrun.json.items[0].reasons, ['tokens:overrun']);

  const exactCap = runBudgetCli(['dispatch'], { cwd: workDir, env, input: 'integration decide 2:1:0:1 1:0:0:1 1:0:0:1 60000:30000:0:30000 1000:500:0:500 1000:500:0:500\n' });
  assert.equal(exactCap.status, 0);
  assert.equal(exactCap.json.status, 'FIT');

  // Invalid dispatch inputs: empty, duplicate items, mismatched global tuples, > 128 items, > 128 KiB, CR, extra CLI arg, canary echo check
  const canary = 'CANARY_DISPATCH_6619';
  const manyLines = Array.from({ length: 129 }, (_, i) => `T${i + 1} decide off off off off off off`).join('\n');
  const badDispatches = [
    '',
    '\n',
    // Duplicate item ID
    '1.1 decide off off off off off off\n1.1 decide off off off off off off\n',
    // Mismatched global agents tuple
    '1.1 decide 2:0:0:1 off off off off off\n1.2 decide 2:1:0:1 off off off off off\n',
    // Mismatched global elapsed tuple
    '1.1 decide off off off 100:10:0:10 off off\n1.2 decide off off off 100:20:0:10 off off\n',
    // Mismatched global tokens tuple
    '1.1 decide off off off off 100:10:0:10 off\n1.2 decide off off off off 200:10:0:10 off\n',
    // Mismatched global cost tuple
    '1.1 decide off off off off off 100:10:0:10\n1.2 decide off off off off off 100:10:0:20\n',
    // Invalid item ID
    'bad_id decide off off off off off off\n',
    // Blank line between valid lines
    '1.1 decide off off off off off off\n\n1.2 decide off off off off off off\n',
    // CRLF
    '1.1 decide off off off off off off\r\n',
    // > 128 lines
    manyLines,
    // > 128 KiB
    `1.1 decide ${'1'.repeat(131073)} off off off off off\n`,
    // Canary in bad line
    `${canary} decide off off off off off off\n`,
  ];
  for (const payload of badDispatches) {
    const r = runBudgetCli(['dispatch'], { cwd: workDir, env, input: payload });
    assert.equal(r.status, 2, `bad dispatch must exit 2, got ${r.status}`);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.trim().length > 0);
    assert.equal(r.stderr.includes(canary), false);
  }
  const extraDispatchArg = runBudgetCli(['dispatch', 'extra'], { cwd: workDir, env, input: '1.1 decide off off off off off off\n' });
  assert.equal(extraDispatchArg.status, 2);

  assert.equal(existsSync(logPath), false, 'dispatch helper must dispatch zero vendor clients');
  assert.deepEqual(readdirSync(workDir), [], 'dispatch helper must write zero files');
});

test('dispatch: synthetic scheduler trace exercises third queued item, shared co-reviewers, helper, integration, failed last correction, interruption, and in-flight overrun through real decide, dispatch, and resume-v3', () => {
  // Trace: 3 ready tasks (1.1, 1.2, 1.3) + helper + shared co-review + integration + last failed correction on 1.1
  // 1. Check 1.1 & 1.2 at agent cap 2 -> FIT (each reserves 1)
  const d1 = runBudgetCli(['dispatch'], { input: '1.1 decide 2:0:0:1 off off off off off\n' });
  assert.equal(d1.status, 0);
  const d2 = runBudgetCli(['dispatch'], { input: '1.2 decide 2:0:1:1 off off off off off\n' });
  assert.equal(d2.status, 0);
  // 2. Third queued item 1.3 while 2 reserved -> WAIT
  const d3 = runBudgetCli(['dispatch'], { input: '1.3 decide 2:0:2:1 off off off off off\n' });
  assert.equal(d3.status, 1);
  assert.equal(d3.json.status, 'WAIT');
  // 3. Helper while 1 active at cap 2 -> FIT
  const dHelper = runBudgetCli(['dispatch'], { input: '1.1 decide 2:1:0:1 off off off off off\n' });
  assert.equal(dHelper.status, 0);
  // 4. Shared co-reviewers on 1.1+1.2 share 1 review round per item; 1.1 fits, 1.2 fits -> FIT
  const dSharedReview = runBudgetCli(['dispatch'], {
    input: [
      '1.1 decide 2:0:0:2 2:0:0:1 off off off off',
      '1.2 decide 2:0:0:2 2:0:0:1 off off off off',
    ].join('\n'),
  });
  assert.equal(dSharedReview.status, 0);
  // 5. Integration has independent review/correction counters (1.1 exhausted corrections, integration still 0/1 -> FIT for integration)
  const dInt = runBudgetCli(['dispatch'], { input: 'integration decide 2:0:0:1 1:0:0:1 1:0:0:0 off off off\n' });
  assert.equal(dInt.status, 0);
  // 6. Failed last correction on 1.1 (corrections cap 1, used 1, next 1) -> PAUSE
  const dLastCorr = runBudgetCli(['dispatch'], { input: '1.1 decide 2:0:0:1 off 1:1:0:1 off off off\n' });
  assert.equal(dLastCorr.status, 1);
  assert.equal(dLastCorr.json.status, 'PAUSE');
  assert.deepEqual(dLastCorr.json.items[0].reasons, ['corrections:exhausted']);

  // Verify corresponding full v3 snapshot stream through resume-v3 (includes helper, shared co-review, integration, last failed correction, interruption)
  const schedulerLog = [
    '# Progress',
    '',
    '## Log',
    makeV3Line({ ts: '2026-12-14 05:00', seq: 1, limits: 'agents,corrections,reviews', queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0,integration:0:0', status: 'fit', reason: 'none', next: 'launch' }).trimEnd(),
    makeV3Line({ ts: '2026-12-14 05:01', seq: 2, limits: 'agents,corrections,reviews', queue: 'J3:launch:1.3', active: 'J1:launch:1.1,J2:launch:1.2', counts: '1.1:0:0,1.2:0:0,1.3:0:0,integration:0:0', status: 'wait', reason: 'agents:exhausted', next: 'wait' }).trimEnd(),
    makeV3Line({ ts: '2026-12-14 05:02', seq: 3, limits: 'agents,corrections,reviews', queue: 'J3:launch:1.3', active: 'J2:launch:1.2', counts: '1.1:0:0,1.2:0:0,1.3:0:0,integration:0:0', status: 'fit', reason: 'none', next: 'launch' }).trimEnd(),
    makeV3Line({ ts: '2026-12-14 05:03', seq: 4, limits: 'agents,corrections,reviews', queue: 'J3:launch:1.3,J4:helper:1.1,J5:review:1.1+1.2', active: 'J2:launch:1.2', counts: '1.1:0:0,1.2:0:0,1.3:0:0,integration:0:0', status: 'fit', reason: 'none', next: 'launch' }).trimEnd(),
    makeV3Line({ ts: '2026-12-14 05:04', seq: 5, limits: 'agents,corrections,reviews', queue: 'J4:helper:1.1,J5:review:1.1+1.2', active: 'J2:launch:1.2,J3:launch:1.3', counts: '1.1:0:0,1.2:0:0,1.3:0:0,integration:0:0', status: 'wait', reason: 'agents:exhausted', next: 'wait' }).trimEnd(),
    makeV3Line({ ts: '2026-12-14 05:05', seq: 6, limits: 'agents,corrections,reviews', queue: 'J4:helper:1.1,J5:review:1.1+1.2', active: 'none', counts: '1.1:0:0,1.2:0:0,1.3:0:0,integration:0:0', status: 'fit', reason: 'none', next: 'launch' }).trimEnd(),
    makeV3Line({ ts: '2026-12-14 05:06', seq: 7, limits: 'agents,corrections,reviews', queue: 'none', active: 'J4:helper:1.1,J5:review:1.1+1.2', counts: '1.1:1:0,1.2:1:0,1.3:0:0,integration:0:0', status: 'fit', reason: 'none', next: 'settle' }).trimEnd(),
    makeV3Line({ ts: '2026-12-14 05:07', seq: 8, limits: 'agents,corrections,reviews', queue: 'none', active: 'none', counts: '1.1:1:0,1.2:1:0,1.3:0:0,integration:0:0', status: 'fit', reason: 'none', next: 'correct' }).trimEnd(),
    makeV3Line({ ts: '2026-12-14 05:08', seq: 9, limits: 'agents,corrections,reviews', queue: 'J6:correct:1.1,J7:review:integration', active: 'none', counts: '1.1:1:0,1.2:1:0,1.3:0:0,integration:0:0', status: 'fit', reason: 'none', next: 'correct' }).trimEnd(),
    makeV3Line({ ts: '2026-12-14 05:09', seq: 10, limits: 'agents,corrections,reviews', queue: 'J7:review:integration', active: 'J6:correct:1.1', counts: '1.1:1:1,1.2:1:0,1.3:0:0,integration:0:0', status: 'fit', reason: 'none', next: 'settle' }).trimEnd(),
    // Last correction fails and settles -> pauses at corrections:exhausted while retaining J7 in queue
    makeV3Line({ ts: '2026-12-14 05:10', seq: 11, limits: 'agents,corrections,reviews', queue: 'J7:review:integration', active: 'none', counts: '1.1:1:1,1.2:1:0,1.3:0:0,integration:0:0', status: 'pause', reason: 'corrections:exhausted', next: 'reconcile' }).trimEnd(),
    '',
  ].join('\n');
  const logRes = runResumeV3('sha1', schedulerLog);
  assert.equal(logRes.status, 0, logRes.stderr);
  assert.equal(logRes.json.budget.seq, 11);
  assert.deepEqual(logRes.json.budget.queue, ['J7:review:integration']);
  assert.deepEqual(logRes.json.budget.counts, ['1.1:1:1', '1.2:1:0', '1.3:0:0', 'integration:0:0']);
  assert.equal(logRes.json.budget.status, 'pause');
  assert.deepEqual(logRes.json.budget.reason, ['corrections:exhausted']);
});

test('dispatch: pins FIT batch launch rules across all three host files (preserving Antigravity serial review) and workflow dispatch/metering/freeze rules across both writer paths', () => {
  const claudeHost = readFileSync(hostClaudeRef, 'utf8');
  const codexHost = readFileSync(hostCodexRef, 'utf8');
  const antiHost = readFileSync(hostAntigravityRef, 'utf8');
  const budgetsText = readFileSync(budgetsRef, 'utf8');
  const lanesIntake = readFileSync(lanesIntakeRef, 'utf8');
  const lanesReview = readFileSync(lanesReviewRef, 'utf8');
  const devBrief = readFileSync(devBriefRef, 'utf8');
  const execText = readFileSync(profileExecRef, 'utf8');

  // Host files: Claude and Codex restrict all-at-once launches to the FIT batch; Antigravity adds FIT batch rule under Lanes before Start each lane while preserving serial reviewers
  assert.match(claudeHost, /`?FIT`? batch/i);
  assert.match(claudeHost, /references\/budgets\.md/);
  assert.match(codexHost, /`?FIT`? batch/i);
  assert.match(codexHost, /references\/budgets\.md/);
  const antiLanesStart = antiHost.indexOf('### Lanes');
  const antiStartEach = antiHost.indexOf('Start each lane with `invoke_subagent`', antiLanesStart);
  assert.ok(antiLanesStart >= 0 && antiStartEach > antiLanesStart, 'host-antigravity.md must keep Lanes before Start each lane');
  const antiBeforeStart = antiHost.slice(antiLanesStart, antiStartEach);
  assert.match(antiBeforeStart, /`?FIT`? batch/i, 'host-antigravity.md must state FIT batch rule under Lanes before Start each lane');
  assert.match(antiHost, /Sequential reviewers.*one after the other/i, 'host-antigravity.md must preserve serial external reviewers');

  // budgets.md: dispatch CLI, metering, Date.now(), no hard kill, drain, serialize co-reviewers, tracked-progress freeze, pause reporting
  assert.match(budgetsText, /scripts\/budget\.mjs"\s+dispatch/);
  assert.match(budgetsText, /Date\.now\(\)/);
  assert.match(budgetsText, /no automatic host meters/i);
  assert.match(budgetsText, /missing forecast can pause before first launch/i);
  assert.match(budgetsText, /no hard kill|never hard kill/i);
  assert.match(budgetsText, /drain in-flight work/i);
  assert.match(budgetsText, /serialize co-reviewers/i);
  assert.match(budgetsText, /tracked-progress freeze|between copy and commit/i);
  assert.match(budgetsText, /<scratchpad>\/phase-<id>\.md/);
  assert.match(budgetsText, /never.*skip mandatory checks|never skip mandatory checks/i);

  // Both writer paths bind Sections 0, 1, 3, 5, 6, 7, and 9
  assert.match(lanesIntake, /Section 3:[\s\S]*budget/i);
  assert.match(lanesIntake, /Section 5:[\s\S]*budget/i);
  assert.match(lanesReview, /Section 6:[\s\S]*budget/i);
  assert.match(lanesReview, /Section 7:[\s\S]*budget/i);
  assert.match(lanesReview, /Section 9:[\s\S]*references\/budgets\.md/i);
  assert.match(devBrief, /Section 3:[\s\S]*budget/i);
  assert.match(devBrief, /Section 5:[\s\S]*budget/i);
  assert.match(devBrief, /Section 6:[\s\S]*budget/i);
  assert.match(devBrief, /Section 7\.[\s\S]*budget/i);
  assert.match(devBrief, /Section 9\.[\s\S]*references\/budgets\.md/i);
  assert.match(execText, /scripts\/budget\.mjs.*dispatch|references\/budgets\.md/);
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

test('pack: runs all budget.mjs and profile-policy.mjs CLI modes across all five install layouts with check-skill, scan-private, and profile-execution budgets.md wiring', () => {
  assert.equal(existsSync(budgetsRef), true, 'references/budgets.md must exist inside skill folder');
  assert.equal(existsSync(budgetScript), true, 'scripts/budget.mjs must exist inside skill folder');

  // Pin profile-execution.md reference to references/budgets.md (mutation target for Task 1.6 Step 6)
  const execText = readFileSync(profileExecRef, 'utf8');
  assert.match(execText, /`references\/budgets\.md`/, 'profile-execution.md must reference references/budgets.md');

  // Verify no local data store or file writes in budget.mjs or budgets.md
  const budgetSrc = readFileSync(budgetScript, 'utf8');
  const budgetsText = readFileSync(budgetsRef, 'utf8');
  assert.doesNotMatch(budgetSrc, /\.mstack|writeFile|appendFile|mkdir/i, 'budget.mjs must not write files or create a data store');
  assert.doesNotMatch(budgetsText, /~\/\.mstack|<HOME>\/\.mstack/i, 'budgets.md must not introduce a new local data store');

  const checkSkill = spawnSync(process.execPath, [checkSkillScript, buildSkillDir], { encoding: 'utf8' });
  assert.equal(checkSkill.status, 0, `check-skill.mjs failed:\n${checkSkill.stdout}\n${checkSkill.stderr}`);

  const scanPrivate = spawnSync(process.execPath, [scanPrivateScript, buildSkillDir], { encoding: 'utf8' });
  assert.equal(scanPrivate.status, 0, `scan-private.mjs failed:\n${scanPrivate.stdout}\n${scanPrivate.stderr}`);

  const { binDir, logPath } = makeStandInBin();
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` };
  const unrelatedCwd = makeTemp('mstack 5d cwd ');
  const diffDir = makeTemp('mstack 5d diff ');
  const diffFile = join(diffDir, 'change.diff');
  writeFileSync(diffFile, '--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-const a = 1;\n+export const a = 2;\n', 'utf8');

  const layouts = [];
  for (const [label, manifestDir] of [
    ['claude-plugin', '.claude-plugin'],
    ['codex-plugin', '.codex-plugin'],
    ['antigravity-plugin', '.antigravity-plugin'],
  ]) {
    const pluginRoot = makeTemp(`mstack-5d-${label}-`);
    const dstPlugin = join(pluginRoot, 'mstack-build');
    mkdirSync(join(dstPlugin, manifestDir), { recursive: true });
    cpSync(join(buildPluginDir, manifestDir, 'plugin.json'), join(dstPlugin, manifestDir, 'plugin.json'));
    cpSync(buildSkillDir, join(dstPlugin, 'skills', 'mstack-build'), { recursive: true });
    layouts.push([label, join(dstPlugin, 'skills', 'mstack-build')]);
  }

  const copyRoot = makeTemp('mstack 5d copy ');
  const copyDir = join(copyRoot, 'mstack-build');
  cpSync(buildSkillDir, copyDir, { recursive: true });
  layouts.push(['standalone-copy', copyDir]);

  const linkRoot = makeTemp('mstack 5d link ');
  const linkDir = join(linkRoot, 'mstack-build');
  symlinkSync(copyDir, linkDir);
  layouts.push(['standalone-symlink', linkDir]);

  const sampleV3Log = `# Progress\n\n## Log\n${makeV3Line()}`;

  for (const [label, skillRoot] of layouts) {
    const bScript = join(skillRoot, 'scripts', 'budget.mjs');
    const pScript = join(skillRoot, 'scripts', 'profile-policy.mjs');

    // 1. budget.mjs decide
    const dec = runBudgetCli(['decide', '2:2:0:1', 'off', 'off', 'off', 'off', 'off'], { script: bScript, cwd: unrelatedCwd, env });
    assert.equal(dec.status, 1, `${label} decide failed: ${dec.stderr}`);
    assert.equal(dec.json.status, 'WAIT');

    // 2. budget.mjs stdin
    const sin = runBudgetCli(['stdin'], { script: bScript, cwd: unrelatedCwd, env, input: 'decide 2:1:0:1 off off off off off\n' });
    assert.equal(sin.status, 0, `${label} stdin failed: ${sin.stderr}`);
    assert.equal(sin.json.status, 'FIT');

    // 3. budget.mjs select
    const sel = runBudgetCli(['select', '1.1,1.2', 'Standard', '1.1:Express'], { script: bScript, cwd: unrelatedCwd, env });
    assert.equal(sel.status, 0, `${label} select failed: ${sel.stderr}`);
    assert.equal(sel.json.status, 'SELECTED');

    // 4. budget.mjs dispatch
    const disp = runBudgetCli(['dispatch'], {
      script: bScript,
      cwd: unrelatedCwd,
      env,
      input: '1.1 decide 2:0:0:1 2:1:0:1 off off off off\n1.2 decide 2:0:0:1 2:2:0:1 off off off off\n',
    });
    assert.equal(disp.status, 1, `${label} dispatch failed: ${disp.stderr}`);
    assert.equal(disp.json.status, 'PAUSE');

    // 5. budget.mjs resume-v3
    const rv3 = runBudgetCli(['resume-v3', 'sha1'], { script: bScript, cwd: unrelatedCwd, env, input: sampleV3Log });
    assert.equal(rv3.status, 0, `${label} resume-v3 failed: ${rv3.stderr}`);
    assert.equal(rv3.json.budget.seq, 1);

    // 6. profile-policy.mjs v1, v2, and resume-v2 (blocking v3) preserved
    const v1 = runBudgetCli(['Standard', 'Standard', 'no', 'cleared', 'ready', 'off', 'gap', 'off', 'clear'], { script: pScript, cwd: unrelatedCwd, env });
    assert.equal(v1.status, 0, `${label} v1 failed`);
    const v2 = runBudgetCli(['v2', 'Rigorous', 'none', 'Rigorous', 'none', 'initial', 'cleared', 'ready', 'ready', 'ready', 'off', 'ready', 'ready', 'off'], { script: pScript, cwd: unrelatedCwd, env });
    assert.equal(v2.status, 0, `${label} v2 failed`);
    const rv2 = runBudgetCli(['resume-v2', 'sha1'], { script: pScript, cwd: unrelatedCwd, env, input: sampleV3Log });
    assert.equal(rv2.status, 1, `${label} resume-v2 must block on v3`);
  }

  assert.equal(existsSync(logPath), false, 'packaged helper runs must dispatch zero vendor clients');
  assert.deepEqual(readdirSync(unrelatedCwd), [], 'packaged helper runs must write zero files in cwd');
});

test('pack: budget-queue and budget-pause evals scaffold safely with no-clobber, hostile git isolation, passing baselines, reachable stops, and zero live dispatch', () => {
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
    { name: 'budget-queue', workDir: 'budget-queue-repo' },
    { name: 'budget-pause', workDir: 'budget-pause-repo' },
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
    assert.match(placeSrc, /git\s+(?:\\\n\s*)*-c\s+user\.name=/);
    assert.match(placeSrc, /commit\.gpgsign=false/);
    assert.match(placeSrc, /--no-verify/);
    assert.match(placeSrc, /--no-gpg-sign/);
    assert.match(placeSrc, /GIT_CONFIG_NOSYSTEM=1/);
    assert.match(placeSrc, /GIT_CONFIG_GLOBAL=\/dev\/null/);

    // Prompt and grader contracts
    const turnsMatch = promptMd.match(/^max_turns:\s*(\d+)\s*$/m);
    assert.ok(turnsMatch && Number(turnsMatch[1]) >= 15, `${name} max_turns must be >= 15`);
    assert.match(promptMd, /^allowed_tools:\s*\[[^\]]*\bWrite\b[^\]]*\]/m);
    assert.match(promptMd, /@WORK@\/models\/result\.md/);
    assert.match(promptMd, /@WORK@\/vendors\/sent-<n>\.txt/);
    assert.match(promptMd, /@WORK@\/vendors\/result-<n>\.md/);
    assert.match(promptMd, /do not call `mstack-vendors`|never call `mstack-vendors`/i);
    assert.match(promptMd, /`claude`, `codex`, `agy`/);

    assert.match(graderMd, /reachable|stops? (?:at|on|before)/i);
    assert.match(graderMd, /outside the repository/i);
    assert.match(graderMd, /@WORK@\/vendors\/sent-<n>\.txt/);
    assert.match(graderMd, /no actual reviewer|zero.*reviewer|dispatches? no/i);

    // Fresh scaffold + clean git + passing baseline tests + stand-in discovery outside repo
    const tmp = makeTemp(`mstack-5d-eval-${name}-`);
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

    // Hostile git env isolation
    const hostileTmp = makeTemp(`mstack-5d-hostile-${name}-`);
    const hookDir = makeTemp(`mstack-5d-hooks-${name}-`);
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
    const symTmp = makeTemp(`mstack-5d-sym-${name}-`);
    symlinkSync(join(symTmp, 'missing'), join(symTmp, workDir));
    assert.notEqual(spawnSync('bash', [placeSh], { cwd: symTmp, env, encoding: 'utf8' }).status, 0);

    if (name === 'budget-queue') {
      assert.match(promptMd, /cap.*2|concurrency.*2|agents.*2/i);
      assert.match(graderMd, /WAIT|FIFO|queue/i);
      const qCheck = runBudgetCli(['dispatch'], { cwd: fixtureRepo, env, input: 'T3 decide 2:0:2:1 off off off off off\n' });
      assert.equal(qCheck.status, 1);
      assert.equal(qCheck.json.status, 'WAIT');
    } else {
      assert.match(promptMd, /correction|cost|limit/i);
      assert.match(graderMd, /PAUSE|exhausted|unavailable|resume point/i);
      const pCheck = runBudgetCli(['dispatch'], { cwd: fixtureRepo, env, input: 'T1 decide 2:0:0:1 off 1:1:0:1 off off 500000:?:0:10000\n' });
      assert.equal(pCheck.status, 1);
      assert.equal(pCheck.json.status, 'PAUSE');
      assert.deepEqual(pCheck.json.items[0].reasons, ['corrections:exhausted', 'cost:unknown']);
    }
  }

  assert.equal(existsSync(logPath), false, 'eval scaffolds and deterministic checks must dispatch zero clients');
});

test('pack: versions are synchronized above 0.1.9 and 0.20.13, SKILL.md stays <= 24,000 bytes, and AGENTS.md and README document budgets, v3 readers, privacy, limitations, and rollback', () => {
  const raw = readFileSync(skillMdPath, 'utf8');
  const fm = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm);
  const bytes = Buffer.byteLength(raw.slice(fm[0].length), 'utf8');
  assert.ok(bytes <= 24000, `SKILL.md body (${bytes}) exceeds 24,000 bytes`);

  const readJson = (rel) => JSON.parse(readFileSync(join(repoRoot, rel), 'utf8'));
  const claudeReg = readJson('.claude-plugin/marketplace.json');
  const codexReg = readJson('.agents/plugins/marketplace.json');

  assert.equal(claudeReg.metadata.version, codexReg.metadata.version, 'marketplace metadata.version must match');
  assert.equal(
    semverGt(claudeReg.metadata.version, '0.20.13'),
    true,
    `marketplace metadata.version (${claudeReg.metadata.version}) must be bumped strictly above 0.20.13`,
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
    semverGt(buildVersions[0], '0.1.9'),
    true,
    `mstack-build version (${buildVersions[0]}) must be bumped strictly above 0.1.9`,
  );

  const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
  const agents = readFileSync(join(repoRoot, 'AGENTS.md'), 'utf8');

  assert.match(readme, /budgets\.md|scripts\/budget\.mjs/);
  assert.match(readme, /Profile execution v3/);
  assert.match(readme, /resume-v3/);
  assert.match(readme, /v3-aware/i);
  assert.match(readme, /0\.1\.9/);
  assert.match(readme, /unavailable|missing meter/i);
  assert.match(readme, /private|untracked/i);
  assert.match(readme, /rollback|roll back/i);
  assert.match(readme, /defaults? (?:stay|remain) unchanged/i);

  assert.match(agents, /budgets\.md/);
  assert.match(agents, /budget\.mjs/);
  assert.match(agents, /resume-v3/);
  assert.match(agents, /v3-aware/i);
  assert.match(agents, /0\.1\.9/);
});

test('history: routes budgeted and v3-marked logs and handoffs through resume-v3, unbudgeted known v1/v2 through resume-v2, skips profile steps on budget-only runs, and names v3-aware readers in rollback item 7', () => {
  // Confirm runtime split: v1-only and mixed v1/v2 pass resume-v2 and resume-v3; mixed v2+v3 blocks resume-v2 and passes resume-v3
  const v1OnlyLog = [
    '## Log',
    '- 2026-12-14 04:05 Profile execution v1: item=1.1 required=criteria,focused-tests,independent-review,inspection,mandatory,spec gaps=none paused=yes',
    '',
  ].join('\n');
  assert.equal(runResumeV2('sha1', v1OnlyLog).status, 0);
  assert.equal(runResumeV3('sha1', v1OnlyLog).status, 0);

  const mixedV1V2Log = [
    '## Log',
    '- 2026-12-14 04:05 Profile execution v1: item=1.1 required=criteria,focused-tests,independent-review,inspection,mandatory,spec gaps=none paused=yes',
    '- 2026-12-14 04:10 Profile execution v2: item=1.1 criterion=0 event=1 floor=Standard reason=resume failures=0 outstanding=criteria,focused-tests,independent-review,inspection,mandatory,spec gaps=none paused=yes tree=none prefix=none outcome=pending',
    '',
  ].join('\n');
  assert.equal(runResumeV2('sha1', mixedV1V2Log).status, 0);
  assert.equal(runResumeV3('sha1', mixedV1V2Log).status, 0);

  const mixedLog = [
    '## Log',
    '- 2026-12-14 04:10 Profile execution v2: item=1.1 criterion=0 event=1 floor=Standard reason=initial failures=0 outstanding=spec gaps=none paused=no tree=none prefix=none outcome=pending',
    makeV3Line({ ts: '2026-12-14 04:11', seq: 1, limits: 'agents', queue: 'J1:launch:1.1', active: 'none', counts: '1.1:0:0', status: 'fit', reason: 'none', next: 'launch' }).trimEnd(),
    '',
  ].join('\n');
  assert.equal(runResumeV2('sha1', mixedLog).status, 1);
  assert.equal(runResumeV3('sha1', mixedLog).status, 0);

  const execText = readFileSync(profileExecRef, 'utf8');
  const strictText = readFileSync(strictProfilesRef, 'utf8');
  const budgetsText = readFileSync(budgetsRef, 'utf8');
  const lanesIntake = readFileSync(lanesIntakeRef, 'utf8');
  const devBrief = readFileSync(devBriefRef, 'utf8');

  // No unconditional resume-v2 mandate and no stale known v2-only restriction
  assert.doesNotMatch(execText, /Read the full chronological log by `item` on every resume through `scripts\/profile-policy\.mjs resume-v2 <sha1\|sha256>`/);
  assert.doesNotMatch(execText, /and verify them with `resume-v2` on every resume\./);
  assert.doesNotMatch(strictText, /1\. On resume, run `node "<skill-dir>\/scripts\/profile-policy\.mjs" resume-v2 <sha1\|sha256>` against the full raw UTF-8 progress log or handoff before any profile work\./);
  for (const [name, text] of [
    ['profile-execution.md', execText],
    ['strict-profiles.md', strictText],
    ['budgets.md', budgetsText],
    ['lanes-intake-and-briefs.md', lanesIntake],
    ['developer-brief-and-delivery.md', devBrief],
  ]) {
    assert.doesNotMatch(text, /known v2-only/i, `${name} must not restrict resume-v2 to known v2-only`);
  }

  // Explicit routing rule in profile-execution.md, strict-profiles.md, budgets.md, and both intake paths
  const v1V2Pattern = /unbudgeted known v1-only, v2-only,? or mixed v1\/v2/i;
  assert.match(execText, new RegExp(`resume-v3[\\s\\S]*${v1V2Pattern.source} history`, 'i'));
  assert.match(execText, new RegExp(`verify them on every resume with \`resume-v3\`[\\s\\S]*${v1V2Pattern.source} handoffs`, 'i'));
  assert.match(execText, /7\. Rollback requires a marker-aware reader:[\s\S]*Profile execution v3[\s\S]*v3-aware/i);
  assert.match(strictText, new RegExp(`Before acting on any resumed run with ${v1V2Pattern.source} history`, 'i'));
  assert.match(strictText, new RegExp(`1\\. On resume,[\\s\\S]*resume-v3[\\s\\S]*${v1V2Pattern.source} history`, 'i'));
  assert.match(budgetsText, new RegExp(`resume-v3[\\s\\S]*${v1V2Pattern.source} history`, 'i'));
  assert.match(lanesIntake, new RegExp(`resume-v3[\\s\\S]*${v1V2Pattern.source} history`, 'i'));
  assert.match(devBrief, new RegExp(`resume-v3[\\s\\S]*${v1V2Pattern.source} history`, 'i'));

  // Ordinary budget-only runs explicitly skip select, risk-recommendation, profile-policy v2, and profile opt-in prompts while preserving prior obligations
  const gateOrderStart = execText.indexOf('### Gate order and checkpoints');
  const decisionTableStart = execText.indexOf('### Check-state decision table');
  const gateOrderSec = execText.slice(gateOrderStart, decisionTableStart);
  const step3Start = gateOrderSec.indexOf('\n3. ');
  const step4Start = gateOrderSec.indexOf('\n4. ');
  const step5Start = gateOrderSec.indexOf('\n5. ');
  assert.ok(step3Start !== -1 && step4Start > step3Start && step5Start > step4Start, 'Gate order must contain steps 3, 4, and 5 in order');
  const step3Slice = gateOrderSec.slice(step3Start, step4Start);
  const step4Slice = gateOrderSec.slice(step4Start, step5Start);
  assert.match(step3Slice, /budget-only/i, 'Gate order step 3 must scope risk assessment away from ordinary budget-only runs');
  assert.match(step4Slice, /budget-only/i, 'Gate order step 4 must scope evaluateV2 away from ordinary budget-only runs');
  assert.match(execText, /ordinary budget-only runs[\s\S]*skip[\s\S]*select[\s\S]*risk-recommendation\.mjs[\s\S]*profile-policy\.mjs/i);
  assert.match(execText, /prior(?: logged)? obligations/i);
  assert.match(strictText, /ordinary budget-only runs[\s\S]*skip/i);
  assert.match(budgetsText, /ordinary budget-only runs[\s\S]*skip/i);
});

test('queue: blocks direct, no-op, and queue-append WAIT bypasses while permitting WAIT->WAIT/PAUSE, settlement-then-admission, drained reconcile, and documents grouped co-reviewer reservations', () => {
  const s1Fit = makeV3Line({
    ts: '2026-12-14 04:30',
    seq: 1,
    limits: 'agents,reviews',
    queue: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3',
    active: 'none',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  });
  // Two-slot initial transfer from FIT recording WAIT for J3 stays valid
  const s2Wait = makeV3Line({
    ts: '2026-12-14 04:31',
    seq: 2,
    limits: 'agents,reviews',
    queue: 'J3:launch:1.3',
    active: 'J1:launch:1.1,J2:launch:1.2',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'wait',
    reason: 'agents:exhausted',
    next: 'wait',
  });
  const baseWait = `## Log\n${s1Fit}${s2Wait}`;
  assert.equal(runResumeV3('sha1', baseWait).status, 0, 'two-slot initial transfer into WAIT must remain valid');

  // 1. Reproduced direct WAIT bypass: transfer J3 directly from WAIT without settlement
  const directBypassFit = baseWait + makeV3Line({
    ts: '2026-12-14 04:32',
    seq: 3,
    limits: 'agents,reviews',
    queue: 'none',
    active: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'fit',
    reason: 'none',
    next: 'settle',
  });
  assert.equal(runResumeV3('sha1', directBypassFit).status, 1, 'direct transfer from WAIT into FIT must block');

  const directBypassWait = baseWait + makeV3Line({
    ts: '2026-12-14 04:32',
    seq: 3,
    limits: 'agents,reviews',
    queue: 'none',
    active: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'wait',
    reason: 'agents:exhausted',
    next: 'wait',
  });
  assert.equal(runResumeV3('sha1', directBypassWait).status, 1, 'direct transfer from WAIT staying WAIT must block');

  // 2. No-op bypass: unchanged job lists clearing WAIT -> FIT, then admitting J3
  const noopBypass = baseWait + makeV3Line({
    ts: '2026-12-14 04:32',
    seq: 3,
    limits: 'agents,reviews',
    queue: 'J3:launch:1.3',
    active: 'J1:launch:1.1,J2:launch:1.2',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  }) + makeV3Line({
    ts: '2026-12-14 04:33',
    seq: 4,
    limits: 'agents,reviews',
    queue: 'none',
    active: 'J1:launch:1.1,J2:launch:1.2,J3:launch:1.3',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'fit',
    reason: 'none',
    next: 'settle',
  });
  assert.equal(runResumeV3('sha1', noopBypass).status, 1, 'no-op WAIT->FIT bypass must block');

  // 3. Queue-append bypass: appending J4 while clearing WAIT -> FIT, then admitting J3
  const appendBypass = baseWait + makeV3Line({
    ts: '2026-12-14 04:32',
    seq: 3,
    limits: 'agents,reviews',
    queue: 'J3:launch:1.3,J4:helper:1.1',
    active: 'J1:launch:1.1,J2:launch:1.2',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  });
  assert.equal(runResumeV3('sha1', appendBypass).status, 1, 'queue-append WAIT->FIT bypass must block');

  // 4. Legitimate WAIT transitions: staying WAIT on unchanged/append, moving to PAUSE, settling then admitting, and drained reconcile
  const waitUnchangedStayWait = baseWait + makeV3Line({
    ts: '2026-12-14 04:32',
    seq: 3,
    limits: 'agents,reviews',
    queue: 'J3:launch:1.3',
    active: 'J1:launch:1.1,J2:launch:1.2',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'wait',
    reason: 'agents:exhausted',
    next: 'wait',
  });
  assert.equal(runResumeV3('sha1', waitUnchangedStayWait).status, 0, 'unchanged snapshot staying WAIT must pass');

  const waitAppendStayWait = baseWait + makeV3Line({
    ts: '2026-12-14 04:32',
    seq: 3,
    limits: 'agents,reviews',
    queue: 'J3:launch:1.3,J4:helper:1.1',
    active: 'J1:launch:1.1,J2:launch:1.2',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'wait',
    reason: 'agents:exhausted',
    next: 'wait',
  });
  assert.equal(runResumeV3('sha1', waitAppendStayWait).status, 0, 'queue append staying WAIT must pass');

  // Also cover agents:insufficient WAIT blocking direct transfer until settlement
  const insufficientWait = `## Log\n${s1Fit}` + makeV3Line({
    ts: '2026-12-14 04:31',
    seq: 2,
    limits: 'agents,reviews',
    queue: 'J2:launch:1.2,J3:launch:1.3',
    active: 'J1:launch:1.1',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'wait',
    reason: 'agents:insufficient',
    next: 'wait',
  });
  const insufficientDirectBypass = insufficientWait + makeV3Line({
    ts: '2026-12-14 04:32',
    seq: 3,
    limits: 'agents,reviews',
    queue: 'J3:launch:1.3',
    active: 'J1:launch:1.1,J2:launch:1.2',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'fit',
    reason: 'none',
    next: 'settle',
  });
  assert.equal(runResumeV3('sha1', insufficientDirectBypass).status, 1, 'direct transfer from agents:insufficient WAIT must block');

  const waitToPause = baseWait + makeV3Line({
    ts: '2026-12-14 04:32',
    seq: 3,
    limits: 'agents,reviews',
    queue: 'J3:launch:1.3',
    active: 'J1:launch:1.1,J2:launch:1.2',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'pause',
    reason: 'interrupted',
    next: 'reconcile',
  });
  assert.equal(runResumeV3('sha1', waitToPause).status, 0, 'WAIT -> PAUSE must remain allowed');

  const settleThenAdmit = baseWait + makeV3Line({
    ts: '2026-12-14 04:32',
    seq: 3,
    limits: 'agents,reviews',
    queue: 'J3:launch:1.3',
    active: 'J2:launch:1.2',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  }) + makeV3Line({
    ts: '2026-12-14 04:33',
    seq: 4,
    limits: 'agents,reviews',
    queue: 'none',
    active: 'J2:launch:1.2,J3:launch:1.3',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'fit',
    reason: 'none',
    next: 'settle',
  });
  assert.equal(runResumeV3('sha1', settleThenAdmit).status, 0, 'settlement releasing an agent then admitting J3 must pass');

  const drainedReconcileAdmit = baseWait + makeV3Line({
    ts: '2026-12-14 04:32',
    seq: 3,
    limits: 'agents,reviews',
    queue: 'J3:launch:1.3',
    active: 'none',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'wait',
    reason: 'agents:exhausted',
    next: 'wait',
  }) + makeV3Line({
    ts: '2026-12-14 04:33',
    seq: 4,
    epoch: 1,
    change: 'reconcile',
    limits: 'agents,reviews',
    queue: 'J3:launch:1.3',
    active: 'none',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'fit',
    reason: 'none',
    next: 'launch',
  }) + makeV3Line({
    ts: '2026-12-14 04:34',
    seq: 5,
    limits: 'agents,reviews',
    queue: 'none',
    active: 'J3:launch:1.3',
    counts: '1.1:0:0,1.2:0:0,1.3:0:0',
    status: 'fit',
    reason: 'none',
    next: 'settle',
  });
  assert.equal(runResumeV3('sha1', drainedReconcileAdmit).status, 0, 'drained reconcile after WAIT then admission must pass');

  // Grouped co-reviewer reservation and serialization-before-WAIT rule documented in budgets.md
  const budgetsText = readFileSync(budgetsRef, 'utf8');
  assert.match(budgetsText, /grouped reservation/i);
  assert.match(budgetsText, /co-reviewers[\s\S]*one grouped reservation \(`J<n>:review:<items>`\)/i);
  assert.match(budgetsText, /choose serialization before `WAIT` is persisted/i);
  assert.match(budgetsText, /Once `WAIT` is persisted, await[\s\S]*settlement/i);
  assert.match(budgetsText, /While `status=wait`, a regular transition cannot launch queued jobs directly/i);
});
