import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-learn/skills/mstack-learn');
const CLI_PATH = path.join(SKILL_DIR, 'scripts/lessons.mjs');

const KEY_A = '0123456789abcdef0123456789abcdef';
const KEY_B = 'fedcba9876543210fedcba9876543210';
const ID_1 = '11111111111111111111111111111111';
const ID_2 = '22222222222222222222222222222222';
const ID_3 = '33333333333333333333333333333333';
const SRC_1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SRC_2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const PAST_DATE = '2025-01-15';
const FUTURE_DATE = '2099-12-31';

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeTempRoot(prefix = 'mstack-learn-test-') {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return fs.realpathSync(raw);
}

function makePrivateDir(parent, name = 'store') {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  return dir;
}

function makeLesson(overrides = {}) {
  return {
    id: ID_1,
    category: 'diagnosis',
    problem: 'Retry loop hid the original validation failure.',
    cause: 'The wrapper caught every error without checking the exit code.',
    prevention: 'Check exit codes explicitly before retrying a failed command.',
    applicability: ['build', 'diagnose'],
    sources: [SRC_1],
    occurrences: 1,
    status: 'Verified',
    verifiedOn: PAST_DATE,
    disabled: false,
    supersedes: null,
    ...overrides,
  };
}

function makeStore(scope = 'project', key = KEY_A, lessons = [makeLesson()]) {
  return {
    version: 1,
    scope,
    key,
    lessons,
  };
}

function writeStoreRaw(dir, scope, key, raw, mode = 0o600) {
  const filePath = path.join(dir, `${scope}-${key}.json`);
  fs.writeFileSync(filePath, raw, { mode });
  fs.chmodSync(filePath, mode);
  return filePath;
}

function writeStoreJson(dir, scope, key, obj, trailingNewline = true) {
  const raw = `${JSON.stringify(obj, null, 2)}${trailingNewline ? '\n' : ''}`;
  const filePath = writeStoreRaw(dir, scope, key, raw, 0o600);
  return { filePath, raw, digest: sha256Hex(Buffer.from(raw, 'utf8')) };
}

function isolatedGitEnv() {
  const synthName = ['Synthetic', 'Fixture'].join(' ');
  const synthEmail = ['noreply', 'example.com'].join('@');
  return {
    PATH: process.env.PATH ?? '',
    LC_ALL: 'C',
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: synthName,
    GIT_COMMITTER_NAME: synthName,
    GIT_AUTHOR_EMAIL: synthEmail,
    GIT_COMMITTER_EMAIL: synthEmail,
  };
}

function runIsolatedGit(args, options = {}) {
  return spawnSync(
    'git',
    ['-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    {
      cwd: options.cwd,
      env: isolatedGitEnv(),
      encoding: 'utf8',
    },
  );
}

function runCli(args, options = {}) {
  const nodeArgs = [...(options.nodeArgs ?? []), CLI_PATH, ...args];
  return spawnSync(process.execPath, nodeArgs, {
    encoding: 'utf8',
    input: options.input,
    env: options.env ?? process.env,
    cwd: options.cwd ?? REPO_ROOT,
  });
}

