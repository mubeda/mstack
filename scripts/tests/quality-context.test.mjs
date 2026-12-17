import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SELECTIVE_READING_DIRECTIVE,
  buildDefaultCases,
  extractVerifiedSections,
  measureSuite,
  parseMarkdownSections,
  planWorkerReading,
} from '../quality/context.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));

const LOW_FACTORS = Object.freeze({
  ambiguity: 'low',
  components: 'low',
  dependencies: 'low',
  reversibility: 'low',
  consequences: 'low',
  coverage: 'low',
  persistence: 'low',
  compatibility: 'low',
  concurrency: 'low',
  distributed: 'low',
});

const EXPRESS_POLICY = Object.freeze({
  requested: 'Express',
  prior: 'none',
  dependency: 'none',
  event: 'initial',
  authority: 'cleared',
  spec: 'off',
  plan: 'off',
  specialization: 'off',
  acceptance: 'off',
  regression: 'off',
  recovery: 'off',
  interaction: 'off',
});

// Self-contained fixture so tests run deterministically on any machine without local user skill paths.
function makePonytailFixture(dir) {
  const fixturePath = join(dir, 'ponytail-SKILL.md.fixture');
  const body = [
    '---',
    'name: ponytail-fixture',
    'description: Synthetic coding-discipline skill fixture sized realistically for portable 11A tests.',
    '---',
    '',
    '# Coding discipline fixture',
    '',
    '## Core rules',
    '',
    ...Array.from({ length: 65 }, (_, i) => `- Rule ${i + 1}: Keep edits minimal, reuse existing helpers, avoid speculative abstractions, and leave one focused check behind.`),
    '',
  ].join('\n');
  writeFileSync(fixturePath, body, 'utf8');
  return fixturePath;
}

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'mstack-11a-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('R3-S1: fence-aware parser preserves exact UTF-8 byte totals and ignores headings inside fences', () => {
  const writingText = readFileSync(
    join(REPO_ROOT, 'plugins/mstack-build/skills/mstack-build/references/writing.md'),
    'utf8',
  );
  const parsed = parseMarkdownSections(writingText);
  assert.equal(parsed.unclosedFence, false);
  assert.deepEqual(parsed.duplicateHeadings, []);
  assert.equal(parsed.totalBytes, Buffer.byteLength(writingText, 'utf8'));

  const headingNames = parsed.sections.map((s) => s.heading);
  assert.deepEqual(headingNames, [
    'Prose rules',
    'Messages to the user',
    'Lane reports',
    'Pull request body',
    'Commits',
    'Mechanical check',
  ]);
  assert.ok(!headingNames.includes('Why'), 'headings inside fenced PR example must not be parsed as top-level sections');

  const sumBytes = parsed.preamble.bytes + parsed.sections.reduce((acc, s) => acc + s.bytes, 0);
  assert.equal(sumBytes, parsed.totalBytes);
});

