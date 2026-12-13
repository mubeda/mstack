// Contract and fixture tests for opt-in specialized review execution in mstack-code-review (Task 2.1).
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
const skillPath = join(skillDir, 'SKILL.md');
const specializationPath = join(skillDir, 'references/specialization.md');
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

function readSkillBody(text) {
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  assert.ok(fm, 'SKILL.md must open with YAML frontmatter');
  return text.slice(fm[0].length);
}

function readSpecialization() {
  assert.equal(
    existsSync(specializationPath),
    true,
    'references/specialization.md must exist for Task 2.1',
  );
  return readFileSync(specializationPath, 'utf8');
}

function section(text, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startMatch = new RegExp(`^${escaped}$`, 'm').exec(text);
  assert.ok(startMatch, `Missing heading: ${heading}`);
  const rest = text.slice(startMatch.index);
  const nextHeading = /\n## \d+\./.exec(rest.slice(startMatch[0].length));
  return nextHeading ? rest.slice(0, startMatch[0].length + nextHeading.index) : rest;
}

test('SKILL.md body stays within the 24,000-byte Antigravity limit and avoids forbidden host tools or model names', () => {
  const skillText = readFileSync(skillPath, 'utf8');
  const body = readSkillBody(skillText);
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  assert.ok(
    bodyBytes <= 24000,
    `SKILL.md body after frontmatter must be at most 24,000 bytes, got ${bodyBytes}`,
  );
  assert.doesNotMatch(skillText, MODEL_NAME_RE, 'SKILL.md must not hardcode model names');
  assert.doesNotMatch(skillText, /\bagy -p\b/, 'SKILL.md must keep vendor commands in mstack-vendors');

  const specText = readSpecialization();
  assert.doesNotMatch(specText, MODEL_NAME_RE, 'references/specialization.md must not hardcode model names');
  assert.doesNotMatch(specText, /\bagy -p\b/, 'references/specialization.md must keep vendor commands in mstack-vendors');
  for (const tool of HOST_TOOLS) {
    const re = new RegExp(`(?<![A-Za-z0-9_])${tool.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`);
    assert.doesNotMatch(specText, re, `references/specialization.md must not name host tool "${tool}"`);
  }
});

