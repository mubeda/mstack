#!/usr/bin/env node
// Deterministic Express/Standard profile obligation evaluator (Node.js built-ins only).
//   node "<skill-dir>/scripts/profile-policy.mjs" <profile> <risk> <lighter> <authority> <spec> <plan> <specialization> <acceptance> <binding>
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const INVALID_MSG = 'Invalid input.\n';

const PROFILES = new Set(['Express', 'Standard']);
const RISK_RANK = Object.freeze({
  Express: 0,
  Standard: 1,
  Rigorous: 2,
  Critical: 3,
});
const LIGHTER_VALUES = new Set(['yes', 'no']);
const AUTHORITY_VALUES = new Set(['cleared', 'pending']);
const STRICT_CHECK_STATES = new Set(['off', 'ready', 'blocked']);
const SPECIALIZATION_STATES = new Set(['off', 'ready', 'gap', 'blocked']);
const BINDING_VALUES = new Set(['clear', 'strict']);

const BASELINE_ACTIONS = Object.freeze([
  'inspection',
  'criteria',
  'focused-tests',
  'independent-review',
  'mandatory',
]);

const CHECK_NAMES = Object.freeze([
  'spec',
  'plan',
  'specialization',
  'acceptance',
]);

export function evaluatePolicy(argv) {
  if (!Array.isArray(argv) || argv.length !== 9) {
    return null;
  }

  const [
    profile,
    risk,
    lighter,
    authority,
    spec,
    plan,
    specialization,
    acceptance,
    binding,
  ] = argv;

  if (
    typeof profile !== 'string' || !PROFILES.has(profile)
    || typeof risk !== 'string' || !Object.prototype.hasOwnProperty.call(RISK_RANK, risk)
    || typeof lighter !== 'string' || !LIGHTER_VALUES.has(lighter)
    || typeof authority !== 'string' || !AUTHORITY_VALUES.has(authority)
    || typeof binding !== 'string' || !BINDING_VALUES.has(binding)
  ) {
    return null;
  }

  const checkStates = [spec, plan, specialization, acceptance];
  for (let i = 0; i < CHECK_NAMES.length; i += 1) {
    const state = checkStates[i];
    const allowed = CHECK_NAMES[i] === 'specialization' ? SPECIALIZATION_STATES : STRICT_CHECK_STATES;
    if (typeof state !== 'string' || !allowed.has(state)) {
      return null;
    }
  }

  const actions = [...BASELINE_ACTIONS];
  const gaps = [];
  const reasons = [];

  if (authority === 'pending') {
    reasons.push('authority');
  }
  if (binding === 'strict') {
    reasons.push('binding');
  }
  if (RISK_RANK[risk] > RISK_RANK[profile] && lighter === 'no') {
    reasons.push('risk');
  }

  for (let i = 0; i < CHECK_NAMES.length; i += 1) {
    const name = CHECK_NAMES[i];
    const state = checkStates[i];
    if (state === 'ready') {
      actions.push(name);
    } else if (state === 'gap') {
      gaps.push(name);
    } else if (state === 'blocked') {
      reasons.push(name);
    }
  }

  const status = reasons.length === 0 ? 'READY' : 'BLOCKED';
  return {
    version: 1,
    profile,
    status,
    actions,
    gaps,
    reasons,
  };
}

function runCli(argv) {
  const result = evaluatePolicy(argv);
  if (result === null) {
    process.stderr.write(INVALID_MSG);
    process.exitCode = 2;
    return;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.status === 'READY' ? 0 : 1;
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  }
}

if (isMain()) {
  runCli(process.argv.slice(2));
}
