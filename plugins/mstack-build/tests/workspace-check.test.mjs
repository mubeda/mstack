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
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..', '..');
const buildSkillDir = join(repoRoot, 'plugins', 'mstack-build', 'skills', 'mstack-build');
const scriptPath = join(buildSkillDir, 'scripts', 'workspace-check.mjs');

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

function cleanGitEnv(extra = {}) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^GIT_/i.test(k)) continue;
    out[k] = v;
  }
  return {
    ...out,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_SYSTEM: devNull,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    ...extra,
  };
}

function gitRun(cwd, args, { env = cleanGitEnv(), allowFail = false } = {}) {
  const res = spawnSync('git', ['--no-optional-locks', ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
  if (!allowFail && res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${res.status}): ${res.stderr}`);
  }
  return res;
}

function initRepo(dir, { branch = 'main', commit = true } = {}) {
  mkdirSync(dir, { recursive: true });
  gitRun(dir, ['init', '-q', '--template=', `--initial-branch=${branch}`]);
  gitRun(dir, ['config', 'user.name', 'Test User']);
  gitRun(dir, ['config', 'user.email', 'test@example.invalid']);
  if (commit) {
    writeFileSync(join(dir, 'tracked-a.txt'), 'alpha\n', 'utf8');
    writeFileSync(join(dir, 'tracked-b.txt'), 'beta\n', 'utf8');
    writeFileSync(join(dir, 'unchanged.txt'), 'steady\n', 'utf8');
    writeFileSync(join(dir, '.gitignore'), '*.ignored\n', 'utf8');
    gitRun(dir, ['add', '-A']);
    gitRun(dir, ['commit', '-q', '-m', 'initial commit']);
  }
  return realpathSync(dir);
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function snapshotRefs(gitDir) {
  const out = {};
  const walk = (base, rel = '') => {
    const dir = rel ? join(base, rel) : base;
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(base, next);
      else if (entry.isFile()) out[next] = readFileSync(join(base, next), 'utf8');
    }
  };
  walk(join(gitDir, 'refs'));
  if (existsSync(join(gitDir, 'HEAD'))) out.HEAD = readFileSync(join(gitDir, 'HEAD'), 'utf8');
  if (existsSync(join(gitDir, 'packed-refs'))) out['packed-refs'] = readFileSync(join(gitDir, 'packed-refs'), 'utf8');
  return out;
}

async function loadModule() {
  return import(pathToFileURL(scriptPath).href);
}

function makeFakeGitBin(scriptBody) {
  const binDir = makeTemp('mstack-21a-fakegit-');
  const fakeGit = join(binDir, 'git');
  writeFileSync(fakeGit, `#!/bin/sh\n${scriptBody}\n`, 'utf8');
  chmodSync(fakeGit, 0o755);
  return { binDir, fakeGit };
}

test('R1-S1: inventory from subdirectory reports exact counts without modifying index, refs, status, plan or files', async () => {
  const mod = await loadModule();
  assert.equal(typeof mod.inspectWorkspace, 'function');

  const base = makeTemp('mstack-21a-r1s1-');
  const repo = initRepo(join(base, 'repo'));
  const wt2 = join(base, 'wt-other');
  const subDir = join(repo, 'nested', 'dir');
  mkdirSync(subDir, { recursive: true });
  const planFile = join(base, 'plan.md');
  writeFileSync(planFile, 'Repository: ./repo\nBase: main\n', 'utf8');

  // Create one stash with a secret-like message that must never leak.
  writeFileSync(join(repo, 'tracked-a.txt'), 'stashed change\n', 'utf8');
  gitRun(repo, ['stash', 'push', '-m', 'STASH_SECRET_MSG_4242']);

  // Create a second worktree on another branch.
  gitRun(repo, ['worktree', 'add', '-q', '-b', 'side-branch', wt2]);

  // Exactly two tracked changes on different paths: one staged, one unstaged.
  writeFileSync(join(repo, 'tracked-a.txt'), 'staged change\n', 'utf8');
  gitRun(repo, ['add', 'tracked-a.txt']);
  writeFileSync(join(repo, 'tracked-b.txt'), 'unstaged change\n', 'utf8');

  // One untracked file and one ignored file.
  writeFileSync(join(repo, 'untracked.txt'), 'hello\n', 'utf8');
  writeFileSync(join(repo, 'skip.ignored'), 'ignored\n', 'utf8');

  // Bump mtime of unchanged tracked file so a careless git status would rewrite .git/index.
  const future = new Date(Date.now() + 60_000);
  utimesSync(join(repo, 'unchanged.txt'), future, future);

  const gitDir = join(repo, '.git');
  const indexBefore = sha256File(join(gitDir, 'index'));
  const refsBefore = snapshotRefs(gitDir);
  const statusBefore = gitRun(repo, ['status', '--porcelain=v1', '-z', '-uall', '--ignored=no']).stdout;
  const planBefore = readFileSync(planFile, 'utf8');
  const fileABefore = readFileSync(join(repo, 'tracked-a.txt'), 'utf8');
  const fileBBefore = readFileSync(join(repo, 'tracked-b.txt'), 'utf8');

  const expectedHead = gitRun(repo, ['rev-parse', 'HEAD']).stdout.trim();
  const snap = await mod.inspectWorkspace(subDir, { env: cleanGitEnv() });

  assert.equal(snap.ok, true, `expected ok snapshot, got: ${JSON.stringify(snap)}`);
  assert.equal(snap.root, repo);
  assert.equal(snap.branch, 'main');
  assert.equal(snap.head, expectedHead);
  assert.deepEqual(snap.counts, {
    tracked: 2,
    untracked: 1,
    stashes: 1,
    worktrees: 2,
  });
  assert.equal(JSON.stringify(snap).includes('STASH_SECRET_MSG_4242'), false);

  // Verify zero side effects without refreshing index.
  assert.equal(sha256File(join(gitDir, 'index')), indexBefore, '.git/index bytes must not change');
  assert.deepEqual(snapshotRefs(gitDir), refsBefore, 'refs must not change');
  assert.equal(
    gitRun(repo, ['status', '--porcelain=v1', '-z', '-uall', '--ignored=no']).stdout,
    statusBefore,
    'status must not change',
  );
  assert.equal(readFileSync(planFile, 'utf8'), planBefore, 'plan file must not change');
  assert.equal(readFileSync(join(repo, 'tracked-a.txt'), 'utf8'), fileABefore);
  assert.equal(readFileSync(join(repo, 'tracked-b.txt'), 'utf8'), fileBBefore);
});

test('R1-S1: counts renames once, mixed staged/unstaged once, handles whitespace/newline filenames, clean empty status, and unused global LFS config', async () => {
  const mod = await loadModule();

  // 1. Clean repo (valid empty status) + unused global LFS clean/process config.
  const cleanBase = makeTemp('mstack-21a-clean-');
  const cleanRepo = initRepo(join(cleanBase, 'repo'));
  const globalCfg = join(cleanBase, 'gitconfig');
  const lfsSentinel = join(cleanBase, 'lfs-ran.sentinel');
  writeFileSync(
    globalCfg,
    [
      '[filter "lfs"]',
      `\tclean = sh -c 'touch "${lfsSentinel}"'`,
      `\tprocess = sh -c 'touch "${lfsSentinel}"'`,
      '\trequired = true',
      '',
    ].join('\n'),
    'utf8',
  );
  const cleanSnap = await mod.inspectWorkspace(cleanRepo, {
    env: cleanGitEnv({ GIT_CONFIG_GLOBAL: globalCfg }),
  });
  assert.equal(cleanSnap.ok, true, `unused global LFS config must be allowed, got: ${JSON.stringify(cleanSnap)}`);
  assert.deepEqual(cleanSnap.counts, { tracked: 0, untracked: 0, stashes: 0, worktrees: 1 });
  assert.equal(existsSync(lfsSentinel), false, 'unused global LFS filter must never run');

  // 2. Rename counted once (both pure R and rename+modify RM).
  const renameBase = makeTemp('mstack-21a-rename-');
  const renameRepo = initRepo(join(renameBase, 'repo'));
  gitRun(renameRepo, ['mv', 'tracked-a.txt', 'renamed-a.txt']);
  const renameSnap1 = await mod.inspectWorkspace(renameRepo, { env: cleanGitEnv() });
  assert.equal(renameSnap1.ok, true);
  assert.equal(renameSnap1.counts.tracked, 1, 'pure rename must count as 1 tracked change');
  assert.equal(renameSnap1.counts.untracked, 0);

  writeFileSync(join(renameRepo, 'renamed-a.txt'), 'alpha\nextra line\n', 'utf8');
  const renameSnap2 = await mod.inspectWorkspace(renameRepo, { env: cleanGitEnv() });
  assert.equal(renameSnap2.ok, true);
  assert.equal(renameSnap2.counts.tracked, 1, 'rename plus worktree edit (RM) must count as 1 tracked change');

  // 3. Mixed staged + unstaged on same path (MM) counted once.
  const mixedBase = makeTemp('mstack-21a-mixed-');
  const mixedRepo = initRepo(join(mixedBase, 'repo'));
  writeFileSync(join(mixedRepo, 'tracked-a.txt'), 'staged version\n', 'utf8');
  gitRun(mixedRepo, ['add', 'tracked-a.txt']);
  writeFileSync(join(mixedRepo, 'tracked-a.txt'), 'unstaged version\n', 'utf8');
  const mixedSnap = await mod.inspectWorkspace(mixedRepo, { env: cleanGitEnv() });
  assert.equal(mixedSnap.ok, true);
  assert.equal(mixedSnap.counts.tracked, 1, 'mixed staged/unstaged on same path must count once');
  assert.equal(mixedSnap.counts.untracked, 0);

  // 4. Whitespace and newline filenames (and repo dir with spaces).
  const weirdBase = makeTemp('mstack-21a-weird-');
  const weirdRepo = initRepo(join(weirdBase, 'repo with spaces '));
  const trackedWeird = '  spaced\nname\t1  .txt';
  const untrackedWeird = 'untracked\nwith spaces .txt';
  writeFileSync(join(weirdRepo, trackedWeird), 'v1\n', 'utf8');
  gitRun(weirdRepo, ['add', trackedWeird]);
  gitRun(weirdRepo, ['commit', '-q', '-m', 'add weird filename']);
  writeFileSync(join(weirdRepo, trackedWeird), 'v2\n', 'utf8');
  writeFileSync(join(weirdRepo, untrackedWeird), 'new\n', 'utf8');
  const weirdSnap = await mod.inspectWorkspace(weirdRepo, { env: cleanGitEnv() });
  assert.equal(weirdSnap.ok, true, `weird filenames should succeed, got: ${JSON.stringify(weirdSnap)}`);
  assert.equal(weirdSnap.root, weirdRepo);
  assert.equal(weirdSnap.counts.tracked, 1);
  assert.equal(weirdSnap.counts.untracked, 1);
});

test('R1-S2: rejects missing Git, non-repository, unborn HEAD, detached HEAD, and redirection env isolation', async () => {
  const mod = await loadModule();
  const base = makeTemp('mstack-21a-r1s2-basic-');

  // Missing Git
  const repo = initRepo(join(base, 'repo'));
  const missingGit = await mod.inspectWorkspace(repo, {
    gitBin: join(base, 'does-not-exist-git'),
    env: cleanGitEnv(),
  });
  assert.equal(missingGit.ok, false);

  // Non-repository
  const nonRepo = join(base, 'plain-dir');
  mkdirSync(nonRepo, { recursive: true });
  const nonRepoSnap = await mod.inspectWorkspace(nonRepo, { env: cleanGitEnv() });
  assert.equal(nonRepoSnap.ok, false);

  // Unborn HEAD
  const unbornRepo = initRepo(join(base, 'unborn'), { commit: false });
  const unbornSnap = await mod.inspectWorkspace(unbornRepo, { env: cleanGitEnv() });
  assert.equal(unbornSnap.ok, false);

  // Detached HEAD
  const detachedRepo = initRepo(join(base, 'detached'));
  const headSha = gitRun(detachedRepo, ['rev-parse', 'HEAD']).stdout.trim();
  gitRun(detachedRepo, ['checkout', '-q', '--detach', headSha]);
  const detachedSnap = await mod.inspectWorkspace(detachedRepo, { env: cleanGitEnv() });
  assert.equal(detachedSnap.ok, false);

  // Redirection environment variables must be ignored (inspects cwd, not redirected repo)
  const otherRepo = initRepo(join(base, 'other'), { branch: 'other-branch' });
  writeFileSync(join(otherRepo, 'tracked-a.txt'), 'dirty\n', 'utf8');
  const redirectedEnv = cleanGitEnv({
    GIT_DIR: join(otherRepo, '.git'),
    GIT_WORK_TREE: otherRepo,
    GIT_INDEX_FILE: join(otherRepo, '.git', 'index'),
    GIT_COMMON_DIR: join(otherRepo, '.git'),
    GIT_CONFIG_PARAMETERS: "'filter.injected.clean=true'",
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'remote.origin.url',
    GIT_CONFIG_VALUE_0: 'https://spoofed.invalid/repo.git',
  });
  const isoSnap = await mod.inspectWorkspace(repo, { env: redirectedEnv });
  assert.equal(isoSnap.ok, true);
  assert.equal(isoSnap.root, repo);
  assert.equal(isoSnap.branch, 'main');
  assert.equal(isoSnap.counts.tracked, 0);
  assert.equal(isoSnap.origin, null);

  // And nonRepo with GIT_DIR pointing to a valid repo must still fail as non-repository!
  const nonRepoRedirected = await mod.inspectWorkspace(nonRepo, { env: redirectedEnv });
  assert.equal(nonRepoRedirected.ok, false);
});

test('R1-S2: rejects partial clone / promisor repo with zero helper invocations and no sentinel URL leak', async () => {
  const mod = await loadModule();
  const base = makeTemp('mstack-21a-partial-');
  const repo = initRepo(join(base, 'repo'));

  // Local recording remote helper on PATH
  const binDir = join(base, 'bin');
  mkdirSync(binDir, { recursive: true });
  const helperLog = join(base, 'helper-invocations.log');
  const helperPath = join(binDir, 'git-remote-rec');
  writeFileSync(
    helperPath,
    `#!/bin/sh\necho "CALLED $*" >> "${helperLog}"\nexit 1\n`,
    'utf8',
  );
  chmodSync(helperPath, 0o755);

  const sentinelUrl = 'rec://SENTINEL_PARTIAL_URL_5519/repo';
  gitRun(repo, ['config', 'core.repositoryformatversion', '1']);
  gitRun(repo, ['config', 'extensions.partialClone', 'origin']);
  gitRun(repo, ['config', 'remote.origin.url', sentinelUrl]);
  gitRun(repo, ['config', 'remote.origin.promisor', 'true']);
  gitRun(repo, ['config', 'remote.origin.partialclonefilter', 'blob:none']);

  // Delete a blob object to simulate missing-object partial clone
  const blobSha = gitRun(repo, ['rev-parse', 'HEAD:tracked-a.txt']).stdout.trim();
  const looseObj = join(repo, '.git', 'objects', blobSha.slice(0, 2), blobSha.slice(2));
  if (existsSync(looseObj)) rmSync(looseObj);
  writeFileSync(join(repo, '.git', 'objects', 'pack', 'pack-fake.promisor'), '', 'utf8');

  const env = cleanGitEnv({
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
  });
  const snap = await mod.inspectWorkspace(repo, { env });
  assert.equal(snap.ok, false, 'partial clone must be refused');
  assert.equal(existsSync(helperLog), false, 'recording remote helper must have zero invocations');
  assert.equal(JSON.stringify(snap).includes('SENTINEL_PARTIAL_URL_5519'), false);
});

test('R1-S2: refuses configured clean or process filters across repo, info, and global attributes without creating sentinel', async () => {
  const mod = await loadModule();

  // Case 1: repo .gitattributes + clean filter
  const base1 = makeTemp('mstack-21a-filter-repo-');
  const repo1 = initRepo(join(base1, 'repo'));
  const sentinel1 = join(base1, 'filter-repo.sentinel');
  writeFileSync(join(repo1, '.gitattributes'), '*.txt filter=spy\n', 'utf8');
  gitRun(repo1, ['config', 'filter.spy.clean', `sh -c 'touch "${sentinel1}"; cat'`]);
  const snap1 = await mod.inspectWorkspace(repo1, { env: cleanGitEnv() });
  assert.equal(snap1.ok, false, 'clean filter matched by .gitattributes must be refused');
  assert.equal(existsSync(sentinel1), false, 'clean filter must never run');

  // Case 2: .git/info/attributes + clean filter
  const base2 = makeTemp('mstack-21a-filter-info-');
  const repo2 = initRepo(join(base2, 'repo'));
  const sentinel2 = join(base2, 'filter-info.sentinel');
  mkdirSync(join(repo2, '.git', 'info'), { recursive: true });
  writeFileSync(join(repo2, '.git', 'info', 'attributes'), 'tracked-a.txt filter=infospy\n', 'utf8');
  gitRun(repo2, ['config', 'filter.infospy.clean', `sh -c 'touch "${sentinel2}"; cat'`]);
  const snap2 = await mod.inspectWorkspace(repo2, { env: cleanGitEnv() });
  assert.equal(snap2.ok, false, 'clean filter matched by .git/info/attributes must be refused');
  assert.equal(existsSync(sentinel2), false, 'info clean filter must never run');

  // Case 3: global attributes file + global process filter
  const base3 = makeTemp('mstack-21a-filter-global-');
  const repo3 = initRepo(join(base3, 'repo'));
  const sentinel3 = join(base3, 'filter-global.sentinel');
  const globalAttrs = join(base3, 'global-attributes');
  const globalCfg = join(base3, 'global-config');
  writeFileSync(globalAttrs, '*.txt filter=gproc\n', 'utf8');
  writeFileSync(
    globalCfg,
    [
      '[core]',
      `\tattributesfile = ${globalAttrs}`,
      '[filter "gproc"]',
      `\tprocess = sh -c 'touch "${sentinel3}"'`,
      '',
    ].join('\n'),
    'utf8',
  );
  const snap3 = await mod.inspectWorkspace(repo3, {
    env: cleanGitEnv({ GIT_CONFIG_GLOBAL: globalCfg }),
  });
  assert.equal(snap3.ok, false, 'process filter matched by global attributes must be refused');
  assert.equal(existsSync(sentinel3), false, 'global process filter must never run');
});

test('R1-S2: rejects empty required fields, truncated/malformed/oversized Git output, and unavailable stash count without turning into zero', async () => {
  const mod = await loadModule();
  const base = makeTemp('mstack-21a-r1s2-gitout-');
  const repo = initRepo(join(base, 'repo'));
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  const sentinelName = 'SENTINEL_ERR_PATH_8831';

  // Helper to create a wrapper fake git that intercepts one subcommand
  function makeWrapper(interceptCode) {
    return makeFakeGitBin(`
REAL_GIT="${realGit}"
CMD=""
for arg in "$@"; do
  case "$arg" in
    --no-optional-locks|--no-pager|-c|core.*|gc.*|maintenance.*|protocol.*|submodule.*|status.*|diff.*|trace2.*) ;;
    *)
      if [ -z "$CMD" ]; then CMD="$arg"; fi
      ;;
  esac
done
${interceptCode}
exec "$REAL_GIT" "$@"
`);
  }

  // 1. Empty rev-parse --show-toplevel
  const emptyTop = makeWrapper(`
if [ "$CMD" = "rev-parse" ]; then
  for a in "$@"; do
    if [ "$a" = "--show-toplevel" ]; then
      printf "\\n"
      exit 0
    fi
  done
fi
`);
  const s1 = await mod.inspectWorkspace(repo, { gitBin: emptyTop.fakeGit, env: cleanGitEnv() });
  assert.equal(s1.ok, false);

  // 2. Truncated status output (missing trailing NUL)
  const truncStatus = makeWrapper(`
if [ "$CMD" = "status" ]; then
  printf " M tracked-a.txt"
  exit 0
fi
`);
  const s2 = await mod.inspectWorkspace(repo, { gitBin: truncStatus.fakeGit, env: cleanGitEnv() });
  assert.equal(s2.ok, false);

  // 3. Truncated rename record (missing second NUL-delimited old path)
  const truncRename = makeWrapper(`
if [ "$CMD" = "status" ]; then
  printf "R  new.txt\\0"
  exit 0
fi
`);
  const s3 = await mod.inspectWorkspace(repo, { gitBin: truncRename.fakeGit, env: cleanGitEnv() });
  assert.equal(s3.ok, false);

  // 4. Oversized status output
  const oversized = makeWrapper(`
if [ "$CMD" = "status" ]; then
  head -c 200000 /dev/zero | tr '\\0' 'a'
  exit 0
fi
`);
  const s4 = await mod.inspectWorkspace(repo, {
    gitBin: oversized.fakeGit,
    env: cleanGitEnv(),
    maxOutputBytes: 4096,
  });
  assert.equal(s4.ok, false);

  // 5. Command failure on stash count must NEVER turn unavailable count into 0
  const stashFail = makeWrapper(`
if [ "$CMD" = "for-each-ref" ]; then
  echo "fatal: ${sentinelName} broken refs" >&2
  exit 128
fi
`);
  const s5 = await mod.inspectWorkspace(repo, { gitBin: stashFail.fakeGit, env: cleanGitEnv() });
  assert.equal(s5.ok, false, 'unavailable stash count must fail closed, never return 0');
  assert.equal(JSON.stringify(s5).includes(sentinelName), false, 'stderr sentinel must never leak');

  // 6. Malformed worktree list (missing double NUL / bad record)
  const badWt = makeWrapper(`
if [ "$CMD" = "worktree" ]; then
  printf "notworktree /bad\\0\\0"
  exit 0
fi
`);
  const s6 = await mod.inspectWorkspace(repo, { gitBin: badWt.fakeGit, env: cleanGitEnv() });
  assert.equal(s6.ok, false, 'malformed worktree record must fail closed');

  // 7. rev-list failure when refs/stash exists must NEVER turn stash count into 0
  writeFileSync(join(repo, 'tracked-a.txt'), 'to stash\n', 'utf8');
  gitRun(repo, ['stash', 'push', '-m', 'STASH_FAIL_CHECK']);
  const revListFail = makeWrapper(`
if [ "$CMD" = "rev-list" ]; then
  echo "fatal: ${sentinelName} reflog corrupt" >&2
  exit 128
fi
`);
  const s7 = await mod.inspectWorkspace(repo, { gitBin: revListFail.fakeGit, env: cleanGitEnv() });
  assert.equal(s7.ok, false, 'rev-list failure on existing refs/stash must fail closed');
  assert.equal(JSON.stringify(s7).includes(sentinelName), false);

  // 8. Timeout produces bounded failure
  const slowGit = makeFakeGitBin('sleep 2');
  const s8 = await mod.inspectWorkspace(repo, {
    gitBin: slowGit.fakeGit,
    env: cleanGitEnv(),
    timeoutMs: 100,
  });
  assert.equal(s8.ok, false);
  assert.equal(s8.code, 'git_timeout');
});

function runCli(input, { cwd, script = scriptPath, args = [], env = cleanGitEnv() } = {}) {
  const res = spawnSync(process.execPath, [script, ...args], {
    cwd,
    env,
    input,
    encoding: 'utf8',
  });
  let json = null;
  if (res.stdout && res.stdout.length > 0) {
    json = JSON.parse(res.stdout);
  }
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json,
  };
}

test('R2-S1: distinguishes same-basename checkouts, resolves repository relative to planDir (never cwd), handles symlinks, 4-level header, and sibling external plans', async () => {
  const mod = await loadModule();
  assert.equal(typeof mod.assessWorkspace, 'function');

  const base = makeTemp('mstack-21a-r2s1-');
  const repoA = initRepo(join(base, 'a', 'same-name'));
  const repoB = initRepo(join(base, 'b', 'same-name'));
  const extPlanDir = join(base, 'external-plans', 'p1');
  mkdirSync(extPlanDir, { recursive: true });

  // External plan pointing to repoA; started from repoB (same basename + same branch)
  const wrongRootRes = runCli(
    JSON.stringify({
      planDir: extPlanDir,
      repository: '../../a/same-name',
      branch: 'main',
    }),
    { cwd: repoB },
  );
  assert.equal(wrongRootRes.status, 1);
  assert.equal(wrongRootRes.stderr, '');
  assert.deepEqual(wrongRootRes.json, {
    status: 'mismatch',
    reason: 'wrong_root',
    next: 'reopen_intended_checkout',
    counts: { tracked: 0, untracked: 0, stashes: 0, worktrees: 1 },
  });
  assert.equal(wrongRootRes.stdout.includes(repoA), false, 'must not expose target path');
  assert.equal(wrongRootRes.stdout.includes(repoB), false, 'must not expose cwd path');
  assert.equal(wrongRootRes.stdout.includes('same-name'), false, 'must not expose repo basename');

  // Same external plan started from repoA matches
  const matchRes = runCli(
    JSON.stringify({
      planDir: extPlanDir,
      repository: '../../a/same-name',
      branch: 'main',
    }),
    { cwd: repoA },
  );
  assert.equal(matchRes.status, 0);
  assert.equal(matchRes.stderr, '');
  assert.deepEqual(matchRes.json, {
    status: 'match',
    reason: 'ok',
    next: 'continue_intake_checks',
    counts: { tracked: 0, untracked: 0, stashes: 0, worktrees: 1 },
  });

  // Symlink to correct root matches (both as cwd and as repository target)
  const symToA = join(base, 'sym-to-a');
  symlinkSync(repoA, symToA);
  const symCwdRes = runCli(
    JSON.stringify({
      planDir: extPlanDir,
      repository: '../../a/same-name',
      branch: 'main',
    }),
    { cwd: symToA },
  );
  assert.equal(symCwdRes.status, 0);
  assert.equal(symCwdRes.json.status, 'match');

  const symRepoRes = runCli(
    JSON.stringify({
      planDir: extPlanDir,
      repository: '../../sym-to-a',
      branch: 'main',
    }),
    { cwd: repoA },
  );
  assert.equal(symRepoRes.status, 0);
  assert.equal(symRepoRes.json.status, 'match');

  // Verify repository resolves against planDir, NEVER cwd:
  // Create a decoy dir at resolve(repoB, '.') which would match repoB if resolved against cwd,
  // while resolve(planInsideA, '.') resolves to repoA!
  const decoyPlanDir = join(repoA, 'docs', 'plans', '2026-12-13-mstack-quality', '21-workflow-reliability');
  mkdirSync(decoyPlanDir, { recursive: true });
  // Stage 21 exact 4-level relative header `../../../..`
  const fourLevelMatch = runCli(
    JSON.stringify({
      planDir: decoyPlanDir,
      repository: '../../../..',
      branch: 'main',
    }),
    { cwd: repoA },
  );
  assert.equal(fourLevelMatch.status, 0);
  assert.equal(fourLevelMatch.json.status, 'match');

  // Same 4-level plan run from repoB must fail with wrong_root
  const fourLevelMismatch = runCli(
    JSON.stringify({
      planDir: decoyPlanDir,
      repository: '../../../..',
      branch: 'main',
    }),
    { cwd: repoB },
  );
  assert.equal(fourLevelMismatch.status, 1);
  assert.equal(fourLevelMismatch.json.reason, 'wrong_root');

  // Sibling external plan with relative root `.` inside repoA run from repoB:
  // If resolved against cwd (repoB), `.` would falsely match repoB; against planDir (repoA), it is repoA -> wrong_root!
  const relDotCheck = runCli(
    JSON.stringify({
      planDir: repoA,
      repository: '.',
      branch: 'main',
    }),
    { cwd: repoB },
  );
  assert.equal(relDotCheck.status, 1);
  assert.equal(relDotCheck.json.reason, 'wrong_root');
});

test('R2-S2: handles fresh main vs resumed plan/work, self-held branch resume, other-worktree occupancy, stale linked worktree without pruning, stashes/unrelated worktrees, and moved HEAD', async () => {
  const base = makeTemp('mstack-21a-r2s2-');
  const repo = initRepo(join(base, 'repo'), { branch: 'main' });
  const planDir = join(base, 'plan');
  mkdirSync(planDir, { recursive: true });
  const head1 = gitRun(repo, ['rev-parse', 'HEAD']).stdout.trim();

  // Add a stash and an unrelated worktree: neither alone blocks a match
  writeFileSync(join(repo, 'tracked-a.txt'), 'temp stash\n', 'utf8');
  gitRun(repo, ['stash', 'push', '-m', 'kept stash']);
  const unrelatedWt = join(base, 'wt-unrelated');
  gitRun(repo, ['worktree', 'add', '-q', '-b', 'unrelated-branch', unrelatedWt]);

  // Fresh start on main with known stash + unrelated worktree + matching HEAD -> match
  const freshMain = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'main',
      head: head1,
    }),
    { cwd: repo },
  );
  assert.equal(freshMain.status, 0);
  assert.deepEqual(freshMain.json, {
    status: 'match',
    reason: 'ok',
    next: 'continue_intake_checks',
    counts: { tracked: 0, untracked: 0, stashes: 1, worktrees: 2 },
  });

  // Resuming plan/work while still on main (branch not held anywhere yet) -> wrong_branch
  const resumeOnMain = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'plan/work',
    }),
    { cwd: repo },
  );
  assert.equal(resumeOnMain.status, 1);
  assert.equal(resumeOnMain.json.reason, 'wrong_branch');
  assert.equal(resumeOnMain.json.next, 'switch_or_reopen_expected_branch');

  // Create linked worktree holding plan/work
  const workWt = realpathSync(join(base, 'repo')) && join(base, 'wt-work');
  gitRun(repo, ['worktree', 'add', '-q', '-b', 'plan/work', workWt]);
  const realWorkWt = realpathSync(workWt);

  // Checking from main checkout expecting plan/work -> branch_occupied (priority over wrong_branch)
  const occupiedFromMain = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'plan/work',
    }),
    { cwd: repo },
  );
  assert.equal(occupiedFromMain.status, 1);
  assert.equal(occupiedFromMain.json.reason, 'branch_occupied');
  assert.equal(occupiedFromMain.json.next, 'reopen_branch_worktree');
  assert.equal(existsSync(realWorkWt), true, 'must never remove occupying worktree');

  // Resuming inside the linked worktree that holds its own recorded branch plan/work -> match!
  const resumeInOwnWt = runCli(
    JSON.stringify({
      planDir,
      repository: '../wt-work',
      branch: 'plan/work',
      head: head1,
    }),
    { cwd: realWorkWt },
  );
  assert.equal(resumeInOwnWt.status, 0);
  assert.equal(resumeInOwnWt.json.status, 'match');
  assert.equal(resumeInOwnWt.json.counts.worktrees, 3);

  // Missing / stale linked checkout: delete linked worktree directory without pruning
  const staleWt = join(base, 'wt-stale');
  gitRun(repo, ['worktree', 'add', '-q', '-b', 'plan/stale', staleWt]);
  rmSync(staleWt, { recursive: true, force: true });
  const wtAdminBefore = readdirSync(join(repo, '.git', 'worktrees')).sort();
  assert.ok(wtAdminBefore.includes('wt-stale'));

  const staleOccupied = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'plan/stale',
    }),
    { cwd: repo },
  );
  assert.equal(staleOccupied.status, 1);
  assert.equal(staleOccupied.json.reason, 'branch_occupied');
  assert.equal(staleOccupied.json.next, 'reopen_branch_worktree');
  assert.deepEqual(
    readdirSync(join(repo, '.git', 'worktrees')).sort(),
    wtAdminBefore,
    'stale worktree record must not be pruned',
  );

  // Moved HEAD -> changed_head
  writeFileSync(join(repo, 'tracked-a.txt'), 'commit 2\n', 'utf8');
  gitRun(repo, ['add', 'tracked-a.txt']);
  gitRun(repo, ['commit', '-q', '-m', 'second commit']);
  const movedHead = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'main',
      head: head1,
    }),
    { cwd: repo },
  );
  assert.equal(movedHead.status, 1);
  assert.equal(movedHead.json.reason, 'changed_head');
  assert.equal(movedHead.json.next, 'reconcile_head_change');

  // SHA-256 repository full 64-hex HEAD support
  const sha256Repo = join(base, 'repo-sha256');
  mkdirSync(sha256Repo, { recursive: true });
  gitRun(sha256Repo, ['init', '-q', '--template=', '--initial-branch=main', '--object-format=sha256']);
  gitRun(sha256Repo, ['config', 'user.name', 'Test User']);
  gitRun(sha256Repo, ['config', 'user.email', 'test@example.invalid']);
  writeFileSync(join(sha256Repo, 'a.txt'), 'ok\n', 'utf8');
  gitRun(sha256Repo, ['add', 'a.txt']);
  gitRun(sha256Repo, ['commit', '-q', '-m', 'sha256 commit']);
  const sha256Head = gitRun(sha256Repo, ['rev-parse', 'HEAD']).stdout.trim();
  assert.equal(sha256Head.length, 64);
  const sha256Match = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo-sha256',
      branch: 'main',
      head: sha256Head,
    }),
    { cwd: sha256Repo },
  );
  assert.equal(sha256Match.status, 0);
  assert.equal(sha256Match.json.status, 'match');
});