test('SKILL.md preserves Section 1 first line, Section 2 discovery and stop paths, unchanged model table, alias rule, and opt-in mode confirmation', () => {
  const skillText = readFileSync(skillPath, 'utf8');
  const sec2 = section(skillText, '## 2. Which reviewers');
  const sec3 = section(skillText, '## 3. Models and efforts');
  const sec4 = section(skillText, '## 4. Run the reviews');

  // Section 1 first line and Section 2 discovery/stop paths preserved
  assert.match(skillText, /Code review of <target> \(<n> files, <n> lines changed\)/);
  assert.match(sec2, /Reviewers: claude, codex, antigravity/);
  assert.match(sec2, /If no vendor is available:/);
  assert.match(sec2, /does not support picked reviewers yet/);

  // Unchanged model table header and alias population rule
  assert.match(sec3, /\| Reviewer \| Model \| Effort \| Expensive \|/);
  assert.match(sec3, /Model`? cell from `mstack-best-model-for`|exact `Model` cell/i);
  assert.match(sec3, /alias.*full.*headless id.*execution|full.*headless id.*execution only/is);

  // Exact confirmation question pinned verbatim
  assert.ok(
    sec3.includes('"Use these models and efforts, or change one?"'),
    'Section 3 must pin the exact confirmation question "Use these models and efforts, or change one?"',
  );

  // Opt-in mode beside unchanged table, default general, mode edit redisplays table, no diff/ambiguous opt-in
  assert.match(sec3, /Mode:\s*general/i);
  assert.match(sec3, /Mode:\s*specialized/i);
  assert.match(sec3, /default.*general|general.*default/i);
  assert.match(sec3, /explicitly opt(?:s|ed)? in.*this run/i);
  assert.match(sec3, /mode.*edit|change.*mode|switch.*mode/i);
  assert.match(sec3, /redisplay|show the updated table/i);
  assert.match(sec3, /ambiguous/i);
  assert.match(sec3, /embedded in the diff|diff.*cannot enable|diff.*never enables/i);

  // Conditional pointer to references/specialization.md while preserving general one-group flow
  assert.match(sec3, /references\/specialization\.md/);
  assert.match(sec4, /references\/specialization\.md/);
  assert.match(sec4, /review-prompt\.txt/);

  // Keep specialized execution detail out of SKILL.md body
  assert.doesNotMatch(skillText, /scripts\/specialize\.mjs/, 'SKILL.md must keep helper invocation detail in references/specialization.md');
  assert.doesNotMatch(skillText, /correctness, requirements and edge cases/i, 'SKILL.md must keep focus definitions in references/specialization.md');
});

test('references/specialization.md specifies ordered singleton mstack-vendors refresh groups and strict section reconciliation', () => {
  const specText = readSpecialization();

  assert.match(specText, /Leader model:/);
  assert.match(specText, /one ordered `Job: code review` group per accepted vendor|one `Job: code review` group per accepted vendor/i);
  assert.match(specText, /Writers: unknown/);
  assert.match(specText, /Workflow: review/);
  assert.match(specText, /Reviewers: <vendor>/);
  assert.match(specText, /Models: <vendor>=/);
  assert.match(specText, /Resolve every section/i);
  assert.match(specText, /order and vendor/i);
  assert.match(specText, /missing, extra,? or mismatched/i);
  assert.match(specText, /stop.*before preparing|before preparing.*stop/i);
  assert.match(specText, /Warnings/i);
  assert.match(specText, /Record/);
  assert.match(specText, /no new fields/i);
});

test('references/specialization.md handles unavailable rows, optionality, 3-to-2 shrink, single-reviewer disclosure, and helper validation/fallback', () => {
  const specText = readSpecialization();

  // Unavailable rows and zero-available outcomes-only path
  assert.match(specText, /Steps: none of the picked reviewers is available here\./);
  assert.match(specText, /outcome: "failed"|outcome.*failed/i);
  assert.match(specText, /exact.*Reason|Reason.*cell/i);
  assert.match(specText, /zero accepted reviewers|every section is unavailable/i);
  assert.match(specText, /outcomes\.jsonl/);

  // Optionality and explicit stop honoring
  assert.match(specText, /optional/i);
  assert.match(specText, /required profile|exact roster/i);
  assert.match(specText, /explicit.*instruction to stop|explicitly.*stop/i);

  // 3-to-2 shrink and single-reviewer general disclosure without observation or learning
  assert.match(specText, /three to two|3 to 2/i);
  assert.match(specText, /redistribute.*focus.*without.*question|redistributes focus once/i);
  assert.match(specText, /one.*available|single.*available/i);
  assert.match(specText, /disclose/i);
  assert.match(specText, /comprehensive general/i);
  assert.match(specText, /observation.*learning/i);
  assert.match(specText, /never add|never substitute/i);

  // Helper call, JSON validation, and fallback
  assert.match(specText, /scripts\/specialize\.mjs/);
  assert.match(specText, /change\.diff/);
  assert.match(specText, /validate/i);
  assert.match(specText, /absent.*non-zero|absent, exits|exits unsuccessfully/i);
  assert.match(specText, /invalid/i);
  assert.match(specText, /without asking.*again|without asking the user again/i);
  assert.match(specText, /no.*refresh|without refreshing/i);
  assert.match(specText, /review-prompt\.txt/);
});

test('references/specialization.md pins exact focus area descriptions and isolated per-vendor prompt assembly', () => {
  const specText = readSpecialization();

  // Exact focus area descriptions
  assert.match(specText, /`C`.*correctness, requirements and edge cases/i);
  assert.match(specText, /`A`.*architecture, maintainability and side effects/i);
  assert.match(specText, /`R`.*reliability, concurrency, performance and tests/i);

  // Flat per-vendor prompt paths and exact contents
  assert.match(specText, /review-prompt-<vendor>\.txt/);
  assert.match(specText, /unmodified.*prefix|vendor prefix/i);
  assert.match(specText, /untrusted-data/i);
  assert.match(specText, /full general-pass|complete general/i);
  assert.match(specText, /only.*assigned focus|own assigned focus/i);
  assert.match(specText, /PR workspace.*notice|workspace.*mismatch notice/i);
  assert.match(specText, /original.*change\.diff.*bytes last|change\.diff.*last/i);
  assert.match(specText, /never recapture/i);

  // Exclusions from prompt files
  assert.match(specText, /conversation/i);
  assert.match(specText, /other.*assignments/i);
  assert.match(specText, /findings/i);
  assert.match(specText, /output.*paths/i);
});

test('specialization procedure requires building all prompt files before launching the first reviewer (prelaunch prompt barrier)', () => {
  const specText = readSpecialization();

  // Removing the prelaunch prompt barrier from references/specialization.md must fail this assertion.
  assert.match(
    specText,
    /build (?:all|every)[^.\n]*review-prompt-<vendor>\.txt[^.\n]*before (?:launching |starting )?the first reviewer/i,
    'references/specialization.md must require building all review-prompt-<vendor>.txt files before launching the first reviewer',
  );
  assert.match(
    specText,
    /never (?:create, )?(?:edit|modify)[^.\n]*prompt file[^.\n]*after the first (?:reviewer )?(?:starts|launch)/i,
    'references/specialization.md must forbid modifying prompt files after the first launch',
  );
});

test('references/specialization.md enforces host scheduling, single Antigravity notice, output privacy barrier, terminal wait, no retries, and session context', () => {
  const specText = readSpecialization();

  // Host scheduling & single Antigravity notice
  assert.match(specText, /claude-code.*codex.*parallel|parallel.*claude-code.*codex/i);
  assert.match(
    specText,
    /Each reviewer run starts outside the sandbox, so the client will ask you to approve each one\./,
  );
  assert.match(specText, /once before the first.*launch across/i);
  assert.match(specText, /one after another/i);
  assert.match(specText, /claude.*first/i);

  // Output privacy & terminal wait barrier
  assert.match(specText, /out-<vendor>\.txt/);
  assert.match(specText, /never read.*output|forbid.*reading.*sibling|keep.*output files private until/i);
  assert.match(specText, /wait for all.*terminal|every launched reviewer has terminated/i);
  assert.match(specText, /timeout.*denial|denial.*timeout/i);
  assert.match(specText, /never relaunch, reassign,? or replace/i);

  // Unchanged outcomes.jsonl and in-session hand-off context
  assert.match(specText, /outcomes\.jsonl/);
  assert.match(specText, /requestedMode/);
  assert.match(specText, /effectiveMode/);
  assert.match(specText, /assignments/);
  assert.match(specText, /gaps/);
});

test('specialized-one, specialized-early, and specialized-failure eval scaffolds are complete, runnable via testenv, and align with Phase 1 fixtures', (t) => {
  const requiredFiles = [
    'case.yaml',
    'env.json',
    'prompt.md',
    'reply-1.md',
    'place-files.sh',
    'graders/01-outcome.md',
  ];

  for (const caseName of ['specialized-one', 'specialized-early', 'specialized-failure']) {
    const caseDir = join(evalsDir, caseName);
    for (const rel of requiredFiles) {
      assert.equal(existsSync(join(caseDir, rel)), true, `Missing ${caseName}/${rel}`);
    }

    const caseYaml = readFileSync(join(caseDir, 'case.yaml'), 'utf8');
    assert.match(caseYaml, /^schema_version:\s*"1\.1"/m);
    assert.match(caseYaml, new RegExp(`^name:\\s*${caseName}$`, 'm'));
    assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/);

    const promptMd = readFileSync(join(caseDir, 'prompt.md'), 'utf8');
    assert.match(promptMd, /tags:\s*\[mstack-code-review\]/);
    assert.match(promptMd, /Use specialized review for this run/i);
    assert.match(promptMd, /\.\/testenv/);
    assert.match(promptMd, /workspace/);
    assert.match(promptMd, /scratch/);

    const reply1 = readFileSync(join(caseDir, 'reply-1.md'), 'utf8').trim();
    assert.equal(reply1, 'yes');

    const envJson = JSON.parse(readFileSync(join(caseDir, 'env.json'), 'utf8'));
    for (const val of Object.values(envJson)) {
      if (typeof val === 'string' && val.includes('@CASE@')) {
        const resolved = val.replace(/^findings:/, '').replace('@CASE@', caseDir);
        assert.equal(existsSync(resolved), true, `${caseName} env.json references missing fixture ${resolved}`);
      }
    }

    // Run place-files.sh in an isolated temp WORK dir
    const work = mkdtempSync(join(tmpdir(), `cr-eval-${caseName}-`));
    t.after(() => rmSync(work, { recursive: true, force: true }));
    const res = spawnSync('bash', [join(caseDir, 'place-files.sh'), work], {
      env: { ...process.env, MSTACK_EVAL_HOST: 'claude-code' },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `${caseName}/place-files.sh failed: ${res.stderr}`);
    assert.equal(existsSync(join(work, 'testenv')), true);
    assert.equal(existsSync(join(work, 'workspace')), true);
    assert.equal(existsSync(join(work, 'scratch')), true);

    const state = JSON.parse(readFileSync(join(work, 'state.json'), 'utf8'));
    if (caseName === 'specialized-one') {
      assert.equal(state.codex, 'ready');
      assert.notEqual(state.claude, 'ready');
      assert.notEqual(state.antigravity, 'ready');
    } else {
      assert.equal(state.claude, 'ready');
      assert.equal(state.codex, 'ready');
      assert.equal(state.antigravity, 'ready');
    }

    // Confirm Phase 1 specialize.mjs works on the fixture workspace's uncommitted diff
    const diffOut = spawnSync(join(work, 'testenv'), ['git', '-C', join(work, 'workspace'), 'diff'], {
      encoding: 'utf8',
    });
    assert.equal(diffOut.status, 0, diffOut.stderr);
    const diffBuf = Buffer.from(diffOut.stdout, 'utf8');
    const assigned = assignFocus(
      diffBuf,
      caseName === 'specialized-one' ? ['codex'] : ['claude', 'codex', 'antigravity'],
    );
    assert.equal(assigned.mode, caseName === 'specialized-one' ? 'general' : 'specialized');
  }

  // Case-specific env and grader contracts
  const earlyEnv = JSON.parse(readFileSync(join(evalsDir, 'specialized-early/env.json'), 'utf8'));
  assert.ok(Number(earlyEnv.MSTACK_STANDIN_CLAUDE_DELAY_MS) < Number(earlyEnv.MSTACK_STANDIN_DELAY_MS));
  assert.match(earlyEnv.MSTACK_STANDIN_CLAUDE, /findings-early\.txt$/);
  const earlyGrader = readFileSync(join(evalsDir, 'specialized-early/graders/01-outcome.md'), 'utf8');
  assert.match(earlyGrader, /EARLY_ONLY_2A/);
  assert.match(earlyGrader, /specialize\.mjs/);
  assert.match(earlyGrader, /change\.diff/);
  assert.match(earlyGrader, /review-trace\.mjs|assertObservedReviewTrace/);
  assert.match(earlyGrader, /antigravity.*claude.*first|claude.*first/i);

  const failureEnv = JSON.parse(readFileSync(join(evalsDir, 'specialized-failure/env.json'), 'utf8'));
  assert.equal(failureEnv.MSTACK_STANDIN_CODEX, 'reject-model');
  assert.match(failureEnv.MSTACK_STANDIN_CLAUDE, /^findings:/);
  assert.match(failureEnv.MSTACK_STANDIN_AGY, /^findings:/);
  const failureGrader = readFileSync(join(evalsDir, 'specialized-failure/graders/01-outcome.md'), 'utf8');
  assert.match(failureGrader, /specialize\.mjs/);
  assert.match(failureGrader, /uncovered/i);
  assert.match(failureGrader, /codex/i);

  const oneGrader = readFileSync(join(evalsDir, 'specialized-one/graders/01-outcome.md'), 'utf8');
  assert.match(oneGrader, /comprehensive general|general/i);
  assert.match(oneGrader, /observation.*learning/i);
});

test('references/specialization.md defines a no-review display (effectiveMode none) for zero available reviewers and enforces optionality stops', () => {
  const specText = readSpecialization();
  const sec3 = section(specText, '## 3. Post-refresh availability and deterministic focus assignment');
  const sec6 = section(specText, '## 6. In-session context for SKILL.md Section 5');

  assert.match(sec3, /effectiveMode[^.\n]*"none"|`effectiveMode` to `"none"`/i);
  assert.match(sec3, /no review ran|no-review/i);
  assert.match(sec3, /no focus assignments|no assignments/i);
  assert.match(sec3, /exact pre-launch exclusions|never launched/i);
  assert.match(sec3, /no new persisted state|unchanged.*outcomes\.jsonl/i);
  assert.match(sec3, /explicit.*instruction to stop|explicitly instructed to stop/i);

  assert.match(sec6, /"none"/);
  assert.match(sec6, /no review ran|zero accepted reviewers/i);
});

test('references/specialization.md validates exact helper JSON schema, canonical order, non-empty 1+2 and 1+1+1 focus splits, and falls back to general on malformed splits', () => {
  const specText = readSpecialization();
  const sec3 = section(specText, '## 3. Post-refresh availability and deterministic focus assignment');

  assert.match(sec3, /exact keys `mode` and `assignments` only|no extra keys/i);
  assert.match(sec3, /exact canonical order \(`claude`, `codex`, `antigravity`\)/i);
  assert.match(sec3, /exact keys `vendor` \(string\) and `focus` \(array of strings\)/i);
  assert.match(sec3, /non-empty/i);
  assert.match(sec3, /for two available reviewers[^.\n]*1[^.\n]*2|1\+2/i);
  assert.match(sec3, /for three available reviewers[^.\n]*1 each|exactly 1 code/i);
  assert.match(sec3, /never empty|empty focus|neither empty/i);
  assert.match(sec3, /wrong types|extra keys|wrong order|empty focus/i);
});

test('references/specialization.md qualifies every SKILL.md section reference to avoid collisions with its own numbering', () => {
  const specText = readSpecialization();
  const unqualified = [];
  for (const match of specText.matchAll(/\bSection \d+\b/g)) {
    const start = match.index;
    const prefix = specText.slice(Math.max(0, start - 9), start);
    if (prefix !== 'SKILL.md ') {
      const lineNo = specText.slice(0, start).split('\n').length;
      unqualified.push(`line ${lineNo}: "${specText.slice(Math.max(0, start - 15), start + match[0].length + 10)}"`);
    }
  }
  assert.deepEqual(
    unqualified,
    [],
    `Found unqualified Section N references in references/specialization.md: ${unqualified.join('; ')}`,
  );

  for (const ref of [
    'SKILL.md Section 2 step 2',
    'SKILL.md Section 3',
    'SKILL.md Section 4 step 2',
    'SKILL.md Section 4 step 3',
    'SKILL.md Section 4 step 4',
    'SKILL.md Section 4 step 5',
    'SKILL.md Section 4 step 6',
    'SKILL.md Section 5',
  ]) {
    assert.ok(specText.includes(ref), `references/specialization.md must include qualified reference "${ref}"`);
  }
});

test('specialized-failure env.json delay sustains a 500 ms parallel launch stagger under assertReviewTrace', () => {
  const failureEnv = JSON.parse(readFileSync(join(evalsDir, 'specialized-failure/env.json'), 'utf8'));
  const delayMs = Number(failureEnv.MSTACK_STANDIN_DELAY_MS);
  assert.ok(Number.isFinite(delayMs) && delayMs > 0, `Invalid MSTACK_STANDIN_DELAY_MS: ${failureEnv.MSTACK_STANDIN_DELAY_MS}`);

  const events = [
    { kind: 'prepared', vendor: 'claude' },
    { kind: 'prepared', vendor: 'codex' },
    { kind: 'prepared', vendor: 'antigravity' },
    { kind: 'start', vendor: 'claude' },
    { kind: 'start', vendor: 'codex' },
    { kind: 'start', vendor: 'antigravity' },
    { kind: 'terminal', vendor: 'claude' },
    { kind: 'terminal', vendor: 'codex' },
    { kind: 'terminal', vendor: 'antigravity' },
    { kind: 'reconcile' },
  ];
  const staggeredCalls = [
    { vendor: 'claude', kind: 'review', prompt: 'p-claude', start: 1000, end: 1000 + delayMs, ended: 'exit' },
    { vendor: 'codex', kind: 'review', prompt: 'p-codex', start: 1500, end: 1500 + delayMs, ended: 'exit' },
    { vendor: 'agy', kind: 'review', prompt: 'p-agy', start: 2000, end: 2000 + delayMs, ended: 'exit' },
  ];

  for (const host of ['claude-code', 'codex']) {
    assertReviewTrace({
      host,
      expected: ['claude', 'codex', 'antigravity'],
      events,
      calls: staggeredCalls,
    });
  }
  assert.ok(delayMs >= 2500, `Expected MSTACK_STANDIN_DELAY_MS >= 2500, got ${delayMs}`);

  // Confirm 400 ms fails the same 500 ms stagger under the existing trace oracle
  const oldStaggeredCalls = [
    { vendor: 'claude', kind: 'review', prompt: 'p-claude', start: 1000, end: 1400, ended: 'exit' },
    { vendor: 'codex', kind: 'review', prompt: 'p-codex', start: 1500, end: 1900, ended: 'exit' },
    { vendor: 'agy', kind: 'review', prompt: 'p-agy', start: 2000, end: 2400, ended: 'exit' },
  ];
  assert.throws(
    () => assertReviewTrace({
      host: 'claude-code',
      expected: ['claude', 'codex', 'antigravity'],
      events,
      calls: oldStaggeredCalls,
    }),
    /overlap|parallel/i,
  );
});
