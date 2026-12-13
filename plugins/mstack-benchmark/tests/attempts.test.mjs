import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_CASES_ROOT,
  loadCase,
  reviewFiles
} from '../skills/mstack-benchmark/scripts/case-pack.mjs';
import {
  WORKSPACE_DISCLOSURE,
  computePreview,
  freeze,
  loadRequestCases
} from '../skills/mstack-benchmark/scripts/schedule.mjs';
import {
  BlockedError,
  ConflictError,
  read,
  resolveProjectPaths,
  update
} from '../skills/mstack-benchmark/scripts/history.mjs';
import { pathToFileURL } from 'node:url';
import { InputError } from '../skills/mstack-benchmark/scripts/validate-input.mjs';
import {
  claim,
  interrupt,
  reconcileScratch,
  removeAttemptScratch,
  resolveAttemptScratchPaths
} from '../skills/mstack-benchmark/scripts/attempts.mjs';

const HERE = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
const SKILL_DIR = fs.realpathSync(path.resolve(HERE, '../skills/mstack-benchmark'));
const RUN_SCRIPT = path.join(SKILL_DIR, 'scripts', 'run.mjs');
const DISPATCH_SCRIPT = path.join(SKILL_DIR, 'scripts', 'dispatch.mjs');

const QUICK_IDS = [
  '01-boundary-conditions',
  '02-data-consistency',
  '03-async-ordering',
  '04-api-compatibility',
  '05-clean-control'
];

function createTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function makeQuickRequest(project, overrides = {}) {
  const cases = overrides.cases ?? QUICK_IDS.map((id) => ({ origin: 'builtin', id }));
  const difficultyLabels = {};
  for (const c of cases) {
    difficultyLabels[c.id] = 'medium';
  }
  const base = {
    schemaVersion: 1,
    project,
    preset: 'Quick',
    explicitFull: false,
    source: 'live',
    factor: 'model',
    configurations: [
      {
        id: 'cfg-a',
        label: 'A',
        roster: [
          { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-1', effort: 'medium' },
          { slot: 'r2', role: 'general', vendor: 'codex', modelVersion: 'model-c-1', effort: 'medium' }
        ]
      },
      {
        id: 'cfg-b',
        label: 'B',
        roster: [
          { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-b-2', effort: 'medium' },
          { slot: 'r2', role: 'general', vendor: 'codex', modelVersion: 'model-c-1', effort: 'medium' }
        ]
      }
    ],
    cases,
    environment: 'linux-node26',
    executionLayout: 'sequential',
    budget: { maxCalls: 20, maxElapsedMs: null, maxTokens: null, maxCost: null },
    difficultyLabels,
    holdoutDigests: [],
    tuningDigests: [],
    evidenceRequirements: {
      requireTokens: false,
      requireCost: false,
      requireElapsedMs: true,
      requireConfinement: false,
      minCleanControls: 1,
      minDefectiveCases: 1
    },
    skillVersions: { 'mstack-benchmark': '1.1.0' }
  };
  return { ...base, ...overrides };
}

function copyBuiltinCaseToLocal(localRoot, caseId) {
  const src = path.join(BUILTIN_CASES_ROOT, caseId);
  const dst = path.join(localRoot, caseId);
  fs.cpSync(src, dst, { recursive: true });
  return dst;
}

function runCli(script, args, homeDir) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: SKILL_DIR,
    env: { ...process.env, HOME: homeDir },
    encoding: 'utf8'
  });
}

function listFilesRecursive(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, base));
    } else {
      out.push(rel);
    }
  }
  return out.sort();
}