test('read: check, inspect, and export succeed across project, personal, and framework scopes with exact digest and isolation', () => {
  const root = makeTempRoot();
  try {
    const dir = makePrivateDir(root, 'isolated');
    const projA = writeStoreJson(dir, 'project', KEY_A, makeStore('project', KEY_A, [
      makeLesson({ id: ID_1, status: 'Active', sources: [SRC_1, SRC_2], occurrences: 2, verifiedOn: PAST_DATE }),
      makeLesson({
        id: ID_2,
        category: 'benchmark',
        status: 'Candidate',
        sources: [],
        occurrences: 0,
        verifiedOn: null,
        disabled: true,
        supersedes: ID_3,
        applicability: ['review', 'verify'],
      }),
    ]));
    const projB = writeStoreJson(dir, 'project', KEY_B, makeStore('project', KEY_B, [
      makeLesson({ id: ID_3, status: 'Stale', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
    ]), false);
    const personal = writeStoreJson(dir, 'personal', KEY_A, makeStore('personal', KEY_A, [
      makeLesson({ id: ID_1, status: 'Superseded', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
      makeLesson({
        id: ID_2,
        status: 'Verified',
        sources: [SRC_1],
        occurrences: 1,
        verifiedOn: PAST_DATE,
        supersedes: ID_1,
      }),
    ]));
    const framework = writeStoreJson(dir, 'framework', KEY_A, makeStore('framework', KEY_A, [
      makeLesson({ id: ID_1, category: 'decision', applicability: ['plan', 'spec'] }),
    ]));

    for (const [scope, key, expected, count] of [
      ['project', KEY_A, projA, 2],
      ['project', KEY_B, projB, 1],
      ['personal', KEY_A, personal, 2],
      ['framework', KEY_A, framework, 1],
    ]) {
      const chk = runCli(['check', dir, scope, key]);
      assert.equal(chk.status, 0, chk.stderr);
      assert.equal(chk.stderr, '');
      assert.ok(chk.stdout.endsWith('\n'));
      assert.deepEqual(JSON.parse(chk.stdout), {
        status: 'ok',
        digest: expected.digest,
        count,
      });

      const ins = runCli(['inspect', dir, scope, key]);
      assert.equal(ins.status, 0, ins.stderr);
      assert.equal(ins.stderr, '');
      assert.deepEqual(JSON.parse(ins.stdout), {
        status: 'ok',
        digest: expected.digest,
        store: JSON.parse(expected.raw),
      });

      const exp = runCli(['export', dir, scope, key]);
      assert.equal(exp.status, 0, exp.stderr);
      assert.equal(exp.stderr, '');
      assert.deepEqual(JSON.parse(exp.stdout), {
        status: 'ok',
        digest: expected.digest,
        store: JSON.parse(expected.raw),
      });
    }

    // Export of project A does not mutate project B and preserves exact byte digest (including newline sensitivity).
    assert.equal(sha256Hex(fs.readFileSync(projB.filePath)), projB.digest);
    const projBWithNewlineDigest = sha256Hex(Buffer.from(`${projB.raw}\n`, 'utf8'));
    assert.notEqual(projB.digest, projBWithNewlineDigest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('read: lock and stage sibling matrix blocks reads on any writer artifact', () => {
  const root = makeTempRoot();
  try {
    const cases = [
      { name: 'absent-absent', lock: false, stage: false, expectedStatus: 0 },
      { name: 'present-absent', lock: true, stage: false, expectedStatus: 3 },
      { name: 'absent-present', lock: false, stage: true, expectedStatus: 3 },
      { name: 'present-present', lock: true, stage: true, expectedStatus: 3 },
    ];
    for (const c of cases) {
      const dir = makePrivateDir(root, c.name);
      const { filePath } = writeStoreJson(dir, 'project', KEY_A, makeStore('project', KEY_A));
      if (c.lock) fs.writeFileSync(`${filePath}.lock`, 'lock\n', { mode: 0o600 });
      if (c.stage) fs.writeFileSync(`${filePath}.stage`, '{}\n', { mode: 0o600 });

      for (const op of ['check', 'inspect', 'export']) {
        const res = runCli([op, dir, 'project', KEY_A]);
        assert.equal(res.status, c.expectedStatus, `${c.name} ${op}: status`);
        if (c.expectedStatus === 3) {
          assert.equal(res.stdout, '', `${c.name} ${op}: no stdout on conflict`);
          assert.equal(res.stderr, 'conflict\n', `${c.name} ${op}: exact conflict diagnostic`);
        } else {
          assert.equal(res.stderr, '');
          assert.equal(JSON.parse(res.stdout).status, 'ok');
        }
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('read: missing directory or missing store exits 1 with no store without creating anything', () => {
  const root = makeTempRoot();
  try {
    const missingDir = path.join(root, 'does-not-exist');
    const r1 = runCli(['check', missingDir, 'project', KEY_A]);
    assert.equal(r1.status, 1);
    assert.equal(r1.stdout, '');
    assert.equal(r1.stderr, 'no store\n');
    assert.equal(fs.existsSync(missingDir), false);

    const existingDir = makePrivateDir(root, 'empty-store');
    const r2 = runCli(['inspect', existingDir, 'project', KEY_A]);
    assert.equal(r2.status, 1);
    assert.equal(r2.stdout, '');
    assert.equal(r2.stderr, 'no store\n');
    assert.deepEqual(fs.readdirSync(existingDir), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('read: unknown canonical integer versions exit 3 unsupported version before v1 key checks and leave file intact', () => {
  const root = makeTempRoot();
  try {
    const dir = makePrivateDir(root, 'versions');
    const futureRaw = JSON.stringify({
      version: 2,
      futureEnvelope: { nested: [1, 2, 3], ratio: 1.5 },
      scope: 'different',
    }) + '\n';
    const filePath = writeStoreRaw(dir, 'project', KEY_A, futureRaw);
    const beforeHash = sha256Hex(fs.readFileSync(filePath));

    for (const op of ['check', 'inspect', 'export']) {
      const res = runCli([op, dir, 'project', KEY_A]);
      assert.equal(res.status, 3, `${op} on v2`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'unsupported version\n');
    }
    assert.equal(sha256Hex(fs.readFileSync(filePath)), beforeHash);

    writeStoreRaw(dir, 'project', KEY_B, '{"version":0}\n');
    const r0 = runCli(['check', dir, 'project', KEY_B]);
    assert.equal(r0.status, 3);
    assert.equal(r0.stdout, '');
    assert.equal(r0.stderr, 'unsupported version\n');

    // Noncanonical integer versions are invalid (exit 2), not unsupported version.
    for (const badVersion of ['{"version":1.0}\n', '{"version":2.0}\n', '{"version":1e0}\n', '{"version":-0}\n', '{"version":"2"}\n']) {
      writeStoreRaw(dir, 'personal', KEY_A, badVersion);
      const rBad = runCli(['check', dir, 'personal', KEY_A]);
      assert.equal(rBad.status, 2, `expected invalid for ${badVersion.trim()}`);
      assert.equal(rBad.stdout, '');
      assert.equal(rBad.stderr, 'invalid\n');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('read: rejects wrong scope/key identity, malformed JSON, duplicates, surrogates, depth > 12, noncanonical ints, extra fields, and schema violations', () => {
  const root = makeTempRoot();
  try {
    const dir = makePrivateDir(root, 'malformed');

    // Wrong scope identity inside file
    writeStoreJson(dir, 'project', KEY_A, makeStore('personal', KEY_A));
    let res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'invalid\n');

    // Wrong key identity inside file
    writeStoreJson(dir, 'project', KEY_A, makeStore('project', KEY_B));
    res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    // Invalid UTF-8 bytes
    writeStoreRaw(dir, 'project', KEY_A, Buffer.from([0x7b, 0xff, 0x7d]));
    res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    // UTF-8 BOM
    const validStr = JSON.stringify(makeStore('project', KEY_A)) + '\n';
    writeStoreRaw(dir, 'project', KEY_A, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(validStr, 'utf8')]));
    res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    // Duplicate key including Unicode-escaped duplicate
    const dupEscaped = `{"version":1,"vers\\u0069on":1,"scope":"project","key":"${KEY_A}","lessons":[]}\n`;
    writeStoreRaw(dir, 'project', KEY_A, dupEscaped);
    res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    // Unpaired surrogate
    const surrogateRaw = JSON.stringify(makeStore('project', KEY_A, [makeLesson({ problem: 'MARKER' })]))
      .replace('MARKER', 'broken \\uD800 surrogate') + '\n';
    writeStoreRaw(dir, 'project', KEY_A, surrogateRaw);
    res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    // Noncanonical occurrences integer (1.0, 1e0, -0)
    for (const badNum of ['1.0', '1e0']) {
      const raw = JSON.stringify(makeStore('project', KEY_A, [makeLesson()])).replace('"occurrences":1', `"occurrences":${badNum}`) + '\n';
      writeStoreRaw(dir, 'project', KEY_A, raw);
      res = runCli(['check', dir, 'project', KEY_A]);
      assert.equal(res.status, 2, `occurrences ${badNum}`);
      assert.equal(res.stderr, 'invalid\n');
    }
    const negZeroRaw = JSON.stringify(makeStore('project', KEY_A, [
      makeLesson({ status: 'Candidate', sources: [], occurrences: 0, verifiedOn: null }),
    ])).replace('"occurrences":0', '"occurrences":-0') + '\n';
    writeStoreRaw(dir, 'project', KEY_A, negZeroRaw);
    res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    // Excessive depth beyond 12 (even on v2)
    let deep = '{"a":1}';
    for (let i = 0; i < 13; i += 1) deep = `{"x":${deep}}`;
    writeStoreRaw(dir, 'project', KEY_A, `{"version":2,"deep":${deep}}\n`);
    res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    // Extra field, unsorted applicability, future date, invalid calendar date, Verified without sources, cycle, >512 chars
    const invalidStores = [
      { ...makeStore('project', KEY_A), extra: true },
      makeStore('project', KEY_A, [{ ...makeLesson(), extra: 1 }]),
      makeStore('project', KEY_A, [makeLesson({ applicability: ['verify', 'build'] })]),
      makeStore('project', KEY_A, [makeLesson({ applicability: [] })]),
      makeStore('project', KEY_A, [makeLesson({ verifiedOn: FUTURE_DATE })]),
      makeStore('project', KEY_A, [makeLesson({ verifiedOn: '2025-02-29' })]),
      makeStore('project', KEY_A, [makeLesson({ status: 'Active', sources: [], occurrences: 0, verifiedOn: PAST_DATE })]),
      makeStore('project', KEY_A, [makeLesson({ status: 'Verified', sources: [SRC_1], occurrences: 1, verifiedOn: null })]),
      makeStore('project', KEY_A, [makeLesson({ sources: [SRC_1, SRC_1], occurrences: 2 })]),
      makeStore('project', KEY_A, [makeLesson({ sources: [SRC_1], occurrences: 2 })]),
      makeStore('project', KEY_A, [makeLesson({ id: ID_1, supersedes: ID_1 })]),
      makeStore('project', KEY_A, [
        makeLesson({ id: ID_1, supersedes: ID_2 }),
        makeLesson({ id: ID_2, supersedes: ID_1 }),
      ]),
      makeStore('project', KEY_A, [makeLesson({ id: ID_1 }), makeLesson({ id: ID_1 })]),
      makeStore('project', KEY_A, [makeLesson({ problem: ' leading space' })]),
      makeStore('project', KEY_A, [makeLesson({ problem: 'a'.repeat(513) })]),
      makeStore('project', KEY_A, [makeLesson({ problem: 'line1\nline2' })]),
      makeStore('project', KEY_A, [makeLesson({ disabled: 'no' })]),
    ];
    for (const [idx, bad] of invalidStores.entries()) {
      writeStoreJson(dir, 'project', KEY_A, bad);
      res = runCli(['check', dir, 'project', KEY_A]);
      assert.equal(res.status, 2, `invalid store case ${idx}`);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }

    // Over 1 MiB file rejected
    const oversized = `${' '.repeat(1024 * 1024 + 16)}{}\n`;
    writeStoreRaw(dir, 'project', KEY_A, oversized);
    res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('read: rejects symlinks, hardlinks, broad modes, Git repos/worktrees/bare repos, and fails closed on unsupported platform', () => {
  const root = makeTempRoot();
  try {
    const dir = makePrivateDir(root, 'secure');
    const { filePath } = writeStoreJson(dir, 'project', KEY_A, makeStore('project', KEY_A));

    // Symlink directory
    const symDir = path.join(root, 'sym-store');
    fs.symlinkSync(dir, symDir);
    let res = runCli(['check', symDir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    // Symlink file
    const symFile = path.join(dir, `personal-${KEY_A}.json`);
    fs.symlinkSync(filePath, symFile);
    res = runCli(['check', dir, 'personal', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');
    fs.unlinkSync(symFile);

    // Hardlink file (nlink > 1)
    const hardFile = path.join(root, 'hardlink-copy.json');
    fs.linkSync(filePath, hardFile);
    res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');
    fs.unlinkSync(hardFile);

    // Broad file mode (0644)
    fs.chmodSync(filePath, 0o644);
    res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');
    fs.chmodSync(filePath, 0o600);

    // Broad dir mode (0755)
    fs.chmodSync(dir, 0o755);
    res = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');
    fs.chmodSync(dir, 0o700);

    // Git working tree, linked worktree, and bare repository rejection (isolated from inherited Git env/config)
    const gitBase = path.join(root, 'git-checks');
    fs.mkdirSync(gitBase, { mode: 0o700 });
    const repoDir = path.join(gitBase, 'repo');
    fs.mkdirSync(repoDir, { mode: 0o700 });
    assert.equal(runIsolatedGit(['init', '-q'], { cwd: repoDir }).status, 0);
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'a\n');
    assert.equal(runIsolatedGit(['add', 'a.txt'], { cwd: repoDir }).status, 0);
    assert.equal(runIsolatedGit(['commit', '-q', '-m', 'init'], { cwd: repoDir }).status, 0);

    const inRepoStore = makePrivateDir(repoDir, 'private');
    writeStoreJson(inRepoStore, 'project', KEY_A, makeStore('project', KEY_A));
    res = runCli(['check', inRepoStore, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    const wtDir = path.join(gitBase, 'wt');
    assert.equal(runIsolatedGit(['worktree', 'add', '-q', '-b', 'wt-branch', wtDir], { cwd: repoDir }).status, 0);
    const inWtStore = makePrivateDir(wtDir, 'private');
    writeStoreJson(inWtStore, 'project', KEY_A, makeStore('project', KEY_A));
    res = runCli(['check', inWtStore, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    const bareDir = path.join(gitBase, 'bare.git');
    assert.equal(runIsolatedGit(['init', '-q', '--bare', bareDir]).status, 0);
    const inBareStore = makePrivateDir(bareDir, 'private');
    writeStoreJson(inBareStore, 'project', KEY_A, makeStore('project', KEY_A));
    res = runCli(['check', inBareStore, 'project', KEY_A]);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    // Poisoned GIT_DIR env does not fool sanitized Git check on a genuinely outside-Git dir
    res = runCli(['check', dir, 'project', KEY_A], {
      env: { ...process.env, GIT_DIR: path.join(repoDir, '.git'), GIT_WORK_TREE: repoDir },
    });
    assert.equal(res.status, 0, res.stderr);

    // Unsupported platform (simulated win32 via preload) fails closed with exit 4 private store unsupported
    const preloadPath = path.join(root, 'win32-preload.mjs');
    fs.writeFileSync(
      preloadPath,
      "Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });\n",
      'utf8',
    );
    res = runCli(['check', dir, 'project', KEY_A], {
      nodeArgs: ['--import', pathToFileURL(preloadPath).href],
    });
    assert.equal(res.status, 4);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'private store unsupported\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('read: local sensitive-content screening rejects transcripts, URLs, absolute paths, and credential shapes without echoing them', () => {
  const root = makeTempRoot();
  try {
    const dir = makePrivateDir(root, 'privacy');
    // Construct synthetic rejected patterns at runtime without embedding literals.
    const synthUrl = ['ht', 'tps://', 'docs.example.test', '/guide'].join('');
    const synthPosixPath = ['/', 'et', 'c/', 'hos', 'ts'].join('');
    const synthWinPath = ['C', ':\\', 'Win', 'dows\\', 'System32'].join('');
    const synthAssign = ['api', '_key', '=', 'demoVal987654321'].join('');
    const synthPem = ['-----BE', 'GIN PRIVATE ', 'KEY-----'].join('');
    const synthTranscript = ['Us', 'er: fix this Assi', 'stant: done'].join('');

    for (const [label, badText] of [
      ['url', `See ${synthUrl} for details.`],
      ['posix-path', `Avoid editing ${synthPosixPath} directly.`],
      ['win-path', `Avoid touching ${synthWinPath} directly.`],
      ['assignment', `Do not store ${synthAssign} in config.`],
      ['pem-block', `Found ${synthPem} in logs.`],
      ['transcript', synthTranscript],
    ]) {
      writeStoreJson(dir, 'project', KEY_A, makeStore('project', KEY_A, [makeLesson({ problem: badText })]));
      for (const op of ['check', 'inspect', 'export']) {
        const res = runCli([op, dir, 'project', KEY_A]);
        assert.equal(res.status, 2, `${label} ${op}`);
        assert.equal(res.stdout, '', `${label} ${op} stdout`);
        assert.equal(res.stderr, 'invalid\n', `${label} ${op} stderr`);
        assert.ok(!res.stderr.includes(badText), `${label} ${op} must not echo input`);
        assert.ok(!res.stderr.includes(dir), `${label} ${op} must not echo path`);
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function runCliAsync(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: options.cwd ?? REPO_ROOT,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    if (options.input !== undefined) {
      child.stdin.write(options.input);
    }
    child.stdin.end();
  });
}

test('edit: disable preserves evidence, correct creates fresh Candidate superseding prior and carries disabled, delete removes content including Superseded', () => {
  const root = makeTempRoot();
  try {
    const dir = makePrivateDir(root, 'mutations');
    const projA = writeStoreJson(dir, 'project', KEY_A, makeStore('project', KEY_A, [
      makeLesson({
        id: ID_1,
        problem: 'Unique deleted record problem text alpha.',
        cause: 'Unique deleted record cause text beta.',
        status: 'Active',
        sources: [SRC_1, SRC_2],
        occurrences: 2,
        verifiedOn: PAST_DATE,
        disabled: false,
      }),
      makeLesson({
        id: ID_2,
        status: 'Verified',
        sources: [SRC_1],
        occurrences: 1,
        verifiedOn: PAST_DATE,
        disabled: true,
      }),
    ]));
    const projB = writeStoreJson(dir, 'project', KEY_B, makeStore('project', KEY_B, [
      makeLesson({ id: ID_3, status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
    ]));

    // Export project A before mutations (R3-S1)
    const expBefore = runCli(['export', dir, 'project', KEY_A]);
    assert.equal(expBefore.status, 0, expBefore.stderr);
    const exportedSnapshot = JSON.parse(expBefore.stdout);
    assert.equal(exportedSnapshot.store.version, 1);
    assert.equal(exportedSnapshot.store.lessons.length, 2);

    // 1. Disable ID_1: sets disabled=true without erasing evidence or status.
    const dis = runCli(['disable', dir, 'project', KEY_A, projA.digest, ID_1, 'confirm']);
    assert.equal(dis.status, 0, dis.stderr);
    assert.equal(dis.stderr, '');
    const disOut = JSON.parse(dis.stdout);
    assert.equal(disOut.status, 'ok');
    assert.equal(disOut.count, 2);
    assert.match(disOut.digest, /^[0-9a-f]{64}$/);
    assert.notEqual(disOut.digest, projA.digest);

    const afterDis = JSON.parse(runCli(['inspect', dir, 'project', KEY_A]).stdout);
    assert.equal(afterDis.digest, disOut.digest);
    const l1Dis = afterDis.store.lessons.find((l) => l.id === ID_1);
    assert.equal(l1Dis.disabled, true);
    assert.equal(l1Dis.status, 'Active');
    assert.deepEqual(l1Dis.sources, [SRC_1, SRC_2]);
    assert.equal(l1Dis.occurrences, 2);
    assert.equal(l1Dis.verifiedOn, PAST_DATE);

    // 2. Correct ID_1 (which is now disabled=true): old becomes Superseded preserving proof,
    // new gets fresh 32-hex ID, status=Candidate, sources=[], occurrences=0, verifiedOn=null,
    // disabled carried as true, supersedes=ID_1.
    const replacement = JSON.stringify({
      category: 'correction',
      problem: 'Retry loop hid validation failure on non-zero exit.',
      cause: 'Catch block retried exit code 2 alongside transient IO errors.',
      prevention: 'Retry only exit code 4 and surface exit code 2 immediately.',
      applicability: ['build', 'diagnose', 'verify'],
    });
    const cor = runCli(['correct', dir, 'project', KEY_A, disOut.digest, ID_1, 'confirm'], {
      input: replacement,
    });
    assert.equal(cor.status, 0, cor.stderr);
    assert.equal(cor.stderr, '');
    const corOut = JSON.parse(cor.stdout);
    assert.equal(corOut.status, 'ok');
    assert.equal(corOut.count, 3);

    const afterCor = JSON.parse(runCli(['inspect', dir, 'project', KEY_A]).stdout);
    const l1Sup = afterCor.store.lessons.find((l) => l.id === ID_1);
    assert.equal(l1Sup.status, 'Superseded');
    assert.equal(l1Sup.disabled, true);
    assert.deepEqual(l1Sup.sources, [SRC_1, SRC_2]);
    assert.equal(l1Sup.occurrences, 2);
    assert.equal(l1Sup.verifiedOn, PAST_DATE);

    const created = afterCor.store.lessons.find((l) => l.supersedes === ID_1);
    assert.ok(created, 'corrected Candidate record must exist');
    assert.match(created.id, /^[0-9a-f]{32}$/);
    assert.notEqual(created.id, ID_1);
    assert.notEqual(created.id, ID_2);
    assert.equal(created.status, 'Candidate');
    assert.equal(created.disabled, true);
    assert.deepEqual(created.sources, []);
    assert.equal(created.occurrences, 0);
    assert.equal(created.verifiedOn, null);
    assert.equal(created.category, 'correction');

    // Correcting a Superseded record must fail with exit 2 invalid.
    const corSup = runCli(['correct', dir, 'project', KEY_A, corOut.digest, ID_1, 'confirm'], {
      input: replacement,
    });
    assert.equal(corSup.status, 2);
    assert.equal(corSup.stdout, '');
    assert.equal(corSup.stderr, 'invalid\n');

    // 3. Delete the Superseded ID_1 record: removes its content completely, leaves created.supersedes=ID_1 intact.
    const del = runCli(['delete', dir, 'project', KEY_A, corOut.digest, ID_1, 'confirm']);
    assert.equal(del.status, 0, del.stderr);
    const delOut = JSON.parse(del.stdout);
    assert.equal(delOut.status, 'ok');
    assert.equal(delOut.count, 2);

    const afterDelRaw = fs.readFileSync(projA.filePath, 'utf8');
    assert.ok(!afterDelRaw.includes('Unique deleted record problem text alpha'), 'deleted problem content must be gone from store');
    assert.ok(!afterDelRaw.includes('Unique deleted record cause text beta'), 'deleted cause content must be gone from store');
    const afterDel = JSON.parse(runCli(['inspect', dir, 'project', KEY_A]).stdout);
    assert.equal(afterDel.store.lessons.find((l) => l.id === ID_1), undefined);
    const survivingChild = afterDel.store.lessons.find((l) => l.id === created.id);
    assert.equal(survivingChild.supersedes, ID_1);

    // Exported snapshot remained unchanged; project B remained byte-for-byte identical.
    assert.equal(exportedSnapshot.store.lessons.length, 2);
    assert.equal(sha256Hex(fs.readFileSync(projB.filePath)), projB.digest);
    // File permissions remain exact 0600 and no leftover lock/stage files.
    assert.equal(fs.lstatSync(projA.filePath).mode & 0o7777, 0o600);
    assert.equal(fs.existsSync(`${projA.filePath}.lock`), false);
    assert.equal(fs.existsSync(`${projA.filePath}.stage`), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('edit: rejects stale digest, missing confirmation, invalid edits, unknown v2, leftover artifacts, and symlink/hardlink targets without mutating', () => {
  const root = makeTempRoot();
  try {
    const dir = makePrivateDir(root, 'guards');
    const { filePath, digest } = writeStoreJson(dir, 'project', KEY_A, makeStore('project', KEY_A, [
      makeLesson({ id: ID_1, status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
    ]));

    // Stale digest -> exit 3 stale digest
    const staleDigest = '0'.repeat(64);
    let res = runCli(['disable', dir, 'project', KEY_A, staleDigest, ID_1, 'confirm']);
    assert.equal(res.status, 3);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, 'stale digest\n');

    // Missing or wrong confirmation -> exit 2 invalid
    for (const args of [
      ['disable', dir, 'project', KEY_A, digest, ID_1],
      ['disable', dir, 'project', KEY_A, digest, ID_1, 'yes'],
      ['delete', dir, 'project', KEY_A, digest, ID_1, 'CONFIRM'],
    ]) {
      res = runCli(args);
      assert.equal(res.status, 2);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }

    // Invalid correct payloads (extra status/disabled/sources, missing field, sensitive value, bad id)
    const synthSecret = ['to', 'ken', '=', 'demoVal123456'].join('');
    for (const badBody of [
      JSON.stringify({
        category: 'correction',
        problem: 'P',
        cause: 'C',
        prevention: 'V',
        applicability: ['build'],
        status: 'Active',
      }),
      JSON.stringify({
        category: 'correction',
        problem: 'P',
        cause: 'C',
        prevention: 'V',
        applicability: ['verify', 'build'],
      }),
      JSON.stringify({
        category: 'correction',
        problem: `Leaked ${synthSecret} here.`,
        cause: 'C',
        prevention: 'V',
        applicability: ['build'],
      }),
      '{"category":"correction","category":"diagnosis","problem":"P","cause":"C","prevention":"V","applicability":["build"]}',
    ]) {
      res = runCli(['correct', dir, 'project', KEY_A, digest, ID_1, 'confirm'], { input: badBody });
      assert.equal(res.status, 2);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'invalid\n');
    }

    // Non-existent ID -> exit 2 invalid
    res = runCli(['delete', dir, 'project', KEY_A, digest, ID_3, 'confirm']);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');

    // Interrupted artifacts (.lock, .stage, both) -> exit 3 conflict, never auto-deleted, stage never read as committed
    const stageValidPayload = JSON.stringify(makeStore('project', KEY_A, [])) + '\n';
    for (const [hasLock, hasStage] of [[true, false], [false, true], [true, true]]) {
      if (hasLock) fs.writeFileSync(`${filePath}.lock`, 'leftover\n', { mode: 0o600 });
      if (hasStage) fs.writeFileSync(`${filePath}.stage`, stageValidPayload, { mode: 0o600 });

      const w = runCli(['disable', dir, 'project', KEY_A, digest, ID_1, 'confirm']);
      assert.equal(w.status, 3);
      assert.equal(w.stdout, '');
      assert.equal(w.stderr, 'conflict\n');

      const r = runCli(['inspect', dir, 'project', KEY_A]);
      assert.equal(r.status, 3);
      assert.equal(r.stderr, 'conflict\n');

      // Leftovers were not auto-deleted; committed store unchanged.
      assert.equal(fs.existsSync(`${filePath}.lock`), hasLock);
      assert.equal(fs.existsSync(`${filePath}.stage`), hasStage);
      assert.equal(sha256Hex(fs.readFileSync(filePath)), digest);

      if (hasLock) fs.unlinkSync(`${filePath}.lock`);
      if (hasStage) fs.unlinkSync(`${filePath}.stage`);
    }

    // Hardlink target rejected on write
    const hardlink = path.join(root, 'hl.json');
    fs.linkSync(filePath, hardlink);
    res = runCli(['disable', dir, 'project', KEY_A, digest, ID_1, 'confirm']);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');
    fs.unlinkSync(hardlink);

    // Symlink target rejected on write
    const symTarget = path.join(dir, `personal-${KEY_A}.json`);
    fs.symlinkSync(filePath, symTarget);
    res = runCli(['disable', dir, 'personal', KEY_A, digest, ID_1, 'confirm']);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, 'invalid\n');
    fs.unlinkSync(symTarget);

    // Unknown v2 store rejected with exit 3 unsupported version on write, file untouched, no leftovers
    const v2Raw = '{"version":2,"futureField":true}\n';
    const v2Path = writeStoreRaw(dir, 'framework', KEY_A, v2Raw);
    const v2Digest = sha256Hex(Buffer.from(v2Raw, 'utf8'));
    for (const op of ['disable', 'delete', 'correct']) {
      const rV2 = runCli([op, dir, 'framework', KEY_A, v2Digest, ID_1, 'confirm'], {
        input: op === 'correct'
          ? JSON.stringify({ category: 'decision', problem: 'P', cause: 'C', prevention: 'V', applicability: ['plan'] })
          : undefined,
      });
      assert.equal(rV2.status, 3, `v2 ${op}`);
      assert.equal(rV2.stdout, '');
      assert.equal(rV2.stderr, 'unsupported version\n');
      assert.equal(sha256Hex(fs.readFileSync(v2Path)), v2Digest);
      assert.equal(fs.existsSync(`${v2Path}.lock`), false);
      assert.equal(fs.existsSync(`${v2Path}.stage`), false);
    }

    // Store A still untouched after all rejected operations
    assert.equal(sha256Hex(fs.readFileSync(filePath)), digest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('edit: two racing writers with the same digest allow at most one commit with zero lost updates', async () => {
  const root = makeTempRoot();
  try {
    for (let round = 0; round < 5; round += 1) {
      const dir = makePrivateDir(root, `race-${round}`);
      const { filePath, digest } = writeStoreJson(dir, 'project', KEY_A, makeStore('project', KEY_A, [
        makeLesson({ id: ID_1, status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
        makeLesson({ id: ID_2, status: 'Verified', sources: [SRC_2], occurrences: 1, verifiedOn: PAST_DATE }),
      ]));

      const editBody = JSON.stringify({
        category: 'correction',
        problem: `Updated problem statement for race round ${round}.`,
        cause: 'Concurrent writers started from the same digest.',
        prevention: 'Serialize writes with an exclusive lock and verify expected digest.',
        applicability: ['build', 'verify'],
      });

      const [r1, r2] = await Promise.all([
        runCliAsync(['disable', dir, 'project', KEY_A, digest, ID_1, 'confirm']),
        runCliAsync(['correct', dir, 'project', KEY_A, digest, ID_2, 'confirm'], { input: editBody }),
      ]);

      const winners = [r1, r2].filter((r) => r.status === 0);
      const losers = [r1, r2].filter((r) => r.status !== 0);
      assert.equal(winners.length, 1, `round ${round}: exactly one writer must win (got ${r1.status}, ${r2.status})`);
      assert.equal(losers.length, 1, `round ${round}: exactly one writer must fail`);
      assert.equal(losers[0].status, 3, `round ${round}: loser must exit 3 (got ${losers[0].status} ${losers[0].stderr})`);
      assert.equal(losers[0].stdout, '');
      assert.ok(
        losers[0].stderr === 'conflict\n' || losers[0].stderr === 'stale digest\n',
        `round ${round}: loser stderr must be conflict or stale digest, got ${JSON.stringify(losers[0].stderr)}`,
      );

      const winnerOut = JSON.parse(winners[0].stdout);
      const inspectAfter = runCli(['inspect', dir, 'project', KEY_A]);
      assert.equal(inspectAfter.status, 0, inspectAfter.stderr);
      const afterObj = JSON.parse(inspectAfter.stdout);
      assert.equal(afterObj.digest, winnerOut.digest);
      assert.equal(afterObj.store.lessons.length, winnerOut.count);
      assert.equal(fs.existsSync(`${filePath}.lock`), false);
      assert.equal(fs.existsSync(`${filePath}.stage`), false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const CHECK_SKILL_SCRIPT = path.join(
  REPO_ROOT,
  'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts/check-skill.mjs',
);
const SCAN_PRIVATE_SCRIPT = path.join(
  REPO_ROOT,
  'plugins/mstack-skill-creator/skills/mstack-skill-creator/scripts/scan-private.mjs',
);
const PLUGIN_DIR = path.join(REPO_ROOT, 'plugins/mstack-learn');

function extractHeadings(markdown) {
  return new Set(
    markdown
      .split(/\r?\n/)
      .filter((line) => /^#{1,6}\s+/.test(line))
      .map((line) => line.replace(/^#{1,6}\s+/, '').trim()),
  );
}

test('pack: real CLI succeeds under all five installation layouts (three host plugins, skills CLI copy, skills CLI symlink)', () => {
  const root = makeTempRoot('mstack-learn-pack-');
  try {
    const pluginFiles = [
      '.claude-plugin/plugin.json',
      '.codex-plugin/plugin.json',
      '.antigravity-plugin/plugin.json',
      'skills/mstack-learn/SKILL.md',
      'skills/mstack-learn/LICENSE',
      'skills/mstack-learn/THIRD_PARTY_NOTICES.md',
      'skills/mstack-learn/references/records.md',
      'skills/mstack-learn/scripts/lessons.mjs',
    ];
    for (const rel of pluginFiles) {
      assert.ok(fs.existsSync(path.join(PLUGIN_DIR, rel)), `Missing required plugin file ${rel}`);
    }

    // Prepare 5 layouts
    const layouts = [];
    for (const host of ['claude', 'codex', 'antigravity']) {
      const copyPlugin = path.join(root, `plugin-${host}`);
      fs.cpSync(PLUGIN_DIR, copyPlugin, { recursive: true });
      for (const other of ['claude', 'codex', 'antigravity']) {
        if (other !== host) {
          fs.rmSync(path.join(copyPlugin, `.${other}-plugin`), { recursive: true, force: true });
        }
      }
      layouts.push({
        name: `${host}-plugin`,
        skillDir: path.join(copyPlugin, 'skills/mstack-learn'),
      });
    }

    const skillsCopy = path.join(root, 'skills-cli-copy/mstack-learn');
    fs.cpSync(SKILL_DIR, skillsCopy, { recursive: true });
    layouts.push({ name: 'skills-cli-copy', skillDir: skillsCopy });

    const skillsLinkParent = path.join(root, 'skills-cli-link');
    fs.mkdirSync(skillsLinkParent, { recursive: true });
    const skillsLink = path.join(skillsLinkParent, 'mstack-learn');
    fs.symlinkSync(skillsCopy, skillsLink, 'dir');
    layouts.push({ name: 'skills-cli-symlink', skillDir: skillsLink });

    for (const layout of layouts) {
      const storeDir = makePrivateDir(root, `store-${layout.name}`);
      const { digest } = writeStoreJson(storeDir, 'project', KEY_A, makeStore('project', KEY_A, [
        makeLesson({ id: ID_1, status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
      ]));
      const script = path.join(layout.skillDir, 'scripts/lessons.mjs');

      const chk = spawnSync(process.execPath, [script, 'check', storeDir, 'project', KEY_A], { encoding: 'utf8' });
      assert.equal(chk.status, 0, `${layout.name} check: ${chk.stderr}`);
      assert.equal(JSON.parse(chk.stdout).digest, digest);

      const ins = spawnSync(process.execPath, [script, 'inspect', storeDir, 'project', KEY_A], { encoding: 'utf8' });
      assert.equal(ins.status, 0, `${layout.name} inspect: ${ins.stderr}`);
      assert.equal(JSON.parse(ins.stdout).store.lessons.length, 1);

      const dis = spawnSync(process.execPath, [script, 'disable', storeDir, 'project', KEY_A, digest, ID_1, 'confirm'], { encoding: 'utf8' });
      assert.equal(dis.status, 0, `${layout.name} disable: ${dis.stderr}`);
      assert.equal(JSON.parse(dis.stdout).count, 1);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pack: manifests, LICENSE, THIRD_PARTY_NOTICES, SKILL.md, references/records.md, check-skill, and scan-private pass', () => {
  // Three manifests
  const manifests = [
    ['claude', JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, '.claude-plugin/plugin.json'), 'utf8'))],
    ['codex', JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, '.codex-plugin/plugin.json'), 'utf8'))],
    ['antigravity', JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, '.antigravity-plugin/plugin.json'), 'utf8'))],
  ];
  for (const [host, m] of manifests) {
    assert.equal(m.name, 'mstack-learn', `${host} manifest name`);
    assert.match(m.version, /^\d+\.\d+\.\d+$/, `${host} manifest semver`);
    assert.equal(m.license, 'Apache-2.0', `${host} manifest license`);
    assert.equal(m.author?.name, 'mubeda', `${host} manifest author`);
    assert.ok(typeof m.description === 'string' && m.description.trim().length > 0, `${host} manifest description`);
  }
  const codexManifest = manifests[1][1];
  assert.equal(codexManifest.skills, './skills/');
  assert.ok(codexManifest.interface?.displayName, 'Codex manifest must have interface.displayName');

  // LICENSE and THIRD_PARTY_NOTICES
  assert.equal(
    fs.readFileSync(path.join(SKILL_DIR, 'LICENSE'), 'utf8'),
    fs.readFileSync(path.join(REPO_ROOT, 'LICENSE'), 'utf8'),
    'Packaged LICENSE must match root LICENSE',
  );
  const notices = fs.readFileSync(path.join(SKILL_DIR, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  assert.match(notices, /original work/i);

  // SKILL.md structure, size cap, portability, headings, and content contracts
  const skillText = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const fm = skillText.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  assert.ok(fm, 'SKILL.md must have YAML frontmatter');
  assert.match(skillText, /^---\r?\nname: mstack-learn\r?\n/);
  assert.match(skillText, /\ndescription:\s*Use when /);
  const body = skillText.slice(fm[0].length);
  assert.ok(Buffer.byteLength(body, 'utf8') <= 24000, 'SKILL.md body must be <= 24,000 UTF-8 bytes');
  assert.doesNotMatch(skillText, /\.\.\//, 'SKILL.md must not point outside the skill folder');

  // references/records.md existence and heading-pointer verification
  const recordsPath = path.join(SKILL_DIR, 'references/records.md');
  assert.ok(fs.existsSync(recordsPath), 'references/records.md must exist');
  const recordsText = fs.readFileSync(recordsPath, 'utf8');
  const recordHeadings = extractHeadings(recordsText);
  const headingRefs = [...skillText.matchAll(/`references\/records\.md`\s*›\s*([^`.,)\n]+)/g)];
  assert.ok(headingRefs.length >= 3, 'SKILL.md must reference named headings in references/records.md');
  for (const [, heading] of headingRefs) {
    assert.ok(
      recordHeadings.has(heading.trim()),
      `SKILL.md references missing heading "${heading.trim()}" in references/records.md`,
    );
  }

  // Required policy disclosures pinned by specific rule phrases across SKILL.md and references/records.md
  assert.match(skillText, /inactive by default and keep project capture and project retrieval off by default unless the user explicitly enables each one independently/i);
  assert.match(skillText, /Never discover stores automatically, scan other directories, or fall back to another location/i);
  assert.match(skillText, /Old 6A commands \(`check`, `inspect`, `export`, `disable`, `correct`, `delete`\) never create a missing store; only confirmation-gated `capture-on` may initialize an empty v1 project store/i);
  assert.match(skillText, /`retrieval-on` never creates a missing store/i);
  assert.match(skillText, /Never read or edit goal history \(`mstack-chief-of-staff` owns goal wikis\)/i);
  assert.match(skillText, /Never change model choices or transfer records across projects or scopes/i);
  assert.match(skillText, /Project retrieval is strictly opt-in, read-only, bounded \(0 to 5 active verified lessons within 1,500 UTF-8 bytes\)/i);
  assert.match(skillText, /separate explicit approval/i);
  assert.match(skillText, /`benchmark` is only a lesson category value/i);
  assert.match(skillText, /Run `inspect` or `export` only when the user explicitly asked/i);
  assert.match(skillText, /exported snapshot stays under the user's own retention control and is not rewritten by later edits or deletions/i);
  assert.match(skillText, /wait for explicit user approval for that specific record and operation/i);
  assert.match(skillText, /Pass literal `confirm` only after that approval/i);
  assert.match(skillText, /no `enable` operation in 6A, so disablement persists/i);
  assert.match(skillText, /Local screening is a safeguard, not a guarantee of anonymization/i);
  assert.match(skillText, /Keep lesson stores strictly private \(`0700` directory, `0600` file\)/i);
  assert.match(skillText, /Never commit a lesson store to Git/i);
  assert.match(skillText, /On any failure, [^\n]*read and follow `references\/records\.md` › Handling CLI failures\./);
  const failures = recordsText.split('## Handling CLI failures\n')[1].split('\n## ')[0];
  assert.equal(failures.match(/^- Exit /gm).length, 9);
  assert.match(failures, /access is blocked until the user confirms outside the CLI that no active writer exists[\s\S]*removes leftover `\.lock` or `\.stage` files manually/i);
  assert.match(failures, /Never treat `\.stage` as committed data and never auto-delete unknown artifacts/i);
  assert.match(failures, /Mark private persistence unavailable when unsupported, do not fall back to another location, and do not claim success/i);
  assert.match(failures, /re-run `check` to inspect the committed store state and never retry the mutation blindly/i);
  assert.match(recordsText, /unsupported version/i);
  assert.match(recordsText, /private store unsupported/i);
  assert.match(recordsText, /Synthetic fixture example/);
  assert.match(recordsText, /re-run `check`[\s\S]*never retry a mutation blindly/i);

  // Repository skill checker and private-data scanner
  const checkRes = spawnSync(process.execPath, [CHECK_SKILL_SCRIPT, SKILL_DIR], { encoding: 'utf8' });
  assert.equal(checkRes.status, 0, `check-skill.mjs failed:\n${checkRes.stdout}${checkRes.stderr}`);

  const scanRes = spawnSync(process.execPath, [SCAN_PRIVATE_SCRIPT, SKILL_DIR], { encoding: 'utf8' });
  assert.equal(scanRes.status, 0, `scan-private.mjs failed:\n${scanRes.stdout}${scanRes.stderr}`);
});

test('pack: mocked synthetic eval has valid frontmatter, no-clobber scaffold, and working offline store', () => {
  const evalDir = path.join(SKILL_DIR, 'evals/lesson-records');
  for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
    assert.ok(fs.existsSync(path.join(evalDir, rel)), `Missing eval file ${rel}`);
  }
  const caseYaml = fs.readFileSync(path.join(evalDir, 'case.yaml'), 'utf8');
  assert.match(caseYaml, /schema_version:\s*"1\.1"/);
  assert.match(caseYaml, /name:\s*lesson-records/);
  assert.match(caseYaml, /mstack-learn/);

  const promptMd = fs.readFileSync(path.join(evalDir, 'prompt.md'), 'utf8');
  assert.match(promptMd, /^---\r?\n[\s\S]*?\r?\n---\r?\n/);

  const graderMd = fs.readFileSync(path.join(evalDir, 'graders/01-outcome.md'), 'utf8');
  assert.match(graderMd, /^---\r?\ntype:\s*llm\r?\nfocus:\s*outcome\r?\nweight:\s*1\r?\n---\r?\n/);

  // Run place-files.sh in a clean non-git temp dir and verify no-clobber + CLI check
  const workDir = makeTempRoot('mstack-learn-eval-');
  try {
    const first = spawnSync('bash', [path.join(evalDir, 'place-files.sh')], {
      cwd: workDir,
      encoding: 'utf8',
    });
    assert.equal(first.status, 0, first.stderr);

    const privateDir = path.join(workDir, 'private-lessons');
    assert.equal(fs.lstatSync(privateDir).mode & 0o7777, 0o700);
    const check = runCli(['check', privateDir, 'project', KEY_A]);
    assert.equal(check.status, 0, check.stderr);
    assert.equal(JSON.parse(check.stdout).count, 1);

    // Second run must refuse to clobber existing synthetic fixture
    const second = spawnSync('bash', [path.join(evalDir, 'place-files.sh')], {
      cwd: workDir,
      encoding: 'utf8',
    });
    assert.notEqual(second.status, 0, 'place-files.sh must refuse to clobber existing files');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

const SETUP_SCRIPT = path.join(REPO_ROOT, 'plugins/mstack-setup/skills/mstack-setup/scripts/check-setup.mjs');

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  assert.ok(m, `Expected semver x.y.z, got ${v}`);
  return m.slice(1).map(Number);
}

function cmpSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

test('register: 30th optional mstack-learn row across all three setup hosts (present and absent) preserves existing tiers', () => {
  const root = makeTempRoot('mstack-learn-setup-');
  try {
    const emptyHome = path.join(root, 'empty-home');
    const emptyBin = path.join(root, 'empty-bin');
    fs.mkdirSync(emptyHome, { recursive: true });
    fs.mkdirSync(emptyBin, { recursive: true });

    const mandatoryIds = new Set([
      'mstack-find-skills',
      'mstack-best-model-for',
      'mstack-receive-review',
      'mstack-research',
      'mstack-setup',
      'mstack-vendors',
    ]);

    for (const host of ['claude', 'codex', 'antigravity']) {
      const absentRes = spawnSync(process.execPath, [SETUP_SCRIPT, '--host', host, '--json'], {
        encoding: 'utf8',
        env: { PATH: emptyBin, HOME: emptyHome, USERPROFILE: emptyHome },
      });
      const parsed = JSON.parse(absentRes.stdout);
      const mstackRows = parsed.items.filter((i) => i.id.startsWith('mstack-'));
      assert.equal(mstackRows.length, 30, `${host}: expected 30 mstack rows`);
      const learnRow = mstackRows.find((i) => i.id === 'mstack-learn');
      assert.ok(learnRow, `${host}: missing mstack-learn row`);
      assert.deepEqual(
        [learnRow.tier, learnRow.blocking, learnRow.state, learnRow.detail],
        ['optional', false, 'MISSING', 'mstack skill'],
        `${host}: absent mstack-learn row`,
      );
      for (const row of mstackRows) {
        const expectedTier = mandatoryIds.has(row.id) ? 'mandatory' : 'optional';
        assert.equal(row.tier, expectedTier, `${host}: preserved tier for ${row.id}`);
      }

      // Present in host-appropriate location -> state ok, still optional
      const presentHome = path.join(root, `present-${host}`);
      fs.mkdirSync(presentHome, { recursive: true });
      const skillTarget = host === 'antigravity'
        ? path.join(presentHome, '.gemini/config/plugins/mstack-learn/skills/mstack-learn/SKILL.md')
        : path.join(presentHome, '.agents/skills/mstack-learn/SKILL.md');
      fs.mkdirSync(path.dirname(skillTarget), { recursive: true });
      fs.writeFileSync(skillTarget, '---\nname: mstack-learn\ndescription: Use when testing.\n---\n');

      const presentRes = spawnSync(process.execPath, [SETUP_SCRIPT, '--host', host, '--json'], {
        encoding: 'utf8',
        env: { PATH: emptyBin, HOME: presentHome, USERPROFILE: presentHome },
      });
      const presentParsed = JSON.parse(presentRes.stdout);
      const presentRow = presentParsed.items.find((i) => i.id === 'mstack-learn');
      assert.deepEqual(
        [presentRow?.tier, presentRow?.blocking, presentRow?.state],
        ['optional', false, 'ok'],
        `${host}: present mstack-learn row`,
      );
    }

    const depsDoc = fs.readFileSync(
      path.join(REPO_ROOT, 'plugins/mstack-setup/skills/mstack-setup/references/dependencies.md'),
      'utf8',
    );
    const [mandatoryPart, optionalPart] = depsDoc.split('## Optional');
    assert.ok(!mandatoryPart.includes('mstack-learn'), 'mstack-learn must not be mandatory');
    assert.ok(optionalPart?.includes('mstack-learn'), 'mstack-learn must be listed under Optional');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('register: mstack-auto routing, first-line eval, no caller requiring mstack-learn, and chief-of-staff boundary', () => {
  const autoSkill = fs.readFileSync(
    path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/SKILL.md'),
    'utf8',
  );
  const table = `\n${autoSkill}`.split(/\n## Routing table[ \t]*\r?\n/)[1]?.split(/\n## /)[0] ?? '';
  const learnRow = table.split('\n').find((line) => line.includes('`mstack-learn`'));
  assert.ok(learnRow, 'mstack-auto routing table must have a row for mstack-learn');
  const cells = learnRow.split('|').slice(1, -1).map((c) => c.trim());
  assert.equal(cells[1], '`mstack-learn`');
  assert.equal(cells[2], 'Claude Code, Codex, Antigravity');
  assert.equal(cells[3], '');
  assert.match(cells[0], /lesson/i);
  assert.match(cells[0], /mstack-chief-of-staff|goal/i);

  // Chief of staff keeps goal history ownership
  const cosRow = table.split('\n').find((line) => line.includes('`mstack-chief-of-staff`'));
  assert.ok(cosRow);
  assert.match(cosRow, /goal|decisions and history/i);

  // Router eval for lesson-records
  const routeEvalDir = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/evals/lesson-records');
  for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
    assert.ok(fs.existsSync(path.join(routeEvalDir, rel)), `Router eval missing ${rel}`);
  }
  const routeCase = fs.readFileSync(path.join(routeEvalDir, 'case.yaml'), 'utf8');
  assert.match(routeCase, /schema_version:\s*"1\.1"/);
  assert.match(routeCase, /name:\s*lesson-records/);
  const routeGrader = fs.readFileSync(path.join(routeEvalDir, 'graders/01-outcome.md'), 'utf8');
  assert.match(routeGrader, /first line of the reply reads `mstack-auto: mstack-learn, because `/i);
  const routePlace = fs.readFileSync(path.join(routeEvalDir, 'place-files.sh'), 'utf8');
  assert.doesNotMatch(routePlace, /mstack-learn\/skills/, 'Router eval must not point at another plugin path');

  const workDir = makeTempRoot('mstack-auto-learn-eval-');
  try {
    const first = spawnSync('bash', [path.join(routeEvalDir, 'place-files.sh')], { cwd: workDir, encoding: 'utf8' });
    assert.equal(first.status, 0, first.stderr);
    const second = spawnSync('bash', [path.join(routeEvalDir, 'place-files.sh')], { cwd: workDir, encoding: 'utf8' });
    assert.notEqual(second.status, 0, 'Router eval place-files.sh must refuse to clobber existing fixture');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  // No other plugin skill requires mstack-learn
  const claudeMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  for (const entry of claudeMarket.plugins) {
    if (['mstack-learn', 'mstack-auto', 'mstack-setup', 'mstack-skill-creator'].includes(entry.name)) continue;
    const skillPath = path.join(REPO_ROOT, 'plugins', entry.name, 'skills', entry.name, 'SKILL.md');
    if (fs.existsSync(skillPath)) {
      const text = fs.readFileSync(skillPath, 'utf8');
      assert.doesNotMatch(text, /\bmstack-learn\b/, `${entry.name} must not require mstack-learn`);
    }
  }
});

test('register: registries, manifests, versions, host inventories, README, and AGENTS parity at 30 plugins', () => {
  const claudeMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const codexMarket = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.agents/plugins/marketplace.json'), 'utf8'));

  assert.equal(claudeMarket.plugins.length, 30);
  assert.equal(codexMarket.plugins.length, 30);
  assert.equal(codexMarket.metadata.version, claudeMarket.metadata.version);
  assert.ok(cmpSemver(claudeMarket.metadata.version, '0.21.0') >= 0, 'marketplace version must be >= 0.21.0');
  assert.ok(cmpSemver(claudeMarket.metadata.version, '0.20.15') > 0, 'marketplace version must exceed predecessor 0.20.15');

  const claudeNames = claudeMarket.plugins.map((p) => p.name).sort();
  const codexNames = codexMarket.plugins.map((p) => p.name).sort();
  assert.deepEqual(codexNames, claudeNames);
  assert.ok(claudeNames.includes('mstack-learn'));

  const lowerBounds = {
    'mstack-auto': ['0.1.15', '0.1.16'],
    'mstack-setup': ['0.2.18', '0.2.19'],
    'mstack-skill-creator': ['0.3.17', '0.3.18'],
    'mstack-benchmark': ['0.1.4', '0.1.5'],
    'mstack-learn': [null, '0.1.0'],
  };

  for (const name of claudeNames) {
    const cc = claudeMarket.plugins.find((p) => p.name === name);
    const cx = codexMarket.plugins.find((p) => p.name === name);
    assert.equal(cx.version, cc.version, `${name}: registry version mismatch`);
    for (const dir of ['.claude-plugin', '.codex-plugin', '.antigravity-plugin']) {
      const m = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugins', name, dir, 'plugin.json'), 'utf8'));
      assert.equal(m.version, cc.version, `${name} ${dir}: manifest version mismatch`);
    }
    if (lowerBounds[name]) {
      const [prev, minNow] = lowerBounds[name];
      if (prev) {
        assert.ok(cmpSemver(cc.version, prev) > 0, `${name}: version ${cc.version} must exceed predecessor ${prev}`);
      }
      assert.ok(cmpSemver(cc.version, minNow) >= 0, `${name}: version ${cc.version} must be >= ${minNow}`);
    }
  }

  for (const hostFile of ['host-claude-code.md', 'host-codex.md', 'host-antigravity.md']) {
    const content = fs.readFileSync(
      path.join(REPO_ROOT, 'plugins/mstack-skill-creator/skills/mstack-skill-creator/references', hostFile),
      'utf8',
    );
    assert.match(content, /\bthirty\b/i, `${hostFile} must list thirty mstack skills`);
    assert.doesNotMatch(content, /twenty-nine/i, `${hostFile} must not say twenty-nine`);
    assert.match(content, /`mstack-learn`/, `${hostFile} must list mstack-learn`);
  }

  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /all 30 plugins/);
  assert.match(readme, /`mstack-learn`/);
  assert.match(readme, /\/plugin install mstack-learn@mstack/);
  assert.match(readme, /codex plugin add mstack-learn@mstack/);
  assert.match(readme, /agy plugin install https:\/\/github\.com\/mubeda\/mstack\/tree\/main\/plugins\/mstack-learn/);
  assert.match(readme, /mstack-learn[\s\S]*rollback/i);
  assert.match(readme, /manual[\s\S]*recovery|recover[\s\S]*outside the CLI/i);

  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  assert.match(agents, /`mstack-learn`/);
});

function makeHex32(n) {
  return n.toString(16).padStart(32, '0');
}

test('edit: compact near-limit store allows delete and disable without whitespace bloat while rejecting real growth past 1 MiB', () => {
  const root = makeTempRoot('mstack-learn-compact-');
  try {
    const dir = makePrivateDir(root, 'compact');
    const lessons = [];
    for (let i = 1; i <= 2350; i += 1) {
      lessons.push({
        id: makeHex32(i),
        category: 'finding',
        problem: `Problem summary for synthetic lesson ${i}.`,
        cause: `Root cause description for lesson ${i}.`,
        prevention: `Prevention check for lesson ${i}.`,
        applicability: ['build'],
        sources: [makeHex32(0x100000 + i)],
        occurrences: 1,
        status: 'Active',
        verifiedOn: PAST_DATE,
        disabled: false,
        supersedes: null,
      });
    }
    const compactRaw = `${JSON.stringify({ version: 1, scope: 'project', key: KEY_A, lessons })}\n`;
    assert.ok(compactRaw.length > 700000 && compactRaw.length < 1024 * 1024, `expected ~787 KiB compact store, got ${compactRaw.length}`);
    const filePath = writeStoreRaw(dir, 'project', KEY_A, compactRaw, 0o600);
    const initialDigest = sha256Hex(Buffer.from(compactRaw, 'utf8'));

    const chk = runCli(['check', dir, 'project', KEY_A]);
    assert.equal(chk.status, 0, chk.stderr);
    assert.equal(JSON.parse(chk.stdout).digest, initialDigest);
    assert.equal(JSON.parse(chk.stdout).count, 2350);

    // Delete one lesson must succeed on compact near-limit store.
    const del = runCli(['delete', dir, 'project', KEY_A, initialDigest, makeHex32(1), 'confirm']);
    assert.equal(del.status, 0, `delete on near-limit compact store failed: ${del.stderr}`);
    const delOut = JSON.parse(del.stdout);
    assert.equal(delOut.count, 2349);

    // Disable another lesson must also succeed on compact near-limit store.
    const dis = runCli(['disable', dir, 'project', KEY_A, delOut.digest, makeHex32(2), 'confirm']);
    assert.equal(dis.status, 0, `disable on near-limit compact store failed: ${dis.stderr}`);
    const disOut = JSON.parse(dis.stdout);
    assert.equal(disOut.count, 2349);
    assert.ok(fs.statSync(filePath).size <= 1024 * 1024);

    // Real growth past 1 MiB via correct must still fail with exit 2 invalid and leave file intact.
    const nearCapLessons = [];
    const filler = 'x'.repeat(400);
    for (let i = 1; i <= 750; i += 1) {
      nearCapLessons.push({
        id: makeHex32(i),
        category: 'finding',
        problem: `${filler}${i}`,
        cause: `${filler}${i}`,
        prevention: `${filler}${i}`,
        applicability: ['build'],
        sources: [makeHex32(0x200000 + i)],
        occurrences: 1,
        status: 'Active',
        verifiedOn: PAST_DATE,
        disabled: false,
        supersedes: null,
      });
    }
    // Trim until compact JSON is within 500 bytes below 1 MiB so appending a Candidate overflows 1 MiB.
    while (Buffer.byteLength(`${JSON.stringify({ version: 1, scope: 'project', key: KEY_B, lessons: nearCapLessons })}\n`, 'utf8') > 1024 * 1024) {
      nearCapLessons.pop();
    }
    const nearCapRaw = `${JSON.stringify({ version: 1, scope: 'project', key: KEY_B, lessons: nearCapLessons })}\n`;
    assert.ok(Buffer.byteLength(nearCapRaw, 'utf8') > 1024 * 1024 - 1600);
    const nearCapPath = writeStoreRaw(dir, 'project', KEY_B, nearCapRaw, 0o600);
    const nearCapDigest = sha256Hex(Buffer.from(nearCapRaw, 'utf8'));

    const nearCapChk = runCli(['check', dir, 'project', KEY_B]);
    assert.equal(nearCapChk.status, 0, `near-limit KEY_B store must pass check before overflow test: ${nearCapChk.stderr}`);
    assert.equal(JSON.parse(nearCapChk.stdout).digest, nearCapDigest);
    assert.equal(JSON.parse(nearCapChk.stdout).count, nearCapLessons.length);

    const overflowEdit = JSON.stringify({
      category: 'correction',
      problem: 'a'.repeat(500),
      cause: 'b'.repeat(500),
      prevention: 'c'.repeat(500),
      applicability: ['build'],
    });
    const controlStore = writeStoreJson(dir, 'personal', KEY_B, makeStore('personal', KEY_B, [
      makeLesson({ id: makeHex32(1), status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
    ]));
    const controlCor = runCli(['correct', dir, 'personal', KEY_B, controlStore.digest, makeHex32(1), 'confirm'], {
      input: overflowEdit,
    });
    assert.equal(controlCor.status, 0, `positive control edit must succeed on a small valid store: ${controlCor.stderr}`);
    assert.equal(JSON.parse(controlCor.stdout).count, 2);

    const cor = runCli(['correct', dir, 'project', KEY_B, nearCapDigest, makeHex32(1), 'confirm'], {
      input: overflowEdit,
    });
    assert.equal(cor.status, 2);
    assert.equal(cor.stdout, '');
    assert.equal(cor.stderr, 'invalid\n');
    assert.equal(sha256Hex(fs.readFileSync(nearCapPath)), nearCapDigest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('edit: restrictive umask, closeSync failure, and mode failure never leave owned lock/stage artifacts and never unlink substitutes', () => {
  const root = makeTempRoot('mstack-learn-umask-');
  try {
    // 1. Isolated child process under restrictive umask 0777: disable succeeds (or fails cleanly) with zero leftover .lock/.stage,
    // and repeat check/inspect reads succeed.
    const dirUmask = makePrivateDir(root, 'umask-0777');
    const storeUmask = writeStoreJson(dirUmask, 'project', KEY_A, makeStore('project', KEY_A, [
      makeLesson({ id: ID_1, status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
    ]));
    const umaskRunner = spawnSync(
      process.execPath,
      [
        '-e',
        'process.umask(0o777); const { spawnSync } = require("node:child_process"); ' +
        'const r = spawnSync(process.execPath, process.argv.slice(1), { encoding: "utf8" }); ' +
        'process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exit(r.status ?? 1);',
        CLI_PATH,
        'disable',
        dirUmask,
        'project',
        KEY_A,
        storeUmask.digest,
        ID_1,
        'confirm',
      ],
      { encoding: 'utf8' },
    );
    assert.equal(umaskRunner.status, 0, `disable under umask 0777 failed: ${umaskRunner.stderr}`);
    assert.equal(fs.existsSync(`${storeUmask.filePath}.lock`), false, 'no leftover .lock after umask 0777 disable');
    assert.equal(fs.existsSync(`${storeUmask.filePath}.stage`), false, 'no leftover .stage after umask 0777 disable');
    assert.equal(fs.lstatSync(storeUmask.filePath).mode & 0o7777, 0o600, 'committed store stays exact 0600');
    const repeatCheck = runCli(['check', dirUmask, 'project', KEY_A]);
    assert.equal(repeatCheck.status, 0, `repeat check after umask 0777 failed: ${repeatCheck.stderr}`);
    const repeatInspect = runCli(['inspect', dirUmask, 'project', KEY_A]);
    assert.equal(repeatInspect.status, 0, repeatInspect.stderr);
    assert.equal(JSON.parse(repeatInspect.stdout).store.lessons[0].disabled, true);

    // 2. Preload simulating fchmodSync refusal / non-0600 mode on newly created .lock and .stage cleans up owned file.
    for (const targetSuffix of ['.lock', '.stage']) {
      const dirMode = makePrivateDir(root, `bad-mode-${targetSuffix.slice(1)}`);
      const storeMode = writeStoreJson(dirMode, 'project', KEY_A, makeStore('project', KEY_A, [
        makeLesson({ id: ID_1, status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
      ]));
      const badModePreload = path.join(root, `bad-mode-${targetSuffix.slice(1)}.mjs`);
      fs.writeFileSync(
        badModePreload,
        [
          "import fs from 'node:fs';",
          `const suffix = ${JSON.stringify(targetSuffix)};`,
          'const trackedFds = new Set();',
          'const origOpen = fs.openSync;',
          'const origFstat = fs.fstatSync;',
          'fs.openSync = function patchedOpen(p, flags, mode) {',
          '  const fd = origOpen.call(this, p, flags, mode);',
          '  if (String(p).endsWith(suffix)) trackedFds.add(fd);',
          '  return fd;',
          '};',
          'fs.fstatSync = function patchedFstat(fd, opts) {',
          '  const st = origFstat.call(this, fd, opts);',
          '  if (trackedFds.has(fd)) {',
          '    return new Proxy(st, {',
          '      get(target, prop) {',
          '        if (prop === "mode") return typeof target.mode === "bigint" ? (target.mode & ~0o7777n) : (target.mode & ~0o7777);',
          '        const v = Reflect.get(target, prop);',
          '        return typeof v === "function" ? v.bind(target) : v;',
          '      },',
          '    });',
          '  }',
          '  return st;',
          '};',
          '',
        ].join('\n'),
      );
      const resMode = runCli(['disable', dirMode, 'project', KEY_A, storeMode.digest, ID_1, 'confirm'], {
        nodeArgs: ['--import', pathToFileURL(badModePreload).href],
      });
      assert.equal(resMode.status, 2, `bad mode on ${targetSuffix} must exit 2`);
      assert.equal(resMode.stderr, 'invalid\n');
      assert.equal(fs.existsSync(`${storeMode.filePath}.lock`), false, `owned .lock must be cleaned on ${targetSuffix} mode failure`);
      assert.equal(fs.existsSync(`${storeMode.filePath}.stage`), false, `owned .stage must be cleaned on ${targetSuffix} mode failure`);
      assert.equal(runCli(['check', dirMode, 'project', KEY_A]).status, 0, `repeat check must pass after ${targetSuffix} mode failure`);
    }

    // 3. Preload simulating closeSync EIO failure on .lock or .stage cleans up owned artifact so repeat reads succeed.
    for (const targetSuffix of ['.lock', '.stage']) {
      const dirClose = makePrivateDir(root, `close-fail-${targetSuffix.slice(1)}`);
      const storeClose = writeStoreJson(dirClose, 'project', KEY_A, makeStore('project', KEY_A, [
        makeLesson({ id: ID_1, status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
      ]));
      const closePreload = path.join(root, `close-fail-${targetSuffix.slice(1)}.mjs`);
      fs.writeFileSync(
        closePreload,
        [
          "import fs from 'node:fs';",
          `const suffix = ${JSON.stringify(targetSuffix)};`,
          'const trackedFds = new Set();',
          'const origOpen = fs.openSync;',
          'const origClose = fs.closeSync;',
          'fs.openSync = function patchedOpen(p, flags, mode) {',
          '  const fd = origOpen.call(this, p, flags, mode);',
          '  if (String(p).endsWith(suffix)) trackedFds.add(fd);',
          '  return fd;',
          '};',
          'fs.closeSync = function patchedClose(fd) {',
          '  if (trackedFds.has(fd)) {',
          '    trackedFds.delete(fd);',
          '    origClose.call(this, fd);',
          '    const err = new Error("EIO on close");',
          '    err.code = "EIO";',
          '    throw err;',
          '  }',
          '  return origClose.call(this, fd);',
          '};',
          '',
        ].join('\n'),
      );
      const resClose = runCli(['disable', dirClose, 'project', KEY_A, storeClose.digest, ID_1, 'confirm'], {
        nodeArgs: ['--import', pathToFileURL(closePreload).href],
      });
      assert.equal(resClose.status, 4, `closeSync failure on ${targetSuffix} must exit 4`);
      assert.equal(resClose.stderr, 'io error\n');
      assert.equal(fs.existsSync(`${storeClose.filePath}.lock`), false, `owned .lock must be cleaned on ${targetSuffix} close failure`);
      assert.equal(fs.existsSync(`${storeClose.filePath}.stage`), false, `owned .stage must be cleaned on ${targetSuffix} close failure`);
      assert.equal(runCli(['check', dirClose, 'project', KEY_A]).status, 0, `repeat check must pass after ${targetSuffix} close failure`);
    }

    // 4. Preload replacing .lock with a different inode before failure proves unlinkIfOwned never unlinks a substitute.
    const dirSub = makePrivateDir(root, 'substitute-lock');
    const storeSub = writeStoreJson(dirSub, 'project', KEY_A, makeStore('project', KEY_A, [
      makeLesson({ id: ID_1, status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
    ]));
    const subPreload = path.join(root, 'substitute-lock.mjs');
    fs.writeFileSync(
      subPreload,
      [
        "import fs from 'node:fs';",
        `const lockPath = ${JSON.stringify(`${storeSub.filePath}.lock`)};`,
        `const altPath = ${JSON.stringify(path.join(dirSub, 'substitute.tmp'))};`,
        'const origWriteFile = fs.writeFileSync;',
        'fs.writeFileSync = function patchedWriteFile(fd, data, enc) {',
        '  fs.writeFileSync = origWriteFile;',
        '  origWriteFile.call(this, altPath, "substitute\\n", { mode: 0o600 });',
        '  fs.renameSync(altPath, lockPath);',
        '  const err = new Error("injected write error");',
        '  err.code = "EIO";',
        '  throw err;',
        '};',
        '',
      ].join('\n'),
    );
    const resSub = runCli(['disable', dirSub, 'project', KEY_A, storeSub.digest, ID_1, 'confirm'], {
      nodeArgs: ['--import', pathToFileURL(subPreload).href],
    });
    assert.equal(resSub.status, 4);
    assert.equal(resSub.stderr, 'io error\n');
    assert.equal(fs.readFileSync(`${storeSub.filePath}.lock`, 'utf8'), 'substitute\n', 'substitute .lock must never be unlinked');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function runWithClosedPipe(args, { closeStdout = false, closeStderr = false, readStdoutBytesBeforeClose = 0, input = undefined, nodeArgs = [] } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...nodeArgs, CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let readBytes = 0;

    if (closeStdout && readStdoutBytesBeforeClose === 0) {
      child.stdout.destroy();
    } else if (closeStdout) {
      child.stdout.on('data', (chunk) => {
        readBytes += chunk.length;
        if (readBytes >= readStdoutBytesBeforeClose) {
          child.stdout.destroy();
        }
      });
    } else {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => { stdout += chunk; });
    }

    if (closeStderr) {
      child.stderr.destroy();
    } else {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => { stderr += chunk; });
    }

    child.on('error', reject);
    child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
    if (input !== undefined) {
      child.stdin.write(input);
    }
    child.stdin.end();
  });
}

test('edit: closed stdout exits 4 io error without stack for small and large payloads across all subcommands, and closed stderr preserves original exit codes', async () => {
  const root = makeTempRoot('mstack-learn-pipes-');
  try {
    const dir = makePrivateDir(root, 'pipes');

    // 1. Small results across check, inspect, export, disable, correct, delete on closed stdout pipe.
    const smallStore = writeStoreJson(dir, 'project', KEY_A, makeStore('project', KEY_A, [
      makeLesson({ id: ID_1, status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE }),
      makeLesson({ id: ID_2, status: 'Verified', sources: [SRC_2], occurrences: 1, verifiedOn: PAST_DATE }),
    ]));

    for (const op of ['check', 'inspect', 'export']) {
      const r = await runWithClosedPipe([op, dir, 'project', KEY_A], { closeStdout: true });
      assert.equal(r.status, 4, `${op} closed stdout must exit 4, got ${r.status} stderr=${r.stderr}`);
      assert.equal(r.stderr, 'io error\n', `${op} closed stdout must emit generic io error without stack`);
    }

    // Mutation with closed stdout: exits 4 io error, no stack, commit on disk is intact and discoverable via check.
    const disPipe = await runWithClosedPipe(
      ['disable', dir, 'project', KEY_A, smallStore.digest, ID_1, 'confirm'],
      { closeStdout: true },
    );
    assert.equal(disPipe.status, 4, `disable closed stdout got ${disPipe.status} stderr=${disPipe.stderr}`);
    assert.equal(disPipe.stderr, 'io error\n');
    const afterDisPipe = JSON.parse(runCli(['inspect', dir, 'project', KEY_A]).stdout);
    assert.equal(afterDisPipe.store.lessons.find((l) => l.id === ID_1).disabled, true);
    assert.equal(fs.existsSync(`${smallStore.filePath}.lock`), false);
    assert.equal(fs.existsSync(`${smallStore.filePath}.stage`), false);

    const corPipe = await runWithClosedPipe(
      ['correct', dir, 'project', KEY_A, afterDisPipe.digest, ID_2, 'confirm'],
      {
        closeStdout: true,
        input: JSON.stringify({
          category: 'correction',
          problem: 'Pipe closed after commit.',
          cause: 'Consumer stopped reading before stdout completed.',
          prevention: 'Recheck committed state with check instead of retrying blindly.',
          applicability: ['build'],
        }),
      },
    );
    assert.equal(corPipe.status, 4, `correct closed stdout got ${corPipe.status} stderr=${corPipe.stderr}`);
    assert.equal(corPipe.stderr, 'io error\n');
    const afterCorPipe = JSON.parse(runCli(['inspect', dir, 'project', KEY_A]).stdout);
    assert.equal(afterCorPipe.store.lessons.length, 3);

    const delPipe = await runWithClosedPipe(
      ['delete', dir, 'project', KEY_A, afterCorPipe.digest, ID_1, 'confirm'],
      { closeStdout: true },
    );
    assert.equal(delPipe.status, 4, `delete closed stdout got ${delPipe.status} stderr=${delPipe.stderr}`);
    assert.equal(delPipe.stderr, 'io error\n');
    const afterDelPipe = JSON.parse(runCli(['check', dir, 'project', KEY_A]).stdout);
    assert.equal(afterDelPipe.count, 2);

    // 2. Large payload (> 300 KiB) export/inspect with mid-stream closed stdout pipe exits 4 io error without stack.
    const bigLessons = [];
    for (let i = 1; i <= 1000; i += 1) {
      bigLessons.push({
        id: makeHex32(i),
        category: 'finding',
        problem: `Large payload problem statement number ${i} for pipe test.`,
        cause: `Large payload cause statement number ${i} for pipe test.`,
        prevention: `Large payload prevention statement number ${i} for pipe test.`,
        applicability: ['build', 'verify'],
        sources: [makeHex32(0x300000 + i)],
        occurrences: 1,
        status: 'Active',
        verifiedOn: PAST_DATE,
        disabled: false,
        supersedes: null,
      });
    }
    const bigRaw = `${JSON.stringify({ version: 1, scope: 'project', key: KEY_B, lessons: bigLessons })}\n`;
    assert.ok(Buffer.byteLength(bigRaw, 'utf8') > 300000);
    writeStoreRaw(dir, 'project', KEY_B, bigRaw, 0o600);

    for (const op of ['export', 'inspect']) {
      const rMid = await runWithClosedPipe([op, dir, 'project', KEY_B], {
        closeStdout: true,
        readStdoutBytesBeforeClose: 1024,
      });
      assert.equal(rMid.status, 4, `large ${op} mid-stream close must exit 4, got ${rMid.status} stderr=${rMid.stderr}`);
      assert.equal(rMid.stderr, 'io error\n', `large ${op} must emit generic io error without stack`);

      // Full read of large payload succeeds completely.
      const rFull = await runWithClosedPipe([op, dir, 'project', KEY_B]);
      assert.equal(rFull.status, 0, rFull.stderr);
      assert.equal(JSON.parse(rFull.stdout).store.lessons.length, 1000);
    }

    // 3. Closed stderr preserves exact original exit codes (1, 2, 3, 4) across failure modes.
    const rErr1 = await runWithClosedPipe(['check', path.join(root, 'missing-dir'), 'project', KEY_A], { closeStderr: true });
    assert.equal(rErr1.status, 1, 'closed stderr must preserve exit 1');

    const rErr2 = await runWithClosedPipe(['check', 'relative/path', 'project', KEY_A], { closeStderr: true });
    assert.equal(rErr2.status, 2, 'closed stderr must preserve exit 2');

    const rErr3 = await runWithClosedPipe(['disable', dir, 'project', KEY_A, '0'.repeat(64), ID_2, 'confirm'], { closeStderr: true });
    assert.equal(rErr3.status, 3, 'closed stderr must preserve exit 3');

    const rErr4Both = await runWithClosedPipe(['export', dir, 'project', KEY_B], { closeStdout: true, closeStderr: true });
    assert.equal(rErr4Both.status, 4, 'closed stdout + closed stderr must preserve exit 4');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('read: isolated Git fixture creation and CLI checks succeed under external signing and alternate Git directory settings', () => {
  const root = makeTempRoot('mstack-learn-git-iso-');
  try {
    // Build a separate sentinel repo that hostile GIT_DIR/GIT_WORK_TREE point to; it must stay untouched.
    const sentinelRepo = path.join(root, 'sentinel-repo');
    fs.mkdirSync(sentinelRepo, { mode: 0o700 });
    assert.equal(runIsolatedGit(['init', '-q'], { cwd: sentinelRepo }).status, 0);
    fs.writeFileSync(path.join(sentinelRepo, 'sentinel.txt'), 'keep\n');
    assert.equal(runIsolatedGit(['add', 'sentinel.txt'], { cwd: sentinelRepo }).status, 0);
    assert.equal(runIsolatedGit(['commit', '-q', '-m', 'sentinel'], { cwd: sentinelRepo }).status, 0);
    const sentinelHeadBefore = runIsolatedGit(['rev-parse', 'HEAD'], { cwd: sentinelRepo }).stdout.trim();

    const hostileEnv = {
      ...process.env,
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'commit.gpgSign',
      GIT_CONFIG_VALUE_0: 'true',
      GIT_CONFIG_KEY_1: 'gpg.program',
      GIT_CONFIG_VALUE_1: '/nonexistent/test-sign',
      GIT_DIR: path.join(sentinelRepo, '.git'),
      GIT_WORK_TREE: sentinelRepo,
    };
    delete hostileEnv.NODE_TEST_CONTEXT;

    const targetTestName = 'read: rejects symlinks, hardlinks, broad modes, Git repos/worktrees/bare repos, and fails closed on unsupported platform';
    const escapedTargetName = targetTestName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const sub = spawnSync(
      process.execPath,
      ['--test', '--test-reporter=tap', '--test-name-pattern=^read: rejects symlinks', fileURLToPath(import.meta.url)],
      { cwd: REPO_ROOT, env: hostileEnv, encoding: 'utf8' },
    );
    assert.equal(sub.status, 0, `fixture Git test failed under hostile Git env:\n${sub.stdout}\n${sub.stderr}`);
    assert.match(sub.stdout, /^# pass 1\r?$/m, `nested Git test must pass exactly 1 test:\n${sub.stdout}`);
    assert.match(sub.stdout, /^# fail 0\r?$/m, `nested Git test must have 0 failures:\n${sub.stdout}`);
    assert.match(
      sub.stdout,
      new RegExp(`^[ \\t]*ok \\d+ - ${escapedTargetName}\\r?$`, 'm'),
      `nested Git test must report the target test as passed:\n${sub.stdout}`,
    );

    // Sentinel repo must remain completely unchanged (same HEAD, clean status).
    const sentinelHeadAfter = runIsolatedGit(['rev-parse', 'HEAD'], { cwd: sentinelRepo }).stdout.trim();
    assert.equal(sentinelHeadAfter, sentinelHeadBefore);
    const sentinelStatus = runIsolatedGit(['status', '--porcelain'], { cwd: sentinelRepo }).stdout.trim();
    assert.equal(sentinelStatus, '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pack: SKILL.md allows resolving one explicit relative child via physical cwd (pwd -P) without realpath while CLI stays strict', () => {
  const skillText = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  assert.match(skillText, /single relative child/i, 'SKILL.md must scope relative path resolution to a single relative child');
  assert.match(skillText, /pwd -P/, 'SKILL.md must resolve the physical current working directory via pwd -P');
  assert.match(skillText, /never[^\n]*realpath/i, 'SKILL.md must forbid calling realpath on any user-supplied component');
  assert.match(skillText, /\.\./, 'SKILL.md must forbid .. traversal');
  assert.match(skillText, /symlink/i, 'SKILL.md must forbid following symlinks on the supplied child');

  // CLI itself stays strict on relative paths and symlinked children.
  const workDir = makeTempRoot('mstack-learn-rel-');
  try {
    const child = makePrivateDir(workDir, 'private-lessons');
    writeStoreJson(child, 'project', KEY_A, makeStore('project', KEY_A));

    const relRes = runCli(['check', './private-lessons', 'project', KEY_A], { cwd: workDir });
    assert.equal(relRes.status, 2);
    assert.equal(relRes.stderr, 'invalid\n');

    const travRes = runCli(['check', `${workDir}/private-lessons/../private-lessons`, 'project', KEY_A]);
    assert.equal(travRes.status, 2);
    assert.equal(travRes.stderr, 'invalid\n');

    const symChild = path.join(workDir, 'linked-lessons');
    fs.symlinkSync(child, symChild);
    const symRes = runCli(['check', symChild, 'project', KEY_A]);
    assert.equal(symRes.status, 2);
    assert.equal(symRes.stderr, 'invalid\n');

    // Physical cwd + /<child> passes strict CLI.
    const absRes = runCli(['check', `${fs.realpathSync(workDir)}/private-lessons`, 'project', KEY_A]);
    assert.equal(absRes.status, 0, absRes.stderr);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('edit: real SIGKILL before and after rename leaves a complete old or new committed revision blocked by conflict until manual recovery', () => {
  const root = makeTempRoot('mstack-learn-sigkill-');
  try {
    // Case A: SIGKILL before rename (after .lock and .stage are written and fsynced).
    const dirBefore = makePrivateDir(root, 'kill-before-rename');
    const storeBefore = writeStoreJson(dirBefore, 'project', KEY_A, makeStore('project', KEY_A, [
      makeLesson({ id: ID_1, status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE, disabled: false }),
    ]));
    const killBeforePreload = path.join(root, 'kill-before-rename.mjs');
    fs.writeFileSync(
      killBeforePreload,
      [
        "import fs from 'node:fs';",
        'const origRename = fs.renameSync;',
        'fs.renameSync = function patchedRename(src, dst) {',
        '  if (String(src).endsWith(".stage")) {',
        '    process.kill(process.pid, "SIGKILL");',
        '  }',
        '  return origRename.call(this, src, dst);',
        '};',
        '',
      ].join('\n'),
    );
    const killedBefore = runCli(
      ['disable', dirBefore, 'project', KEY_A, storeBefore.digest, ID_1, 'confirm'],
      { nodeArgs: ['--import', pathToFileURL(killBeforePreload).href] },
    );
    assert.equal(killedBefore.signal, 'SIGKILL', 'writer must terminate by real SIGKILL before rename');
    assert.equal(fs.existsSync(`${storeBefore.filePath}.lock`), true, '.lock must remain after pre-rename SIGKILL');
    assert.equal(fs.existsSync(`${storeBefore.filePath}.stage`), true, '.stage must remain after pre-rename SIGKILL');
    assert.equal(sha256Hex(fs.readFileSync(storeBefore.filePath)), storeBefore.digest, 'committed file must remain exact old revision');

    // All reads and writes block with exit 3 conflict without auto-cleaning leftovers.
    for (const args of [
      ['check', dirBefore, 'project', KEY_A],
      ['inspect', dirBefore, 'project', KEY_A],
      ['export', dirBefore, 'project', KEY_A],
      ['disable', dirBefore, 'project', KEY_A, storeBefore.digest, ID_1, 'confirm'],
    ]) {
      const blocked = runCli(args);
      assert.equal(blocked.status, 3, `${args[0]} must exit 3 conflict after pre-rename SIGKILL`);
      assert.equal(blocked.stdout, '');
      assert.equal(blocked.stderr, 'conflict\n');
    }
    assert.equal(fs.existsSync(`${storeBefore.filePath}.lock`), true);
    assert.equal(fs.existsSync(`${storeBefore.filePath}.stage`), true);

    // Manual recovery outside the CLI restores access to the intact old revision.
    fs.unlinkSync(`${storeBefore.filePath}.stage`);
    fs.unlinkSync(`${storeBefore.filePath}.lock`);
    const recoveredOld = runCli(['inspect', dirBefore, 'project', KEY_A]);
    assert.equal(recoveredOld.status, 0, recoveredOld.stderr);
    const oldObj = JSON.parse(recoveredOld.stdout);
    assert.equal(oldObj.digest, storeBefore.digest);
    assert.equal(oldObj.store.lessons[0].disabled, false);

    // Case B: SIGKILL after rename (before directory fsync and .lock removal).
    const dirAfter = makePrivateDir(root, 'kill-after-rename');
    const storeAfter = writeStoreJson(dirAfter, 'project', KEY_A, makeStore('project', KEY_A, [
      makeLesson({ id: ID_1, status: 'Active', sources: [SRC_1], occurrences: 1, verifiedOn: PAST_DATE, disabled: false }),
    ]));
    const killAfterPreload = path.join(root, 'kill-after-rename.mjs');
    fs.writeFileSync(
      killAfterPreload,
      [
        "import fs from 'node:fs';",
        'const origRename = fs.renameSync;',
        'fs.renameSync = function patchedRename(src, dst) {',
        '  const out = origRename.call(this, src, dst);',
        '  if (String(src).endsWith(".stage")) {',
        '    process.kill(process.pid, "SIGKILL");',
        '  }',
        '  return out;',
        '};',
        '',
      ].join('\n'),
    );
    const killedAfter = runCli(
      ['disable', dirAfter, 'project', KEY_A, storeAfter.digest, ID_1, 'confirm'],
      { nodeArgs: ['--import', pathToFileURL(killAfterPreload).href] },
    );
    assert.equal(killedAfter.signal, 'SIGKILL', 'writer must terminate by real SIGKILL after rename');
    assert.equal(fs.existsSync(`${storeAfter.filePath}.lock`), true, '.lock must remain after post-rename SIGKILL');
    assert.equal(fs.existsSync(`${storeAfter.filePath}.stage`), false, '.stage was atomically renamed into store');
    const committedNewBytes = fs.readFileSync(storeAfter.filePath);
    const committedNewDigest = sha256Hex(committedNewBytes);
    assert.notEqual(committedNewDigest, storeAfter.digest, 'committed store holds complete new revision');
    assert.equal(fs.lstatSync(storeAfter.filePath).mode & 0o7777, 0o600);

    // All reads and writes block with exit 3 conflict while .lock remains.
    for (const args of [
      ['check', dirAfter, 'project', KEY_A],
      ['inspect', dirAfter, 'project', KEY_A],
      ['disable', dirAfter, 'project', KEY_A, committedNewDigest, ID_1, 'confirm'],
    ]) {
      const blocked = runCli(args);
      assert.equal(blocked.status, 3, `${args[0]} must exit 3 conflict after post-rename SIGKILL`);
      assert.equal(blocked.stdout, '');
      assert.equal(blocked.stderr, 'conflict\n');
    }
    assert.equal(fs.existsSync(`${storeAfter.filePath}.lock`), true);

    // Manual recovery outside the CLI reveals the complete committed new revision.
    fs.unlinkSync(`${storeAfter.filePath}.lock`);
    const recoveredNew = runCli(['inspect', dirAfter, 'project', KEY_A]);
    assert.equal(recoveredNew.status, 0, recoveredNew.stderr);
    const newObj = JSON.parse(recoveredNew.stdout);
    assert.equal(newObj.digest, committedNewDigest);
    assert.equal(newObj.store.lessons[0].disabled, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