test('R2-S3: handles unresolved literal, missing root, exact local origin checks, local-only repo, credentials rejection, and priority order', async () => {
  const mod = await loadModule();
  const base = makeTemp('mstack-21a-r2s3-');
  const repo = initRepo(join(base, 'repo'));
  const planDir = join(base, 'plan');
  mkdirSync(planDir, { recursive: true });

  // 1. Unresolved literal "this repository" -> invalid_input (exit 2)
  const unresolvedLit = runCli(
    JSON.stringify({
      planDir,
      repository: 'this repository',
      branch: 'main',
    }),
    { cwd: repo },
  );
  assert.equal(unresolvedLit.status, 2);
  assert.equal(unresolvedLit.stderr, '');
  assert.deepEqual(unresolvedLit.json, {
    status: 'invalid',
    reason: 'invalid_input',
    next: 'provide_valid_input',
    counts: null,
  });

  // 2. Missing expected root -> invalid_input (exit 2)
  const missingRoot = runCli(
    JSON.stringify({
      planDir,
      repository: '../does-not-exist-repo',
      branch: 'main',
    }),
    { cwd: repo },
  );
  assert.equal(missingRoot.status, 2);
  assert.equal(missingRoot.stderr, '');
  assert.equal(missingRoot.json.reason, 'invalid_input');
  assert.equal(missingRoot.json.counts, null);

  // 3. Local-only checkout with no remote and no origin requested -> match
  const localOnly = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'main',
    }),
    { cwd: repo },
  );
  assert.equal(localOnly.status, 0);
  assert.equal(localOnly.json.status, 'match');

  // 4. Local-only checkout with NO remote when explicit origin IS requested -> wrong_origin (exit 1)
  const missingOrigin = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'main',
      origin: 'https://example.invalid/org/repo.git',
    }),
    { cwd: repo },
  );
  assert.equal(missingOrigin.status, 1);
  assert.equal(missingOrigin.json.reason, 'wrong_origin');
  assert.equal(missingOrigin.json.next, 'confirm_origin_or_reopen_checkout');

  // 5. Exact local origin match and mismatch (never normalizing .git suffix, never contacting network)
  gitRun(repo, ['remote', 'add', 'origin', 'https://example.invalid/org/repo.git']);
  const originMatch = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'main',
      origin: 'https://example.invalid/org/repo.git',
    }),
    { cwd: repo },
  );
  assert.equal(originMatch.status, 0);
  assert.equal(originMatch.json.status, 'match');

  const originExactMismatch = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'main',
      origin: 'https://example.invalid/org/repo',
    }),
    { cwd: repo },
  );
  assert.equal(originExactMismatch.status, 1);
  assert.equal(originExactMismatch.json.reason, 'wrong_origin');

  // 6. Credentials in expected origin -> invalid_input without echoing secret
  const credSentinels = [
    'https://user:SECRET_CRED_111@example.invalid/org/repo.git',
    'https://ghp_SECRET_CRED_222@example.invalid/org/repo.git',
    'ssh://git:SECRET_CRED_333@example.invalid/org/repo.git',
    'https://example.invalid/org/repo.git?token=SECRET_CRED_444',
    'user:SECRET_CRED_555@example.invalid:org/repo.git',
  ];
  for (const credUrl of credSentinels) {
    const res = runCli(
      JSON.stringify({
        planDir,
        repository: '../repo',
        branch: 'main',
        origin: credUrl,
      }),
      { cwd: repo },
    );
    assert.equal(res.status, 2, `credentialed origin ${credUrl} must exit 2`);
    assert.equal(res.stderr, '');
    assert.equal(res.json.reason, 'invalid_input');
    assert.equal(res.stdout.includes('SECRET_CRED_'), false);
  }

  // Standard password-free SSH origin matches exact local config
  gitRun(repo, ['remote', 'set-url', 'origin', 'git@example.invalid:org/repo.git']);
  const sshOriginMatch = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'main',
      origin: 'git@example.invalid:org/repo.git',
    }),
    { cwd: repo },
  );
  assert.equal(sshOriginMatch.status, 0);

  // Local credentialed origin never echoes when mismatched
  gitRun(repo, ['remote', 'set-url', 'origin', 'https://user:LOCAL_SECRET_999@example.invalid/org/repo.git']);
  const localCredMismatch = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'main',
      origin: 'https://example.invalid/org/repo.git',
    }),
    { cwd: repo },
  );
  assert.equal(localCredMismatch.status, 1);
  assert.equal(localCredMismatch.json.reason, 'wrong_origin');
  assert.equal(localCredMismatch.stdout.includes('LOCAL_SECRET_999'), false);
  assert.equal(localCredMismatch.stderr, '');

  // Multiple distinct local remote.origin.url entries -> ambiguous -> wrong_origin
  gitRun(repo, ['remote', 'set-url', 'origin', 'https://example.invalid/org/repo.git']);
  gitRun(repo, ['config', '--add', 'remote.origin.url', 'https://example.invalid/org/second.git']);
  const multiOriginRes = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'main',
      origin: 'https://example.invalid/org/repo.git',
    }),
    { cwd: repo },
  );
  assert.equal(multiOriginRes.status, 1);
  assert.equal(multiOriginRes.json.reason, 'wrong_origin');

  // CLI with missing Git on PATH -> exit 2 unavailable_git_state with empty stderr
  const cliMissingGit = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'main',
    }),
    { cwd: repo, env: cleanGitEnv({ PATH: '' }) },
  );
  assert.equal(cliMissingGit.status, 2);
  assert.equal(cliMissingGit.stderr, '');
  assert.deepEqual(cliMissingGit.json, {
    status: 'unavailable',
    reason: 'unavailable_git_state',
    next: 'open_valid_checkout',
    counts: null,
  });

  // 7. Full priority order check via assessWorkspace API
  const validRoot = repo;
  const otherRoot = initRepo(join(base, 'other'));
  const goodSnap = {
    ok: true,
    root: validRoot,
    branch: 'main',
    head: 'a'.repeat(40),
    origin: 'https://example.invalid/a.git',
    originAmbiguous: false,
    counts: { tracked: 0, untracked: 0, stashes: 0, worktrees: 2 },
    worktreeBranches: [
      { branch: 'main', canonicalRoot: validRoot, prunable: false },
      { branch: 'plan/work', canonicalRoot: otherRoot, prunable: false },
    ],
  };

  // Priority 1 > 2: invalid input beats unavailable snapshot
  assert.equal(
    mod.assessWorkspace({ ok: false, code: 'detached_head' }, { planDir, repository: 'this repository', branch: 'main' }).reason,
    'invalid_input',
  );
  // Priority 2 > 3: unavailable snapshot beats wrong root
  assert.equal(
    mod.assessWorkspace({ ok: false, code: 'detached_head' }, { planDir, repository: '../other', branch: 'main' }).reason,
    'unavailable_git_state',
  );
  // Priority 3 > 4..7: wrong root beats wrong origin, branch occupied, wrong branch, changed HEAD
  assert.equal(
    mod.assessWorkspace(goodSnap, {
      planDir,
      repository: '../other',
      branch: 'plan/work',
      origin: 'https://example.invalid/b.git',
      head: 'b'.repeat(40),
    }).reason,
    'wrong_root',
  );
  // Priority 4 > 5..7: wrong origin beats branch occupied, wrong branch, changed HEAD
  assert.equal(
    mod.assessWorkspace(goodSnap, {
      planDir,
      repository: '../repo',
      branch: 'plan/work',
      origin: 'https://example.invalid/b.git',
      head: 'b'.repeat(40),
    }).reason,
    'wrong_origin',
  );
  // Priority 5 > 6..7: branch occupied beats wrong branch and changed HEAD
  assert.equal(
    mod.assessWorkspace(goodSnap, {
      planDir,
      repository: '../repo',
      branch: 'plan/work',
      origin: 'https://example.invalid/a.git',
      head: 'b'.repeat(40),
    }).reason,
    'branch_occupied',
  );
  // Priority 6 > 7: wrong branch beats changed HEAD
  assert.equal(
    mod.assessWorkspace(goodSnap, {
      planDir,
      repository: '../repo',
      branch: 'feature/x',
      origin: 'https://example.invalid/a.git',
      head: 'b'.repeat(40),
    }).reason,
    'wrong_branch',
  );
  // Priority 7: changed HEAD
  assert.equal(
    mod.assessWorkspace(goodSnap, {
      planDir,
      repository: '../repo',
      branch: 'main',
      origin: 'https://example.invalid/a.git',
      head: 'b'.repeat(40),
    }).reason,
    'changed_head',
  );
});

