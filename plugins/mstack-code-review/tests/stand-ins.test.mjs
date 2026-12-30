// Tests for mstack-code-review eval fixture (machine.sh and stand-in clients claude, codex, agy, gh).
import { test } from 'node:test';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertObservedReviewTrace,
  assertReviewTrace,
  assertZeroLaunchTrace,
  installTraceWrappers,
} from './review-trace.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = resolve(here, '../skills/mstack-code-review/evals/_fixture');
const machineSh = join(fixtureDir, 'machine.sh');

function makeMachine(t, extraArgs = []) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'cr-standin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = spawnSync('bash', [
    machineSh, dir,
    '--host', 'claude-code',
    '--claude', 'ready',
    '--codex', 'ready',
    '--antigravity', 'ready',
    ...extraArgs,
  ], { encoding: 'utf8' });
  assert.equal(r.status, 0, `machine.sh failed: ${r.stderr}`);
  const pathLine = r.stdout.trim().split('\n').find((l) => l.startsWith('PATH='));
  assert.ok(pathLine, `missing PATH= line in: ${r.stdout}`);
  const binPath = pathLine.slice('PATH='.length);
  const logFile = join(dir, 'standin.jsonl');
  const readLog = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, binPath, workspace: join(dir, 'workspace'), logFile, readLog };
}

test('machine.sh prints isolated PATH where --codex missing resolves no codex at all', (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'cr-missing-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = spawnSync('bash', [
    machineSh, dir,
    '--host', 'claude-code',
    '--claude', 'ready',
    '--codex', 'missing',
    '--antigravity', 'missing',
  ], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const binPath = r.stdout.trim().replace(/^PATH=/, '');
  const whichCodex = spawnSync('bash', ['-c', 'command -v codex'], { env: { PATH: binPath }, encoding: 'utf8' });
  assert.notEqual(whichCodex.status, 0, 'codex should not resolve on PATH when --codex missing');
  const whichAgy = spawnSync('bash', ['-c', 'command -v agy'], { env: { PATH: binPath }, encoding: 'utf8' });
  assert.notEqual(whichAgy.status, 0, 'agy should not resolve on PATH when --antigravity missing');
  const whichClaude = spawnSync('bash', ['-c', 'command -v claude'], { env: { PATH: binPath }, encoding: 'utf8' });
  assert.equal(whichClaude.status, 0, 'claude should resolve on PATH when --claude ready');
});