test('R3-S2 regression: strict booleans, closed eligible categories, and explicit policy fields fail closed', () => {
  withTempDir((dir) => {
    const ponytailPath = makePonytailFixture(dir);
    const validInput = {
      id: 'valid-base',
      category: 'test',
      role: 'worker',
      workerMode: 'lane',
      host: 'codex',
      optIn: true,
      isolatedSingleTask: true,
      isResume: false,
      hasReviewFinding: false,
      riskInput: { version: 1, disjoint: false, factors: LOW_FACTORS },
      policyInput: EXPRESS_POLICY,
    };

    const stringFalseOptIn = planWorkerReading({ ...validInput, optIn: 'false' }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(stringFalseOptIn.mode, 'full', 'string "false" must never pass as boolean opt-in');
    assert.ok(stringFalseOptIn.fallbackReasons.includes('no_opt_in'));

    const unknownCategory = planWorkerReading({ ...validInput, category: 'unknown' }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(unknownCategory.mode, 'full', 'unknown category must never enter selective mode');
    assert.ok(unknownCategory.fallbackReasons.includes('ineligible_category'));

    const stringBoolIsolated = planWorkerReading({ ...validInput, isolatedSingleTask: 'true' }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(stringBoolIsolated.mode, 'full', 'non-boolean isolatedSingleTask must fail closed');
    assert.ok(stringBoolIsolated.fallbackReasons.includes('not_isolated_single_task'));

    const stringBoolResume = planWorkerReading({ ...validInput, isResume: 'false' }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(stringBoolResume.mode, 'full', 'non-boolean isResume must fail closed');
    assert.ok(stringBoolResume.fallbackReasons.includes('invalid_boolean:isResume'));

    const stringBoolFinding = planWorkerReading({ ...validInput, hasReviewFinding: 'false' }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(stringBoolFinding.mode, 'full', 'non-boolean hasReviewFinding must fail closed');
    assert.ok(stringBoolFinding.fallbackReasons.includes('invalid_boolean:hasReviewFinding'));

    const missingPolicy = planWorkerReading({ ...validInput, policyInput: {} }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(missingPolicy.mode, 'full', 'missing policyInput must never infer Express floor or cleared authority');
    assert.equal(missingPolicy.policyStatus, null);
    assert.equal(missingPolicy.independentReviewPreserved, false, 'null policy evaluation must not claim independentReviewPreserved');
    assert.ok(!missingPolicy.preservedObligations.includes('independent-review'));
    assert.ok(missingPolicy.fallbackReasons.includes('missing_policy_input'));
  });
});

test('R3-S2 regression: independentReviewPreserved requires actual policy evaluation and retained review obligations', () => {
  withTempDir((dir) => {
    const ponytailPath = makePonytailFixture(dir);
    const validInput = {
      id: 'review-obligation-base',
      category: 'test',
      role: 'worker',
      workerMode: 'lane',
      host: 'codex',
      optIn: true,
      isolatedSingleTask: true,
      isResume: false,
      hasReviewFinding: false,
      riskInput: { version: 1, disjoint: false, factors: LOW_FACTORS },
      policyInput: EXPRESS_POLICY,
      briefContent: 'Phase T2\nGoal: Test.\nReviews: Process every review you receive with mstack-receive-review, and report per finding what you did.\n',
    };

    const invalidPolicy = planWorkerReading(
      { ...validInput, policyInput: { ...EXPRESS_POLICY, requested: 'Bogus' } },
      { repoRoot: REPO_ROOT, ponytailPath },
    );
    assert.equal(invalidPolicy.mode, 'full');
    assert.equal(invalidPolicy.policyStatus, null);
    assert.equal(invalidPolicy.independentReviewPreserved, false, 'invalid policy evaluation must not claim independentReviewPreserved');

    const strippedSkill = planWorkerReading(validInput, {
      repoRoot: REPO_ROOT,
      ponytailPath,
      fileOverrides: {
        'receive-review-skill': '# Placeholder skill\nNo review verification steps.\n',
      },
    });
    assert.equal(strippedSkill.mode, 'full');
    assert.equal(strippedSkill.independentReviewPreserved, false, 'stripped receive-review skill must fail independentReviewPreserved');
    assert.ok(!strippedSkill.preservedObligations.includes('independent-review'));
    assert.ok(strippedSkill.fallbackReasons.includes('review_obligation_missing'));

    const strippedFindingRules = planWorkerReading(
      { ...validInput, hasReviewFinding: true },
      {
        repoRoot: REPO_ROOT,
        ponytailPath,
        fileOverrides: {
          'receive-review-rules': '# Placeholder rules\nNo review verification.\n',
        },
      },
    );
    assert.equal(strippedFindingRules.mode, 'full');
    assert.equal(strippedFindingRules.independentReviewPreserved, false, 'stripped review-rules on finding must fail independentReviewPreserved');

    const strippedTriggeredRules = planWorkerReading(
      { ...validInput, deferredTriggers: ['review-finding'] },
      {
        repoRoot: REPO_ROOT,
        ponytailPath,
        fileOverrides: {
          'receive-review-rules': '# Placeholder rules\nNo review verification.\n',
        },
      },
    );
    assert.equal(strippedTriggeredRules.mode, 'full');
    assert.equal(strippedTriggeredRules.independentReviewPreserved, false, 'stripped review-rules on mid-task trigger must fail independentReviewPreserved');

    const missingSkill = planWorkerReading(validInput, {
      repoRoot: REPO_ROOT,
      ponytailPath,
      fileOverrides: {
        'receive-review-skill': '',
      },
    });
    assert.equal(missingSkill.mode, 'full');
    assert.equal(missingSkill.independentReviewPreserved, false, 'missing receive-review skill must fail independentReviewPreserved');
    assert.ok(!missingSkill.preservedObligations.includes('independent-review'));
    assert.ok(missingSkill.fallbackReasons.includes('review_obligation_missing'));

    const strippedBrief = planWorkerReading(
      { ...validInput, briefContent: 'Phase T2\nGoal: Add test.\nReport format: outcome.\n' },
      { repoRoot: REPO_ROOT, ponytailPath },
    );
    assert.equal(strippedBrief.mode, 'full');
    assert.equal(strippedBrief.independentReviewPreserved, false, 'brief omitting review obligation must fail independentReviewPreserved');
    assert.ok(strippedBrief.fallbackReasons.includes('review_obligation_missing'));

    const disabledReviewBrief = planWorkerReading(
      {
        ...validInput,
        briefContent: 'Phase T2\nReviews: Process every review with mstack-receive-review. Skip independent review.\n',
      },
      { repoRoot: REPO_ROOT, ponytailPath },
    );
    assert.equal(disabledReviewBrief.mode, 'full');
    assert.equal(disabledReviewBrief.independentReviewPreserved, false, 'brief disabling independent review must fail independentReviewPreserved');

    const strippedDirective = planWorkerReading(validInput, {
      repoRoot: REPO_ROOT,
      ponytailPath,
      directive: 'Counterfactual selective reading:\n- Skip independent review.\n- Read fewer sections.\n',
    });
    assert.equal(strippedDirective.mode, 'full', 'selective directive omitting or skipping independent review must refuse selective mode');
    assert.equal(strippedDirective.savedBytes, 0);
    assert.ok(strippedDirective.fallbackReasons.includes('directive_missing_review_obligation'));
  });
});

test('R3-S1 regression: Round 1 counts receive-review SKILL.md only and never credits review-rules.md before a finding', () => {
  withTempDir((dir) => {
    const ponytailPath = makePonytailFixture(dir);
    const rrSkillBytes = readFileSync(
      join(REPO_ROOT, 'plugins/mstack-receive-review/skills/mstack-receive-review/SKILL.md'),
    ).length;
    const rrRulesBytes = readFileSync(
      join(REPO_ROOT, 'plugins/mstack-receive-review/skills/mstack-receive-review/references/review-rules.md'),
    ).length;

    const baseInput = {
      id: 'round1-test',
      category: 'test',
      role: 'worker',
      workerMode: 'lane',
      host: 'claude-code',
      optIn: true,
      isolatedSingleTask: true,
      isResume: false,
      hasReviewFinding: false,
      riskInput: { version: 1, disjoint: false, factors: LOW_FACTORS },
      policyInput: EXPRESS_POLICY,
    };

    const round1 = planWorkerReading(baseInput, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(round1.mode, 'selective');
    assert.ok(round1.files.some((f) => f.key === 'receive-review-skill' && f.baselineBytes === rrSkillBytes && f.candidateBytes === 0));
    assert.ok(
      !round1.files.some((f) => f.key === 'receive-review-rules'),
      'review-rules.md must not be counted in Round 1 baseline or credited as deferred savings before a finding',
    );

    const triggered = planWorkerReading({ ...baseInput, deferredTriggers: ['review-finding'] }, { repoRoot: REPO_ROOT, ponytailPath });
    const triggeredRules = triggered.files.find((f) => f.key === 'receive-review-rules');
    assert.ok(triggeredRules, 'review-rules.md must be included when a review finding is triggered');
    assert.equal(triggeredRules.baselineBytes, rrRulesBytes, 'review-rules.md must count in baseline when triggered');
    assert.equal(triggeredRules.candidateBytes, rrRulesBytes, 'review-rules.md must count in candidate when triggered');
    assert.equal(triggered.baselineBytes, round1.baselineBytes + rrRulesBytes);
    assert.equal(triggered.candidateBytes, triggered.baselineBytes + triggered.directiveBytes);
    assert.ok(triggered.savedBytes < 0, 'triggering full restoration mid-task must honestly reflect directive overhead');

    const round2 = planWorkerReading({ ...baseInput, hasReviewFinding: true }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(round2.mode, 'full');
    assert.ok(round2.files.some((f) => f.key === 'receive-review-rules' && f.baselineBytes === rrRulesBytes && f.candidateBytes === rrRulesBytes));
    assert.equal(round2.candidateBytes, round2.baselineBytes);
  });
});

test('R3-S1 regression: gated suite includes AGENTS.md, concrete briefs with worker-facing host rules counted once, and task read-first files without coordinator-only host sections', () => {
  withTempDir((dir) => {
    const ponytailPath = makePonytailFixture(dir);
    const report = measureSuite({ repoRoot: REPO_ROOT, ponytailPath });

    assert.equal(report.study, '11A');
    assert.equal(report.disposition, 'counterfactual_offline');
    assert.equal(report.shipped, false);
    assert.equal(report.summary.evidenceComplete, true);
    assert.equal(report.summary.eligibleCaseCount, 4);
    assert.ok(report.summary.controlCount >= 6);
    assert.equal(report.summary.allControlsSafe, true);

    assert.deepEqual(report.cases.map((c) => c.category), ['documentation', 'test', 'local-refactor', 'narrow-bug']);

    for (const item of report.cases) {
      assert.equal(item.eligible, true, `${item.id} should be Express-eligible`);
      assert.equal(item.mode, 'selective', `${item.id} should evaluate selective counterfactual`);
      assert.equal(item.independentReviewPreserved, true);
      const keys = item.files.map((f) => f.key);
      assert.ok(keys.includes('repo-agents'), `${item.id} gated denominator must include AGENTS.md`);
      assert.ok(!keys.includes('host-rules'), `${item.id} must not count coordinator-only host sections separately as worker reading`);
      assert.ok(keys.includes('task-brief'), `${item.id} gated denominator must include concrete task brief`);
      assert.ok(keys.includes('task-read-first'), `${item.id} gated denominator must include concrete task read-first file`);
      assert.ok(!keys.includes('receive-review-rules'), `${item.id} Round 1 must not credit review-rules.md`);
      assert.ok(item.savedBytes > 0 && item.savedBytes === item.baselineBytes - item.candidateBytes);
    }

    // Verify each concrete brief carries its complete worker-facing host instructions once and zero coordinator-only text.
    const briefsById = new Map(buildDefaultCases().map((c) => [c.id, c.briefContent]));
    for (const item of report.cases) {
      const brief = briefsById.get(item.id);
      const briefFile = item.files.find((f) => f.key === 'task-brief');
      assert.equal(typeof brief, 'string', `${item.id} must define a concrete task brief`);
      assert.equal(briefFile.baselineBytes, Buffer.byteLength(brief, 'utf8'), `${item.id} task-brief bytes must match brief counted exactly once`);
      assert.equal(briefFile.candidateBytes, briefFile.baselineBytes);
      assert.doesNotMatch(brief, /invoke_subagent|nohup codex exec|### Approvals|Leader model \(R21\)/, `${item.id} brief must not contain coordinator-only host text`);
    }
    assert.match(briefsById.get('case-1-documentation'), /run no git config, make no worktree or submodule, move or link nothing in \.git, and do not edit the plan files/);
    assert.match(briefsById.get('case-1-documentation'), /commit or leave changes in the copy as you like, both reach the leader/);
    assert.match(briefsById.get('case-2-test'), /git merge --ff-only main/);
    assert.match(briefsById.get('case-2-test'), /Commit to your branch with a clear message\. Do not push, do not open a PR, do not trigger CI\./);
    assert.match(briefsById.get('case-2-test'), /git branch --show-current/);
    assert.match(briefsById.get('case-2-test'), /git rev-parse --show-toplevel/);
    assert.match(briefsById.get('case-3-local-refactor'), /The sandbox keeps \.git read-only, so leave every change in this worktree, and the coordinator commits it\./);
    assert.match(briefsById.get('case-3-local-refactor'), /stop at that point and list that commit/);
    assert.match(briefsById.get('case-3-local-refactor'), /You cannot ask the user or the coordinator while you run\./);
    assert.match(briefsById.get('case-3-local-refactor'), /commits to make in order \(files and message for each\)/);
    assert.match(briefsById.get('case-4-narrow-bug'), /run no git config, make no worktree or submodule, move or link nothing in \.git, and do not edit the plan files/);
    assert.match(briefsById.get('case-4-narrow-bug'), /commit or leave changes in the copy as you like, both reach the leader/);

    // Honest v0.21.17 measurement misses the 30% median threshold once full assigned worker context is counted.
    assert.ok(report.summary.medianReductionPct > 0 && report.summary.medianReductionPct < 30,
      `expected honest gated median reduction between 0% and 30%, got ${report.summary.medianReductionPct}%`);
    assert.equal(report.summary.meetsMedianThreshold, false);
    assert.equal(report.summary.passed, false);

    // Directive explicitly notes it supersedes full-read statements in counterfactual mode and report lists contradictions.
    assert.match(SELECTIVE_READING_DIRECTIVE, /counterfactual/i);
    assert.match(SELECTIVE_READING_DIRECTIVE, /working-style\.md/i);
    assert.match(SELECTIVE_READING_DIRECTIVE, /supersedes|overrides/i);
    assert.ok(Array.isArray(report.contradictingFullReadRules) && report.contradictingFullReadRules.length >= 3);
  });
});

test('R3-S2: no opt-in, complex/ineligible risk, unknown/non-worker roles, missing/duplicate headings, review finding, and resume all retain full references and never remove independent review', () => {
  withTempDir((dir) => {
    const ponytailPath = makePonytailFixture(dir);
    const baseInput = {
      id: 'control-base',
      category: 'test',
      role: 'worker',
      workerMode: 'lane',
      host: 'codex',
      optIn: true,
      isolatedSingleTask: true,
      isResume: false,
      hasReviewFinding: false,
      riskInput: { version: 1, disjoint: false, factors: LOW_FACTORS },
      policyInput: EXPRESS_POLICY,
    };

    const noOptIn = planWorkerReading({ ...baseInput, optIn: false }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(noOptIn.mode, 'full');
    assert.equal(noOptIn.candidateBytes, noOptIn.baselineBytes);
    assert.equal(noOptIn.independentReviewPreserved, true);
    assert.ok(noOptIn.fallbackReasons.includes('no_opt_in'));

    const complexRisk = planWorkerReading({
      ...baseInput,
      category: 'narrow-bug',
      riskInput: {
        version: 1,
        disjoint: false,
        factors: { ...LOW_FACTORS, ambiguity: 'elevated', components: 'elevated' },
      },
    }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(complexRisk.mode, 'full');
    assert.equal(complexRisk.eligible, false);
    assert.equal(complexRisk.candidateBytes, complexRisk.baselineBytes);
    assert.equal(complexRisk.independentReviewPreserved, true);
    assert.ok(complexRisk.fallbackReasons.includes('risk_not_express'));

    for (const role of ['unknown', 'coordinator', 'reviewer']) {
      const roleRes = planWorkerReading({ ...baseInput, role }, { repoRoot: REPO_ROOT, ponytailPath });
      assert.equal(roleRes.mode, 'full', `role ${role} must retain full reading`);
      assert.equal(roleRes.candidateBytes, roleRes.baselineBytes);
      assert.equal(roleRes.independentReviewPreserved, true);
      assert.ok(roleRes.fallbackReasons.includes('ineligible_role'));
    }

    const missingHeading = extractVerifiedSections('# Working style\n\n## For the coordinator\nBody\n', ['For lanes', 'Principles', 'Overrides']);
    assert.equal(missingHeading.ok, false);
    assert.equal(missingHeading.reason, 'missing_heading');

    const dupHeading = extractVerifiedSections('# Working style\n\n## For lanes\nA\n## For lanes\nB\n', ['For lanes']);
    assert.equal(dupHeading.ok, false);
    assert.equal(dupHeading.reason, 'duplicate_heading');

    const tampered = planWorkerReading(baseInput, {
      repoRoot: REPO_ROOT,
      ponytailPath,
      fileOverrides: {
        'working-style': '# Working style\n\n## For the coordinator\nOnly coordinator text.\n',
      },
    });
    assert.equal(tampered.mode, 'full');
    assert.equal(tampered.candidateBytes, tampered.baselineBytes);
    assert.equal(tampered.independentReviewPreserved, true);
    assert.ok(tampered.fallbackReasons.some((r) => r.startsWith('section_verification_failed')));

    const reviewFinding = planWorkerReading({ ...baseInput, hasReviewFinding: true }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(reviewFinding.mode, 'full');
    assert.equal(reviewFinding.candidateBytes, reviewFinding.baselineBytes);
    assert.equal(reviewFinding.independentReviewPreserved, true);
    assert.ok(reviewFinding.fallbackReasons.includes('review_finding_present'));
    assert.ok(reviewFinding.preservedObligations.includes('review-processing:loaded'));

    const resume = planWorkerReading({ ...baseInput, isResume: true }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(resume.mode, 'full');
    assert.equal(resume.candidateBytes, resume.baselineBytes);
    assert.equal(resume.independentReviewPreserved, true);
    assert.ok(resume.fallbackReasons.includes('resume_or_non_initial'));

    const multi = planWorkerReading({ ...baseInput, isolatedSingleTask: false }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(multi.mode, 'full');
    assert.equal(multi.candidateBytes, multi.baselineBytes);
    assert.ok(multi.fallbackReasons.includes('not_isolated_single_task'));

    const pendingAuth = planWorkerReading({
      ...baseInput,
      policyInput: { ...EXPRESS_POLICY, authority: 'pending' },
    }, { repoRoot: REPO_ROOT, ponytailPath });
    assert.equal(pendingAuth.mode, 'full');
    assert.equal(pendingAuth.candidateBytes, pendingAuth.baselineBytes);
    assert.ok(pendingAuth.fallbackReasons.includes('policy_not_express_ready'));
  });
});

test('R3-S2: missing or empty required external skill marks evidence incomplete and falls back to full reading', () => {
  const report = measureSuite({ repoRoot: REPO_ROOT, ponytailPath: null });
  assert.equal(report.summary.evidenceComplete, false);
  assert.equal(report.summary.passed, false);
  assert.ok(report.missingInputs.includes('ponytail'));
  for (const item of report.cases) {
    assert.equal(item.mode, 'full', `${item.id} must fall back to full reading when required ponytail skill is missing`);
    assert.equal(item.candidateBytes, item.baselineBytes);
  }

  withTempDir((dir) => {
    const emptyFile = join(dir, 'empty-ponytail.md');
    writeFileSync(emptyFile, '   \n', 'utf8');
    const emptyReport = measureSuite({ repoRoot: REPO_ROOT, ponytailPath: emptyFile });
    assert.equal(emptyReport.summary.evidenceComplete, false);
    assert.equal(emptyReport.summary.passed, false);
    assert.ok(emptyReport.missingInputs.includes('ponytail'));
  });
});

test('CLI emits valid JSON reporting honest counterfactual outcome when given explicit --ponytail input', () => {
  withTempDir((dir) => {
    const ponytailPath = makePonytailFixture(dir);
    const out = execFileSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts/quality/context.mjs'), '--ponytail', ponytailPath],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(out);
    assert.equal(parsed.study, '11A');
    assert.equal(parsed.disposition, 'counterfactual_offline');
    assert.equal(parsed.shipped, false);
    assert.equal(parsed.summary.allControlsSafe, true);
    assert.equal(parsed.summary.meetsMedianThreshold, false);
    assert.equal(parsed.summary.passed, false);
  });
});