test('R2 CLI hardening: strict 16 KiB stdin, duplicate/escaped-duplicate JSON keys, invalid UTF-8, extra argv, secret sentinels, and copied standalone skill folder', () => {
  const base = makeTemp('mstack-21a-cli-hard-');
  const repo = initRepo(join(base, 'repo'));
  const planDir = join(base, 'plan');
  mkdirSync(planDir, { recursive: true });
  const sentinel = 'SYNTHETIC_SECRET_CANARY_7744';

  // Extra argv rejected without echoing sentinel
  const extraArg = runCli(
    JSON.stringify({ planDir, repository: '../repo', branch: 'main' }),
    { cwd: repo, args: [sentinel] },
  );
  assert.equal(extraArg.status, 2);
  assert.equal(extraArg.stderr, '');
  assert.equal(extraArg.json.reason, 'invalid_input');
  assert.equal(extraArg.stdout.includes(sentinel), false);

  const badInputs = [
    '',
    'not json ' + sentinel,
    '[]',
    'null',
    JSON.stringify({ planDir, repository: '../repo', branch: 'main', extra: sentinel }),
    JSON.stringify({ planDir, repository: '../repo', branch: '' }),
    JSON.stringify({ planDir: 'relative/plan', repository: '../repo', branch: 'main' }),
    JSON.stringify({ planDir, repository: '../repo', branch: 'refs/heads/main' }),
    JSON.stringify({ planDir, repository: '../repo', branch: '-flag' }),
    JSON.stringify({ planDir, repository: '../repo', branch: 'bad..branch' }),
    JSON.stringify({ planDir, repository: '../repo', branch: 'main', head: 'abc1234' }),
    JSON.stringify({ planDir, repository: '../repo', branch: 'main', head: 'A'.repeat(40) }),
    JSON.stringify({ planDir, repository: '../repo', branch: 'main', head: null }),
    JSON.stringify({ planDir, repository: '../repo', branch: 'main', origin: '' }),
    // Plain duplicate key
    `{"planDir":${JSON.stringify(planDir)},"repository":"../repo","branch":"main","branch":"main"}`,
    // Unicode-escaped duplicate key ("br\u0061nch" === "branch")
    `{"planDir":${JSON.stringify(planDir)},"repository":"../repo","branch":"main","br\\u0061nch":"main"}`,
    // Trailing garbage
    `${JSON.stringify({ planDir, repository: '../repo', branch: 'main' })} trailing`,
    // Oversized (> 16384 bytes)
    JSON.stringify({ planDir, repository: '../repo', branch: 'main', origin: `https://example.invalid/${sentinel}/${'x'.repeat(17000)}` }),
  ];

  for (const raw of badInputs) {
    const res = runCli(raw, { cwd: repo });
    assert.equal(res.status, 2, `bad input must exit 2: ${raw.slice(0, 80)}`);
    assert.equal(res.stderr, '', `stderr must be empty for bad input: ${raw.slice(0, 80)}`);
    assert.deepEqual(res.json, {
      status: 'invalid',
      reason: 'invalid_input',
      next: 'provide_valid_input',
      counts: null,
    });
    assert.equal(res.stdout.includes(sentinel), false);
  }

  // Invalid UTF-8 bytes on stdin
  const invalidUtf8 = spawnSync(process.execPath, [scriptPath], {
    cwd: repo,
    env: cleanGitEnv(),
    input: Buffer.from([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]),
  });
  assert.equal(invalidUtf8.status, 2);
  assert.equal(invalidUtf8.stderr.toString('utf8'), '');
  assert.deepEqual(JSON.parse(invalidUtf8.stdout.toString('utf8')), {
    status: 'invalid',
    reason: 'invalid_input',
    next: 'provide_valid_input',
    counts: null,
  });

  // Copied standalone skill installation (skills CLI layout outside repository)
  const copiedSkill = join(base, 'copied-skill');
  cpSync(buildSkillDir, copiedSkill, { recursive: true });
  const copiedScript = join(copiedSkill, 'scripts', 'workspace-check.mjs');
  const copiedMatch = runCli(
    JSON.stringify({ planDir, repository: '../repo', branch: 'main' }),
    { cwd: repo, script: copiedScript },
  );
  assert.equal(copiedMatch.status, 0);
  assert.equal(copiedMatch.stderr, '');
  assert.equal(copiedMatch.json.status, 'match');

  const otherRepo = initRepo(join(base, 'other-repo'));
  const copiedMismatch = runCli(
    JSON.stringify({ planDir, repository: '../repo', branch: 'main' }),
    { cwd: otherRepo, script: copiedScript },
  );
  assert.equal(copiedMismatch.status, 1);
  assert.equal(copiedMismatch.stderr, '');
  assert.equal(copiedMismatch.json.reason, 'wrong_root');

  // Reference doc exists and stays host-neutral
  const refPath = join(copiedSkill, 'references', 'workspace-check.md');
  assert.equal(existsSync(refPath), true, 'references/workspace-check.md must exist in skill folder');
  const refText = readFileSync(refPath, 'utf8');
  for (const hostTool of ['AskUserQuestion', 'codex exec', 'claude -p', 'opencode run', 'cursor-agent', 'ask_question', 'invoke_subagent']) {
    assert.equal(refText.includes(hostTool), false, `workspace-check.md must stay host-neutral (found ${hostTool})`);
  }
  assert.match(refText, /scripts\/workspace-check\.mjs/);
  assert.match(refText, /16 KiB/);
  assert.match(refText, /wrong_root/);
  assert.match(refText, /branch_occupied/);
});