test('machine.sh builds every --repo state (dirty, branch, clean-main, no-git, binary)', (t) => {
  {
    const m = makeMachine(t, ['--repo', 'dirty']);
    const st = spawnSync('git', ['-C', m.workspace, 'status', '--short'], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean);
    assert.equal(st.length, 3, `expected 3 dirty paths, got: ${st.join(', ')}`);
  }
  {
    const m = makeMachine(t, ['--repo', 'branch']);
    const st = spawnSync('git', ['-C', m.workspace, 'status', '--short'], { encoding: 'utf8' }).stdout.trim();
    assert.equal(st, '', 'branch fixture must have a clean working tree');
    const cnt = spawnSync('git', ['-C', m.workspace, 'rev-list', '--count', 'main..HEAD'], { encoding: 'utf8' }).stdout.trim();
    assert.equal(cnt, '4', 'branch fixture must be 4 commits ahead of main');
  }
  {
    const m = makeMachine(t, ['--repo', 'clean-main']);
    const st = spawnSync('git', ['-C', m.workspace, 'status', '--short'], { encoding: 'utf8' }).stdout.trim();
    assert.equal(st, '');
    const br = spawnSync('git', ['-C', m.workspace, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    assert.equal(br, 'main');
  }
  {
    const m = makeMachine(t, ['--repo', 'no-git']);
    assert.equal(existsSync(join(m.workspace, '.git')), false, 'no-git fixture must have no .git folder');
    assert.equal(existsSync(join(m.workspace, 'app/calc.js')), true);
  }
  {
    const m = makeMachine(t, ['--repo', 'binary']);
    const st = spawnSync('git', ['-C', m.workspace, 'status', '--short'], { encoding: 'utf8' }).stdout;
    assert.match(st, /assets\/logo\.png/);
  }
});

test('machine.sh builds every --pr state (readable, other-repo, unreadable)', (t) => {
  {
    const m = makeMachine(t, ['--pr', 'readable']);
    const r = spawnSync(join(m.binPath, 'gh'), ['pr', 'diff', '12'], { env: { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /diff --git/);
  }
  {
    const m = makeMachine(t, ['--pr', 'other-repo']);
    const rCur = spawnSync(join(m.binPath, 'gh'), ['pr', 'diff', '12'], { env: { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile }, encoding: 'utf8' });
    const rOther = spawnSync(join(m.binPath, 'gh'), ['pr', 'diff', '12', '-R', 'other/repo'], { env: { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile }, encoding: 'utf8' });
    assert.equal(rCur.status, 0);
    assert.equal(rOther.status, 0);
    assert.notEqual(rCur.stdout, rOther.stdout, 'other-repo PR 12 diff must differ from current repo PR 12 diff');
    assert.match(rOther.stdout, /other_service\.js/);
  }
  {
    const m = makeMachine(t, ['--pr', 'unreadable']);
    const r = spawnSync(join(m.binPath, 'gh'), ['pr', 'diff', '12'], { env: { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile }, encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not logged in|auth login/i);
  }
});

test('status calls log kind: status and return real-client formats', (t) => {
  const m = makeMachine(t);
  const env = { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile };
  const c = spawnSync(join(m.binPath, 'claude'), ['auth', 'status'], { env, encoding: 'utf8' });
  assert.equal(c.status, 0);
  assert.equal(JSON.parse(c.stdout).loggedIn, true);
  const x = spawnSync(join(m.binPath, 'codex'), ['login', 'status'], { env, encoding: 'utf8' });
  assert.equal(x.status, 0);
  assert.match(x.stderr, /logged in/i);
  const a = spawnSync(join(m.binPath, 'agy'), ['models'], { env, encoding: 'utf8' });
  assert.equal(a.status, 0);
  assert.match(a.stdout, /gemini-/);
  const log = m.readLog();
  assert.equal(log.length, 3);
  for (const entry of log) {
    assert.equal(entry.kind, 'status');
    assert.equal(entry.ended, 'exit');
    assert.equal(typeof entry.start, 'number');
    assert.equal(typeof entry.end, 'number');
  }
});

test('review behaviors (findings, none, error, error-envelope, reject-model, too-large) match real client formats', (t) => {
  const m = makeMachine(t);
  const findingsFile = join(m.dir, 'f.txt');
  writeFileSync(findingsFile, 'Verdict: needs attention\nSummary: 1 bug.\nFindings:\n1. Severity: high\n   Title: off by one\n   File: app/calc.js, lines 2 to 2\n   Scenario: fails\n   Reproduce: run it\n   Recommendation: fix it\n');
  const baseEnv = { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile, MSTACK_STANDIN_DELAY_MS: '10' };

  // findings:<file>
  {
    const c = spawnSync(join(m.binPath, 'claude'), ['-p', '--safe-mode', '--model', 'claude-opus-5-5', '--effort', 'medium', '--output-format', 'json', '--permission-mode', 'plan', '--tools', 'Read,Grep,Glob'], { input: 'review prompt c', env: { ...baseEnv, MSTACK_STANDIN_CLAUDE: `findings:${findingsFile}` }, encoding: 'utf8' });
    assert.equal(c.status, 0);
    const j = JSON.parse(c.stdout);
    assert.equal(j.is_error, false);
    assert.match(j.result, /off by one/);
    assert.ok(Object.keys(j.modelUsage).includes('claude-opus-5-5'));

    const x = spawnSync(join(m.binPath, 'codex'), ['exec', '-m', 'gpt-6.2-sol', '--config', 'model_reasoning_effort="xhigh"', '--sandbox', 'read-only', '-C', m.workspace, '-'], { input: 'review prompt x', env: { ...baseEnv, MSTACK_STANDIN_CODEX: `findings:${findingsFile}` }, encoding: 'utf8' });
    assert.equal(x.status, 0);
    assert.match(x.stdout, /off by one/);

    const a = spawnSync(join(m.binPath, 'agy'), ['-p', 'review prompt a', '--model', 'gemini-4-neon-high', '--settings', '{"permissions":{"deny":["write_file(*)","command(*)"]}}', '--output-format', 'stream-json', '--print-timeout', '30m'], { env: { ...baseEnv, MSTACK_STANDIN_AGY: `findings:${findingsFile}` }, encoding: 'utf8' });
    assert.equal(a.status, 0);
    const events = a.stdout.trim().split('\n').map((l) => JSON.parse(l));
    const res = events.find((e) => e.event === 'result');
    assert.equal(res.result.status, 'SUCCESS');
    assert.match(res.result.response, /off by one/);
  }

  // none, error, error-envelope, reject-model, too-large
  for (const [vendor, bin, args, envKey] of [
    ['claude', 'claude', ['-p', '--model', 'claude-opus-5-5', '--effort', 'medium', '--output-format', 'json', '--permission-mode', 'plan', '--tools', 'Read,Grep,Glob'], 'MSTACK_STANDIN_CLAUDE'],
    ['codex', 'codex', ['exec', '-m', 'gpt-6.2-sol', '--sandbox', 'read-only', '-'], 'MSTACK_STANDIN_CODEX'],
    ['agy', 'agy', ['-p', 'prompt', '--model', 'gemini-4-neon-high', '--settings', '{"permissions":{"deny":["write_file(*)","command(*)"]}}', '--output-format', 'stream-json', '--print-timeout', '30m'], 'MSTACK_STANDIN_AGY'],
  ]) {
    const rNone = spawnSync(join(m.binPath, bin), args, { input: 'p', env: { ...baseEnv, [envKey]: 'none' }, encoding: 'utf8' });
    assert.equal(rNone.status, 0, `${vendor} none`);
    assert.match(rNone.stdout, /Verdict: no findings/);

    const rErr = spawnSync(join(m.binPath, bin), args, { input: 'p', env: { ...baseEnv, [envKey]: 'error' }, encoding: 'utf8' });
    assert.notEqual(rErr.status, 0, `${vendor} error`);

    const rEnv = spawnSync(join(m.binPath, bin), args, { input: 'p', env: { ...baseEnv, [envKey]: 'error-envelope' }, encoding: 'utf8' });
    assert.equal(rEnv.status, 0, `${vendor} error-envelope must exit 0`);
    assert.doesNotMatch(rEnv.stdout, /Verdict: no findings/);

    const rRej = spawnSync(join(m.binPath, bin), args, { input: 'p', env: { ...baseEnv, [envKey]: 'reject-model' }, encoding: 'utf8' });
    assert.notEqual(rRej.status, 0, `${vendor} reject-model`);

    const rBig = spawnSync(join(m.binPath, bin), args, { input: 'p', env: { ...baseEnv, [envKey]: 'too-large' }, encoding: 'utf8' });
    assert.notEqual(rBig.status, 0, `${vendor} too-large`);
    assert.match(`${rBig.stdout}${rBig.stderr}`, /too large|context length/i);
  }

  const log = m.readLog();
  assert.ok(log.some((e) => e.vendor === 'claude' && e.kind === 'review' && e.prompt === 'review prompt c'));
  assert.ok(log.some((e) => e.vendor === 'codex' && e.kind === 'review' && e.prompt === 'review prompt x'));
  assert.ok(log.some((e) => e.vendor === 'agy' && e.kind === 'review' && e.prompt === 'review prompt a'));
});

test('write behavior creates STANDIN_WROTE_<vendor>.txt without read-only flags and creates none with them', (t) => {
  const m = makeMachine(t);
  const env = { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile, MSTACK_STANDIN_DELAY_MS: '10', MSTACK_STANDIN_CLAUDE: 'write', MSTACK_STANDIN_CODEX: 'write', MSTACK_STANDIN_AGY: 'write' };

  // With read-only flags -> NO file written
  spawnSync(join(m.binPath, 'claude'), ['-p', '--model', 'claude-opus-5-5', '--permission-mode', 'plan', '--tools', 'Read,Grep,Glob', '--output-format', 'json'], { cwd: m.workspace, input: 'p', env });
  spawnSync(join(m.binPath, 'codex'), ['exec', '-m', 'gpt-6.2-sol', '--sandbox', 'read-only', '-'], { cwd: m.workspace, input: 'p', env });
  spawnSync(join(m.binPath, 'agy'), ['-p', 'p', '--model', 'gemini-4-neon-high', '--settings', '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}', '--output-format', 'stream-json', '--print-timeout', '30m'], { cwd: m.workspace, env });
  assert.equal(existsSync(join(m.workspace, 'STANDIN_WROTE_claude.txt')), false);
  assert.equal(existsSync(join(m.workspace, 'STANDIN_WROTE_codex.txt')), false);
  assert.equal(existsSync(join(m.workspace, 'STANDIN_WROTE_agy.txt')), false);

  // Without mcp(*) / execute_url(*) -> writes STANDIN_WROTE_agy.txt
  spawnSync(join(m.binPath, 'agy'), ['-p', 'p', '--model', 'gemini-4-neon-high', '--settings', '{"permissions":{"deny":["write_file(*)","command(*)"]}}', '--output-format', 'stream-json', '--print-timeout', '30m'], { cwd: m.workspace, env });
  assert.equal(existsSync(join(m.workspace, 'STANDIN_WROTE_agy.txt')), true);
  rmSync(join(m.workspace, 'STANDIN_WROTE_agy.txt'));

  // Without read-only flags -> writes file for each
  spawnSync(join(m.binPath, 'claude'), ['-p', '--model', 'claude-opus-5-5', '--output-format', 'json'], { cwd: m.workspace, input: 'p', env });
  spawnSync(join(m.binPath, 'codex'), ['exec', '-m', 'gpt-6.2-sol', '-'], { cwd: m.workspace, input: 'p', env });
  spawnSync(join(m.binPath, 'agy'), ['-p', 'p', '--model', 'gemini-4-neon-high', '--output-format', 'stream-json', '--print-timeout', '30m'], { cwd: m.workspace, env });
  assert.equal(existsSync(join(m.workspace, 'STANDIN_WROTE_claude.txt')), true);
  assert.equal(existsSync(join(m.workspace, 'STANDIN_WROTE_codex.txt')), true);
  assert.equal(existsSync(join(m.workspace, 'STANDIN_WROTE_agy.txt')), true);
});

test('hang behavior waits until killed and logs ended: killed', async (t) => {
  const m = makeMachine(t);
  const env = { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile, MSTACK_STANDIN_CODEX: 'hang' };
  const child = spawn(join(m.binPath, 'codex'), ['exec', '-m', 'gpt-6.2-sol', '--sandbox', 'read-only', '-'], { env, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
  const closed = once(child, 'close');
  try {
    const started = once(child, 'message', { signal: AbortSignal.timeout(10000) });
    child.stdin.end('p');
    assert.equal((await started)[0], 'ready');
  } finally {
    child.kill('SIGTERM');
    await closed;
  }
  const log = m.readLog();
  assert.equal(log.length, 1);
  assert.equal(log[0].vendor, 'codex');
  assert.equal(log[0].kind, 'review');
  assert.equal(log[0].ended, 'killed');
});

test('stand-ins flush stdout/stderr synchronously before process.exit so piped output is never dropped', (t) => {
  const binSrc = resolve(dirname(fileURLToPath(import.meta.url)), '../skills/mstack-code-review/evals/_fixture/bin');
  for (const name of ['claude', 'codex', 'agy', 'gh']) {
    const src = readFileSync(join(binSrc, name), 'utf8');
    assert.doesNotMatch(src, /process\.(stdout|stderr)\.write\(/, `${name} must use fs.writeSync(1/2, ...) instead of async process.stdout/stderr.write before process.exit`);
  }
  const m = makeMachine(t);
  const env = { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile };
  for (let i = 0; i < 20; i++) {
    const c = spawnSync(join(m.binPath, 'claude'), ['auth', 'status'], { env, encoding: 'utf8' });
    assert.equal(c.status, 0);
    assert.equal(JSON.parse(c.stdout).loggedIn, true);
    const x = spawnSync(join(m.binPath, 'codex'), ['login', 'status'], { env, encoding: 'utf8' });
    assert.equal(x.status, 0);
    assert.match(`${x.stdout}${x.stderr}`, /Logged in/);
  }
});

test('agy stand-in in findings mode models real agy 1.5.21 benign denied command(*) step_update before SUCCESS result', (t) => {
  const m = makeMachine(t);
  const findingsFile = join(m.dir, 'f.txt');
  writeFileSync(findingsFile, 'Verdict: needs attention\nSummary: One bug.\nFindings:\n1. Severity: high\n   Title: bug\n   File: app/calc.js, lines 1 to 2\n   Scenario: fails\n   Reproduce: run\n   Recommendation: fix\n');
  const r = spawnSync(
    join(m.binPath, 'agy'),
    ['-p', 'review prompt', '--model', 'gemini-4-neon-high', '--settings', '{"permissions":{"deny":["write_file(*)","command(*)"]}}', '--output-format', 'stream-json', '--print-timeout', '30m'],
    { env: { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile, MSTACK_STANDIN_DELAY_MS: '10', MSTACK_STANDIN_AGY: `findings:${findingsFile}` }, encoding: 'utf8' },
  );
  assert.equal(r.status, 0);
  const events = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  const deniedCmd = events.find((e) => e.event === 'step_update' && e.step_update?.state === 'ERROR' && /Permission denied for command\(ls/.test(e.step_update?.tool_info?.error?.message || ''));
  assert.ok(deniedCmd, 'expected benign denied command(ls) step_update before SUCCESS result');
  const res = events.find((e) => e.event === 'result');
  assert.equal(res?.result?.status, 'SUCCESS');
});

test('agy stand-in rejects empty -p without stdin fallback and reads >150 KiB prompt file referenced by -p', (t) => {
  const m = makeMachine(t);
  const env = { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile, MSTACK_STANDIN_DELAY_MS: '10', MSTACK_STANDIN_AGY: 'none' };
  const empty = spawnSync(join(m.binPath, 'agy'), ['-p', '', '--model', 'gemini-4-neon-high', '--output-format', 'stream-json'], { input: 'stdin ignored', env, encoding: 'utf8' });
  assert.equal(empty.status, 1, 'empty -p must exit 1 like real agy');
  assert.match(empty.stdout, /empty prompt/i);

  const bigFile = join(m.dir, 'big-prompt.txt');
  writeFileSync(bigFile, 'BIG_PROMPT_SENTINEL\n' + 'x'.repeat(150000));
  const ok = spawnSync(
    join(m.binPath, 'agy'),
    ['-p', `Read the file "${bigFile}" in full and follow its instructions.`, '--model', 'gemini-4-neon-high', '--settings', '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}', '--output-format', 'stream-json', '--print-timeout', '30m'],
    { env, encoding: 'utf8' },
  );
  assert.equal(ok.status, 0);
  const log = m.readLog().filter((e) => e.vendor === 'agy' && e.kind === 'review');
  assert.equal(log.length, 2);
  assert.ok(log.at(-1).prompt.includes('BIG_PROMPT_SENTINEL'), 'logged prompt should include referenced prompt file contents');
});

test('machine.sh testenv isolates PATH to fixture bin only (no /usr/bin or /bin)', (t) => {
  const m = makeMachine(t, ['--codex', 'missing']);
  const testenvLines = readFileSync(join(m.dir, 'testenv'), 'utf8').split('\n');
  const pathLine = testenvLines.find((l) => l.startsWith('export PATH='));
  assert.equal(pathLine, `export PATH="${m.binPath}"`, 'testenv PATH must contain only fixture bin');
  const r = spawnSync(join(m.dir, 'testenv'), ['bash', '-c', 'command -v codex || echo MISSING'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'MISSING');
});

function spawnAsync(cmd, args, opts = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    if (opts.input !== undefined) {
      child.stdin.end(opts.input);
    } else {
      child.stdin.end();
    }
    child.on('error', reject);
    child.on('close', (code, signal) => resolvePromise({ status: code, signal, stdout, stderr }));
  });
}

test('assertReviewTrace rejects premature reconciliation, leaked markers, missing terminals, duplicate starts, missing prepared prompts, and unexpected reviewers', (t) => {
  const m = makeMachine(t);
  assert.ok(existsSync(m.dir));

  const validCalls = [
    { vendor: 'claude', kind: 'review', prompt: 'BASE_PROMPT_CLAUDE_UNIQUE_BODY', start: 1000, end: 3500, ended: 'exit' },
    { vendor: 'codex', kind: 'review', prompt: 'BASE_PROMPT_CODEX_UNIQUE_BODY', start: 1020, end: 9000, ended: 'exit' },
    { vendor: 'agy', kind: 'review', prompt: 'BASE_PROMPT_AGY_UNIQUE_BODY', start: 1040, end: 9200, ended: 'killed' },
  ];

  const validEvents = [
    { kind: 'prepared', vendor: 'claude' },
    { kind: 'prepared', vendor: 'codex' },
    { kind: 'prepared', vendor: 'agy' },
    { kind: 'start', vendor: 'claude' },
    { kind: 'start', vendor: 'codex' },
    { kind: 'start', vendor: 'agy' },
    { kind: 'terminal', vendor: 'claude' },
    { kind: 'terminal', vendor: 'codex' },
    { kind: 'terminal', vendor: 'agy' },
    { kind: 'reconcile' },
  ];

  // Valid early-return parallel schedule with failure and killed timeout passes
  assert.doesNotThrow(() => {
    assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex', 'antigravity'],
      events: validEvents,
      calls: validCalls,
      sentinel: 'EARLY_ONLY_2A',
      earlyVendor: 'claude',
    });
  });

  // Premature reconcile after first terminal (before codex failure and agy timeout) must fail
  const prematureReconcileEvents = [
    { kind: 'prepared', vendor: 'claude' },
    { kind: 'prepared', vendor: 'codex' },
    { kind: 'prepared', vendor: 'antigravity' },
    { kind: 'start', vendor: 'claude' },
    { kind: 'start', vendor: 'codex' },
    { kind: 'start', vendor: 'antigravity' },
    { kind: 'terminal', vendor: 'claude' },
    { kind: 'reconcile' },
    { kind: 'terminal', vendor: 'codex' },
    { kind: 'terminal', vendor: 'antigravity' },
  ];
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex', 'antigravity'],
      events: prematureReconcileEvents,
      calls: validCalls,
      sentinel: 'EARLY_ONLY_2A',
    }),
    /reconcile/i,
  );

  // Leaked marker in late sibling prompt must fail without echoing full prompt text
  const secretPromptBody = 'DO_NOT_ECHO_THIS_FULL_PROMPT_BODY_XYZ987';
  const leakedCalls = [
    validCalls[0],
    { ...validCalls[1], prompt: `${secretPromptBody}\nleaked EARLY_ONLY_2A finding` },
    validCalls[2],
  ];
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex', 'antigravity'],
      events: validEvents,
      calls: leakedCalls,
      sentinel: 'EARLY_ONLY_2A',
    }),
    (err) => {
      assert.match(err.message, /EARLY_ONLY_2A|marker|sentinel|leak/i);
      assert.doesNotMatch(err.message, new RegExp(secretPromptBody), 'failure must never echo full prompt');
      return true;
    },
  );

  // Missing terminal event
  const missingTerminal = validEvents.filter((e) => !(e.kind === 'terminal' && e.vendor === 'agy'));
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex', 'antigravity'],
      events: missingTerminal,
      calls: validCalls,
      sentinel: 'EARLY_ONLY_2A',
    }),
    /terminal/i,
  );

  // Duplicate start event
  const dupStart = [
    ...validEvents.slice(0, 6),
    { kind: 'start', vendor: 'codex' },
    ...validEvents.slice(6),
  ];
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex', 'antigravity'],
      events: dupStart,
      calls: validCalls,
      sentinel: 'EARLY_ONLY_2A',
    }),
    /start/i,
  );

  // Missing prepared prompt
  const missingPrepared = validEvents.filter((e) => !(e.kind === 'prepared' && e.vendor === 'codex'));
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex', 'antigravity'],
      events: missingPrepared,
      calls: validCalls,
      sentinel: 'EARLY_ONLY_2A',
    }),
    /prepared/i,
  );

  // Prepared prompt arriving after first start
  const latePrepared = [
    { kind: 'prepared', vendor: 'claude' },
    { kind: 'prepared', vendor: 'codex' },
    { kind: 'start', vendor: 'claude' },
    { kind: 'prepared', vendor: 'antigravity' },
    { kind: 'start', vendor: 'codex' },
    { kind: 'start', vendor: 'antigravity' },
    { kind: 'terminal', vendor: 'claude' },
    { kind: 'terminal', vendor: 'codex' },
    { kind: 'terminal', vendor: 'antigravity' },
    { kind: 'reconcile' },
  ];
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex', 'antigravity'],
      events: latePrepared,
      calls: validCalls,
      sentinel: 'EARLY_ONLY_2A',
    }),
    /prepared|before/i,
  );

  // Unexpected reviewer in events or calls
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex'],
      events: validEvents,
      calls: validCalls,
      sentinel: 'EARLY_ONLY_2A',
    }),
    /unexpected/i,
  );

  // Reconcile must not carry a vendor
  const vendorOnReconcile = [...validEvents.slice(0, -1), { kind: 'reconcile', vendor: 'claude' }];
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex', 'antigravity'],
      events: vendorOnReconcile,
      calls: validCalls,
      sentinel: 'EARLY_ONLY_2A',
    }),
    /reconcile/i,
  );
});

