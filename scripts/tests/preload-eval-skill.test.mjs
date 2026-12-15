// Byte-level and CLI regression tests for scripts/preload-eval-skill.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const helperPath = join(repoRoot, 'scripts', 'preload-eval-skill.mjs');
const EXPECTED_DELIMITER = Buffer.from('\n\n----- END SKILL -----\n\n', 'utf8');

function runHelper(args, { input = Buffer.alloc(0), cwd = repoRoot, env = process.env } = {}) {
  return spawnSync(process.execPath, [helperPath, ...args], { cwd, env, input, encoding: null });
}

test('outputs exact SKILL.md bytes, neutral delimiter, and stdin bytes from absolute and relative paths in other directories', (t) => {
  const otherDir = mkdtempSync(join(tmpdir(), 'preload-cwd-'));
  t.after(() => rmSync(otherDir, { recursive: true, force: true }));

  const pairs = [
    [
      join(repoRoot, 'plugins/mstack-auto/skills/mstack-auto/SKILL.md'),
      join(repoRoot, 'plugins/mstack-auto/skills/mstack-auto/evals/review-request/prompt.md'),
    ],
    [
      join(repoRoot, 'plugins/mstack-code-review/skills/mstack-code-review/SKILL.md'),
      join(repoRoot, 'plugins/mstack-code-review/skills/mstack-code-review/evals/target-pr-other-repo/prompt.md'),
    ],
  ];

  for (const [skillFile, promptFile] of pairs) {
    const skillBytes = readFileSync(skillFile);
    const promptBytes = readFileSync(promptFile);
    const expected = Buffer.concat([skillBytes, EXPECTED_DELIMITER, promptBytes]);

    for (const [cwd, arg] of [
      [repoRoot, skillFile],
      [repoRoot, relative(repoRoot, skillFile)],
      [otherDir, skillFile],
      [otherDir, relative(otherDir, skillFile)],
    ]) {
      const res = runHelper([arg], { input: promptBytes, cwd });
      assert.equal(res.status, 0, `${arg} from ${cwd} exited ${res.status}: ${res.stderr.toString('utf8')}`);
      assert.equal(res.stderr.length, 0);
      assert.equal(Buffer.compare(res.stdout, expected), 0, `byte mismatch for ${arg} from ${cwd}`);
    }
  }
});

test('preserves raw binary, CRLF, UTF-8, metacharacters, empty stdin, and >128 KiB payloads without writing to disk or HOME', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'preload-bytes-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const fakeHome = join(work, 'home');
  mkdirSync(fakeHome);

  const skillFile = join(work, 'SKILL.md');
  const skillBytes = Buffer.from('---\r\nname: sample\r\n---\r\ncafé $(cmd) `tick`', 'utf8');
  writeFileSync(skillFile, skillBytes);

  const cases = [
    Buffer.from([0x00, 0xff, 0x0d, 0x0a, ...Buffer.from('  $(rm -rf /) --- café  ', 'utf8')]),
    Buffer.alloc(0),
    Buffer.alloc(140 * 1024, 0x61),
  ];
  for (const input of cases) {
    const res = runHelper([skillFile], { input, cwd: work, env: { ...process.env, HOME: fakeHome } });
    assert.equal(res.status, 0, res.stderr.toString('utf8'));
    assert.equal(Buffer.compare(res.stdout, Buffer.concat([skillBytes, EXPECTED_DELIMITER, input])), 0);
  }
  assert.deepEqual(readdirSync(fakeHome), []);
  assert.deepEqual(readdirSync(work).sort(), ['SKILL.md', 'home']);
});

test('rejects invalid CLI inputs with exit 2 and empty stdout', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'preload-err-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const emptyFile = join(work, 'SKILL.md');
  writeFileSync(emptyFile, Buffer.alloc(0));

  for (const args of [[], ['a', 'b'], [''], [join(work, 'missing.md')], [work], [emptyFile]]) {
    const res = runHelper(args, { input: Buffer.from('prompt\n') });
    assert.equal(res.status, 2, `expected exit 2 for ${JSON.stringify(args)}, got ${res.status}`);
    assert.equal(res.stdout.length, 0);
    assert.ok(res.stderr.length > 0);
  }
});

test('helper stays a neutral CLI with no unused exports, hardcoded answers, or shipped-skill dependencies', () => {
  const src = readFileSync(helperPath, 'utf8');
  assert.doesNotMatch(src, /^\s*export\b/m, 'CLI-only helper should not export an unused API');
  assert.doesNotMatch(src, /\bmstack-auto\b|\bmstack-code-review\b|\bmstack-benchmark\b|\bmstack-build\b|\bmstack-vendors\b/);
  assert.doesNotMatch(src, /Code review of|mstack-auto:|because |grader|grading/i);

  for (const shipped of [
    'plugins/mstack-auto/skills/mstack-auto/SKILL.md',
    'plugins/mstack-code-review/skills/mstack-code-review/SKILL.md',
    'plugins/mstack-code-review/skills/mstack-code-review/references/result.md',
    'plugins/mstack-code-review/skills/mstack-code-review/references/specialization.md',
  ]) {
    assert.doesNotMatch(readFileSync(join(repoRoot, shipped), 'utf8'), /preload-eval-skill/);
  }
});
