import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { preflight } from '../skills/mstack-build/scripts/factory-preflight.mjs';

const skill = new URL('../skills/mstack-build/', import.meta.url);
const target = { repository: 'demo', head: 'a'.repeat(40) };
const actor = (role, provider) => ({
  role, provider, model: 'model-a', effort: 'high', materials: ['checkout'], eligible: true, permitted: true,
});
function job(host = 'codex', install = 'plugin') {
  const reviewer = host === 'claude' ? 'codex' : 'claude';
  return {
    version: 1, ...target,
    policy: { lanes: 'off', reader: 'off', review: 'ordinary', routes: null, pins: [] },
    observed: {
      ...target, host, buildInstall: install, researchInstall: install,
      fresh: true, setup: true, workspace: 'match', lanes: true, reader: true,
      priorWriters: [], actors: [actor('leader', host), actor('writer', host), actor('reviewer', reviewer)],
    },
  };
}
function cli(input) {
  return spawnSync(process.execPath, ['scripts/factory.mjs', 'preflight'],
    { cwd: fileURLToPath(skill), input, encoding: 'utf8', env: { PATH: '' } });
}

for (const host of ['claude', 'codex', 'antigravity']) {
  for (const install of ['plugin', 'skills-cli']) {
    test(`${host} ${install}: distinguish optional and required capabilities`, () => {
      const j = job(host, install);
      assert.equal(preflight(j).status, 'ready');
      j.observed.actors.push(actor('reader', host));
      const gaps = [];
      if (host === 'antigravity' && install === 'skills-cli') gaps.push('search_only', 'serial_only');
      if (host === 'codex' || (host === 'claude' && install === 'skills-cli')) gaps.push('reader_unrestricted');
      j.policy.lanes = j.policy.reader = 'preferred';
      assert.deepEqual(preflight(j), {
        version: 1, status: gaps.length ? 'degraded' : 'ready', blockers: [], warnings: gaps,
      });
      j.policy.lanes = j.policy.reader = 'required';
      assert.deepEqual(preflight(j), {
        version: 1, status: gaps.length ? 'blocked' : 'ready', blockers: gaps, warnings: [],
      });
    });
  }
}

test('mixed installations, runtime failures and required reviewers', () => {
  const j = job('antigravity');
  j.policy.reader = j.policy.lanes = 'required';
  j.observed.researchInstall = 'skills-cli';
  assert.deepEqual(preflight(j).blockers, ['incomplete_roster', 'search_only']);
  j.observed.actors.push(actor('reader', j.observed.host));
  j.observed.researchInstall = 'plugin';
  j.observed.reader = j.observed.lanes = false;
  assert.deepEqual(preflight(j).blockers, ['search_only', 'serial_only']);
  j.observed.actors.splice(2, 1);
  assert.ok(preflight(j).blockers.includes('incomplete_roster'));
});

test('ordinary fallback never satisfies a cross-provider rule, including on resume', () => {
  const j = job();
  j.observed.actors[2].provider = 'codex';
  assert.deepEqual(preflight(j).warnings, ['review_not_cross_provider']);
  j.policy.review = 'cross-provider';
  assert.deepEqual(preflight(j).blockers, ['review_not_cross_provider']);
  j.observed.actors[2].provider = 'claude';
  assert.equal(preflight(j).status, 'ready');
  for (const prior of ['claude', 'other', 'unknown']) {
    j.observed.priorWriters = [prior];
    assert.deepEqual(preflight(j).blockers, ['review_not_cross_provider']);
  }
  j.observed.priorWriters = [];
  j.observed.actors[2].provider = 'unknown';
  assert.deepEqual(preflight(j).blockers, ['provider_unknown', 'review_not_cross_provider']);
});

