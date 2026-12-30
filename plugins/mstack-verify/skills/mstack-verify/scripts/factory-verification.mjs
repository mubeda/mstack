import { isDeepStrictEqual } from 'node:util';
import { check, exact, id, commit, revision, distinctRows, unique } from './factory-input.mjs';

const fields = ['version','repository','head','revision','source','wroteChange','noVerdict',
  'criteria','exclusions','observations'];
const unavailable = ['missing_source','wrong_checkout','unconfirmed_criteria','no_criteria','unbound_revision'];
const blocked = ['manual','missing_tool','timeout','permission','missing_evidence','stale',
  'coverage','acceptance','unavailable'];
const scenario = /^R[1-9][0-9]*-S[1-9][0-9]*$/;

// This inventory comes from the approved source, independently of what the runner observed.
export function inventory({source, criteria, exclusions}) {
  check(['scenario_plan','scenario_spec','plan','spec','issue','request'].includes(source));
  const versioned = source === 'scenario_plan' || source === 'scenario_spec';
  const active = new Map();
  for (const row of distinctRows(criteria)) {
    exact(row, ['id','manual']);
    id(row.id);
    check(/^C[1-9][0-9]*$/.test(row.id) || (versioned && scenario.test(row.id)));
    check(typeof row.manual === 'boolean');
    active.set(row.id, row.manual);
  }
  for (const row of distinctRows(exclusions)) {
    exact(row, ['id','decision']);
    check(source === 'scenario_plan' && active.has(row.id) && scenario.test(row.id));
    check(/^P[1-9][0-9]*$/.test(id(row.decision)));
    active.delete(row.id);
  }
  unique(exclusions.map(row => row.decision));
  return {active, versioned};
}

export function verify(input) {
  exact(input, fields);
  check(input.version === 1 && typeof input.wroteChange === 'boolean');
  id(input.repository);
  const {active, versioned} = inventory(input);
  const observed = new Set();
  const pendingHumanChecks = [];
  const blockingFailures = [];
  const passed = [];
  if (input.head !== null) commit(input.head);
  if (input.revision !== null) revision(input.revision);
  if (input.noVerdict !== null) {
    check(unavailable.includes(input.noVerdict) && input.observations.length === 0);
  } else {
    check(input.head && input.revision);
  }
  for (const row of distinctRows(input.observations)) {
    exact(row, ['id','status','reason','evidence']);
    check(active.has(row.id));
    observed.add(row.id);
    if (row.evidence !== null) check(/^E[1-9][0-9]*$/.test(id(row.evidence)));
    switch (row.status) {
      case 'PASS':
        check(row.reason === 'observed' && row.evidence !== null && !active.get(row.id));
        passed.push(row.id);
        break;
      case 'ISSUES':
        check(row.reason === 'contradiction' && row.evidence !== null);
        blockingFailures.push(row.id);
        break;
      case 'BLOCKED':
        check(blocked.includes(row.reason));
        if (row.reason === 'manual') {
          check(active.get(row.id) && row.evidence === null);
          pendingHumanChecks.push(row.id);
        } else {
          blockingFailures.push(row.id);
        }
        break;
      default: check(false);
    }
  }
  const missing = [...active.keys()].filter(key => !observed.has(key));
  const empty = !active.size || (versioned && ![...active.keys()].some(key => scenario.test(key)));
  const failed = input.observations.some(row => row.status === 'ISSUES');
  const gap = empty || missing.length || blockingFailures.length;
  const overall = input.noVerdict ? null : failed ? 'Issues found'
    : gap || pendingHumanChecks.length ? 'Not verified' : 'Verified';
  const nextAction = input.noVerdict ? 'resolve_input' : failed ? 'repair'
    : gap ? 'restore_checks' : pendingHumanChecks.length ? 'human_verification' : 'acceptance';
  return {...input, skill:'mstack-verify', overall, passed, pendingHumanChecks,
    blockingFailures, missing, nextAction};
}

// Recompute every derived field. A valid packet alone does not prove its origin or freshness.
export function validateVerification(packet) {
  const input = Object.fromEntries(fields.map(key => [key, packet[key]]));
  const result = verify(input);
  check(isDeepStrictEqual({...packet}, result));
  return result;
}

export function evidence(input) {
  exact(input, ['version','verification','allow']);
  check(input.version === 1);
  const v = validateVerification(input.verification);
  const refs = new Set(v.observations.map(row => row.evidence).filter(Boolean));
  for (const key of unique(input.allow)) check(refs.has(key));
  const rows = new Map(v.observations.map(row => [row.id, row]));
  const excluded = new Map(v.exclusions.map(row => [row.id, row.decision]));
  const markdown = [
    '## Verification', '', v.overall ?? 'No verdict', '',
    'Source `' + v.source + '` · revision `' + (v.revision ?? 'unavailable') + '`',
    'Commit `' + (v.head ?? 'unavailable') + '`',
    v.wroteChange ? 'This session wrote part of the change.' : 'This session did not write the change.',
    '', '| Criterion | Result | Reason or decision | Evidence |', '|---|---|---|---|',
  ];
  for (const {id:key} of v.criteria) {
    const row = rows.get(key);
    const result = row?.status ?? (excluded.has(key) ? 'Excluded' : 'Unchecked');
    const reason = row?.reason ?? excluded.get(key) ?? v.noVerdict ?? 'missing_evidence';
    const ref = row && input.allow.includes(row.evidence) ? row.evidence : '—';
    markdown.push(`| ${key} | ${result} | ${reason} | ${ref} |`);
  }
  const actions = {
    repair: 'Return the failed checks for repair.',
    restore_checks: 'Restore missing checks and rerun verification.',
    human_verification: 'Follow the approved manual steps for ' + v.pendingHumanChecks.join(', ') + '.',
    resolve_input: 'Resolve the verification input (' + v.noVerdict + ').',
    acceptance: 'Check the remaining delivery requirements before acceptance.',
  };
  markdown.push('', actions[v.nextAction], 'This summary grants no approval.');
  return {version:1, overall:v.overall, nextAction:v.nextAction, markdown:markdown.join('\n')};
}
