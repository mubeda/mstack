import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError } from './validate-input.mjs';
import { computePreview, freeze, loadRequestCases } from './schedule.mjs';
import {
  BlockedError,
  ConflictError,
  IncompatibleFormatError,
  PostPublishCleanupError,
  assertNoHoldoutDigestReuse,
  read,
  update
} from './history.mjs';

const MAX_REQUEST_BYTES = 1024 * 1024;
const SHA256_RE = /^[a-f0-9]{64}$/;
const NON_NEG_INT_RE = /^\d+$/;

function readRequestJson(requestPath) {
  if (typeof requestPath !== 'string' || requestPath.trim().length === 0 || requestPath.includes('\0')) {
    throw new InputError('REQUEST path must be a nonblank absolute path');
  }
  if (!path.isAbsolute(requestPath)) {
    throw new InputError('REQUEST path must be an absolute path');
  }
  let lst;
  try {
    lst = fs.lstatSync(requestPath);
  } catch (error) {
    throw new InputError(
      `Cannot inspect request JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new InputError('REQUEST path must be a regular non-symlink file');
  }
  if (lst.size > MAX_REQUEST_BYTES) {
    throw new InputError(`REQUEST file exceeds ${MAX_REQUEST_BYTES} bytes`);
  }
  let raw;
  try {
    raw = fs.readFileSync(requestPath, 'utf8');
  } catch (error) {
    throw new InputError(
      `Cannot read request JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new InputError(
      `Malformed JSON in request file: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export function main(argv) {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new InputError('Usage: run.mjs preview REQUEST | start REQUEST CONFIRM');
  }

  const command = argv[0];
  if (command === 'preview') {
    if (argv.length !== 2) {
      throw new InputError('Usage: run.mjs preview REQUEST');
    }
    const request = readRequestJson(argv[1]);
    const cases = loadRequestCases(request);
    const preview = computePreview(request, cases);
    process.stdout.write(`${JSON.stringify(preview, null, 2)}\n`);
    return 0;
  }

  if (command === 'start') {
    if (argv.length !== 3 && argv.length !== 4) {
      throw new InputError('Usage: run.mjs start REQUEST CONFIRM');
    }
    const requestPath = argv[1];
    const confirmDigest = argv[2];
    const explicitExpectedRev = argv[3];

    if (typeof confirmDigest !== 'string' || !SHA256_RE.test(confirmDigest)) {
      throw new InputError('CONFIRM must be the 64-character SHA-256 preview termsDigest');
    }
    if (explicitExpectedRev !== undefined && !NON_NEG_INT_RE.test(explicitExpectedRev)) {
      throw new InputError('Expected revision must be a nonnegative integer');
    }

    const request = readRequestJson(requestPath);
    const cases = loadRequestCases(request);
    const preview = computePreview(request, cases);

    if (confirmDigest !== preview.termsDigest) {
      throw new InputError(
        `Stale or mismatched preview digest: expected "${preview.termsDigest}", got "${confirmDigest}"`
      );
    }

    const current = read(request.project);
    const expectedRevision =
      explicitExpectedRev !== undefined ? Number(explicitExpectedRev) : current.revision;

    const scheduledRun = freeze(request, cases);
    let updated;
    let cleanupError = null;
    try {
      updated = update(request.project, expectedRevision, (proj) => {
        assertNoHoldoutDigestReuse(proj.runs, scheduledRun);
        return {
          ...proj,
          runs: [...proj.runs, scheduledRun]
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

    const summary = {
      schemaVersion: 1,
      project: updated.project,
      revision: updated.revision,
      runId: scheduledRun.id,
      createdAt: scheduledRun.createdAt,
      source: scheduledRun.source,
      preset: scheduledRun.settings.preset,
      termsDigest: scheduledRun.settings.termsDigest,
      totalScheduledAttempts: scheduledRun.settings.totalScheduledAttempts,
      projectedReviewerCalls: scheduledRun.settings.projectedReviewerCalls,
      budgetCoverage: scheduledRun.settings.budgetCoverage
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    if (cleanupError) {
      throw cleanupError;
    }
    return 0;
  }

  throw new InputError(`Unknown subcommand "${command}" (expected "preview" or "start")`);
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
