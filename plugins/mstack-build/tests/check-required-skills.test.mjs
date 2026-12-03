// Tests for scripts/check-required-skills.sh (--part common|session-writes|developer)
// and scripts/check-lanes.mjs (including --subagent-tier).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skill = resolve(pluginDir, 'skills', basename(pluginDir));
const scriptPath = join(skill, 'scripts/check-required-skills.sh');
const bash = spawnSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
const nodeDir = dirname(process.execPath);
const gitPath = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
const gitDir = dirname(gitPath);
const temps = [];
const temp = (prefix) => { const dir = mkdtempSync(join(tmpdir(), prefix)); temps.push(dir); return dir; };
after(() => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

const put = (dir, file = 'SKILL.md', text = 'x') => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, file), text); };
const hostSkillDir = { claude: '.claude/skills', codex: '.codex/skills', antigravity: '.gemini/config/skills' };
const commonSkills = ['mstack-find-skills', 'mstack-best-model-for', 'mstack-receive-review', 'mstack-research', 'mstack-vendors'];
const sessionSkills = ['ponytail', 'mstack-diagnose'];
const allSessionHostSkills = [...commonSkills, ...sessionSkills];
const devCore = ['ponytail', 'mstack-diagnose', 'mstack-best-model-for', 'mstack-receive-review'];
const installSnippets = {
  claude: {
    plugin: 'claude plugin install',
    cli: '-g -a claude-code -y',
    other: ['codex plugin add', 'agy plugin install', '-a codex', '-a antigravity'],
  },
  codex: {
    plugin: 'codex plugin add',
    cli: '-g -a codex -y',
    other: ['claude plugin install', 'agy plugin install', '-a claude-code', '-a antigravity'],
  },
  antigravity: {
    plugin: 'agy plugin install https://github.com/mubeda/mstack/tree/main/plugins/',
    cli: '-g -a antigravity -y',
    other: ['claude plugin install', 'codex plugin add', '-a claude-code', '-a codex'],
  },
};

function git(cwd, ...args) {
  const r = spawnSync(gitPath, args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: `${gitDir}:/usr/bin:/bin`, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' },
  });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
}

function machine(o = {}) {
  const root = temp('build-req-');
  const home = join(root, 'home'), bin = join(root, 'bin'), cwd = join(root, 'work');
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  git(cwd, 'init', '-q');
  writeFileSync(join(cwd, 'README.md'), 'init\n');
  git(cwd, 'add', 'README.md');
  git(cwd, 'commit', '-q', '-m', 'init');

  let pathEnv;
  if (o.noPython) {
    const needed = ['node', 'git', 'bash', 'find', 'grep', 'awk', 'dirname', 'basename', 'env'];
    for (const cmd of needed) {
      const found = cmd === 'node' ? process.execPath : spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).stdout.trim();
      if (found) symlinkSync(found, join(bin, cmd));
    }
    pathEnv = bin;
  } else {
    if (o.withPython) {
      writeFileSync(join(bin, 'python3'), '#!/bin/sh\nexit 0\n');
      chmodSync(join(bin, 'python3'), 0o755);
    }
    if (o.withGh) {
      writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 0\n');
      chmodSync(join(bin, 'gh'), 0o755);
    }
    pathEnv = [bin, nodeDir, gitDir, '/usr/bin', '/bin'].filter((v, i, a) => v && a.indexOf(v) === i).join(':');
  }

  for (const [name, body] of Object.entries(o.stubs ?? {})) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }

  for (const [h, list] of Object.entries(o.hostSkills ?? {})) {
    for (const s of list) put(join(home, hostSkillDir[h], s));
  }
  for (const rel of o.untracked ?? []) put(join(cwd, dirname(rel)), basename(rel));
  if (o.tracked?.length) {
    for (const rel of o.tracked) put(join(cwd, dirname(rel)), basename(rel));
    git(cwd, 'add', ...o.tracked);
    git(cwd, 'commit', '-q', '-m', 'track skills');
  }
  if (o.claudeCache) {
    const { skill: s, recorded } = o.claudeCache;
    put(join(home, '.claude', 'plugins', 'cache', 'mstack', s, '0.1.0', 'skills', s));
    const plugins = recorded ? { [`${s}@mstack`]: [{ scope: 'user' }] } : {};
    put(join(home, '.claude', 'plugins'), 'installed_plugins.json', JSON.stringify({ version: 2, plugins }));
  }
  if (o.codexCache) {
    const { skill: s, config } = o.codexCache;
    put(join(home, '.codex', 'plugins', 'cache', 'mstack', s, '0.1.0', 'skills', s));
    if (config !== undefined) put(join(home, '.codex'), 'config.toml', `[plugins."${s}@mstack"]\n${config}\n`);
  }
  if (o.antigravityPlugins) {
    for (const { base, skills } of o.antigravityPlugins) {
      const rootDir = base === 'user' ? join(home, '.gemini', 'config', 'plugins') : join(cwd, '.agents', 'plugins');
      for (const s of skills) put(join(rootDir, 'mstack-x', 'skills', s));
    }
  }

  return { root, home, bin, cwd, env: { HOME: home, PATH: pathEnv } };
}