test('Round 2 Codex A: strips and disables inherited Git trace env vars and global trace2 config targets without writing files', async () => {
  const base = makeTemp('mstack-21a-r2-trace-');
  const repo = initRepo(join(base, 'repo'));
  const planDir = join(base, 'plan');
  mkdirSync(planDir, { recursive: true });

  const envTrace = join(repo, 'env-git-trace.log');
  const envTrace2 = join(repo, 'env-git-trace2-event.log');
  const envTracePerf = join(repo, 'env-git-trace2-perf.log');
  const cfgEvent = join(repo, 'cfg-trace2-event.log');
  const cfgNormal = join(repo, 'cfg-trace2-normal.log');
  const cfgPerf = join(repo, 'cfg-trace2-perf.log');
  const globalCfg = join(base, 'global-trace-config');
  writeFileSync(
    globalCfg,
    [
      '[trace2]',
      `\teventTarget = ${cfgEvent}`,
      `\tnormalTarget = ${cfgNormal}`,
      `\tperfTarget = ${cfgPerf}`,
      '',
    ].join('\n'),
    'utf8',
  );

  const env = cleanGitEnv({
    GIT_CONFIG_GLOBAL: globalCfg,
    GIT_TRACE: envTrace,
    GIT_TRACE_PERFORMANCE: envTrace,
    GIT_TRACE2: envTrace2,
    GIT_TRACE2_EVENT: envTrace2,
    GIT_TRACE2_PERF: envTracePerf,
  });

  const res = runCli(
    JSON.stringify({ planDir, repository: '../repo', branch: 'main' }),
    { cwd: repo, env },
  );
  assert.equal(res.status, 0);
  assert.equal(res.stderr, '');
  assert.equal(res.json.status, 'match');

  for (const logFile of [envTrace, envTrace2, envTracePerf, cfgEvent, cfgNormal, cfgPerf]) {
    assert.equal(existsSync(logFile), false, `trace target must not be created: ${logFile}`);
  }
});

