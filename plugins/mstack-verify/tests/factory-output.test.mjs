import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../skills/mstack-verify/scripts/factory.mjs', import.meta.url));
function run(op, data, expected = 0) {
  const input = typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data);
  const r = spawnSync(process.execPath, [cli, op], {input, encoding: 'utf8'});
  assert.equal(r.status, expected, r.stderr);
  if (expected === 2) {
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, 'Invalid factory input.\n');
    return;
  }
  assert.equal(r.stderr, '');
  return JSON.parse(r.stdout);
}
const base = () => ({
  version: 1, repository: 'sample', head: 'a'.repeat(40), revision: 'b'.repeat(64),
  source: 'scenario_plan', wroteChange: false, noVerdict: null,
  criteria: [{id: 'R1-S1', manual: false}, {id: 'C1', manual: false}],
  exclusions: [],
  observations: [
    {id:'R1-S1', status:'PASS', reason:'observed', evidence:'E1'},
    {id:'C1', status:'PASS', reason:'observed', evidence:'E2'},
  ],
});
test('verify and validate compute a fresh verdict, rejecting inconsistent summaries', () => {
  const result = run('verify', base());
  assert.equal(result.overall, 'Verified');
  assert.equal(result.skill, 'mstack-verify');
  assert.deepEqual(run('validate', result), result);
  run('validate', {...result, overall: 'Not verified'}, 2);
  run('validate', {...result, nextAction: 'deploy'}, 2);
});
test('manual checks remain unverified, missing tools and failed behavior take precedence', () => {
  const x = base();
  x.criteria[1].manual = true;
  x.observations[1] = {id:'C1',status:'BLOCKED',reason:'manual',evidence:null};
  const result = run('verify', x, 1);
  assert.equal(result.overall, 'Not verified');
  assert.deepEqual(result.pendingHumanChecks, ['C1']);
  assert.equal(result.nextAction, 'human_verification');
  assert.deepEqual(run('validate',result,1),result);
  x.criteria[1].manual = false;
  run('verify', x, 2);
  x.observations[1].reason = 'missing_tool';
  assert.equal(run('verify', x, 1).nextAction, 'restore_checks');
  x.observations[0].status = 'ISSUES';
  x.observations[0].reason = 'contradiction';
  assert.equal(run('verify', x, 1).overall, 'Issues found');
});
test('missing evidence, exclusions, duplicate or alien IDs and no verdict', () => {
  const x = base();
  x.observations.shift();
  assert.deepEqual(run('verify',x,1).missing, ['R1-S1']);
  x.exclusions = [{id:'R1-S1',decision:'P1'}];
  assert.equal(run('verify',x,1).overall,'Not verified');
  run('verify',{...x,source:'scenario_spec'},2);
  run('verify',{...x,observations:base().observations},2);
  run('verify',{...x,criteria:x.criteria.concat(x.criteria)},2);
  run('verify',{...x,observations:[{...x.observations[0],id:'C7'}]},2);
  const empty = {...x,head:null,revision:null,source:'request',noVerdict:'unconfirmed_criteria',criteria:[],exclusions:[],observations:[]};
  assert.equal(run('verify',empty,1).overall,null);
  run('verify',{...empty,observations:base().observations},2);
});
test('evidence projects only authorized references and cannot upgrade a result', () => {
  const verification = run('verify',base());
  const packet = run('evidence',{version:1,verification,allow:['E2']});
  assert.match(packet.markdown,/Verified/);
  assert.match(packet.markdown,/R1-S1/);
  assert.doesNotMatch(JSON.stringify(packet),/E1/);
  assert.match(packet.markdown,/E2/);
  run('evidence',{version:1,verification,allow:['E3']},2);
  run('evidence',{version:1,verification:{...verification,raw:'private'},allow:[]},2);
});
test('no unexpected data, ambiguous JSON or extra CLI modes', () => {
  for (const input of [
    {...base(),logs:'private'}, {...base(),version:2}, {...base(),head:'HEAD'},
    {...base(),criteria:[{id:'private', manual:false}]},
    {...base(),observations:[{...base().observations[0],evidence:'not-an-artifact'}]},
    '{"version":1,"ver\\u0073ion":1}', JSON.stringify(base()).replace('"version":1','"version":1.0'),
    Buffer.of(0xff), Buffer.alloc(1024 * 1024 + 1, 32),
  ]) run('verify', input, 2);
  run('constructor',base(),2);
});
