import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scripts = fileURLToPath(new URL('../skills/mstack-backlog-triage/scripts/', import.meta.url));
const build = fileURLToPath(new URL('../../mstack-build/skills/mstack-build/scripts/check-required-skills.sh', import.meta.url));
const sshRemote = (host, path) => `git@${host}:${path}`;
const testHost = 'forge.example';
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: dir, HOME: dir, ORIGIN: `ssh://bot@${testHost}:2222/org/sub/store.git` };
  const stub = (name, body) => writeFileSync(join(dir, name), '#!/bin/sh\n' + body + '\n', { mode: 0o700 });
  stub('git', 'echo "$ORIGIN"');
  stub('gh', 'echo gh >> calls; exit 8');
  stub('glab', `
echo "$*" >> calls
case "$1" in
 config) echo "$API_HOST" ;;
 auth) if [ -n "$SIGNED_OUT" ]; then exit 1; fi ;;
 api) case "$*" in
 */issues_statistics*) if [ -n "$SHORT" ]; then echo '{"statistics":{"counts":{"opened":2}}}'; else echo '{"statistics":{"counts":{"opened":1}}}'; fi ;;
 */notes*order_by=created_at*sort=asc) echo '{"body":"note"}'; echo '{"body":"another"}' ;;
 */discussions*) echo '{"id":"d","notes":[{"body":"text"},{"system":true,"body":"push"}]}' ;;
 */raw_diffs*) if [ -n "$OLD" ]; then echo "HTTP 404" >&2; exit 1; fi; echo 'diff --git a/a b/a'; echo 'index 123..456 100644'; echo '--- a/a'; echo '+++ b/a'; echo '@@ -1 +1 @@'; echo '-old'; echo '+new' ;;
 */merge_requests/7)
   if [ -n "$TRUNCATED" ]; then echo '{"iid":7,"changes_count":"2","sha":"abc","diff_refs":{"head_sha":"abc"}}'; exit; fi
   if [ -n "$REBASED" ] && [ -f seen ]; then echo '{"iid":7,"changes_count":"1","sha":"abc","diff_refs":{"head_sha":"abc","base_sha":"new"}}'; exit; fi
   if [ -n "$REBASED" ]; then : > seen; fi
   if [ -n "$MOVING" ]; then
     if [ -f seen ]; then echo '{"iid":7,"changes_count":"1","sha":"def","diff_refs":{"head_sha":"def"}}'; exit; fi
     : > seen
   fi
   if [ -n "$PARTIAL" ]; then echo '{"iid":7}'; exit; fi; if [ -n "$STALE" ]; then echo '{"iid":7,"changes_count":"1","sha":"abc","diff_refs":{"head_sha":"old"}}'; else echo '{"iid":7,"changes_count":"1","sha":"abc","diff_refs":{"head_sha":"abc"}}'; fi ;;
 */issues/4) echo '{"iid":4,"description":"body"}' ;;
 */issues\\?*) echo '{"iid":4,"description":"body"}'; if [ -n "$DUP" ]; then echo '{"iid":4}'; fi ;;
 *) exit 9 ;;
 esac ;;
 *) exit 10 ;;
esac`);
  const run = (...args) => spawnSync(process.execPath, [join(scripts,'forge.mjs'), ...args], { cwd: dir, env, encoding:'utf8' });
  const calls = () => readFileSync(join(dir,'calls'),'utf8');
  return { dir, env, run, calls };
}