test('Round 2 Codex B: refuses configured clean/process drivers named unset, unspecified, or set even on same-size tracked edits without creating sentinel', async () => {
  const mod = await loadModule();

  for (const driverName of ['unset', 'unspecified', 'set']) {
    const base = makeTemp(`mstack-21a-r2-ambig-filter-${driverName}-`);
    const repo = initRepo(join(base, 'repo'));
    writeFileSync(join(repo, 'fx'), 'base\n', 'utf8');
    gitRun(repo, ['add', 'fx']);
    gitRun(repo, ['commit', '-q', '-m', 'add fx']);

    const marked = join(base, `marked-${driverName}`);
    mkdirSync(join(repo, '.git', 'info'), { recursive: true });
    writeFileSync(join(repo, '.git', 'info', 'attributes'), `fx filter=${driverName}\n`, 'utf8');
    gitRun(repo, ['config', `filter.${driverName}.clean`, `sh -c 'touch "${marked}"; cat'`]);

    // Same-size 5-byte edit forces Git to re-check content via clean filter during status
    writeFileSync(join(repo, 'fx'), 'edit5', 'utf8');

    const snap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
    assert.equal(snap.ok, false, `configured filter named "${driverName}" must be refused`);
    assert.equal(existsSync(marked), false, `filter "${driverName}" must never execute or create sentinel`);
  }
});

