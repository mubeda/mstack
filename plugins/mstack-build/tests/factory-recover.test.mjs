import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { recover } from '../skills/mstack-build/scripts/factory-recover.mjs';

const root = new URL('../skills/mstack-build/', import.meta.url);
const cli = fileURLToPath(new URL('scripts/factory.mjs', root));
const parent = 'a'.repeat(40);
const revision = 'b'.repeat(40);
const payload = 'c'.repeat(64);
const actions = ['commit', 'push', 'open-request', 'reply'];

function observation(action, saved = false) {
  const intent = { key: 'attempt', action, repository: 'sample', target: 'destination', head: revision };
  if (action === 'push') intent.remote = null;
  else intent.payload = payload;
  if (action === 'commit') Object.assign(intent, { tree: 'd'.repeat(40), head: parent });
  const current = { ...intent, settled: true };
  if (action === 'commit') Object.assign(current, { head: revision, parent });
  else if (action === 'push') current.remote = revision;
  else current.effects = [{ id: 'found', target: intent.target, head: revision, payload, state: 'active' }];
  const effect = current.effects ? 'found' : revision;
  return { version: 1, intent, current, receipt: saved ? { key: intent.key, effect } : null };
}

function beforeEffect(input) {
  const { current, intent } = input;
  if (current.action === 'commit') Object.assign(current, { head: intent.head, parent: null });
  else if (current.action === 'push') current.remote = intent.remote;
  else current.effects = [];
  return input;
}

function command(input, code) {
  const { status, stdout } = spawnSync(process.execPath, [cli, 'recover'], {
    input: JSON.stringify(input), encoding: 'utf8',
  });
  assert.equal(status, code);
  if (code !== 2) assert.deepEqual(JSON.parse(stdout), recover(input));
}

for (const action of actions) {
  test(`${action}: resolve both crash windows, with and without a receipt`, () => {
    const done = observation(action);
    const saved = observation(action, true);
    for (const input of [done, saved]) {
      assert.deepEqual(recover(input), { version: 1, status: 'completed', reason: 'confirmed' });
    }
    assert.equal(recover(beforeEffect(done)).status, 'absent');
    assert.equal(recover(beforeEffect(saved)).status, 'blocked');
  });

  test(`${action}: uncertain reads, changed bindings or conflicting receipts stop recovery`, () => {
    for (const saved of [false, true]) {
      const input = observation(action, saved);
      assert.equal(recover({ ...input, current: null }).status, 'blocked');
      for (const patch of [{ key: 'new' }, { repository: 'other' }, { target: 'other' },
        { head: 'f'.repeat(40), ...(action === 'commit' && { parent: revision }) }, { settled: false }]) {
        assert.equal(recover({ ...input, current: { ...input.current, ...patch } }).status, 'blocked');
      }
      beforeEffect(input).current.settled = false;
      assert.equal(recover(input).status, 'blocked');
    }
    const input = observation(action, true);
    input.receipt.key = 'other';
    assert.equal(recover(input).status, 'blocked');
    input.receipt = { key: 'attempt', effect: input.current.effects ? 'different' : parent };
    assert.equal(recover(input).status, 'blocked');
  });
}

test('commit: require the accepted tree and exact payload, and a single expected parent', () => {
  for (const patch of [{ tree: revision }, { payload: 'f'.repeat(64) }, { parent: null }]) {
    const input = observation('commit');
    Object.assign(input.current, patch);
    assert.equal(recover(input).status, 'blocked');
  }
  const input = beforeEffect(observation('commit'));
  input.current.tree = revision;
  assert.equal(recover(input).status, 'blocked');
});

test('push: both branch creation and update require an unchanged precondition for absence', () => {
  const input = observation('push');
  input.current.remote = parent;
  assert.equal(recover(input).status, 'blocked');
  input.intent.remote = parent;
  assert.equal(recover(input).status, 'absent');
  input.current.remote = null;
  assert.equal(recover(input).status, 'blocked');
  input.current.remote = revision;
  assert.equal(recover(input).status, 'completed');
});

for (const action of ['open-request', 'reply']) {
  test(`${action}: reject duplicate, inactive, retargeted, stale or edited records`, () => {
    const input = observation(action);
    const [found] = input.current.effects;
    for (const patch of [{ state: 'inactive' }, { target: 'other' }, { head: parent }, { payload: 'f'.repeat(64) }]) {
      input.current.effects = [{ ...found, ...patch }];
      assert.equal(recover(input).status, 'blocked');
    }
    input.current.effects = [found, { ...found, id: 'another' }];
    assert.equal(recover(input).status, 'blocked');
    input.current.effects = [];
    input.current.payload = 'f'.repeat(64);
    assert.equal(recover(input).status, 'blocked');
  });
}

test('reject malformed envelopes, unsupported actions and invalid evidence even on blocked reads', () => {
  for (const change of [
    i => { i.version = 2; }, i => { i.authorized = true; }, i => { i.intent.action = 'merge'; },
    i => { i.intent.payload = '0'.repeat(64); }, i => { i.current.head = 'HEAD'; },
    i => { i.current.effects[0].state = 'ok'; }, i => { i.current.effects[0].id = ''; },
    i => { i.current.settled = false; i.current.effects[0].text = 'unexpected'; },
    i => { i.current = null; i.receipt.effect = null; }, i => { delete i.receipt; },
  ]) {
    const input = observation('reply', true);
    change(input);
    assert.throws(() => recover(input));
  }
});

test('the runnable example and CLI distinguish completed, absent, blocked and malformed', () => {
  const doc = readFileSync(new URL('references/factory-recover.md', root), 'utf8');
  const example = JSON.parse(doc.match(/```json\n([\s\S]+?)\n```/)[1]);
  assert.equal(recover(example).status, 'completed');
  command(example, 0);
  command(beforeEffect(example), 0);
  command({ ...example, current: null }, 1);
  command({ ...example, unexpected: 'invalid' }, 2);
});

test('disregard only proven unchanged history predating an intent', () => {
  for (const action of ['open-request','reply']) {
    const x = observation(action);
    const [current] = x.current.effects;
    const prior = {...current,id:'older',head:parent,payload:'e'.repeat(64),
      state:action === 'reply' ? 'active':'inactive'};
    x.intent.prior = [prior];
    x.current.effects = [prior];
    assert.equal(recover(x).status,'absent');
    x.current.effects.push(current);
    assert.equal(recover(x).status,'completed');
    command(x,0);
    x.current.effects = [current];
    assert.equal(recover(x).status,'blocked');
    x.current.effects = [{...prior,payload}];
    assert.equal(recover(x).status,'blocked');
    x.current.effects = [prior, {...current,state:'inactive'}];
    assert.equal(recover(x).status,'blocked');
    x.intent.prior = x.current.effects = [current];
    assert.equal(recover(x).status,'blocked');
    x.intent.prior = x.current.effects = [{...prior,state:'active',target:'different'}];
    assert.equal(recover(x).status,'blocked');
  }
});
