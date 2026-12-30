import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cpSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {demo} from '../factory-demo.mjs';

const repo = fileURLToPath(new URL('../../',import.meta.url));
const skill = name => resolve(repo,'plugins',name,'skills',name);
function install(t, method) {
  const base = mkdtempSync(join(tmpdir(),'factory install '));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  function copy(name) {
    const destination = join(base,name);
    if (method === 'plugin') {
      cpSync(resolve(repo,'plugins',name),destination,{recursive:true});
      return join(destination,'skills',name);
    }
    if (method === 'link') symlinkSync(skill(name),destination,'dir');
    else cpSync(skill(name),destination,{recursive:true});
    return destination;
  }
  return {buildDir:copy('mstack-build'),verifyDir:copy('mstack-verify')};
}
for (const installMode of ['plugin','skills-cli','link']) {
  test('portable verification and gate from '+installMode+' install without vendor clients',t=>{
    const dirs = install(t,installMode);
    for (const host of ['claude','codex','antigravity']) {
      const {gate,overall,summary} = demo({...dirs,host,install:installMode==='link'?'skills-cli':installMode});
      assert.equal(overall,'Not verified');
      assert.equal(gate.status,'ready');
      assert.equal(gate.nextAction,'human_verification');
      assert.deepEqual(gate.warnings,['review_not_cross_provider']);
      assert.match(summary,/confirm that the long heading wraps/);
      assert.match(summary,/E1/);
      assert.doesNotMatch(summary,/E2|receipt1|decision1/);
    }
  });
}
test('the gate recomputes impact, preflight, verification and independent signals',()=>{
  for (const [condition,reason] of Object.entries({unavailable:'verification',failed:'verification',
    downstream:'impact',restricted:'preflight',new_commit:'stale_verification',
    missing_check:'signals',missing_bot:'signals',old_bot:'signals'})) {
    const {gate,summary}=demo({condition});
    assert.equal(gate.status,'blocked',condition);
    assert.ok(gate.blockers.includes(reason),condition);
    assert.equal(gate.nextAction,'hold');
    assert.doesNotMatch(summary,/confirm that the long heading wraps|E2/);
  }
  const {gate,overall}=demo({condition:'clean'});
  assert.equal(overall,'Verified');
  assert.equal(gate.nextAction,'acceptance');
});
test('run the installed factory result examples exactly as documented',()=>{
  for(const op of ['build','verify']) {
    const folder=skill('mstack-'+op);
    const ref=readFileSync(join(folder,'references/factory.md'),'utf8');
    const input=ref.split('```json\n')[1].split('\n```')[0];
    const r=spawnSync(process.execPath,[join(folder,'scripts/factory.mjs'),op],{input,encoding:'utf8'});
    assert.equal(r.status,op==='build'?0:1,r.stderr);
    assert.equal(JSON.parse(r.stdout).skill,'mstack-'+op);
  }
});
test('mandatory integration pointers, installed files, body limits and both writer paths',()=>{
  const read = (name,file) => readFileSync(join(skill('mstack-'+name),file),'utf8');
  for (const name of ['build','plan','learn','benchmark','code-review','diagnose']) {
    const body=read(name,'SKILL.md').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/,'');
    assert.ok(Buffer.byteLength(body)<=24000);
  }
  for (const name of ['build','verify']) {
    assert.match(read(name,'SKILL.md'),/references\/factory\.md/);
    for (const file of readdirSync(join(skill('mstack-'+name),'references')).filter(f=>f.startsWith('factory'))) {
      assert.doesNotMatch(read(name,'references/'+file),/AskUserQuestion|ask_question|invoke_subagent|run_command|codex exec|claude -p/);
    }
  }
  for (const file of ['lanes-intake-and-briefs','lanes-review-and-delivery','developer-brief-and-delivery','unattended']) {
    assert.match(read('build','references/'+file+'.md'),/references\/factory\.md/);
  }
  const build = read('build','SKILL.md');
  assert.ok(build.indexOf('references/factory.md') < build.indexOf('### No work to deliver'));
  assert.match(build,/references\/choose-writer\.md/);
  assert.match(read('build','references/choose-writer.md'),/Job: developer[\s\S]+Who writes the code/);
  assert.match(read('auto','SKILL.md'),/factory verification result.*mstack-verify/);
  assert.match(read('auto','SKILL.md'),/factory build JSON.*mstack-build/);
});