test('Round 2 Codex C: rejects branch or HEAD drift between earlier reads and worktree list while allowing other detached worktrees', async () => {
  const mod = await loadModule();
  const base = makeTemp('mstack-21a-r2-wt-consistency-');
  const repo = initRepo(join(base, 'repo'), { branch: 'main' });
  const head1 = gitRun(repo, ['rev-parse', 'HEAD']).stdout.trim();
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();

  // 1. Another worktree being detached must still succeed
  const detachedWt = join(base, 'wt-detached');
  gitRun(repo, ['worktree', 'add', '-q', '--detach', detachedWt, head1]);
  const withOtherDetached = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(withOtherDetached.ok, true, 'another detached worktree must not cause refusal');
  assert.equal(withOtherDetached.counts.worktrees, 2);

  function makeWrapper(interceptCode) {
    return makeFakeGitBin(`
REAL_GIT="${realGit}"
CMD=""
for arg in "$@"; do
  case "$arg" in
    --no-optional-locks|--no-pager|-c|core.*|gc.*|maintenance.*|protocol.*|submodule.*|status.*|diff.*|trace2.*) ;;
    *)
      if [ -z "$CMD" ]; then CMD="$arg"; fi
      ;;
  esac
done
${interceptCode}
exec "$REAL_GIT" "$@"
`);
  }

  // 2. Same-SHA branch switch between symbolic-ref ("main") and worktree list ("switched")
  const branchRace = makeWrapper(`
if [ "$CMD" = "worktree" ]; then
  printf "worktree %s\\0HEAD %s\\0branch refs/heads/switched\\0\\0" "${repo}" "${head1}"
  exit 0
fi
`);
  const sBranchRace = await mod.inspectWorkspace(repo, { gitBin: branchRace.fakeGit, env: cleanGitEnv() });
  assert.equal(sBranchRace.ok, false, 'same-SHA branch switch before worktree list must be refused');

  // 3. HEAD-only drift between rev-parse HEAD^{commit} and worktree list
  const otherSha = 'f'.repeat(40);
  const headDrift = makeWrapper(`
if [ "$CMD" = "worktree" ]; then
  printf "worktree %s\\0HEAD %s\\0branch refs/heads/main\\0\\0" "${repo}" "${otherSha}"
  exit 0
fi
`);
  const sHeadDrift = await mod.inspectWorkspace(repo, { gitBin: headDrift.fakeGit, env: cleanGitEnv() });
  assert.equal(sHeadDrift.ok, false, 'HEAD-only drift before worktree list must be refused');

  // 4. Current worktree becomes detached before worktree list
  const currentDetached = makeWrapper(`
if [ "$CMD" = "worktree" ]; then
  printf "worktree %s\\0HEAD %s\\0detached\\0\\0" "${repo}" "${head1}"
  exit 0
fi
`);
  const sCurDetached = await mod.inspectWorkspace(repo, { gitBin: currentDetached.fakeGit, env: cleanGitEnv() });
  assert.equal(sCurDetached.ok, false, 'current worktree detached in worktree list must be refused');

  // 5. Duplicate/conflicting stanza for current worktree
  const dupStanza = makeWrapper(`
if [ "$CMD" = "worktree" ]; then
  printf "worktree %s\\0HEAD %s\\0branch refs/heads/main\\0\\0worktree %s\\0HEAD %s\\0branch refs/heads/main\\0\\0" "${repo}" "${head1}" "${repo}" "${head1}"
  exit 0
fi
`);
  const sDup = await mod.inspectWorkspace(repo, { gitBin: dupStanza.fakeGit, env: cleanGitEnv() });
  assert.equal(sDup.ok, false, 'duplicate current worktree stanza must be refused');
});

test('Round 2 Codex D & Claude 4: rejects padded origin, URI queries/fragments (including api-key), and HTTP username-only userinfo while preserving clean SSH usernames', () => {
  const base = makeTemp('mstack-21a-r2-origin-');
  const repo = initRepo(join(base, 'repo'));
  const planDir = join(base, 'plan');
  mkdirSync(planDir, { recursive: true });
  gitRun(repo, ['remote', 'add', 'origin', 'ssh://git@example.invalid/org/repo.git']);

  // Clean ssh:// username-only origin succeeds on exact match
  const sshOk = runCli(
    JSON.stringify({
      planDir,
      repository: '../repo',
      branch: 'main',
      origin: 'ssh://git@example.invalid/org/repo.git',
    }),
    { cwd: repo },
  );
  assert.equal(sshOk.status, 0);
  assert.equal(sshOk.json.status, 'match');

  const rejectedOrigins = [
    // Leading/trailing whitespace including padded userinfo bypass
    ' https://user:SECRET_PAD_1@example.invalid/org/repo.git',
    'https://example.invalid/org/repo.git ',
    '\thttps://example.invalid/org/repo.git',
    // URI queries and fragments (including unrecognized api-key)
    'https://example.invalid/org/repo.git?api-key=SECRET_KEY_2',
    'https://example.invalid/org/repo.git?ref=main',
    'https://example.invalid/org/repo.git#SECRET_FRAG_3',
    'ssh://git@example.invalid/org/repo.git?x=1',
    'ssh://git@example.invalid/org/repo.git#frag',
    // Claude 4: HTTP username-only userinfo remains rejected
    'https://org@dev.azure.com/org/p/_git/r',
  ];

  for (const origin of rejectedOrigins) {
    const res = runCli(
      JSON.stringify({
        planDir,
        repository: '../repo',
        branch: 'main',
        origin,
      }),
      { cwd: repo },
    );
    assert.equal(res.status, 2, `origin must be rejected as invalid_input: ${JSON.stringify(origin)}`);
    assert.equal(res.stderr, '');
    assert.equal(res.json.reason, 'invalid_input');
    assert.equal(res.stdout.includes('SECRET_'), false);
    assert.equal(res.stdout.includes('dev.azure.com'), false);
  }
});

test('Round 2 Claude 1, 2, 3: enforces strict canonical root equality from linked worktrees, refuses unsupported worktree list -z, and documents requirements and limits', () => {
  const base = makeTemp('mstack-21a-r2-claude-');
  const repo = initRepo(join(base, 'a', 'app'), { branch: 'main' });
  const linkedWt = join(base, 'wt-work');
  gitRun(repo, ['worktree', 'add', '-q', '-b', 'plan/work', linkedWt]);
  const realLinkedWt = realpathSync(linkedWt);
  const planDir = join(base, 'external', 'p1');
  mkdirSync(planDir, { recursive: true });

  // Claude 1 (strict decision): raw ../../a/app header run from linked worktree sharing git-common-dir MUST refuse as wrong_root
  const rawFromLinked = runCli(
    JSON.stringify({
      planDir,
      repository: '../../a/app',
      branch: 'plan/work',
    }),
    { cwd: realLinkedWt },
  );
  assert.equal(rawFromLinked.status, 1);
  assert.equal(rawFromLinked.stderr, '');
  assert.equal(rawFromLinked.json.reason, 'wrong_root');
  assert.equal(rawFromLinked.json.next, 'reopen_intended_checkout');

  // From main checkout with raw ../../a/app header, branch held by linked worktree stays branch_occupied
  const rawFromMain = runCli(
    JSON.stringify({
      planDir,
      repository: '../../a/app',
      branch: 'plan/work',
    }),
    { cwd: repo },
  );
  assert.equal(rawFromMain.status, 1);
  assert.equal(rawFromMain.json.reason, 'branch_occupied');
  assert.equal(rawFromMain.json.next, 'reopen_branch_worktree');

  // Reopening with explicit corrected authorized linked checkout root matches
  const correctedLinked = runCli(
    JSON.stringify({
      planDir,
      repository: realLinkedWt,
      branch: 'plan/work',
    }),
    { cwd: realLinkedWt },
  );
  assert.equal(correctedLinked.status, 0);
  assert.equal(correctedLinked.json.status, 'match');

  // Claude 2: simulated older Git without `worktree list --porcelain -z` support refuses cleanly with exit 2
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  const oldGit = makeFakeGitBin(`
REAL_GIT="${realGit}"
HAS_WT=0
HAS_Z=0
for arg in "$@"; do
  if [ "$arg" = "worktree" ]; then HAS_WT=1; fi
  if [ "$arg" = "-z" ]; then HAS_Z=1; fi
done
if [ "$HAS_WT" = "1" ] && [ "$HAS_Z" = "1" ]; then
  echo "error: unknown switch \`z'" >&2
  exit 129
fi
exec "$REAL_GIT" "$@"
`);
  const oldGitRes = runCli(
    JSON.stringify({ planDir, repository: '../../a/app', branch: 'main' }),
    { cwd: repo, env: cleanGitEnv({ PATH: `${oldGit.binDir}:${process.env.PATH ?? ''}` }) },
  );
  assert.equal(oldGitRes.status, 2);
  assert.equal(oldGitRes.stderr, '');
  assert.deepEqual(oldGitRes.json, {
    status: 'unavailable',
    reason: 'unavailable_git_state',
    next: 'open_valid_checkout',
    counts: null,
  });

  // Claude 1, 2, 3, Codex D docs assertions in references/workspace-check.md
  const refText = readFileSync(join(buildSkillDir, 'references', 'workspace-check.md'), 'utf8');
  assert.match(refText, /worktree list --porcelain -z/);
  assert.doesNotMatch(refText, /2\.36/, 'must not make unverified Git version claim');
  assert.match(refText, /4 MiB/);
  assert.match(refText, /10 s/);
  assert.match(refText, /canonical.*root|exact.*checkout/i);
  assert.match(refText, /linked worktree/i);
  assert.match(refText, /query|fragment/i);
  assert.match(refText, /whitespace/i);
});