function runCheck(m, args) {
  const r = spawnSync(bash, [scriptPath, ...args], { encoding: 'utf8', cwd: m.cwd, env: m.env });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const allOutputs = [];
const record = (r) => { allOutputs.push(r.out); return r; };

// --part common tests
for (const host of ['claude', 'codex', 'antigravity']) {
  test(`${host}: --part common passes when all 5 shared skills + node + git exist`, () => {
    const m = machine({ hostSkills: { [host]: commonSkills } });
    const r = record(runCheck(m, ['--host', host, '--part', 'common']));
    assert.equal(r.status, 0, r.out);
    assert.doesNotMatch(r.out, /MISSING/, r.out);
    for (const s of commonSkills) assert.match(r.out, new RegExp(`ok {7}${s}`), r.out);
    assert.doesNotMatch(r.out, /mstack-diagnose|ponytail/, r.out);
  });

  test(`${host}: --part common missing mstack-vendors fails with this host's install lines and mstack-setup`, () => {
    const m = machine({ hostSkills: { [host]: commonSkills.filter((s) => s !== 'mstack-vendors') } });
    const r = record(runCheck(m, ['--host', host, '--part', 'common']));
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /MISSING {2}mstack-vendors/, r.out);
    const pluginExpect = host === 'antigravity'
      ? `${installSnippets[host].plugin}mstack-vendors`
      : `${installSnippets[host].plugin} mstack-vendors@mstack`;
    assert.ok(r.out.includes(pluginExpect), r.out);
    assert.ok(r.out.includes(installSnippets[host].cli), r.out);
    assert.match(r.out, /mstack-setup/, r.out);
    for (const forbidden of installSnippets[host].other) {
      assert.ok(!r.out.includes(forbidden), `unexpected other-host text "${forbidden}" in:\n${r.out}`);
    }
  });

  for (const req of ['mstack-find-skills', 'mstack-best-model-for', 'mstack-receive-review', 'mstack-research']) {
    test(`${host}: --part common missing ${req} fails`, () => {
      const m = machine({ hostSkills: { [host]: commonSkills.filter((s) => s !== req) } });
      const r = record(runCheck(m, ['--host', host, '--part', 'common']));
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, new RegExp(`MISSING {2}${req}`), r.out);
    });
  }
}

test('no reviewer row on any host in --part common or --part session-writes', () => {
  for (const host of ['claude', 'codex', 'antigravity']) {
    const m = machine({ hostSkills: { [host]: allSessionHostSkills } });
    const rc = record(runCheck(m, ['--host', host, '--part', 'common']));
    const rs = record(runCheck(m, ['--host', host, '--part', 'session-writes']));
    assert.equal(rc.status, 0, rc.out);
    assert.equal(rs.status, 0, rs.out);
    assert.doesNotMatch(`${rc.out}\n${rs.out}`, /codex skill|claude-review|logged in/i);
  }
});

