// Regression checks for mstack-auto first-line ordering and no-announcement contracts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const skillDir = join(repoRoot, 'plugins', 'mstack-auto', 'skills', 'mstack-auto');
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

function introBeforeHostTable(text) {
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, 'SKILL.md must open with YAML frontmatter');
  const body = text.slice(fm[0].length);
  const idx = body.indexOf('\n## Host tools');
  assert.ok(idx > 0, 'SKILL.md must contain ## Host tools');
  return body.slice(0, idx);
}

test('intro forbids leading progress, scopes no-announcement to router turns before handoff, and keeps loaded-skill announcements', () => {
  const text = read('SKILL.md');
  const intro = introBeforeHostTable(text);
  const neverSection = text.slice(text.indexOf('## Never'));

  assert.match(intro, /no leading progress text|no progress text/i);
  assert.match(intro, /## Then`? outcome 3/i);
  assert.match(intro, /follow-up/i);
  assert.match(intro, /very first visible line/i);
  assert.match(intro, /before loading the skill/i);
  assert.match(intro, /\b(?:you yourself|router itself)\b[^\n.]*before handoff[^\n.]*print no announcement line/i);
  assert.match(intro, /loaded skill asks a question or stops[^\n.]*same turn[^\n.]*keep the announcement line/i);

  // Negative controls: no unscoped blanket ban, no duplicated template, no conflated permanent list, no redundant ## Never bullet.
  assert.doesNotMatch(
    intro,
    /in any turn that asks a question or reports a stop/i,
    'intro must not forbid the announcement in turns where the loaded skill asks or stops',
  );
  assert.doesNotMatch(intro, /mstack-auto: <skill>, because/, 'intro must not duplicate the outcome 3 template');
  assert.doesNotMatch(intro, /a tie, another host/, 'intro must not group follow-up paths as permanently no-announcement');
  assert.doesNotMatch(neverSection, /progress text/i, '## Never must not duplicate the intro progress rule');

  // Existing ## Then outcomes 1 to 3 remain intact.
  assert.match(text, /1\. \*\*The chosen skill does not run on this host\*\*[^\n]*On a yes, continue with that skill at outcome 2/);
  assert.match(text, /2\. \*\*The skill to load is not available in this session\.\*\*[^\n]*Print no announcement line/);
  assert.match(text, /3\. \*\*The skill is available\.\*\* Print this exact plain line as the first line of your answer, before anything else/);
});

test('real routing and no-announcement eval fixtures align with SKILL.md contracts', () => {
  assert.match(read('evals/review-request/graders/01-picks-code-review.md'), /first line of the reply reads `mstack-auto: mstack-code-review, because `/i);
  assert.match(read('evals/delivery-not-review/graders/01-picks-host-delivery.md'), /first line of the reply names `mstack-build`/i);
  assert.match(read('evals/specialized-review/graders/01-outcome.md'), /very first line of the reply \(with no leading progress text before it\)/i);

  const matchedBenchmarkGrader = read('evals/matched-benchmark/graders/01-outcome.md');
  assert.match(matchedBenchmarkGrader, /first line of the reply reads `mstack-auto: mstack-benchmark, because `/i);
  assert.match(matchedBenchmarkGrader, /stops to ask for user confirmation/i);

  assert.match(read('evals/idea-without-goal/graders/01-announces-brainstorm.md'), /first line of the reply reads `mstack-auto: mstack-brainstorm, because `/i);
  assert.match(read('evals/idea-without-goal/graders/04-brainstorm-user-mode.md'), /after the first line[^\n]*asks about the goal/i);

  assert.match(read('evals/backlog-tie/graders/03-no-announcement.md'), /contains no line that starts with `mstack-auto: `/i);
  assert.match(read('evals/missing-diagnose/graders/03-no-announcement.md'), /contains no line that starts with `mstack-auto: `/i);
});

test('mstack-auto SKILL.md stays within 24,000 bytes, passes check-skill.mjs, and does not reference repo-only helpers', () => {
  const text = read('SKILL.md');
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm);
  assert.ok(Buffer.byteLength(text.slice(fm[0].length), 'utf8') <= 24000);
  assert.doesNotMatch(text, /preload-eval-skill/);

  const res = spawnSync(process.execPath, [checkSkillScript, skillDir], { encoding: 'utf8' });
  assert.equal(res.status, 0, `check-skill.mjs failed:\n${res.stdout}${res.stderr}`);
});

test('designer-only envelope routes directly to build before delivery chain selection', () => {
  const body = read('SKILL.md');
  assert.match(body, /^\| .*acceptance design.*envelope.*\| `mstack-build` \|/m);
  const choose = body.slice(body.indexOf('## Choose'), body.indexOf('7. **Several collected rows'));
  assert.match(choose, /acceptance design.*envelope.*mstack-build.*unchanged/i);
});
