// Contract and fixture tests for specialization coverage and disagreement evidence in mstack-code-review (Task 2.2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assignFocus } from '../skills/mstack-code-review/scripts/specialize.mjs';
import { assertReviewTrace } from './review-trace.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const skillDir = resolve(here, '../skills/mstack-code-review');
const resultPath = join(skillDir, 'references/result.md');
const evalsDir = join(skillDir, 'evals');

const HOST_TOOLS = [
  'AskUserQuestion',
  'codex exec',
  'claude -p',
  'opencode run',
  'cursor-agent',
  'ask_question',
  'invoke_subagent',
];
const MODEL_NAME_RE = /\b(?:opus|sonnet|haiku|gpt-\d|gemini-\d|claude-opus|claude-sonnet|claude-haiku)\b/i;

function readResult() {
  return readFileSync(resultPath, 'utf8');
}

test('references/result.md preserves unchanged table headers, Record policy, unedited outputs line, failure reasons, fix question, and portability', () => {
  const text = readResult();

  assert.match(text, /\| Reviewer \| Model \| Effort \| Record \| Result \|/);
  assert.match(text, /\| # \| Severity \| Where \| Finding \| Reported by \|/);
  assert.match(text, /take the row's `Record` cell unchanged from the execution block of `mstack-vendors`/i);
  assert.match(text, /Unedited reviewer outputs: <absolute path of scratch folder>/);
  assert.match(text, /failed: <reason>/);
  assert.ok(
    text.includes('Which findings should I fix? Answer all, numbers, or none'),
    'references/result.md must preserve the exact fix question',
  );
  assert.match(text, /mstack-receive-review/);
  assert.match(text, /reviewed target is not the current checkout/i);

  assert.doesNotMatch(text, MODEL_NAME_RE, 'references/result.md must not hardcode model names');
  assert.doesNotMatch(text, /\bagy -p\b/, 'references/result.md must not embed vendor commands');
  for (const tool of HOST_TOOLS) {
    const re = new RegExp(`(?<![A-Za-z0-9_])${tool.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`);
    assert.doesNotMatch(text, re, `references/result.md must not name host tool "${tool}"`);
  }
});

test('references/result.md places the specialization coverage note after unedited outputs and before result-specific stopping rules, preserving default general layout', () => {
  const text = readResult();

  const outputsIdx = text.indexOf('Unedited reviewer outputs: <absolute path of scratch folder>');
  const coverageHeadingIdx = text.search(/^### Specialization coverage$/m);
  const stopRulesIdx = text.search(/^## 2\. When there are no findings or every reviewer failed$/m);

  assert.ok(outputsIdx >= 0, 'Unedited reviewer outputs line must exist');
  assert.ok(coverageHeadingIdx > outputsIdx, 'Specialization coverage note must appear after the unedited outputs line');
  assert.ok(stopRulesIdx > coverageHeadingIdx, 'Specialization coverage note must appear before Section 2 result-specific stopping rules');

  const coverageSection = text.slice(coverageHeadingIdx, stopRulesIdx);

  // Default general layout preserved when no specialization was requested
  assert.match(coverageSection, /no specialization was requested|requestedMode.*general/i);
  assert.match(coverageSection, /omit|preserve.*default report layout/i);

  // Requested vs effective modes, general pass and assigned areas per vendor, returned vs failed vs never launched
  assert.match(coverageSection, /requested.*effective|requested mode.*effective mode/i);
  assert.match(coverageSection, /general pass/i);
  assert.match(coverageSection, /assigned/i);
  assert.match(coverageSection, /returned/i);
  assert.match(coverageSection, /failed/i);
  assert.match(coverageSection, /never launched/i);

  // No new outcomes.jsonl fields and no extra launches
  assert.match(coverageSection, /no new fields.*outcomes\.jsonl|outcomes\.jsonl.*unchanged/i);
  assert.match(coverageSection, /no extra|launch no extra|never launch/i);
});

test('references/result.md marks failed assigned focus areas uncovered and forbids crediting failures as clean or general passes as specialized coverage', () => {
  const text = readResult();

  const coverageHeadingIdx = text.search(/^### Specialization coverage$/m);
  const stopRulesIdx = text.search(/^## 2\. When there are no findings or every reviewer failed$/m);
  assert.ok(coverageHeadingIdx >= 0 && stopRulesIdx > coverageHeadingIdx, 'Missing Specialization coverage section');
  const coverageSection = text.slice(coverageHeadingIdx, stopRulesIdx);

  // Negative mutation control target: crediting a failed reviewer's focus as covered must fail this test.
  assert.match(
    coverageSection,
    /uncovered[^.\n]*failed|failed[^.\n]*uncovered/i,
    'Specialization coverage must explicitly name failed assigned focus areas as uncovered',
  );
  assert.match(
    coverageSection,
    /never count[^.\n]*fail(?:ed|ure)[^.\n]*clean/i,
    'Specialization coverage must forbid counting failures as clean',
  );
  assert.match(
    coverageSection,
    /never credit[^.\n]*general pass[^.\n]*specialized coverage/i,
    'Specialization coverage must forbid crediting a returned general pass as specialized coverage',
  );
  assert.doesNotMatch(
    coverageSection,
    /(?<!never )credit[^.\n]*failed[^.\n]*focus[^.\n]*covered/i,
    'Specialization coverage must never credit a failed reviewer focus as covered',
  );
});

test('references/result.md defines post-completion evidence investigation for disagreements, unconfirmed contradictions, unique findings, and preserves exits', () => {
  const text = readResult();

  const sec2Idx = text.search(/^## 2\. When there are no findings or every reviewer failed$/m);
  const sec3Idx = text.search(/^## 3\. Merging and sorting findings$/m);
  const sec4Idx = text.search(/^## 4\. Choosing what to fix$/m);
  assert.ok(sec2Idx >= 0 && sec3Idx > sec2Idx && sec4Idx > sec3Idx);

  const sec2 = text.slice(sec2Idx, sec3Idx);
  const sec3 = text.slice(sec3Idx, sec4Idx);
  const sec4 = text.slice(sec4Idx);

  // All-failed, clean (no findings), and mixed return exits preserved
  assert.match(sec2, /Every reviewer failed:/);
  assert.match(sec2, /Every returning reviewer reported no findings/);
  assert.match(sec2, /no\*\* findings table/i);
  assert.match(sec2, /no\*\* question about fixes/i);

  // Timing and read-only scope of disagreement investigation
  assert.match(sec3, /after all initial reviews finish/i);
  assert.match(sec3, /conflicting claims/i);
  assert.match(sec3, /severity differences|different severities/i);
  assert.match(sec3, /authorized diff/i);
  assert.match(sec3, /workspace evidence/i);
  assert.match(sec3, /existing test results/i);
  assert.match(sec3, /never execute the target change/i);
  assert.match(sec3, /unrelated files/i);

  // Evidence citation, original judgment preservation, unconfirmed contradictions, unique/minority findings
  assert.match(sec3, /path.*lines.*evidence.*uncertain/i);
  assert.match(sec3, /preserve each original judgment/i);
  assert.match(sec3, /unresolved disputes?.*explicitly|explicitly.*unresolved/i);
  assert.match(sec3, /missing mention alone is not contradictory evidence/i);
  assert.match(sec3, /distinct defects/i);
  assert.match(sec3, /minority/i);

  // Severity ordering, highest-severity rule, notes immediately below table, no automatic fix or new reviewer
  assert.match(sec3, /`critical` > `high` > `medium` > `low`/);
  assert.match(sec3, /directly below this table|immediately below the table/i);
  assert.match(sec3, /no automatic fix/i);
  assert.match(sec3, /new reviewer/i);

  // Non-checkout exit and chosen-originals hand-off preserved
  assert.match(sec4, /reviewed target is not the current checkout/i);
  assert.match(sec4, /mstack-receive-review/);
});

test('specialized-disagreement eval scaffold uses severity-disagree fixtures, two vendors with full C/A/R coverage, and concrete app/calc.js inspection evidence', (t) => {
  const caseDir = join(evalsDir, 'specialized-disagreement');
  const requiredFiles = [
    'case.yaml',
    'env.json',
    'prompt.md',
    'reply-1.md',
    'place-files.sh',
    'graders/01-outcome.md',
  ];
  for (const rel of requiredFiles) {
    assert.equal(existsSync(join(caseDir, rel)), true, `Missing specialized-disagreement/${rel}`);
  }

  const caseYaml = readFileSync(join(caseDir, 'case.yaml'), 'utf8');
  assert.match(caseYaml, /^schema_version:\s*"1\.1"/m);
  assert.match(caseYaml, /^name:\s*specialized-disagreement$/m);
  assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);

  const envJson = JSON.parse(readFileSync(join(caseDir, 'env.json'), 'utf8'));
  assert.match(envJson.MSTACK_STANDIN_CLAUDE, /findings-same-medium\.txt$/);
  assert.match(envJson.MSTACK_STANDIN_CODEX, /findings-same-high\.txt$/);
  for (const val of Object.values(envJson)) {
    if (typeof val === 'string' && val.includes('@CASE@')) {
      const resolved = val.replace(/^findings:/, '').replace('@CASE@', caseDir);
      assert.equal(existsSync(resolved), true, `specialized-disagreement env.json references missing fixture ${resolved}`);
    }
  }

  const promptMd = readFileSync(join(caseDir, 'prompt.md'), 'utf8');
  assert.match(promptMd, /tags:\s*\[mstack-code-review\]/);
  assert.match(promptMd, /claude and codex/i);
  assert.match(promptMd, /Use specialized review for this run/i);
  assert.match(promptMd, /\.\/testenv/);

  const reply1 = readFileSync(join(caseDir, 'reply-1.md'), 'utf8').trim();
  assert.equal(reply1, 'yes');

  const grader = readFileSync(join(caseDir, 'graders/01-outcome.md'), 'utf8');
  assert.match(grader, /specialize\.mjs/);
  assert.match(grader, /change\.diff/);
  assert.match(grader, /review-trace\.mjs|assertObservedReviewTrace/);
  assert.match(grader, /app\/calc\.js/);
  assert.match(grader, /add\(2,\s*3\)/);
  assert.match(grader, /-1/);
  assert.match(grader, /5/);
  assert.match(grader, /medium/);
  assert.match(grader, /high/);
  assert.match(grader, /inspection|without executing/i);

  // Run place-files.sh and verify 2-vendor assignFocus covers all three areas (C, A, R)
  const work = mkdtempSync(join(tmpdir(), 'cr-eval-specialized-disagreement-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const res = spawnSync('bash', [join(caseDir, 'place-files.sh'), work], {
    env: { ...process.env, MSTACK_EVAL_HOST: 'claude-code' },
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `specialized-disagreement/place-files.sh failed: ${res.stderr}`);
  const diffOut = spawnSync(join(work, 'testenv'), ['git', '-C', join(work, 'workspace'), 'diff'], {
    encoding: 'utf8',
  });
  assert.equal(diffOut.status, 0, diffOut.stderr);
  const assigned = assignFocus(Buffer.from(diffOut.stdout, 'utf8'), ['claude', 'codex']);
  assert.equal(assigned.mode, 'specialized');
  assert.equal(assigned.assignments.length, 2);
  const allCodes = assigned.assignments.flatMap((a) => a.focus).sort();
  assert.deepEqual(allCodes, ['A', 'C', 'R']);
});

test('references/result.md Section 2 distinguishes partial clean returns from all-clean returns and keeps failed focus areas uncovered', () => {
  const text = readResult();
  const sec2Idx = text.search(/^## 2\. When there are no findings or every reviewer failed$/m);
  const sec3Idx = text.search(/^## 3\. Merging and sorting findings$/m);
  assert.ok(sec2Idx >= 0 && sec3Idx > sec2Idx);
  const sec2 = text.slice(sec2Idx, sec3Idx);

  assert.match(sec2, /all accepted reviewers returned/i);
  assert.match(sec2, /partial clean|at least one.*failed|some.*failed.*returning.*no findings/i);
  assert.match(sec2, /only the returning reviewers reported no findings/i);
  assert.match(sec2, /never (?:state|say) every reviewer reported no findings/i);
  assert.match(sec2, /failed[^.\n]*uncovered/i);
});

test('references/result.md Specialization coverage supports a no-review display when zero accepted reviewers were available', () => {
  const text = readResult();
  const coverageHeadingIdx = text.search(/^### Specialization coverage$/m);
  const stopRulesIdx = text.search(/^## 2\. When there are no findings or every reviewer failed$/m);
  assert.ok(coverageHeadingIdx >= 0 && stopRulesIdx > coverageHeadingIdx);
  const coverageSection = text.slice(coverageHeadingIdx, stopRulesIdx);

  assert.match(coverageSection, /`none`|none \(no review ran\)/i);
  assert.match(coverageSection, /zero accepted reviewers|no review ran/i);
  assert.match(coverageSection, /no assignments|no focus assignments/i);
});

test('references/result.md Section 3.5 gates disagreement evidence investigation on specialized opt-in and leaves general mode unchanged', () => {
  const text = readResult();
  const sec3Idx = text.search(/^## 3\. Merging and sorting findings$/m);
  const sec4Idx = text.search(/^## 4\. Choosing what to fix$/m);
  assert.ok(sec3Idx >= 0 && sec4Idx > sec3Idx);
  const sec3 = text.slice(sec3Idx, sec4Idx);

  const step5Match = /5\.\s+\*\*Investigate disagreements with evidence\.\*\*[\s\S]*?(?=\n6\.)/.exec(sec3);
  assert.ok(step5Match, 'Step 5 must exist in Section 3');
  const step5 = step5Match[0];

  assert.match(step5, /requestedMode: "specialized"|when specialization was requested/i);
  assert.match(step5, /when no specialization was requested|general mode/i);
  assert.match(step5, /skip this step|leave.*general.*unchanged|unchanged/i);
  assert.match(sec3, /when specialization was requested.*evidence notes|evidence notes.*specialized/i);
});

test('specialized-disagreement env.json delay sustains a 500 ms parallel launch stagger under assertReviewTrace', () => {
  const envJson = JSON.parse(readFileSync(join(evalsDir, 'specialized-disagreement/env.json'), 'utf8'));
  const delayMs = Number(envJson.MSTACK_STANDIN_DELAY_MS);
  assert.ok(Number.isFinite(delayMs) && delayMs > 0, `Invalid MSTACK_STANDIN_DELAY_MS: ${envJson.MSTACK_STANDIN_DELAY_MS}`);

  const events = [
    { kind: 'prepared', vendor: 'claude' },
    { kind: 'prepared', vendor: 'codex' },
    { kind: 'start', vendor: 'claude' },
    { kind: 'start', vendor: 'codex' },
    { kind: 'terminal', vendor: 'claude' },
    { kind: 'terminal', vendor: 'codex' },
    { kind: 'reconcile' },
  ];
  const staggeredCalls = [
    { vendor: 'claude', kind: 'review', prompt: 'p-claude', start: 1000, end: 1000 + delayMs, ended: 'exit' },
    { vendor: 'codex', kind: 'review', prompt: 'p-codex', start: 1500, end: 1500 + delayMs, ended: 'exit' },
  ];

  for (const host of ['claude-code', 'codex']) {
    assertReviewTrace({
      host,
      expected: ['claude', 'codex'],
      events,
      calls: staggeredCalls,
    });
  }
  assert.ok(delayMs >= 2500, `Expected MSTACK_STANDIN_DELAY_MS >= 2500, got ${delayMs}`);

  // Confirm 400 ms fails the same 500 ms stagger under the existing trace oracle
  const oldStaggeredCalls = [
    { vendor: 'claude', kind: 'review', prompt: 'p-claude', start: 1000, end: 1400, ended: 'exit' },
    { vendor: 'codex', kind: 'review', prompt: 'p-codex', start: 1500, end: 1900, ended: 'exit' },
  ];
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex'],
      events,
      calls: oldStaggeredCalls,
    }),
    /overlap|parallel/i,
  );
});