test('restrict every role and material, including fallback and the actual leader provider', () => {
  const j = job('antigravity');
  const [leader, , reviewer] = j.observed.actors;
  leader.provider = 'claude';
  j.policy.routes = j.observed.actors.map(a => ({
    role: a.role, material: 'checkout', providers: [a.provider],
  }));
  assert.equal(preflight(j).status, 'ready');
  reviewer.provider = 'antigravity';
  assert.deepEqual(preflight(j).blockers, ['route_denied']);
  reviewer.provider = 'claude';
  reviewer.materials.push('customer');
  assert.deepEqual(preflight(j).blockers, ['route_denied']);
  j.policy.routes.push({ role: 'reviewer', material: 'customer', providers: ['claude'] });
  assert.equal(preflight(j).status, 'ready');
  reviewer.materials.shift();
  assert.deepEqual(preflight(j).blockers, ['checkout_omitted']);
  reviewer.materials.push('checkout');
  leader.provider = 'unknown';
  assert.deepEqual(preflight(j).blockers, ['provider_unknown', 'route_denied']);
  leader.provider = 'codex';
  assert.ok(preflight(j).blockers.includes('leader_mismatch'));
});

test('exact role pins survive no model, effort or roster substitution', () => {
  const j = job();
  j.policy.pins = [{ role: 'reviewer', provider: 'claude', model: 'model-a', effort: 'high' }];
  assert.equal(preflight(j).status, 'ready');
  for (const delta of [{ model: null }, { model: 'model-b' }, { effort: 'low' }, { provider: 'antigravity' }]) {
    j.observed.actors[2] = { ...actor('reviewer', 'claude'), ...delta };
    assert.deepEqual(preflight(j).blockers, ['pin_mismatch']);
  }
  j.observed.actors.push(actor('reviewer', 'claude'));
  assert.deepEqual(preflight(j).blockers, ['pin_mismatch']);
});

test('stale or missing evidence and permissions block without disclosing observations', () => {
  const j = job();
  for (const status of ['mismatch', 'invalid', 'unavailable']) {
    j.observed.workspace = status;
    assert.deepEqual(preflight(j).blockers, ['workspace_' + status]);
  }
  j.observed.workspace = 'match';
  j.observed.repository = 'different';
  assert.deepEqual(preflight(j).blockers, ['target_changed']);
  j.observed.repository = j.repository;
  j.observed.head = 'b'.repeat(64);
  j.observed.fresh = j.observed.setup = false;
  j.observed.actors[1].eligible = j.observed.actors[2].permitted = false;
  assert.deepEqual(preflight(j), { version: 1, status: 'blocked', warnings: [], blockers: [
    'ineligible_actor', 'missing_permission', 'missing_prerequisite', 'stale_observations', 'target_changed',
  ] });
});

test('reject malformed restrictions and observations even with another blocker', () => {
  const route = { role: 'writer', material: 'checkout', providers: ['codex'] };
  for (const mutate of [
    j => { j.observed.actors[0].eligible = 'true'; },
    j => { j.policy.routes = [route, route]; },
    j => { j.policy.routes = [{ ...route, providers: ['unknown'] }]; },
    j => { j.policy.review = 'skip'; },
    j => { j.observed.actors[0].materials = ['issue', 'issue']; },
    j => { j.observed.head = '0'.repeat(40); },
    j => { j.policy.approved = true; },
  ]) {
    const j = job();
    j.repository = 'different';
    mutate(j);
    assert.throws(() => preflight(j));
  }
});

test('shipped example and CLI exits work offline and redact invalid input', () => {
  const doc = readFileSync(new URL('references/factory-preflight.md', skill), 'utf8');
  const input = doc.split("<<'JSON'\n")[1].split('\nJSON')[0];
  const result = cli(input);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    version: 1, status: 'degraded', blockers: [], warnings: ['review_not_cross_provider'],
  });
  const j = job();
  assert.equal(cli(JSON.stringify(j)).status, 0);
  j.observed.fresh = false;
  assert.equal(cli(JSON.stringify(j)).status, 1);
  const invalid = cli(input.replace('"version":1', '"version":"private","version":1'));
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, '');
  assert.equal(invalid.stderr, 'Invalid factory input.\n');
});
