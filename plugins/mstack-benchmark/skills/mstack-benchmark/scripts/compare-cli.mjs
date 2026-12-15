import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { InputError } from './validate-input.mjs';
import {
  BlockedError,
  ConflictError,
  IncompatibleFormatError,
  read
} from './history.mjs';
import { compare, renderComparisonMarkdown } from './compare.mjs';

const ASCII_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const VALID_FORMATS = new Set(['json', 'markdown']);

export function main(argv) {
  if (!Array.isArray(argv) || argv.length !== 3) {
    throw new InputError('Usage: compare-cli.mjs PROJECT RUN FORMAT');
  }

  const project = argv[0];
  const runId = argv[1];
  const format = argv[2];

  if (typeof runId !== 'string' || !ASCII_ID_RE.test(runId)) {
    throw new InputError('RUN must be a valid ASCII ID');
  }
  if (!VALID_FORMATS.has(format)) {
    throw new InputError(`Unsupported format "${String(format)}" (expected "json" or "markdown")`);
  }

  const proj = read(project);
  const run = proj.runs.find((r) => r.id === runId);
  if (!run) {
    throw new InputError(`Run "${runId}" not found in project "${project}"`);
  }

  const result = compare(run, { project: proj.project });
  if (format === 'json') {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(renderComparisonMarkdown(result));
  }

  return result.verdict === 'eligible' ? 0 : 1;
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