test('--part common --github passes with logged-in gh and fails with signed-out gh for either way of working', () => {
  const okM = machine({ hostSkills: { claude: commonSkills }, withGh: true });
  const okR = record(runCheck(okM, ['--host=claude', '--part=common', '--github']));
  assert.equal(okR.status, 0, okR.out);
  assert.match(okR.out, /^ok {7}gh CLI logged in/m, okR.out);

  const badM = machine({ hostSkills: { claude: commonSkills }, stubs: { gh: 'exit 1' } });
  const badR = record(runCheck(badM, ['--host', 'claude', '--part', 'common', '--github']));
  assert.equal(badR.status, 1, badR.out);
  assert.match(badR.out, /^MISSING {2}gh CLI logged in/m, badR.out);
});

// New combined behavior test from Task 3.1 Step 1:
test('leader with common skills and developer needs but no ponytail/mstack-diagnose: common and developer pass, session-writes fails', () => {
  const m = machine({ hostSkills: { claude: commonSkills, codex: devCore } });
  const rCommon = record(runCheck(m, ['--host', 'claude', '--part', 'common']));
  const rDev = record(runCheck(m, ['--host', 'claude', '--part', 'developer', '--developer', 'codex']));
  const rSession = record(runCheck(m, ['--host', 'claude', '--part', 'session-writes']));
  assert.equal(rCommon.status, 0, rCommon.out);
  assert.equal(rDev.status, 0, rDev.out);
  assert.equal(rSession.status, 1, rSession.out);
  assert.match(rSession.out, /MISSING {2}ponytail/, rSession.out);
  assert.match(rSession.out, /MISSING {2}mstack-diagnose/, rSession.out);
});

// --part session-writes tests
test('antigravity: ponytail note printed once when ponytail present, not when missing', () => {
  const withP = machine({ hostSkills: { antigravity: allSessionHostSkills } });
  const r1 = record(runCheck(withP, ['--host', 'antigravity', '--part', 'session-writes']));
  assert.equal(r1.status, 0, r1.out);
  assert.equal((r1.out.match(/hooks do not run in Antigravity/g) ?? []).length, 1, r1.out);

  const noP = machine({ hostSkills: { antigravity: allSessionHostSkills.filter((s) => s !== 'ponytail') } });
  const r2 = record(runCheck(noP, ['--host', 'antigravity', '--part', 'session-writes']));
  assert.equal(r2.status, 1, r2.out);
  assert.match(r2.out, /MISSING {2}ponytail/, r2.out);
  assert.doesNotMatch(r2.out, /hooks do not run in Antigravity/, r2.out);
});

test('antigravity: skills in user and workspace plugin folders count', () => {
  for (const base of ['user', 'workspace']) {
    const m = machine({ antigravityPlugins: [{ base, skills: allSessionHostSkills }] });
    const rc = record(runCheck(m, ['--host', 'antigravity', '--part', 'common']));
    const rs = record(runCheck(m, ['--host', 'antigravity', '--part', 'session-writes']));
    assert.equal(rc.status, 0, rc.out);
    assert.equal(rs.status, 0, rs.out);
    for (const s of commonSkills) assert.match(rc.out, new RegExp(`ok {7}${s}`), rc.out);
    for (const s of sessionSkills) assert.match(rs.out, new RegExp(`ok {7}${s}`), rs.out);
  }
});

test('antigravity: --part session-writes --web-ui with missing ui-ux-pro-max prints one WARN and exits 0', () => {
  const m = machine({ hostSkills: { antigravity: allSessionHostSkills }, withPython: true });
  const r = record(runCheck(m, ['--host', 'antigravity', '--part', 'session-writes', '--web-ui']));
  assert.equal(r.status, 0, r.out);
  const warnLines = r.out.split(/\r?\n/).filter((l) => /^WARN\s+/.test(l));
  assert.equal(warnLines.length, 1, r.out);
  assert.match(warnLines[0], /ui-ux-pro-max/, r.out);
});

for (const host of ['claude', 'codex']) {
  test(`${host}: --part session-writes --web-ui with missing ui-ux-pro-max fails`, () => {
    const m = machine({ hostSkills: { [host]: allSessionHostSkills }, withPython: true });
    const r = record(runCheck(m, ['--host', host, '--part', 'session-writes', '--web-ui']));
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /MISSING {2}ui-ux-pro-max/, r.out);
  });
}