test('origin detection preserves subgroups and web ports, never SSH ports or user info', t => {
  const { env, run } = fixture(t);
  const userInfo = 'user:example';
  for (const [url, forge, host] of [
    [sshRemote('gitlab.com', 'org/sub/store.git'),'gitlab','gitlab.com'],
    ['https://gitlab.com/org/sub/store.git','gitlab','gitlab.com'],
    [`https://${userInfo}@${testHost}:8443/org/sub/store`,'unknown','forge.example:8443'],
    [env.ORIGIN,'unknown','forge.example'],
    [sshRemote('github.com', 'org/store.git'),'github','github.com'],
    ['https://forge.example/org/store.git','unknown','forge.example']
  ]) {
    env.ORIGIN=url;
    const {stdout,status}=run('detect');
    assert.equal(status,0);
    const got=JSON.parse(stdout);
    assert.equal(got.forge,forge);
    assert.equal(got.host,host);
    assert.equal(got.path,url.includes('/sub/')?'org/sub/store':'org/store');
    assert.ok(!stdout.includes('user:'));
  }
  for (const url of ['https://forge.example/org/store/-/merge_requests/12', 'file:///checkout', sshRemote('forge.example', 'org/../store'), 'https://forge.example/g/p?x=1','https://forge.example/g/p\nother']) {
    env.ORIGIN=url;
    assert.notEqual(run('detect').status,0);
  }
});

test('GitLab reads bind the selected host and entire project, page notes, and reject duplicate IIDs', t => {
  const { env, run, calls }=fixture(t);
  const rows=JSON.parse(run('gitlab','issues').stdout);
  assert.equal(rows.length,1);
  assert.equal(rows[0].comments.length,2);
  assert.equal(rows[0].description,'body');
  assert.equal(JSON.parse(run('gitlab','review','7').stdout)[0].notes[0].body,'text');
  assert.equal(JSON.parse(run('gitlab','mr','7').stdout).sha,'abc');
  assert.match(run('gitlab','diff','7').stdout,/diff --git/);
  assert.equal(run('gitlab','search','two words').status,0);
  assert.match(calls(),/search=two%20words/);
  for (const line of calls().trim().split('\n')) {
    assert.match(line,/--hostname forge\.example( |$)/);
    if (line.startsWith('api ')) assert.match(line,/projects\/org%2Fsub%2Fstore\//);
    if (line.includes('/notes') || line.includes('/discussions')) assert.match(line,/--paginate/);
  }
  assert.equal(calls().match(/issues_statistics[?]scope=all/g).length, 2);
  env.SHORT='1';
  assert.match(run('gitlab','issues').stderr,/listed 1.*expected 2/);
  delete env.SHORT;
  env.OLD='1';
  assert.match(run('gitlab','diff','7').stderr,/raw_diffs.*HTTP 404/);
  env.PARTIAL='1';
  assert.match(run('gitlab','mr','7').stderr,/Incomplete/);
  env.DUP='1';
  assert.notEqual(run('gitlab','issues').status,0);
  assert.notEqual(run('gitlab','mr','-1').status,0);
  env.ORIGIN=sshRemote('github.com', 'org/store.git');
  assert.notEqual(run('gitlab','issues').status,0);
});

test('missing and signed-out glab fail closed with help and no GitHub call', t => {
  const { dir, env, run, calls }=fixture(t);
  env.ORIGIN=sshRemote('gitlab.com', 'org/store.git');
  env.SIGNED_OUT='1';
  const fail=run('gitlab','check');
  assert.notEqual(fail.status,0);
  assert.match(fail.stderr,/glab auth login --hostname gitlab\.com/);
  rmSync(join(dir,'glab'));
  const missing=run('gitlab','issues');
  assert.notEqual(missing.status,0);
  assert.match(missing.stderr,/install glab/i);
  assert.doesNotMatch(calls(),/^gh|^api/m);
});

test('triage collector and build preflight use glab, including when signed out', t => {
  const { dir, env, calls }=fixture(t);
  env.PATH += ':' + process.env.PATH;
  const out=join(dir,'issues.json');
  const bash=(...args)=>spawnSync('bash',args,{cwd:dir,env,encoding:'utf8'});
  const result=bash(join(scripts,'list-open-issues.sh'),'--gitlab',out);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(readFileSync(out))[0].iid,4);
  env.SIGNED_OUT='1';
  const check=bash(build,'--host','codex','--part','common','--gitlab');
  assert.notEqual(check.status,0);
  assert.match(check.stdout+check.stderr,/glab auth login --hostname forge\.example/);
  assert.doesNotMatch(calls(),/^gh/m);
});


