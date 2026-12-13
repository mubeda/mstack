import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError, validateInput } from './validate-input.mjs';
import { scoreTeam } from './team-scoring.mjs';
import { cleanControlRate } from './clean-control.mjs';
import { renderReport } from './report.mjs';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const BUILTIN_CASES = new Set([
  '01-boundary-conditions',
  '02-data-consistency',
  '03-async-ordering',
  '04-api-compatibility',
  '05-clean-control'
]);

const VALID_FORMATS = new Set(['json', 'markdown']);

class CliError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliError';
    this.code = 'INVALID_INPUT';
  }
}

function parseArgs(argv) {
  const parsed = new Map();

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag !== '--case' && flag !== '--reviews' && flag !== '--format') {
      throw new CliError(`Unknown or unexpected argument "${flag}"`);
    }
    if (parsed.has(flag)) {
      throw new CliError(`Repeated option "${flag}"`);
    }
    if (i + 1 >= argv.length) {
      throw new CliError(`Missing value for option "${flag}"`);
    }
    const value = argv[i + 1];
    if (value.length === 0 || value.startsWith('--')) {
      throw new CliError(`Missing value for option "${flag}"`);
    }
    parsed.set(flag, value);
    i += 1;
  }

  for (const required of ['--case', '--reviews', '--format']) {
    if (!parsed.has(required)) {
      throw new CliError(`Missing required option "${required}"`);
    }
  }

  const caseId = parsed.get('--case');
  if (!BUILTIN_CASES.has(caseId)) {
    throw new CliError(`Unknown built-in case "${caseId}"`);
  }

  const format = parsed.get('--format');
  if (!VALID_FORMATS.has(format)) {
    throw new CliError(`Unsupported format "${format}" (expected "json" or "markdown")`);
  }

  return {
    caseId,
    reviewsPath: parsed.get('--reviews'),
    format
  };
}

function readJsonFile(filePath, label, ErrorClass = CliError) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new ErrorClass(
      `Cannot read ${label}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new ErrorClass(
      `Malformed JSON in ${label}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function loadPackagedReference(referencePath, caseId) {
  const reference = readJsonFile(referencePath, `packaged reference for case "${caseId}"`, Error);
  try {
    validateInput(reference, {
      schemaVersion: 1,
      caseId: reference?.caseId,
      caseVersion: 1,
      expectedReviewers: ['_'],
      reviewers: [{ id: '_', status: 'completed', findings: [] }]
    });
  } catch (error) {
    throw new Error(
      `Invalid packaged reference for case "${caseId}": ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (reference.caseId !== caseId) {
    throw new Error(
      `Invalid packaged reference for case "${caseId}": caseId "${reference.caseId}" does not match "${caseId}"`
    );
  }
  return reference;
}

function main(argv) {
  const args = parseArgs(argv);
  const referencePath = path.resolve(SKILL_DIR, 'cases', args.caseId, 'reference.json');
  const reviewsPath = path.resolve(process.cwd(), args.reviewsPath);

  const reference = loadPackagedReference(referencePath, args.caseId);
  const submission = readJsonFile(reviewsPath, 'reviews');

  const validated = validateInput(reference, submission);
  const scored = scoreTeam(reference, validated.reviewers);
  const cleanControl =
    reference.defects.length === 0
      ? cleanControlRate([{ status: scored.status, team: scored.team }])
      : null;

  const result = {
    schemaVersion: reference.schemaVersion,
    caseId: reference.caseId,
    caseVersion: reference.caseVersion,
    status: scored.status,
    reviewers: scored.reviewers,
    team: scored.team,
    uniqueByReviewer: scored.uniqueByReviewer,
    duplicates: scored.duplicates,
    failures: scored.failures,
    pending: scored.pending,
    cleanControl
  };

  const rendered = renderReport(result, args.format);
  process.stdout.write(rendered);
  return result.status === 'complete' ? 0 : 1;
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
    if (error instanceof InputError || error instanceof CliError) {
      process.stderr.write(`Invalid input: ${error.message}\n`);
    } else {
      process.stderr.write(
        `Runtime error: ${error instanceof Error ? error.message : String(error)}\n`
      );
    }
    process.exitCode = 2;
  }
}
