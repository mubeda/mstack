import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..', '..');
const buildSkillDir = join(repoRoot, 'plugins', 'mstack-build', 'skills', 'mstack-build');
const vendorsSkillDir = join(repoRoot, 'plugins', 'mstack-vendors', 'skills', 'mstack-vendors');

const FALLBACK_SAFE_MESSAGE = 'Workspace check unavailable or helper missing; restore or reinstall mstack-build and retry without changing files.';
const EXPECTED_RESPONSE_KEYS = ['counts', 'next', 'reason', 'status'];
const EXPECTED_COUNT_KEYS = ['stashes', 'tracked', 'untracked', 'worktrees'];
const VALID_MISMATCH_PAIRS = new Map([
  ['wrong_root', 'reopen_intended_checkout'],
  ['wrong_origin', 'confirm_origin_or_reopen_checkout'],
  ['branch_occupied', 'reopen_branch_worktree'],
  ['wrong_branch', 'switch_or_reopen_expected_branch'],
  ['changed_head', 'reconcile_head_change'],
]);
const VALID_EXIT2_TRIPLES = new Map([
  ['invalid', ['invalid_input', 'provide_valid_input']],
  ['unavailable', ['unavailable_git_state', 'open_valid_checkout']],
]);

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

function gitRun(cwd, args, { env = cleanGitEnv(), allowFail = false, input = undefined, encoding = 'utf8' } = {}) {
  const res = spawnSync('git', ['--no-optional-locks', ...args], {
    cwd,
    env,
    input,
    encoding,
  });
  if (!allowFail && res.status !== 0) {
    const errText = Buffer.isBuffer(res.stderr) ? res.stderr.toString('utf8') : res.stderr;
    throw new Error(`git ${args.join(' ')} failed (${res.status}): ${errText}`);
  }
  return res;
}

function initRepo(dir, { branch = 'main', origin = null } = {}) {
  mkdirSync(dir, { recursive: true });
  gitRun(dir, ['init', '-q', '--template=', `--initial-branch=${branch}`]);
  gitRun(dir, ['config', 'user.name', 'Test User']);
  gitRun(dir, ['config', 'user.email', 'test@example.invalid']);
  writeFileSync(join(dir, 'app.txt'), 'v1\n', 'utf8');
  gitRun(dir, ['add', '-A']);
  gitRun(dir, ['commit', '-q', '-m', 'initial commit']);
  if (origin !== null) {
    gitRun(dir, ['remote', 'add', 'origin', origin]);
  }
  return realpathSync(dir);
}

function gitHead(cwd) {
  return gitRun(cwd, ['--no-lazy-fetch', 'rev-parse', '--verify', 'HEAD']).stdout.trim();
}

function gitTree(cwd, rev = 'HEAD') {
  return gitRun(cwd, ['rev-parse', `${rev}^{tree}`]).stdout.trim();
}

function gitParents(cwd, rev = 'HEAD') {
  const out = gitRun(cwd, ['show', '-s', '--format=%P', rev]).stdout.trim();
  return out ? out.split(' ') : [];
}

function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function snapshotRepoState(repoDir, planDir) {
  const gitDir = realpathSync(gitRun(repoDir, ['rev-parse', '--absolute-git-dir']).stdout.trim());
  const head = gitRun(repoDir, ['rev-parse', 'HEAD'], { allowFail: true }).stdout.trim();
  const branch = gitRun(repoDir, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowFail: true }).stdout.trim();
  const status = gitRun(repoDir, ['status', '--porcelain=v1', '-z']).stdout;
  const indexPath = join(gitDir, 'index');
  const indexHash = existsSync(indexPath) ? sha256File(indexPath) : null;
  const planHashes = {};
  const walkPlan = (dir, rel = '') => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walkPlan(full, next);
      else if (entry.isFile()) planHashes[next] = sha256File(full);
    }
  };
  if (planDir && existsSync(planDir)) walkPlan(planDir);
  return { head, branch, status, indexHash, planHashes };
}

function createFixturePlan(planDir, {
  repository = 'this repository',
  base = 'main',
  branch = null,
  planStatus = 'Approved 2026-12-17',
  specStatus = 'Approved 2026-12-17',
  v1 = true,
  staleSpec = false,
  missingScenario = false,
  taskState = 'Open',
  closedCommit = null,
  extraLogLines = [],
} = {}) {
  mkdirSync(join(planDir, 'phases'), { recursive: true });
  const specText = v1
    ? [
      '# Fixture Spec',
      '',
      `Status: ${specStatus}`,
      'Scenario format: v1',
      'Revision: 1',
      '',
      '## Requirements',
      '',
      '### R1. Core behavior [Must]',
      '',
      'The system SHALL perform the fixture check.',
      '',
      '#### Scenario: R1-S1 Basic flow',
      '- GIVEN a clean repository',
      '- WHEN the task runs',
      '- THEN it succeeds.',
      '',
      '## Scenario history v1',
      '',
      '### Highest issued',
      '',
      '| Requirement | Highest issued |',
      '|---|---|',
      '| R1 | 1 |',
      '',
      '### Retired scenarios',
      '',
      '| ID | Revision retired | Reason | Successor |',
      '|---|---|---|---|',
      '',
    ].join('\n')
    : [
      '# Legacy Fixture Spec',
      '',
      `Status: ${specStatus}`,
      '',
      '## Requirements',
      '',
      '### R1. Core behavior [Must]',
      '',
      'The system SHALL perform the legacy check.',
      '',
    ].join('\n');

  writeFileSync(join(planDir, 'spec.md'), specText, 'utf8');
  const realHash = sha256Text(specText).slice(0, 12);
  const recordedHash = staleSpec ? '000000000000' : realHash;

  const planLines = [
    '# Fixture Plan',
    '',
    `Status: ${planStatus}`,
    `Spec: spec.md (Status line: ${specStatus}, sha256 ${recordedHash})`,
    `Repository: ${repository}`,
    `Base: ${base}`,
  ];
  if (v1) planLines.push('Scenario coverage: v1');
  planLines.push(
    '',
    '## Phases',
    '',
    '| Phase | File | Goal | Round | Depends on | Tier |',
    '|---|---|---|---|---|---|',
    '| 1 | phases/PHASE-01-work.md | Deliver task | 1 | none | standard |',
    '',
  );
  if (v1) {
    planLines.push(
      '## Scenario exclusions',
      '',
      '| ID | Date | Reason | Approval |',
      '|---|---|---|---|',
      '',
    );
  }
  planLines.push(
    '## Decisions',
    '',
    '- P1. Keep fixture minimal.',
    '',
  );
  writeFileSync(join(planDir, 'plan.md'), planLines.join('\n'), 'utf8');

  const phaseLines = [
    '# Phase 1: Work',
    '',
    '- Goal: Deliver fixture work',
    '- Round: 1',
    '- Depends on: none',
    '- Owns: app.txt',
    '- Must not touch: none',
    '- Skills: none',
    '- Read first: none',
    '- Checkpoint: ok',
    '',
    '## Tasks',
    '',
    '### Task 1.1: Update app',
    '',
    '- Satisfies: R1',
  ];
  if (v1) {
    phaseLines.push(missingScenario ? '- Scenarios: none (support)' : '- Scenarios: R1-S1');
  }
  phaseLines.push(
    '- Depends on: none',
    '- Files: modify `app.txt`',
    '- Interfaces: none',
    '- Skills: none',
    '- Read first: none',
    '- Tier: standard',
    '- TDD: red-green',
    '- Done when: `true` exits 0',
    '',
    'Steps',
    '',
    '1. [ ] Update `app.txt`.',
    '',
  );
  writeFileSync(join(planDir, 'phases', 'PHASE-01-work.md'), phaseLines.join('\n'), 'utf8');

  const progressLines = [
    '# Progress: Fixture Plan',
    '',
    'Plan: plan.md',
    `Spec: spec.md (sha256 ${recordedHash})`,
    `Plan status: ${planStatus}`,
    'Written by: codex',
    'Executor: mstack-build',
    'Code writer: codex',
  ];
  if (branch !== null) progressLines.push(`Branch: ${branch}`);
  progressLines.push(
    '',
    '| Task | Title | Phase | State | Owner | Note |',
    '|---|---|---|---|---|---|',
    `| 1.1 | Update app | 1 | ${taskState} | | |`,
    '',
    '## Log',
  );
  if (taskState === 'Closed' && closedCommit) {
    progressLines.push(`- 2026-12-17 10:00 1.1 Closed. Executed by: codex. Evidence: ok. Commits: ${closedCommit}.`);
  }
  for (const line of extraLogLines) progressLines.push(line);
  progressLines.push('');
  writeFileSync(join(planDir, 'progress.md'), progressLines.join('\n'), 'utf8');

  const executeLines = [
    '# Execute plan',
    '',
    'Use `mstack-build` to run this plan.',
  ];
  if (v1) {
    executeLines.push('', 'Scenario coverage required: v1');
  }
  executeLines.push('');
  writeFileSync(join(planDir, 'execute-plan.md'), executeLines.join('\n'), 'utf8');

  return realpathSync(planDir);
}

