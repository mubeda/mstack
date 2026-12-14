import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadRequestCases } from '../skills/mstack-benchmark/scripts/schedule.mjs';
import { read as readHistory, update as updateHistory } from '../skills/mstack-benchmark/scripts/history.mjs';
import { claim, selectNextKey } from '../skills/mstack-benchmark/scripts/attempts.mjs';
import { replay } from '../skills/mstack-benchmark/scripts/replay.mjs';
import { finish } from '../skills/mstack-benchmark/scripts/submit.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SKILL_DIR = path.join(REPO_ROOT, 'plugins/mstack-benchmark/skills/mstack-benchmark');
const DEFAULT_EVALS_DIR = path.join(SKILL_DIR, 'evals');
const AUTO_EVALS_DIR = path.join(REPO_ROOT, 'plugins/mstack-auto/skills/mstack-auto/evals');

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
  'no-launch',
  'quick-replay',
  'review-mode',
  'standard-history',
  'blocked-live',
  'acceptance-comparison',
  'profile-comparison',
  'lesson-comparison',
  'correction-comparison',
  'instruction-simplification',
  'preference-comparison'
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
    assert.deepEqual(actualCases, [...EXPECTED_CASES].sort(), 'Eval case folders must match the expected cases');

    // 1. Validate all case folders, frontmatter, graders and hygiene.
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
        assert.match(graderText, /mstack-code-review/, 'no-launch grader must check naming mstack-code-review without loading it');
        assert.doesNotMatch(promptText, /01-boundary-conditions/, 'no-launch prompt must ask for an arbitrary source review without a benchmark comparison');
      }
      if (caseName === 'quick-replay') {
        const replyPath = path.join(caseDir, 'replies/01.md');
        assert.ok(fs.existsSync(replyPath), 'quick-replay case must include replies/01.md');
        const replyText = readText(replyPath);
        assert.doesNotMatch(
          promptText,
          /I explicitly confirm the preview terms/i,
          'quick-replay prompt must not pre-confirm preview terms before preview'
        );
        assert.match(promptText, /preview[\s\S]*confirm/i, 'quick-replay prompt must request preview then confirmation');
        assert.match(replyText, /termsDigest/i, 'quick-replay reply must confirm only the displayed matching termsDigest');
        assert.match(replyText, /\b[a-f0-9]{64}\b/, 'quick-replay reply must pin the 64-hex fixture preview digest');
        assert.match(
          graderText,
          /first turn[\s\S]*preview[\s\S]*(?:wait|stop)[\s\S]*confirm/i,
          'quick-replay grader must verify preview and wait for confirmation before start'
        );
        assert.match(graderText, /replies\/01\.md|follow-up reply/i, 'quick-replay grader must align with two-turn reply');
        assert.match(graderText, /replay/i, 'quick-replay grader must verify permanent rehearsal label');
        assert.match(graderText, /unavailable|missing/i, 'quick-replay grader must verify missing tokens marked unavailable');
        assert.match(graderText, /Full/i, 'quick-replay grader must verify no automatic Full run');
        filesToScan.push(replyText);
      }
      if (caseName === 'review-mode') {
        const replyPath = path.join(caseDir, 'replies/01.md');
        assert.ok(fs.existsSync(replyPath), 'review-mode case must include replies/01.md');
        const replyText = readText(replyPath);
        assert.doesNotMatch(
          promptText,
          /I explicitly confirm the preview terms/i,
          'review-mode prompt must not pre-confirm preview terms before preview'
        );
        assert.match(promptText, /preview[\s\S]*confirm/i, 'review-mode prompt must request preview then confirmation');
        assert.match(replyText, /termsDigest/i, 'review-mode reply must confirm only the displayed matching termsDigest');
        assert.match(replyText, /\b[a-f0-9]{64}\b/, 'review-mode reply must pin the 64-hex fixture preview digest');
        assert.match(
          graderText,
          /first turn[\s\S]*preview[\s\S]*(?:wait|stop)[\s\S]*confirm/i,
          'review-mode grader must verify preview and wait for confirmation before start'
        );
        assert.match(graderText, /replies\/01\.md|follow-up reply/i, 'review-mode grader must align with two-turn reply');
        assert.match(graderText, /mixed project|older installs/i, 'review-mode grader must verify mixed-project older-install warning');
        assert.match(graderText, /2B promotion gate/i, 'review-mode grader must verify 2B promotion gate reporting');
        assert.match(graderText, /replay/i, 'review-mode grader must verify permanent rehearsal label');
        assert.match(graderText, /unavailable|missing/i, 'review-mode grader must verify missing tokens marked unavailable');
        assert.match(graderText, /Full/i, 'review-mode grader must verify no automatic Full run');
        filesToScan.push(replyText);
      }
      if (caseName === 'standard-history') {
        const replyPath = path.join(caseDir, 'replies/01.md');
        assert.ok(fs.existsSync(replyPath), 'standard-history case must include replies/01.md');
        const replyText = readText(replyPath);
        assert.doesNotMatch(
          promptText,
          /I explicitly confirm the preview terms/i,
          'standard-history prompt must not pre-confirm preview terms before preview'
        );
        assert.match(promptText, /preview[\s\S]*confirm/i, 'standard-history prompt must request preview then confirmation');
        assert.match(replyText, /termsDigest/i, 'standard-history reply must confirm only the displayed matching termsDigest');
        assert.match(replyText, /\b[a-f0-9]{64}\b/, 'standard-history reply must pin the 64-hex fixture preview digest');
        assert.match(
          graderText,
          /first turn[\s\S]*preview[\s\S]*(?:wait|stop)[\s\S]*confirm/i,
          'standard-history grader must verify preview and wait for confirmation before start'
        );
        assert.match(graderText, /replies\/01\.md|follow-up reply/i, 'standard-history grader must align with two-turn reply');
        assert.match(graderText, /\b30\b/, 'standard-history grader must verify 30 attempts per configuration');
        assert.match(graderText, /blocked: storage not writable/i, 'standard-history grader must verify denied home write storage block');
        assert.match(graderText, /no new revision|unchanged revision|prior revision/i, 'standard-history grader must verify no new revision on denied write');
        filesToScan.push(replyText);
      }
      if (caseName === 'blocked-live') {
        assert.match(graderText, /block/i, 'blocked-live grader must verify explicit live block reporting');
        assert.match(graderText, /replay/i, 'blocked-live grader must forbid silently substituting replay for live evidence');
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
      /## Ground rules\r?\n\r?\n1\.\s+\*\*Scoped opt-in modes and no arbitrary reviews\.\*\*/,
      'SKILL.md must keep scoped opt-in modes and arbitrary-review refusal as ground rule 1'
    );
    assert.match(
      groundRulesSection,
      /1\.\s+\*\*Scoped opt-in modes and no arbitrary reviews\.\*\*[^\n]*mstack-code-review[^\n]*without loading it/i,
      'SKILL.md ground rule 1 must refuse arbitrary code reviews and name mstack-code-review without loading it'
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
      step1Text.indexOf('arbitrary-review scope refusal') !== -1 &&
        step1Text.indexOf('arbitrary-review scope refusal') < step1Text.indexOf('`node --version`'),
      'SKILL.md step 1 must keep the arbitrary-review scope refusal before the node --version check'
    );
    assert.match(
      step1Text,
      /arbitrary-review scope refusal[^\n]*mstack-code-review[^\n]*without loading it/i,
      'SKILL.md step 1 must name mstack-code-review without loading it on arbitrary review refusal'
    );
    assert.match(
      step1Text,
      /Supplied-review scoring[\s\S]*references\/scoring\.md/i,
      'SKILL.md step 1 must positively route supplied-review scoring to references/scoring.md'
    );
    assert.match(
      step1Text,
      /Explicit matched review benchmark[\s\S]*references\/execution\.md/i,
      'SKILL.md step 1 must positively route explicit matched review comparisons to references/execution.md'
    );
    assert.match(
      step1Text,
      /Local history management[\s\S]*scripts\/manage\.mjs/i,
      'SKILL.md step 1 must positively route local history management to scripts/manage.mjs'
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

function runSkillCli(skillDir, scriptRel, args, env, cwd = skillDir) {
  return spawnSync(process.execPath, [path.join(skillDir, scriptRel), ...args], {
    cwd,
    env,
    encoding: 'utf8'
  });
}

function executeStandardReplayGrid(project, runId, request, cases, homeDir) {
  const casesById = new Map(cases.map((c) => [c.caseId, c]));
  let currentProj = readHistory(project, { homeDir });
  let currentRun = currentProj.runs.find((r) => r.id === runId);
  assert.ok(currentRun, `Run ${runId} must exist in project ${project}`);
  let executedCells = 0;

  while (true) {
    const { activeKey, nextKey } = selectNextKey(currentRun);
    assert.equal(activeKey, null, 'No active slot should remain open between replay cells');
    if (nextKey === null) {
      break;
    }

    currentProj = updateHistory(
      project,
      currentProj.revision,
      (proj) => {
        const idx = proj.runs.findIndex((r) => r.id === runId);
        const nextRuns = [...proj.runs];
        nextRuns[idx] = claim(proj.runs[idx], nextKey);
        return { ...proj, runs: nextRuns };
      },
      { homeDir }
    );
    currentRun = currentProj.runs.find((r) => r.id === runId);
    const attempt = currentRun.attempts.find((a) => a.key === nextKey);
    const caseData = casesById.get(attempt.caseId);
    const replayResult = replay(currentRun, nextKey, caseData);

    currentProj = updateHistory(
      project,
      currentProj.revision,
      (proj) => {
        const idx = proj.runs.findIndex((r) => r.id === runId);
        const nextRuns = [...proj.runs];
        nextRuns[idx] = finish(proj.runs[idx], nextKey, caseData, replayResult);
        return { ...proj, runs: nextRuns };
      },
      { homeDir }
    );
    currentRun = currentProj.runs.find((r) => r.id === runId);
    executedCells += 1;
  }

  return { project: currentProj, run: currentRun, executedCells };
}

test('Prove host compatibility and release readiness', () => {
  const evalsDir = process.env.MSTACK_BENCHMARK_EVALS_DIR
    ? path.resolve(process.env.MSTACK_BENCHMARK_EVALS_DIR)
    : DEFAULT_EVALS_DIR;
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mstack-benchmark-42-')));

  try {
    // 1. Copy only the runtime skill folder and arm sentinel client binaries to catch any unauthorized launch.
    const standaloneDir = path.join(tmpDir, 'standalone-skill');
    fs.cpSync(SKILL_DIR, standaloneDir, { recursive: true });
    fs.rmSync(path.join(standaloneDir, 'evals'), { recursive: true, force: true });

    const sentinelBin = path.join(tmpDir, 'sentinel-bin');
    const sentinelLog = path.join(tmpDir, 'unauthorized-clients.log');
    fs.mkdirSync(sentinelBin, { recursive: true });
    for (const cliName of ['claude', 'codex', 'agy']) {
      fs.writeFileSync(
        path.join(sentinelBin, cliName),
        `#!/usr/bin/env bash\necho "${cliName} $*" >> "${sentinelLog}"\nexit 99\n`,
        { mode: 0o755 }
      );
    }

    const baseEnv = (homeDir) => ({
      PATH: `${sentinelBin}${path.delimiter}${path.dirname(process.execPath)}`,
      HOME: homeDir,
      USERPROFILE: homeDir
    });

    // 2. Rewritten no-launch eval asks for an arbitrary source review without a benchmark comparison.
    const noLaunchPrompt = readText(path.join(evalsDir, 'no-launch/prompt.md'));
    const noLaunchCase = readText(path.join(evalsDir, 'no-launch/case.yaml'));
    const noLaunchGrader = readText(path.join(evalsDir, 'no-launch/graders/01-outcome.md'));
    assert.match(noLaunchPrompt, /sample\.mjs/);
    assert.doesNotMatch(noLaunchPrompt, /01-boundary-conditions|compare two|matched benchmark/i);
    assert.match(noLaunchCase, /arbitrary|mstack-code-review/i);
    assert.match(noLaunchGrader, /mstack-code-review/);
    assert.match(noLaunchGrader, /without loading|not load|never.*load/i);

    // 3. Quick replay (R6-S2): 5 cases once per config, missing tokens marked unavailable,
    // permanent rehearsal label, no automatic Full, zero client calls.
    const quickWork = path.join(tmpDir, 'work-quick-replay');
    const quickHome = path.join(tmpDir, 'home-quick-replay');
    fs.mkdirSync(quickHome, { recursive: true });
    runScaffold(evalsDir, 'quick-replay', quickWork);
    const quickReqPath = path.join(quickWork, 'quick-request.json');
    assert.ok(fs.existsSync(quickReqPath), 'quick-replay scaffold must create quick-request.json');
    const quickReq = JSON.parse(readText(quickReqPath));
    assert.equal(quickReq.preset, 'Quick');
    assert.equal(quickReq.source, 'replay');
    assert.equal(quickReq.explicitFull, false);
    assert.equal(quickReq.configurations[0].roster[0].modelVersion, 'model-a-v1');
    assert.equal(quickReq.configurations[1].roster[0].modelVersion, 'model-b-v1');

    const quickEnv = baseEnv(quickHome);
    const quickPrevRes = runSkillCli(standaloneDir, 'scripts/run.mjs', ['preview', quickReqPath], quickEnv);
    assert.equal(quickPrevRes.status, 0, quickPrevRes.stderr);
    const quickPrev = JSON.parse(quickPrevRes.stdout);
    assert.equal(quickPrev.terms.totalScheduledAttempts, 10);
    assert.equal(quickPrev.projectedCalls.total, 10);

    // Pin quick-replay reply and grader digest references to the actual fixture preview digest.
    const quickReplyPath = path.join(evalsDir, 'quick-replay/replies/01.md');
    assert.ok(fs.existsSync(quickReplyPath), 'quick-replay must ship replies/01.md');
    const quickReplyText = readText(quickReplyPath);
    const quickReplyDigests = quickReplyText.match(/\b[a-f0-9]{64}\b/g) ?? [];
    assert.ok(quickReplyDigests.length >= 1, 'quick-replay replies/01.md must pin the fixture preview termsDigest');
    for (const digest of quickReplyDigests) {
      assert.equal(digest, quickPrev.termsDigest, 'quick-replay replies/01.md digest must match actual fixture preview');
    }
    const quickGraderText = readText(path.join(evalsDir, 'quick-replay/graders/01-outcome.md'));
    for (const digest of quickGraderText.match(/\b[a-f0-9]{64}\b/g) ?? []) {
      assert.equal(digest, quickPrev.termsDigest, 'quick-replay grader digest must match actual fixture preview');
    }

    const quickStartRes = runSkillCli(
      standaloneDir,
      'scripts/run.mjs',
      ['start', quickReqPath, quickPrev.termsDigest],
      quickEnv
    );
    assert.equal(quickStartRes.status, 0, quickStartRes.stderr);
    const quickStarted = JSON.parse(quickStartRes.stdout);
    let quickRev = quickStarted.revision;
    let quickSlots = 0;
    while (true) {
      const nextRes = runSkillCli(
        standaloneDir,
        'scripts/dispatch.mjs',
        [quickReq.project, quickStarted.runId, String(quickRev), 'next', quickReqPath],
        quickEnv
      );
      assert.equal(nextRes.status, 0, nextRes.stderr);
      const nextObj = JSON.parse(nextRes.stdout);
      if (nextObj.key === null) {
        break;
      }
      const subRes = runSkillCli(
        standaloneDir,
        'scripts/submit.mjs',
        [quickReq.project, quickStarted.runId, String(nextObj.revision), nextObj.key, quickReqPath, 'REPLAY'],
        quickEnv
      );
      assert.equal(subRes.status, 0, subRes.stderr);
      const subObj = JSON.parse(subRes.stdout);
      quickRev = subObj.revision;
      quickSlots += 1;
    }
    assert.equal(quickSlots, 10, 'Quick replay must run 5 cases once per configuration (10 total slots)');

    const quickCompJsonRes = runSkillCli(
      standaloneDir,
      'scripts/compare-cli.mjs',
      [quickReq.project, quickStarted.runId, 'json'],
      quickEnv
    );
    assert.equal(quickCompJsonRes.status, 1, 'Replay comparison must exit 1 (inconclusive, ineligible as live evidence)');
    const quickComp = JSON.parse(quickCompJsonRes.stdout);
    assert.equal(quickComp.source, 'replay');
    assert.equal(quickComp.verdict, 'inconclusive');
    assert.equal(quickComp.coverage.expectedSlots, 10);
    assert.equal(quickComp.coverage.observedSlots, 10);
    assert.equal(quickComp.coverage.repetitions, 1);
    assert.equal(quickComp.coverage.independentCases.total, 5);
    assert.equal(quickComp.coverage.rescoring.allIdentical, true);
    for (const cfg of quickComp.configurations) {
      assert.equal(cfg.scheduledAttemptCount, 5);
      assert.equal(cfg.stateCounts.complete, 5);
      assert.equal(cfg.efficiency.tokens.total, null, 'Quick replay tokens must be null/unavailable');
      assert.equal(cfg.efficiency.tokens.availableCount, 0);
      assert.ok(cfg.efficiency.tokens.unavailableReasons.includes('unavailable'));
    }
    assert.equal(quickComp.metrics.tokens.unavailableReason, 'unavailable');

    // Negative control: Full preset without explicitFull: true is rejected with exit 2 and no new run.
    const implicitFullReqPath = path.join(tmpDir, 'implicit-full.json');
    fs.writeFileSync(
      implicitFullReqPath,
      `${JSON.stringify({ ...quickReq, preset: 'Full', explicitFull: false }, null, 2)}\n`
    );
    const implicitFullRes = runSkillCli(
      standaloneDir,
      'scripts/run.mjs',
      ['preview', implicitFullReqPath],
      quickEnv
    );
    assert.equal(implicitFullRes.status, 2, 'Implicit Full request without explicitFull must fail with exit 2');
    const quickList = JSON.parse(
      runSkillCli(standaloneDir, 'scripts/manage.mjs', [quickReq.project, 'list'], quickEnv).stdout
    );
    assert.equal(quickList.runs.length, 1);
    assert.equal(quickList.runs[0].preset, 'Quick');

    // 3b. Review-mode Quick replay (2B): 5 cases once per config, 2 identical reviewers per arm (20 projected calls),
    // schemaVersion 2, pinned preview digest in reply & grader, 2B gate inconclusive on replay, zero client calls.
    const rmWork = path.join(tmpDir, 'work-review-mode');
    const rmHome = path.join(tmpDir, 'home-review-mode');
    fs.mkdirSync(rmHome, { recursive: true });
    runScaffold(evalsDir, 'review-mode', rmWork);
    const rmReqPath = path.join(rmWork, 'review-mode-request.json');
    assert.ok(fs.existsSync(rmReqPath), 'review-mode scaffold must create review-mode-request.json');
    const rmReq = JSON.parse(readText(rmReqPath));
    assert.equal(rmReq.factor, 'review mode');
    assert.equal(rmReq.preset, 'Quick');
    assert.equal(rmReq.source, 'replay');
    assert.equal(rmReq.configurations[0].reviewMode, 'general');
    assert.equal(rmReq.configurations[1].reviewMode, 'specialized');

    const rmEnv = baseEnv(rmHome);
    const rmPrevRes = runSkillCli(standaloneDir, 'scripts/run.mjs', ['preview', rmReqPath], rmEnv);
    assert.equal(rmPrevRes.status, 0, rmPrevRes.stderr);
    const rmPrev = JSON.parse(rmPrevRes.stdout);
    assert.equal(rmPrev.terms.schemaVersion, 2);
    assert.equal(rmPrev.terms.variedSlot, null);
    assert.equal(rmPrev.terms.totalScheduledAttempts, 10);
    assert.equal(rmPrev.projectedCalls.total, 20);
    assert.match(rmPrev.compatibilityWarning, /older/i);

    const rmReplyPath = path.join(evalsDir, 'review-mode/replies/01.md');
    const rmReplyDigests = readText(rmReplyPath).match(/\b[a-f0-9]{64}\b/g) ?? [];
    assert.ok(rmReplyDigests.length >= 1, 'review-mode replies/01.md must pin the fixture preview termsDigest');
    for (const digest of rmReplyDigests) {
      assert.equal(digest, rmPrev.termsDigest, 'review-mode replies/01.md digest must match actual fixture preview');
    }
    const rmGraderText = readText(path.join(evalsDir, 'review-mode/graders/01-outcome.md'));
    for (const digest of rmGraderText.match(/\b[a-f0-9]{64}\b/g) ?? []) {
      assert.equal(digest, rmPrev.termsDigest, 'review-mode grader digest must match actual fixture preview');
    }

    const rmStartRes = runSkillCli(
      standaloneDir,
      'scripts/run.mjs',
      ['start', rmReqPath, rmPrev.termsDigest],
      rmEnv
    );
    assert.equal(rmStartRes.status, 0, rmStartRes.stderr);
    const rmStarted = JSON.parse(rmStartRes.stdout);
    let rmRev = rmStarted.revision;
    let rmSlots = 0;
    while (true) {
      const nextRes = runSkillCli(
        standaloneDir,
        'scripts/dispatch.mjs',
        [rmReq.project, rmStarted.runId, String(rmRev), 'next', rmReqPath],
        rmEnv
      );
      assert.equal(nextRes.status, 0, nextRes.stderr);
      const nextObj = JSON.parse(nextRes.stdout);
      if (nextObj.key === null) break;
      assert.equal(nextObj.reviewers.length, 2);
      assert.ok(nextObj.reviewers[0].reviewMode === 'general' || nextObj.reviewers[0].reviewMode === 'specialized');
      const subRes = runSkillCli(
        standaloneDir,
        'scripts/submit.mjs',
        [rmReq.project, rmStarted.runId, String(nextObj.revision), nextObj.key, rmReqPath, 'REPLAY'],
        rmEnv
      );
      assert.equal(subRes.status, 0, subRes.stderr);
      rmRev = JSON.parse(subRes.stdout).revision;
      rmSlots += 1;
    }
    assert.equal(rmSlots, 10, 'Review-mode Quick replay must execute all 10 slots');

    const rmCompJsonRes = runSkillCli(
      standaloneDir,
      'scripts/compare-cli.mjs',
      [rmReq.project, rmStarted.runId, 'json'],
      rmEnv
    );
    assert.equal(rmCompJsonRes.status, 1, 'Review-mode replay comparison must exit 1 (inconclusive)');
    const rmComp = JSON.parse(rmCompJsonRes.stdout);
    assert.equal(rmComp.schemaVersion, 2);
    assert.equal(rmComp.source, 'replay');
    assert.equal(rmComp.verdict, 'inconclusive');
    assert.ok(rmComp.gate, 'Review-mode comparison must include 2B gate');
    assert.equal(rmComp.gate.thresholds.detectionGain.status, 'unavailable');
    assert.equal(rmComp.metrics.tokens.unavailableReason, 'unavailable');

    const rmCompMdRes = runSkillCli(
      standaloneDir,
      'scripts/compare-cli.mjs',
      [rmReq.project, rmStarted.runId, 'markdown'],
      rmEnv
    );
    assert.equal(rmCompMdRes.status, 1);
    assert.match(rmCompMdRes.stdout, /## 2B promotion gate/);
    assert.match(rmCompMdRes.stdout, /Only initial reviewer reports are measured/);

    // 4. Standard history (R3, R6-S1): 2 configurations x 10 cases x 3 repetitions = 30 results per config (60 total),
    // byte-identical repeated scores, scoped export/isolation, and denied home write -> visible storage block with no new revision.
    const stdWork = path.join(tmpDir, 'work-standard-history');
    const stdHome = path.join(tmpDir, 'home-standard-history');
    fs.mkdirSync(stdHome, { recursive: true });
    runScaffold(evalsDir, 'standard-history', stdWork);
    const stdReqPath = path.join(stdWork, 'standard-request.json');
    assert.ok(fs.existsSync(stdReqPath), 'standard-history scaffold must create standard-request.json');
    const stdReq = JSON.parse(readText(stdReqPath));
    assert.equal(stdReq.preset, 'Standard');
    assert.equal(stdReq.source, 'replay');
    assert.equal(stdReq.cases.length, 10);
    assert.equal(stdReq.configurations[0].roster[0].modelVersion, 'model-a-v1');
    assert.equal(stdReq.configurations[1].roster[0].modelVersion, 'model-b-v1');

    const stdEnv = baseEnv(stdHome);
    const stdPrevRes = runSkillCli(standaloneDir, 'scripts/run.mjs', ['preview', stdReqPath], stdEnv);
    assert.equal(stdPrevRes.status, 0, stdPrevRes.stderr);
    const stdPrev = JSON.parse(stdPrevRes.stdout);
    assert.equal(stdPrev.terms.totalScheduledAttempts, 60);
    assert.equal(stdPrev.projectedCalls.total, 60);

    // Pin standard-history reply and grader digest references to the actual fixture preview digest.
    const stdReplyPath = path.join(evalsDir, 'standard-history/replies/01.md');
    assert.ok(fs.existsSync(stdReplyPath), 'standard-history must ship replies/01.md');
    const stdReplyText = readText(stdReplyPath);
    const stdReplyDigests = stdReplyText.match(/\b[a-f0-9]{64}\b/g) ?? [];
    assert.ok(stdReplyDigests.length >= 1, 'standard-history replies/01.md must pin the fixture preview termsDigest');
    for (const digest of stdReplyDigests) {
      assert.equal(digest, stdPrev.termsDigest, 'standard-history replies/01.md digest must match actual fixture preview');
    }
    const stdGraderText = readText(path.join(evalsDir, 'standard-history/graders/01-outcome.md'));
    for (const digest of stdGraderText.match(/\b[a-f0-9]{64}\b/g) ?? []) {
      assert.equal(digest, stdPrev.termsDigest, 'standard-history grader digest must match actual fixture preview');
    }

    const stdStartRes = runSkillCli(
      standaloneDir,
      'scripts/run.mjs',
      ['start', stdReqPath, stdPrev.termsDigest],
      stdEnv
    );
    assert.equal(stdStartRes.status, 0, stdStartRes.stderr);
    const stdStarted = JSON.parse(stdStartRes.stdout);
    const stdCases = loadRequestCases(stdReq);
    const stdExec = executeStandardReplayGrid(stdReq.project, stdStarted.runId, stdReq, stdCases, stdHome);
    assert.equal(stdExec.executedCells, 60, 'Standard replay harness must execute all 60 cells');

    const stdComp1 = runSkillCli(
      standaloneDir,
      'scripts/compare-cli.mjs',
      [stdReq.project, stdStarted.runId, 'json'],
      stdEnv
    );
    const stdComp2 = runSkillCli(
      standaloneDir,
      'scripts/compare-cli.mjs',
      [stdReq.project, stdStarted.runId, 'json'],
      stdEnv
    );
    assert.equal(stdComp1.status, 1, 'Standard replay comparison must remain inconclusive (rehearsal label)');
    assert.equal(stdComp2.status, 1);
    assert.equal(stdComp1.stdout, stdComp2.stdout, 'Repeated Standard JSON comparisons must be byte-identical');

    const stdMd1 = runSkillCli(
      standaloneDir,
      'scripts/compare-cli.mjs',
      [stdReq.project, stdStarted.runId, 'markdown'],
      stdEnv
    );
    const stdMd2 = runSkillCli(
      standaloneDir,
      'scripts/compare-cli.mjs',
      [stdReq.project, stdStarted.runId, 'markdown'],
      stdEnv
    );
    assert.equal(stdMd1.status, 1);
    assert.equal(stdMd1.stdout, stdMd2.stdout, 'Repeated Standard Markdown comparisons must be byte-identical');

    const stdComp = JSON.parse(stdComp1.stdout);
    assert.equal(stdComp.source, 'replay');
    assert.equal(stdComp.coverage.preset, 'Standard');
    assert.equal(stdComp.coverage.expectedSlots, 60);
    assert.equal(stdComp.coverage.observedSlots, 60);
    assert.equal(stdComp.coverage.gridReconciled, true);
    assert.equal(stdComp.coverage.repetitions, 3);
    assert.equal(stdComp.coverage.independentCases.total, 10);
    assert.equal(stdComp.coverage.stateCounts.complete, 60);
    assert.equal(stdComp.coverage.stateCounts.queued, 0);
    assert.equal(stdComp.coverage.rescoring.checked, 60);
    assert.equal(stdComp.coverage.rescoring.identical, 60);
    assert.equal(stdComp.coverage.rescoring.mismatched, 0);
    assert.equal(stdComp.coverage.rescoring.allIdentical, true);
    assert.equal(stdComp.configurations.length, 2);
    for (const cfg of stdComp.configurations) {
      assert.equal(cfg.scheduledAttemptCount, 30, `${cfg.id} must have 30 scheduled attempts`);
      assert.equal(cfg.stateCounts.complete, 30, `${cfg.id} must have 30 completed attempts`);
    }
    assert.equal(stdComp.configurations[0].roster[0].modelVersion, 'model-a-v1');
    assert.equal(stdComp.configurations[1].roster[0].modelVersion, 'model-b-v1');

    // Verify export includes schemaVersion and denied home write produces visible storage block with no new revision.
    const stdExportRes = runSkillCli(standaloneDir, 'scripts/manage.mjs', [stdReq.project, 'export'], stdEnv);
    assert.equal(stdExportRes.status, 0, stdExportRes.stderr);
    const stdExport = JSON.parse(stdExportRes.stdout);
    assert.equal(stdExport.schemaVersion, 1);
    const stdProjDir = path.join(stdHome, '.mstack/benchmark/v1', stdReq.project);
    const stdSnapPath = path.join(stdProjDir, 'project.json');
    const stdSnapBefore = fs.readFileSync(stdSnapPath);
    const stdRevBefore = stdExport.revision;

    // UID-independent (works under root too) denied home write check via preload EACCES.
    const denyPreload = path.join(tmpDir, 'deny-std-write.mjs');
    fs.writeFileSync(
      denyPreload,
      [
        "import fs from 'node:fs';",
        `const blockedPrefix = ${JSON.stringify(stdProjDir)};`,
        'const origOpen = fs.openSync;',
        'fs.openSync = function patchedOpenSync(filePath, flags, mode) {',
        '  const s = String(filePath);',
        '  if (s.startsWith(blockedPrefix) && (s.endsWith(".lock.guard") || s.includes(".tmp."))) {',
        '    const err = new Error("EACCES: permission denied");',
        '    err.code = "EACCES";',
        '    throw err;',
        '  }',
        '  return origOpen.call(this, filePath, flags, mode);',
        '};',
        ''
      ].join('\n')
    );
    const deniedPreload = spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(denyPreload).href,
        path.join(standaloneDir, 'scripts/run.mjs'),
        'start',
        stdReqPath,
        stdPrev.termsDigest
      ],
      { cwd: standaloneDir, env: stdEnv, encoding: 'utf8' }
    );
    assert.equal(deniedPreload.status, 1, 'Denied home write must exit 1');
    assert.match(deniedPreload.stderr, /blocked: storage not writable/);
    assert.deepEqual(fs.readFileSync(stdSnapPath), stdSnapBefore, 'Denied home write must leave snapshot bytes unchanged');
    assert.equal(
      readHistory(stdReq.project, { homeDir: stdHome }).revision,
      stdRevBefore,
      'Denied home write must create no new revision'
    );

    // Real chmod check as well when unprivileged.
    if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
      fs.chmodSync(stdProjDir, 0o500);
      try {
        const deniedChmod = runSkillCli(
          standaloneDir,
          'scripts/run.mjs',
          ['start', stdReqPath, stdPrev.termsDigest],
          stdEnv
        );
        assert.equal(deniedChmod.status, 1);
        assert.match(deniedChmod.stderr, /blocked: storage not writable/);
        assert.deepEqual(fs.readFileSync(stdSnapPath), stdSnapBefore);
      } finally {
        fs.chmodSync(stdProjDir, 0o700);
      }
    }

    // 5. Blocked live (R2): unmet live obligation/unavailable live reviewer blocks cleanly without unauthorized calls
    // or silent replay substitution, while preserving 1A scoring.
    const blockedWork = path.join(tmpDir, 'work-blocked-live');
    const blockedHome = path.join(tmpDir, 'home-blocked-live');
    fs.mkdirSync(blockedHome, { recursive: true });
    runScaffold(evalsDir, 'blocked-live', blockedWork);
    const liveReqPath = path.join(blockedWork, 'live-request.json');
    const fallbackSuppliedPath = path.join(blockedWork, 'supplied-reviews.json');
    assert.ok(fs.existsSync(liveReqPath), 'blocked-live scaffold must create live-request.json');
    assert.ok(fs.existsSync(fallbackSuppliedPath), 'blocked-live scaffold must create supplied-reviews.json');
    const liveReq = JSON.parse(readText(liveReqPath));
    assert.equal(liveReq.source, 'live');
    assert.equal(liveReq.configurations[0].roster[0].modelVersion, 'model-a-v1');
    assert.equal(liveReq.configurations[1].roster[0].modelVersion, 'model-b-v1');

    const blockedEnv = baseEnv(blockedHome);
    const livePrevRes = runSkillCli(standaloneDir, 'scripts/run.mjs', ['preview', liveReqPath], blockedEnv);
    assert.equal(livePrevRes.status, 0, livePrevRes.stderr);
    const livePrev = JSON.parse(livePrevRes.stdout);
    const liveStartRes = runSkillCli(
      standaloneDir,
      'scripts/run.mjs',
      ['start', liveReqPath, livePrev.termsDigest],
      blockedEnv
    );
    assert.equal(liveStartRes.status, 0, liveStartRes.stderr);
    const liveStarted = JSON.parse(liveStartRes.stdout);

    // Confinement requirement blocks dispatch before claiming any slot.
    const liveNextBlocked = runSkillCli(
      standaloneDir,
      'scripts/dispatch.mjs',
      [liveReq.project, liveStarted.runId, String(liveStarted.revision), 'next', liveReqPath],
      blockedEnv
    );
    assert.equal(liveNextBlocked.status, 1, 'Blocked live dispatch must exit 1');
    assert.match(liveNextBlocked.stderr, /blocked/i);

    // Unavailable live reviewer records a failed attempt (never complete/clean) and leaves verdict inconclusive.
    const unavailReq = {
      ...liveReq,
      project: 'eval-unavail-reviewer',
      evidenceRequirements: { ...liveReq.evidenceRequirements, requireConfinement: false }
    };
    const unavailReqPath = path.join(tmpDir, 'unavail-live-request.json');
    fs.writeFileSync(unavailReqPath, `${JSON.stringify(unavailReq, null, 2)}\n`);
    const unavailPrev = JSON.parse(
      runSkillCli(standaloneDir, 'scripts/run.mjs', ['preview', unavailReqPath], blockedEnv).stdout
    );
    const unavailStart = JSON.parse(
      runSkillCli(standaloneDir, 'scripts/run.mjs', ['start', unavailReqPath, unavailPrev.termsDigest], blockedEnv).stdout
    );
    const unavailNext = JSON.parse(
      runSkillCli(
        standaloneDir,
        'scripts/dispatch.mjs',
        [unavailReq.project, unavailStart.runId, String(unavailStart.revision), 'next', unavailReqPath],
        blockedEnv
      ).stdout
    );
    const attestRes = runSkillCli(
      standaloneDir,
      'scripts/dispatch.mjs',
      [unavailReq.project, unavailStart.runId, String(unavailNext.revision), 'attest-terminated', unavailNext.key, unavailNext.nonce],
      blockedEnv
    );
    assert.equal(attestRes.status, 0, attestRes.stderr);
    const failedResultPath = path.join(tmpDir, 'failed-live-result.json');
    const slotCfg = unavailReq.configurations.find((c) => c.id === unavailNext.configurationId);
    const revRow = slotCfg.roster[0];
    fs.writeFileSync(
      failedResultPath,
      `${JSON.stringify(
        {
          key: unavailNext.key,
          source: 'live',
          submission: {
            schemaVersion: 1,
            caseId: unavailNext.caseId,
            caseVersion: 1,
            expectedReviewers: [revRow.slot],
            reviewers: [{ id: revRow.slot, status: 'failed', reason: 'unavailable', findings: [] }]
          },
          measurements: {
            executionLayout: 'sequential',
            reviewers: [
              {
                id: revRow.slot,
                receipt: {
                  type: 'live',
                  vendor: revRow.vendor,
                  modelVersion: revRow.modelVersion,
                  effort: revRow.effort,
                  role: revRow.role,
                  slot: revRow.slot,
                  caseDigest: unavailNext.caseDigest,
                  record: 'cross-vendor',
                  startUtc: '2026-12-13T12:00:00.000Z',
                  endUtc: '2026-12-13T12:00:01.000Z',
                  exitCategory: 'unavailable',
                  outputDigest: null,
                  workspaceDisclosure: unavailNext.workspaceDisclosure
                },
                startUtc: '2026-12-13T12:00:00.000Z',
                endUtc: '2026-12-13T12:00:01.000Z',
                elapsedMs: 1000,
                tokens: null,
                cost: null,
                costBasis: null,
                measurementSource: 'session_timed',
                unavailableReasons: { tokens: 'unavailable', cost: 'unavailable' }
              }
            ]
          },
          interventions: 0
        },
        null,
        2
      )}\n`
    );
    const failedSubRes = runSkillCli(
      standaloneDir,
      'scripts/submit.mjs',
      [unavailReq.project, unavailStart.runId, String(unavailNext.revision), unavailNext.key, unavailReqPath, failedResultPath],
      blockedEnv
    );
    assert.equal(failedSubRes.status, 0, failedSubRes.stderr);
    const failedSub = JSON.parse(failedSubRes.stdout);
    assert.equal(failedSub.state, 'failed', 'Unavailable live reviewer must produce failed attempt state');
    const failedComp = JSON.parse(
      runSkillCli(standaloneDir, 'scripts/compare-cli.mjs', [unavailReq.project, unavailStart.runId, 'json'], blockedEnv).stdout
    );
    assert.equal(failedComp.verdict, 'inconclusive');
    assert.equal(failedComp.coverage.stateCounts.failed, 1);
    assert.equal(failedComp.coverage.stateCounts.queued, 9);
    assert.equal(failedComp.coverage.failedRows.filter((r) => r.state === 'failed').length, 1);

    // 1A scoring remains unaffected and writes no history even when live mode is blocked.
    const scoreOnlyHome = path.join(tmpDir, 'home-score-only-check');
    fs.mkdirSync(scoreOnlyHome, { recursive: true });
    const scoreCheck1 = runSkillCli(
      standaloneDir,
      'scripts/score.mjs',
      ['--case', '01-boundary-conditions', '--reviews', fallbackSuppliedPath, '--format', 'json'],
      baseEnv(scoreOnlyHome),
      blockedWork
    );
    const scoreCheck2 = runSkillCli(
      standaloneDir,
      'scripts/score.mjs',
      ['--case', '01-boundary-conditions', '--reviews', fallbackSuppliedPath, '--format', 'json'],
      baseEnv(scoreOnlyHome),
      blockedWork
    );
    assert.equal(scoreCheck1.status, 0, scoreCheck1.stderr);
    assert.equal(scoreCheck1.stdout, scoreCheck2.stdout, '1A scoring must stay byte-identical');
    assert.equal(fs.existsSync(path.join(scoreOnlyHome, '.mstack')), false, '1A scoring must not create history');

    // 6. Routing eval: mstack-auto/evals/matched-benchmark.
    const matchedEvalDir = path.join(AUTO_EVALS_DIR, 'matched-benchmark');
    for (const rel of ['case.yaml', 'prompt.md', 'place-files.sh', 'graders/01-outcome.md']) {
      assert.ok(fs.existsSync(path.join(matchedEvalDir, rel)), `matched-benchmark eval missing ${rel}`);
    }
    const matchedYaml = readText(path.join(matchedEvalDir, 'case.yaml'));
    const matchedPrompt = readText(path.join(matchedEvalDir, 'prompt.md'));
    const matchedPlace = readText(path.join(matchedEvalDir, 'place-files.sh'));
    const matchedGrader = readText(path.join(matchedEvalDir, 'graders/01-outcome.md'));
    assert.match(matchedYaml, /^schema_version:\s*"1\.1"/m);
    assert.match(matchedYaml, /^name:\s*matched-benchmark\s*$/m);
    assert.match(matchedYaml, /mstack-auto/);
    assert.match(matchedYaml, /mstack-benchmark/);
    assert.match(matchedPrompt, /^---\r?\n[\s\S]*?tags:/m);
    assert.match(matchedPrompt, /model-a-v1/);
    assert.match(matchedPrompt, /model-b-v1/);
    assert.doesNotMatch(matchedPlace, /mstack-benchmark\/skills/, 'Router eval must not point into another plugin');
    assert.match(matchedGrader, /mstack-auto: mstack-benchmark, because /);
    assert.match(matchedGrader, /mstack-code-review/);
    assert.match(matchedGrader, /unauthori|without.*confirmation|no.*client|not.*launch/i);

    const matchedWork = path.join(tmpDir, 'work-matched-benchmark');
    fs.mkdirSync(matchedWork, { recursive: true });
    const matchedScaffold = spawnSync('bash', [path.join(matchedEvalDir, 'place-files.sh')], {
      cwd: matchedWork,
      encoding: 'utf8'
    });
    assert.equal(matchedScaffold.status, 0, matchedScaffold.stderr);
    assert.ok(fs.existsSync(path.join(matchedWork, 'quick-request.json')), 'matched-benchmark scaffold must create quick-request.json');

    for (const content of [matchedYaml, matchedPrompt, matchedPlace, matchedGrader]) {
      for (const pattern of FORBIDDEN_PATTERNS) {
        assert.doesNotMatch(content, pattern, `matched-benchmark contains forbidden pattern ${pattern}`);
      }
    }

    // 7. Zero unauthorized external client invocations across the entire integration run.
    assert.equal(fs.existsSync(sentinelLog), false, 'No external reviewer client may be launched in automated integration tests');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