test('Dispatch once and recover interruptions', async () => {
  const homeDir = createTempDir('mstack-bench-31-home-');
  const reqDir = createTempDir('mstack-bench-31-req-');
  const localRoot = createTempDir('mstack-bench-31-cases-');
  let sleeper = null;

  try {
    // Prepare local cases so we can mutate a case digest to test dispatch rejection.
    for (const id of QUICK_IDS) {
      copyBuiltinCaseToLocal(localRoot, id);
    }
    const localCasesSpec = QUICK_IDS.map((id) => ({
      origin: 'local',
      id,
      root: localRoot,
      split: 'tuning'
    }));

    const project = 'proj-dispatch-31';
    const request = makeQuickRequest(project, { cases: localCasesSpec });
    const reqPath = path.join(reqDir, 'request.json');
    fs.writeFileSync(reqPath, `${JSON.stringify(request, null, 2)}\n`, 'utf8');

    // Preview and start run via phase 2 CLI.
    const previewRes = runCli(RUN_SCRIPT, ['preview', reqPath], homeDir);
    assert.equal(previewRes.status, 0, previewRes.stderr);
    const preview = JSON.parse(previewRes.stdout);

    const startRes = runCli(RUN_SCRIPT, ['start', reqPath, preview.termsDigest], homeDir);
    assert.equal(startRes.status, 0, startRes.stderr);
    const started = JSON.parse(startRes.stdout);
    const runId = started.runId;
    assert.equal(started.revision, 1);

    // 1. Pure claim & interrupt transitions.
    const initialRun = read(project, { homeDir }).runs[0];
    const firstKey = initialRun.attempts[0].key;
    const claimedPure = claim(initialRun, firstKey);
    assert.equal(claimedPure.attempts[0].state, 'active');
    assert.ok(claimedPure.attempts[0].nonce);
    assert.ok(claimedPure.attempts[0].startedAt);
    assert.equal(claimedPure.attempts[0].finishedAt, null);
    // Pure claim must reject already-claimed key and reject claiming a second key while one is active.
    assert.throws(() => claim(claimedPure, firstKey), ConflictError);
    assert.throws(() => claim(claimedPure, initialRun.attempts[1].key), ConflictError);
    // Interrupt transitions active -> incomplete and refuses re-interrupting.
    const interruptedPure = interrupt(claimedPure, firstKey);
    assert.equal(interruptedPure.attempts[0].state, 'incomplete');
    assert.ok(interruptedPure.attempts[0].finishedAt);
    assert.throws(() => interrupt(interruptedPure, firstKey), ConflictError);
    assert.throws(() => claim(interruptedPure, firstKey), ConflictError);

    // 2. Dispatch first queued slot via CLI.
    const disp1 = runCli(DISPATCH_SCRIPT, [project, runId, '1', 'next', reqPath], homeDir);
    assert.equal(disp1.status, 0, disp1.stderr);
    const d1 = JSON.parse(disp1.stdout);
    assert.equal(d1.key, firstKey);
    assert.equal(d1.revision, 2);
    assert.equal(d1.workspaceDisclosure, WORKSPACE_DISCLOSURE);
    assert.equal(d1.reviewers.length, 2);

    // Verify isolated reviewer workspaces and picked requests.
    const loadedFirst = loadCase(localRoot, d1.caseId);
    const expectedFiles = reviewFiles(loadedFirst);
    const seenWorkspaces = new Set();
    const seenOutputs = new Set();

    for (const rev of d1.reviewers) {
      assert.ok(!seenWorkspaces.has(rev.workspace), 'Each reviewer must get a distinct workspace');
      seenWorkspaces.add(rev.workspace);
      assert.ok(!seenOutputs.has(rev.outputPath), 'Each reviewer must get a distinct output path');
      seenOutputs.add(rev.outputPath);

      // Output path must live outside all reviewer workspaces.
      assert.ok(!rev.outputPath.startsWith(rev.workspace + path.sep));
      assert.ok(!rev.stderrPath.startsWith(rev.workspace + path.sep));
      assert.ok(!rev.promptPath.startsWith(rev.workspace + path.sep));

      // Workspace contains ONLY before/index.mjs and change.diff.
      const wsFiles = listFilesRecursive(rev.workspace);
      assert.deepEqual(wsFiles, ['before/index.mjs', 'change.diff']);
      assert.deepEqual(
        fs.readFileSync(path.join(rev.workspace, 'before/index.mjs')),
        expectedFiles.get('before/index.mjs')
      );
      assert.deepEqual(
        fs.readFileSync(path.join(rev.workspace, 'change.diff')),
        expectedFiles.get('change.diff')
      );
      // No Git metadata or answer key or home project snapshot inside workspace.
      assert.equal(fs.existsSync(path.join(rev.workspace, '.git')), false);
      assert.equal(fs.existsSync(path.join(rev.workspace, 'reference.json')), false);
      assert.equal(fs.existsSync(path.join(rev.workspace, 'case.json')), false);
      assert.equal(fs.existsSync(path.join(rev.workspace, 'owner.json')), false);

      // Exact literal picked request per workspace with exact Workspace value.
      assert.match(rev.pickedRequest, /^Called by: mstack-benchmark$/m);
      assert.match(rev.pickedRequest, new RegExp(`^Workspace: ${rev.workspace.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
      assert.match(rev.pickedRequest, /^Job: code review$/m);
      assert.match(rev.pickedRequest, /^Writers: unknown$/m);
      assert.match(rev.pickedRequest, /^Workflow: review$/m);
      assert.match(rev.pickedRequest, new RegExp(`^Reviewers: ${rev.vendor}$`, 'm'));
      assert.match(rev.pickedRequest, new RegExp(`^Models: ${rev.vendor}=${rev.modelVersion} ${rev.effort}$`, 'm'));
    }

    // 3. Simulate crash after durable claim and before submission:
    // Reopening with next must NOT duplicate-launch, must surface the active incomplete slot.
    const dupNext = runCli(DISPATCH_SCRIPT, [project, runId, '2', 'next', reqPath], homeDir);
    assert.equal(dupNext.status, 2);
    assert.equal(dupNext.stdout, '');
    assert.match(dupNext.stderr, new RegExp(firstKey));
    assert.equal(read(project, { homeDir }).revision, 2);

    // 4. Stale revision must be rejected with exit 2 and no mutation.
    const staleNext = runCli(DISPATCH_SCRIPT, [project, runId, '1', 'next', reqPath], homeDir);
    assert.equal(staleNext.status, 2);

    // 5. Explicit interrupt on a live run requires prior termination attestation for scratch removal:
    // Calling interrupt without attest-terminated transitions active -> incomplete but blocks scratch removal (exit 1).
    const intUnattested = runCli(DISPATCH_SCRIPT, [project, runId, '2', 'interrupt', firstKey], homeDir);
    assert.equal(intUnattested.status, 1, 'Live interrupt without termination attestation must block cleanup');
    const i1 = JSON.parse(intUnattested.stdout);
    assert.equal(i1.key, firstKey);
    assert.equal(i1.state, 'incomplete');
    assert.equal(i1.revision, 3);
    assert.equal(i1.scratchRemoved, false);
    assert.equal(fs.existsSync(d1.scratchDir), true, 'Unattested live scratch must stay intact');

    // Resume (next) must refuse to auto-clean unattested live scratch.
    const nextBlockedByUnattested = runCli(DISPATCH_SCRIPT, [project, runId, '3', 'next', reqPath], homeDir);
    assert.equal(nextBlockedByUnattested.status, 1);
    assert.match(nextBlockedByUnattested.stderr, /attest-terminated|termination/i);
    assert.equal(fs.existsSync(d1.scratchDir), true);

    // Explicitly attest termination for firstKey, then verify reconcile cleans it cleanly.
    const attest1 = runCli(
      DISPATCH_SCRIPT,
      [project, runId, '3', 'attest-terminated', firstKey, d1.nonce],
      homeDir
    );
    assert.equal(attest1.status, 0, attest1.stderr);
    const a1 = JSON.parse(attest1.stdout);
    assert.equal(a1.action, 'attest-terminated');
    assert.equal(a1.key, firstKey);
    assert.equal(a1.nonce, d1.nonce);

    // 6. Changing a case digest or roster must reject dispatch with no mutation.
    const mutatedRosterReq = makeQuickRequest(project, {
      cases: localCasesSpec,
      configurations: [
        request.configurations[0],
        {
          ...request.configurations[1],
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-b-999', effort: 'medium' },
            { slot: 'r2', role: 'general', vendor: 'codex', modelVersion: 'model-c-1', effort: 'medium' }
          ]
        }
      ]
    });
    const mutatedRosterPath = path.join(reqDir, 'request-roster.json');
    fs.writeFileSync(mutatedRosterPath, `${JSON.stringify(mutatedRosterReq, null, 2)}\n`, 'utf8');
    const badRosterRes = runCli(DISPATCH_SCRIPT, [project, runId, '3', 'next', mutatedRosterPath], homeDir);
    assert.equal(badRosterRes.status, 2);
    assert.equal(read(project, { homeDir }).revision, 3);

    // Mutate a case file on disk and verify dispatch rejects digest drift.
    const secondCaseFile = path.join(localRoot, QUICK_IDS[0], 'change.diff');
    const originalDiff = fs.readFileSync(secondCaseFile);
    fs.writeFileSync(secondCaseFile, Buffer.concat([originalDiff, Buffer.from('\n// drift\n')]));
    const badDigestRes = runCli(DISPATCH_SCRIPT, [project, runId, '3', 'next', reqPath], homeDir);
    assert.equal(badDigestRes.status, 2);
    assert.equal(read(project, { homeDir }).revision, 3);
    // Restore original file.
    fs.writeFileSync(secondCaseFile, originalDiff);

    // 7. Resume only unstarted work: next reconciles attested firstKey scratch and claims second queued slot.
    const disp2 = runCli(DISPATCH_SCRIPT, [project, runId, '3', 'next', reqPath], homeDir);
    assert.equal(disp2.status, 0, disp2.stderr);
    const d2 = JSON.parse(disp2.stdout);
    const secondKey = initialRun.attempts[1].key;
    assert.equal(d2.key, secondKey);
    assert.notEqual(d2.key, firstKey);
    assert.equal(d2.revision, 4);
    assert.equal(fs.existsSync(d1.scratchDir), false, 'Attested scratch cleaned on resume');

    // 8. Simulate crash AFTER durable publication (transition to incomplete) BEFORE scratch cleanup:
    // Reconcile on resume must clean the leftover verified scratch only AFTER explicit termination attestation.
    update(project, 4, (proj) => {
      const targetRun = proj.runs.find((r) => r.id === runId);
      const att = targetRun.attempts.find((a) => a.key === secondKey);
      att.state = 'incomplete';
      att.finishedAt = new Date().toISOString();
      return proj;
    }, { homeDir });
    assert.equal(fs.existsSync(d2.scratchDir), true, 'Leftover scratch simulates crash between publish and cleanup');

    const attest2 = runCli(
      DISPATCH_SCRIPT,
      [project, runId, '5', 'attest-terminated', secondKey, d2.nonce],
      homeDir
    );
    assert.equal(attest2.status, 0, attest2.stderr);

    const disp3 = runCli(DISPATCH_SCRIPT, [project, runId, '5', 'next', reqPath], homeDir);
    assert.equal(disp3.status, 0, disp3.stderr);
    const d3 = JSON.parse(disp3.stdout);
    assert.equal(d3.key, initialRun.attempts[2].key);
    assert.equal(fs.existsSync(d2.scratchDir), false, 'Orphan scratch of terminal attempt cleaned on resume');

    // 9. Refusal for a live client via supported attest-terminated --client-pid path (cross-platform, /proc guarded).
    sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore'
    });
    const attestWhileLive = runCli(
      DISPATCH_SCRIPT,
      [project, runId, '6', 'attest-terminated', d3.key, d3.nonce, '--client-pid', String(sleeper.pid)],
      homeDir
    );
    assert.equal(attestWhileLive.status, 1, 'attest-terminated must refuse while supplied client PID is live');
    assert.match(attestWhileLive.stderr, /live|client/i);

    // Interrupt without valid attestation publishes incomplete durably but keeps scratch intact (exit 1).
    const intLive = runCli(DISPATCH_SCRIPT, [project, runId, '6', 'interrupt', d3.key], homeDir);
    assert.equal(intLive.status, 1, `Expected exit 1 for unattested/live-client cleanup, got ${intLive.status}`);
    assert.match(intLive.stderr, /attest-terminated|termination|cleanup/i);
    assert.equal(fs.existsSync(d3.scratchDir), true, 'Scratch must remain while client is live');
    const afterIntLive = read(project, { homeDir });
    assert.equal(afterIntLive.revision, 7);
    assert.equal(afterIntLive.runs[0].attempts[2].state, 'incomplete');

    // Kill the live client, attest via supported CLI with the exited PID, and verify reconcile cleans it up.
    sleeper.kill('SIGKILL');
    await new Promise((resolve) => sleeper.once('exit', resolve));
    const exitedPid = sleeper.pid;
    sleeper = null;

    const attestAfterExit = runCli(
      DISPATCH_SCRIPT,
      [project, runId, '7', 'attest-terminated', d3.key, d3.nonce, '--client-pid', String(exitedPid)],
      homeDir
    );
    assert.equal(attestAfterExit.status, 0, attestAfterExit.stderr);

    const disp4 = runCli(DISPATCH_SCRIPT, [project, runId, '7', 'next', reqPath], homeDir);
    assert.equal(disp4.status, 0, disp4.stderr);
    const d4 = JSON.parse(disp4.stdout);
    assert.equal(fs.existsSync(d3.scratchDir), false, 'Terminated client scratch cleaned on resume');

    // 10. Refusal for a swapped directory (symlink inside scratch) on interrupt even after attestation.
    const attest4 = runCli(
      DISPATCH_SCRIPT,
      [project, runId, '8', 'attest-terminated', d4.key, d4.nonce],
      homeDir
    );
    assert.equal(attest4.status, 0, attest4.stderr);

    const outsideTarget = createTempDir('mstack-bench-31-outside-');
    fs.writeFileSync(path.join(outsideTarget, 'keep.txt'), 'precious', 'utf8');
    fs.symlinkSync(outsideTarget, path.join(d4.scratchDir, 'workspaces', 'escape-link'));

    const intSymlink = runCli(DISPATCH_SCRIPT, [project, runId, '8', 'interrupt', d4.key], homeDir);
    assert.equal(intSymlink.status, 1);
    assert.match(intSymlink.stderr, /symbolic link|symlink|cleanup|refus/i);
    assert.equal(fs.existsSync(path.join(outsideTarget, 'keep.txt')), true, 'Outside target untouched');

    // Remove the injected symlink so we can verify clean removal directly.
    fs.unlinkSync(path.join(d4.scratchDir, 'workspaces', 'escape-link'));
    const afterIntSym = read(project, { homeDir }).runs[0];
    const att4 = afterIntSym.attempts.find((a) => a.key === d4.key);
    removeAttemptScratch(project, runId, d4.key, att4.nonce, afterIntSym.source, { homeDir });
    assert.equal(fs.existsSync(d4.scratchDir), false);

    // 11. Refusal when scratch directory itself is swapped with a symlink.
    const paths = resolveProjectPaths(project, { homeDir });
    const fakeScratchLink = path.join(paths.projectDir, '.scratch', `${runId}--000000000000000000000000--fake`);
    fs.mkdirSync(path.dirname(fakeScratchLink), { recursive: true, mode: 0o700 });
    fs.symlinkSync(outsideTarget, fakeScratchLink);
    assert.throws(
      () => reconcileScratch(project, afterIntSym, { homeDir }),
      /symbolic link|symlink|ownership|cleanup/i
    );
    assert.equal(fs.existsSync(path.join(outsideTarget, 'keep.txt')), true);
    fs.unlinkSync(fakeScratchLink);
    fs.rmSync(outsideTarget, { recursive: true, force: true });

    // 12. Quick single_slot_host_proof stops after one slot regardless of return.
    const singleProj = 'proj-single-slot-31';
    const singleReq = makeQuickRequest(singleProj, {
      configurations: [
        {
          id: 'cfg-a',
          label: 'A',
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-1', effort: 'medium' }
          ]
        },
        {
          id: 'cfg-b',
          label: 'B',
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-b-2', effort: 'medium' }
          ]
        }
      ],
      budget: { maxCalls: 1, maxElapsedMs: 60000, maxTokens: null, maxCost: null }
    });
    const singleReqPath = path.join(reqDir, 'single-request.json');
    fs.writeFileSync(singleReqPath, `${JSON.stringify(singleReq, null, 2)}\n`, 'utf8');
    const singlePreview = JSON.parse(runCli(RUN_SCRIPT, ['preview', singleReqPath], homeDir).stdout);
    const singleStart = JSON.parse(
      runCli(RUN_SCRIPT, ['start', singleReqPath, singlePreview.termsDigest], homeDir).stdout
    );
    const singleDisp1 = runCli(
      DISPATCH_SCRIPT,
      [singleProj, singleStart.runId, '1', 'next', singleReqPath],
      homeDir
    );
    assert.equal(singleDisp1.status, 0, singleDisp1.stderr);
    const sd1 = JSON.parse(singleDisp1.stdout);
    const singleAttest1 = runCli(
      DISPATCH_SCRIPT,
      [singleProj, singleStart.runId, '2', 'attest-terminated', sd1.key, sd1.nonce],
      homeDir
    );
    assert.equal(singleAttest1.status, 0, singleAttest1.stderr);
    const singleInt1 = runCli(
      DISPATCH_SCRIPT,
      [singleProj, singleStart.runId, '2', 'interrupt', sd1.key],
      homeDir
    );
    assert.equal(singleInt1.status, 0, singleInt1.stderr);

    // Second slot must be blocked by maxCalls === 1, leaving 9 queued.
    const singleDisp2 = runCli(
      DISPATCH_SCRIPT,
      [singleProj, singleStart.runId, '3', 'next', singleReqPath],
      homeDir
    );
    assert.equal(singleDisp2.status, 1, `Expected exit 1 on exhausted single-slot budget, got ${singleDisp2.status}`);
    assert.match(singleDisp2.stderr, /budget|maxCalls/i);
    const singleFinal = read(singleProj, { homeDir }).runs[0];
    assert.equal(singleFinal.attempts.filter((a) => a.state === 'queued').length, 9);
    assert.equal(singleFinal.attempts.filter((a) => a.state === 'incomplete').length, 1);

    // Sanity check resolveAttemptScratchPaths containment.
    const sp = resolveAttemptScratchPaths(project, runId, firstKey, 'nonce-abc', { homeDir });
    assert.ok(sp.attemptDir.startsWith(sp.scratchRoot + path.sep));
  } finally {
    if (sleeper) {
      try {
        sleeper.kill('SIGKILL');
      } catch {
        // Ignore.
      }
    }
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(reqDir, { recursive: true, force: true });
    fs.rmSync(localRoot, { recursive: true, force: true });
  }
});

test('Regression: frozen-data recomputation, requireConfinement block, fail-closed live budgets, atomic owner.json and post-claim ENOSPC', () => {
  const homeDir = createTempDir('mstack-bench-31-reg-home-');
  const reqDir = createTempDir('mstack-bench-31-reg-req-');

  try {
    // 1. Codex 1: Mutating stored roster model in project.json while leaving termsDigest unchanged fails dispatch.
    const projMut = 'proj-frozen-mut-31';
    const reqMut = makeQuickRequest(projMut, {
      source: 'replay',
      budget: { maxCalls: 20, maxElapsedMs: 60000, maxTokens: 5000, maxCost: 1.0 }
    });
    const reqMutPath = path.join(reqDir, 'req-mut.json');
    fs.writeFileSync(reqMutPath, `${JSON.stringify(reqMut, null, 2)}\n`, 'utf8');
    const prevMut = JSON.parse(runCli(RUN_SCRIPT, ['preview', reqMutPath], homeDir).stdout);
    const startMut = JSON.parse(runCli(RUN_SCRIPT, ['start', reqMutPath, prevMut.termsDigest], homeDir).stdout);

    // Offline replay with finite maxElapsedMs/maxTokens/maxCost is exempt from missing live measurement gates.
    const repDisp1 = runCli(DISPATCH_SCRIPT, [projMut, startMut.runId, '1', 'next', reqMutPath], homeDir);
    assert.equal(repDisp1.status, 0, repDisp1.stderr);
    const rd1 = JSON.parse(repDisp1.stdout);
    // Replay interrupt succeeds WITHOUT attest-terminated and cleans up scratch.
    const repInt1 = runCli(DISPATCH_SCRIPT, [projMut, startMut.runId, '2', 'interrupt', rd1.key], homeDir);
    assert.equal(repInt1.status, 0, repInt1.stderr);
    assert.equal(JSON.parse(repInt1.stdout).scratchRemoved, true);
    // Second replay slot still dispatches despite prior incomplete slot and finite budgets.
    const repDisp2 = runCli(DISPATCH_SCRIPT, [projMut, startMut.runId, '3', 'next', reqMutPath], homeDir);
    assert.equal(repDisp2.status, 0, repDisp2.stderr);
    const rd2 = JSON.parse(repDisp2.stdout);
    assert.equal(runCli(DISPATCH_SCRIPT, [projMut, startMut.runId, '4', 'interrupt', rd2.key], homeDir).status, 0);

    // Now tamper with stored roster model in project.json without changing termsDigest.
    update(projMut, 5, (proj) => {
      proj.runs[0].configurations[0].roster[0].modelVersion = 'model-tampered-9';
      return proj;
    }, { homeDir });
    const tamperedNext = runCli(DISPATCH_SCRIPT, [projMut, startMut.runId, '6', 'next', reqMutPath], homeDir);
    assert.equal(tamperedNext.status, 2, 'Mutated stored frozen roster must fail dispatch even if termsDigest unchanged');
    assert.match(tamperedNext.stderr, /frozen|drift|mismatch|terms/i);

    // 2. Claude 3: requireConfinement: true blocks BEFORE durable claim or scratch creation.
    const projConf = 'proj-confinement-31';
    const reqConf = makeQuickRequest(projConf, {
      source: 'live',
      evidenceRequirements: {
        requireTokens: false,
        requireCost: false,
        requireElapsedMs: true,
        requireConfinement: true,
        minCleanControls: 1,
        minDefectiveCases: 1
      }
    });
    const reqConfPath = path.join(reqDir, 'req-conf.json');
    fs.writeFileSync(reqConfPath, `${JSON.stringify(reqConf, null, 2)}\n`, 'utf8');
    const prevConf = JSON.parse(runCli(RUN_SCRIPT, ['preview', reqConfPath], homeDir).stdout);
    const startConf = JSON.parse(runCli(RUN_SCRIPT, ['start', reqConfPath, prevConf.termsDigest], homeDir).stdout);

    const confNext = runCli(DISPATCH_SCRIPT, [projConf, startConf.runId, '1', 'next', reqConfPath], homeDir);
    assert.equal(confNext.status, 1, 'requireConfinement: true must exit 1 before claim');
    assert.match(confNext.stderr, /confinement/i);
    assert.equal(confNext.stdout, '');
    const confProj = read(projConf, { homeDir });
    assert.equal(confProj.revision, 1, 'No revision mutation on confinement block');
    assert.equal(confProj.runs[0].attempts.every((a) => a.state === 'queued'), true);
    const confScratch = path.join(resolveProjectPaths(projConf, { homeDir }).projectDir, '.scratch');
    assert.equal(fs.existsSync(confScratch), false, 'No scratch created on confinement block');
    assert.throws(() => claim(confProj.runs[0], confProj.runs[0].attempts[0].key), BlockedError);

    // 3. Codex 2: Finite live budgets (global and per-config) fail closed on unavailable measurements, incomplete attempts, and mixed cost bases.
    const projBud = 'proj-budget-failclosed-31';
    const reqBud = makeQuickRequest(projBud, {
      source: 'live',
      configurations: [
        {
          id: 'cfg-a',
          label: 'A',
          budget: { maxCalls: 10, maxElapsedMs: 60000, maxTokens: 5000, maxCost: 1.0 },
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-a-1', effort: 'medium' }
          ]
        },
        {
          id: 'cfg-b',
          label: 'B',
          budget: { maxCalls: 10, maxElapsedMs: 60000, maxTokens: 5000, maxCost: 1.0 },
          roster: [
            { slot: 'r1', role: 'general', vendor: 'claude', modelVersion: 'model-b-2', effort: 'medium' }
          ]
        }
      ],
      budget: { maxCalls: 20, maxElapsedMs: 120000, maxTokens: 10000, maxCost: 2.0 }
    });
    const reqBudPath = path.join(reqDir, 'req-bud.json');
    fs.writeFileSync(reqBudPath, `${JSON.stringify(reqBud, null, 2)}\n`, 'utf8');
    const prevBud = JSON.parse(runCli(RUN_SCRIPT, ['preview', reqBudPath], homeDir).stdout);
    const startBud = JSON.parse(runCli(RUN_SCRIPT, ['start', reqBudPath, prevBud.termsDigest], homeDir).stdout);
    const budRunBase = read(projBud, { homeDir }).runs[0];

    // Incomplete earlier live attempt blocks finite global budget.
    const runWithIncomplete = structuredClone(budRunBase);
    runWithIncomplete.attempts[0].state = 'incomplete';
    runWithIncomplete.attempts[0].nonce = 'nonce-inc-1';
    runWithIncomplete.attempts[0].startedAt = '2026-12-13T12:00:00.000Z';
    runWithIncomplete.attempts[0].finishedAt = '2026-12-13T12:00:05.000Z';
    assert.throws(() => claim(runWithIncomplete, runWithIncomplete.attempts[1].key), BlockedError);

    // Null tokens on earlier live attempt blocks finite maxTokens (global or per-config).
    const runWithNullTokens = structuredClone(budRunBase);
    runWithNullTokens.attempts[0].state = 'complete';
    runWithNullTokens.attempts[0].nonce = 'nonce-tok-1';
    runWithNullTokens.attempts[0].startedAt = '2026-12-13T12:00:00.000Z';
    runWithNullTokens.attempts[0].finishedAt = '2026-12-13T12:00:05.000Z';
    runWithNullTokens.attempts[0].measurements = {
      slotStartUtc: '2026-12-13T12:00:00.000Z',
      slotEndUtc: '2026-12-13T12:00:04.000Z',
      slotElapsedMs: 4000,
      executionLayout: 'sequential',
      totalTokens: null,
      totalCost: 0.05,
      costBasis: 'measured',
      unavailableReasons: { totalTokens: 'unsupported' },
      reviewers: []
    };
    assert.throws(() => claim(runWithNullTokens, runWithNullTokens.attempts[1].key), BlockedError);

    // Mixed cost bases across earlier live attempts block finite maxCost.
    const runWithMixedCost = structuredClone(budRunBase);
    for (const [idx, basis] of [[0, 'measured'], [1, 'equivalent_estimate']]) {
      runWithMixedCost.attempts[idx].state = 'complete';
      runWithMixedCost.attempts[idx].nonce = `nonce-cost-${idx}`;
      runWithMixedCost.attempts[idx].startedAt = '2026-12-13T12:00:00.000Z';
      runWithMixedCost.attempts[idx].finishedAt = '2026-12-13T12:00:05.000Z';
      runWithMixedCost.attempts[idx].measurements = {
        slotStartUtc: '2026-12-13T12:00:00.000Z',
        slotEndUtc: '2026-12-13T12:00:04.000Z',
        slotElapsedMs: 4000,
        executionLayout: 'sequential',
        totalTokens: 100,
        totalCost: 0.05,
        costBasis: basis,
        unavailableReasons: {},
        reviewers: []
      };
    }
    assert.throws(() => claim(runWithMixedCost, runWithMixedCost.attempts[2].key), BlockedError);

    // Per-config budget fails closed when global budget is null for tokens/cost but config budget has finite cap.
    const runPerConfigCap = structuredClone(budRunBase);
    runPerConfigCap.settings.budget = { maxCalls: 20, maxElapsedMs: null, maxTokens: null, maxCost: null };
    const cfgAKey0 = runPerConfigCap.attempts.find((a) => a.configurationId === 'cfg-a').key;
    const cfgAKey1 = runPerConfigCap.attempts.filter((a) => a.configurationId === 'cfg-a')[1].key;
    const cfgBKey0 = runPerConfigCap.attempts.find((a) => a.configurationId === 'cfg-b').key;
    const idxA0 = runPerConfigCap.attempts.findIndex((a) => a.key === cfgAKey0);
    runPerConfigCap.attempts[idxA0].state = 'complete';
    runPerConfigCap.attempts[idxA0].nonce = 'nonce-cfga-0';
    runPerConfigCap.attempts[idxA0].startedAt = '2026-12-13T12:00:00.000Z';
    runPerConfigCap.attempts[idxA0].finishedAt = '2026-12-13T12:00:05.000Z';
    runPerConfigCap.attempts[idxA0].measurements = {
      slotStartUtc: '2026-12-13T12:00:00.000Z',
      slotEndUtc: '2026-12-13T12:00:04.000Z',
      slotElapsedMs: 4000,
      executionLayout: 'sequential',
      totalTokens: null,
      totalCost: 0.05,
      costBasis: 'measured',
      unavailableReasons: { totalTokens: 'unavailable' },
      reviewers: []
    };
    // cfg-a has unavailable tokens against finite cfg-a.budget.maxTokens -> blocked.
    assert.throws(() => claim(runPerConfigCap, cfgAKey1), BlockedError);
    // cfg-b has zero prior attempts and no global cap -> still claimable.
    assert.equal(claim(runPerConfigCap, cfgBKey0).attempts.find((a) => a.key === cfgBKey0).state, 'active');

    // 4. Claude 1: Post-claim ENOSPC during scratch materialization exits 1 (not 2) and prints claimed key/nonce/revision on stdout;
    // half-created scratch with missing owner.json refuses auto-cleanup, and active key is still surfaced on next.
    const projEnospc = 'proj-enospc-31';
    const reqEnospc = makeQuickRequest(projEnospc, { source: 'replay' });
    const reqEnospcPath = path.join(reqDir, 'req-enospc.json');
    fs.writeFileSync(reqEnospcPath, `${JSON.stringify(reqEnospc, null, 2)}\n`, 'utf8');
    const prevEn = JSON.parse(runCli(RUN_SCRIPT, ['preview', reqEnospcPath], homeDir).stdout);
    const startEn = JSON.parse(runCli(RUN_SCRIPT, ['start', reqEnospcPath, prevEn.termsDigest], homeDir).stdout);

    const preloadPath = path.join(reqDir, 'inject-enospc.mjs');
    fs.writeFileSync(
      preloadPath,
      [
        "import fs from 'node:fs';",
        'const origOpen = fs.openSync;',
        'const origWrite = fs.writeFileSync;',
        'const origClose = fs.closeSync;',
        'const ownerFds = new Set();',
        'fs.openSync = function patchedOpen(target, flags, mode) {',
        '  const fd = origOpen.call(this, target, flags, mode);',
        '  if (typeof target === "string" && target.includes(".owner.json.tmp.")) {',
        '    ownerFds.add(fd);',
        '  }',
        '  return fd;',
        '};',
        'fs.writeFileSync = function patchedWrite(target, ...rest) {',
        '  if (typeof target === "number" && ownerFds.has(target)) {',
        '    const err = new Error("ENOSPC: no space left on device");',
        '    err.code = "ENOSPC";',
        '    throw err;',
        '  }',
        '  return origWrite.call(this, target, ...rest);',
        '};',
        'fs.closeSync = function patchedClose(fd) {',
        '  ownerFds.delete(fd);',
        '  return origClose.call(this, fd);',
        '};',
        ''
      ].join('\n'),
      'utf8'
    );

    const enospcRes = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(preloadPath).href, DISPATCH_SCRIPT, projEnospc, startEn.runId, '1', 'next', reqEnospcPath],
      { cwd: SKILL_DIR, env: { ...process.env, HOME: homeDir }, encoding: 'utf8' }
    );
    assert.equal(enospcRes.status, 1, `Post-claim materialization ENOSPC must exit 1, got ${enospcRes.status}: ${enospcRes.stderr}`);
    const enOut = JSON.parse(enospcRes.stdout);
    assert.equal(enOut.publishedClaim, true);
    assert.equal(enOut.scratchReady, false);
    assert.equal(enOut.revision, 2);
    assert.ok(enOut.key);
    assert.ok(enOut.nonce);
    assert.match(enospcRes.stderr, /ENOSPC|materialization/i);

    // Reopening with next must still surface the active key (exit 2 naming the active key), never silently claim another slot.
    const reopenActive = runCli(DISPATCH_SCRIPT, [projEnospc, startEn.runId, '2', 'next', reqEnospcPath], homeDir);
    assert.equal(reopenActive.status, 2);
    assert.match(reopenActive.stderr, new RegExp(enOut.key));

    // Half-created directory (missing owner.json) must never be auto-deleted by interrupt.
    const intEn = runCli(DISPATCH_SCRIPT, [projEnospc, startEn.runId, '2', 'interrupt', enOut.key], homeDir);
    assert.equal(intEn.status, 1);
    assert.match(intEn.stderr, /owner marker|manual/i);
    assert.equal(read(projEnospc, { homeDir }).runs[0].attempts[0].state, 'incomplete');
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
});

test('Regression: source-checked scratch cleanup and write-descriptor fsync for owner.json', () => {
  const homeDir = createTempDir('mstack-bench-31-f23-home-');
  const reqDir = createTempDir('mstack-bench-31-f23-req-');

  try {
    // 1. Finding 2: interrupt and removeAttemptScratch verify owner.json source against the run's source.
    const projSrc = 'proj-src-check-31';
    const reqSrc = makeQuickRequest(projSrc, { source: 'live' });
    const reqSrcPath = path.join(reqDir, 'req-src.json');
    fs.writeFileSync(reqSrcPath, `${JSON.stringify(reqSrc, null, 2)}\n`, 'utf8');
    const prevSrc = JSON.parse(runCli(RUN_SCRIPT, ['preview', reqSrcPath], homeDir).stdout);
    const startSrc = JSON.parse(runCli(RUN_SCRIPT, ['start', reqSrcPath, prevSrc.termsDigest], homeDir).stdout);

    const d1Res = runCli(DISPATCH_SCRIPT, [projSrc, startSrc.runId, '1', 'next', reqSrcPath], homeDir);
    assert.equal(d1Res.status, 0, d1Res.stderr);
    const d1 = JSON.parse(d1Res.stdout);

    // Tamper owner.json source from "live" to "replay" without attesting termination.
    const ownerPath = path.join(d1.scratchDir, 'owner.json');
    const ownerObj = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
    ownerObj.source = 'replay';
    fs.writeFileSync(ownerPath, `${JSON.stringify(ownerObj, null, 2)}\n`, 'utf8');

    // Interrupt must publish incomplete at rev 3, refuse cleanup with exit 1, and keep scratch intact.
    const intEdited = runCli(DISPATCH_SCRIPT, [projSrc, startSrc.runId, '2', 'interrupt', d1.key], homeDir);
    assert.equal(intEdited.status, 1, `Expected exit 1 on edited owner.json source, got ${intEdited.status}`);
    assert.match(intEdited.stderr, /source mismatch/i);
    const intOut = JSON.parse(intEdited.stdout);
    assert.equal(intOut.revision, 3);
    assert.equal(intOut.state, 'incomplete');
    assert.equal(intOut.scratchRemoved, false);
    assert.equal(fs.existsSync(d1.scratchDir), true, 'Edited-source scratch must not be auto-deleted');

    // Direct removeAttemptScratch refuses mismatched source and refuses missing/invalid source.
    assert.throws(
      () => removeAttemptScratch(projSrc, startSrc.runId, d1.key, d1.nonce, 'live', { homeDir }),
      (err) => err instanceof BlockedError && /source mismatch/i.test(err.message)
    );
    assert.equal(fs.existsSync(d1.scratchDir), true);
    assert.throws(
      () => removeAttemptScratch(projSrc, startSrc.runId, d1.key, d1.nonce, undefined, { homeDir }),
      InputError
    );
    assert.equal(fs.existsSync(d1.scratchDir), true);

    // Restore owner.json source to "live", attest termination, then removeAttemptScratch succeeds.
    ownerObj.source = 'live';
    fs.writeFileSync(ownerPath, `${JSON.stringify(ownerObj, null, 2)}\n`, 'utf8');
    const att = runCli(
      DISPATCH_SCRIPT,
      [projSrc, startSrc.runId, '3', 'attest-terminated', d1.key, d1.nonce],
      homeDir
    );
    assert.equal(att.status, 0, att.stderr);
    assert.equal(removeAttemptScratch(projSrc, startSrc.runId, d1.key, d1.nonce, 'live', { homeDir }), true);
    assert.equal(fs.existsSync(d1.scratchDir), false);

    // 2. Finding 3: writeOwnerFileAtomically opens temp owner file O_CREAT|O_EXCL|O_WRONLY and fsyncs that write fd.
    const logPath = path.join(reqDir, 'fs-trace.jsonl');
    const spyPath = path.join(reqDir, 'spy-owner-fsync.mjs');
    fs.writeFileSync(
      spyPath,
      [
        "import fs from 'node:fs';",
        `const logPath = ${JSON.stringify(logPath)};`,
        'const origOpen = fs.openSync;',
        'const origWrite = fs.writeFileSync;',
        'const origFsync = fs.fsyncSync;',
        'const origClose = fs.closeSync;',
        'const tracked = new Map();',
        'function log(entry) {',
        '  origWrite.call(fs, logPath, JSON.stringify(entry) + "\\n", { flag: "a" });',
        '}',
        'fs.openSync = function patchedOpen(target, flags, mode) {',
        '  const fd = origOpen.call(this, target, flags, mode);',
        '  if (typeof target === "string" && target.includes(".owner.json.tmp.")) {',
        '    tracked.set(fd, { target, flags });',
        '    log({ op: "open", fd, flags });',
        '  }',
        '  return fd;',
        '};',
        'fs.fsyncSync = function patchedFsync(fd) {',
        '  if (tracked.has(fd)) {',
        '    log({ op: "fsync", fd, flags: tracked.get(fd).flags });',
        '  }',
        '  return origFsync.call(this, fd);',
        '};',
        'fs.closeSync = function patchedClose(fd) {',
        '  tracked.delete(fd);',
        '  return origClose.call(this, fd);',
        '};',
        ''
      ].join('\n'),
      'utf8'
    );

    const d2Res = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(spyPath).href, DISPATCH_SCRIPT, projSrc, startSrc.runId, '3', 'next', reqSrcPath],
      { cwd: SKILL_DIR, env: { ...process.env, HOME: homeDir }, encoding: 'utf8' }
    );
    assert.equal(d2Res.status, 0, d2Res.stderr);
    const d2 = JSON.parse(d2Res.stdout);

    const att2Res = spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(spyPath).href,
        DISPATCH_SCRIPT,
        projSrc,
        startSrc.runId,
        '4',
        'attest-terminated',
        d2.key,
        d2.nonce
      ],
      { cwd: SKILL_DIR, env: { ...process.env, HOME: homeDir }, encoding: 'utf8' }
    );
    assert.equal(att2Res.status, 0, att2Res.stderr);

    const events = fs
      .readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const openEvents = events.filter((e) => e.op === 'open');
    const fsyncEvents = events.filter((e) => e.op === 'fsync');
    assert.equal(openEvents.length, 2, 'Expected one owner temp open for next and one for attest-terminated');
    assert.equal(fsyncEvents.length, 2, 'Expected one owner temp fsync for next and one for attest-terminated');

    const writeMask = fs.constants.O_WRONLY | fs.constants.O_RDWR;
    for (const ev of [...openEvents, ...fsyncEvents]) {
      assert.ok(
        typeof ev.flags === 'number' && (ev.flags & writeMask) !== 0,
        `owner.json temp descriptor must be writable, got flags=${String(ev.flags)}`
      );
      assert.ok(
        (ev.flags & fs.constants.O_CREAT) !== 0 && (ev.flags & fs.constants.O_EXCL) !== 0,
        `owner.json temp descriptor must use O_CREAT|O_EXCL, got flags=${String(ev.flags)}`
      );
    }
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
});