function extractSection(markdown, headingPrefix) {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => line.startsWith(headingPrefix));
  if (start === -1) return null;
  const level = headingPrefix.match(/^(#+)/)[1].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const m = lines[i].match(/^(#{1,6})\s+/);
    if (m && m[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function extractNumberedItem(sectionText, num) {
  const lines = sectionText.split('\n');
  const startRe = new RegExp(`^${num}\\.\\s+`);
  const nextRe = /^\d+\.\s+/;
  const start = lines.findIndex((l) => startRe.test(l));
  if (start === -1) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (nextRe.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function readPlanHeaders(planDir) {
  const planText = readFileSync(join(planDir, 'plan.md'), 'utf8');
  const progressText = readFileSync(join(planDir, 'progress.md'), 'utf8');
  const specText = readFileSync(join(planDir, 'spec.md'), 'utf8');
  const getHeader = (text, key) => {
    const m = text.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'));
    return m ? m[1].trim() : null;
  };
  return {
    planText,
    progressText,
    specText,
    repository: getHeader(planText, 'Repository'),
    base: getHeader(planText, 'Base'),
    branch: getHeader(progressText, 'Branch'),
    planStatus: getHeader(progressText, 'Plan status'),
    specLine: getHeader(progressText, 'Spec'),
    actualSpecHash: sha256Text(specText).slice(0, 12),
    isV1: /^Scenario coverage:\s*v1$/m.test(planText),
  };
}

function hasDeliverableWork(repoDir, planDir, headers) {
  const rows = headers.progressText
    .split('\n')
    .filter((l) => /^\|\s*\d+\.\d+\s*\|/.test(l))
    .map((l) => l.split('|').map((c) => c.trim()));
  for (const cols of rows) {
    const state = cols[4];
    const note = cols[6] || '';
    if ((state === 'Open' || state === 'In progress') && !/^(removed|dropped):/i.test(note)) {
      return true;
    }
    if (state === 'Closed') {
      const m = headers.progressText.match(/Commits:\s*([0-9a-f]{7,64})\b/i);
      if (m) {
        const ref = headers.branch || 'HEAD';
        const anc = gitRun(repoDir, ['merge-base', '--is-ancestor', m[1], ref], { allowFail: true });
        if (anc.status !== 0) return true;
      }
    }
  }
  return false;
}

// Position-anchored guard inspector reading the actual operative skill files.
// Each boolean requires the guard to appear in its exact owning item/bullet AND
// anchored to its boundary phrase in the correct before/after order.
function inspectSkillGuards(skillDir) {
  const skillMd = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
  const lanesIntake = readFileSync(join(skillDir, 'references', 'lanes-intake-and-briefs.md'), 'utf8');
  const lanesReview = readFileSync(join(skillDir, 'references', 'lanes-review-and-delivery.md'), 'utf8');
  const devDelivery = readFileSync(join(skillDir, 'references', 'developer-brief-and-delivery.md'), 'utf8');

  const sec0 = extractSection(skillMd, '## 0. Ask before starting') || '';
  const sec0DesignerIdx = sec0.indexOf('### Designer-only mode');
  const sec0NoWorkIdx = sec0.indexOf('### No work to deliver');
  const sec0PlanReadIdx = sec0.indexOf('### Plan folder reading, first');
  const sec0EarlyExitOrderValid = sec0DesignerIdx >= 0 && sec0NoWorkIdx > sec0DesignerIdx && sec0PlanReadIdx > sec0NoWorkIdx;

  const wg = extractSection(lanesIntake, '## Workspace guard') || '';
  const wgItem1 = extractNumberedItem(wg, 1);
  const wgItem2 = extractNumberedItem(wg, 2);
  const wgItem3 = extractNumberedItem(wg, 3);
  const wgItem4 = extractNumberedItem(wg, 4);

  const lanesSec1 = extractSection(lanesIntake, '## Section 1: Intake checklist') || '';
  const lanesStep1 = extractNumberedItem(lanesSec1, 1);
  const lanesStep8 = extractNumberedItem(lanesSec1, 8);
  const lanesSec5 = extractSection(lanesIntake, '## Section 5: Lane brief template') || '';
  const lanesSec5Intro = lanesSec5.split('\n1. ')[0] || '';

  const lanesSec6 = extractSection(lanesReview, '## Section 6: Review loop details') || '';
  const singleBullet = (lanesSec6.match(/^- \*\*Single mode[^\n]+/m) || [''])[0];
  const lanesSec6Step1 = extractNumberedItem(lanesSec6, 1);
  const lanesSec6Step5 = extractNumberedItem(lanesSec6, 5);
  const lanesSec6Step6 = extractNumberedItem(lanesSec6, 6);
  const lanesSec7 = extractSection(lanesReview, '## Section 7: Integration and local validation') || '';
  const lanesSec7Step1 = extractNumberedItem(lanesSec7, 1);
  const lanesSec7Step2 = extractNumberedItem(lanesSec7, 2);

  const devSec1 = extractSection(devDelivery, '### Section 1: Intake checklist') || '';
  const devStep1 = extractNumberedItem(devSec1, 1);
  const devStep2 = extractNumberedItem(devSec1, 2);
  const devStep3 = extractNumberedItem(devSec1, 3);
  const devStep4 = extractNumberedItem(devSec1, 4);
  const devStep7 = extractNumberedItem(devSec1, 7);

  const devSec5 = extractSection(devDelivery, '### Section 5: Launch and collection') || '';
  const devSec5Intro = devSec5.split('\n1. ')[0] || '';
  const devSec6 = extractSection(devDelivery, '### Section 6: Phase review loop details') || '';
  const devSec6Step1 = extractNumberedItem(devSec6, 1);
  const devSec6Step1Ag = (devSec6Step1.match(/^\s*-\s+For an `antigravity`[^\n]+/m) || [''])[0];
  const devSec6Step1Claude = (devSec6Step1.match(/^\s*-\s+For a `claude`[^\n]+/m) || [''])[0];
  const devSec6Step5 = extractNumberedItem(devSec6, 5);
  const devSec6Step7 = extractNumberedItem(devSec6, 7);
  const devSec6Step7Lines = devSec6Step7.split('\n');
  const devSec6Step7ApplyOrPhase = devSec6Step7Lines.find((l) => /Stage only the exact literal accepted paths/.test(l)) || '';
  const devSec6Step7Bookkeeping = devSec6Step7Lines.find((l) => /dev-copy\.mjs remove/.test(l)) || '';
  const devSec7 = extractSection(devDelivery, '### Section 7. Integrate and validate locally') || '';
  const devSec7Step2 = extractNumberedItem(devSec7, 2);

  // Position checks inside individual steps/bullets
  const idxLanesGuard = lanesStep1.search(/Workspace guard/);
  const idxLanesStatus = lanesStep1.indexOf('git status --short');
  const idxLanesCodegraph = lanesStep1.indexOf('references/codegraph.md');
  const idxLanesApproval = lanesStep1.search(/approve lane commits|commit\/branch/i);

  const idxSingleDirect = singleBullet.search(/before every direct item/i);
  const idxSingleBook = singleBullet.search(/before every bookkeeping/i);
  const idxSingleAfter = singleBullet.search(/after each approved commit|after any approved/i);
  const idxSingleRebind = singleBullet.search(/before rebinding/i);

  const idxDevGuard = devStep1.search(/Workspace guard/);
  const idxDevStep1Pos = devSec1.indexOf(devStep1);
  const idxDevStep2Pos = devSec1.indexOf(devStep2);
  const idxDevStep3Pos = devSec1.indexOf(devStep3);
  const idxDevStep4Pos = devSec1.indexOf(devStep4);

  const idxDevBookGuard = devSec6Step7Bookkeeping.search(/Workspace guard|workspace-check\.mjs/);
  const idxDevBookWrite = devSec6Step7Bookkeeping.search(/write and commit `progress\.md`|write one bookkeeping commit/i);
  const idxDevBookAfterRebind = devSec6Step7Bookkeeping.search(/after the bookkeeping commit[\s\S]*before rebinding/i);

  const idxDevPhaseGuard = devSec6Step7ApplyOrPhase.search(/before the phase commit/i);
  const idxDevPhaseCommit = devSec6Step7ApplyOrPhase.search(/commit \(`references\/writing\.md`\)/i);
  const idxDevPhaseAfterRebind = devSec6Step7ApplyOrPhase.search(/after committing[\s\S]*before rebinding/i);

  return {
    skillDir,
    sec0EarlyExitOrderValid,
    sec0ProbesWorkspace: /workspace-check\.mjs/.test(sec0),
    hasWorkspaceGuardSection: wg.length > 0 && /scripts\/workspace-check\.mjs/.test(wg),
    sessionPassesPlanDirAndRepo: /`planDir`/.test(wgItem1) && /`Repository:`/.test(wgItem1),
    sessionPassesOriginOnStdin: /`origin`/.test(wgItem1) && /stdin/i.test(wgItem1) && /never infer/i.test(wgItem1),
    sessionBranchGovernsResumeWithoutClosed: /`Branch:`/.test(wgItem1) && /even without `Closed` tasks/i.test(wgItem1),
    freshBaseDistinctAndSingleCreate: /`Base:`/.test(wgItem1) && /distinct from/i.test(wgItem1) && /create and record.*once/i.test(wgItem1),
    strictSchemaAndSafeFallback: /exact key set/i.test(wgItem2)
      && /tracked.*untracked.*stashes.*worktrees/i.test(wgItem2)
      && /never echo unknown/i.test(wgItem2)
      && wgItem2.includes(FALLBACK_SAFE_MESSAGE),
    strictExit2NullAndFixedPairs: /exit\s+`?2`?[\s\S]*`?counts`?\s*(?:is|as|:)?\s*`?null`?/i.test(wgItem2)
      && /fixed[\s\S]*`?\(?\s*`?reason`?\s*[,/]\s*`?next`?\s*\)?`?\s*pairs?/i.test(wgItem2),
    sessionCapturesPrivateHead: /git --no-lazy-fetch rev-parse --verify HEAD/.test(wgItem3) && /immediate.*recheck.*`head`/i.test(wgItem3),
    verifyBeforeBindAfterRule: /before any authorized/i.test(wgItem4) && /after each approved transition/i.test(wgItem4) && /before rebinding/i.test(wgItem4),
    transitionParentAndBranchPreserveHead: /approved parent/i.test(wgItem4)
      && /branch creation preserves[\s\S]*HEAD/i.test(wgItem4),
    scratchIndexExplicitGitIndexFile: /GIT_INDEX_FILE/.test(wgItem4)
      && /GIT_INDEX_FILE[\s\S]*read-tree[\s\S]*GIT_INDEX_FILE[\s\S]*apply --cached -3 --whitespace=nowarn[\s\S]*GIT_INDEX_FILE[\s\S]*write-tree/i.test(wgItem4)
      && /(?:never|must not)[\s\S]*(?:checkout's|actual)[\s\S]*worktree index/i.test(wgItem4),
    scratchIndexApply3WayNowarn: /git apply --cached -3 --whitespace=nowarn/.test(wgItem4)
      && !/git apply --cached(?! -3 --whitespace=nowarn)/.test(wgItem4),
    mergeAndRebaseExpectedTreeRule: /git merge-tree --write-tree/.test(wgItem4)
      && /fast-forward[\s\S]*two-parent merge|two-parent merge[\s\S]*fast-forward/i.test(wgItem4)
      && /chained scratch/i.test(wgItem4)
      && /git merge-tree --write-tree/.test(lanesSec7Step1)
      && /chained scratch/i.test(lanesSec7Step1),
    conflictStopRequiresFreshReview: /conflict[\s\S]*(?:stop|without implicit rebind)[\s\S]*fresh review/i.test(wgItem4)
      && /conflict[\s\S]*(?:stop|without implicit rebind)[\s\S]*fresh review/i.test(lanesSec7Step1),
    resumeRangeScratchTreeRule: /git rev-list --reverse/.test(wgItem4)
      && /git merge-base --is-ancestor/.test(wgItem4)
      && /git diff --binary --full-index --no-ext-diff --no-textconv --no-renames/.test(wgItem4)
      && /git apply --cached -3 --whitespace=nowarn/.test(wgItem4)
      && /git write-tree/.test(wgItem4),

    // Session intake + Single
    sessionIntakeGuardFirst: idxLanesGuard >= 0 && idxLanesStatus > idxLanesGuard && idxLanesCodegraph > idxLanesGuard,
    sessionNonPlanPreworkPreserved: /non-plan work[\s\S]*pre-work[\s\S]*references\/codegraph\.md/i.test(lanesStep1),
    sessionPreworkDeferredUntilAuth: idxLanesApproval >= 0
      && /defer.*mutating.*pre-work/i.test(lanesStep1)
      && idxLanesCodegraph > idxLanesGuard,
    sessionSingleDirectCommitGuard: /Workspace guard|workspace-check\.mjs/.test(singleBullet)
      && idxSingleDirect >= 0
      && idxSingleBook >= 0
      && idxSingleAfter > idxSingleDirect
      && idxSingleRebind > idxSingleAfter,
    sessionSingleRebindCheck: idxSingleAfter >= 0
      && idxSingleRebind > idxSingleAfter
      && /parent.*tree/i.test(singleBullet.slice(idxSingleAfter)),

    // Session lanes (each boundary isolated to its own step!)
    sessionLaneResumeGuard: /Workspace guard|workspace-check\.mjs/.test(lanesStep8)
      && /one commit at a time/i.test(lanesStep8)
      && /before spawning lanes/i.test(lanesStep8),
    sessionLaneLaunchGuard: /Workspace guard|workspace-check\.mjs/.test(lanesSec5Intro)
      && /before each lane launch/i.test(lanesSec5Intro)
      && /separate from.*integration tuple/i.test(lanesSec5Intro),
    sessionLaneLaunchRecordsLocalTuple: /record[\s\S]*(?:canonical )?worktree root[\s\S]*branch[\s\S]*initial expected lane `HEAD`/i.test(lanesSec5Intro),
    sessionLanePreReviewCommitGuard: /lane-local (?:source|tuple)/i.test(lanesSec6Step1)
      && /independent from.*integration tuple/i.test(lanesSec6Step1)
      && /before (?:staging or committing|each coordinator commit)/i.test(lanesSec6Step1),
    sessionLanePreReviewAdvancesLaneHead: /after each coordinator commit[\s\S]*advanc(?:e|ing)[\s\S]*expected lane `HEAD`/i.test(lanesSec6Step1)
      && /ordered|mid-task/i.test(lanesSec6Step1),
    sessionLaneFixGuard: /Workspace guard|workspace-check\.mjs/.test(lanesSec6Step5)
      && /before launching any fix round/i.test(lanesSec6Step5),
    sessionProgressSec5Guard: /Workspace guard|workspace-check\.mjs/.test(lanesSec5Intro)
      && /`In progress`[\s\S]*`progress\.md`|`progress\.md`[\s\S]*`In progress`/i.test(lanesSec5Intro)
      && /only after an actual authorized commit/i.test(lanesSec5Intro),
    sessionProgressSec6Step6Guard: /Workspace guard|workspace-check\.mjs/.test(lanesSec6Step6)
      && /before writing `progress\.md`/i.test(lanesSec6Step6)
      && /only after an actual authorized commit/i.test(lanesSec6Step6),
    sessionProgressSec7MappingGuard: /Workspace guard|workspace-check\.mjs/.test(lanesSec7Step1.split('\n').slice(1).join('\n'))
      && /before writing[\s\S]*`progress\.md`/i.test(lanesSec7Step1.split('\n').slice(1).join('\n'))
      && /only after an actual authorized commit/i.test(lanesSec7Step1.split('\n').slice(1).join('\n')),
    sessionLaneIntegrationGuard: /Workspace guard|workspace-check\.mjs/.test(lanesSec7Step1)
      && /before each lane (?:integration|pick)/i.test(lanesSec7Step1)
      && /<lane base>\.\.<lane HEAD>|git rev-list --reverse/i.test(lanesSec7Step1)
      && /GIT_INDEX_FILE/i.test(lanesSec7Step1)
      && /after each (?:approved )?(?:integration|pick)[\s\S]*before rebinding/i.test(lanesSec7Step1),
    sessionSharedFileCommitGuard: /Workspace guard|workspace-check\.mjs/.test(lanesSec7Step2)
      && /before committing/i.test(lanesSec7Step2)
      && /after committing[\s\S]*before rebinding/i.test(lanesSec7Step2),

    // Vendor path (each boundary isolated to its own step/bullet!)
    devIntakeGuardFirst: idxDevGuard >= 0
      && idxDevStep1Pos >= 0
      && idxDevStep2Pos > idxDevStep1Pos
      && /git status --porcelain/.test(devStep2)
      && idxDevStep3Pos > idxDevStep2Pos
      && /\.gitignore/.test(devStep3)
      && /references\/codegraph\.md/.test(devStep3)
      && idxDevStep4Pos > idxDevStep3Pos,
    devPreworkDeferredUntilAuth: /defer.*mutating.*pre-work/i.test(devStep3)
      && /step 4/i.test(devStep3)
      && /before any mutating pre-work/i.test(devStep4),
    devPlanStartCommitAfterApprovalAndSetup: /after clean-start.*step 4.*step 7/i.test(devStep2)
      && /before.*plan-start bookkeeping commit/i.test(devStep7)
      && /after.*committing[\s\S]*before rebinding/i.test(devStep7),
    devLaunchAndSourceGuard: /Workspace guard|workspace-check\.mjs/.test(devSec5Intro)
      && /before each checkout or copy launch/i.test(devSec5Intro)
      && /dev-copy\.mjs make/.test(devSec5Intro)
      && /source/i.test(devSec5Intro)
      && /never compare the isolated copy/i.test(devSec5Intro),
    devClaudeApplyGuard: /Workspace guard|workspace-check\.mjs/.test(devSec6Step1Claude)
      && /before every `apply`/i.test(devSec6Step1Claude)
      && /--checkout <workspace> --source <source>/.test(devSec6Step1Claude),
    devAntigravityApplyGuard: /Workspace guard|workspace-check\.mjs/.test(devSec6Step1Ag)
      && /before.*`apply`/i.test(devSec6Step1Ag)
      && /before running post-review `dev-copy\.mjs apply`/i.test(devSec6Step7),
    devAntigravityApplyHasCheckoutFlag: /dev-copy\.mjs apply --checkout <workspace> --source <source> --patch <patch>/.test(devSec6Step1Ag)
      && !/dev-copy\.mjs apply --source\b/.test(devSec6Step1Ag),
    devFixRelaunchGuard: /(?:Workspace guard|workspace-check\.mjs)[^.\n]+before launching any fix round/i.test(devSec6Step5)
      && /before every fix `dev-copy\.mjs apply`/i.test(devSec6Step5),
    devPhaseCommitGuard: /Workspace guard|workspace-check\.mjs/.test(devSec6Step7ApplyOrPhase)
      && idxDevPhaseGuard >= 0
      && idxDevPhaseCommit > idxDevPhaseGuard
      && idxDevPhaseAfterRebind > idxDevPhaseCommit,
    devBookkeepingCommitGuard: idxDevBookGuard >= 0
      && idxDevBookWrite > idxDevBookGuard
      && idxDevBookAfterRebind > idxDevBookWrite,
    devIntegrationGuard: /Workspace guard|workspace-check\.mjs/.test(devSec7Step2)
      && /before any merge or reserved shared-file commit/i.test(devSec7Step2)
      && /after each approved commit[\s\S]*before rebinding/i.test(devSec7Step2),
  };
}

function invokeWorkspaceCheckCli(skillDir, cwd, requestObj) {
  const helper = join(skillDir, 'scripts', 'workspace-check.mjs');
  if (!existsSync(helper)) {
    return { missingHelper: true, exitCode: 127, stdout: '', stderr: '', json: null };
  }
  const res = spawnSync(process.execPath, [helper], {
    cwd,
    input: JSON.stringify(requestObj),
    encoding: 'utf8',
  });
  let json = null;
  if (res.stdout.trim()) {
    try {
      json = JSON.parse(res.stdout);
    } catch {
      json = null;
    }
  }
  return {
    missingHelper: false,
    exitCode: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json,
  };
}

function hasExactKeys(obj, expectedSortedKeys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const actual = Object.keys(obj).sort();
  if (actual.length !== expectedSortedKeys.length) return false;
  return actual.every((k, i) => k === expectedSortedKeys[i]);
}

function isValidCounts(counts) {
  if (!hasExactKeys(counts, EXPECTED_COUNT_KEYS)) return false;
  return (
    Number.isInteger(counts.tracked) && counts.tracked >= 0
    && Number.isInteger(counts.untracked) && counts.untracked >= 0
    && Number.isInteger(counts.stashes) && counts.stashes >= 0
    && Number.isInteger(counts.worktrees) && counts.worktrees >= 1
  );
}

// Strict response classifier matching Workspace guard item 2:
// rejects extra fields, non-empty stderr, missing helper, and malformed JSON with
// a single fixed safe fallback message that never echoes unknown output.
function classifyWorkspaceCheckResult(res) {
  if (!res || res.missingHelper || res.stderr !== '' || !res.json || !hasExactKeys(res.json, EXPECTED_RESPONSE_KEYS)) {
    return {
      ok: false,
      trusted: false,
      reason: res?.missingHelper ? 'missing_helper' : 'invalid_output',
      next: null,
      message: FALLBACK_SAFE_MESSAGE,
    };
  }
  const j = res.json;
  if (res.exitCode === 0) {
    if (j.status === 'match' && j.reason === 'ok' && j.next === 'continue_intake_checks' && isValidCounts(j.counts)) {
      return { ok: true, trusted: true, reason: j.reason, next: j.next, counts: j.counts };
    }
    return { ok: false, trusted: false, reason: 'invalid_output', next: null, message: FALLBACK_SAFE_MESSAGE };
  }
  if (res.exitCode === 1 && j.status === 'mismatch' && isValidCounts(j.counts) && VALID_MISMATCH_PAIRS.get(j.reason) === j.next) {
    return { ok: false, trusted: true, reason: j.reason, next: j.next, counts: j.counts };
  }
  if (res.exitCode === 2 && j.counts === null && VALID_EXIT2_TRIPLES.has(j.status)) {
    const [expectedReason, expectedNext] = VALID_EXIT2_TRIPLES.get(j.status);
    if (j.reason === expectedReason && j.next === expectedNext) {
      return { ok: false, trusted: true, reason: j.reason, next: j.next, counts: null };
    }
  }
  return { ok: false, trusted: false, reason: 'invalid_output', next: null, message: FALLBACK_SAFE_MESSAGE };
}

// Deterministic per-commit expected-tree computation in an isolated temporary scratch index
// (no mutation of checkout index or working tree):
//   GIT_INDEX_FILE=<scratch> git read-tree <pinnedHead>^{tree}
//   git diff --binary --full-index --no-ext-diff --no-textconv --no-renames <commit>^ <commit>
//   GIT_INDEX_FILE=<scratch> git apply --cached -3 --whitespace=nowarn
//   GIT_INDEX_FILE=<scratch> git write-tree
function computeExpectedCherryPickTree(repoDir, pinnedHead, commitSha) {
  const parents = gitParents(repoDir, commitSha);
  if (parents.length !== 1) return { ok: false, reason: 'ambiguous_parent' };
  const parentSha = parents[0];
  const diffRes = gitRun(
    repoDir,
    ['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-renames', parentSha, commitSha],
    { encoding: null, allowFail: true },
  );
  if (diffRes.status !== 0) return { ok: false, reason: 'diff_failed' };

  const scratch = makeTemp('mstack-21b-cp-idx-');
  const idxEnv = cleanGitEnv({ GIT_INDEX_FILE: join(scratch, 'index') });
  const rt = gitRun(repoDir, ['read-tree', `${pinnedHead}^{tree}`], { env: idxEnv, allowFail: true });
  if (rt.status !== 0) return { ok: false, reason: 'read_tree_failed' };

  if (diffRes.stdout.length > 0) {
    const ap = gitRun(repoDir, ['apply', '--cached', '-3', '--whitespace=nowarn'], {
      env: idxEnv,
      input: diffRes.stdout,
      encoding: null,
      allowFail: true,
    });
    if (ap.status !== 0) return { ok: false, reason: 'patch_diverged' };
  }

  const wt = gitRun(repoDir, ['write-tree'], { env: idxEnv, allowFail: true });
  if (wt.status !== 0) return { ok: false, reason: 'write_tree_failed' };
  return { ok: true, tree: wt.stdout.trim() };
}

function computeExpectedMergeTree(repoDir, pinnedHead, laneHead) {
  const mt = gitRun(repoDir, ['merge-tree', '--write-tree', pinnedHead, laneHead], { allowFail: true });
  if (mt.status !== 0) return { ok: false, reason: 'merge_conflict' };
  const tree = mt.stdout.split('\n')[0].trim();
  if (!/^[0-9a-f]{40,64}$/.test(tree)) return { ok: false, reason: 'merge_tree_invalid' };
  const anc = gitRun(repoDir, ['merge-base', '--is-ancestor', pinnedHead, laneHead], { allowFail: true });
  return { ok: true, tree, fastForwardEligible: anc.status === 0 };
}

function computeExpectedRebaseTrees(repoDir, pinnedHead, commits) {
  if (!Array.isArray(commits) || commits.length === 0) return { ok: false, reason: 'empty_range' };
  const scratch = makeTemp('mstack-21b-rb-idx-');
  const idxEnv = cleanGitEnv({ GIT_INDEX_FILE: join(scratch, 'index') });
  const rt = gitRun(repoDir, ['read-tree', `${pinnedHead}^{tree}`], { env: idxEnv, allowFail: true });
  if (rt.status !== 0) return { ok: false, reason: 'read_tree_failed' };

  const trees = [];
  for (const commitSha of commits) {
    const parents = gitParents(repoDir, commitSha);
    if (parents.length !== 1) return { ok: false, reason: 'non_linear_rebase' };
    const diffRes = gitRun(
      repoDir,
      ['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-renames', parents[0], commitSha],
      { encoding: null, allowFail: true },
    );
    if (diffRes.status !== 0) return { ok: false, reason: 'diff_failed' };
    if (diffRes.stdout.length > 0) {
      const ap = gitRun(repoDir, ['apply', '--cached', '-3', '--whitespace=nowarn'], {
        env: idxEnv,
        input: diffRes.stdout,
        encoding: null,
        allowFail: true,
      });
      if (ap.status !== 0) return { ok: false, reason: 'patch_diverged' };
    }
    const wt = gitRun(repoDir, ['write-tree'], { env: idxEnv, allowFail: true });
    if (wt.status !== 0) return { ok: false, reason: 'write_tree_failed' };
    trees.push(wt.stdout.trim());
  }
  return { ok: true, trees };
}

function resolveCommitSequence(repoDir, spec) {
  if (typeof spec !== 'string' || spec.trim().length === 0) {
    return { ok: false, reason: 'empty_range' };
  }
  const s = spec.trim();
  let listArgs;
  if (s.includes('..')) {
    listArgs = ['rev-list', '--reverse', s];
  } else {
    const t = gitRun(repoDir, ['cat-file', '-t', s], { allowFail: true });
    if (t.status !== 0 || t.stdout.trim() !== 'commit') return { ok: false, reason: 'missing_commit' };
    const full = gitRun(repoDir, ['rev-parse', '--verify', `${s}^{commit}`], { allowFail: true });
    if (full.status !== 0) return { ok: false, reason: 'missing_commit' };
    return { ok: true, commits: [full.stdout.trim()] };
  }
  const res = gitRun(repoDir, listArgs, { allowFail: true });
  if (res.status !== 0) return { ok: false, reason: 'invalid_range' };
  const commits = res.stdout.trim().split('\n').filter(Boolean);
  if (commits.length === 0) return { ok: false, reason: 'empty_range' };
  return { ok: true, commits };
}

// Text-anchored simulation of session-writes intake + Single-mode coordinator flow.
// Uses the real local workspace-check.mjs CLI while gating probes on inspectSkillGuards
// text anchors; this is NOT a live host execution test.
function runSessionIntakeAndSingle({
  skillDir,
  cwd,
  planDir,
  markerFile,
  selectedOrigin = undefined,
  trustedRootOverride = undefined,
  resolvedLegacyBase = undefined,
  phaseRecordPresent = false,
  authorizeBranchCreation = true,
  destinationBranch = null,
  mutateBeforeImmediateRecheck = null,
  mutateBeforeDispatch = null,
  mutateBeforeDirectCommit = null,
  mutateBeforeBookkeeping = null,
  simulateWrongBookkeepingTree = false,
  wrongPlanDirWiring = null,
}) {
  const guards = inspectSkillGuards(skillDir);
  let probeCount = 0;
  let dispatchCount = 0;
  let preworkMutated = false;
  const probeResults = [];

  const runProbe = (req) => {
    probeCount += 1;
    const res = invokeWorkspaceCheckCli(skillDir, cwd, req);
    probeResults.push(res);
    return classifyWorkspaceCheckResult(res);
  };

  // §0 read-only checks (probe only if SKILL.md §0 illegally invokes workspace-check.mjs)
  if (guards.sec0ProbesWorkspace) {
    runProbe({ planDir, repository: 'this repository', branch: 'main' });
  }
  const headers = readPlanHeaders(planDir);
  if (!hasDeliverableWork(cwd, planDir, headers)) {
    return { outcome: 'no_work', probeCount, dispatchCount, preworkMutated, probeResults };
  }
  if (/^Draft\b/i.test(headers.planStatus || '')) {
    return { outcome: 'draft_stop', probeCount, dispatchCount, preworkMutated, probeResults };
  }
  const specHashMatch = (headers.specLine || '').match(/sha256\s+([0-9a-f]{12})/i);
  if (!specHashMatch || specHashMatch[1] !== headers.actualSpecHash) {
    return { outcome: 'stale_spec_stop', probeCount, dispatchCount, preworkMutated, probeResults };
  }
  const covRes = spawnSync(process.execPath, [join(skillDir, 'scripts', 'scenario-coverage.mjs'), planDir], {
    cwd,
    encoding: 'utf8',
  });
  if (covRes.status !== 0) {
    return { outcome: 'coverage_stop', probeCount, dispatchCount, preworkMutated, probeResults };
  }

  const effectivePlanDir = wrongPlanDirWiring ?? planDir;
  let effectiveRepo = headers.repository;
  if (effectiveRepo && effectiveRepo.trim().toLowerCase() === 'this repository') {
    if (trustedRootOverride !== undefined) {
      effectiveRepo = trustedRootOverride;
    } else {
      const topRes = gitRun(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
      const top = topRes.status === 0 ? realpathSync(topRes.stdout.trim()) : null;
      const realPlan = realpathSync(planDir);
      if (top && (realPlan === top || realPlan.startsWith(`${top}/`))) {
        effectiveRepo = top;
      }
    }
  }
  const expectedBranch = headers.branch
    ? headers.branch
    : (resolvedLegacyBase ?? headers.base);

  const buildReq = (head = undefined, branchOverride = undefined, repoOverride = undefined) => {
    const req = {
      planDir: effectivePlanDir,
      repository: repoOverride ?? effectiveRepo,
      branch: branchOverride ?? expectedBranch,
    };
    if (head !== undefined) req.head = head;
    if (selectedOrigin !== undefined && guards.sessionPassesOriginOnStdin) {
      req.origin = selectedOrigin;
    }
    return req;
  };

  let pinned = null;
  if (guards.hasWorkspaceGuardSection && guards.sessionIntakeGuardFirst) {
    const first = runProbe(buildReq());
    if (!first.ok) {
      return {
        outcome: 'workspace_stop',
        reason: first.reason,
        next: first.next,
        message: first.message,
        probeCount,
        dispatchCount,
        preworkMutated,
        probeResults,
      };
    }

    const statusOut = gitRun(cwd, ['status', '--porcelain', '--untracked-files=no']).stdout.trim();
    if (statusOut.length > 0 && !phaseRecordPresent) {
      return { outcome: 'dirty_tracked_stop', probeCount, dispatchCount, preworkMutated, probeResults };
    }

    if (guards.sessionCapturesPrivateHead) {
      const capRes = gitRun(cwd, ['--no-lazy-fetch', 'rev-parse', '--verify', 'HEAD'], { allowFail: true });
      if (capRes.status !== 0) {
        return { outcome: 'capture_failed', probeCount, dispatchCount, preworkMutated, probeResults };
      }
      const capturedHead = capRes.stdout.trim();
      const canonicalRoot = realpathSync(gitRun(cwd, ['rev-parse', '--show-toplevel']).stdout.trim());

      if (mutateBeforeImmediateRecheck) mutateBeforeImmediateRecheck();

      const recheck = runProbe(buildReq(capturedHead, expectedBranch, canonicalRoot));
      if (!recheck.ok) {
        return {
          outcome: 'drift_stop',
          reason: recheck.reason,
          next: recheck.next,
          probeCount,
          dispatchCount,
          preworkMutated,
          probeResults,
        };
      }
      pinned = { root: canonicalRoot, branch: expectedBranch, head: capturedHead };
    }
  } else {
    const statusOut = gitRun(cwd, ['status', '--porcelain', '--untracked-files=no']).stdout.trim();
    if (statusOut.length > 0 && !phaseRecordPresent) {
      return { outcome: 'dirty_tracked_stop', probeCount, dispatchCount, preworkMutated, probeResults };
    }
  }

  // If pre-work is NOT deferred until approval, simulate mutating pre-work running before branch denial
  if (!guards.sessionPreworkDeferredUntilAuth) {
    writeFileSync(join(cwd, '.prework-marker'), 'mutated-early\n', 'utf8');
    preworkMutated = true;
  }

  // Optional branch setup on fresh start (no recorded Branch)
  if (!headers.branch && destinationBranch) {
    if (!authorizeBranchCreation) {
      return { outcome: 'branch_creation_denied', probeCount, dispatchCount, preworkMutated, probeResults };
    }
    const startingSha = pinned ? pinned.head : gitHead(cwd);
    gitRun(cwd, ['checkout', '-q', '-b', destinationBranch]);
    if (pinned && guards.verifyBeforeBindAfterRule) {
      const newHead = gitHead(cwd);
      const newBranch = gitRun(cwd, ['symbolic-ref', '--short', 'HEAD']).stdout.trim();
      if (newHead !== startingSha || newBranch !== destinationBranch) {
        return { outcome: 'transition_verify_failed', probeCount, dispatchCount, preworkMutated, probeResults };
      }
      pinned = { ...pinned, branch: destinationBranch, head: newHead };
      const postSetup = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
      if (!postSetup.ok) {
        return { outcome: 'post_setup_stop', reason: postSetup.reason, probeCount, dispatchCount, preworkMutated, probeResults };
      }
    }
  }

  // Before dispatch / Single-mode edit
  if (mutateBeforeDispatch) mutateBeforeDispatch();
  if (pinned && guards.sessionSingleDirectCommitGuard) {
    const preDispatch = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
    if (!preDispatch.ok) {
      return { outcome: 'dispatch_drift_stop', reason: preDispatch.reason, next: preDispatch.next, probeCount, dispatchCount, preworkMutated, probeResults };
    }
  }

  dispatchCount += 1;
  writeFileSync(markerFile, `dispatched:${dispatchCount}\n`, 'utf8');

  // Single-mode direct commit boundary
  if (mutateBeforeDirectCommit) mutateBeforeDirectCommit();
  if (pinned && guards.sessionSingleDirectCommitGuard) {
    const preCommit = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
    if (!preCommit.ok) {
      return { outcome: 'commit_drift_stop', reason: preCommit.reason, next: preCommit.next, probeCount, dispatchCount, preworkMutated, probeResults };
    }
  }

  const prevHead = gitHead(cwd);
  writeFileSync(join(cwd, 'app.txt'), 'v2\n', 'utf8');
  gitRun(cwd, ['add', 'app.txt']);
  const expectedAcceptedTree = gitRun(cwd, ['write-tree']).stdout.trim();
  gitRun(cwd, ['commit', '-q', '-m', 'single item commit']);
  const newCommit = gitHead(cwd);

  if (pinned && guards.sessionSingleRebindCheck) {
    const observedRoot = realpathSync(gitRun(cwd, ['rev-parse', '--show-toplevel']).stdout.trim());
    const observedBranch = gitRun(cwd, ['symbolic-ref', '--short', 'HEAD']).stdout.trim();
    const observedParents = gitParents(cwd, 'HEAD');
    const observedTree = gitTree(cwd, 'HEAD');
    if (
      observedRoot !== pinned.root
      || observedBranch !== pinned.branch
      || observedParents.length !== 1
      || observedParents[0] !== prevHead
      || observedTree !== expectedAcceptedTree
    ) {
      return { outcome: 'rebind_verify_failed', probeCount, dispatchCount, preworkMutated, probeResults };
    }
    pinned = { ...pinned, head: newCommit };
    const afterCommit = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
    if (!afterCommit.ok) {
      return { outcome: 'post_commit_recheck_failed', probeCount, dispatchCount, preworkMutated, probeResults };
    }

    const isPlanInRepo = realpathSync(planDir).startsWith(`${pinned.root}/`);
    if (isPlanInRepo) {
      if (mutateBeforeBookkeeping) mutateBeforeBookkeeping();
      if (guards.sessionSingleDirectCommitGuard) {
        const preBook = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
        if (!preBook.ok) {
          return { outcome: 'bookkeeping_drift_stop', reason: preBook.reason, probeCount, dispatchCount, preworkMutated, probeResults };
        }
      }
      const bookkeepingPrev = pinned.head;
      const progressPath = join(planDir, 'progress.md');
      writeFileSync(progressPath, readFileSync(progressPath, 'utf8').replace('| Open |', '| Closed |'), 'utf8');
      gitRun(cwd, ['add', relative(pinned.root, progressPath)]);
      const expectedBookkeepingTree = gitRun(cwd, ['write-tree']).stdout.trim();
      if (simulateWrongBookkeepingTree) {
        writeFileSync(join(cwd, 'stray-bookkeeping.txt'), 'unexpected\n', 'utf8');
        gitRun(cwd, ['add', 'stray-bookkeeping.txt']);
      }
      gitRun(cwd, ['commit', '-q', '-m', 'bookkeeping update']);
      if (gitParents(cwd, 'HEAD')[0] !== bookkeepingPrev || gitTree(cwd, 'HEAD') !== expectedBookkeepingTree) {
        return { outcome: 'wrong_bookkeeping_tree_stop', probeCount, dispatchCount, preworkMutated, probeResults };
      }
      pinned = { ...pinned, head: gitHead(cwd) };
    }
  }

  return { outcome: 'completed', probeCount, dispatchCount, preworkMutated, pinned, probeResults };
}

// Text-anchored simulation of Workflow-lanes coordinator flow enforcing each lane boundary
// independently against the real local workspace-check.mjs CLI (NOT a live host test).
function runSessionLaneFlow({
  skillDir,
  cwd,
  planDir,
  markerFile,
  selectedOrigin = undefined,
  unintegratedRange = null,
  mutateBetweenReconciliations = null,
  mutateBeforeLaneLaunch = null,
  mutateBeforeLanePreReviewCommit = null,
  mutateBeforeSecondLaneCommit = null,
  mutateBeforeFixRelaunch = null,
  mutateBeforeIntegration = null,
  mutateBetweenIntegrationPicks = null,
  mutateBeforeSharedFileCommit = null,
  simulateWrongParent = false,
  simulateWrongCherryPickTree = false,
  simulateWrongIntegrationTree = false,
  runFixRound = false,
  laneSecondCommit = false,
  laneConflictContent = null,
  laneWorktreeBase = null,
}) {
  const guards = inspectSkillGuards(skillDir);
  let probeCount = 0;
  let dispatchCount = 0;
  let cherryPickCount = 0;
  let laneWorktreeCreatedCount = 0;
  let laneFixCount = 0;
  let integratedPickCount = 0;
  let sharedFileCommitCount = 0;

  const headers = readPlanHeaders(planDir);
  const expectedBranch = headers.branch || headers.base;
  const canonicalRoot = realpathSync(gitRun(cwd, ['rev-parse', '--show-toplevel']).stdout.trim());

  const runProbe = (head = undefined) => {
    probeCount += 1;
    const req = { planDir, repository: canonicalRoot, branch: expectedBranch };
    if (head !== undefined) req.head = head;
    if (selectedOrigin !== undefined && guards.sessionPassesOriginOnStdin) req.origin = selectedOrigin;
    return classifyWorkspaceCheckResult(invokeWorkspaceCheckCli(skillDir, cwd, req));
  };

  const counts = () => ({
    probeCount,
    dispatchCount,
    cherryPickCount,
    laneWorktreeCreatedCount,
    laneFixCount,
    integratedPickCount,
    sharedFileCommitCount,
  });

  if (!guards.hasWorkspaceGuardSection || !guards.sessionIntakeGuardFirst) {
    return { outcome: 'missing_intake_guard', ...counts() };
  }
  const initRes = runProbe();
  if (!initRes.ok) {
    return { outcome: 'workspace_stop', reason: initRes.reason, ...counts() };
  }
  let pinnedHead = gitHead(cwd);
  const immRes = runProbe(pinnedHead);
  if (!immRes.ok) {
    return { outcome: 'drift_stop', reason: immRes.reason, ...counts() };
  }

  // Resume cherry-pick reconciliation (single commit or <first>^..<last> range)
  if (unintegratedRange !== null) {
    const seq = resolveCommitSequence(cwd, unintegratedRange);
    if (!seq.ok) {
      return { outcome: 'invalid_range_stop', reason: seq.reason, ...counts() };
    }
    let pickedAny = 0;
    for (const commitSha of seq.commits) {
      // Skip already-integrated commits (never cherry-pick integrated work)
      const anc = gitRun(cwd, ['merge-base', '--is-ancestor', commitSha, pinnedHead], { allowFail: true });
      if (anc.status === 0) continue;

      if (pickedAny > 0 && mutateBetweenReconciliations) mutateBetweenReconciliations();
      if (guards.sessionLaneResumeGuard) {
        const prePick = runProbe(pinnedHead);
        if (!prePick.ok) {
          return { outcome: 'reconcile_drift_stop', reason: prePick.reason, ...counts() };
        }
      }

      let expectedTree = null;
      if (guards.sessionLaneResumeGuard && guards.resumeRangeScratchTreeRule) {
        const calc = computeExpectedCherryPickTree(cwd, pinnedHead, commitSha);
        if (!calc.ok) {
          return { outcome: 'expected_tree_stop', reason: calc.reason, ...counts() };
        }
        expectedTree = calc.tree;
      }

      const prevHead = pinnedHead;
      if (simulateWrongParent) {
        writeFileSync(join(cwd, `unexpected-${pickedAny}.txt`), 'drift\n', 'utf8');
        gitRun(cwd, ['add', `unexpected-${pickedAny}.txt`]);
        gitRun(cwd, ['commit', '-q', '-m', 'unexpected intermediate commit']);
      }
      const cp = gitRun(cwd, ['cherry-pick', commitSha], { allowFail: true });
      if (cp.status !== 0) {
        gitRun(cwd, ['cherry-pick', '--abort'], { allowFail: true });
        return { outcome: 'cherry_pick_conflict_stop', ...counts() };
      }
      cherryPickCount += 1;
      pickedAny += 1;

      if (simulateWrongCherryPickTree) {
        // Amend the cherry-picked commit with a stray file (keeping the right parent prevHead!)
        writeFileSync(join(cwd, 'stray-cp.txt'), 'wrong-tree\n', 'utf8');
        gitRun(cwd, ['add', 'stray-cp.txt']);
        gitRun(cwd, ['commit', '-q', '--amend', '--no-edit']);
      }

      if (guards.sessionLaneResumeGuard) {
        const parents = gitParents(cwd, 'HEAD');
        if (parents.length !== 1 || parents[0] !== prevHead) {
          return { outcome: 'wrong_parent_stop', ...counts() };
        }
        if (expectedTree !== null && gitTree(cwd, 'HEAD') !== expectedTree) {
          return { outcome: 'wrong_cherry_pick_tree_stop', ...counts() };
        }
        pinnedHead = gitHead(cwd);
        const postPick = runProbe(pinnedHead);
        if (!postPick.ok) {
          return { outcome: 'post_pick_stop', reason: postPick.reason, ...counts() };
        }
      } else {
        pinnedHead = gitHead(cwd);
      }
    }
  }

  // Lane launch boundary (§5)
  if (mutateBeforeLaneLaunch) mutateBeforeLaneLaunch();
  if (guards.sessionLaneLaunchGuard) {
    const preLaunch = runProbe(pinnedHead);
    if (!preLaunch.ok) {
      return { outcome: 'launch_drift_stop', reason: preLaunch.reason, ...counts() };
    }
  }

  const laneBase = laneWorktreeBase ?? pinnedHead;
  const laneWt = makeTemp('mstack-21b-lane-wt-');
  rmSync(laneWt, { recursive: true, force: true });
  const expectedLaneBranch = `mstack/run/lane-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  gitRun(cwd, ['worktree', 'add', '-q', '-b', expectedLaneBranch, laneWt, laneBase]);
  laneWorktreeCreatedCount += 1;
  const laneCanonicalRoot = realpathSync(laneWt);
  let expectedLaneHead = gitHead(laneWt);
  dispatchCount += 1;
  writeFileSync(markerFile, `lane-dispatched:${laneBase}\n`, 'utf8');

  try {
    // Lane leaves uncommitted work; coordinator commits lane work in ordered list before review (§6 step 1)
    const verifyLaneLocal = () => {
      if (!guards.sessionLanePreReviewCommitGuard) return true;
      const obsRoot = realpathSync(gitRun(laneWt, ['rev-parse', '--show-toplevel']).stdout.trim());
      const obsBranch = gitRun(laneWt, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowFail: true }).stdout.trim();
      const obsHead = gitHead(laneWt);
      return obsRoot === laneCanonicalRoot && obsBranch === expectedLaneBranch && obsHead === expectedLaneHead;
    };
    const commitLaneStep = (fileName, content, msg) => {
      writeFileSync(join(laneWt, fileName), content, 'utf8');
      gitRun(laneWt, ['add', fileName]);
      const expectedTree = gitRun(laneWt, ['write-tree']).stdout.trim();
      const prevLaneHead = expectedLaneHead;
      gitRun(laneWt, ['commit', '-q', '-m', msg]);
      if (guards.sessionLanePreReviewAdvancesLaneHead) {
        const parents = gitParents(laneWt, 'HEAD');
        if (parents.length !== 1 || parents[0] !== prevLaneHead || gitTree(laneWt, 'HEAD') !== expectedTree) {
          return false;
        }
        expectedLaneHead = gitHead(laneWt);
      }
      return true;
    };

    if (mutateBeforeLanePreReviewCommit) mutateBeforeLanePreReviewCommit(laneWt);
    if (!verifyLaneLocal()) return { outcome: 'lane_local_source_drift_stop', ...counts() };
    const firstFile = laneConflictContent !== null ? 'app.txt' : 'lane-change.txt';
    if (!commitLaneStep(firstFile, laneConflictContent ?? 'from lane\n', 'lane work')) {
      return { outcome: 'lane_local_rebind_stop', ...counts() };
    }

    if (laneSecondCommit) {
      if (mutateBeforeSecondLaneCommit) mutateBeforeSecondLaneCommit(laneWt);
      if (!verifyLaneLocal()) return { outcome: 'lane_local_source_drift_stop', ...counts() };
      if (!commitLaneStep('lane-second.txt', 'second lane commit\n', 'lane work part 2')) {
        return { outcome: 'lane_local_rebind_stop', ...counts() };
      }
    }

    if (runFixRound) {
      if (mutateBeforeFixRelaunch) mutateBeforeFixRelaunch();
      if (guards.sessionLaneFixGuard) {
        const preFix = runProbe(pinnedHead);
        if (!preFix.ok) {
          return { outcome: 'fix_relaunch_drift_stop', reason: preFix.reason, ...counts() };
        }
      }
      writeFileSync(join(laneWt, 'lane-change.txt'), 'from lane fixed\n', 'utf8');
      gitRun(laneWt, ['add', 'lane-change.txt']);
      gitRun(laneWt, ['commit', '-q', '-m', 'lane fix']);
      laneFixCount += 1;
    }

    const laneCommit = gitHead(laneWt);

    // Per-pick integration boundary (§7 step 1 ONLY): enumerate from laneBase (not current coordinator HEAD),
    // guard EACH pick, precompute expected tree in isolated GIT_INDEX_FILE scratch index, stop on conflict/wrong tree.
    const laneCommits = gitRun(cwd, ['rev-list', '--reverse', `${laneBase}..${laneCommit}`]).stdout.trim().split('\n').filter(Boolean);
    for (let idx = 0; idx < laneCommits.length; idx += 1) {
      const lc = laneCommits[idx];
      if (idx === 0 && mutateBeforeIntegration) mutateBeforeIntegration();
      if (idx > 0 && mutateBetweenIntegrationPicks) mutateBetweenIntegrationPicks();

      if (guards.sessionLaneIntegrationGuard) {
        const preInt = runProbe(pinnedHead);
        if (!preInt.ok) {
          return { outcome: 'integration_drift_stop', reason: preInt.reason, ...counts() };
        }
      }

      let expectedIntTree = null;
      if (guards.sessionLaneIntegrationGuard && guards.scratchIndexExplicitGitIndexFile) {
        const calc = computeExpectedCherryPickTree(cwd, pinnedHead, lc);
        if (!calc.ok) {
          return { outcome: 'integration_conflict_stop', reason: calc.reason, ...counts() };
        }
        expectedIntTree = calc.tree;
      }

      const prevBeforeInt = pinnedHead;
      const cp = gitRun(cwd, ['cherry-pick', lc], { allowFail: true });
      if (cp.status !== 0) {
        gitRun(cwd, ['cherry-pick', '--abort'], { allowFail: true });
        return { outcome: 'integration_conflict_stop', reason: 'cherry_pick_conflict', ...counts() };
      }
      integratedPickCount += 1;

      if (simulateWrongIntegrationTree) {
        // Amend picked commit with an unexpected file while preserving parent prevBeforeInt
        writeFileSync(join(cwd, 'stray-int.txt'), 'wrong-integrated-tree\n', 'utf8');
        gitRun(cwd, ['add', 'stray-int.txt']);
        gitRun(cwd, ['commit', '-q', '--amend', '--no-edit']);
      }

      const intHead = gitHead(cwd);
      const intParents = gitParents(cwd, 'HEAD');
      if (guards.sessionLaneIntegrationGuard) {
        if (intParents.length !== 1 || intParents[0] !== prevBeforeInt) {
          return { outcome: 'integration_wrong_parent_stop', ...counts() };
        }
        if (expectedIntTree !== null && gitTree(cwd, 'HEAD') !== expectedIntTree) {
          return { outcome: 'integration_wrong_tree_stop', ...counts() };
        }
        pinnedHead = intHead;
        const postInt = runProbe(pinnedHead);
        if (!postInt.ok) {
          return { outcome: 'post_integration_stop', reason: postInt.reason, ...counts() };
        }
      } else {
        pinnedHead = intHead;
      }
    }

    // Shared-file commit boundary (§7 step 2 ONLY)
    if (mutateBeforeSharedFileCommit) mutateBeforeSharedFileCommit();
    if (guards.sessionSharedFileCommitGuard) {
      const preShared = runProbe(pinnedHead);
      if (!preShared.ok) {
        return { outcome: 'shared_file_drift_stop', reason: preShared.reason, ...counts() };
      }
    }
    writeFileSync(join(cwd, 'CHANGELOG.md'), '- lane change\n', 'utf8');
    gitRun(cwd, ['add', 'CHANGELOG.md']);
    const expectedSharedTree = gitRun(cwd, ['write-tree']).stdout.trim();
    const prevShared = pinnedHead;
    gitRun(cwd, ['commit', '-q', '-m', 'shared changelog']);
    sharedFileCommitCount += 1;
    if (guards.sessionSharedFileCommitGuard) {
      if (gitParents(cwd, 'HEAD')[0] !== prevShared || gitTree(cwd, 'HEAD') !== expectedSharedTree) {
        return { outcome: 'shared_file_rebind_stop', ...counts() };
      }
      pinnedHead = gitHead(cwd);
      const postShared = runProbe(pinnedHead);
      if (!postShared.ok) {
        return { outcome: 'post_shared_stop', ...counts() };
      }
    }

    return { outcome: 'completed', ...counts(), laneBase, pinnedHead };
  } finally {
    gitRun(cwd, ['worktree', 'remove', '--force', laneWt], { allowFail: true });
    if (existsSync(laneWt)) rmSync(laneWt, { recursive: true, force: true });
  }
}

function runDevCopyCli(vendorsDir, args, { cwd = repoRoot } = {}) {
  const script = join(vendorsDir, 'scripts', 'dev-copy.mjs');
  const res = spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: cleanGitEnv(),
    encoding: 'utf8',
  });
  let json = null;
  if (res.stdout.trim()) {
    try {
      json = JSON.parse(res.stdout);
    } catch {
      json = null;
    }
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
}

// Text-anchored simulation of vendor-writes coordinator flow enforcing each boundary
// independently against the real local workspace-check.mjs and dev-copy.mjs CLIs
// (NOT a live host execution test).
function runVendorDeliveryFlow({
  skillDir,
  vendorsDir = vendorsSkillDir,
  cwd,
  planDir,
  markerFile,
  mode = 'copy', // 'copy' (claude-style early apply) | 'antigravity-copy' (post-review apply) | 'checkout'
  selectedOrigin = undefined,
  phaseRecordPresent = false,
  authorizeBranchCreation = true,
  destinationBranch = null,
  commitPlanStart = false,
  mutateBeforePlanStartCommit = null,
  mutateBeforeCopyMake = null,
  simulateMismatchedCopySource = false,
  runFixRound = false,
  mutateBeforeRound1Apply = null,
  mutateBeforeFixRelaunch = null,
  mutateBeforeFixApply = null,
  mutateBeforePhaseCommit = null,
  mutateBeforeBookkeeping = null,
  wrongPlanDirWiring = null,
}) {
  const guards = inspectSkillGuards(skillDir);
  let probeCount = 0;
  let dispatchCount = 0;
  let preworkMutated = false;
  let planStartCommitCount = 0;
  let copyMakeCount = 0;
  let round1ApplyCount = 0;
  let fixLaunchCount = 0;
  let fixApplyCount = 0;
  let phaseCommitCount = 0;
  let bookkeepingCommitCount = 0;
  let copyDir = null;
  const scratchDir = makeTemp('mstack-21b-vendor-scratch-');
  const probeResults = [];

  const counts = () => ({
    probeCount,
    dispatchCount,
    preworkMutated,
    planStartCommitCount,
    copyMakeCount,
    round1ApplyCount,
    fixLaunchCount,
    fixApplyCount,
    phaseCommitCount,
    bookkeepingCommitCount,
    probeResults,
  });

  const cleanupCopy = () => {
    if (copyDir && existsSync(copyDir)) {
      runDevCopyCli(vendorsDir, ['remove', '--copy', copyDir], { cwd });
      if (existsSync(copyDir)) rmSync(copyDir, { recursive: true, force: true });
      copyDir = null;
    }
  };

  try {
    if (guards.sec0ProbesWorkspace) {
      probeCount += 1;
      invokeWorkspaceCheckCli(skillDir, cwd, { planDir, repository: 'this repository', branch: 'main' });
    }
    const headers = readPlanHeaders(planDir);
    if (!hasDeliverableWork(cwd, planDir, headers)) {
      return { outcome: 'no_work', ...counts() };
    }
    if (/^Draft\b/i.test(headers.planStatus || '')) {
      return { outcome: 'draft_stop', ...counts() };
    }
    const specHashMatch = (headers.specLine || '').match(/sha256\s+([0-9a-f]{12})/i);
    if (!specHashMatch || specHashMatch[1] !== headers.actualSpecHash) {
      return { outcome: 'stale_spec_stop', ...counts() };
    }
    const covRes = spawnSync(process.execPath, [join(skillDir, 'scripts', 'scenario-coverage.mjs'), planDir], {
      cwd,
      encoding: 'utf8',
    });
    if (covRes.status !== 0) {
      return { outcome: 'coverage_stop', ...counts() };
    }

    const effectivePlanDir = wrongPlanDirWiring ?? planDir;
    let effectiveRepo = headers.repository;
    if (effectiveRepo && effectiveRepo.trim().toLowerCase() === 'this repository') {
      const top = realpathSync(gitRun(cwd, ['rev-parse', '--show-toplevel']).stdout.trim());
      if (realpathSync(planDir).startsWith(`${top}/`)) effectiveRepo = top;
    }
    const expectedBranch = headers.branch || headers.base;

    const buildReq = (head = undefined, branchOverride = undefined, repoOverride = undefined) => {
      const req = {
        planDir: effectivePlanDir,
        repository: repoOverride ?? effectiveRepo,
        branch: branchOverride ?? expectedBranch,
      };
      if (head !== undefined) req.head = head;
      if (selectedOrigin !== undefined && guards.sessionPassesOriginOnStdin) {
        req.origin = selectedOrigin;
      }
      return req;
    };

    const runProbe = (req) => {
      probeCount += 1;
      const raw = invokeWorkspaceCheckCli(skillDir, cwd, req);
      probeResults.push(raw);
      return classifyWorkspaceCheckResult(raw);
    };

    let pinned = null;
    if (guards.devIntakeGuardFirst && guards.hasWorkspaceGuardSection) {
      const first = runProbe(buildReq());
      if (!first.ok) {
        return {
          outcome: 'workspace_stop',
          reason: first.reason,
          next: first.next,
          message: first.message,
          ...counts(),
        };
      }
      const statusOut = gitRun(cwd, ['status', '--porcelain', '--untracked-files=no']).stdout.trim();
      if (statusOut.length > 0 && !phaseRecordPresent) {
        return { outcome: 'dirty_tracked_stop', ...counts() };
      }
      if (guards.sessionCapturesPrivateHead) {
        const capturedHead = gitHead(cwd);
        const canonicalRoot = realpathSync(gitRun(cwd, ['rev-parse', '--show-toplevel']).stdout.trim());
        const recheck = runProbe(buildReq(capturedHead, expectedBranch, canonicalRoot));
        if (!recheck.ok) {
          return { outcome: 'drift_stop', reason: recheck.reason, ...counts() };
        }
        pinned = { root: canonicalRoot, branch: expectedBranch, head: capturedHead };
      }
    } else {
      const statusOut = gitRun(cwd, ['status', '--porcelain', '--untracked-files=no']).stdout.trim();
      if (statusOut.length > 0 && !phaseRecordPresent) {
        return { outcome: 'dirty_tracked_stop', ...counts() };
      }
    }

    if (!guards.devPreworkDeferredUntilAuth) {
      writeFileSync(join(cwd, '.codegraph-ignore-early'), '*\n', 'utf8');
      preworkMutated = true;
    }

    if (!headers.branch && destinationBranch) {
      if (!authorizeBranchCreation) {
        return { outcome: 'branch_creation_denied', ...counts() };
      }
      const startSha = pinned ? pinned.head : gitHead(cwd);
      gitRun(cwd, ['checkout', '-q', '-b', destinationBranch]);
      if (pinned && guards.verifyBeforeBindAfterRule) {
        assert.equal(gitHead(cwd), startSha);
        pinned = { ...pinned, branch: destinationBranch };
        const postBranch = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
        if (!postBranch.ok) {
          return { outcome: 'post_setup_stop', reason: postBranch.reason, ...counts() };
        }
      }
    }

    // Plan-start bookkeeping commit for tracked in-repo plan
    const isPlanInRepo = realpathSync(planDir).startsWith(`${realpathSync(cwd)}/`);
    if (isPlanInRepo && (commitPlanStart || mutateBeforePlanStartCommit)) {
      if (mutateBeforePlanStartCommit) mutateBeforePlanStartCommit();
      if (pinned && guards.devPlanStartCommitAfterApprovalAndSetup) {
        const preStart = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
        if (!preStart.ok) {
          return { outcome: 'plan_start_drift_stop', reason: preStart.reason, ...counts() };
        }
      }
      const progressPath = join(planDir, 'progress.md');
      const prevStart = pinned ? pinned.head : gitHead(cwd);
      writeFileSync(progressPath, `${readFileSync(progressPath, 'utf8')}- 2026-12-17 10:01 1.1 In progress.\n`, 'utf8');
      gitRun(cwd, ['add', relative(realpathSync(cwd), progressPath)]);
      const expectedStartTree = gitRun(cwd, ['write-tree']).stdout.trim();
      gitRun(cwd, ['commit', '-q', '-m', 'plan-start bookkeeping']);
      planStartCommitCount += 1;
      if (pinned && guards.devPlanStartCommitAfterApprovalAndSetup) {
        assert.equal(gitParents(cwd, 'HEAD')[0], prevStart);
        assert.equal(gitTree(cwd, 'HEAD'), expectedStartTree);
        pinned = { ...pinned, head: gitHead(cwd) };
        const postStart = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
        if (!postStart.ok) {
          return { outcome: 'post_plan_start_stop', reason: postStart.reason, ...counts() };
        }
      }
    }

    if (mutateBeforeCopyMake) mutateBeforeCopyMake();
    if (pinned && guards.devLaunchAndSourceGuard) {
      const preLaunch = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
      if (!preLaunch.ok) {
        return { outcome: 'launch_drift_stop', reason: preLaunch.reason, ...counts() };
      }
    }

    if (mode === 'copy' || mode === 'antigravity-copy') {
      const makeRes = runDevCopyCli(vendorsDir, ['make', '--cwd', cwd, '--plan', planDir], { cwd });
      copyMakeCount += 1;
      assert.equal(makeRes.status, 0, `dev-copy make failed: ${makeRes.stderr}`);
      copyDir = makeRes.json.copy;
      const copyBase = makeRes.json.base;
      const reportedSource = simulateMismatchedCopySource
        ? '0'.repeat(makeRes.json.source.length)
        : makeRes.json.source;
      const copyPlan = makeRes.json.plan;

      if (pinned && guards.devLaunchAndSourceGuard && reportedSource !== pinned.head) {
        return { outcome: 'source_mismatch_stop', ...counts() };
      }

      dispatchCount += 1;
      writeFileSync(markerFile, `vendor-${mode}:${dispatchCount}\n`, 'utf8');
      writeFileSync(join(copyDir, 'app.txt'), 'v2-from-copy\n', 'utf8');

      const chk1 = runDevCopyCli(vendorsDir, ['check', '--copy', copyDir], { cwd });
      assert.equal(chk1.status, 0, `dev-copy check failed: ${chk1.stdout}`);

      const patch1 = join(scratchDir, 'r1.patch');
      const diff1Args = ['diff', '--copy', copyDir, '--base', copyBase, '--out', patch1];
      if (copyPlan) diff1Args.push('--plan', copyPlan);
      const diff1 = runDevCopyCli(vendorsDir, diff1Args, { cwd });
      assert.equal(diff1.status, 0, `dev-copy diff failed: ${diff1.stdout}`);

      let activeFiles = diff1.json.files;
      if (mode === 'copy') {
        // Claude-style early apply in §6 step 1
        if (mutateBeforeRound1Apply) mutateBeforeRound1Apply();
        if (pinned && guards.devClaudeApplyGuard) {
          const preApply1 = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
          if (!preApply1.ok) {
            return { outcome: 'apply_drift_stop', reason: preApply1.reason, ...counts() };
          }
        }
        const apply1 = runDevCopyCli(vendorsDir, ['apply', '--checkout', cwd, '--source', reportedSource, '--patch', patch1], { cwd });
        if (apply1.status !== 0) {
          return { outcome: 'dev_copy_apply_refused', reason: apply1.json?.reason || apply1.stderr, ...counts() };
        }
        round1ApplyCount += 1;

        if (runFixRound) {
          if (mutateBeforeFixRelaunch) mutateBeforeFixRelaunch();
          if (pinned && guards.devFixRelaunchGuard) {
            const preFix = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
            if (!preFix.ok) {
              return { outcome: 'fix_relaunch_drift_stop', reason: preFix.reason, ...counts() };
            }
          }
          fixLaunchCount += 1;
          writeFileSync(join(copyDir, 'app.txt'), 'v3-fixed-in-copy\n', 'utf8');
          assert.equal(runDevCopyCli(vendorsDir, ['check', '--copy', copyDir], { cwd }).status, 0);
          const patch2 = join(scratchDir, 'r2.patch');
          const diff2Args = ['diff', '--copy', copyDir, '--base', copyBase, '--out', patch2];
          if (copyPlan) diff2Args.push('--plan', copyPlan);
          const diff2 = runDevCopyCli(vendorsDir, diff2Args, { cwd });
          assert.equal(diff2.status, 0);

          if (mutateBeforeFixApply) mutateBeforeFixApply();
          if (pinned && guards.devFixRelaunchGuard && guards.devClaudeApplyGuard) {
            const preApply2 = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
            if (!preApply2.ok) {
              return { outcome: 'fix_apply_drift_stop', reason: preApply2.reason, ...counts() };
            }
          }
          const apply2 = runDevCopyCli(vendorsDir, ['apply', '--checkout', cwd, '--source', reportedSource, '--patch', patch2, '--previous', patch1], { cwd });
          if (apply2.status !== 0) {
            return { outcome: 'dev_copy_apply_refused', reason: apply2.json?.reason || apply2.stderr, ...counts() };
          }
          fixApplyCount += 1;
          activeFiles = diff2.json.files;
        }
      } else {
        // Antigravity-style post-review apply in §6 step 7
        if (mutateBeforeRound1Apply) mutateBeforeRound1Apply();
        if (pinned && guards.devAntigravityApplyGuard) {
          const preAgApply = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
          if (!preAgApply.ok) {
            return { outcome: 'ag_apply_drift_stop', reason: preAgApply.reason, ...counts() };
          }
        }
        const applyAg = runDevCopyCli(vendorsDir, ['apply', '--checkout', cwd, '--source', reportedSource, '--patch', patch1], { cwd });
        if (applyAg.status !== 0) {
          return { outcome: 'dev_copy_apply_refused', reason: applyAg.json?.reason || applyAg.stderr, ...counts() };
        }
        round1ApplyCount += 1;
      }

      // Phase commit boundary (§6 step 7 phase-commit bullet ONLY)
      if (mutateBeforePhaseCommit) mutateBeforePhaseCommit();
      if (pinned && guards.devPhaseCommitGuard) {
        const preCommit = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
        if (!preCommit.ok) {
          return { outcome: 'commit_drift_stop', reason: preCommit.reason, ...counts() };
        }
      }
      const prevHead = gitHead(cwd);
      for (const f of activeFiles) gitRun(cwd, ['add', '--', f]);
      const acceptedTree = gitRun(cwd, ['write-tree']).stdout.trim();
      gitRun(cwd, ['commit', '-q', '-m', 'vendor phase commit']);
      phaseCommitCount += 1;
      const phaseCommit = gitHead(cwd);
      if (pinned && guards.devPhaseCommitGuard) {
        assert.equal(gitParents(cwd, 'HEAD')[0], prevHead);
        assert.equal(gitTree(cwd, 'HEAD'), acceptedTree);
        pinned = { ...pinned, head: phaseCommit };
        const postCommit = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
        if (!postCommit.ok) {
          return { outcome: 'post_commit_stop', ...counts() };
        }
      }

      assert.equal(runDevCopyCli(vendorsDir, ['remove', '--copy', copyDir], { cwd }).status, 0);
      copyDir = null;
    } else {
      // Checkout developer mode
      dispatchCount += 1;
      writeFileSync(markerFile, `vendor-checkout:${dispatchCount}\n`, 'utf8');
      writeFileSync(join(cwd, 'app.txt'), 'v2-from-checkout\n', 'utf8');

      if (mutateBeforePhaseCommit) mutateBeforePhaseCommit();
      if (pinned && guards.devPhaseCommitGuard) {
        const preCommit = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
        if (!preCommit.ok) {
          return { outcome: 'commit_drift_stop', reason: preCommit.reason, ...counts() };
        }
      }
      const prevHead = gitHead(cwd);
      gitRun(cwd, ['add', 'app.txt']);
      const acceptedTree = gitRun(cwd, ['write-tree']).stdout.trim();
      gitRun(cwd, ['commit', '-q', '-m', 'checkout vendor phase commit']);
      phaseCommitCount += 1;
      if (pinned && guards.devPhaseCommitGuard) {
        assert.equal(gitParents(cwd, 'HEAD')[0], prevHead);
        assert.equal(gitTree(cwd, 'HEAD'), acceptedTree);
        pinned = { ...pinned, head: gitHead(cwd) };
      }
    }

    // Bookkeeping commit boundary (§6 step 7 bookkeeping bullet ONLY)
    if (isPlanInRepo) {
      if (mutateBeforeBookkeeping) mutateBeforeBookkeeping();
      if (pinned && guards.devBookkeepingCommitGuard) {
        const preBook = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
        if (!preBook.ok) {
          return { outcome: 'bookkeeping_drift_stop', reason: preBook.reason, ...counts() };
        }
      }
      const progressPath = join(planDir, 'progress.md');
      writeFileSync(progressPath, readFileSync(progressPath, 'utf8').replace('| Open |', '| Closed |'), 'utf8');
      const prevHead = pinned ? pinned.head : gitHead(cwd);
      gitRun(cwd, ['add', relative(realpathSync(cwd), progressPath)]);
      const expectedTree = gitRun(cwd, ['write-tree']).stdout.trim();
      gitRun(cwd, ['commit', '-q', '-m', 'vendor bookkeeping commit']);
      bookkeepingCommitCount += 1;
      if (pinned && guards.devBookkeepingCommitGuard) {
        assert.equal(gitParents(cwd, 'HEAD')[0], prevHead);
        assert.equal(gitTree(cwd, 'HEAD'), expectedTree);
        pinned = { ...pinned, head: gitHead(cwd) };
        const postBook = runProbe(buildReq(pinned.head, pinned.branch, pinned.root));
        if (!postBook.ok) {
          return { outcome: 'post_bookkeeping_stop', ...counts() };
        }
      }
    }

    return { outcome: 'completed', ...counts(), pinned };
  } finally {
    cleanupCopy();
  }
}

test('2.1 operative instructions enforce exact guard boundaries, strict schema/fallback, non-plan pre-work, GIT_INDEX_FILE scratch index, and conflict stop', () => {
  const g = inspectSkillGuards(buildSkillDir);
  assert.equal(g.sec0EarlyExitOrderValid, true, 'SKILL.md §0 must preserve early-exit order');
  assert.equal(g.sec0ProbesWorkspace, false, 'SKILL.md §0 must not probe workspace-check.mjs');
  assert.equal(g.hasWorkspaceGuardSection, true);
  assert.equal(g.sessionPassesPlanDirAndRepo, true);
  assert.equal(g.sessionPassesOriginOnStdin, true);
  assert.equal(g.sessionBranchGovernsResumeWithoutClosed, true);
  assert.equal(g.freshBaseDistinctAndSingleCreate, true, 'Base must stay distinct from destination and destination created once');
  assert.equal(g.strictSchemaAndSafeFallback, true, 'Workspace guard must require exact key sets, no unknown-output echo, and fixed safe fallback message');
  assert.equal(g.strictExit2NullAndFixedPairs, true, 'Workspace guard item 2 must state exit 2 counts are null and reason/next pairs are fixed');
  assert.equal(g.sessionCapturesPrivateHead, true);
  assert.equal(g.verifyBeforeBindAfterRule, true);
  assert.equal(g.transitionParentAndBranchPreserveHead, true, 'Workspace guard item 4 must require approved parents/tree rebind and branch creation preserving HEAD');
  assert.equal(g.scratchIndexExplicitGitIndexFile, true, 'Workspace guard item 4 must select scratch index via GIT_INDEX_FILE on every temporary-index op and forbid worktree index');
  assert.equal(g.scratchIndexApply3WayNowarn, true, 'Workspace guard item 4 must use git apply --cached -3 --whitespace=nowarn');
  assert.equal(g.mergeAndRebaseExpectedTreeRule, true, 'Workspace guard item 4 and §7.1 must define clean merge-tree --write-tree and chained linear rebase checks');
  assert.equal(g.conflictStopRequiresFreshReview, true, 'Workspace guard item 4 and §7.1 must stop without implicit rebind on conflicts until fresh review');
  assert.equal(g.resumeRangeScratchTreeRule, true, 'Workspace guard must define deterministic per-commit scratch-index tree check');
  assert.equal(g.sessionIntakeGuardFirst, true);
  assert.equal(g.sessionNonPlanPreworkPreserved, true, 'Session intake step 1 must preserve mandatory non-plan pre-work explicitly');
  assert.equal(g.sessionPreworkDeferredUntilAuth, true, 'Session intake must defer mutating pre-work until approval on mstack-plan');
  assert.equal(g.sessionSingleDirectCommitGuard, true);
  assert.equal(g.sessionSingleRebindCheck, true);
  assert.equal(g.sessionLaneResumeGuard, true);
  assert.equal(g.sessionLaneLaunchGuard, true);
  assert.equal(g.sessionLaneLaunchRecordsLocalTuple, true, 'Session §5 must record lane canonical worktree root, branch, and initial expected lane HEAD at launch');
  assert.equal(g.sessionLanePreReviewCommitGuard, true, 'Session §6.1 must verify lane-local source independent from integration tuple before committing');
  assert.equal(g.sessionLanePreReviewAdvancesLaneHead, true, 'Session §6.1 must advance expected lane HEAD after each coordinator commit');
  assert.equal(g.sessionLaneFixGuard, true);
  assert.equal(g.sessionProgressSec5Guard, true, 'Session §5 In progress progress.md writes must recheck Workspace guard and verify/rebind only after actual authorized commits');
  assert.equal(g.sessionProgressSec6Step6Guard, true, 'Session §6.6 Close item progress.md writes must recheck Workspace guard and verify/rebind only after actual authorized commits');
  assert.equal(g.sessionProgressSec7MappingGuard, true, 'Session §7.1 Closed mapping progress.md writes must recheck Workspace guard and verify/rebind only after actual authorized commits');
  assert.equal(g.sessionLaneIntegrationGuard, true, 'Session §7.1 must enumerate <lane base>..<lane HEAD>, guard each pick, and verify GIT_INDEX_FILE scratch tree before rebinding');
  assert.equal(g.sessionSharedFileCommitGuard, true);
});

test('2.1 strict response validator accepts exact closed CLI schema (exit 0/1/2) and rejects mismatched pairs, bad exit-2 counts, extra keys, stderr, or missing helper without echo', () => {
  const secretToken = 'SECRET_UNTRUSTED_LEAK_TOKEN_991';
  const validCounts = { tracked: 0, untracked: 0, stashes: 0, worktrees: 1 };
  const baseMatch = {
    status: 'match',
    reason: 'ok',
    next: 'continue_intake_checks',
    counts: validCounts,
  };
  assert.equal(classifyWorkspaceCheckResult({ missingHelper: false, exitCode: 0, stdout: JSON.stringify(baseMatch), stderr: '', json: baseMatch }).ok, true);

  for (const [reason, next] of VALID_MISMATCH_PAIRS) {
    const out = classifyWorkspaceCheckResult({
      missingHelper: false,
      exitCode: 1,
      stdout: '',
      stderr: '',
      json: { status: 'mismatch', reason, next, counts: validCounts },
    });
    assert.equal(out.ok, false);
    assert.equal(out.trusted, true);
    assert.equal(out.reason, reason);
    assert.equal(out.next, next);
  }
  for (const [status, [reason, next]] of VALID_EXIT2_TRIPLES) {
    const out = classifyWorkspaceCheckResult({
      missingHelper: false,
      exitCode: 2,
      stdout: '',
      stderr: '',
      json: { status, reason, next, counts: null },
    });
    assert.equal(out.ok, false);
    assert.equal(out.trusted, true);
    assert.equal(out.reason, reason);
    assert.equal(out.next, next);
    assert.equal(out.counts, null);
  }

  const badCases = [
    { missingHelper: true, exitCode: 127, stdout: '', stderr: secretToken, json: null },
    { missingHelper: false, exitCode: 0, stdout: '', stderr: secretToken, json: baseMatch },
    { missingHelper: false, exitCode: 0, stdout: secretToken, stderr: '', json: null },
    { missingHelper: false, exitCode: 0, stdout: '', stderr: '', json: { ...baseMatch, extra: secretToken } },
    { missingHelper: false, exitCode: 0, stdout: '', stderr: '', json: { ...baseMatch, counts: { ...validCounts, extra: 1 } } },
    { missingHelper: false, exitCode: 0, stdout: '', stderr: '', json: { ...baseMatch, counts: { ...validCounts, worktrees: 0 } } },
    { missingHelper: false, exitCode: 0, stdout: '', stderr: '', json: { ...baseMatch, next: secretToken } },
    { missingHelper: false, exitCode: 1, stdout: '', stderr: '', json: { status: 'mismatch', reason: 'wrong_root', next: 'reopen_branch_worktree', counts: validCounts } },
    { missingHelper: false, exitCode: 1, stdout: '', stderr: '', json: { status: 'mismatch', reason: secretToken, next: 'reopen_intended_checkout', counts: validCounts } },
    { missingHelper: false, exitCode: 1, stdout: '', stderr: '', json: { status: 'mismatch', reason: 'wrong_root', next: 'reopen_intended_checkout', counts: null } },
    { missingHelper: false, exitCode: 2, stdout: '', stderr: '', json: { status: 'invalid', reason: 'invalid_input', next: 'provide_valid_input', counts: validCounts } },
    { missingHelper: false, exitCode: 2, stdout: '', stderr: '', json: { status: 'invalid', reason: 'unavailable_git_state', next: 'open_valid_checkout', counts: null } },
    { missingHelper: false, exitCode: 2, stdout: '', stderr: '', json: { status: 'unavailable', reason: 'unavailable_git_state', next: secretToken, counts: null } },
    { missingHelper: false, exitCode: 1, stdout: '', stderr: '', json: { status: 'invalid', reason: 'invalid_input', next: 'provide_valid_input', counts: null } },
  ];
  for (const c of badCases) {
    const out = classifyWorkspaceCheckResult(c);
    assert.equal(out.ok, false);
    assert.equal(out.trusted, false);
    assert.equal(out.next, null);
    assert.equal(out.message, FALLBACK_SAFE_MESSAGE);
    assert.equal(out.message.includes(secretToken), false, 'fallback message must never echo unknown output');
  }
});

test('2.1 §0 early exits (no work, Draft, stale spec, missing v1 coverage) produce zero workspace probes and leave checkout untouched', () => {
  const baseTmp = makeTemp('mstack-21b-early-');
  const marker = join(baseTmp, 'worker.marker');

  for (const [label, opts, expectedOutcome] of [
    ['nowork', { taskState: 'Closed', useHead: true, branch: 'main' }, 'no_work'],
    ['draft', { planStatus: 'Draft' }, 'draft_stop'],
    ['stale', { staleSpec: true }, 'stale_spec_stop'],
    ['cov', { missingScenario: true }, 'coverage_stop'],
  ]) {
    const repo = initRepo(join(baseTmp, `r-${label}`));
    const planDir = createFixturePlan(join(baseTmp, `p-${label}`), {
      repository: relative(join(baseTmp, `p-${label}`), repo),
      ...opts,
      closedCommit: opts.useHead ? gitHead(repo) : null,
    });
    const before = snapshotRepoState(repo, planDir);
    const res = runSessionIntakeAndSingle({ skillDir: buildSkillDir, cwd: repo, planDir, markerFile: marker });
    assert.equal(res.outcome, expectedOutcome);
    assert.equal(res.probeCount, 0);
    assert.equal(res.dispatchCount, 0);
    assert.equal(res.preworkMutated, false);
    assert.equal(existsSync(marker), false);
    assert.deepEqual(snapshotRepoState(repo, planDir), before);
  }
});

test('2.1 transitions, origins, dirty state with/without phase record, untracked work, and branch denial without pre-work mutation', () => {
  const baseTmp = makeTemp('mstack-21b-trans-');

  // 1. Branch creation denied leaves checkout untouched with zero mutating pre-work
  {
    const repo = initRepo(join(baseTmp, 'r-deny'));
    const planDir = createFixturePlan(join(baseTmp, 'p-deny'), {
      repository: relative(join(baseTmp, 'p-deny'), repo),
      base: 'main',
    });
    const marker = join(baseTmp, 'm-deny');
    const before = snapshotRepoState(repo, planDir);
    const res = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      destinationBranch: 'plan/feature',
      authorizeBranchCreation: false,
    });
    assert.equal(res.outcome, 'branch_creation_denied');
    assert.equal(res.preworkMutated, false);
    assert.ok(res.probeCount >= 2);
    assert.equal(existsSync(marker), false);
    assert.deepEqual(snapshotRepoState(repo, planDir), before);
  }

  // 2. Recorded Branch governs resume even without Closed tasks + branch_occupied
  {
    const repo = initRepo(join(baseTmp, 'r-resume'));
    gitRun(repo, ['branch', 'plan/work']);
    const planDir = createFixturePlan(join(baseTmp, 'p-resume'), {
      repository: relative(join(baseTmp, 'p-resume'), repo),
      base: 'main',
      branch: 'plan/work',
      taskState: 'Open',
    });
    const marker = join(baseTmp, 'm-resume');
    const before = snapshotRepoState(repo, planDir);
    const onMain = runSessionIntakeAndSingle({ skillDir: buildSkillDir, cwd: repo, planDir, markerFile: marker });
    assert.equal(onMain.outcome, 'workspace_stop');
    assert.equal(onMain.reason, 'wrong_branch');
    assert.equal(onMain.next, 'switch_or_reopen_expected_branch');
    assert.equal(existsSync(marker), false);
    assert.deepEqual(snapshotRepoState(repo, planDir), before);

    const wtDir = join(baseTmp, 'wt-resume');
    gitRun(repo, ['worktree', 'add', '-q', wtDir, 'plan/work']);
    const occupied = runSessionIntakeAndSingle({ skillDir: buildSkillDir, cwd: repo, planDir, markerFile: marker });
    assert.equal(occupied.outcome, 'workspace_stop');
    assert.equal(occupied.reason, 'branch_occupied');
    assert.equal(occupied.next, 'reopen_branch_worktree');
    assert.equal(existsSync(marker), false);

    gitRun(repo, ['worktree', 'remove', wtDir]);
    gitRun(repo, ['checkout', '-q', 'plan/work']);
    const onBranch = runSessionIntakeAndSingle({ skillDir: buildSkillDir, cwd: repo, planDir, markerFile: marker });
    assert.equal(onBranch.outcome, 'completed');
    assert.equal(existsSync(marker), true);
  }

  // 3. Legacy descriptive Base rejected until resolved to trusted short branch name
  {
    const repo = initRepo(join(baseTmp, 'r-legacy-base'));
    const planDir = createFixturePlan(join(baseTmp, 'p-legacy-base'), {
      repository: relative(join(baseTmp, 'p-legacy-base'), repo),
      base: 'the default branch',
    });
    const marker = join(baseTmp, 'm-legacy-base');
    const raw = runSessionIntakeAndSingle({ skillDir: buildSkillDir, cwd: repo, planDir, markerFile: marker });
    assert.equal(raw.outcome, 'workspace_stop');
    assert.equal(raw.reason, 'invalid_input');
    assert.equal(existsSync(marker), false);

    const resolved = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      resolvedLegacyBase: 'main',
    });
    assert.equal(resolved.outcome, 'completed');
  }

  // 4. Origins: missing, mismatched, unselected local-only
  {
    const localRepo = initRepo(join(baseTmp, 'r-local-only'));
    const planDir = createFixturePlan(join(baseTmp, 'p-local-only'), {
      repository: relative(join(baseTmp, 'p-local-only'), localRepo),
    });
    const marker = join(baseTmp, 'm-origin');

    const missingOrigin = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: localRepo,
      planDir,
      markerFile: marker,
      selectedOrigin: 'https://example.invalid/org/repo.git',
    });
    assert.equal(missingOrigin.outcome, 'workspace_stop');
    assert.equal(missingOrigin.reason, 'wrong_origin');
    assert.equal(existsSync(marker), false);

    gitRun(localRepo, ['remote', 'add', 'origin', 'https://example.invalid/org/other.git']);
    const wrongOrigin = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: localRepo,
      planDir,
      markerFile: marker,
      selectedOrigin: 'https://example.invalid/org/repo.git',
    });
    assert.equal(wrongOrigin.outcome, 'workspace_stop');
    assert.equal(wrongOrigin.reason, 'wrong_origin');
    assert.equal(existsSync(marker), false);

    gitRun(localRepo, ['remote', 'remove', 'origin']);
    const unselected = runSessionIntakeAndSingle({ skillDir: buildSkillDir, cwd: localRepo, planDir, markerFile: marker });
    assert.equal(unselected.outcome, 'completed');
  }

  // 5. Tracked edits without phase record stop; with phase record and untracked work preserve work
  {
    const repo = initRepo(join(baseTmp, 'r-dirty'));
    const planDir = createFixturePlan(join(baseTmp, 'p-dirty'), {
      repository: relative(join(baseTmp, 'p-dirty'), repo),
    });
    writeFileSync(join(repo, 'app.txt'), 'local-edit\n', 'utf8');
    writeFileSync(join(repo, 'notes.tmp'), 'keep-me\n', 'utf8');
    const marker = join(baseTmp, 'm-dirty');
    const before = snapshotRepoState(repo, planDir);

    const noRecord = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      phaseRecordPresent: false,
    });
    assert.equal(noRecord.outcome, 'dirty_tracked_stop');
    assert.equal(noRecord.probeResults[0].json.counts.tracked, 1);
    assert.equal(noRecord.probeResults[0].json.counts.untracked, 1);
    assert.equal(existsSync(marker), false);
    assert.deepEqual(snapshotRepoState(repo, planDir), before);

    const withRecord = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      phaseRecordPresent: true,
    });
    assert.equal(withRecord.outcome, 'completed');
    assert.equal(readFileSync(join(repo, 'notes.tmp'), 'utf8'), 'keep-me\n');
  }
});

test('2.1 Single mode stops on capture-to-recheck drift, same-commit branch drift, symlink root retargeting, bookkeeping drift, and wrong bookkeeping tree', () => {
  const baseTmp = makeTemp('mstack-21b-single-');

  // 1. Capture-to-recheck drift
  {
    const repo = initRepo(join(baseTmp, 'r-cap-drift'));
    const planDir = createFixturePlan(join(baseTmp, 'p-cap-drift'), {
      repository: relative(join(baseTmp, 'p-cap-drift'), repo),
    });
    const marker = join(baseTmp, 'm-cap-drift');
    const res = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      mutateBeforeImmediateRecheck: () => {
        writeFileSync(join(repo, 'extra.txt'), 'surprise\n', 'utf8');
        gitRun(repo, ['add', 'extra.txt']);
        gitRun(repo, ['commit', '-q', '-m', 'unexpected commit']);
      },
    });
    assert.equal(res.outcome, 'drift_stop');
    assert.equal(res.reason, 'changed_head');
    assert.equal(existsSync(marker), false);
  }

  // 2. Same-commit branch drift before direct commit
  {
    const repo = initRepo(join(baseTmp, 'r-same-sha'));
    const planDir = createFixturePlan(join(baseTmp, 'p-same-sha'), {
      repository: relative(join(baseTmp, 'p-same-sha'), repo),
    });
    const res = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: join(baseTmp, 'm-same-sha'),
      mutateBeforeDirectCommit: () => {
        gitRun(repo, ['checkout', '-q', '-b', 'sneaky-same-sha']);
      },
    });
    assert.equal(res.outcome, 'commit_drift_stop');
    assert.equal(res.reason, 'wrong_branch');
  }

  // 3. Symlink retargeting / wrong root before dispatch
  {
    const repoA = initRepo(join(baseTmp, 'copy-a', 'app'));
    const repoB = initRepo(join(baseTmp, 'copy-b', 'app'));
    const link = join(baseTmp, 'active-link');
    symlinkSync(repoA, link);
    const planDir = createFixturePlan(join(baseTmp, 'p-sym'), {
      repository: relative(join(baseTmp, 'p-sym'), link),
    });
    const marker = join(baseTmp, 'm-sym');
    const res = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: link,
      planDir,
      markerFile: marker,
      mutateBeforeDispatch: () => {
        rmSync(link);
        symlinkSync(repoB, link);
      },
    });
    assert.equal(res.outcome, 'dispatch_drift_stop');
    assert.equal(res.reason, 'wrong_root');
    assert.equal(existsSync(marker), false);
  }

  // 4. Same-SHA branch drift before bookkeeping commit + wrong bookkeeping tree refused
  {
    const repo = initRepo(join(baseTmp, 'r-book-drift'));
    const planDir = createFixturePlan(join(repo, 'docs', 'plans', 'p1'), { repository: 'this repository' });
    gitRun(repo, ['add', 'docs']);
    gitRun(repo, ['commit', '-q', '-m', 'add plan']);
    const drifted = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: join(baseTmp, 'm-book-drift'),
      destinationBranch: 'plan/p1',
      authorizeBranchCreation: true,
      mutateBeforeBookkeeping: () => {
        gitRun(repo, ['checkout', '-q', '-b', 'bookkeeping-branch-drift']);
      },
    });
    assert.equal(drifted.outcome, 'bookkeeping_drift_stop');
    assert.equal(drifted.reason, 'wrong_branch');

    const repo2 = initRepo(join(baseTmp, 'r-book-tree'));
    const planDir2 = createFixturePlan(join(repo2, 'docs', 'plans', 'p1'), { repository: 'this repository' });
    gitRun(repo2, ['add', 'docs']);
    gitRun(repo2, ['commit', '-q', '-m', 'add plan']);
    const badTree = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: repo2,
      planDir: planDir2,
      markerFile: join(baseTmp, 'm-book-tree'),
      destinationBranch: 'plan/p1',
      authorizeBranchCreation: true,
      simulateWrongBookkeepingTree: true,
    });
    assert.equal(badTree.outcome, 'wrong_bookkeeping_tree_stop');
  }
});

test('2.1 Lane slice: multi-commit range resume with scratch-index tree check, skip already-integrated, wrong-tree, lane-local pre-review commit, and integration/shared-file guards', () => {
  const baseTmp = makeTemp('mstack-21b-lanes-');

  function setupResumeRepo(name) {
    const repo = initRepo(join(baseTmp, name));
    gitRun(repo, ['checkout', '-q', '-b', 'plan/work']);
    // Commit c0 is already integrated on plan/work
    writeFileSync(join(repo, 'c0.txt'), 'already-integrated\n', 'utf8');
    gitRun(repo, ['add', 'c0.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'closed 0 already integrated']);
    const c0 = gitHead(repo);
    const startHead = c0;

    // Two unintegrated closed commits on a separate lane branch
    gitRun(repo, ['checkout', '-q', '-b', 'lane/closed-work']);
    writeFileSync(join(repo, 'c1.txt'), 'one\n', 'utf8');
    gitRun(repo, ['add', 'c1.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'closed 1']);
    const c1 = gitHead(repo);
    writeFileSync(join(repo, 'c2.txt'), 'two\n', 'utf8');
    gitRun(repo, ['add', 'c2.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'closed 2']);
    const c2 = gitHead(repo);
    gitRun(repo, ['checkout', '-q', 'plan/work']);

    const planDir = createFixturePlan(join(baseTmp, `plan-${name}`), {
      repository: relative(join(baseTmp, `plan-${name}`), repo),
      base: 'main',
      branch: 'plan/work',
    });
    return { repo, planDir, startHead, c0, c1, c2, fullRange: `${c0}^..${c2}`, unintegratedRange: `${c1}^..${c2}` };
  }

  // 1. Multi-commit range (<c0>^..<c2>) skips already-integrated c0, picks c1 and c2 one at a time with scratch-index tree verification
  {
    const { repo, planDir, startHead, fullRange } = setupResumeRepo('valid-range');
    const marker = join(baseTmp, 'm-range-ok');
    const res = runSessionLaneFlow({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      unintegratedRange: fullRange,
      runFixRound: true,
    });
    assert.equal(res.outcome, 'completed');
    assert.equal(res.cherryPickCount, 2, 'must skip already-integrated c0 and cherry-pick only c1 and c2');
    assert.notEqual(res.laneBase, startHead, 'new lane must start from reconciled HEAD');
    assert.equal(readFileSync(join(repo, 'c1.txt'), 'utf8'), 'one\n');
    assert.equal(readFileSync(join(repo, 'c2.txt'), 'utf8'), 'two\n');
    assert.equal(existsSync(marker), true);
  }

  // 2. Wrong cherry-pick tree (right parent, wrong resulting tree!) stops before lane launch
  {
    const { repo, planDir, unintegratedRange } = setupResumeRepo('wrong-cp-tree');
    const marker = join(baseTmp, 'm-cp-tree');
    const res = runSessionLaneFlow({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      unintegratedRange,
      simulateWrongCherryPickTree: true,
    });
    assert.equal(res.outcome, 'wrong_cherry_pick_tree_stop');
    assert.equal(existsSync(marker), false);
  }

  // 3. HEAD drifts between two commits of a range -> stops before second cherry-pick and lane launch
  {
    const { repo, planDir, unintegratedRange } = setupResumeRepo('drift-range');
    const marker = join(baseTmp, 'm-drift-range');
    const res = runSessionLaneFlow({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      unintegratedRange,
      mutateBetweenReconciliations: () => {
        writeFileSync(join(repo, 'rogue.txt'), 'rogue\n', 'utf8');
        gitRun(repo, ['add', 'rogue.txt']);
        gitRun(repo, ['commit', '-q', '-m', 'rogue commit']);
      },
    });
    assert.equal(res.outcome, 'reconcile_drift_stop');
    assert.equal(res.reason, 'changed_head');
    assert.equal(existsSync(marker), false);
  }

  // 4. Wrong-parent result stops before lane launch
  {
    const { repo, planDir, c1 } = setupResumeRepo('wrong-parent');
    const marker = join(baseTmp, 'm-wrong-parent');
    const res = runSessionLaneFlow({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      unintegratedRange: c1,
      simulateWrongParent: true,
    });
    assert.equal(res.outcome, 'wrong_parent_stop');
    assert.equal(existsSync(marker), false);
  }

  // 5. Coordinator pre-review lane commit detects lane-local branch drift without discarding lane work
  {
    const { repo, planDir } = setupResumeRepo('lane-local-drift');
    const res = runSessionLaneFlow({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: join(baseTmp, 'm-lane-local'),
      mutateBeforeLanePreReviewCommit: (laneWt) => {
        gitRun(laneWt, ['checkout', '-q', '-b', 'unexpected-lane-branch']);
      },
    });
    assert.equal(res.outcome, 'lane_local_source_drift_stop');
  }

  // 6. Lane launch, fix relaunch, per-pick integration, and shared-file hooks stop BEFORE the guarded action
  const laneHookCases = [
    {
      label: 'lane-launch',
      opts: (repo) => ({ mutateBeforeLaneLaunch: () => gitRun(repo, ['checkout', '-q', '-b', 'drift-before-launch']) }),
      outcome: 'launch_drift_stop',
      reason: 'wrong_branch',
      check: (res, marker) => {
        assert.equal(res.laneWorktreeCreatedCount, 0);
        assert.equal(res.dispatchCount, 0);
        assert.equal(existsSync(marker), false);
      },
    },
    {
      label: 'lane-fix-relaunch',
      opts: (repo) => ({ runFixRound: true, mutateBeforeFixRelaunch: () => gitRun(repo, ['checkout', '-q', '-b', 'drift-before-fix']) }),
      outcome: 'fix_relaunch_drift_stop',
      reason: 'wrong_branch',
      check: (res) => {
        assert.equal(res.laneFixCount, 0);
        assert.equal(res.integratedPickCount, 0);
      },
    },
    {
      label: 'lane-int-first-pick',
      opts: (repo) => ({ mutateBeforeIntegration: () => gitRun(repo, ['checkout', '-q', '-b', 'unexpected-int-branch']) }),
      outcome: 'integration_drift_stop',
      reason: 'wrong_branch',
      check: (res) => {
        assert.equal(res.integratedPickCount, 0);
        assert.equal(res.sharedFileCommitCount, 0);
      },
    },
    {
      label: 'lane-int-between-picks',
      opts: (repo) => ({
        laneSecondCommit: true,
        mutateBetweenIntegrationPicks: () => gitRun(repo, ['checkout', '-q', '-b', 'drift-between-picks']),
      }),
      outcome: 'integration_drift_stop',
      reason: 'wrong_branch',
      check: (res, _marker, repo) => {
        assert.equal(res.integratedPickCount, 1, 'must stop before second lane pick');
        assert.equal(res.sharedFileCommitCount, 0);
        assert.equal(existsSync(join(repo, 'lane-second.txt')), false, 'second lane commit must never apply after drift');
      },
    },
    {
      label: 'lane-shared-commit',
      opts: (repo) => ({ mutateBeforeSharedFileCommit: () => gitRun(repo, ['checkout', '-q', '-b', 'unexpected-shared-branch']) }),
      outcome: 'shared_file_drift_stop',
      reason: 'wrong_branch',
      check: (res) => {
        assert.equal(res.sharedFileCommitCount, 0);
      },
    },
  ];
  for (const hc of laneHookCases) {
    const { repo, planDir } = setupResumeRepo(`hook-${hc.label}`);
    const marker = join(baseTmp, `m-${hc.label}`);
    const res = runSessionLaneFlow({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      ...hc.opts(repo),
    });
    assert.equal(res.outcome, hc.outcome, `lane hook ${hc.label}`);
    assert.equal(res.reason, hc.reason, `lane hook ${hc.label} reason`);
    hc.check(res, marker, repo);
  }

  // 7. Multi-commit integration from earlier authorized laneWorktreeBase onto a moved integration branch (R3-S2),
  //    plus wrong integrated tree stop and conflict stop without implicit rebind
  {
    const setupMovedBase = (name) => {
      const s = setupResumeRepo(name);
      const earlierAuthorizedBase = gitHead(s.repo);
      // Independent non-conflicting commit lands on integration branch before lane integrates
      writeFileSync(join(s.repo, 'independent.txt'), 'keep-independent-work\n', 'utf8');
      gitRun(s.repo, ['add', 'independent.txt']);
      gitRun(s.repo, ['commit', '-q', '-m', 'independent integration commit']);
      return { ...s, earlierAuthorizedBase };
    };

    // 7a. Clean 2-commit lane from earlier authorized laneWorktreeBase integrates both commits without losing independent work
    const okMoved = setupMovedBase('moved-base-ok');
    const okRes = runSessionLaneFlow({
      skillDir: buildSkillDir,
      cwd: okMoved.repo,
      planDir: okMoved.planDir,
      markerFile: join(baseTmp, 'm-moved-ok'),
      laneWorktreeBase: okMoved.earlierAuthorizedBase,
      laneSecondCommit: true,
    });
    assert.equal(okRes.outcome, 'completed');
    assert.equal(okRes.laneBase, okMoved.earlierAuthorizedBase);
    assert.equal(okRes.integratedPickCount, 2, 'must enumerate commits from laneWorktreeBase and pick both');
    assert.equal(readFileSync(join(okMoved.repo, 'independent.txt'), 'utf8'), 'keep-independent-work\n');
    assert.equal(readFileSync(join(okMoved.repo, 'lane-change.txt'), 'utf8'), 'from lane\n');
    assert.equal(readFileSync(join(okMoved.repo, 'lane-second.txt'), 'utf8'), 'second lane commit\n');

    // 7b. Wrong integrated tree (same parent, stray file) stops without rebinding or shared-file commit
    const badTree = setupMovedBase('moved-base-wrong-tree');
    const badTreeRes = runSessionLaneFlow({
      skillDir: buildSkillDir,
      cwd: badTree.repo,
      planDir: badTree.planDir,
      markerFile: join(baseTmp, 'm-moved-wrong-tree'),
      laneWorktreeBase: badTree.earlierAuthorizedBase,
      laneSecondCommit: true,
      simulateWrongIntegrationTree: true,
    });
    assert.equal(badTreeRes.outcome, 'integration_wrong_tree_stop');
    assert.equal(badTreeRes.sharedFileCommitCount, 0);

    // 7c. Conflicting lane commit vs integration branch edit stops cleanly via scratch-index check without implicit rebind
    const conflict = setupResumeRepo('int-conflict');
    const earlierBase = gitHead(conflict.repo);
    writeFileSync(join(conflict.repo, 'app.txt'), 'integration-side-change\n', 'utf8');
    gitRun(conflict.repo, ['add', 'app.txt']);
    gitRun(conflict.repo, ['commit', '-q', '-m', 'integration edits app.txt']);
    const headBeforeConflict = gitHead(conflict.repo);
    const conflictRes = runSessionLaneFlow({
      skillDir: buildSkillDir,
      cwd: conflict.repo,
      planDir: conflict.planDir,
      markerFile: join(baseTmp, 'm-int-conflict'),
      laneWorktreeBase: earlierBase,
      laneConflictContent: 'conflicting-lane-change\n',
    });
    assert.equal(conflictRes.outcome, 'integration_conflict_stop');
    assert.equal(conflictRes.integratedPickCount, 0, 'scratch-index divergence must stop before mutating checkout');
    assert.equal(conflictRes.sharedFileCommitCount, 0);
    assert.equal(gitHead(conflict.repo), headBeforeConflict);
    assert.equal(readFileSync(join(conflict.repo, 'app.txt'), 'utf8'), 'integration-side-change\n');
  }
});

test('2.2 operative instructions wire every vendor guard at its exact boundary, correct chronology, and valid dev-copy.mjs apply --checkout flag', () => {
  const g = inspectSkillGuards(buildSkillDir);
  assert.equal(g.devIntakeGuardFirst, true);
  assert.equal(g.devPreworkDeferredUntilAuth, true, 'Vendor §1.3 must defer mutating pre-work and .gitignore edits until after step 4 approval');
  assert.equal(g.devPlanStartCommitAfterApprovalAndSetup, true, 'Tracked plan-start bookkeeping commit must come after approval and branch setup only');
  assert.equal(g.devLaunchAndSourceGuard, true);
  assert.equal(g.devClaudeApplyGuard, true);
  assert.equal(g.devAntigravityApplyGuard, true, 'Antigravity post-review apply must be guarded before apply and before step 7 staging');
  assert.equal(g.devAntigravityApplyHasCheckoutFlag, true, 'Antigravity §6.1 apply command must include --checkout <workspace> before --source');
  assert.equal(g.devFixRelaunchGuard, true);
  assert.equal(g.devPhaseCommitGuard, true, 'Vendor §6.7 phase commit must check before commit and verify/rebind after');
  assert.equal(g.devBookkeepingCommitGuard, true, 'Vendor §6.7 bookkeeping must check before writing/committing and verify/rebind AFTER committing');
  assert.equal(g.devIntegrationGuard, true);
});

test('2.2 vendor path covers all §0 exits, origins, dirty edits (R3-S1), wrongPlanDirWiring, all drift hooks, real dev-copy.mjs apply --checkout contract, and all three developer modes', () => {
  const baseTmp = makeTemp('mstack-21b-vendor-');

  // 0. Real dev-copy.mjs apply refuses missing --checkout with exit 2 ("apply needs --checkout <value>")
  {
    const repo = initRepo(join(baseTmp, 'r-v-apply-cli'));
    const emptyPatch = join(baseTmp, 'empty.patch');
    writeFileSync(emptyPatch, '', 'utf8');
    const noCheckout = runDevCopyCli(vendorsSkillDir, ['apply', '--source', gitHead(repo), '--patch', emptyPatch], { cwd: repo });
    assert.equal(noCheckout.status, 2);
    assert.match(noCheckout.stderr, /apply needs --checkout <value>/);
    const withCheckout = runDevCopyCli(vendorsSkillDir, ['apply', '--checkout', repo, '--source', gitHead(repo), '--patch', emptyPatch], { cwd: repo });
    assert.equal(withCheckout.status, 0);
  }

  // 1. All §0 early exits (no work, Draft, stale spec, missing v1 coverage) -> zero probes, zero dispatches, zero mutation
  for (const [label, opts, expectedOutcome] of [
    ['nowork', { taskState: 'Closed', useHead: true, branch: 'main' }, 'no_work'],
    ['draft', { planStatus: 'Draft' }, 'draft_stop'],
    ['stale', { staleSpec: true }, 'stale_spec_stop'],
    ['cov', { missingScenario: true }, 'coverage_stop'],
  ]) {
    const repo = initRepo(join(baseTmp, `r-v-early-${label}`));
    const planDir = createFixturePlan(join(baseTmp, `p-v-early-${label}`), {
      repository: relative(join(baseTmp, `p-v-early-${label}`), repo),
      ...opts,
      closedCommit: opts.useHead ? gitHead(repo) : null,
    });
    const marker = join(baseTmp, `m-v-early-${label}`);
    const before = snapshotRepoState(repo, planDir);
    const res = runVendorDeliveryFlow({ skillDir: buildSkillDir, cwd: repo, planDir, markerFile: marker });
    assert.equal(res.outcome, expectedOutcome, `vendor early exit ${label}`);
    assert.equal(res.probeCount, 0);
    assert.equal(res.dispatchCount, 0);
    assert.equal(res.copyMakeCount, 0);
    assert.equal(res.preworkMutated, false);
    assert.equal(existsSync(marker), false);
    assert.deepEqual(snapshotRepoState(repo, planDir), before);
  }

  // 2. Vendor origin cases (missing, mismatched, matching explicit, unselected local-only)
  for (const [label, repoOrigin, selectedOrigin, expectedOutcome, expectedReason] of [
    ['missing-origin', null, 'https://example.invalid/org/repo.git', 'workspace_stop', 'wrong_origin'],
    ['wrong-origin', 'https://example.invalid/org/other.git', 'https://example.invalid/org/repo.git', 'workspace_stop', 'wrong_origin'],
    ['matching-origin', 'https://example.invalid/org/repo.git', 'https://example.invalid/org/repo.git', 'completed', undefined],
    ['local-only', null, undefined, 'completed', undefined],
  ]) {
    const repo = initRepo(join(baseTmp, `r-v-orig-${label}`), { origin: repoOrigin });
    const planDir = createFixturePlan(join(baseTmp, `p-v-orig-${label}`), {
      repository: relative(join(baseTmp, `p-v-orig-${label}`), repo),
    });
    const marker = join(baseTmp, `m-v-orig-${label}`);
    const before = snapshotRepoState(repo, planDir);
    const res = runVendorDeliveryFlow({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      mode: 'copy',
      selectedOrigin,
    });
    assert.equal(res.outcome, expectedOutcome, `vendor origin ${label}`);
    if (expectedReason) {
      assert.equal(res.reason, expectedReason);
      assert.equal(res.copyMakeCount, 0);
      assert.equal(res.dispatchCount, 0);
      assert.equal(existsSync(marker), false);
      assert.deepEqual(snapshotRepoState(repo, planDir), before);
    } else {
      assert.equal(existsSync(marker), true);
    }
  }

  // 3. Vendor dirty tracked edits with and without phase record + untracked work (R3-S1)
  {
    for (const mode of ['copy', 'checkout']) {
      const repo = initRepo(join(baseTmp, `r-v-dirty-no-${mode}`));
      const planDir = createFixturePlan(join(baseTmp, `p-v-dirty-no-${mode}`), {
        repository: relative(join(baseTmp, `p-v-dirty-no-${mode}`), repo),
      });
      writeFileSync(join(repo, 'app.txt'), 'local-edit\n', 'utf8');
      writeFileSync(join(repo, 'notes.tmp'), 'keep-me\n', 'utf8');
      const marker = join(baseTmp, `m-v-dirty-no-${mode}`);
      const before = snapshotRepoState(repo, planDir);
      const res = runVendorDeliveryFlow({
        skillDir: buildSkillDir,
        cwd: repo,
        planDir,
        markerFile: marker,
        mode,
        phaseRecordPresent: false,
      });
      assert.equal(res.outcome, 'dirty_tracked_stop', `vendor ${mode} dirty without record`);
      assert.equal(res.probeResults[0].json.counts.tracked, 1);
      assert.equal(res.probeResults[0].json.counts.untracked, 1);
      assert.equal(res.copyMakeCount, 0);
      assert.equal(res.dispatchCount, 0);
      assert.equal(existsSync(marker), false);
      assert.deepEqual(snapshotRepoState(repo, planDir), before);
    }

    // With valid phase record (checkout mode) + pre-existing untracked work: proceeds and preserves untracked file
    const repoRec = initRepo(join(baseTmp, 'r-v-dirty-yes'));
    const planRec = createFixturePlan(join(baseTmp, 'p-v-dirty-yes'), {
      repository: relative(join(baseTmp, 'p-v-dirty-yes'), repoRec),
    });
    writeFileSync(join(repoRec, 'app.txt'), 'recorded-phase-edit\n', 'utf8');
    writeFileSync(join(repoRec, 'notes.tmp'), 'keep-me\n', 'utf8');
    const resRec = runVendorDeliveryFlow({
      skillDir: buildSkillDir,
      cwd: repoRec,
      planDir: planRec,
      markerFile: join(baseTmp, 'm-v-dirty-yes'),
      mode: 'checkout',
      phaseRecordPresent: true,
    });
    assert.equal(resRec.outcome, 'completed');
    assert.equal(readFileSync(join(repoRec, 'notes.tmp'), 'utf8'), 'keep-me\n');
  }

  // 4. wrongPlanDirWiring on BOTH writer paths stops before worker/copy creation (Task 2.1 step 7)
  {
    const intended = initRepo(join(baseTmp, 'wp-intended', 'app'));
    const decoy = initRepo(join(baseTmp, 'wp-decoy', 'app'));
    const realPlanDir = createFixturePlan(join(baseTmp, 'wp-intended', 'plans', 'p1'), {
      repository: '../../app',
    });
    const wrongPlanDir = join(baseTmp, 'wp-decoy', 'plans', 'p1');
    mkdirSync(wrongPlanDir, { recursive: true });
    const before = snapshotRepoState(intended, realPlanDir);

    const sMarker = join(baseTmp, 'm-wp-session');
    const sRes = runSessionIntakeAndSingle({
      skillDir: buildSkillDir,
      cwd: intended,
      planDir: realPlanDir,
      markerFile: sMarker,
      wrongPlanDirWiring: wrongPlanDir,
    });
    assert.equal(sRes.outcome, 'workspace_stop');
    assert.equal(sRes.reason, 'wrong_root');
    assert.equal(sRes.dispatchCount, 0);
    assert.equal(existsSync(sMarker), false);

    const vMarker = join(baseTmp, 'm-wp-vendor');
    const vRes = runVendorDeliveryFlow({
      skillDir: buildSkillDir,
      cwd: intended,
      planDir: realPlanDir,
      markerFile: vMarker,
      mode: 'copy',
      wrongPlanDirWiring: wrongPlanDir,
    });
    assert.equal(vRes.outcome, 'workspace_stop');
    assert.equal(vRes.reason, 'wrong_root');
    assert.equal(vRes.copyMakeCount, 0);
    assert.equal(vRes.dispatchCount, 0);
    assert.equal(existsSync(vMarker), false);
    assert.deepEqual(snapshotRepoState(intended, realPlanDir), before);
    assert.ok(existsSync(decoy));
  }

  // 5. Branch denial leaves checkout untouched (no early .gitignore/pre-work mutation)
  {
    const repo = initRepo(join(baseTmp, 'r-v-deny'));
    const planDir = createFixturePlan(join(baseTmp, 'p-v-deny'), {
      repository: relative(join(baseTmp, 'p-v-deny'), repo),
    });
    const before = snapshotRepoState(repo, planDir);
    const res = runVendorDeliveryFlow({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: join(baseTmp, 'm-v-deny'),
      destinationBranch: 'plan/work',
      authorizeBranchCreation: false,
    });
    assert.equal(res.outcome, 'branch_creation_denied');
    assert.equal(res.preworkMutated, false);
    assert.equal(res.copyMakeCount, 0);
    assert.equal(res.dispatchCount, 0);
    assert.deepEqual(snapshotRepoState(repo, planDir), before);
  }

  // 6. Table-driven drift hooks on every vendor boundary, asserting the guarded action NEVER runs
  const vendorHookCases = [
    {
      label: 'plan-start-commit',
      inRepo: true,
      mode: 'copy',
      opts: (repo) => ({
        mutateBeforePlanStartCommit: () => gitRun(repo, ['checkout', '-q', '-b', 'drift-before-plan-start']),
      }),
      outcome: 'plan_start_drift_stop',
      reason: 'wrong_branch',
      check: (res, marker) => {
        assert.equal(res.planStartCommitCount, 0);
        assert.equal(res.copyMakeCount, 0);
        assert.equal(res.dispatchCount, 0);
        assert.equal(existsSync(marker), false);
      },
    },
    {
      label: 'copy-make-claude',
      inRepo: false,
      mode: 'copy',
      opts: (repo) => ({
        mutateBeforeCopyMake: () => gitRun(repo, ['checkout', '-q', '-b', 'drift-before-copy-make']),
      }),
      outcome: 'launch_drift_stop',
      reason: 'wrong_branch',
      check: (res, marker) => {
        assert.equal(res.copyMakeCount, 0);
        assert.equal(res.dispatchCount, 0);
        assert.equal(existsSync(marker), false);
      },
    },
    {
      label: 'copy-make-antigravity',
      inRepo: false,
      mode: 'antigravity-copy',
      opts: (repo) => ({
        mutateBeforeCopyMake: () => gitRun(repo, ['checkout', '-q', '-b', 'drift-before-ag-copy']),
      }),
      outcome: 'launch_drift_stop',
      reason: 'wrong_branch',
      check: (res, marker) => {
        assert.equal(res.copyMakeCount, 0);
        assert.equal(res.dispatchCount, 0);
        assert.equal(existsSync(marker), false);
      },
    },
    {
      label: 'checkout-launch',
      inRepo: false,
      mode: 'checkout',
      opts: (repo) => ({
        mutateBeforeCopyMake: () => gitRun(repo, ['checkout', '-q', '-b', 'drift-before-checkout-launch']),
      }),
      outcome: 'launch_drift_stop',
      reason: 'wrong_branch',
      check: (res, marker) => {
        assert.equal(res.dispatchCount, 0);
        assert.equal(existsSync(marker), false);
      },
    },
    {
      label: 'same-sha-r1-apply-claude',
      inRepo: false,
      mode: 'copy',
      opts: (repo) => ({
        mutateBeforeRound1Apply: () => gitRun(repo, ['checkout', '-q', '-b', 'same-sha-before-r1-apply']),
      }),
      outcome: 'apply_drift_stop',
      reason: 'wrong_branch',
      check: (res, _marker, repo) => {
        assert.equal(res.round1ApplyCount, 0);
        assert.equal(readFileSync(join(repo, 'app.txt'), 'utf8'), 'v1\n');
      },
    },
    {
      label: 'same-sha-r1-apply-antigravity',
      inRepo: false,
      mode: 'antigravity-copy',
      opts: (repo) => ({
        mutateBeforeRound1Apply: () => gitRun(repo, ['checkout', '-q', '-b', 'same-sha-before-ag-apply']),
      }),
      outcome: 'ag_apply_drift_stop',
      reason: 'wrong_branch',
      check: (res, _marker, repo) => {
        assert.equal(res.round1ApplyCount, 0);
        assert.equal(readFileSync(join(repo, 'app.txt'), 'utf8'), 'v1\n');
      },
    },
    {
      label: 'fix-relaunch-copy',
      inRepo: false,
      mode: 'copy',
      opts: (repo) => ({
        runFixRound: true,
        mutateBeforeFixRelaunch: () => gitRun(repo, ['checkout', '-q', '-b', 'drift-before-fix-relaunch']),
      }),
      outcome: 'fix_relaunch_drift_stop',
      reason: 'wrong_branch',
      check: (res, _marker, repo) => {
        assert.equal(res.fixLaunchCount, 0);
        assert.equal(res.fixApplyCount, 0);
        assert.equal(readFileSync(join(repo, 'app.txt'), 'utf8'), 'v2-from-copy\n');
      },
    },
    {
      label: 'fix-apply-copy',
      inRepo: false,
      mode: 'copy',
      opts: (repo) => ({
        runFixRound: true,
        mutateBeforeFixApply: () => gitRun(repo, ['checkout', '-q', '-b', 'drift-before-fix-apply']),
      }),
      outcome: 'fix_apply_drift_stop',
      reason: 'wrong_branch',
      check: (res, _marker, repo) => {
        assert.equal(res.fixLaunchCount, 1);
        assert.equal(res.fixApplyCount, 0);
        assert.equal(readFileSync(join(repo, 'app.txt'), 'utf8'), 'v2-from-copy\n');
      },
    },
    {
      label: 'phase-commit-copy',
      inRepo: false,
      mode: 'copy',
      opts: (repo) => ({
        mutateBeforePhaseCommit: () => gitRun(repo, ['checkout', '-q', '-b', 'drift-before-phase-commit']),
      }),
      outcome: 'commit_drift_stop',
      reason: 'wrong_branch',
      check: (res) => {
        assert.equal(res.phaseCommitCount, 0);
      },
    },
    {
      label: 'phase-commit-checkout',
      inRepo: false,
      mode: 'checkout',
      opts: (repo) => ({
        mutateBeforePhaseCommit: () => gitRun(repo, ['checkout', '-q', '-b', 'drift-before-co-commit']),
      }),
      outcome: 'commit_drift_stop',
      reason: 'wrong_branch',
      check: (res) => {
        assert.equal(res.phaseCommitCount, 0);
      },
    },
    {
      label: 'same-sha-bookkeeping',
      inRepo: true,
      mode: 'copy',
      opts: (repo) => ({
        mutateBeforeBookkeeping: () => gitRun(repo, ['checkout', '-q', '-b', 'same-sha-before-bookkeeping']),
      }),
      outcome: 'bookkeeping_drift_stop',
      reason: 'wrong_branch',
      check: (res) => {
        assert.equal(res.phaseCommitCount, 1);
        assert.equal(res.bookkeepingCommitCount, 0);
      },
    },
  ];

  for (const vc of vendorHookCases) {
    const repo = initRepo(join(baseTmp, `r-vh-${vc.label}`));
    let planDir;
    if (vc.inRepo) {
      gitRun(repo, ['checkout', '-q', '-b', 'plan/work']);
      planDir = createFixturePlan(join(repo, 'docs', 'plans', 'p1'), {
        repository: 'this repository',
        base: 'main',
        branch: 'plan/work',
      });
      gitRun(repo, ['add', 'docs']);
      gitRun(repo, ['commit', '-q', '-m', 'add tracked plan']);
    } else {
      planDir = createFixturePlan(join(baseTmp, `p-vh-${vc.label}`), {
        repository: relative(join(baseTmp, `p-vh-${vc.label}`), repo),
      });
    }
    const marker = join(baseTmp, `m-vh-${vc.label}`);
    const res = runVendorDeliveryFlow({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      mode: vc.mode,
      ...vc.opts(repo),
    });
    assert.equal(res.outcome, vc.outcome, `vendor hook ${vc.label}`);
    assert.equal(res.reason, vc.reason, `vendor hook ${vc.label} reason`);
    vc.check(res, marker, repo);
  }

  // 7. Mismatched copy source SHA stops before launch/apply; valid copy + fix round (--previous) + plan-start commit + antigravity-copy + checkout mode all succeed
  {
    const repo = initRepo(join(baseTmp, 'r-v-src'));
    const planDir = createFixturePlan(join(baseTmp, 'p-v-src'), {
      repository: relative(join(baseTmp, 'p-v-src'), repo),
    });
    const marker = join(baseTmp, 'm-v-src');
    const res = runVendorDeliveryFlow({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: marker,
      mode: 'copy',
      simulateMismatchedCopySource: true,
    });
    assert.equal(res.outcome, 'source_mismatch_stop');
    assert.equal(res.dispatchCount, 0);
    assert.equal(existsSync(marker), false);

    // Valid copy + plan-start bookkeeping commit + fix round (--previous) + preserved untracked file
    const repoFix = initRepo(join(baseTmp, 'r-v-fix'));
    gitRun(repoFix, ['checkout', '-q', '-b', 'plan/work']);
    const planFix = createFixturePlan(join(repoFix, 'docs', 'plans', 'p1'), {
      repository: 'this repository',
      base: 'main',
      branch: 'plan/work',
    });
    gitRun(repoFix, ['add', 'docs']);
    gitRun(repoFix, ['commit', '-q', '-m', 'add tracked plan']);
    writeFileSync(join(repoFix, 'keep-untracked.txt'), 'keep\n', 'utf8');
    const okFix = runVendorDeliveryFlow({
      skillDir: buildSkillDir,
      cwd: repoFix,
      planDir: planFix,
      markerFile: join(baseTmp, 'm-v-fix'),
      mode: 'copy',
      commitPlanStart: true,
      runFixRound: true,
    });
    assert.equal(okFix.outcome, 'completed');
    assert.equal(okFix.planStartCommitCount, 1);
    assert.equal(okFix.fixApplyCount, 1);
    assert.equal(readFileSync(join(repoFix, 'app.txt'), 'utf8'), 'v3-fixed-in-copy\n');
    assert.equal(readFileSync(join(repoFix, 'keep-untracked.txt'), 'utf8'), 'keep\n');

    // Valid antigravity-copy mode
    const repoAg = initRepo(join(baseTmp, 'r-v-ag-ok'));
    const planAg = createFixturePlan(join(baseTmp, 'p-v-ag-ok'), {
      repository: relative(join(baseTmp, 'p-v-ag-ok'), repoAg),
    });
    const okAg = runVendorDeliveryFlow({
      skillDir: buildSkillDir,
      cwd: repoAg,
      planDir: planAg,
      markerFile: join(baseTmp, 'm-v-ag-ok'),
      mode: 'antigravity-copy',
    });
    assert.equal(okAg.outcome, 'completed');
    assert.equal(okAg.round1ApplyCount, 1);
    assert.equal(readFileSync(join(repoAg, 'app.txt'), 'utf8'), 'v2-from-copy\n');

    // Valid checkout mode
    const repoCo = initRepo(join(baseTmp, 'r-v-co'));
    const planCo = createFixturePlan(join(baseTmp, 'p-v-co'), {
      repository: relative(join(baseTmp, 'p-v-co'), repoCo),
    });
    const okCo = runVendorDeliveryFlow({
      skillDir: buildSkillDir,
      cwd: repoCo,
      planDir: planCo,
      markerFile: join(baseTmp, 'm-v-co'),
      mode: 'checkout',
    });
    assert.equal(okCo.outcome, 'completed');
    assert.equal(readFileSync(join(repoCo, 'app.txt'), 'utf8'), 'v2-from-checkout\n');
  }
});

test('2.1 & 2.2 text-anchored mutation checks (simulated harness against real CLIs; not live host tests) catch isolated single-guard deletions', () => {
  const baseTmp = makeTemp('mstack-21b-mut-');

  function cloneAndMutate(label, relPath, transform) {
    const copy = join(baseTmp, `skill-${label}`);
    cpSync(buildSkillDir, copy, { recursive: true });
    const full = join(copy, relPath);
    const before = readFileSync(full, 'utf8');
    const afterText = transform(before);
    assert.notEqual(afterText, before, `mutation ${label} must actually change ${relPath}`);
    writeFileSync(full, afterText, 'utf8');
    return copy;
  }

  // 1. Delete ONLY §7.1 lane integration guard (retaining §7.2 shared-file guard) -> text-anchored check fails and simulated drift slips through
  {
    const copy = cloneAndMutate('only-sec7-1', 'references/lanes-review-and-delivery.md', (text) => {
      const s71 = extractNumberedItem(extractSection(text, '## Section 7: Integration and local validation'), 1);
      return text.replace(s71, s71.replace(/before each lane (?:integration|pick)/i, 'REMOVED_BOUNDARY'));
    });
    const g = inspectSkillGuards(copy);
    assert.equal(g.sessionLaneIntegrationGuard, false, 'deleting only §7.1 guard must fail sessionLaneIntegrationGuard');
    assert.equal(g.sessionSharedFileCommitGuard, true, '§7.2 shared-file guard must stay intact');

    const repo = initRepo(join(baseTmp, 'r-mut-71'));
    const planDir = createFixturePlan(join(baseTmp, 'p-mut-71'), {
      repository: relative(join(baseTmp, 'p-mut-71'), repo),
    });
    const simulated = runSessionLaneFlow({
      skillDir: copy,
      cwd: repo,
      planDir,
      markerFile: join(baseTmp, 'm-mut-71'),
      mutateBeforeIntegration: () => { gitRun(repo, ['checkout', '-q', '-b', 'sneaky-int']); },
    });
    assert.notEqual(simulated.outcome, 'integration_drift_stop', 'removing §7.1 guard must visibly break text-anchored integration stop');
  }

  // 2. Delete ONLY §6.7 vendor bookkeeping guard (retaining phase commit guard) -> text-anchored check fails and simulated drift slips through
  {
    const copy = cloneAndMutate('only-sec6-7-book', 'references/developer-brief-and-delivery.md', (text) => {
      const line = text.split('\n').find((l) => /dev-copy\.mjs remove/.test(l));
      return text.replace(line, line.replace(/Workspace guard|workspace-check\.mjs/g, 'REMOVED'));
    });
    const g = inspectSkillGuards(copy);
    assert.equal(g.devBookkeepingCommitGuard, false, 'deleting only §6.7 bookkeeping guard must fail devBookkeepingCommitGuard');
    assert.equal(g.devPhaseCommitGuard, true, '§6.7 phase commit guard must stay intact');

    const repo = initRepo(join(baseTmp, 'r-mut-67book'));
    const planDir = createFixturePlan(join(repo, 'docs', 'plans', 'p1'), { repository: 'this repository' });
    gitRun(repo, ['add', 'docs']);
    gitRun(repo, ['commit', '-q', '-m', 'add plan']);
    const simulated = runVendorDeliveryFlow({
      skillDir: copy,
      cwd: repo,
      planDir,
      markerFile: join(baseTmp, 'm-mut-67book'),
      mode: 'copy',
      mutateBeforeBookkeeping: () => { gitRun(repo, ['checkout', '-q', '-b', 'sneaky-book']); },
    });
    assert.notEqual(simulated.outcome, 'bookkeeping_drift_stop', 'removing §6.7 bookkeeping guard must visibly break text-anchored bookkeeping stop');
  }

  // 3. Mutate origin instruction text -> fails sessionPassesOriginOnStdin and text-anchored simulation omits origin
  {
    const copy = cloneAndMutate('omit-origin-text', 'references/lanes-intake-and-briefs.md', (text) =>
      text.replace(/never infer it from the checkout/i, 'infer it or omit it'));
    assert.equal(inspectSkillGuards(copy).sessionPassesOriginOnStdin, false);

    const repo = initRepo(join(baseTmp, 'r-mut-origin'), { origin: 'https://example.invalid/org/wrong.git' });
    const planDir = createFixturePlan(join(baseTmp, 'p-mut-origin'), {
      repository: relative(join(baseTmp, 'p-mut-origin'), repo),
    });
    const simulated = runSessionIntakeAndSingle({
      skillDir: copy,
      cwd: repo,
      planDir,
      markerFile: join(baseTmp, 'm-mut-origin'),
      selectedOrigin: 'https://example.invalid/org/right.git',
    });
    assert.notEqual(simulated.outcome, 'workspace_stop', 'mutating origin instruction text must break text-anchored origin check');
  }

  // 4. Delete ONLY "before every direct item" in Single bullet (keeping other mentions!) -> fails sessionSingleDirectCommitGuard
  {
    const copy = cloneAndMutate('single-direct-phrase', 'references/lanes-review-and-delivery.md', (text) =>
      text.replace(/before every direct item/i, 'REMOVED_DIRECT'));
    assert.equal(inspectSkillGuards(copy).sessionSingleDirectCommitGuard, false);
  }

  // 5. Invert verify/rebind order in vendor §6.7 bookkeeping (put verify BEFORE write/commit) -> fails devBookkeepingCommitGuard
  {
    const copy = cloneAndMutate('invert-book-order', 'references/developer-brief-and-delivery.md', (text) => {
      const line = text.split('\n').find((l) => /dev-copy\.mjs remove/.test(l));
      return text.replace(line, line.replace(/after the bookkeeping commit/i, 'before the bookkeeping write'));
    });
    assert.equal(inspectSkillGuards(copy).devBookkeepingCommitGuard, false);
  }

  // 6. Mutate SKILL.md §0 to invoke workspace-check.mjs -> fails sec0ProbesWorkspace AND Draft early exit probes > 0
  {
    const copy = cloneAndMutate('sec0-illegal-probe', 'SKILL.md', (text) =>
      text.replace('### Plan folder reading, first (read-only)', '### Plan folder reading, first (read-only)\n\nRun `scripts/workspace-check.mjs` here.'));
    assert.equal(inspectSkillGuards(copy).sec0ProbesWorkspace, true);
    const repo = initRepo(join(baseTmp, 'r-mut-sec0'));
    const planDir = createFixturePlan(join(baseTmp, 'p-mut-sec0'), {
      repository: relative(join(baseTmp, 'p-mut-sec0'), repo),
      planStatus: 'Draft',
    });
    const res = runSessionIntakeAndSingle({ skillDir: copy, cwd: repo, planDir, markerFile: join(baseTmp, 'm-mut-sec0') });
    assert.ok(res.probeCount > 0, 'illegal §0 probe must be detected by probeCount');
  }

  // 7. Individual isolated text-anchor mutations for every remaining guard
  const isolatedTextMutations = [
    ['private-head', 'references/lanes-intake-and-briefs.md', 'sessionCapturesPrivateHead', (t) => t.replace('git --no-lazy-fetch rev-parse --verify HEAD', 'REMOVED_CAPTURE')],
    ['exit2-null-pairs', 'references/lanes-intake-and-briefs.md', 'strictExit2NullAndFixedPairs', (t) => t.replace(/`counts` is `null`/i, 'counts optional')],
    ['branch-preserves-head', 'references/lanes-intake-and-briefs.md', 'transitionParentAndBranchPreserveHead', (t) => t.replace(/branch creation preserves/i, 'branch creation ignores')],
    ['non-plan-prework', 'references/lanes-intake-and-briefs.md', 'sessionNonPlanPreworkPreserved', (t) => t.replace(/For non-plan work/i, 'REMOVED_NON_PLAN')],
    ['git-index-file', 'references/lanes-intake-and-briefs.md', 'scratchIndexExplicitGitIndexFile', (t) => t.replace(/GIT_INDEX_FILE/g, 'REMOVED_IDX')],
    ['apply-3way-nowarn', 'references/lanes-intake-and-briefs.md', 'scratchIndexApply3WayNowarn', (t) => t.replace('git apply --cached -3 --whitespace=nowarn', 'git apply --cached')],
    ['merge-tree-wg4', 'references/lanes-intake-and-briefs.md', 'mergeAndRebaseExpectedTreeRule', (t) => t.replace(/git merge-tree --write-tree/g, 'REMOVED_MT')],
    ['rebase-chained-s71', 'references/lanes-review-and-delivery.md', 'mergeAndRebaseExpectedTreeRule', (t) => t.replace(/chained scratch/gi, 'REMOVED_CHAIN')],
    ['lane-launch-record', 'references/lanes-intake-and-briefs.md', 'sessionLaneLaunchRecordsLocalTuple', (t) => t.replace(/initial expected lane `HEAD`/i, 'REMOVED_INIT_HEAD')],
    ['lane-prereview-advance', 'references/lanes-review-and-delivery.md', 'sessionLanePreReviewAdvancesLaneHead', (t) => t.replace(/after each coordinator commit/i, 'REMOVED_ADVANCE')],
    ['progress-sec5', 'references/lanes-intake-and-briefs.md', 'sessionProgressSec5Guard', (t) => {
      const s = extractSection(t, '## Section 5: Lane brief template').split('\n1. ')[0];
      return t.replace(s, s.replace(/only after an actual authorized commit/i, 'REMOVED_P5'));
    }],
    ['progress-sec6-6', 'references/lanes-review-and-delivery.md', 'sessionProgressSec6Step6Guard', (t) => {
      const s = extractNumberedItem(extractSection(t, '## Section 6: Review loop details'), 6);
      return t.replace(s, s.replace(/before writing `progress\.md`/i, 'REMOVED_P66'));
    }],
    ['progress-sec7-map', 'references/lanes-review-and-delivery.md', 'sessionProgressSec7MappingGuard', (t) => {
      const s71 = extractNumberedItem(extractSection(t, '## Section 7: Integration and local validation'), 1);
      const p2 = s71.split('\n').slice(1).join('\n');
      return t.replace(p2, p2.replace(/only after an actual authorized commit/i, 'REMOVED_P71'));
    }],
    ['conflict-fresh-review', 'references/lanes-review-and-delivery.md', 'conflictStopRequiresFreshReview', (t) => t.replace(/fresh review/i, 'REMOVED_REVIEW')],
    ['single-rebind', 'references/lanes-review-and-delivery.md', 'sessionSingleRebindCheck', (t) => {
      const line = t.match(/^- \*\*Single mode[^\n]+/m)[0];
      return t.replace(line, line.replace(/before rebinding/i, 'REMOVED_REBIND'));
    }],
    ['lane-prereview', 'references/lanes-review-and-delivery.md', 'sessionLanePreReviewCommitGuard', (t) => t.replace(/lane-local (?:source|tuple)/i, 'REMOVED_LOCAL')],
    ['dev-fix-relaunch', 'references/developer-brief-and-delivery.md', 'devFixRelaunchGuard', (t) => {
      const s = extractNumberedItem(extractSection(t, '### Section 6: Phase review loop details'), 5);
      return t.replace(s, s.replace(/before launching any fix round/i, 'REMOVED_FIX'));
    }],
    ['dev-plan-start', 'references/developer-brief-and-delivery.md', 'devPlanStartCommitAfterApprovalAndSetup', (t) => {
      const s = extractNumberedItem(extractSection(t, '### Section 1: Intake checklist'), 7);
      return t.replace(s, s.replace(/before.*plan-start bookkeeping commit/i, 'REMOVED_PLAN_START'));
    }],
    ['dev-claude-apply', 'references/developer-brief-and-delivery.md', 'devClaudeApplyGuard', (t) => t.replace(/before every `apply`/i, 'REMOVED_CLAUDE_APPLY')],
    ['dev-ag-apply', 'references/developer-brief-and-delivery.md', 'devAntigravityApplyGuard', (t) => t.replace(/before running post-review `dev-copy\.mjs apply`/i, 'REMOVED_AG_APPLY')],
    ['dev-ag-checkout-flag', 'references/developer-brief-and-delivery.md', 'devAntigravityApplyHasCheckoutFlag', (t) => t.replace('dev-copy.mjs apply --checkout <workspace> --source <source> --patch <patch>', 'dev-copy.mjs apply --source <source> --patch <patch>')],
    ['dev-phase-commit', 'references/developer-brief-and-delivery.md', 'devPhaseCommitGuard', (t) => t.replace(/before the phase commit/i, 'REMOVED_PHASE_COMMIT')],
  ];
  for (const [label, relPath, prop, fn] of isolatedTextMutations) {
    const copy = cloneAndMutate(label, relPath, fn);
    assert.equal(inspectSkillGuards(copy)[prop], false, `isolated text-anchor mutation ${label} must fail ${prop}`);
  }
});

test('2.3 two-layout portability: packaged plugin and standalone skill copy handle legacy/v1 start, valid/invalid v2/v3 resume, stale linked worktree, missing helper, and wrong-root recovery', () => {
  const baseTmp = makeTemp('mstack-21b-port-');

  const standaloneBuildDir = join(baseTmp, 'standalone-skills', 'mstack-build');
  cpSync(buildSkillDir, standaloneBuildDir, { recursive: true });
  const standaloneVendorsDir = join(baseTmp, 'standalone-vendors', 'mstack-vendors');
  cpSync(vendorsSkillDir, standaloneVendorsDir, { recursive: true });

  const layouts = [
    { name: 'packaged-plugin', skillDir: buildSkillDir, vendorsDir: vendorsSkillDir },
    { name: 'standalone-copy', skillDir: standaloneBuildDir, vendorsDir: standaloneVendorsDir },
  ];

  for (const layout of layouts) {
    const ltTmp = join(baseTmp, layout.name);
    mkdirSync(ltTmp, { recursive: true });

    // 1. Clean legacy unmarked plan start (no mstack-vendors needed)
    {
      const repo = initRepo(join(ltTmp, 'r-legacy'));
      const planDir = createFixturePlan(join(ltTmp, 'p-legacy'), {
        repository: relative(join(ltTmp, 'p-legacy'), repo),
        v1: false,
      });
      const cov = spawnSync(process.execPath, [join(layout.skillDir, 'scripts', 'scenario-coverage.mjs'), planDir], {
        cwd: repo,
        encoding: 'utf8',
      });
      assert.equal(cov.status, 0);
      assert.equal(JSON.parse(cov.stdout).mode, 'legacy');
      const marker = join(ltTmp, 'm-legacy');
      const res = runSessionIntakeAndSingle({ skillDir: layout.skillDir, cwd: repo, planDir, markerFile: marker });
      assert.equal(res.outcome, 'completed');
      assert.equal(existsSync(marker), true);
    }

    // 2. Clean Scenario coverage: v1 resume
    {
      const repo = initRepo(join(ltTmp, 'r-v1'));
      gitRun(repo, ['checkout', '-q', '-b', 'plan/v1-work']);
      const planDir = createFixturePlan(join(ltTmp, 'p-v1'), {
        repository: relative(join(ltTmp, 'p-v1'), repo),
        v1: true,
        base: 'main',
        branch: 'plan/v1-work',
      });
      const cov = spawnSync(process.execPath, [join(layout.skillDir, 'scripts', 'scenario-coverage.mjs'), planDir], {
        cwd: repo,
        encoding: 'utf8',
      });
      assert.equal(cov.status, 0);
      assert.equal(JSON.parse(cov.stdout).mode, 'v1');
      const marker = join(ltTmp, 'm-v1');
      const res = runSessionIntakeAndSingle({ skillDir: layout.skillDir, cwd: repo, planDir, markerFile: marker });
      assert.equal(res.outcome, 'completed');
      assert.equal(existsSync(marker), true);
    }

    // 3. Invalid v2 and v3 resume fail closed
    {
      const v2Res = spawnSync(process.execPath, [join(layout.skillDir, 'scripts', 'profile-policy.mjs'), 'resume-v2', 'sha1'], {
        input: '# Progress: Bad v2\n\n## Log\n- 2026-12-17 10:00 Profile execution v2: tampered.\n',
        encoding: 'utf8',
      });
      assert.notEqual(v2Res.status, 0);

      const v3Res = spawnSync(process.execPath, [join(layout.skillDir, 'scripts', 'budget.mjs'), 'resume-v3', 'sha1'], {
        input: '# Progress: Bad v3\n\n## Log\n- 2026-12-17 10:00 Profile execution v3: tampered.\n',
        encoding: 'utf8',
      });
      assert.notEqual(v3Res.status, 0);
    }

    // 4. Stale linked worktree -> branch_occupied, no auto-prune
    {
      const repo = initRepo(join(ltTmp, 'r-stale-wt'));
      gitRun(repo, ['branch', 'plan/stale']);
      const staleWt = join(ltTmp, 'wt-stale');
      gitRun(repo, ['worktree', 'add', '-q', staleWt, 'plan/stale']);
      rmSync(staleWt, { recursive: true, force: true });
      const planDir = createFixturePlan(join(ltTmp, 'p-stale-wt'), {
        repository: relative(join(ltTmp, 'p-stale-wt'), repo),
        base: 'main',
        branch: 'plan/stale',
      });
      const before = snapshotRepoState(repo, planDir);
      const marker = join(ltTmp, 'm-stale-wt');
      const res = runSessionIntakeAndSingle({ skillDir: layout.skillDir, cwd: repo, planDir, markerFile: marker });
      assert.equal(res.outcome, 'workspace_stop');
      assert.equal(res.reason, 'branch_occupied');
      assert.equal(res.next, 'reopen_branch_worktree');
      assert.equal(existsSync(marker), false);
      assert.deepEqual(snapshotRepoState(repo, planDir), before);
      assert.match(gitRun(repo, ['worktree', 'list', '--porcelain']).stdout, /prunable/);
    }

    // 5. Wrong root -> zero mutation/dispatch on both paths -> corrected selection succeeds
    {
      const intended = initRepo(join(ltTmp, 'intended', 'app'));
      const wrong = initRepo(join(ltTmp, 'wrong', 'app'));
      const planDir = createFixturePlan(join(ltTmp, 'p-recover'), {
        repository: relative(join(ltTmp, 'p-recover'), intended),
      });

      const beforeWrong = snapshotRepoState(wrong, planDir);
      const beforeIntended = snapshotRepoState(intended, planDir);
      const sRefused = runSessionIntakeAndSingle({ skillDir: layout.skillDir, cwd: wrong, planDir, markerFile: join(ltTmp, 'm-rec-s') });
      assert.equal(sRefused.outcome, 'workspace_stop');
      assert.equal(sRefused.reason, 'wrong_root');
      assert.equal(sRefused.next, 'reopen_intended_checkout');
      assert.deepEqual(snapshotRepoState(wrong, planDir), beforeWrong);
      assert.deepEqual(snapshotRepoState(intended, planDir), beforeIntended);

      const vRefused = runVendorDeliveryFlow({
        skillDir: layout.skillDir,
        vendorsDir: layout.vendorsDir,
        cwd: wrong,
        planDir,
        markerFile: join(ltTmp, 'm-rec-v'),
        mode: 'copy',
      });
      assert.equal(vRefused.outcome, 'workspace_stop');
      assert.equal(vRefused.reason, 'wrong_root');
      assert.equal(vRefused.next, 'reopen_intended_checkout');
      assert.deepEqual(snapshotRepoState(wrong, planDir), beforeWrong);
      assert.deepEqual(snapshotRepoState(intended, planDir), beforeIntended);

      const vRetry = runVendorDeliveryFlow({
        skillDir: layout.skillDir,
        vendorsDir: layout.vendorsDir,
        cwd: intended,
        planDir,
        markerFile: join(ltTmp, 'm-rec-v-ok'),
        mode: 'copy',
      });
      assert.equal(vRetry.outcome, 'completed');

      const sRetry = runSessionIntakeAndSingle({ skillDir: layout.skillDir, cwd: intended, planDir, markerFile: join(ltTmp, 'm-rec-s-ok') });
      assert.equal(sRetry.outcome, 'completed');
    }
  }

  // 6. Missing helper refuses with fixed safe fallback message (never falls back across installations); restoring succeeds
  {
    const dispSkill = join(baseTmp, 'disposable-standalone');
    cpSync(buildSkillDir, dispSkill, { recursive: true });
    const helperPath = join(dispSkill, 'scripts', 'workspace-check.mjs');
    const savedHelper = readFileSync(helperPath);
    rmSync(helperPath);

    const repo = initRepo(join(baseTmp, 'r-missing-helper'));
    const planDir = createFixturePlan(join(baseTmp, 'p-missing-helper'), {
      repository: relative(join(baseTmp, 'p-missing-helper'), repo),
    });
    const before = snapshotRepoState(repo, planDir);
    const marker = join(baseTmp, 'm-missing-helper');
    const refused = runSessionIntakeAndSingle({ skillDir: dispSkill, cwd: repo, planDir, markerFile: marker });
    assert.equal(refused.outcome, 'workspace_stop');
    assert.equal(refused.reason, 'missing_helper');
    assert.equal(refused.next, null);
    assert.equal(refused.message, FALLBACK_SAFE_MESSAGE);
    assert.equal(existsSync(marker), false);
    assert.deepEqual(snapshotRepoState(repo, planDir), before);

    writeFileSync(helperPath, savedHelper);
    const restored = runSessionIntakeAndSingle({ skillDir: dispSkill, cwd: repo, planDir, markerFile: marker });
    assert.equal(restored.outcome, 'completed');
  }
});

test('2.3 documentation records safe recovery for every failing class, fallback message, contracts, limits, and rollback while leaving routing and mstack-verify unchanged', () => {
  const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
  const contracts = readFileSync(join(repoRoot, 'docs', 'skill-contracts.md'), 'utf8');
  const verifySkill = readFileSync(join(repoRoot, 'plugins', 'mstack-verify', 'skills', 'mstack-verify', 'SKILL.md'), 'utf8');
  const autoSkill = readFileSync(join(repoRoot, 'plugins', 'mstack-auto', 'skills', 'mstack-auto', 'SKILL.md'), 'utf8');

  assert.match(readme, /workspace-check\.mjs/);
  for (const token of [
    'invalid_input',
    'unavailable_git_state',
    'wrong_root',
    'wrong_origin',
    'branch_occupied',
    'wrong_branch',
    'changed_head',
    'provide_valid_input',
    'open_valid_checkout',
    'reopen_intended_checkout',
    'confirm_origin_or_reopen_checkout',
    'reopen_branch_worktree',
    'switch_or_reopen_expected_branch',
    'reconcile_head_change',
    FALLBACK_SAFE_MESSAGE,
  ]) {
    assert.ok(readme.includes(token), `README.md must document ${token}`);
  }
  assert.match(readme, /fresh start/i);
  assert.match(readme, /resum/i);
  assert.match(readme, /missing helper|unreadable/i);

  const buildContract = extractSection(contracts, '## Files mstack-build owns and shares') || '';
  assert.match(buildContract, /workspace-check\.md/);
  assert.match(buildContract, /scripts\/workspace-check\.mjs/);
  assert.match(buildContract, /planDir.*repository.*branch/s);
  assert.match(buildContract, /exact key/i);
  assert.match(buildContract, /older.*reader|earlier.*reader/i);
  assert.match(buildContract, /caller references.*first.*helper|remove.*caller.*then.*helper/is);

  assert.doesNotMatch(verifySkill, /workspace-check\.mjs/);
  assert.doesNotMatch(autoSkill, /workspace-check\.mjs/);
});

test('2.1 round-4 fixes: clean merge-tree (real & FF), chained linear rebase, apply.whitespace=error + 3-way shift, ordered lane HEAD advance, and guarded progress.md writes', () => {
  const baseTmp = makeTemp('mstack-21b-r4-');

  // 1. #1 Clean merge (two-parent + fast-forward + conflict fail-closed) and approved linear rebase (chained scratch trees)
  {
    const repo = initRepo(join(baseTmp, 'r-merge'));
    gitRun(repo, ['checkout', '-q', '-b', 'plan/work']);
    const startHead = gitHead(repo);

    // 1a. Permitted fast-forward merge when pinnedHead is ancestor of laneHead
    gitRun(repo, ['checkout', '-q', '-b', 'lane/ff']);
    writeFileSync(join(repo, 'ff.txt'), 'ff-work\n', 'utf8');
    gitRun(repo, ['add', 'ff.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'ff commit']);
    const ffLaneHead = gitHead(repo);
    gitRun(repo, ['checkout', '-q', 'plan/work']);
    const ffPlan = computeExpectedMergeTree(repo, startHead, ffLaneHead);
    assert.equal(ffPlan.ok, true);
    assert.equal(ffPlan.fastForwardEligible, true);
    gitRun(repo, ['merge', '-q', '--ff-only', ffLaneHead]);
    assert.equal(gitHead(repo), ffLaneHead);
    assert.equal(gitTree(repo, 'HEAD'), ffPlan.tree);
    assert.equal(gitParents(repo, 'HEAD').length, 1, 'fast-forward must keep single parent, distinct from two-parent merge');
    assert.equal(gitRun(repo, ['merge-base', '--is-ancestor', startHead, 'HEAD'], { allowFail: true }).status, 0);

    // 1b. Real two-parent clean merge when branches diverge
    const divergedBase = gitHead(repo);
    gitRun(repo, ['checkout', '-q', '-b', 'lane/merge-ok', divergedBase]);
    writeFileSync(join(repo, 'lane-m.txt'), 'from-merge-lane\n', 'utf8');
    gitRun(repo, ['add', 'lane-m.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'lane merge commit']);
    const mergeLaneHead = gitHead(repo);
    gitRun(repo, ['checkout', '-q', 'plan/work']);
    writeFileSync(join(repo, 'int-m.txt'), 'from-int\n', 'utf8');
    gitRun(repo, ['add', 'int-m.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'int commit']);
    const pinnedBeforeMerge = gitHead(repo);
    const realMerge = computeExpectedMergeTree(repo, pinnedBeforeMerge, mergeLaneHead);
    assert.equal(realMerge.ok, true);
    assert.equal(realMerge.fastForwardEligible, false);
    gitRun(repo, ['merge', '-q', '--no-edit', mergeLaneHead]);
    assert.deepEqual(gitParents(repo, 'HEAD'), [pinnedBeforeMerge, mergeLaneHead]);
    assert.equal(gitTree(repo, 'HEAD'), realMerge.tree);

    // 1c. Conflicting merge fails closed in merge-tree --write-tree without touching checkout
    const beforeConflict = gitHead(repo);
    gitRun(repo, ['checkout', '-q', '-b', 'lane/merge-conflict', divergedBase]);
    writeFileSync(join(repo, 'app.txt'), 'lane-conflict\n', 'utf8');
    gitRun(repo, ['add', 'app.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'lane conflict']);
    const conflictLane = gitHead(repo);
    gitRun(repo, ['checkout', '-q', 'plan/work']);
    writeFileSync(join(repo, 'app.txt'), 'int-conflict\n', 'utf8');
    gitRun(repo, ['add', 'app.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'int conflict']);
    const pinnedBeforeConflict = gitHead(repo);
    assert.notEqual(pinnedBeforeConflict, beforeConflict);
    const conflictMerge = computeExpectedMergeTree(repo, pinnedBeforeConflict, conflictLane);
    assert.equal(conflictMerge.ok, false);
    assert.equal(conflictMerge.reason, 'merge_conflict');
    assert.equal(gitHead(repo), pinnedBeforeConflict);

    // 1d. Approved linear rebase verified via chained scratch trees (one tree per diff)
    const rbBase = gitHead(repo);
    gitRun(repo, ['checkout', '-q', '-b', 'lane/rebase-ok', rbBase]);
    writeFileSync(join(repo, 'rb1.txt'), 'rb1\n', 'utf8');
    gitRun(repo, ['add', 'rb1.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'rb 1']);
    writeFileSync(join(repo, 'rb2.txt'), 'rb2\n', 'utf8');
    gitRun(repo, ['add', 'rb2.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'rb 2']);
    const rbLaneTip = gitHead(repo);
    const rbOrigCommits = gitRun(repo, ['rev-list', '--reverse', `${rbBase}..${rbLaneTip}`]).stdout.trim().split('\n');
    gitRun(repo, ['checkout', '-q', 'plan/work']);
    writeFileSync(join(repo, 'int-rb.txt'), 'int-rb\n', 'utf8');
    gitRun(repo, ['add', 'int-rb.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'int ahead before rebase']);
    const pinnedBeforeRb = gitHead(repo);
    const chained = computeExpectedRebaseTrees(repo, pinnedBeforeRb, rbOrigCommits);
    assert.equal(chained.ok, true);
    assert.equal(chained.trees.length, 2);
    gitRun(repo, ['rebase', '-q', '--onto', pinnedBeforeRb, rbBase, 'lane/rebase-ok']);
    const rebasedTip = gitHead(repo);
    gitRun(repo, ['checkout', '-q', 'plan/work']);
    gitRun(repo, ['merge', '-q', '--ff-only', rebasedTip]);
    const rebasedCommits = gitRun(repo, ['rev-list', '--reverse', `${pinnedBeforeRb}..HEAD`]).stdout.trim().split('\n');
    assert.equal(rebasedCommits.length, 2);
    assert.deepEqual(gitParents(repo, rebasedCommits[0]), [pinnedBeforeRb]);
    assert.deepEqual(gitParents(repo, rebasedCommits[1]), [rebasedCommits[0]]);
    assert.deepEqual(rebasedCommits.map((c) => gitTree(repo, c)), chained.trees);
  }

  // 2. #2 Fixture apply.whitespace=error + shifted surrounding lines: plain apply --cached fails, -3 --whitespace=nowarn matches cherry-pick
  {
    const repo = initRepo(join(baseTmp, 'r-ws-3way'));
    gitRun(repo, ['config', 'apply.whitespace', 'error']);
    writeFileSync(join(repo, 'shifted.txt'), 'L1\nL2\nL3\nL4\nL5\nL6\nL7\n', 'utf8');
    gitRun(repo, ['add', 'shifted.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'base shifted']);
    const baseSha = gitHead(repo);
    gitRun(repo, ['checkout', '-q', '-b', 'lane/ws']);
    writeFileSync(join(repo, 'shifted.txt'), 'L1\nL2\nL3\nL4\nL5\nL6-lane   \nL7\n', 'utf8');
    gitRun(repo, ['add', 'shifted.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'lane trailing ws']);
    const laneWsCommit = gitHead(repo);
    gitRun(repo, ['checkout', '-q', 'main']);
    writeFileSync(join(repo, 'shifted.txt'), 'L1\nINS1\nINS2\nL2\nL3\nL4\nL5\nL6\nL7\n', 'utf8');
    gitRun(repo, ['add', 'shifted.txt']);
    gitRun(repo, ['commit', '-q', '-m', 'main shifts lines']);
    const pinnedMain = gitHead(repo);

    const diffBytes = gitRun(repo, ['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-renames', baseSha, laneWsCommit], { encoding: null }).stdout;
    const plainIdx = join(makeTemp('mstack-21b-plain-idx-'), 'index');
    const plainEnv = cleanGitEnv({ GIT_INDEX_FILE: plainIdx });
    gitRun(repo, ['read-tree', `${pinnedMain}^{tree}`], { env: plainEnv });
    const plainApply = gitRun(repo, ['-c', 'apply.whitespace=error', 'apply', '--cached'], { env: plainEnv, input: diffBytes, encoding: null, allowFail: true });
    assert.notEqual(plainApply.status, 0, 'plain git apply --cached must fail under apply.whitespace=error + shifted context');

    const expected = computeExpectedCherryPickTree(repo, pinnedMain, laneWsCommit);
    assert.equal(expected.ok, true, 'git apply --cached -3 --whitespace=nowarn must succeed under fixture apply.whitespace=error + shifted context');
    gitRun(repo, ['cherry-pick', laneWsCommit]);
    assert.equal(gitTree(repo, 'HEAD'), expected.tree);
  }

  // 3. #3 Ordered 2-commit Codex list advances expectedLaneHead; drift before commit 2 stops; mutating advance anchor breaks commit 2
  {
    const repo = initRepo(join(baseTmp, 'r-lane-head'));
    gitRun(repo, ['checkout', '-q', '-b', 'plan/work']);
    const planDir = createFixturePlan(join(baseTmp, 'p-lane-head'), {
      repository: relative(join(baseTmp, 'p-lane-head'), repo),
      base: 'main',
      branch: 'plan/work',
    });

    const okOrdered = runSessionLaneFlow({
      skillDir: buildSkillDir,
      cwd: repo,
      planDir,
      markerFile: join(baseTmp, 'm-lh-ok'),
      laneSecondCommit: true,
    });
    assert.equal(okOrdered.outcome, 'completed');
    assert.equal(okOrdered.integratedPickCount, 2);

    const repoDrift = initRepo(join(baseTmp, 'r-lane-head-drift'));
    gitRun(repoDrift, ['checkout', '-q', '-b', 'plan/work']);
    const planDrift = createFixturePlan(join(baseTmp, 'p-lane-head-drift'), {
      repository: relative(join(baseTmp, 'p-lane-head-drift'), repoDrift),
      base: 'main',
      branch: 'plan/work',
    });
    const drifted = runSessionLaneFlow({
      skillDir: buildSkillDir,
      cwd: repoDrift,
      planDir: planDrift,
      markerFile: join(baseTmp, 'm-lh-drift'),
      laneSecondCommit: true,
      mutateBeforeSecondLaneCommit: (laneWt) => {
        writeFileSync(join(laneWt, 'rogue-lane.txt'), 'unexpected\n', 'utf8');
        gitRun(laneWt, ['add', 'rogue-lane.txt']);
        gitRun(laneWt, ['commit', '-q', '-m', 'unexpected lane commit']);
      },
    });
    assert.equal(drifted.outcome, 'lane_local_source_drift_stop');
    assert.equal(drifted.integratedPickCount, 0);

    // Mutating §6.1 advance anchor causes ordered commit 2 to fail against stale initial expectedLaneHead
    const mutSkill = join(baseTmp, 'skill-no-advance');
    cpSync(buildSkillDir, mutSkill, { recursive: true });
    const lrd = join(mutSkill, 'references', 'lanes-review-and-delivery.md');
    writeFileSync(lrd, readFileSync(lrd, 'utf8').replace(/after each coordinator commit/i, 'REMOVED_ADVANCE'), 'utf8');
    const repoMut = initRepo(join(baseTmp, 'r-lane-head-mut'));
    gitRun(repoMut, ['checkout', '-q', '-b', 'plan/work']);
    const planMut = createFixturePlan(join(baseTmp, 'p-lane-head-mut'), {
      repository: relative(join(baseTmp, 'p-lane-head-mut'), repoMut),
      base: 'main',
      branch: 'plan/work',
    });
    const staleHeadFail = runSessionLaneFlow({
      skillDir: mutSkill,
      cwd: repoMut,
      planDir: planMut,
      markerFile: join(baseTmp, 'm-lh-mut'),
      laneSecondCommit: true,
    });
    assert.equal(staleHeadFail.outcome, 'lane_local_source_drift_stop');
  }

  // 4. #4 Guarded progress.md writes at §5 (In progress), §6.6 (Close item), and §7.1 (Closed mapping):
  //    drift before write stops without mutating progress.md; uncommitted writes keep pinnedHead unchanged; authorized commit verifies & rebinds
  {
    const g = inspectSkillGuards(buildSkillDir);
    assert.equal(g.sessionProgressSec5Guard && g.sessionProgressSec6Step6Guard && g.sessionProgressSec7MappingGuard, true);
    const repo = initRepo(join(baseTmp, 'r-prog-guard'));
    gitRun(repo, ['checkout', '-q', '-b', 'plan/work']);
    const planDir = createFixturePlan(join(repo, 'docs', 'plans', 'p1'), {
      repository: 'this repository',
      base: 'main',
      branch: 'plan/work',
    });
    gitRun(repo, ['add', 'docs']);
    gitRun(repo, ['commit', '-q', '-m', 'add plan']);
    const progressPath = join(planDir, 'progress.md');
    let pinned = gitHead(repo);
    const probe = (head) => classifyWorkspaceCheckResult(invokeWorkspaceCheckCli(buildSkillDir, repo, {
      planDir,
      repository: repo,
      branch: 'plan/work',
      head,
    }));

    // Uncommitted write guarded before write, pinnedHead does NOT advance without an authorized commit
    assert.equal(probe(pinned).ok, true);
    writeFileSync(progressPath, `${readFileSync(progressPath, 'utf8')}- 2026-12-17 10:02 1.1 In progress. Owner: lane-1.\n`, 'utf8');
    assert.equal(gitHead(repo), pinned, 'uncommitted progress.md write must not change HEAD or rebind');
    assert.equal(probe(pinned).ok, true);

    // Authorized commit verifies parent/tree and rebinds pinnedHead
    gitRun(repo, ['add', relative(repo, progressPath)]);
    const expTree = gitRun(repo, ['write-tree']).stdout.trim();
    gitRun(repo, ['commit', '-q', '-m', 'progress update']);
    assert.deepEqual(gitParents(repo, 'HEAD'), [pinned]);
    assert.equal(gitTree(repo, 'HEAD'), expTree);
    pinned = gitHead(repo);
    assert.equal(probe(pinned).ok, true);

    // Drift before next progress.md write stops before touching progress.md
    const beforeDrift = readFileSync(progressPath, 'utf8');
    gitRun(repo, ['checkout', '-q', '-b', 'progress-drift']);
    const driftProbe = probe(pinned);
    assert.equal(driftProbe.ok, false);
    assert.equal(driftProbe.reason, 'wrong_branch');
    assert.equal(readFileSync(progressPath, 'utf8'), beforeDrift);
  }
});