test('GitLab draft privacy check includes GitLab credential markers', () => {
  const guide=readFileSync(join(scripts,'../references/drafting.md'),'utf8');
  const pattern=guide.match(/grep -nE '([^']+)' .*# token shapes/)[1];
  assert.doesNotMatch('global-configuration-settings', new RegExp(pattern));
  for (const prefix of ['glpat','gldt','glrt','glptt','glcbt','gloas','glft','glimt','glsoat','glagent','glffct']) {
    assert.match(prefix + '-' + 'x'.repeat(20),new RegExp(pattern));
  }
});

test('explicit GitLab preflight uses the confirmed project instead of GitHub origin', t => {
  const {dir,env,calls}=fixture(t);
  env.ORIGIN=sshRemote('github.com', 'org/store.git');
  env.API_HOST='forge.example:8443';
  env.PATH += ':' + process.env.PATH;
  const args=[build,'--host','codex','--part','common','--gitlab-repo','https://forge.example:8443/org/sub/store'];
  const check=spawnSync('bash',args,{cwd:dir,env,encoding:'utf8'});
  assert.match(check.stdout,/ok +glab CLI logged in/);
  assert.match(calls(),/^auth status --hostname forge\.example$/m);
  assert.match(calls(),/^config get api_host --host forge\.example$/m);
  assert.doesNotMatch(calls(),/github|^gh/m);
  assert.equal(spawnSync('bash',[...args,'--github'],{cwd:dir,env}).status,2);
  assert.equal(spawnSync('bash',[...args.slice(0,-1),'--github'],{cwd:dir,env}).status,2);
});

test('stale MR diff version blocks a review', t => {
  const {env,run}=fixture(t);
  env.STALE='1';
  assert.match(run('gitlab','diff','7').stderr,/diff version/);
  delete env.STALE;
  env.MOVING='1';
  assert.match(run('gitlab','diff','7').stderr,/diff version changed/);
});

test('MR review excludes system notes from reply targets', t => {
  const {run}=fixture(t);
  const threads=JSON.parse(run('gitlab','review','7').stdout);
  assert.deepEqual(threads,[{id:'d',notes:[{body:'text'}]}]);
});

test('web ports require the exact configured API address before any network operation', t => {
  const { env, run, calls } = fixture(t);
  env.ORIGIN = 'https://forge.example:8443/group/project';
  env.API_HOST = 'forge.example:8444';
  assert.notEqual(run('gitlab', 'issue', '4').status, 0);
  assert.doesNotMatch(calls(), /^(auth|api) /m);
  env.API_HOST = 'forge.example:8443';
  assert.equal(run('gitlab', 'issue', '4').status, 0);
  assert.match(calls(), /^api --hostname forge\.example projects\/group%2Fproject\/issues\/4$/m);
  assert.doesNotMatch(calls(), /--hostname forge\.example:/);
});

test('a changed merge base or partial raw diff blocks review even at the same head', t => {
  const { env, run } = fixture(t);
  env.REBASED = '1';
  assert.match(run('gitlab', 'diff', '7').stderr, /diff version changed/);
  delete env.REBASED;
  env.TRUNCATED = '1';
  assert.match(run('gitlab', 'diff', '7').stderr, /incomplete/i);
});

test('reject unexpected arguments and unsafe integer IIDs before contacting the client', t => {
  const { run, calls } = fixture(t);
  for (const args of [
    ['detect', 'extra'], ['gitlab', 'issue', '9007199254740993'],
    ['gitlab', 'issues', 'extra'], ['gitlab', 'mr', '0'], ['gitlab', 'write', '4'],
  ]) assert.notEqual(run(...args).status, 0);
  assert.throws(calls, { code: 'ENOENT' });
});
