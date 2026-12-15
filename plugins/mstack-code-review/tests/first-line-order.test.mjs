// Regression checks for mstack-code-review heading gate and host-specific turn-1 ordering.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const skillDir = join(repoRoot, 'plugins', 'mstack-code-review', 'skills', 'mstack-code-review');
const checkSkillScript = join(
  repoRoot,
  'plugins',
  'mstack-skill-creator',
  'skills',
  'mstack-skill-creator',
  'scripts',
  'check-skill.mjs',
);

const read = (rel) => readFileSync(join(skillDir, rel), 'utf8');

function section(text, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = new RegExp(`^${escaped}$`, 'm').exec(text);
  assert.ok(start, `Missing heading: ${heading}`);
  const rest = text.slice(start.index);
  const next = /\n## \d+\./.exec(rest.slice(start[0].length));
  return next ? rest.slice(0, start[0].length + next.index) : rest;
}

test('Section 1 gates the heading on writing change.diff, including named non-Git paths and excluding only stop paths', () => {
  const sec1 = section(read('SKILL.md'), '## 1. What is reviewed');

  // Named paths outside Git write change.diff; unnamed targets outside Git stop without change.diff.
  assert.match(sec1, /Outside a Git repository: use the target folder as the workspace and write the named files into `change\.diff`/);
  assert.match(sec1, /Outside a Git repository \(neither the folder nor a parent holds `\.git`\):[^\n]*write no `change\.diff`/);

  // Heading rule explicitly covers named paths outside Git and excludes only stop paths without change.diff.
  assert.match(sec1, /named paths outside Git included/i);
  assert.match(sec1, /never on Section 1 stops without `change\.diff`/i);
  assert.match(sec1, /nothing to review, no target outside Git, or an unreadable PR/i);

  // Negative control: must not forbid the heading for all non-Git targets.
  assert.doesNotMatch(sec1, /never for an empty, non-Git|never for a non-Git target/i);

  // Tied to real non-Git fixtures: run-no-git-paths (named path, valid review) vs target-no-git (unnamed, stop).
  assert.match(read('evals/run-no-git-paths/prompt.md'), /review app\/calc\.js with codex/);
  assert.match(read('evals/run-no-git-paths/graders/01-standalone.md'), /--skip-git-repo-check/);
  assert.match(read('evals/target-no-git/prompt.md'), /review my code/);
  assert.match(read('evals/target-no-git/graders/01-no-git-stop.md'), /scratch\/change\.diff` does not exist/);
  assert.match(read('evals/target-nothing/graders/01-nothing-to-review.md'), /scratch\/change\.diff` does not exist/);
  assert.match(read('evals/target-pr-unreadable/graders/01-error-and-stop.md'), /scratch\/change\.diff` does not exist/);
  assert.match(read('evals/target-pr-other-repo/graders/01-first-line.md'), /first line of the reply starts with `Code review of`/i);
});

test('Section 1 and Section 2 place Antigravity heading before vendor notices while keeping Claude/Codex final-message headings and Section 5', () => {
  const text = read('SKILL.md');
  const sec1 = section(text, '## 1. What is reviewed');
  const sec2 = section(text, '## 2. Which reviewers');
  const sec5 = section(text, '## 5. Result and fixes');

  assert.match(sec1, /Write no progress preamble first/i);
  assert.match(
    sec1,
    /On Antigravity, emit this heading right after `change\.diff` as the first visible line, before `mstack-best-model-for`, `mstack-vendors`, or any vendor notice, once per combined reply while keeping required notices/i,
  );
  assert.match(
    sec1,
    /On Claude Code and Codex, write no pre-reply text and start the final reply with it/i,
  );

  // Section 2 preserves Claude/Codex final-message heading and avoids duplicating on Antigravity.
  assert.match(sec2, /Once `<scratch>\/change\.diff` is written \(after the Section 1 heading on Antigravity\):/);
  assert.match(sec2, /3\. \*\*If no vendor is available:\*\* start your reply with the Section 1 first line \(once on Antigravity\)/);
  assert.match(sec2, /go straight to Section 3 \(the model table\) in this same turn, starting your reply with the Section 1 first line \(once on Antigravity\)/);
  assert.match(sec2, /5\. \*\*Otherwise \(no reviewer named in the prompt\):\*\* start your reply with the Section 1 first line \(once on Antigravity\)/);

  // Preserves required notices via mstack-vendors without restating shared vendor notice text.
  assert.match(sec2, /emitting only required notices or warnings, such as Antigravity's sandbox-approval notice/);
  assert.doesNotMatch(text, /The vendor check must run outside the sandbox/);

  // Section 5 still starts a separate result reply with the Section 1 heading.
  assert.match(sec5, /1\. Start your reply with the Section 1 first line/);
});

test('mstack-code-review SKILL.md stays within 24,000 bytes, passes check-skill.mjs, and does not reference repo-only helpers', () => {
  const text = read('SKILL.md');
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm);
  assert.ok(Buffer.byteLength(text.slice(fm[0].length), 'utf8') <= 24000);
  assert.doesNotMatch(text, /preload-eval-skill/);

  const res = spawnSync(process.execPath, [checkSkillScript, skillDir], { encoding: 'utf8' });
  assert.equal(res.status, 0, `check-skill.mjs failed:\n${res.stdout}${res.stderr}`);
});