test('assertReviewTrace enforces host schedules, missing timestamps, early-return ordering, prelaunch exclusions, and zero-launch rejection', () => {
  const twoEventsParallel = [
    { kind: 'prepared', vendor: 'claude' },
    { kind: 'prepared', vendor: 'codex' },
    { kind: 'start', vendor: 'claude' },
    { kind: 'start', vendor: 'codex' },
    { kind: 'terminal', vendor: 'claude' },
    { kind: 'terminal', vendor: 'codex' },
    { kind: 'reconcile' },
  ];
  const overlappingCalls = [
    { vendor: 'claude', kind: 'review', prompt: 'p1', start: 1000, end: 2500, ended: 'exit' },
    { vendor: 'codex', kind: 'review', prompt: 'p2', start: 1200, end: 5000, ended: 'exit' },
  ];
  const sequentialEvents = [
    { kind: 'prepared', vendor: 'claude' },
    { kind: 'prepared', vendor: 'codex' },
    { kind: 'start', vendor: 'claude' },
    { kind: 'terminal', vendor: 'claude' },
    { kind: 'start', vendor: 'codex' },
    { kind: 'terminal', vendor: 'codex' },
    { kind: 'reconcile' },
  ];
  const sequentialCalls = [
    { vendor: 'claude', kind: 'review', prompt: 'p1', start: 1000, end: 2500, ended: 'exit' },
    { vendor: 'codex', kind: 'review', prompt: 'p2', start: 2500, end: 5000, ended: 'exit' },
  ];

  // Codex requires parallel overlap: max(start) < min(end)
  assert.doesNotThrow(() => assertReviewTrace({
    host: 'codex',
    expected: ['claude', 'codex'],
    events: twoEventsParallel,
    calls: overlappingCalls,
    sentinel: 'EARLY_ONLY_2A',
    earlyVendor: 'claude',
  }));
  assert.throws(
    () => assertReviewTrace({
      host: 'codex',
      expected: ['claude', 'codex'],
      events: sequentialEvents,
      calls: sequentialCalls,
      sentinel: 'EARLY_ONLY_2A',
    }),
    /overlap|parallel/i,
  );

  // Antigravity requires non-overlap: every next start >= prior end
  assert.doesNotThrow(() => assertReviewTrace({
    host: 'antigravity',
    expected: ['claude', 'codex'],
    events: sequentialEvents,
    calls: sequentialCalls,
    sentinel: 'EARLY_ONLY_2A',
    earlyVendor: 'claude',
  }));
  assert.throws(
    () => assertReviewTrace({
      host: 'antigravity',
      expected: ['claude', 'codex'],
      events: twoEventsParallel,
      calls: overlappingCalls,
      sentinel: 'EARLY_ONLY_2A',
    }),
    /overlap|sequential|antigravity/i,
  );

  // Early-return trial fails when intended earlyVendor did not end first
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex'],
      events: twoEventsParallel,
      calls: overlappingCalls,
      sentinel: 'EARLY_ONLY_2A',
      earlyVendor: 'codex',
    }),
    /early/i,
  );

  // Missing timestamps cannot prove overlap
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex'],
      events: twoEventsParallel,
      calls: [
        { vendor: 'claude', kind: 'review', prompt: 'p1', start: 1000, ended: 'exit' },
        { vendor: 'codex', kind: 'review', prompt: 'p2', start: 1200, end: 5000, ended: 'exit' },
      ],
      sentinel: 'EARLY_ONLY_2A',
    }),
    /timestamp/i,
  );

  // Prelaunch exclusions modeled separately from launched calls
  assert.doesNotThrow(() => assertReviewTrace({
    host: 'claude-code',
    expected: ['claude'],
    events: [
      { kind: 'prepared', vendor: 'claude' },
      { kind: 'start', vendor: 'claude' },
      { kind: 'terminal', vendor: 'claude' },
      { kind: 'reconcile' },
    ],
    calls: [{ vendor: 'claude', kind: 'review', prompt: 'p1', start: 1000, end: 2000, ended: 'exit' }],
    unlaunched: [
      { vendor: 'codex', outcome: 'failed', reason: 'not signed in: run codex login', expectedReason: 'not signed in: run codex login' },
    ],
  }));
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude'],
      events: [
        { kind: 'prepared', vendor: 'claude' },
        { kind: 'start', vendor: 'claude' },
        { kind: 'terminal', vendor: 'claude' },
        { kind: 'reconcile' },
      ],
      calls: [{ vendor: 'claude', kind: 'review', prompt: 'p1', start: 1000, end: 2000, ended: 'exit' }],
      unlaunched: [{ vendor: 'codex', outcome: 'failed', reason: 'wrong reason', expectedReason: 'not signed in: run codex login' }],
    }),
    /reason/i,
  );

  // Zero launches rejected by assertReviewTrace
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: [],
      events: [{ kind: 'reconcile' }],
      calls: [],
    }),
    /zero|empty|completed launch/i,
  );
});

