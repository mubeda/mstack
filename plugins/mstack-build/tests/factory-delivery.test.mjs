import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {verify} from '../skills/mstack-build/scripts/factory-verification.mjs';

const cli = fileURLToPath(new URL('../skills/mstack-build/scripts/factory.mjs',import.meta.url));
function run(op,input,code=0) {
  const r = spawnSync(process.execPath,[cli,op],{input:JSON.stringify(input),encoding:'utf8'});
  assert.equal(r.status,code,r.stderr + r.stdout);
  if (code===2) {
    assert.equal(r.stdout,'');
    assert.equal(r.stderr,'Invalid factory input.\n');
    return;
  }
  assert.equal(r.stderr,'');
  return JSON.parse(r.stdout);
}
const pin = {repository:'sample',head:'a'.repeat(40),revision:'b'.repeat(64)};
function delivery() {
  return {version:1,...pin,target:'request',destination:'request',request:'M1',pushed:true,
    items:[{id:'I1',state:'closed'}],checks:'passed',reviews:'passed',ci:'passed',
    questions:[],stops:[]};
}
function verification() {
  return {version:1,...pin,source:'issue',wroteChange:false,noVerdict:null,
    criteria:[{id:'C1',manual:false}],exclusions:[],
    observations:[{id:'C1',status:'PASS',reason:'observed',evidence:'E1'}]};
}
function ready() {
  const {source,criteria,exclusions} = verification();
  const required = [{kind:'check',id:'suite'},{kind:'review',id:'reviewer'},{kind:'approval',id:'owner'}];
  return {version:1, ...pin,
    policy:{target:'request',source,criteria,exclusions,items:['I1'],allowManual:false,
      required,budgeted:false,preflight:false,impact:false},
    build:run('build',delivery()),verification:verify(verification()),
    signals:required.map(k=>({...k,...pin,status:'passed'})),budget:'off',preflight:null,impact:null};
}
test('distinguish local delivery, requested MR, partial and no work', () => {
  const x = delivery();
  const done = run('build',x);
  assert.equal(done.state,'delivered');
  assert.deepEqual(run('validate',done),done);
  run('validate',{...done,state:'stopped'},2);
  Object.assign(x,{destination:'local',request:null,pushed:false,ci:'not_applicable'});
  assert.equal(run('build',x,1).state,'stopped');
  x.target = 'local';
  assert.equal(run('build',x).state,'delivered');
  x.questions = [{id:'Q1',reason:'requirement',blocks:['I1']}];
  x.items[0].state = 'blocked';
  assert.equal(run('build',x,1).nextAction,'resolve_questions');
  x.questions[0].blocks = ['I2'];
  run('build',x,2);
  Object.assign(x,{questions:[],items:[],destination:'none',checks:'unknown',reviews:'unknown',
    stops:['no_work'],head:null,revision:null});
  assert.equal(run('build',x,1).state,'no_work');
  run('build',{...x,stops:['no_work','budget']},2);
});
test('no deliverable on missing evidence or outstanding work, no free text', () => {
  for (const fields of [{checks:'failed'},{ci:'pending'},{reviews:'unknown'},{stops:['approval']},
    {stops:['workspace']},{items:[{id:'I1',state:'open'}]}]) {
    assert.equal(run('build',{...delivery(),...fields},1).state,'stopped');
  }
  for (const fields of [{request:null},{items:[]},{stops:['private']},{logs:'private'},{revision:null}]) {
    run('build',{...delivery(),...fields},2);
  }
});
test('current, complete and policy-bound signals required even on green CI', () => {
  const x = ready();
  assert.equal(run('gate',x).status,'ready');
  for (const mutate of [
    i=>i.signals.splice(1,1),i=>i.signals[1].status='pending',i=>i.signals[1].status='unresolved',
    i=>i.signals[1].status='timeout',i=>i.signals[1].status='unknown',
    i=>i.signals[1].head='d'.repeat(40),i=>i.signals[0].revision='c'.repeat(64),
    i=>i.signals[2].repository='other',i=>i.build.head='f'.repeat(40),
    i=>i.verification.head='e'.repeat(40),i=>i.policy.items.push('I2'),
    i=>i.policy.target='local',i=>i.policy.criteria.push({id:'C2',manual:false}),
    i=>i.policy.budgeted=true,i=>i.policy.preflight=true,i=>i.policy.impact=true,
    i=>i.build=null,i=>i.verification=null,
  ]) {
    const sample=structuredClone(x);
    mutate(sample);
    assert.equal(run('gate',sample,1).status,'blocked');
  }
  x.signals.push(x.signals[0]);
  run('gate',x,2);
});
test('only a predeclared manual step may be handed off, never counted as verified', () => {
  const x=ready();
  const v=verification();
  v.criteria[0].manual=true;
  v.observations=[{id:'C1',status:'BLOCKED',reason:'manual',evidence:null}];
  x.verification=verify(v);
  x.policy.allowManual=true;
  run('gate',x,1);
  x.policy.criteria=v.criteria;
  assert.equal(run('gate',x).nextAction,'human_verification');
  x.policy.allowManual=false;
  run('gate',x,1);
  x.policy.allowManual=true;
  v.observations[0].reason='missing_tool';
  x.verification=verify(v);
  run('gate',x,1);
  x.verification.overall='Verified';
  run('gate',x,2);
});
test('budget and approvals cannot be omitted or weakened', () => {
  const x=ready();
  x.policy.budgeted=true;
  for (const budget of ['pause','wait','off','unknown']) run('gate',{...x,budget},1);
  x.budget='fit';
  run('gate',x);
  x.policy.required.pop();
  run('gate',x,2);
});

test('a writing session may report a verdict but cannot satisfy independent verification', () => {
  const x = ready();
  x.verification = verify({...verification(),wroteChange:true});
  assert.equal(x.verification.overall,'Verified');
  assert.deepEqual(run('gate',x,1).blockers,['verification_not_independent']);
});

test('a finished local branch can await request CI without claiming that CI passed', () => {
  const x = {...delivery(), destination:'local', request:null, pushed:false};
  for (const ci of ['unknown','pending']) {
    const result = run('build',{...x,ci},1);
    assert.equal(result.nextAction,'finish_branch');
    assert.deepEqual(result.reasons,['ci','destination']);
    assert.equal(run('build',{...x,ci,stops:['ci']},1).nextAction,'resolve_stops');
  }
  assert.equal(run('build',{...x,ci:'failed'},1).nextAction,'resolve_stops');
});

test('interrupted actions take precedence without losing outstanding questions', () => {
  for (const reason of ['interrupted','recovery']) {
    const x = {...delivery(),stops:[reason], questions:[{id:'Q1',reason:'requirement',blocks:'run'}]};
    const result = run('build',x,1);
    assert.equal(result.nextAction,'reconcile');
    assert.deepEqual(result.questions,x.questions);
    x.stops = [];
    x.questions[0].reason = reason;
    assert.equal(run('build',x,1).nextAction,'reconcile');
  }
});
