// Advisory only. The trusted runner supplies the current policy, observations and pins.
import { isDeepStrictEqual } from 'node:util';
import { check, exact, id, commit, revision, unique } from './factory-input.mjs';
import { inventory, validateVerification } from './factory-verification.mjs';
import { itemId, validateBuild } from './factory-delivery.mjs';
import { impact } from './factory-impact.mjs';
import { preflight } from './factory-preflight.mjs';

function signalKey(row) {
  check(['check','review','approval'].includes(row.kind));
  return row.kind + '/' + id(row.id);
}
function policy(p) {
  exact(p,['target','source','criteria','exclusions','items','allowManual',
    'required','budgeted','preflight','impact']);
  check(['request','local'].includes(p.target));
  for (const key of ['allowManual','budgeted','preflight','impact']) check(typeof p[key] === 'boolean');
  inventory(p);
  check(unique(p.items).length);
  p.items.forEach(itemId);
  check(Array.isArray(p.required));
  const required = new Set(unique(p.required.map(row => {
    exact(row,['kind','id']);
    return signalKey(row);
  })));
  for (const kind of ['check','review','approval']) check(p.required.some(row => row.kind === kind));
  return required;
}

export function gate(input) {
  exact(input,['version','repository','head','revision','policy','build','verification',
    'signals','budget','preflight','impact']);
  check(input.version === 1);
  id(input.repository);
  commit(input.head);
  revision(input.revision);
  const p = input.policy;
  const required = policy(p);
  const blockers = new Set();
  const matches = evidence => evidence.repository === input.repository && evidence.head === input.head;
  const current = evidence => matches(evidence) && evidence.revision === input.revision;

  if (input.build === null) blockers.add('missing_build');
  else {
    const b = validateBuild(input.build);
    if (!current(b)) blockers.add('stale_build');
    if (b.state !== 'delivered' || b.destination !== p.target ||
        !isDeepStrictEqual(b.items.map(i => i.id),p.items)) blockers.add('incomplete_delivery');
  }
  let manual = false;
  if (input.verification === null) blockers.add('missing_verification');
  else {
    const v = validateVerification(input.verification);
    if (!current(v)) blockers.add('stale_verification');
    if (v.wroteChange) blockers.add('verification_not_independent');
    if (v.source !== p.source || !isDeepStrictEqual(v.criteria,p.criteria) ||
        !isDeepStrictEqual(v.exclusions,p.exclusions)) blockers.add('scope_changed');
    manual = p.allowManual && v.nextAction === 'human_verification';
    if (v.overall !== 'Verified' && !manual) blockers.add('verification');
  }
  check(['fit','pause','wait','off','unknown'].includes(input.budget));
  if (input.budget !== (p.budgeted ? 'fit' : 'off')) blockers.add('budget');
  const warnings = [];
  for (const [name,evaluate] of [['preflight',preflight], ['impact',impact]]) {
    const data = input[name];
    if (data === null) {
      if (p[name]) blockers.add('missing_' + name);
      continue;
    }
    const detail = evaluate(data);
    if (!matches(data)) blockers.add('stale_' + name);
    if (detail.status === 'blocked') blockers.add(name);
    if (name === 'preflight') warnings.push(...detail.warnings);
    else for (const key of detail.requiredChecks) required.add('check/' + key);
  }
  check(required.size <= 128 && Array.isArray(input.signals));
  const seen = new Map();
  for (const signal of input.signals) {
    exact(signal,['kind','id','head','revision','repository','status']);
    const key = signalKey(signal);
    check(required.has(key) && !seen.has(key));
    commit(signal.head);
    revision(signal.revision);
    id(signal.repository);
    check(['passed','pending','failed','timeout','unknown','unresolved'].includes(signal.status));
    seen.set(key,current(signal) ? signal.status : 'stale');
  }
  const outstanding = [];
  for (const key of required) {
    const state = seen.get(key) ?? 'missing';
    if (state !== 'passed') outstanding.push({key,state});
  }
  if (outstanding.length) blockers.add('signals');
  return {version:1, status:blockers.size ? 'blocked' : 'ready',
    nextAction:blockers.size ? 'hold' : manual ? 'human_verification' : 'acceptance',
    blockers:[...blockers].sort(),outstanding,warnings};
}
