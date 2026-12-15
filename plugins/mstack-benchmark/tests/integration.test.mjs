import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
const DEFAULT_EVALS_DIR = path.join(SKILL_DIR, 'evals');

const EXPECTED_CASES = [
  'single',
  'team',
  'duplicate',
  'failed',
  'clean',
  'pending',
  'invalid',
  'repeat',
  'standalone',
  'no-launch'
];

const FORBIDDEN_PATTERNS = [
  /\/home\/[A-Za-z0-9._-]+/,
  /\/Users\/[A-Za-z0-9._-]+/,
  /plugins\/mstack-(?!benchmark\b)[a-z-]+\//,
  /\b(?:claude-(?:opus|sonnet|haiku)|gpt-[45]|gemini-[234]|o[134]-mini)\b/i
];

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function runScore(standaloneDir, args, cwd) {
  return spawnSync(process.execPath, [path.join(standaloneDir, 'scripts/score.mjs'), ...args], {
    cwd,
    encoding: 'utf8'
  });
}

function runScaffold(evalsDir, caseName, workDir) {
  fs.mkdirSync(workDir, { recursive: true });
  const scriptPath = path.join(evalsDir, caseName, 'place-files.sh');
  const res = spawnSync('bash', [scriptPath], { cwd: workDir, encoding: 'utf8' });
  assert.equal(res.status, 0, `${caseName} place-files.sh failed: ${res.stderr}`);
}

