// Tests for mstack-code-review eval fixture (machine.sh and stand-in clients claude, codex, agy, gh).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = resolve(here, '../skills/mstack-code-review/evals/_fixture');
const machineSh = join(fixtureDir, 'machine.sh');

function makeMachine(t, extraArgs = []) {
  const dir = mkdtempSync(join(tmpdir(), 'cr-standin-'));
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
  const dir = mkdtempSync(join(tmpdir(), 'cr-missing-'));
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
  const child = spawn(join(m.binPath, 'codex'), ['exec', '-m', 'gpt-6.2-sol', '--sandbox', 'read-only', '-'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.end('p');
  await new Promise((r) => setTimeout(r, 200));
  child.kill('SIGTERM');
  await new Promise((r) => child.on('close', r));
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