test('batches check-attr across tracked paths under unused global filter config, stops early on first match, detects late match, and fails closed on caps or errors', async () => {
  const mod = await loadModule();
  const base = makeTemp('mstack-21a-check-attr-batch-');
  const repo = initRepo(join(base, 'repo'));
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();

  // Create 150 tracked files with 43-byte paths so ls-files (~6.7 KiB) fits under
  // an 8 KiB synthetic cap while an unbatched check-attr (~9.6 KiB) would overflow it.
  const subDir = join(repo, 'batch-dir');
  mkdirSync(subDir, { recursive: true });
  const paths = [];
  for (let i = 0; i < 150; i += 1) {
    const idx = String(i).padStart(4, '0');
    const rel = `batch-dir/file-${idx}-padded-to-43-byte-x.txt`;
    assert.equal(rel.length, 43);
    writeFileSync(join(repo, rel), `${idx}\n`, 'utf8');
    paths.push(rel);
  }
  // Inactive (unconfigured) filter attribute on tracked files must stay allowed.
  writeFileSync(join(repo, '.gitattributes'), 'batch-dir/*.txt filter=unconfigured_driver\n', 'utf8');
  gitRun(repo, ['add', '-A']);
  gitRun(repo, ['commit', '-q', '-m', 'add 150 tracked paths']);

  const lfsSentinel = join(base, 'lfs-batch.sentinel');
  const globalCfg = join(base, 'global-lfs-config');
  writeFileSync(
    globalCfg,
    [
      '[filter "lfs"]',
      `\tclean = sh -c 'touch "${lfsSentinel}"; cat'`,
      `\tprocess = sh -c 'touch "${lfsSentinel}"'`,
      '\trequired = true',
      '',
    ].join('\n'),
    'utf8',
  );

  // Counting wrapper around real git to record check-attr batch invocations.
  function makeCountingGit(counterFile, extraCheckAttr = '') {
    return makeFakeGitBin(`
REAL_GIT="${realGit}"
CMD=""
for arg in "$@"; do
  case "$arg" in
    --no-optional-locks|--no-pager|-c|core.*|gc.*|maintenance.*|protocol.*|submodule.*|status.*|diff.*|trace2.*) ;;
    *)
      if [ -z "$CMD" ]; then CMD="$arg"; fi
      ;;
  esac
done
if [ "$CMD" = "check-attr" ]; then
  echo "1" >> "${counterFile}"
  ${extraCheckAttr}
fi
exec "$REAL_GIT" "$@"
`);
  }

  // 1. Unused global LFS config + inactive filter attribute spans multiple batches and succeeds.
  const okCounter = join(base, 'count-ok.log');
  const okGit = makeCountingGit(okCounter);
  const okSnap = await mod.inspectWorkspace(repo, {
    gitBin: okGit.fakeGit,
    env: cleanGitEnv({ GIT_CONFIG_GLOBAL: globalCfg }),
    maxOutputBytes: 8192,
  });
  assert.equal(okSnap.ok, true, `batched check-attr should succeed under 8 KiB cap, got: ${JSON.stringify(okSnap)}`);
  assert.deepEqual(okSnap.counts, { tracked: 0, untracked: 0, stashes: 0, worktrees: 1 });
  assert.equal(existsSync(lfsSentinel), false, 'unused global LFS filter must never run');
  const okCalls = readFileSync(okCounter, 'utf8').trim().split('\n').length;
  assert.ok(okCalls > 1, `expected multiple check-attr batches, got ${okCalls}`);

  // 1b. Byte-budget batching splits fewer long paths before hitting the path-count cap.
  const longRepo = initRepo(join(base, 'long-paths-repo'));
  const longSub = join(longRepo, 'a'.repeat(90), 'b'.repeat(90), 'c'.repeat(90));
  mkdirSync(longSub, { recursive: true });
  for (let i = 0; i < 6; i += 1) {
    writeFileSync(join(longSub, `long-file-${i}.txt`), `${i}\n`, 'utf8');
  }
  gitRun(longRepo, ['add', '-A']);
  gitRun(longRepo, ['commit', '-q', '-m', 'add 6 long paths']);
  const longCounter = join(base, 'count-long.log');
  const longGit = makeCountingGit(longCounter);
  const longSnap = await mod.inspectWorkspace(longRepo, {
    gitBin: longGit.fakeGit,
    env: cleanGitEnv({ GIT_CONFIG_GLOBAL: globalCfg }),
    maxOutputBytes: 8192,
  });
  assert.equal(longSnap.ok, true, `long-path byte batching should succeed, got: ${JSON.stringify(longSnap)}`);
  const longCalls = readFileSync(longCounter, 'utf8').trim().split('\n').length;
  assert.ok(longCalls >= 2, `expected byte cap to split long paths across batches, got ${longCalls}`);

  // 2. Cumulative ls-files cap still fails closed when ls-files itself exceeds maxOutputBytes.
  const lsOversized = await mod.inspectWorkspace(repo, {
    env: cleanGitEnv({ GIT_CONFIG_GLOBAL: globalCfg }),
    maxOutputBytes: 4096,
  });
  assert.equal(lsOversized.ok, false);
  assert.equal(lsOversized.code, 'git_output_oversized');

  // 3. Early stop on first configured driver match (first path in batch 1).
  const earlyCounter = join(base, 'count-early.log');
  const earlyGit = makeCountingGit(earlyCounter);
  writeFileSync(join(repo, '.gitattributes'), `${paths[0]} filter=lfs\n`, 'utf8');
  const earlySnap = await mod.inspectWorkspace(repo, {
    gitBin: earlyGit.fakeGit,
    env: cleanGitEnv({ GIT_CONFIG_GLOBAL: globalCfg }),
    maxOutputBytes: 8192,
  });
  assert.equal(earlySnap.ok, false);
  assert.equal(earlySnap.code, 'unsafe_filter');
  assert.equal(existsSync(lfsSentinel), false);
  const earlyCalls = readFileSync(earlyCounter, 'utf8').trim().split('\n').length;
  assert.equal(earlyCalls, 1, `expected early stop after batch 1, got ${earlyCalls} check-attr calls`);

  // 4. Late active match in the final batch is still detected.
  const lateCounter = join(base, 'count-late.log');
  const lateGit = makeCountingGit(lateCounter);
  writeFileSync(join(repo, '.gitattributes'), `${paths[paths.length - 1]} filter=lfs\n`, 'utf8');
  const lateSnap = await mod.inspectWorkspace(repo, {
    gitBin: lateGit.fakeGit,
    env: cleanGitEnv({ GIT_CONFIG_GLOBAL: globalCfg }),
    maxOutputBytes: 8192,
  });
  assert.equal(lateSnap.ok, false);
  assert.equal(lateSnap.code, 'unsafe_filter');
  assert.equal(existsSync(lfsSentinel), false);
  const lateCalls = readFileSync(lateCounter, 'utf8').trim().split('\n').length;
  assert.ok(lateCalls > 1, `expected late match to span multiple batches, got ${lateCalls}`);

  // 5. Configured driver named "unspecified" or "unset" stops early on batch 1.
  writeFileSync(join(repo, '.gitattributes'), `${paths[0]} -filter\n`, 'utf8');
  for (const ambig of ['unspecified', 'unset']) {
    const ambigCfg = join(base, `global-${ambig}-config`);
    const ambigSentinel = join(base, `sentinel-${ambig}`);
    const ambigCounter = join(base, `count-${ambig}.log`);
    writeFileSync(
      ambigCfg,
      `[filter "${ambig}"]\n\tclean = sh -c 'touch "${ambigSentinel}"; cat'\n`,
      'utf8',
    );
    const ambigGit = makeCountingGit(ambigCounter);
    const ambigSnap = await mod.inspectWorkspace(repo, {
      gitBin: ambigGit.fakeGit,
      env: cleanGitEnv({ GIT_CONFIG_GLOBAL: ambigCfg }),
      maxOutputBytes: 8192,
    });
    assert.equal(ambigSnap.ok, false, `driver "${ambig}" must be refused`);
    assert.equal(ambigSnap.code, 'unsafe_filter');
    assert.equal(existsSync(ambigSentinel), false);
    const ambigCalls = readFileSync(ambigCounter, 'utf8').trim().split('\n').length;
    assert.equal(ambigCalls, 1, `driver "${ambig}" should stop on batch 1, got ${ambigCalls}`);
  }

  // Restore clean .gitattributes for error/cap checks.
  writeFileSync(join(repo, '.gitattributes'), 'batch-dir/*.txt filter=unconfigured_driver\n', 'utf8');

  // 6. Per-batch check-attr error fails closed (fail on 2nd batch).
  const errCounter = join(base, 'count-err.log');
  const errGit = makeCountingGit(
    errCounter,
    `COUNT=$(wc -l < "${errCounter}")
  if [ "$COUNT" -ge 2 ]; then
    echo "fatal: batch failed" >&2
    exit 128
  fi`,
  );
  const errSnap = await mod.inspectWorkspace(repo, {
    gitBin: errGit.fakeGit,
    env: cleanGitEnv({ GIT_CONFIG_GLOBAL: globalCfg }),
    maxOutputBytes: 8192,
  });
  assert.equal(errSnap.ok, false);
  assert.equal(errSnap.code, 'git_failed');

  // 7. Per-batch check-attr oversized output fails closed.
  const bigCounter = join(base, 'count-big.log');
  const bigGit = makeCountingGit(
    bigCounter,
    `head -c 20000 /dev/zero | tr '\\0' 'x'
  exit 0`,
  );
  const bigSnap = await mod.inspectWorkspace(repo, {
    gitBin: bigGit.fakeGit,
    env: cleanGitEnv({ GIT_CONFIG_GLOBAL: globalCfg }),
    maxOutputBytes: 8192,
  });
  assert.equal(bigSnap.ok, false);
  assert.equal(bigSnap.code, 'git_output_oversized');

  // 8. Per-batch check-attr timeout fails closed.
  const slowCounter = join(base, 'count-slow.log');
  const slowGit = makeCountingGit(slowCounter, 'sleep 2');
  const slowSnap = await mod.inspectWorkspace(repo, {
    gitBin: slowGit.fakeGit,
    env: cleanGitEnv({ GIT_CONFIG_GLOBAL: globalCfg }),
    maxOutputBytes: 8192,
    timeoutMs: 100,
  });
  assert.equal(slowSnap.ok, false);
  assert.equal(slowSnap.code, 'git_timeout');
});