// --part developer tests
test('antigravity host, codex developer: one ponytail note across common + developer parts', () => {
  const m = machine({ hostSkills: { antigravity: [...commonSkills, 'ponytail'], codex: devCore } });
  const p1 = record(runCheck(m, ['--host', 'antigravity', '--part', 'common']));
  const p2 = record(runCheck(m, ['--host', 'antigravity', '--part', 'developer', '--developer', 'codex']));
  assert.equal(p1.status, 0, p1.out);
  assert.equal(p2.status, 0, p2.out);
  assert.equal((`${p1.out}\n${p2.out}`.match(/hooks do not run in Antigravity/g) ?? []).length, 1);
});

test('claude host, codex developer: no ponytail note', () => {
  const m = machine({ hostSkills: { claude: [...commonSkills, 'ponytail'], codex: devCore } });
  const p1 = record(runCheck(m, ['--host', 'claude', '--part', 'common']));
  const p2 = record(runCheck(m, ['--host', 'claude', '--part', 'developer', '--developer', 'codex']));
  assert.equal(p1.status, 0, p1.out);
  assert.equal(p2.status, 0, p2.out);
  assert.doesNotMatch(`${p1.out}\n${p2.out}`, /hooks do not run in Antigravity/);
});

test('codex host, claude developer: missing mstack-diagnose prints claude install lines and mstack-setup', () => {
  const m = machine({ hostSkills: { claude: devCore.filter((s) => s !== 'mstack-diagnose') } });
  const r = record(runCheck(m, ['--host', 'codex', '--part', 'developer', '--developer', 'claude']));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /MISSING {2}mstack-diagnose/, r.out);
  assert.ok(r.out.includes('claude plugin install mstack-diagnose@mstack'), r.out);
  assert.ok(r.out.includes('-g -a claude-code -y'), r.out);
  assert.match(r.out, /mstack-setup/, r.out);
});

test('codex: claude developer in-copy vs outside-copy skill resolution', () => {
  const mUntracked = machine({
    hostSkills: { claude: devCore.filter((s) => s !== 'mstack-diagnose') },
    untracked: ['.claude/skills/mstack-diagnose/SKILL.md'],
  });
  const rUntracked = record(runCheck(mUntracked, ['--host', 'codex', '--part', 'developer', '--developer', 'claude']));
  assert.equal(rUntracked.status, 0, rUntracked.out);
  assert.match(rUntracked.out, /^ok\s+mstack-diagnose outside-copy /m, rUntracked.out);
  assert.ok(rUntracked.out.includes(join(mUntracked.cwd, '.claude/skills/mstack-diagnose/SKILL.md')), rUntracked.out);

  const mUser = machine({ hostSkills: { claude: devCore } });
  const rUser = record(runCheck(mUser, ['--host', 'codex', '--part', 'developer', '--developer', 'claude']));
  assert.equal(rUser.status, 0, rUser.out);
  assert.ok(rUser.out.includes(join(mUser.home, '.claude/skills/mstack-diagnose/SKILL.md')), rUser.out);

  const mTracked = machine({
    hostSkills: { claude: devCore.filter((s) => s !== 'mstack-diagnose') },
    tracked: ['.claude/skills/mstack-diagnose/SKILL.md'],
  });
  const rTracked = record(runCheck(mTracked, ['--host', 'codex', '--part', 'developer', '--developer', 'claude']));
  assert.equal(rTracked.status, 0, rTracked.out);
  assert.match(rTracked.out, /^ok\s+mstack-diagnose in-copy \.claude\/skills\/mstack-diagnose\/SKILL\.md$/m, rTracked.out);

  const mMissing = machine({ hostSkills: { claude: devCore.filter((s) => s !== 'mstack-diagnose'), codex: ['mstack-diagnose'] } });
  const rMissing = record(runCheck(mMissing, ['--host', 'codex', '--part', 'developer', '--developer', 'claude']));
  assert.equal(rMissing.status, 1, rMissing.out);
  assert.match(rMissing.out, /^MISSING {2}mstack-diagnose/m, rMissing.out);
});

test('claude: codex developer with mstack-diagnose untracked in .agents/skills is ok', () => {
  const m = machine({
    hostSkills: { codex: devCore.filter((s) => s !== 'mstack-diagnose') },
    untracked: ['.agents/skills/mstack-diagnose/SKILL.md'],
  });
  const r = record(runCheck(m, ['--host', 'claude', '--part', 'developer', '--developer', 'codex']));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^ok {7}mstack-diagnose/m, r.out);
});

