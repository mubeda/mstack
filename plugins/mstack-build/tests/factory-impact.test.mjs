import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { impact } from '../skills/mstack-build/scripts/factory-impact.mjs';

const folder = new URL('../skills/mstack-build/', import.meta.url);
const cli = fileURLToPath(new URL('scripts/factory.mjs', folder));
function run(input, exit) {
  const result = spawnSync(process.execPath, [cli, 'impact'], { input: JSON.stringify(input), encoding: 'utf8' });
  assert.equal(result.status, exit, result.stderr);
  if (exit === 2) {
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'Invalid factory input.\n');
  } else {
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), impact(input));
  }
}

const component = (name, dependsOn = [], downstream = []) => ({
  id: name, owner: name + '-team', paths: ['pkg/' + name], checks: ['lint', name + '-test'], dependsOn, downstream,
});
const example = () => ({
  version: 1, repository: 'sample', head: 'a'.repeat(40), paths: ['pkg/core/private-file'],
  components: [component('view', ['api'], ['client']), component('tools'), component('api', ['core']), component('core')],
  shared: ['pkg/tools/schema', 'lock'], fullChecks: ['integration'],
  targets: [{ repository: 'client', head: 'b'.repeat(64), approval: 'approval1' }],
  receipts: [{ repository: 'client', head: 'b'.repeat(64), source: 'sample', sourceHead: 'a'.repeat(40),
    approval: 'approval1', evidence: 'artifact1', status: 'passed' }],
});

test('impact finds transitive consumers independently of declaration order, deduplicates checks and withholds raw data', () => {
  const x = example();
  const before = structuredClone(x);
  const result = impact(x);
  assert.deepEqual(result, {
    version: 1, status: 'ready', scope: 'focused', components: ['api', 'core', 'view'],
    owners: ['api-team', 'core-team', 'view-team'], requiredChecks: ['api-test', 'core-test', 'lint', 'view-test'],
    downstream: [{repository: 'client', state: 'passed'}], reasons: [],
  });
  assert.deepEqual(x, before);
  x.components.reverse();
  assert.deepEqual(impact(x), result);
  run(x, 0);
});

test('a leaf does not select its suppliers or require receipts from unrelated components', () => {
  const x = example();
  x.paths = ['pkg/view'];
  assert.deepEqual(impact(x).components, ['view']);
  x.paths = ['pkg/tools/main'];
  x.receipts = [];
  x.targets = [];
  assert.deepEqual(impact(x).requiredChecks, ['lint', 'tools-test']);
  assert.equal(impact(x).status, 'ready');
});

test('one shared, unknown or overlapping path or explicit all widens to all checks and all downstream obligations', () => {
  for (const [paths, reason] of [
    [['pkg/tools/main', 'pkg/tools/schema/type'], 'shared_path'],
    [['pkg/tools-old/main'], 'unknown_path'],
    [['pkg/tools/shared'], 'overlapping_owners'],
    ['all', 'full_requested'],
  ]) {
    const x = example();
    x.paths = paths;
    x.components[0].paths.push('pkg/tools/shared');
    x.receipts = [];
    const result = impact(x);
    assert.equal(result.status, 'blocked');
    assert.equal(result.scope, 'full');
    assert.ok(result.reasons.includes(reason));
    assert.deepEqual(result.requiredChecks, ['api-test', 'core-test', 'integration', 'lint', 'tools-test', 'view-test']);
    assert.deepEqual(result.downstream, [{repository: 'client', state: 'missing'}]);
  }
});

test('a receipt cannot supply its own expected revision or approval, and both commits must still match', () => {
  for (const [alter, state] of [
    [x => x.targets = [], 'unpinned'],
    [x => x.targets[0].approval = null, 'unapproved'],
    [x => x.targets[0].approval = 'replacement', 'stale'],
    [x => x.targets[0].head = 'c'.repeat(64), 'stale'],
    [x => x.head = 'd'.repeat(40), 'stale'],
    [x => x.receipts[0].source = 'other', 'stale'],
    [x => x.receipts[0].status = 'pending', 'pending'],
    [x => x.receipts[0].status = 'failed', 'failed'],
  ]) {
    const x = example();
    alter(x);
    const result = impact(x);
    assert.equal(result.status, 'blocked');
    assert.deepEqual(result.downstream, [{repository: 'client', state}]);
    assert.deepEqual(result.requiredChecks, impact(example()).requiredChecks);
    if (state === 'failed') run(x, 1);
  }
});

test('each dependent repository needs distinct pins, approval and evidence', () => {
  const x = example();
  x.components[2].downstream.push('other', 'client');
  x.targets.push({ ...x.targets[0], repository: 'other' });
  assert.throws(() => impact(x));
  x.targets[1].approval = 'approval2';
  assert.equal(impact(x).status, 'blocked');
  x.receipts.push({ ...x.receipts[0], repository: 'other', approval: 'approval2' });
  assert.throws(() => impact(x));
  x.receipts[1].evidence = 'artifact2';
  assert.equal(impact(x).status, 'ready');
  assert.equal(impact(x).downstream.length, 2);
});

test('reject ambiguous graphs, incomplete maps, unsafe paths, executable fields and unexpected evidence', () => {
  for (const alter of [
    x => x.components.pop(), x => x.components.push({ ...x.components[0] }),
    x => x.components[3].dependsOn.push('view'), x => x.components[3].downstream.push('sample'),
    x => x.shared = ['/absolute'], x => x.paths = [], x => x.paths = ['foo//bar'],
    x => x.paths = ['foo/../bar'], x => x.paths = ['foo\\bar'], x => x.paths = ['.git/config'],
    x => x.components[0].checks = [], x => x.components[1].paths = [], x => x.fullChecks = [],
    x => x.components[0].owner = 'name with spaces', x => x.components[0].checks.push('a && b'),
    x => x.components[0].command = 'private', x => x.targets[0].head = '0'.repeat(40),
    x => x.receipts[0].repository = 'alien', x => x.receipts.push({ ...x.receipts[0] }),
    x => x.receipts[0].evidence = 'https://invalid', x => x.receipts[0].status = 'unknown',
    x => x.paths = Array.from({ length: 129 }, (_, i) => 'pkg/core/' + i),
  ]) {
    const x = example();
    alter(x);
    assert.throws(() => impact(x), String(alter));
  }
  run({ ...example(), command: 'private' }, 2);
});

test('the installed impact reference has a working example', () => {
  const doc = readFileSync(new URL('references/factory-impact.md', folder), 'utf8');
  const input = JSON.parse(doc.match(/```json\n([\s\S]*?)\n```/)[1]);
  run(input, 0);
  assert.deepEqual(impact(input).requiredChecks, ['api-test', 'ui-test']);
});