test('counts staged gitlink additions, updates, removals, renames, type changes, and raw-byte paths without traversing submodules', async () => {
  const mod = await loadModule();
  const base = makeTemp('mstack-21a-gitlinks-');
  const repo = initRepo(join(base, 'repo'));
  const sha1 = '1'.repeat(40);
  const sha2 = '2'.repeat(40);

  // 1. Added staged gitlink via local update-index --cacheinfo.
  gitRun(repo, ['update-index', '--add', '--cacheinfo', `160000,${sha1},sub`]);
  const addedSnap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(addedSnap.ok, true, `added gitlink should succeed, got: ${JSON.stringify(addedSnap)}`);
  assert.equal(addedSnap.counts.tracked, 1, 'staged added gitlink must count as 1 tracked change');
  assert.equal(addedSnap.counts.untracked, 0);

  // Commit gitlink alongside .gitmodules with ignore = all.
  writeFileSync(
    join(repo, '.gitmodules'),
    '[submodule "sub"]\n\tpath = sub\n\turl = ./unused\n\tignore = all\n',
    'utf8',
  );
  gitRun(repo, ['add', '.gitmodules']);
  gitRun(repo, ['commit', '-q', '-m', 'commit gitlink with ignore=all']);

  const cleanSnap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(cleanSnap.ok, true);
  assert.equal(cleanSnap.counts.tracked, 0, 'clean committed gitlink must report 0 tracked');

  // 2. Modified staged gitlink (even with .gitmodules ignore = all), without touching .git/index bytes.
  gitRun(repo, ['update-index', '--cacheinfo', `160000,${sha2},sub`]);
  const indexBefore = sha256File(join(repo, '.git', 'index'));
  const modifiedSnap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(modifiedSnap.ok, true);
  assert.equal(modifiedSnap.counts.tracked, 1, 'staged gitlink pointer update must count as 1 tracked change');
  assert.equal(sha256File(join(repo, '.git', 'index')), indexBefore, '.git/index must not change');

  // 3. Removed staged gitlink.
  gitRun(repo, ['reset', '-q', '--hard', 'HEAD']);
  gitRun(repo, ['rm', '--cached', '-q', 'sub']);
  const removedSnap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(removedSnap.ok, true);
  assert.equal(removedSnap.counts.tracked, 1, 'staged removed gitlink must count as 1 tracked change');
  assert.equal(removedSnap.counts.untracked, 0);

  // 4. Renamed staged gitlink (same commit OID) counted once.
  gitRun(repo, ['reset', '-q', '--hard', 'HEAD']);
  gitRun(repo, ['rm', '--cached', '-q', 'sub']);
  gitRun(repo, ['update-index', '--add', '--cacheinfo', `160000,${sha1},sub-moved`]);
  const renamedGitlinkSnap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(renamedGitlinkSnap.ok, true);
  assert.equal(renamedGitlinkSnap.counts.tracked, 1, 'staged gitlink rename must count once');

  // 5. Type change: regular file -> gitlink (deduped against status T entry).
  gitRun(repo, ['reset', '-q', '--hard', 'HEAD']);
  gitRun(repo, ['rm', '--cached', '-q', 'tracked-a.txt']);
  gitRun(repo, ['update-index', '--add', '--cacheinfo', `160000,${sha1},tracked-a.txt`]);
  const fileToLinkSnap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(fileToLinkSnap.ok, true);
  assert.equal(fileToLinkSnap.counts.tracked, 1, 'file-to-gitlink type change must not double count');

  // 6. Type change: gitlink -> regular file (deduped against status T entry).
  gitRun(repo, ['reset', '-q', '--hard', 'HEAD']);
  gitRun(repo, ['rm', '--cached', '-q', 'sub']);
  rmSync(join(repo, 'sub'), { recursive: true, force: true });
  writeFileSync(join(repo, 'sub'), 'regular file replacing gitlink\n', 'utf8');
  gitRun(repo, ['add', 'sub']);
  const linkToFileSnap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(linkToFileSnap.ok, true);
  assert.equal(linkToFileSnap.counts.tracked, 1, 'gitlink-to-file type change must not double count');

  // 7. Regular file rename + staged gitlink update together keep both counts accurate.
  gitRun(repo, ['reset', '-q', '--hard', 'HEAD']);
  rmSync(join(repo, 'sub'), { recursive: true, force: true });
  gitRun(repo, ['mv', 'tracked-a.txt', 'renamed-a.txt']);
  gitRun(repo, ['update-index', '--cacheinfo', `160000,${sha2},sub`]);
  const comboSnap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(comboSnap.ok, true);
  assert.equal(comboSnap.counts.tracked, 2, 'regular rename (1) + staged gitlink update (1) must equal 2');

  // 8. Non-UTF-8 raw byte gitlink path handled cleanly via raw bytes.
  gitRun(repo, ['reset', '-q', '--hard', 'HEAD']);
  const rawIndexInfo = Buffer.concat([
    Buffer.from(`160000 ${sha2} 0\t`),
    Buffer.from([0x73, 0x75, 0x62, 0x2d, 0xff, 0xfe]),
    Buffer.from('\n'),
  ]);
  const rawUpdate = spawnSync('git', ['--no-optional-locks', 'update-index', '--index-info'], {
    cwd: repo,
    env: cleanGitEnv(),
    input: rawIndexInfo,
  });
  assert.equal(rawUpdate.status, 0, 'staging raw-byte gitlink path must succeed');
  const rawPathSnap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(rawPathSnap.ok, true, `raw-byte gitlink path should succeed, got: ${JSON.stringify(rawPathSnap)}`);
  assert.equal(rawPathSnap.counts.tracked, 1, 'raw-byte staged gitlink must count as 1 tracked change');

  // 9. Submodule worktree dirt, untracked files, and unstaged submodule commits stay excluded with zero traversal,
  //    and external diff / textconv drivers never run.
  gitRun(repo, ['reset', '-q', '--hard', 'HEAD']);
  const nestedSub = initRepo(join(repo, 'nested-sub'));
  const subHead1 = gitRun(nestedSub, ['rev-parse', 'HEAD']).stdout.trim();
  gitRun(repo, ['update-index', '--add', '--cacheinfo', `160000,${subHead1},nested-sub`]);
  gitRun(repo, ['commit', '-q', '-m', 'record nested-sub gitlink']);

  const subSpySentinel = join(base, 'sub-traversal.sentinel');
  const extDiffSentinel = join(base, 'ext-diff.sentinel');
  const textconvSentinel = join(base, 'textconv.sentinel');
  writeFileSync(join(nestedSub, 'tracked-a.txt'), 'dirty inside submodule\n', 'utf8');
  writeFileSync(join(nestedSub, 'untracked-in-sub.txt'), 'untracked inside sub\n', 'utf8');
  gitRun(nestedSub, ['add', 'tracked-a.txt']);
  gitRun(nestedSub, ['commit', '-q', '-m', 'unstaged advance inside submodule']);
  const subHead2 = gitRun(nestedSub, ['rev-parse', 'HEAD']).stdout.trim();
  writeFileSync(join(nestedSub, '.gitattributes'), '*.txt filter=subspy\n', 'utf8');
  gitRun(nestedSub, ['config', 'filter.subspy.clean', `sh -c 'touch "${subSpySentinel}"; cat'`]);
  writeFileSync(join(nestedSub, 'tracked-b.txt'), 'more dirt inside submodule\n', 'utf8');
  assert.equal(existsSync(subSpySentinel), false, 'test setup must not trigger submodule sentinel');

  gitRun(repo, ['config', 'diff.external', `sh -c 'touch "${extDiffSentinel}"'`]);
  gitRun(repo, ['config', 'diff.bincheck.textconv', `sh -c 'touch "${textconvSentinel}"; cat'`]);
  mkdirSync(join(repo, '.git', 'info'), { recursive: true });
  writeFileSync(join(repo, '.git', 'info', 'attributes'), '* diff=bincheck\n', 'utf8');

  const dirtySubSnap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(dirtySubSnap.ok, true, `dirty unstaged submodule must succeed, got: ${JSON.stringify(dirtySubSnap)}`);
  assert.equal(dirtySubSnap.counts.tracked, 0, 'unstaged submodule dirt and commits must stay excluded');
  assert.equal(dirtySubSnap.counts.untracked, 0, 'untracked files inside submodule must stay excluded');
  assert.equal(existsSync(subSpySentinel), false, 'submodule must never be traversed');
  assert.equal(existsSync(extDiffSentinel), false, 'diff.external must never run');
  assert.equal(existsSync(textconvSentinel), false, 'diff textconv must never run');

  // Now stage the pointer bump in superproject: counts as 1 tracked change, still zero traversal or ext-diff/textconv.
  gitRun(repo, ['update-index', '--cacheinfo', `160000,${subHead2},nested-sub`]);
  const stagedSubSnap = await mod.inspectWorkspace(repo, { env: cleanGitEnv() });
  assert.equal(stagedSubSnap.ok, true);
  assert.equal(stagedSubSnap.counts.tracked, 1, 'staged pointer bump on nested-sub must count as 1 tracked change');
  assert.equal(existsSync(subSpySentinel), false, 'submodule must never be traversed on staged bump');
  assert.equal(existsSync(extDiffSentinel), false, 'diff.external must never run on staged bump');
  assert.equal(existsSync(textconvSentinel), false, 'diff textconv must never run on staged bump');

  // 10. Unborn HEAD with a staged gitlink still refuses as unborn_head.
  const unbornRepo = initRepo(join(base, 'unborn-gitlink'), { commit: false });
  gitRun(unbornRepo, ['update-index', '--add', '--cacheinfo', `160000,${sha1},sub`]);
  const unbornSnap = await mod.inspectWorkspace(unbornRepo, { env: cleanGitEnv() });
  assert.equal(unbornSnap.ok, false);
  assert.equal(unbornSnap.code, 'unborn_head');

  // 11. Malformed or failing diff-index fails closed.
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  function makeDiffIndexWrapper(interceptCode) {
    return makeFakeGitBin(`
REAL_GIT="${realGit}"
CMD=""
for arg in "$@"; do
  case "$arg" in
    --no-optional-locks|--no-pager|-c|core.*|gc.*|maintenance.*|protocol.*|submodule.*|status.*|diff.*|trace2.*) ;;
    *)
      if [ -z "$CMD" ]; then CMD="$arg"; fi
      ;;
  esac
done
if [ "$CMD" = "diff-index" ]; then
  ${interceptCode}
fi
exec "$REAL_GIT" "$@"
`);
  }

  const badDiffIndex = makeDiffIndexWrapper('printf ":000000 160000 0000000000000000000000000000000000000000 1111111111111111111111111111111111111111 A\\0"\nexit 0');
  const badDiffSnap = await mod.inspectWorkspace(repo, { gitBin: badDiffIndex.fakeGit, env: cleanGitEnv() });
  assert.equal(badDiffSnap.ok, false);
  assert.equal(badDiffSnap.code, 'git_output_invalid');

  const failDiffIndex = makeDiffIndexWrapper('echo "fatal: diff-index broke" >&2\nexit 128');
  const failDiffSnap = await mod.inspectWorkspace(repo, { gitBin: failDiffIndex.fakeGit, env: cleanGitEnv() });
  assert.equal(failDiffSnap.ok, false);
  assert.equal(failDiffSnap.code, 'git_failed');

  // 12. Reference doc documents check-attr batching, caps, and staged gitlink counting without submodule traversal.
  const refText = readFileSync(join(buildSkillDir, 'references', 'workspace-check.md'), 'utf8');
  assert.match(refText, /512 KiB/);
  assert.match(refText, /4,096/);
  assert.match(refText, /diff-index --cached --raw -z/);
  assert.match(refText, /staged gitlink/i);
  assert.match(refText, /submodules are never traversed|without opening submodule/i);
});