test('developer --web-ui requires ui-ux-pro-max and Python 3 on developer side', () => {
  const mNoUiCodex = machine({ hostSkills: { codex: devCore }, withPython: true });
  const r1 = record(runCheck(mNoUiCodex, ['--host', 'claude', '--part', 'developer', '--developer', 'codex', '--web-ui']));
  assert.equal(r1.status, 1, r1.out);
  assert.match(r1.out, /^MISSING {2}ui-ux-pro-max/m, r1.out);
  assert.doesNotMatch(r1.out, /^WARN/m, r1.out);

  const mNoUiClaude = machine({ hostSkills: { claude: devCore }, withPython: true });
  const r2 = record(runCheck(mNoUiClaude, ['--host', 'antigravity', '--part', 'developer', '--developer', 'claude', '--web-ui']));
  assert.equal(r2.status, 1, r2.out);
  assert.match(r2.out, /^MISSING {2}ui-ux-pro-max/m, r2.out);

  const mNoPy = machine({ hostSkills: { codex: [...devCore, 'ui-ux-pro-max'] }, noPython: true });
  const r3 = record(runCheck(mNoPy, ['--host', 'claude', '--part', 'developer', '--developer', 'codex', '--web-ui']));
  assert.equal(r3.status, 1, r3.out);
  assert.match(r3.out, /^MISSING {2}Python 3 on PATH/m, r3.out);
});

test('the developer part runs no client and prints no host-part line', () => {
  const logDir = temp('build-noclient-');
  const log = join(logDir, 'called.log');
  const stubs = {
    codex: `echo "codex $*" >> "${log}"; exit 1`,
    claude: `echo "claude $*" >> "${log}"; exit 1`,
    agy: `echo "agy $*" >> "${log}"; exit 1`,
  };
  const m = machine({ hostSkills: { codex: devCore, claude: devCore }, stubs });
  const r1 = record(runCheck(m, ['--host', 'claude', '--part', 'developer', '--developer', 'codex']));
  const r2 = record(runCheck(m, ['--host', 'codex', '--part', 'developer', '--developer', 'claude']));
  for (const r of [r1, r2]) {
    assert.equal(r.status, 0, r.out);
    assert.doesNotMatch(r.out, /node on PATH|git on PATH|mstack-find-skills|mstack-research|mstack-vendors|gh CLI/, r.out);
  }
  assert.throws(() => readFileSync(log, 'utf8'), { code: 'ENOENT' });
});