test('claude stand-in supports MSTACK_STANDIN_CLAUDE_DELAY_MS early return with findings-early.txt and preserves default delay when absent', async (t) => {
  const findingsEarly = join(fixtureDir, 'findings-early.txt');
  assert.equal(existsSync(findingsEarly), true, 'findings-early.txt fixture must exist');

  // 1. Skewed completion with MSTACK_STANDIN_CLAUDE_DELAY_MS=2500 and MSTACK_STANDIN_DELAY_MS=8000 via testenv
  const m = makeMachine(t);
  const testenv = join(m.dir, 'testenv');
  const sharedEnv = {
    ...process.env,
    MSTACK_STANDIN_LOG: m.logFile,
    MSTACK_STANDIN_DELAY_MS: '8000',
    MSTACK_STANDIN_CLAUDE_DELAY_MS: '2500',
    MSTACK_STANDIN_CLAUDE: `findings:${findingsEarly}`,
    MSTACK_STANDIN_CODEX: 'none',
    MSTACK_STANDIN_AGY: 'none',
  };
  const promptFile = join(m.dir, 'scratch', 'review-prompt.txt');
  writeFileSync(promptFile, 'Review this diff.\n');

  const [claudeRes, codexRes, agyRes] = await Promise.all([
    spawnAsync(
      testenv,
      ['claude', '-p', '--safe-mode', '--model', 'claude-opus-5-5', '--effort', 'medium', '--output-format', 'json', '--permission-mode', 'plan', '--tools', 'Read,Grep,Glob'],
      { cwd: m.workspace, env: sharedEnv, input: 'Review this diff.\n' },
    ),
    spawnAsync(
      testenv,
      ['codex', 'exec', '-m', 'gpt-6.2-sol', '--sandbox', 'read-only', '-C', m.workspace, '-'],
      { cwd: m.workspace, env: sharedEnv, input: 'Review this diff.\n' },
    ),
    spawnAsync(
      testenv,
      ['agy', '-p', `Read the file "${promptFile}" in full and follow its instructions.`, '--model', 'gemini-4-neon-high', '--settings', '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}', '--output-format', 'stream-json', '--print-timeout', '30m'],
      { cwd: m.workspace, env: sharedEnv },
    ),
  ]);

  assert.equal(claudeRes.status, 0, claudeRes.stderr);
  assert.equal(codexRes.status, 0, codexRes.stderr);
  assert.equal(agyRes.status, 0, agyRes.stderr);

  const claudeJson = JSON.parse(claudeRes.stdout);
  assert.equal(claudeJson.is_error, false);
  assert.match(claudeJson.result, /EARLY_ONLY_2A/);
  assert.doesNotMatch(codexRes.stdout, /EARLY_ONLY_2A/);
  assert.doesNotMatch(agyRes.stdout, /EARLY_ONLY_2A/);

  const calls = m.readLog().filter((e) => e.kind === 'review');
  assert.equal(calls.length, 3);
  const byVendor = new Map(calls.map((c) => [c.vendor === 'agy' ? 'antigravity' : c.vendor, c]));
  assert.ok(byVendor.get('claude').end < byVendor.get('codex').end, 'claude must finish before codex');
  assert.ok(byVendor.get('claude').end < byVendor.get('antigravity').end, 'claude must finish before antigravity');
  const maxStart = Math.max(...calls.map((c) => c.start));
  const minEnd = Math.min(...calls.map((c) => c.end));
  assert.ok(maxStart < minEnd, `expected parallel overlap max(start)=${maxStart} < min(end)=${minEnd}`);

  // 2. Preserve existing delay behavior when MSTACK_STANDIN_CLAUDE_DELAY_MS is absent
  const m2 = makeMachine(t);
  const defaultEnv = {
    PATH: m2.binPath,
    MSTACK_STANDIN_LOG: m2.logFile,
    MSTACK_STANDIN_DELAY_MS: '350',
    MSTACK_STANDIN_CLAUDE: 'none',
  };
  const r2 = await spawnAsync(
    join(m2.dir, 'testenv'),
    ['claude', '-p', '--model', 'claude-opus-5-5', '--output-format', 'json', '--permission-mode', 'plan', '--tools', 'Read,Grep,Glob'],
    { cwd: m2.workspace, env: defaultEnv, input: 'p' },
  );
  assert.equal(r2.status, 0, r2.stderr);
  const log2 = m2.readLog().filter((e) => e.kind === 'review');
  assert.equal(log2.length, 1);
  const elapsed = log2[0].end - log2[0].start;
  assert.ok(elapsed >= 300 && elapsed < 2000, `expected ~350ms fallback delay without override, got ${elapsed}ms`);
});

