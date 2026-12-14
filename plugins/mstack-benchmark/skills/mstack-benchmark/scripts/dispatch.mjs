import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { InputError } from './validate-input.mjs';
import { WORKSPACE_DISCLOSURE, loadRequestCases } from './schedule.mjs';
import {
  BlockedError,
  ConflictError,
  IncompatibleFormatError,
  PostPublishCleanupError,
  read,
  update
} from './history.mjs';
import {
  assertConfinementSupported,
  attestAttemptTerminated,
  checkBudgetAllowsClaim,
  claim,
  interrupt,
  materializeAttemptScratch,
  readRequestJsonFile,
  reconcileScratch,
  removeAttemptScratch,
  selectNextKey,
  verifyLiveAttemptPrompts,
  verifyRequestAgainstRun
} from './attempts.mjs';

const NON_NEG_INT_RE = /^\d+$/;
const POS_INT_RE = /^[1-9]\d*$/;
const ASCII_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function parseNonNegInt(raw, label) {
  if (typeof raw !== 'string' || !NON_NEG_INT_RE.test(raw)) {
    throw new InputError(`${label} must be a nonnegative integer`);
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new InputError(`${label} must be a safe nonnegative integer`);
  }
  return num;
}

function parsePosInt(raw, label) {
  if (typeof raw !== 'string' || !POS_INT_RE.test(raw)) {
    throw new InputError(`${label} must be a positive integer`);
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new InputError(`${label} must be a safe positive integer`);
  }
  return num;
}

function assertAsciiId(raw, label) {
  if (typeof raw !== 'string' || !ASCII_ID_RE.test(raw)) {
    throw new InputError(`${label} must be a valid ASCII ID`);
  }
  return raw;
}

function emitJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function main(argv) {
  if (!Array.isArray(argv) || argv.length < 5) {
    throw new InputError(
      'Usage: dispatch.mjs PROJECT RUN REV next REQUEST | preflight-prompts KEY REQUEST | interrupt KEY | attest-terminated KEY NONCE [--client-pid PID]...'
    );
  }

  const project = argv[0];
  const runId = assertAsciiId(argv[1], 'RUN');
  const expectedRevision = parseNonNegInt(argv[2], 'REV');
  const command = argv[3];

  if (command === 'next') {
    if (argv.length !== 5) {
      throw new InputError('Usage: dispatch.mjs PROJECT RUN REV next REQUEST');
    }
    const requestPath = argv[4];
    const request = readRequestJsonFile(requestPath, 'REQUEST');
    if (request.project !== project) {
      throw new InputError(
        `Request project "${String(request.project)}" does not match CLI project "${project}"`
      );
    }

    const currentProj = read(project);
    if (currentProj.revision !== expectedRevision) {
      throw new ConflictError(
        `Stale revision for project "${project}": expected ${expectedRevision}, found ${currentProj.revision}`
      );
    }
    const currentRun = currentProj.runs.find((r) => r.id === runId);
    if (!currentRun) {
      throw new InputError(`Run "${runId}" not found in project "${project}"`);
    }

    const cases = loadRequestCases(request);
    const { casesById } = verifyRequestAgainstRun(currentRun, request, cases);

    // Block unmet read-confinement requirement before reconcile, claim or scratch creation.
    assertConfinementSupported(currentRun);

    // Surface an existing active attempt first so a corrupt scratch folder never hides the open slot.
    const { activeKey, nextKey } = selectNextKey(currentRun);
    if (activeKey !== null) {
      const activeAtt = currentRun.attempts.find((a) => a.key === activeKey);
      throw new ConflictError(
        `Active attempt "${activeKey}" (nonce: ${activeAtt?.nonce ?? 'none'}) is incomplete; recover its result with submit.mjs or interrupt it with "dispatch.mjs ${project} ${runId} ${currentProj.revision} interrupt ${activeKey}"`
      );
    }

    // Reconcile leftover verified scratch from prior terminal attempts before claiming.
    reconcileScratch(project, currentRun);

    if (nextKey === null) {
      emitJson({
        schemaVersion: 1,
        action: 'next',
        project,
        runId,
        revision: currentProj.revision,
        key: null,
        remainingQueued: 0
      });
      return 0;
    }

    const budgetCheck = checkBudgetAllowsClaim(currentRun, nextKey);

    let claimedRun = null;
    let updated = null;
    let cleanupError = null;
    try {
      updated = update(project, expectedRevision, (proj) => {
        const idx = proj.runs.findIndex((r) => r.id === runId);
        if (idx === -1) {
          throw new InputError(`Run "${runId}" not found in project "${project}"`);
        }
        const nextRun = claim(proj.runs[idx], nextKey);
        claimedRun = nextRun;
        const nextRuns = [...proj.runs];
        nextRuns[idx] = nextRun;
        return { ...proj, runs: nextRuns };
      });
    } catch (error) {
      if (error instanceof PostPublishCleanupError) {
        updated = error.published;
        claimedRun = updated.runs.find((r) => r.id === runId);
        cleanupError = error;
      } else {
        throw error;
      }
    }

    const attempt = claimedRun.attempts.find((a) => a.key === nextKey);
    const caseData = casesById.get(attempt.caseId);
    let scratch;
    try {
      scratch = materializeAttemptScratch(project, claimedRun, nextKey, caseData);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      emitJson({
        schemaVersion: 1,
        action: 'next',
        publishedClaim: true,
        scratchReady: false,
        project: updated.project,
        runId: claimedRun.id,
        previousRevision: expectedRevision,
        revision: updated.revision,
        key: attempt.key,
        nonce: attempt.nonce,
        startedAt: attempt.startedAt,
        error: detail
      });
      throw new BlockedError(
        `blocked: claim published for "${attempt.key}" (nonce: ${attempt.nonce}) at revision ${updated.revision}, but scratch materialization failed: ${detail}`,
        'SCRATCH_MATERIALIZATION_FAILED'
      );
    }

    emitJson({
      schemaVersion: 1,
      action: 'next',
      project: updated.project,
      runId: claimedRun.id,
      previousRevision: expectedRevision,
      revision: updated.revision,
      key: attempt.key,
      orderIndex: attempt.orderIndex,
      configurationId: attempt.configurationId,
      caseId: attempt.caseId,
      caseVersion: attempt.caseVersion,
      caseDigest: attempt.caseDigest,
      reviewDigest: attempt.reviewDigest,
      repetition: attempt.repetition,
      source: claimedRun.source,
      executionLayout: claimedRun.settings.executionLayout,
      nonce: attempt.nonce,
      startedAt: attempt.startedAt,
      workspaceDisclosure: WORKSPACE_DISCLOSURE,
      scratchDir: scratch.scratchDir,
      outputsDir: scratch.outputsDir,
      reviewers: scratch.reviewers,
      budgetUsage: budgetCheck,
      remainingQueued: claimedRun.attempts.filter((a) => a.state === 'queued').length
    });

    if (cleanupError) {
      throw cleanupError;
    }
    return 0;
  }

  if (command === 'preflight-prompts') {
    if (argv.length !== 6) {
      throw new InputError('Usage: dispatch.mjs PROJECT RUN REV preflight-prompts KEY REQUEST');
    }
    const key = assertAsciiId(argv[4], 'KEY');
    const requestPath = argv[5];
    const request = readRequestJsonFile(requestPath, 'REQUEST');
    if (request.project !== project) {
      throw new InputError(
        `Request project "${String(request.project)}" does not match CLI project "${project}"`
      );
    }

    const currentProj = read(project);
    if (currentProj.revision !== expectedRevision) {
      throw new ConflictError(
        `Stale revision for project "${project}": expected ${expectedRevision}, found ${currentProj.revision}`
      );
    }
    const currentRun = currentProj.runs.find((r) => r.id === runId);
    if (!currentRun) {
      throw new InputError(`Run "${runId}" not found in project "${project}"`);
    }

    const cases = loadRequestCases(request);
    const { casesById } = verifyRequestAgainstRun(currentRun, request, cases);
    const attempt = currentRun.attempts.find((a) => a.key === key);
    if (!attempt) {
      throw new InputError(`Attempt "${key}" not found in run "${runId}"`);
    }
    const caseData = casesById.get(attempt.caseId);
    const result = verifyLiveAttemptPrompts(project, currentRun, key, caseData, {
      revision: currentProj.revision
    });
    emitJson({
      schemaVersion: 1,
      action: 'preflight-prompts',
      project,
      runId,
      revision: currentProj.revision,
      key,
      nonce: result.nonce,
      preflightAt: result.preflightAt,
      verifiedSlots: result.verifiedSlots,
      promptDigests: result.promptDigests
    });
    return 0;
  }

  if (command === 'interrupt') {
    if (argv.length !== 5) {
      throw new InputError('Usage: dispatch.mjs PROJECT RUN REV interrupt KEY');
    }
    const key = assertAsciiId(argv[4], 'KEY');

    let interruptedAttempt = null;
    let interruptedRun = null;
    let updated = null;
    let cleanupError = null;
    try {
      updated = update(project, expectedRevision, (proj) => {
        const idx = proj.runs.findIndex((r) => r.id === runId);
        if (idx === -1) {
          throw new InputError(`Run "${runId}" not found in project "${project}"`);
        }
        const nextRun = interrupt(proj.runs[idx], key);
        interruptedRun = nextRun;
        interruptedAttempt = nextRun.attempts.find((a) => a.key === key);
        const nextRuns = [...proj.runs];
        nextRuns[idx] = nextRun;
        return { ...proj, runs: nextRuns };
      });
    } catch (error) {
      if (error instanceof PostPublishCleanupError) {
        updated = error.published;
        const pubRun = updated.runs.find((r) => r.id === runId);
        interruptedRun = pubRun ?? null;
        interruptedAttempt = pubRun?.attempts.find((a) => a.key === key) ?? null;
        cleanupError = error;
      } else {
        throw error;
      }
    }

    let scratchRemoved = false;
    let scratchError = null;
    if (interruptedRun && interruptedAttempt && interruptedAttempt.nonce) {
      try {
        scratchRemoved = removeAttemptScratch(
          project,
          runId,
          key,
          interruptedAttempt.nonce,
          interruptedRun.source
        );
      } catch (error) {
        scratchError = error;
      }
    }

    emitJson({
      schemaVersion: 1,
      action: 'interrupt',
      project: updated.project,
      runId,
      previousRevision: expectedRevision,
      revision: updated.revision,
      key,
      nonce: interruptedAttempt?.nonce ?? null,
      state: 'incomplete',
      finishedAt: interruptedAttempt?.finishedAt ?? null,
      scratchRemoved
    });

    if (scratchError) {
      throw scratchError;
    }
    if (cleanupError) {
      throw cleanupError;
    }
    return 0;
  }

  if (command === 'attest-terminated') {
    if (argv.length < 6) {
      throw new InputError(
        'Usage: dispatch.mjs PROJECT RUN REV attest-terminated KEY NONCE [--client-pid PID]...'
      );
    }
    const key = assertAsciiId(argv[4], 'KEY');
    const nonce = assertAsciiId(argv[5], 'NONCE');
    const clientPids = [];
    for (let i = 6; i < argv.length; i += 2) {
      if (argv[i] !== '--client-pid' || i + 1 >= argv.length) {
        throw new InputError(
          'Usage: dispatch.mjs PROJECT RUN REV attest-terminated KEY NONCE [--client-pid PID]...'
        );
      }
      clientPids.push(parsePosInt(argv[i + 1], 'PID'));
    }

    const currentProj = read(project);
    if (currentProj.revision !== expectedRevision) {
      throw new ConflictError(
        `Stale revision for project "${project}": expected ${expectedRevision}, found ${currentProj.revision}`
      );
    }
    const currentRun = currentProj.runs.find((r) => r.id === runId);
    if (!currentRun) {
      throw new InputError(`Run "${runId}" not found in project "${project}"`);
    }

    const attested = attestAttemptTerminated(project, currentRun, key, nonce, { clientPids });
    emitJson({
      schemaVersion: 1,
      action: 'attest-terminated',
      project: attested.project,
      runId: attested.runId,
      revision: currentProj.revision,
      key: attested.key,
      nonce: attested.nonce,
      source: attested.source,
      terminationAttestation: attested.terminationAttestation
    });
    return 0;
  }

  throw new InputError(
    `Unknown subcommand "${command}" (expected "next", "preflight-prompts", "interrupt", or "attest-terminated")`
  );
}

function isMainModule() {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (error instanceof BlockedError) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    } else if (error instanceof PostPublishCleanupError) {
      process.stderr.write(`Post-publication cleanup warning: ${error.message}\n`);
      process.exitCode = 1;
    } else if (
      error instanceof InputError ||
      error instanceof ConflictError ||
      error instanceof IncompatibleFormatError
    ) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(
        `Runtime error: ${error instanceof Error ? error.message : String(error)}\n`
      );
      process.exitCode = 2;
    }
  }
}