test('developer plugin cache requires install record, active installPath, and boundary checks', () => {
  const unrecClaude = machine({ hostSkills: { claude: devCore.filter((s) => s !== 'mstack-diagnose') }, claudeCache: { skill: 'mstack-diagnose', recorded: false } });
  assert.equal(runCheck(unrecClaude, ['--host', 'codex', '--part', 'developer', '--developer', 'claude']).status, 1);
  const recClaude = machine({ hostSkills: { claude: devCore.filter((s) => s !== 'mstack-diagnose') }, claudeCache: { skill: 'mstack-diagnose', recorded: true } });
  const rc = runCheck(recClaude, ['--host', 'codex', '--part', 'developer', '--developer', 'claude']);
  assert.equal(rc.status, 0, rc.out);
  assert.match(rc.out, /^ok\s+mstack-diagnose outside-copy \//m, rc.out);

  const disabledCodex = machine({ hostSkills: { codex: devCore.filter((s) => s !== 'mstack-diagnose') }, codexCache: { skill: 'mstack-diagnose', config: 'enabled = false' } });
  assert.equal(runCheck(disabledCodex, ['--host', 'claude', '--part', 'developer', '--developer', 'codex']).status, 1);
  const enabledCodex = machine({ hostSkills: { codex: devCore.filter((s) => s !== 'mstack-diagnose') }, codexCache: { skill: 'mstack-diagnose', config: 'enabled = true' } });
  assert.equal(runCheck(enabledCodex, ['--host', 'claude', '--part', 'developer', '--developer', 'codex']).status, 0);

  // Active installPath resolution when two cached versions exist
  for (const activeVer of ['0.1.0', '0.2.0']) {
    const staleVer = activeVer === '0.1.0' ? '0.2.0' : '0.1.0';
    const m = machine({ hostSkills: { claude: devCore.filter((s) => s !== 'mstack-diagnose') } });
    const v1 = join(m.home, '.claude', 'plugins', 'cache', 'mstack', 'mstack-diagnose', '0.1.0');
    const v2 = join(m.home, '.claude', 'plugins', 'cache', 'mstack', 'mstack-diagnose', '0.2.0');
    const active = activeVer === '0.1.0' ? v1 : v2;
    put(join(v1, 'skills', 'mstack-diagnose'));
    put(join(v2, 'skills', 'mstack-diagnose'));
    put(join(m.home, '.claude', 'plugins'), 'installed_plugins.json', JSON.stringify({
      version: 2,
      plugins: { 'mstack-diagnose@mstack': [{ scope: 'user', installPath: active }] },
    }));
    const r = record(runCheck(m, ['--host', 'codex', '--part', 'developer', '--developer', 'claude']));
    assert.equal(r.status, 0, r.out);
    assert.ok(r.out.includes(`outside-copy ${join(active, 'skills', 'mstack-diagnose', 'SKILL.md')}`), r.out);
    assert.ok(!r.out.includes(`/${staleVer}/`), r.out);
  }
});

test('claude/codex host, antigravity developer: passes with all 4 skills, warns on missing ui-ux-pro-max, fails when missing a required skill', () => {
  for (const host of ['claude', 'codex']) {
    const mOk = machine({ hostSkills: { antigravity: devCore }, withPython: true });
    const rOk = record(runCheck(mOk, ['--host', host, '--part', 'developer', '--developer', 'antigravity', '--web-ui']));
    assert.equal(rOk.status, 0, `${host}: ${rOk.out}`);
    assert.match(rOk.out, /^WARN\s+ui-ux-pro-max:/m, rOk.out);

    const mMiss = machine({ hostSkills: { antigravity: devCore.filter((s) => s !== 'mstack-receive-review') } });
    const rMiss = record(runCheck(mMiss, ['--host', host, '--part', 'developer', '--developer', 'antigravity']));
    assert.equal(rMiss.status, 1, `${host}: ${rMiss.out}`);
    assert.match(rMiss.out, /MISSING\s+mstack-receive-review/, rMiss.out);
    assert.match(rMiss.out, /agy plugin install https:\/\/github\.com\/mubeda\/mstack\/tree\/main\/plugins\/mstack-receive-review/, rMiss.out);
  }
});

test('antigravity developer rejects untracked workspace .agents/skills that dev-copy excludes, accepts tracked ones', () => {
  const mUntracked = machine({
    hostSkills: { antigravity: devCore.filter((s) => s !== 'mstack-diagnose') },
    untracked: ['.agents/skills/mstack-diagnose/SKILL.md'],
  });
  const rUntracked = record(runCheck(mUntracked, ['--host', 'codex', '--part', 'developer', '--developer', 'antigravity']));
  assert.equal(rUntracked.status, 1, `untracked workspace skill should not satisfy copy developer:\n${rUntracked.out}`);
  assert.match(rUntracked.out, /MISSING\s+mstack-diagnose/, rUntracked.out);

  const mTracked = machine({
    hostSkills: { antigravity: devCore.filter((s) => s !== 'mstack-diagnose') },
    tracked: ['.agents/skills/mstack-diagnose/SKILL.md'],
  });
  const rTracked = record(runCheck(mTracked, ['--host', 'codex', '--part', 'developer', '--developer', 'antigravity']));
  assert.equal(rTracked.status, 0, `tracked workspace skill reaches dev-copy:\n${rTracked.out}`);
});

test('missing third-party dependency prints remediation naming mstack-setup', () => {
  const m = machine({ hostSkills: { claude: devCore.filter((s) => s !== 'ponytail') } });
  const r = record(runCheck(m, ['--host', 'codex', '--part', 'developer', '--developer', 'claude']));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /MISSING {2}ponytail/, r.out);
  assert.match(r.out, /mstack-setup/, r.out);
});