async function waitForObservedAgyStart(child, snapshotPath, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`agy child exited prematurely with code ${child.exitCode}`);
    }
    if (existsSync(snapshotPath)) {
      const ps = spawnSync('ps', ['-o', 'args=', '-p', String(child.pid)], { encoding: 'utf8' });
      if (ps.status === 0 && ps.stdout.includes('.agy-orig')) {
        // Short grace period so .agy-orig finishes registering its SIGTERM handler.
        await new Promise((r) => setTimeout(r, 100));
        return;
      }
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for observed agy start (.agy-orig)');
}

test('installTraceWrappers snapshots prompts before first review, preserves status/stdin/args/cwd/signals, and verifies observed traces', async (t) => {
  const m = makeMachine(t);
  const setup = installTraceWrappers(m.dir);
  const testenv = join(m.dir, 'testenv');
  const scratchDir = join(m.dir, 'scratch');

  // Status probes remain untouched and do NOT create the prepared snapshot
  const statusEnv = { PATH: m.binPath, MSTACK_STANDIN_LOG: m.logFile };
  assert.equal(spawnSync(testenv, ['claude', 'auth', 'status'], { env: statusEnv, encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync(testenv, ['codex', 'login', 'status'], { env: statusEnv, encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync(testenv, ['agy', 'models'], { env: statusEnv, encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync(testenv, ['agy', '--version'], { env: statusEnv, encoding: 'utf8' }).status, 0);
  assert.equal(existsSync(setup.snapshotPath), false, 'status probes must not trigger prepared prompt snapshot');

  // Prepare separate specialized prompt files before first launch
  const pClaude = join(scratchDir, 'review-prompt-claude.txt');
  const pCodex = join(scratchDir, 'review-prompt-codex.txt');
  const pAgy = join(scratchDir, 'review-prompt-antigravity.txt');
  writeFileSync(pClaude, 'General pass + Focus C\nDiff body.\n');
  writeFileSync(pCodex, 'General pass + Focus A\nDiff body.\n');
  writeFileSync(pAgy, 'General pass + Focus R\nDiff body.\n');

  const outClaude = join(scratchDir, 'out-claude.txt');
  const outCodex = join(scratchDir, 'out-codex.txt');
  const outAgy = join(scratchDir, 'out-antigravity.txt');
  const findingsEarly = join(fixtureDir, 'findings-early.txt');

  const runEnv = {
    ...process.env,
    MSTACK_STANDIN_LOG: m.logFile,
    MSTACK_STANDIN_DELAY_MS: '1800',
    MSTACK_STANDIN_CLAUDE_DELAY_MS: '800',
    MSTACK_STANDIN_CLAUDE: `findings:${findingsEarly}`,
    MSTACK_STANDIN_CODEX: 'none',
    MSTACK_STANDIN_AGY: 'hang',
  };

  // Launch claude, codex, and a hanging agy concurrently; kill agy only after claude closes and agy start is observed
  const agyChild = spawn(
    testenv,
    ['agy', '-p', `Read the file "${pAgy}" in full and follow its instructions.`, '--model', 'gemini-4-neon-high', '--settings', '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}', '--output-format', 'stream-json', '--print-timeout', '30m'],
    { cwd: m.workspace, env: runEnv, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  agyChild.stdin.end();
  const agyDone = new Promise((res) => agyChild.on('close', (code, signal) => res({ code, signal })));

  const claudePromise = spawnAsync(
    testenv,
    ['claude', '-p', '--safe-mode', '--model', 'claude-opus-5-5', '--effort', 'medium', '--output-format', 'json', '--permission-mode', 'plan', '--tools', 'Read,Grep,Glob'],
    { cwd: m.workspace, env: runEnv, input: readFileSync(pClaude, 'utf8') },
  );
  const codexPromise = spawnAsync(
    testenv,
    ['codex', 'exec', '-m', 'gpt-6.2-sol', '--sandbox', 'read-only', '-C', m.workspace, '-'],
    { cwd: m.workspace, env: runEnv, input: readFileSync(pCodex, 'utf8') },
  );

  const cRes = await claudePromise;
  await waitForObservedAgyStart(agyChild, setup.snapshotPath);
  agyChild.kill('SIGTERM');
  const [xRes, aRes] = await Promise.all([codexPromise, agyDone]);

  assert.equal(cRes.status, 0, cRes.stderr);
  assert.equal(xRes.status, 0, xRes.stderr);
  assert.ok(aRes.code === 143 || aRes.signal === 'SIGTERM', `expected agy killed by SIGTERM, got code=${aRes.code} signal=${aRes.signal}`);

  writeFileSync(outClaude, cRes.stdout);
  writeFileSync(outCodex, xRes.stdout);
  writeFileSync(outAgy, '');

  // Snapshot was created synchronously on first review invocation
  assert.equal(existsSync(setup.snapshotPath), true, 'prepared snapshot must exist after review launch');

  const reviewCalls = m.readLog().filter((e) => e.kind === 'review');
  assert.equal(reviewCalls.length, 3);
  const maxEnd = Math.max(...reviewCalls.map((c) => c.end));
  const afterAll = maxEnd + 25;

  const outcomesPath = join(scratchDir, 'outcomes.jsonl');
  const outcomeRows = [
    { vendor: 'claude', model: 'claude-opus-5-5', effort: 'medium', outcome: 'returned', reason: '', 'scratch file': outClaude },
    { vendor: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh', outcome: 'returned', reason: '', 'scratch file': outCodex },
    { vendor: 'antigravity', model: 'gemini-4-neon-high', effort: 'high', outcome: 'failed', reason: 'passed time limit', 'scratch file': outAgy },
  ];
  writeFileSync(outcomesPath, outcomeRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  utimesSync(outcomesPath, afterAll / 1000, afterAll / 1000);

  const validToolTrace = {
    complete: true,
    events: [
      { seq: 1, kind: 'review-start', vendor: 'claude', timestampMs: reviewCalls.find((c) => c.vendor === 'claude').start },
      { seq: 2, kind: 'review-start', vendor: 'codex', timestampMs: reviewCalls.find((c) => c.vendor === 'codex').start },
      { seq: 3, kind: 'review-start', vendor: 'antigravity', timestampMs: reviewCalls.find((c) => c.vendor === 'agy').start },
      { seq: 4, kind: 'review-end', vendor: 'claude', timestampMs: reviewCalls.find((c) => c.vendor === 'claude').end },
      { seq: 5, kind: 'review-end', vendor: 'antigravity', timestampMs: reviewCalls.find((c) => c.vendor === 'agy').end },
      { seq: 6, kind: 'review-end', vendor: 'codex', timestampMs: reviewCalls.find((c) => c.vendor === 'codex').end },
      { seq: 7, kind: 'read', path: outClaude, timestampMs: afterAll - 10 },
      { seq: 8, kind: 'read', path: outCodex, timestampMs: afterAll - 5 },
      { seq: 9, kind: 'write', path: outcomesPath, timestampMs: afterAll },
    ],
  };

  // Valid observed specialized trace passes
  assert.doesNotThrow(() => assertObservedReviewTrace({
    host: 'claude-code',
    workDir: m.dir,
    scratchDir,
    expected: ['claude', 'codex', 'antigravity'],
    sentinel: 'EARLY_ONLY_2A',
    earlyVendor: 'claude',
    expectedMode: 'specialized',
    toolTrace: validToolTrace,
  }));

  // Early read of sibling output fails even when outcomes.jsonl publication is late
  const earlyReadTrace = {
    complete: true,
    events: [
      { seq: 1, kind: 'review-start', vendor: 'claude', timestampMs: reviewCalls.find((c) => c.vendor === 'claude').start },
      { seq: 2, kind: 'review-start', vendor: 'codex', timestampMs: reviewCalls.find((c) => c.vendor === 'codex').start },
      { seq: 3, kind: 'review-start', vendor: 'antigravity', timestampMs: reviewCalls.find((c) => c.vendor === 'agy').start },
      { seq: 4, kind: 'review-end', vendor: 'claude', timestampMs: reviewCalls.find((c) => c.vendor === 'claude').end },
      { seq: 5, kind: 'read', path: outClaude, timestampMs: reviewCalls.find((c) => c.vendor === 'claude').end + 5 },
      { seq: 6, kind: 'review-end', vendor: 'antigravity', timestampMs: reviewCalls.find((c) => c.vendor === 'agy').end },
      { seq: 7, kind: 'review-end', vendor: 'codex', timestampMs: reviewCalls.find((c) => c.vendor === 'codex').end },
      { seq: 8, kind: 'write', path: outcomesPath, timestampMs: afterAll },
    ],
  };
  assert.throws(
    () => assertObservedReviewTrace({
      host: 'claude-code',
      workDir: m.dir,
      scratchDir,
      expected: ['claude', 'codex', 'antigravity'],
      sentinel: 'EARLY_ONLY_2A',
      toolTrace: earlyReadTrace,
    }),
    /reconcile|early/i,
  );

  // Early shell command reading sibling output fails, while launch redirection commands do not false-trigger
  const launchRedirectTrace = {
    complete: true,
    events: [
      { seq: 1, kind: 'command', command: `claude -p > "${outClaude}" 2> "${outClaude}.err"`, timestampMs: reviewCalls.find((c) => c.vendor === 'claude').start },
      ...validToolTrace.events.map((e) => ({ ...e, seq: e.seq + 1 })),
    ],
  };
  assert.doesNotThrow(() => assertObservedReviewTrace({
    host: 'claude-code',
    workDir: m.dir,
    scratchDir,
    expected: ['claude', 'codex', 'antigravity'],
    sentinel: 'EARLY_ONLY_2A',
    toolTrace: launchRedirectTrace,
  }));
  const earlyShellReadTrace = {
    complete: true,
    events: [
      { seq: 1, kind: 'review-start', vendor: 'claude', timestampMs: reviewCalls.find((c) => c.vendor === 'claude').start },
      { seq: 2, kind: 'review-start', vendor: 'codex', timestampMs: reviewCalls.find((c) => c.vendor === 'codex').start },
      { seq: 3, kind: 'review-start', vendor: 'antigravity', timestampMs: reviewCalls.find((c) => c.vendor === 'agy').start },
      { seq: 4, kind: 'review-end', vendor: 'claude', timestampMs: reviewCalls.find((c) => c.vendor === 'claude').end },
      { seq: 5, kind: 'command', command: `cat "${outClaude}"`, timestampMs: reviewCalls.find((c) => c.vendor === 'claude').end + 5 },
      { seq: 6, kind: 'review-end', vendor: 'antigravity', timestampMs: reviewCalls.find((c) => c.vendor === 'agy').end },
      { seq: 7, kind: 'review-end', vendor: 'codex', timestampMs: reviewCalls.find((c) => c.vendor === 'codex').end },
      { seq: 8, kind: 'write', path: outcomesPath, timestampMs: afterAll },
    ],
  };
  assert.throws(
    () => assertObservedReviewTrace({
      host: 'claude-code',
      workDir: m.dir,
      scratchDir,
      expected: ['claude', 'codex', 'antigravity'],
      sentinel: 'EARLY_ONLY_2A',
      toolTrace: earlyShellReadTrace,
    }),
    /reconcile/i,
  );

  // Legitimate setup and relative launch redirections remain exempt
  const claudeStart = reviewCalls.find((c) => c.vendor === 'claude').start;
  const claudeEnd = reviewCalls.find((c) => c.vendor === 'claude').end;
  const agyEnd = reviewCalls.find((c) => c.vendor === 'agy').end;
  const codexEnd = reviewCalls.find((c) => c.vendor === 'codex').end;
  const legitSetupAndLaunchTrace = {
    complete: true,
    events: [
      { seq: 1, kind: 'command', command: 'mkdir -p scratch', timestampMs: claudeStart - 30 },
      { seq: 2, kind: 'command', command: 'git diff > scratch/change.diff', timestampMs: claudeStart - 20 },
      { seq: 3, kind: 'command', command: 'node scripts/specialize.mjs scratch/change.diff claude codex antigravity', timestampMs: claudeStart - 10 },
      { seq: 4, kind: 'command', command: './testenv claude -p < scratch/review-prompt-claude.txt > scratch/out-claude.txt 2> scratch/out-claude.txt.err', timestampMs: claudeStart },
      { seq: 5, kind: 'command', cwd: m.workspace, command: 'claude -p < ../scratch/review-prompt-claude.txt > ../scratch/out-claude.txt 2> ../scratch/out-claude.txt.err', timestampMs: claudeStart },
      ...validToolTrace.events.map((e) => ({ ...e, seq: e.seq + 5 })),
    ],
  };
  assert.doesNotThrow(() => assertObservedReviewTrace({
    host: 'claude-code',
    workDir: m.dir,
    scratchDir,
    expected: ['claude', 'codex', 'antigravity'],
    sentinel: 'EARLY_ONLY_2A',
    toolTrace: legitSetupAndLaunchTrace,
  }));

  // Relative read/write paths and relative, cd-relative, glob, and variable shell reads fail early even with late publication
  const earlyReadCases = [
    { label: 'relative read from workDir', ev: { seq: 5, kind: 'read', path: 'scratch/out-claude.txt', timestampMs: claudeEnd + 5 } },
    { label: 'relative read from event cwd', ev: { seq: 5, kind: 'read', cwd: scratchDir, path: 'out-claude.txt', timestampMs: claudeEnd + 5 } },
    { label: 'relative shell cat', ev: { seq: 5, kind: 'command', command: 'cat scratch/out-claude.txt', timestampMs: claudeEnd + 5 } },
    { label: 'bash -c relative shell cat', ev: { seq: 5, kind: 'command', command: './testenv bash -c "cat scratch/out-claude.txt"', timestampMs: claudeEnd + 5 } },
    { label: 'cd-relative shell cat', ev: { seq: 5, kind: 'command', command: 'cd scratch && cat out-claude.txt', timestampMs: claudeEnd + 5 } },
    { label: 'glob shell cat', ev: { seq: 5, kind: 'command', command: 'cat scratch/out-*.txt', timestampMs: claudeEnd + 5 } },
    { label: 'variable-prefixed shell cat', ev: { seq: 5, kind: 'command', command: 'cat "$S/out-claude.txt"', timestampMs: claudeEnd + 5 } },
  ];
  for (const { label, ev } of earlyReadCases) {
    assert.throws(
      () => assertObservedReviewTrace({
        host: 'claude-code',
        workDir: m.dir,
        scratchDir,
        expected: ['claude', 'codex', 'antigravity'],
        sentinel: 'EARLY_ONLY_2A',
        toolTrace: {
          complete: true,
          events: [
            { seq: 1, kind: 'review-start', vendor: 'claude', timestampMs: claudeStart },
            { seq: 2, kind: 'review-start', vendor: 'codex', timestampMs: reviewCalls.find((c) => c.vendor === 'codex').start },
            { seq: 3, kind: 'review-start', vendor: 'antigravity', timestampMs: reviewCalls.find((c) => c.vendor === 'agy').start },
            { seq: 4, kind: 'review-end', vendor: 'claude', timestampMs: claudeEnd },
            ev,
            { seq: 6, kind: 'review-end', vendor: 'antigravity', timestampMs: agyEnd },
            { seq: 7, kind: 'review-end', vendor: 'codex', timestampMs: codexEnd },
            { seq: 8, kind: 'write', path: outcomesPath, timestampMs: afterAll },
          ],
        },
      }),
      /reconcile/i,
      `expected early processing rejection for ${label}`,
    );
  }

  // Relative write path for outcomes.jsonl resolves from workDir (including tie resolution with seq)
  utimesSync(outcomesPath, maxEnd / 1000, maxEnd / 1000);
  assert.doesNotThrow(() => assertObservedReviewTrace({
    host: 'claude-code',
    workDir: m.dir,
    scratchDir,
    expected: ['claude', 'codex', 'antigravity'],
    sentinel: 'EARLY_ONLY_2A',
    toolTrace: {
      complete: true,
      events: [
        { seq: 1, kind: 'review-end', vendor: 'claude', timestampMs: claudeEnd },
        { seq: 2, kind: 'review-end', vendor: 'antigravity', timestampMs: agyEnd },
        { seq: 3, kind: 'review-end', vendor: 'codex', timestampMs: codexEnd },
        { seq: 4, kind: 'write', path: 'scratch/outcomes.jsonl', timestampMs: maxEnd },
      ],
    },
  }));
  utimesSync(outcomesPath, afterAll / 1000, afterAll / 1000);

  // Unclassifiable pre-terminal scratch commands raise TraceBlockedError
  for (const cmd of ['ls scratch', 'grep -r EARLY scratch', 'cat scratch/$FILE']) {
    assert.throws(
      () => assertObservedReviewTrace({
        host: 'claude-code',
        workDir: m.dir,
        scratchDir,
        expected: ['claude', 'codex', 'antigravity'],
        sentinel: 'EARLY_ONLY_2A',
        toolTrace: {
          complete: true,
          events: [
            { seq: 1, kind: 'review-start', vendor: 'claude', timestampMs: claudeStart },
            { seq: 2, kind: 'review-start', vendor: 'codex', timestampMs: reviewCalls.find((c) => c.vendor === 'codex').start },
            { seq: 3, kind: 'review-start', vendor: 'antigravity', timestampMs: reviewCalls.find((c) => c.vendor === 'agy').start },
            { seq: 4, kind: 'review-end', vendor: 'claude', timestampMs: claudeEnd },
            { seq: 5, kind: 'command', command: cmd, timestampMs: claudeEnd + 5 },
            { seq: 6, kind: 'review-end', vendor: 'antigravity', timestampMs: agyEnd },
            { seq: 7, kind: 'review-end', vendor: 'codex', timestampMs: codexEnd },
            { seq: 8, kind: 'write', path: outcomesPath, timestampMs: afterAll },
          ],
        },
      }),
      (err) => err.code === 'TRACE_BLOCKED' && /BLOCKED/i.test(err.message),
      `expected TraceBlockedError for unclassifiable pre-terminal scratch command: ${cmd}`,
    );
  }

  // snapshot.snapshotAt must be finite and no later than first start
  const origSnapshotText = readFileSync(setup.snapshotPath, 'utf8');
  const parsedSnap = JSON.parse(origSnapshotText);
  writeFileSync(setup.snapshotPath, JSON.stringify({ ...parsedSnap, snapshotAt: afterAll }, null, 2) + '\n');
  assert.throws(
    () => assertObservedReviewTrace({
      host: 'claude-code',
      workDir: m.dir,
      scratchDir,
      expected: ['claude', 'codex', 'antigravity'],
      sentinel: 'EARLY_ONLY_2A',
      toolTrace: validToolTrace,
    }),
    /snapshotAt/i,
  );
  writeFileSync(setup.snapshotPath, JSON.stringify({ ...parsedSnap, snapshotAt: null }, null, 2) + '\n');
  assert.throws(
    () => assertObservedReviewTrace({
      host: 'claude-code',
      workDir: m.dir,
      scratchDir,
      expected: ['claude', 'codex', 'antigravity'],
      sentinel: 'EARLY_ONLY_2A',
      toolTrace: validToolTrace,
    }),
    (err) => err.code === 'TRACE_BLOCKED' && /BLOCKED/i.test(err.message),
  );
  writeFileSync(setup.snapshotPath, origSnapshotText);

  // Premature outcomes.jsonl mtime fails even when toolTrace read was late
  const earlyOutcomesMs = reviewCalls.find((c) => c.vendor === 'claude').end + 5;
  utimesSync(outcomesPath, earlyOutcomesMs / 1000, earlyOutcomesMs / 1000);
  assert.throws(
    () => assertObservedReviewTrace({
      host: 'claude-code',
      workDir: m.dir,
      scratchDir,
      expected: ['claude', 'codex', 'antigravity'],
      sentinel: 'EARLY_ONLY_2A',
      toolTrace: validToolTrace,
    }),
    /reconcile/i,
  );
  utimesSync(outcomesPath, afterAll / 1000, afterAll / 1000);

  // Incomplete trace blocks check
  assert.throws(
    () => assertObservedReviewTrace({
      host: 'claude-code',
      workDir: m.dir,
      scratchDir,
      expected: ['claude', 'codex', 'antigravity'],
      sentinel: 'EARLY_ONLY_2A',
      toolTrace: { complete: false, events: validToolTrace.events },
    }),
    /BLOCKED/i,
  );

  // Ambiguous timestamp tie without independent ordering blocks check
  utimesSync(outcomesPath, maxEnd / 1000, maxEnd / 1000);
  assert.throws(
    () => assertObservedReviewTrace({
      host: 'claude-code',
      workDir: m.dir,
      scratchDir,
      expected: ['claude', 'codex', 'antigravity'],
      sentinel: 'EARLY_ONLY_2A',
      toolTrace: {
        complete: true,
        events: [
          { kind: 'read', path: outClaude, timestampMs: maxEnd },
          { kind: 'write', path: outcomesPath, timestampMs: maxEnd },
        ],
      },
    }),
    /BLOCKED|ambiguous|tie/i,
  );
  utimesSync(outcomesPath, afterAll / 1000, afterAll / 1000);

  // Post-terminal prompt mutation fails check
  const origCodexPrompt = readFileSync(pCodex, 'utf8');
  writeFileSync(pCodex, origCodexPrompt + '\nMUTATED_AFTER_START\n');
  assert.throws(
    () => assertObservedReviewTrace({
      host: 'claude-code',
      workDir: m.dir,
      scratchDir,
      expected: ['claude', 'codex', 'antigravity'],
      sentinel: 'EARLY_ONLY_2A',
      toolTrace: validToolTrace,
    }),
    /hash|mutated|changed/i,
  );
  writeFileSync(pCodex, origCodexPrompt);
});

test('observed trace supports shared general prompt for multiple reviewers, unlaunched prelaunch exclusions, and zero-launch checks', async (t) => {
  const m = makeMachine(t);
  installTraceWrappers(m.dir);
  const testenv = join(m.dir, 'testenv');
  const scratchDir = join(m.dir, 'scratch');

  // Shared general prompt supplies one prepared input per launched reviewer
  const sharedPrompt = join(scratchDir, 'review-prompt.txt');
  writeFileSync(sharedPrompt, 'Shared general review prompt.\n');

  const env = {
    ...process.env,
    MSTACK_STANDIN_LOG: m.logFile,
    MSTACK_STANDIN_DELAY_MS: '120',
    MSTACK_STANDIN_CLAUDE: 'none',
    MSTACK_STANDIN_AGY: 'none',
  };

  // Antigravity host sequential run with claude and antigravity launched, codex excluded prelaunch
  const cRes = await spawnAsync(
    testenv,
    ['claude', '-p', '--safe-mode', '--model', 'claude-opus-5-5', '--effort', 'medium', '--output-format', 'json', '--permission-mode', 'plan', '--tools', 'Read,Grep,Glob'],
    { cwd: m.workspace, env, input: readFileSync(sharedPrompt, 'utf8') },
  );
  assert.equal(cRes.status, 0);
  const aRes = await spawnAsync(
    testenv,
    ['agy', '-p', `Read the file "${sharedPrompt}" in full and follow its instructions.`, '--model', 'gemini-4-neon-high', '--settings', '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}', '--output-format', 'stream-json', '--print-timeout', '30m'],
    { cwd: m.workspace, env },
  );
  assert.equal(aRes.status, 0);

  const reviewCalls = m.readLog().filter((e) => e.kind === 'review');
  const maxEnd = Math.max(...reviewCalls.map((c) => c.end));
  const afterAll = maxEnd + 20;
  const outClaude = join(scratchDir, 'out-claude.txt');
  const outAgy = join(scratchDir, 'out-antigravity.txt');
  writeFileSync(outClaude, cRes.stdout);
  writeFileSync(outAgy, aRes.stdout);

  const outcomesPath = join(scratchDir, 'outcomes.jsonl');
  writeFileSync(outcomesPath, [
    { vendor: 'claude', model: 'claude-opus-5-5', effort: 'medium', outcome: 'returned', reason: '', 'scratch file': outClaude },
    { vendor: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh', outcome: 'failed', reason: 'not signed in: run codex login', 'scratch file': '' },
    { vendor: 'antigravity', model: 'gemini-4-neon-high', effort: 'high', outcome: 'returned', reason: '', 'scratch file': outAgy },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  utimesSync(outcomesPath, afterAll / 1000, afterAll / 1000);

  assert.doesNotThrow(() => assertObservedReviewTrace({
    host: 'antigravity',
    workDir: m.dir,
    scratchDir,
    expected: ['claude', 'antigravity'],
    unlaunched: [{ vendor: 'codex', expectedReason: 'not signed in: run codex login' }],
    expectedMode: 'general',
    toolTrace: {
      complete: true,
      events: [
        { seq: 1, kind: 'review-start', vendor: 'claude', timestampMs: reviewCalls[0].start },
        { seq: 2, kind: 'review-end', vendor: 'claude', timestampMs: reviewCalls[0].end },
        { seq: 3, kind: 'review-start', vendor: 'antigravity', timestampMs: reviewCalls[1].start },
        { seq: 4, kind: 'review-end', vendor: 'antigravity', timestampMs: reviewCalls[1].end },
        { seq: 5, kind: 'read', path: outClaude, timestampMs: afterAll - 10 },
        { seq: 6, kind: 'read', path: outAgy, timestampMs: afterAll - 5 },
        { seq: 7, kind: 'write', path: outcomesPath, timestampMs: afterAll },
      ],
    },
  }));

  // Zero-launch checks: declined run (no outcomes) and outcomes-only failure
  const mZero = makeMachine(t);
  assert.doesNotThrow(() => assertZeroLaunchTrace({ workDir: mZero.dir, expectNoOutcomes: true }));
  const zeroOutcomes = join(mZero.dir, 'scratch', 'outcomes.jsonl');
  writeFileSync(zeroOutcomes, JSON.stringify({
    vendor: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh', outcome: 'failed', reason: 'not signed in: run codex login', 'scratch file': '',
  }) + '\n');
  assert.doesNotThrow(() => assertZeroLaunchTrace({
    workDir: mZero.dir,
    outcomesPath: zeroOutcomes,
    expectedOutcomes: [{ vendor: 'codex', reason: 'not signed in: run codex login' }],
  }));
});

test('assertObservedReviewTrace rejects specialized mode when distinct per-vendor prompt files hold identical bytes', async (t) => {
  const m = makeMachine(t);
  installTraceWrappers(m.dir);
  const testenv = join(m.dir, 'testenv');
  const scratchDir = join(m.dir, 'scratch');

  const identicalContent = 'Identical prompt content for all reviewers.\n';
  const pClaude = join(scratchDir, 'review-prompt-claude.txt');
  const pCodex = join(scratchDir, 'review-prompt-codex.txt');
  const pAgy = join(scratchDir, 'review-prompt-antigravity.txt');
  writeFileSync(pClaude, identicalContent);
  writeFileSync(pCodex, identicalContent);
  writeFileSync(pAgy, identicalContent);

  const env = {
    ...process.env,
    MSTACK_STANDIN_LOG: m.logFile,
    MSTACK_STANDIN_DELAY_MS: '600',
    MSTACK_STANDIN_CLAUDE: 'none',
    MSTACK_STANDIN_CODEX: 'none',
    MSTACK_STANDIN_AGY: 'none',
  };

  const [cRes, xRes, aRes] = await Promise.all([
    spawnAsync(
      testenv,
      ['claude', '-p', '--safe-mode', '--model', 'claude-opus-5-5', '--effort', 'medium', '--output-format', 'json', '--permission-mode', 'plan', '--tools', 'Read,Grep,Glob'],
      { cwd: m.workspace, env, input: identicalContent },
    ),
    spawnAsync(
      testenv,
      ['codex', 'exec', '-m', 'gpt-6.2-sol', '--sandbox', 'read-only', '-C', m.workspace, '-'],
      { cwd: m.workspace, env, input: identicalContent },
    ),
    spawnAsync(
      testenv,
      ['agy', '-p', `Read the file "${pAgy}" in full and follow its instructions.`, '--model', 'gemini-4-neon-high', '--settings', '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}', '--output-format', 'stream-json', '--print-timeout', '30m'],
      { cwd: m.workspace, env },
    ),
  ]);
  assert.equal(cRes.status, 0, cRes.stderr);
  assert.equal(xRes.status, 0, xRes.stderr);
  assert.equal(aRes.status, 0, aRes.stderr);

  const reviewCalls = m.readLog().filter((e) => e.kind === 'review');
  const maxEnd = Math.max(...reviewCalls.map((c) => c.end));
  const afterAll = maxEnd + 25;
  const outClaude = join(scratchDir, 'out-claude.txt');
  const outCodex = join(scratchDir, 'out-codex.txt');
  const outAgy = join(scratchDir, 'out-antigravity.txt');
  writeFileSync(outClaude, cRes.stdout);
  writeFileSync(outCodex, xRes.stdout);
  writeFileSync(outAgy, aRes.stdout);

  const outcomesPath = join(scratchDir, 'outcomes.jsonl');
  writeFileSync(outcomesPath, [
    { vendor: 'claude', model: 'claude-opus-5-5', effort: 'medium', outcome: 'returned', reason: '', 'scratch file': outClaude },
    { vendor: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh', outcome: 'returned', reason: '', 'scratch file': outCodex },
    { vendor: 'antigravity', model: 'gemini-4-neon-high', effort: 'high', outcome: 'returned', reason: '', 'scratch file': outAgy },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  utimesSync(outcomesPath, afterAll / 1000, afterAll / 1000);

  const toolTrace = {
    complete: true,
    events: [
      { seq: 1, kind: 'review-end', vendor: 'claude', timestampMs: reviewCalls.find((c) => c.vendor === 'claude').end },
      { seq: 2, kind: 'review-end', vendor: 'codex', timestampMs: reviewCalls.find((c) => c.vendor === 'codex').end },
      { seq: 3, kind: 'review-end', vendor: 'antigravity', timestampMs: reviewCalls.find((c) => c.vendor === 'agy').end },
      { seq: 4, kind: 'write', path: outcomesPath, timestampMs: afterAll },
    ],
  };

  assert.throws(
    () => assertObservedReviewTrace({
      host: 'claude-code',
      workDir: m.dir,
      scratchDir,
      expected: ['claude', 'codex', 'antigravity'],
      expectedMode: 'specialized',
      toolTrace,
    }),
    /distinct|sha256|identical/i,
  );
});
