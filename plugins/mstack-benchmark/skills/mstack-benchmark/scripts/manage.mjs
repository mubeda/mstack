import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { InputError } from './validate-input.mjs';
import {
  BlockedError,
  ConflictError,
  IncompatibleFormatError,
  PostPublishCleanupError,
  getRunStatus,
  inspectLock,
  isRunFinished,
  read,
  unlockProject,
  update
} from './history.mjs';
import { hasOutstandingScratchForRun } from './attempts.mjs';

const NON_NEG_INT_RE = /^\d+$/;
const ASCII_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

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

function assertAsciiId(raw, label) {
  if (typeof raw !== 'string' || !ASCII_ID_RE.test(raw)) {
    throw new InputError(`${label} must be a valid ASCII ID`);
  }
  return raw;
}

function summarizeAttemptCounts(run) {
  const counts = {
    total: run.attempts.length,
    queued: 0,
    active: 0,
    complete: 0,
    partial: 0,
    failed: 0,
    incomplete: 0
  };
  for (const a of run.attempts) {
    if (Object.hasOwn(counts, a.state)) {
      counts[a.state] += 1;
    }
  }
  return counts;
}

function isRunActive(run) {
  return Array.isArray(run?.attempts) && run.attempts.some((a) => a.state === 'active');
}

function assertRunDeletable(project, run) {
  if (isRunActive(run)) {
    throw new BlockedError(
      `blocked: run "${run.id}" has an active attempt; submit or interrupt before deleting`,
      'ACTIVE_RUN'
    );
  }
  if (hasOutstandingScratchForRun(project, run.id)) {
    throw new BlockedError(
      `blocked: run "${run.id}" has outstanding scratch; reconcile cleanup before deleting`,
      'OUTSTANDING_SCRATCH'
    );
  }
}

function selectPrunePlan(project, runs, keep) {
  const finished = [];
  const protectedUnfinishedIds = [];
  for (const run of runs) {
    if (isRunFinished(run) && !isRunActive(run) && !hasOutstandingScratchForRun(project, run.id)) {
      finished.push(run);
    } else {
      protectedUnfinishedIds.push(run.id);
    }
  }

  finished.sort((a, b) => {
    const timeOrder = compareAscii(b.createdAt, a.createdAt);
    if (timeOrder !== 0) {
      return timeOrder;
    }
    return compareAscii(b.id, a.id);
  });

  const toRemove = finished.slice(keep);
  const affectedIds = toRemove.map((r) => r.id).sort(compareAscii);
  protectedUnfinishedIds.sort(compareAscii);

  return { affectedIds, protectedUnfinishedIds };
}

function emitJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function main(argv) {
  if (!Array.isArray(argv) || argv.length < 2) {
    throw new InputError(
      'Usage: manage.mjs PROJECT list | show RUN | export | delete RUN REV [CONFIRM] | prune KEEP REV [CONFIRM] | unlock LOCKID REV [CONFIRM]'
    );
  }

  const project = argv[0];
  const command = argv[1];

  if (command === 'list') {
    if (argv.length !== 2) {
      throw new InputError('Usage: manage.mjs PROJECT list');
    }
    const proj = read(project);
    const lock = inspectLock(project);
    emitJson({
      schemaVersion: proj.schemaVersion,
      project: proj.project,
      revision: proj.revision,
      lock,
      runs: proj.runs.map((run) => ({
        id: run.id,
        createdAt: run.createdAt,
        source: run.source,
        preset: run.settings.preset,
        status: getRunStatus(run),
        finished: isRunFinished(run),
        attempts: summarizeAttemptCounts(run)
      }))
    });
    return 0;
  }

  if (command === 'show') {
    if (argv.length !== 3) {
      throw new InputError('Usage: manage.mjs PROJECT show RUN');
    }
    const runId = assertAsciiId(argv[2], 'RUN');
    const proj = read(project);
    const run = proj.runs.find((r) => r.id === runId);
    if (!run) {
      throw new InputError(`Run "${runId}" not found in project "${project}"`);
    }
    emitJson({
      schemaVersion: proj.schemaVersion,
      project: proj.project,
      revision: proj.revision,
      status: getRunStatus(run),
      finished: isRunFinished(run),
      run
    });
    return 0;
  }

  if (command === 'export') {
    if (argv.length !== 2) {
      throw new InputError('Usage: manage.mjs PROJECT export');
    }
    const proj = read(project);
    emitJson(proj);
    return 0;
  }

  if (command === 'delete') {
    if (argv.length !== 4 && argv.length !== 5) {
      throw new InputError('Usage: manage.mjs PROJECT delete RUN REV [CONFIRM]');
    }
    const runId = assertAsciiId(argv[2], 'RUN');
    const expectedRevision = parseNonNegInt(argv[3], 'REV');
    const confirm = argv[4];

    if (confirm === undefined) {
      const proj = read(project);
      if (proj.revision !== expectedRevision) {
        throw new ConflictError(
          `Stale revision for project "${project}": expected ${expectedRevision}, found ${proj.revision}`
        );
      }
      const targetRun = proj.runs.find((r) => r.id === runId);
      if (!targetRun) {
        throw new InputError(`Run "${runId}" not found in project "${project}"`);
      }
      assertRunDeletable(project, targetRun);
      emitJson({
        action: 'delete',
        preview: true,
        project: proj.project,
        revision: proj.revision,
        affectedIds: [runId],
        confirm: runId
      });
      return 0;
    }

    let updated;
    let cleanupError = null;
    try {
      updated = update(project, expectedRevision, (proj) => {
        const targetRun = proj.runs.find((r) => r.id === runId);
        if (!targetRun) {
          throw new InputError(`Run "${runId}" not found in project "${project}"`);
        }
        assertRunDeletable(project, targetRun);
        const affectedIds = [runId];
        const expectedConfirm = affectedIds.join(',');
        if (confirm !== expectedConfirm) {
          throw new InputError(
            `Confirmation mismatch: expected "${expectedConfirm}", got "${confirm}"`
          );
        }
        return {
          ...proj,
          runs: proj.runs.filter((r) => r.id !== runId)
        };
      });
    } catch (error) {
      if (error instanceof PostPublishCleanupError) {
        updated = error.published;
        cleanupError = error;
      } else {
        throw error;
      }
    }

    emitJson({
      action: 'delete',
      preview: false,
      project: updated.project,
      previousRevision: expectedRevision,
      revision: updated.revision,
      removedIds: [runId]
    });
    if (cleanupError) {
      throw cleanupError;
    }
    return 0;
  }

  if (command === 'prune') {
    if (argv.length !== 4 && argv.length !== 5) {
      throw new InputError('Usage: manage.mjs PROJECT prune KEEP REV [CONFIRM]');
    }
    const keep = parseNonNegInt(argv[2], 'KEEP');
    const expectedRevision = parseNonNegInt(argv[3], 'REV');
    const confirm = argv[4];

    if (confirm === undefined) {
      const proj = read(project);
      if (proj.revision !== expectedRevision) {
        throw new ConflictError(
          `Stale revision for project "${project}": expected ${expectedRevision}, found ${proj.revision}`
        );
      }
      const plan = selectPrunePlan(project, proj.runs, keep);
      emitJson({
        action: 'prune',
        preview: true,
        project: proj.project,
        revision: proj.revision,
        keep,
        affectedIds: plan.affectedIds,
        protectedUnfinishedIds: plan.protectedUnfinishedIds,
        confirm: plan.affectedIds.join(',')
      });
      return 0;
    }

    let removedIds = [];
    let updated;
    let cleanupError = null;
    try {
      updated = update(project, expectedRevision, (proj) => {
        const plan = selectPrunePlan(project, proj.runs, keep);
        if (plan.affectedIds.length === 0) {
          throw new InputError('No finished runs eligible for pruning');
        }
        const expectedConfirm = plan.affectedIds.join(',');
        if (confirm !== expectedConfirm) {
          throw new InputError(
            `Confirmation mismatch: expected "${expectedConfirm}", got "${confirm}"`
          );
        }
        const removeSet = new Set(plan.affectedIds);
        removedIds = plan.affectedIds;
        return {
          ...proj,
          runs: proj.runs.filter((r) => !removeSet.has(r.id))
        };
      });
    } catch (error) {
      if (error instanceof PostPublishCleanupError) {
        updated = error.published;
        cleanupError = error;
      } else {
        throw error;
      }
    }

    emitJson({
      action: 'prune',
      preview: false,
      project: updated.project,
      previousRevision: expectedRevision,
      revision: updated.revision,
      keep,
      removedIds
    });
    if (cleanupError) {
      throw cleanupError;
    }
    return 0;
  }

  if (command === 'unlock') {
    if (argv.length !== 4 && argv.length !== 5) {
      throw new InputError('Usage: manage.mjs PROJECT unlock LOCKID REV [CONFIRM]');
    }
    const lockId = assertAsciiId(argv[2], 'LOCKID');
    const expectedRevision = parseNonNegInt(argv[3], 'REV');
    const confirm = argv[4];

    if (confirm === undefined) {
      const proj = read(project);
      if (proj.revision !== expectedRevision) {
        throw new ConflictError(
          `Stale revision for project "${project}": expected ${expectedRevision}, found ${proj.revision}`
        );
      }
      const lock = inspectLock(project);
      if (lock && (lock.state === 'unreadable' || lock.state === 'guard_stranded_and_lock_unreadable')) {
        throw new ConflictError(lock.recovery);
      }
      if (!lock || lock.lockId !== lockId) {
        throw new ConflictError(`Lock "${lockId}" not found for project "${project}"`);
      }
      emitJson({
        action: 'unlock',
        preview: true,
        project: proj.project,
        revision: proj.revision,
        lockId,
        affectedIds: [lockId],
        ownerStatus: lock.ownerStatus,
        confirm: lockId
      });
      return 0;
    }

    const result = unlockProject(project, lockId, expectedRevision, confirm);
    emitJson({
      action: 'unlock',
      preview: false,
      project: result.project,
      revision: result.revision,
      clearedLockId: result.clearedLockId
    });
    return 0;
  }

  throw new InputError(`Unknown subcommand "${command}"`);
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
