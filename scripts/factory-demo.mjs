#!/usr/bin/env node
// Synthetic runner. No client, Git, network, private inputs or external actions.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../plugins/',import.meta.url));
export function demo({buildDir = resolve(root,'mstack-build/skills/mstack-build'),
                      verifyDir = resolve(root,'mstack-verify/skills/mstack-verify'),
                      host = 'codex', install = 'plugin', condition = 'manual'} = {}) {
  const call = (dir, op, input) => {
    const r = spawnSync(process.execPath,[resolve(dir,'scripts/factory.mjs'),op],{
      input:JSON.stringify(input),encoding:'utf8',env:{PATH:''},timeout:10000,
    });
    if (![0,1].includes(r.status) || r.stderr) throw new Error('Factory operation unavailable: ' + op);
    return JSON.parse(r.stdout);
  };
  const build = (op,input) => call(buildDir,op,input);
  const verify = (op,input) => call(verifyDir,op,input);

  // Freeze the approved scope separately. The trusted side owns this display dictionary.
  const criteria = [{id:'R1-S1',manual:false},{id:'C1',manual:condition === 'manual'}];
  const scope = {source:'scenario_plan',criteria,exclusions:[]};
  const manifest = {
    ...scope, repository:'sample', target:'request', items:['I1'],
    goal:'Export every selected row in a readable table.',
    checks:{'R1-S1':'The last selected row appears in the export.',C1:'The long heading stays visible.'},
  };
  const pin = {repository:manifest.repository,head:'a'.repeat(40),
    revision:createHash('sha256').update(JSON.stringify(manifest)).digest('hex')};
  const target = {version:1,repository:pin.repository,head:pin.head};
  const actor = role => ({role,provider:host,model:null,effort:null,materials:['checkout'],
    eligible:true,permitted:true});
  const preflight = {...target,
    policy:{lanes:'off',reader:'off',review:'ordinary',routes:null,pins:[]},
    observed:{repository:pin.repository,head:pin.head,host,buildInstall:install,researchInstall:install,
      fresh:true,setup:true,workspace:'match',lanes:false,reader:false,priorWriters:[],
      actors:['leader','writer','reviewer'].map(actor)}};
  const impact = {...target,paths:['export/table'],shared:['schema'],fullChecks:['all'],
    components:[{id:'export',owner:'owner',paths:['export'],checks:['table'],dependsOn:[],downstream:['viewer']}],
    targets:[{repository:'viewer',head:'c'.repeat(40),approval:'decision1'}],
    receipts:[{repository:'viewer',head:'c'.repeat(40),source:pin.repository,sourceHead:pin.head,
      evidence:'receipt1',approval:'decision1',status:'passed'}]};
  // Use only synthetic facts here. Real jobs read and authenticate all of these independently.
  const buildResult = build('build',{version:1,...pin,target:manifest.target,destination:'request',
    request:'M1',pushed:true,items:[{id:'I1',state:'closed'}],checks:'passed',reviews:'passed',
    ci:'passed',questions:[],stops:[]});
  const observed = {id:'R1-S1',status:'PASS',reason:'observed',evidence:'E1'};
  const layout = {
    manual:{status:'BLOCKED',reason:'manual',evidence:null},
    unavailable:{status:'BLOCKED',reason:'missing_tool',evidence:null},
    failed:{status:'ISSUES',reason:'contradiction',evidence:'E2'},
  }[condition] ?? {status:'PASS',reason:'observed',evidence:'E2'};
  const verification = verify('verify',{version:1,...pin,...scope,wroteChange:false,noVerdict:null,
    observations:[observed,{id:'C1',...layout}]});
  const required = [{kind:'check',id:'ci'},{kind:'review',id:'bot'},{kind:'approval',id:'scope'}];
  const policy = {...scope,target:manifest.target,items:manifest.items,allowManual:true,
    required,budgeted:true,preflight:true,impact:true};
  const signals = [...required,{kind:'check',id:'table'}].map(row=>({...row,...pin,status:'passed'}));
  const candidate = {version:1,...pin,policy,build:buildResult,verification,signals,budget:'fit',preflight,impact};
  if (condition === 'new_commit') candidate.head = 'f'.repeat(40);
  if (condition === 'missing_check') signals.pop();
  if (condition === 'missing_bot') signals.splice(1,1);
  if (condition === 'old_bot') signals[1].head = 'e'.repeat(40);
  if (condition === 'downstream') impact.receipts[0].head = 'd'.repeat(40);
  if (condition === 'restricted') preflight.policy.review = 'cross-provider';
  const gate = build('gate',candidate);
  const bundle = verify('evidence',{version:1,verification,allow:['E1']});
  const notes = [
    manifest.goal,
    'The export now includes its final row and wraps long headings.',
    ...Object.entries(manifest.checks).map(([key,description])=>key+' — '+description),
    bundle.markdown,
    'Delivery decision — ' + gate.nextAction,
    ...gate.warnings.map(warning=>'Warning — '+warning),
    ...gate.blockers.map(reason=>'Hold — '+reason),
    ...gate.outstanding.map(row=>row.key+' — '+row.state),
  ];
  if (gate.nextAction === 'human_verification') {
    notes.push('Open the narrow preview and confirm that the long heading wraps without clipping.');
  }
  return {gate,overall:verification.overall,summary:notes.join('\n\n')};
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  console.log(demo().summary);
}
