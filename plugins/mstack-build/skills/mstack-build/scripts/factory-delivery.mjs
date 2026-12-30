import { isDeepStrictEqual } from 'node:util';
import { check, exact, id, commit, revision, unique, distinctRows } from './factory-input.mjs';

const fields = ['version','repository','head','revision','target','destination','request','pushed',
  'items','checks','reviews','ci','questions','stops'];
const stopCodes = ['approval','requirement','workspace','stale_source','dependency','prerequisite',
  'permission','budget','review','ci','checks','policy','recovery','interrupted','no_work','other'];
const results = ['passed','failed','pending','unknown'];

export function itemId(value) {
  check(/^I[1-9][0-9]*$/.test(id(value)));
  return value;
}

export function build(input) {
  exact(input, fields);
  check(input.version === 1);
  id(input.repository);
  check(['local','request'].includes(input.target));
  check(['none','local','request'].includes(input.destination));
  check(typeof input.pushed === 'boolean');
  if (input.head !== null) commit(input.head);
  if (input.revision !== null) revision(input.revision);
  if (input.destination !== 'none' || input.pushed) check(input.head && input.revision);
  if (input.destination === 'request') {
    check(input.target === 'request' && input.pushed && /^[MP][1-9][0-9]*$/.test(id(input.request)));
  } else check(input.request === null);
  if (input.target === 'local') check(!input.pushed);
  check(results.includes(input.checks) && results.includes(input.reviews));
  check(results.includes(input.ci) || input.ci === 'not_applicable');

  const items = new Set();
  for (const item of distinctRows(input.items)) {
    exact(item,['id','state']);
    items.add(itemId(item.id));
    check(['open','in_progress','closed','blocked'].includes(item.state));
  }
  for (const question of distinctRows(input.questions)) {
    exact(question,['id','reason','blocks']);
    check(/^Q[1-9][0-9]*$/.test(id(question.id)));
    check(stopCodes.includes(question.reason) && question.reason !== 'no_work');
    if (question.blocks !== 'run') {
      check(unique(question.blocks).length && question.blocks.every(key => items.has(key)));
    }
  }
  const reasons = new Set(unique(input.stops));
  for (const code of reasons) check(stopCodes.includes(code));
  if (reasons.has('no_work')) {
    check(!items.size && !input.questions.length && reasons.size === 1 &&
      input.destination === 'none' && !input.pushed && input.checks === 'unknown' &&
      input.reviews === 'unknown' && input.ci === 'not_applicable');
    return {...input,skill:'mstack-build',state:'no_work',reasons:['no_work'],nextAction:'none'};
  }
  check(items.size || reasons.size || input.questions.length);
  if (input.questions.length) reasons.add('questions');
  if (!items.size || input.items.some(item => item.state !== 'closed')) reasons.add('unfinished');
  if (!input.head || !input.revision) reasons.add('unbound');
  if (input.destination !== input.target) reasons.add('destination');
  if (input.checks !== 'passed') reasons.add('checks');
  if (input.reviews !== 'passed') reasons.add('review');
  // CI may not start until the request exists. Keep it outstanding in the result.
  const finishBranch = reasons.size === 1 && reasons.has('destination') &&
    input.destination === 'local' && input.ci !== 'failed';
  if (!['passed','not_applicable'].includes(input.ci)) reasons.add('ci');
  const state = reasons.size ? 'stopped' : 'delivered';
  const interrupted = ['recovery','interrupted'].some(reason =>
    reasons.has(reason) || input.questions.some(q => q.reason === reason));
  const nextAction = !reasons.size ? 'none' : interrupted ? 'reconcile'
    : input.questions.length ? 'resolve_questions'
    : finishBranch ? 'finish_branch' : 'resolve_stops';
  return {...input,skill:'mstack-build',state,reasons:[...reasons].sort(),nextAction};
}

export function validateBuild(packet) {
  const result = build(Object.fromEntries(fields.map(key => [key, packet[key]])));
  check(isDeepStrictEqual({...packet},result));
  return result;
}