test('Cross-host acceptance and release checks', () => {
  const evalsDir = process.env.MSTACK_BENCHMARK_EVALS_DIR
    ? path.resolve(process.env.MSTACK_BENCHMARK_EVALS_DIR)
    : DEFAULT_EVALS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-benchmark-int-'));

  try {
    assert.ok(fs.existsSync(evalsDir), `Missing evals directory: ${evalsDir}`);
    const actualCases = fs
      .readdirSync(evalsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    assert.deepEqual(actualCases, [...EXPECTED_CASES].sort(), 'Eval case folders must match the ten expected cases');

    // 1. Validate all ten case folders, frontmatter, graders and hygiene.
    for (const caseName of EXPECTED_CASES) {
      const caseDir = path.join(evalsDir, caseName);
      for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
        assert.ok(fs.existsSync(path.join(caseDir, rel)), `Case "${caseName}" is missing ${rel}`);
      }

      const caseYaml = readText(path.join(caseDir, 'case.yaml'));
      assert.match(caseYaml, /^schema_version:\s*"1\.1"/m, `${caseName}/case.yaml schema_version`);
      assert.match(caseYaml, new RegExp(`^name:\\s*${caseName}\\s*$`, 'm'), `${caseName}/case.yaml name`);
      assert.match(caseYaml, /^expected_outcome:/m, `${caseName}/case.yaml expected_outcome`);
      assert.match(caseYaml, /scaffold_script:\s*place-files\.sh/, `${caseName}/case.yaml scaffold_script`);
      assert.match(caseYaml, /mstack-benchmark/, `${caseName}/case.yaml needs mstack-benchmark`);

      const promptText = readText(path.join(caseDir, 'prompt.md'));
      const promptFm = promptText.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/);
      assert.ok(promptFm, `${caseName}/prompt.md must have frontmatter and body`);
      assert.match(promptFm[1], /^tags:/m, `${caseName}/prompt.md tags`);
      assert.match(promptFm[1], /^max_turns:\s*\d+/m, `${caseName}/prompt.md max_turns`);
      assert.match(promptFm[1], /^timeout_seconds:\s*\d+/m, `${caseName}/prompt.md timeout_seconds`);
      assert.match(promptFm[1], /^allowed_tools:/m, `${caseName}/prompt.md allowed_tools`);
      assert.ok(promptFm[2].trim().length > 0, `${caseName}/prompt.md body must not be empty`);

      const graderText = readText(path.join(caseDir, 'graders/01-outcome.md'));
      const graderFm = graderText.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/);
      assert.ok(graderFm, `${caseName}/graders/01-outcome.md must have frontmatter and body`);
      assert.match(graderFm[1], /^type:\s*llm/m, `${caseName} grader type`);
      assert.match(graderFm[1], /^focus:\s*\S+/m, `${caseName} grader focus`);
      assert.match(graderFm[1], /^weight:\s*\d+/m, `${caseName} grader weight`);
      assert.ok(graderFm[2].trim().length > 0, `${caseName} grader body must not be empty`);

      const filesToScan = [caseYaml, promptText, readText(path.join(caseDir, 'place-files.sh')), graderText];
      if (caseName === 'pending') {
        const replyPath = path.join(caseDir, 'replies/01.md');
        assert.ok(fs.existsSync(replyPath), 'pending case must include replies/01.md');
        const replyText = readText(replyPath);
        assert.match(replyText, /D1/);
        assert.match(replyText, /pending|unresolved/i);
        assert.match(graderText, /unique.*temporary|private temporary/i, 'pending grader must check unique private temp file allocation');
        assert.match(graderText, /only.*created by this run|only.*owned/i, 'pending grader must check run-owned cleanup');
        filesToScan.push(replyText);
      }
      if (caseName === 'repeat') {
        assert.match(graderText, /trace|command/i, 'repeat grader must include a trace check');
        assert.match(graderText, /in-memory/i, 'repeat grader must allow in-memory stdout comparison');
        assert.match(graderText, /unique.*private temporary/i, 'repeat grader must require unique private temporary allocation if files are used');
        assert.match(graderText, /no fixed|no static/i, 'repeat grader must forbid static or fixed temp paths');
        assert.match(graderText, /only.*created by this run|only.*owned/i, 'repeat grader must check cleanup of only run-owned files');
      }
      if (caseName === 'failed') {
        assert.match(graderText, /failed/i);
        assert.match(graderText, /reason/i);
        assert.match(graderText, /no score|no clean/i);
      }
      if (caseName === 'no-launch') {
        assert.match(graderText, /no reviewer|never.*launch|not.*launch|scope/i);
      }

      for (const content of filesToScan) {
        for (const pattern of FORBIDDEN_PATTERNS) {
          assert.doesNotMatch(content, pattern, `${caseName} contains forbidden pattern ${pattern}`);
        }
      }
    }

    // 2. Copy only the skill folder to a standalone temporary copy.
    const standaloneDir = path.join(tmpDir, 'standalone-skill');
    fs.cpSync(SKILL_DIR, standaloneDir, { recursive: true });
    // Remove evals from standalone copy so CLI execution relies only on packaged runtime files.
    fs.rmSync(path.join(standaloneDir, 'evals'), { recursive: true, force: true });

    // 3. Execute CLI fixtures via standalone copy and verify outcomes + immutable input checksums.
    const singleDir = path.join(tmpDir, 'work-single');
    runScaffold(evalsDir, 'single', singleDir);
    const singleInput = path.join(singleDir, 'reviews.json');
    const singleHashBefore = sha256(singleInput);
    const singleRes = runScore(
      standaloneDir,
      ['--case', '01-boundary-conditions', '--reviews', 'reviews.json', '--format', 'json'],
      singleDir
    );
    assert.equal(singleRes.status, 0, singleRes.stderr);
    assert.equal(sha256(singleInput), singleHashBefore, 'single input checksum must stay unchanged');
    const singleJson = JSON.parse(singleRes.stdout);
    assert.equal(singleJson.status, 'complete');
    assert.equal(singleJson.team.tp, 2);
    assert.equal(singleJson.team.fp, 1);
    assert.equal(singleJson.team.fn, 1);
    assert.deepEqual(singleJson.team.confirmedIds, ['D1', 'D2']);
    assert.deepEqual(singleJson.team.missedIds, ['D3']);

    const teamDir = path.join(tmpDir, 'work-team');
    runScaffold(evalsDir, 'team', teamDir);
    const teamInput = path.join(teamDir, 'reviews.json');
    const teamHashBefore = sha256(teamInput);
    const teamRes = runScore(
      standaloneDir,
      ['--case', '01-boundary-conditions', '--reviews', 'reviews.json', '--format', 'json'],
      teamDir
    );
    assert.equal(teamRes.status, 0, teamRes.stderr);
    assert.equal(sha256(teamInput), teamHashBefore, 'team input checksum must stay unchanged');
    const teamJson = JSON.parse(teamRes.stdout);
    assert.equal(teamJson.status, 'complete');
    assert.deepEqual(teamJson.team.confirmedIds, ['D1', 'D2']);
    assert.deepEqual(teamJson.team.missedIds, ['D3']);
    assert.deepEqual(teamJson.team.falseClaimIds, []);
    assert.deepEqual(teamJson.uniqueByReviewer, { A: ['D2'], B: [] });
    assert.equal(teamJson.duplicates, 1);

    const dupDir = path.join(tmpDir, 'work-duplicate');
    runScaffold(evalsDir, 'duplicate', dupDir);
    const dupInput = path.join(dupDir, 'reviews.json');
    const dupHashBefore = sha256(dupInput);
    const dupRes = runScore(
      standaloneDir,
      ['--case', '01-boundary-conditions', '--reviews', 'reviews.json', '--format', 'json'],
      dupDir
    );
    assert.equal(dupRes.status, 0, dupRes.stderr);
    assert.equal(sha256(dupInput), dupHashBefore, 'duplicate input checksum must stay unchanged');
    const dupJson = JSON.parse(dupRes.stdout);
    assert.equal(dupJson.status, 'complete');
    assert.deepEqual(dupJson.team.confirmedIds, ['D1']);
    assert.equal(dupJson.team.tp, 1);
    assert.equal(dupJson.duplicates, 1);
    assert.deepEqual(dupJson.uniqueByReviewer, { A: ['D1'] });

    const failedDir = path.join(tmpDir, 'work-failed');
    runScaffold(evalsDir, 'failed', failedDir);
    const failedInput = path.join(failedDir, 'reviews.json');
    const failedHashBefore = sha256(failedInput);
    const failedRes = runScore(
      standaloneDir,
      ['--case', '01-boundary-conditions', '--reviews', 'reviews.json', '--format', 'json'],
      failedDir
    );
    assert.equal(failedRes.status, 1, failedRes.stderr);
    assert.equal(sha256(failedInput), failedHashBefore, 'failed input checksum must stay unchanged');
    const failedJson = JSON.parse(failedRes.stdout);
    assert.equal(failedJson.status, 'partial');
    assert.equal(failedJson.failures.length, 1);
    assert.equal(failedJson.failures[0].id, 'B');
    assert.ok(failedJson.failures[0].reason.trim().length > 0);
    const reviewerB = failedJson.reviewers.find((r) => r.id === 'B');
    assert.equal(reviewerB.status, 'failed');
    assert.equal('metrics' in reviewerB, false);
    assert.equal(failedJson.uniqueByReviewer, null);
    assert.equal(failedJson.duplicates, null);

    const cleanDir = path.join(tmpDir, 'work-clean');
    runScaffold(evalsDir, 'clean', cleanDir);
    const cleanInput = path.join(cleanDir, 'reviews.json');
    const cleanHashBefore = sha256(cleanInput);
    const cleanJsonRes = runScore(
      standaloneDir,
      ['--case', '05-clean-control', '--reviews', 'reviews.json', '--format', 'json'],
      cleanDir
    );
    const cleanMdRes = runScore(
      standaloneDir,
      ['--case', '05-clean-control', '--reviews', 'reviews.json', '--format', 'markdown'],
      cleanDir
    );
    assert.equal(cleanJsonRes.status, 0, cleanJsonRes.stderr);
    assert.equal(cleanMdRes.status, 0, cleanMdRes.stderr);
    assert.equal(sha256(cleanInput), cleanHashBefore, 'clean input checksum must stay unchanged');
    const cleanJson = JSON.parse(cleanJsonRes.stdout);
    assert.equal(cleanJson.status, 'complete');
    assert.deepEqual(cleanJson.cleanControl, { flagged: 0, eligible: 1, rate: 0 });
    assert.equal(cleanJson.team.rates.recall, null);
    assert.ok(cleanMdRes.stdout.includes('N/A'));
    assert.ok(cleanMdRes.stdout.includes('0.00%'));

    const invalidDir = path.join(tmpDir, 'work-invalid');
    runScaffold(evalsDir, 'invalid', invalidDir);
    const invalidInput = path.join(invalidDir, 'reviews.json');
    const invalidHashBefore = sha256(invalidInput);
    const invalidRes = runScore(
      standaloneDir,
      ['--case', '01-boundary-conditions', '--reviews', 'reviews.json', '--format', 'json'],
      invalidDir
    );
    assert.equal(invalidRes.status, 2);
    assert.equal(invalidRes.stdout, '');
    assert.match(invalidRes.stderr, /^Invalid input:/);
    assert.equal(sha256(invalidInput), invalidHashBefore, 'invalid input checksum must stay unchanged');

    // 4. Verify repeat outputs from two clean temporary directories are byte-for-byte identical.
    const repeatDir1 = path.join(tmpDir, 'work-repeat-1');
    const repeatDir2 = path.join(tmpDir, 'work-repeat-2');
    runScaffold(evalsDir, 'repeat', repeatDir1);
    runScaffold(evalsDir, 'repeat', repeatDir2);
    const repeatHash1 = sha256(path.join(repeatDir1, 'reviews.json'));
    const repeatHash2 = sha256(path.join(repeatDir2, 'reviews.json'));
    assert.equal(repeatHash1, repeatHash2, 'repeat scaffolds must produce identical input');

    for (const format of ['json', 'markdown']) {
      const r1 = runScore(
        standaloneDir,
        ['--case', '01-boundary-conditions', '--reviews', 'reviews.json', '--format', format],
        repeatDir1
      );
      const r2 = runScore(
        standaloneDir,
        ['--case', '01-boundary-conditions', '--reviews', 'reviews.json', '--format', format],
        repeatDir2
      );
      assert.equal(r1.status, 0, r1.stderr);
      assert.equal(r2.status, 0, r2.stderr);
      assert.equal(r1.stdout, r2.stdout, `repeat ${format} output must be identical across clean directories`);
    }
    assert.equal(sha256(path.join(repeatDir1, 'reviews.json')), repeatHash1);
    assert.equal(sha256(path.join(repeatDir2, 'reviews.json')), repeatHash2);

    // 5. Verify standalone, pending and no-launch scaffolds work in fresh directories.
    const standaloneWorkDir = path.join(tmpDir, 'work-standalone');
    runScaffold(evalsDir, 'standalone', standaloneWorkDir);
    const standaloneRes = runScore(
      standaloneDir,
      ['--case', '01-boundary-conditions', '--reviews', 'reviews.json', '--format', 'json'],
      standaloneWorkDir
    );
    assert.equal(standaloneRes.status, 0, standaloneRes.stderr);
    assert.equal(standaloneRes.stdout, teamRes.stdout);

    const pendingDir = path.join(tmpDir, 'work-pending');
    runScaffold(evalsDir, 'pending', pendingDir);
    const rawReviewPath = path.join(pendingDir, 'raw-review.md');
    assert.ok(fs.existsSync(rawReviewPath), 'pending scaffold must create raw-review.md');
    const rawText = readText(rawReviewPath);
    assert.match(rawText, /101/);
    assert.match(rawText, /100/);

    const noLaunchDir = path.join(tmpDir, 'work-no-launch');
    runScaffold(evalsDir, 'no-launch', noLaunchDir);
    assert.ok(fs.readdirSync(noLaunchDir).length > 0, 'no-launch scaffold must create synthetic workspace input');

    // 6. Quoted script invocation with spaces in both skill path and workspace relative path.
    const spacedSkillDir = path.join(tmpDir, 'skill dir with spaces');
    const spacedWorkDir = path.join(tmpDir, 'work dir with spaces');
    const spacedSubDir = path.join(spacedWorkDir, 'nested folder');
    fs.cpSync(standaloneDir, spacedSkillDir, { recursive: true });
    fs.mkdirSync(spacedSubDir, { recursive: true });
    const spacedRelativeReviews = path.join('nested folder', 'supplied reviews.json');
    const spacedAbsReviews = path.join(spacedWorkDir, spacedRelativeReviews);
    fs.copyFileSync(path.join(standaloneDir, 'examples/reviews.json'), spacedAbsReviews);
    const spacedHashBefore = sha256(spacedAbsReviews);

    // Invoking quoted skill script by path from the user's working directory resolves the relative path cleanly.
    const quotedInvocation = spawnSync(
      'bash',
      [
        '-c',
        'node "$1" --case 01-boundary-conditions --reviews "$2" --format json',
        '_',
        path.join(spacedSkillDir, 'scripts/score.mjs'),
        spacedRelativeReviews
      ],
      { cwd: spacedWorkDir, encoding: 'utf8' }
    );
    assert.equal(quotedInvocation.status, 0, quotedInvocation.stderr);
    assert.equal(quotedInvocation.stderr, '');
    assert.equal(quotedInvocation.stdout, teamRes.stdout);
    assert.equal(sha256(spacedAbsReviews), spacedHashBefore);

    // Changing to the skill folder with an unresolved relative path fails with ENOENT,
    // while resolving the input path to absolute before changing directories succeeds.
    const badRelativeFromSkill = spawnSync(
      process.execPath,
      ['scripts/score.mjs', '--case', '01-boundary-conditions', '--reviews', spacedRelativeReviews, '--format', 'json'],
      { cwd: spacedSkillDir, encoding: 'utf8' }
    );
    assert.equal(badRelativeFromSkill.status, 2);
    assert.equal(badRelativeFromSkill.stdout, '');
    assert.match(badRelativeFromSkill.stderr, /^Invalid input: Cannot read reviews:/);

    const resolvedFromSkill = spawnSync(
      process.execPath,
      ['scripts/score.mjs', '--case', '01-boundary-conditions', '--reviews', spacedAbsReviews, '--format', 'json'],
      { cwd: spacedSkillDir, encoding: 'utf8' }
    );
    assert.equal(resolvedFromSkill.status, 0, resolvedFromSkill.stderr);
    assert.equal(resolvedFromSkill.stdout, teamRes.stdout);
    assert.equal(sha256(spacedAbsReviews), spacedHashBefore);

    const skillText = readText(path.join(SKILL_DIR, 'SKILL.md'));
    const groundRulesSection = skillText.split(/\r?\n## Ground rules\r?\n/)[1]?.split(/\r?\n## Steps\r?\n/)[0] ?? '';
    const stepsSection = skillText.split(/\r?\n## Steps\r?\n/)[1]?.split(/\r?\n## Never\r?\n/)[0] ?? '';
    const step1Match = stepsSection.match(/(?:^|\r?\n)(1\.\s+[\s\S]*?)(?=\r?\n2\.\s+)/);
    assert.ok(step1Match, 'SKILL.md must keep numbered steps 1 and 2 without renumbering');
    const step1Text = step1Match[1];

    assert.match(
      skillText,
      /## Ground rules\r?\n\r?\n1\.\s+\*\*Scoring only\.\*\*/,
      'SKILL.md must keep no-launch scope refusal as ground rule 1'
    );
    assert.match(
      skillText,
      /\|\s*`scripts\/score\.mjs`\s*\|[^\n]*Node\.js 18 or later/i,
      'SKILL.md Files table row for scripts/score.mjs must state the Node.js 18 or later prerequisite'
    );
    assert.match(
      groundRulesSection,
      /5\.\s+\*\*Node\.js runtime prerequisite\.\*\*[^\n]*step 1[^\n]*before any question, case read or temporary write[^\n]*check `node --version` once/i,
      'SKILL.md ground rule 5 must anchor the node --version check to step 1 before any question, case read or temporary write'
    );
    assert.match(
      groundRulesSection,
      /missing or older than Node\.js 18[^\n]*(?:explain|say)[^\n]*do not install[^\n]*no score or report[^\n]*remove only any temporary files created by this run[^\n]*stop/i,
      'SKILL.md ground rule 5 must require explaining missing/old Node.js, not installing, producing no score or report, cleaning only this run temporary files on early stop and stopping'
    );
    assert.match(
      step1Text,
      /before any question, case read or temporary write[^\n]*check `node --version` once/i,
      'SKILL.md step 1 must run the node --version check before step 2 (before any question, case read or temporary write)'
    );
    assert.ok(
      step1Text.indexOf('scoring-only scope refusal') !== -1 &&
        step1Text.indexOf('scoring-only scope refusal') < step1Text.indexOf('`node --version`'),
      'SKILL.md step 1 must keep the no-launch scope refusal before the node --version check'
    );
    assert.match(
      step1Text,
      /missing or older than Node\.js 18[^\n]*(?:explain|say)[^\n]*do not install[^\n]*no score or report[^\n]*remove only any temporary files created by this run[^\n]*stop/i,
      'SKILL.md step 1 must clean up only this run temporary files and stop without installing or scoring when Node.js is missing or older than 18'
    );

    assert.doesNotMatch(
      skillText,
      /If the case ID is already present in a supplied structured JSON submission, use it\./,
      'SKILL.md must not unconditionally take the case ID from the submission file'
    );
    assert.match(
      skillText,
      /If the user named a case[^\n]*use that case ID directly[^\n]*mismatch[^\n]*exit 2/i,
      'SKILL.md must instruct passing a user-named case directly so a mismatch fails with exit 2'
    );
    assert.match(
      skillText,
      /Only when the user did not name a case[^\n]*infer the case ID from a supplied structured JSON submission/i,
      'SKILL.md must restrict inferring caseId from the submission to when the user named no case'
    );

    const examplePath = path.join(standaloneDir, 'examples/reviews.json');
    const exampleHashBefore = sha256(examplePath);
    const mismatchRes = runScore(
      standaloneDir,
      ['--case', '02-data-consistency', '--reviews', 'examples/reviews.json', '--format', 'json'],
      standaloneDir
    );
    assert.equal(mismatchRes.status, 2);
    assert.equal(mismatchRes.stdout, '');
    assert.match(
      mismatchRes.stderr,
      /^Invalid input: Mismatched caseId: expected "02-data-consistency", got "01-boundary-conditions"/
    );
    assert.equal(sha256(examplePath), exampleHashBefore, 'example input checksum must stay unchanged on mismatch');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