// Invalid arguments
for (const args of [
  [],
  ['--host', 'claude'],
  ['--part', 'common'],
  ['--host', 'claude', '--part', 'bogus'],
  ['--host', 'claude', '--part', 'developer'],
  ['--host', 'antigravity', '--part', 'developer', '--developer', 'antigravity'],
  ['--host', 'claude', '--part', 'developer', '--developer', 'claude'],
  ['--host', 'codex', '--part', 'developer', '--developer', 'codex'],
  ['--host', 'claude', '--part', 'common', '--web-ui'],
  ['--host', 'claude', '--part', 'common', '--developer', 'codex'],
  ['--host', 'claude', '--part', 'session-writes', '--github'],
  ['--host', 'claude', '--part', 'session-writes', '--developer', 'codex'],
  ['--host', 'claude', '--part', 'developer', '--developer', 'codex', '--github'],
  ['--host', 'claude', '--part', 'common', '--bogus'],
]) {
  test(`invalid args exit 2: ${args.join(' ') || '(none)'}`, () => {
    const m = machine();
    const r = record(runCheck(m, args));
    assert.equal(r.status, 2, r.out);
  });
}

test('no part names, checks or installs a bridge', () => {
  const src = readFileSync(scriptPath, 'utf8');
  assert.doesNotMatch(src, /bridge/i);
  for (const out of allOutputs) assert.doesNotMatch(out, /bridge/i);
});

// check-lanes.mjs tests (including --subagent-tier)
const allow = ['--allow', 'cheap=small-model-x', '--allow', 'standard=mid-model-x', '--allow', 'most capable=big-model-x'];
function lanes(rows, extraArgs = allow) {
  const file = join(temp('build-lanes-'), 'lane-table.md');
  writeFileSync(file, ['| Lane | Items | Plan tier | Tier | Model | Effort | Reason |', '|---|---|---|---|---|---|---|', ...rows].join('\n') + '\n');
  const r = spawnSync(process.execPath, [join(skill, 'scripts/check-lanes.mjs'), ...extraArgs, file], { encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

test('check-lanes: standard lane passes', () => {
  assert.equal(lanes(['| A | 1.1 | standard | standard | mid-model-x | medium | |']).status, 0);
});
test('check-lanes: cheap lane on most capable without reason fails and names lane', () => {
  const r = lanes(['| B | 1.2 | cheap | cheap | big-model-x | low | |']);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /\bB\b/);
});
test('check-lanes: high effort without escalated fails', () => {
  assert.equal(lanes(['| C | 2.1 | most capable | most capable | big-model-x | high | hard design |']).status, 1);
});
test('check-lanes: Antigravity subagent tier passes with - and fails with effort or full model id', () => {
  assert.equal(lanes(['| A | 1.1 | standard | standard | flash | - | |'], ['--subagent-tier', 'flash', '--subagent-tier', 'pro', '--allow', 'standard=flash']).status, 0);
  const badEff = lanes(['| A | 1.1 | standard | standard | flash | medium | |'], ['--subagent-tier', 'flash', '--subagent-tier', 'pro', '--allow', 'standard=flash']);
  assert.equal(badEff.status, 1, badEff.out);
  assert.match(badEff.out, /lane A: a subagent tier takes no effort; write -/);
  const badTier = lanes(['| A | 1.1 | most capable | most capable | flash | - | |'], ['--subagent-tier', 'flash', '--subagent-tier', 'pro', '--allow', 'most capable=pro']);
  assert.equal(badTier.status, 1, badTier.out);
  const badDash = lanes(['| A | 1.1 | standard | standard | mid-model-x | - | |']);
  assert.equal(badDash.status, 1, badDash.out);
  assert.match(badDash.out, /lane A: Effort "-"/);
  const badId = lanes(['| A | 1.1 | most capable | most capable | gemini-4-neon-high | medium | complex concurrency |'], ['--subagent-tier', 'flash', '--subagent-tier', 'pro', '--allow', 'most capable=pro']);
  assert.equal(badId.status, 1, badId.out);
  assert.match(badId.out, /lane A:.*gemini-4-neon-high.*subagent tier/);
});
