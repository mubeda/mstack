// Compare one runner-owned intent with an independent read. Never execute or authorize it.
import { check, commit, exact, id, revision, distinctRows } from './factory-input.mjs';

const bindings = ['key', 'action', 'repository', 'target'];
const isGit = action => action === 'commit' || action === 'push';
const result = (status, reason) => ({ version: 1, status, reason });
const block = reason => result('blocked', reason);

function validate(record, observed) {
  const { action, head } = record;
  check(['commit', 'push', 'open-request', 'reply'].includes(action));
  const fields = [...bindings, 'head', action === 'push' ? 'remote' : 'payload'];
  if (action === 'commit') fields.push('tree');
  const hasPrior = !observed && !isGit(action) && Object.hasOwn(record,'prior');
  if (hasPrior) fields.push('prior');
  if (observed) {
    fields.push('settled');
    if (action === 'commit') fields.push('parent');
    if (!isGit(action)) fields.push('effects');
    check(typeof record.settled === 'boolean');
  }
  exact(record, fields);
  for (const field of bindings) id(record[field]);
  commit(head);
  const object = value => check(commit(value).length === head.length);
  if (action === 'push') {
    if (record.remote !== null) object(record.remote);
    return;
  }
  revision(record.payload);
  if (action === 'commit') {
    object(record.tree);
    if (observed && record.parent !== null) object(record.parent);
  } else if (observed || hasPrior) {
    for (const effect of distinctRows(observed ? record.effects : record.prior)) {
      exact(effect, ['id', 'target', 'head', 'payload', 'state']);
      id(effect.id);
      id(effect.target);
      object(effect.head);
      revision(effect.payload);
      check(['active', 'inactive'].includes(effect.state));
    }
  }
}

export function recover(input) {
  exact(input, ['version', 'intent', 'receipt', 'current']);
  check(input.version === 1);
  const { intent, receipt, current } = input;
  validate(intent, false);
  const { action, head } = intent;
  if (receipt !== null) {
    exact(receipt, ['key', 'effect']);
    id(receipt.key);
    if (isGit(action)) check(commit(receipt.effect).length === head.length);
    else id(receipt.effect);
  }
  if (current !== null) validate(current, true);
  if (!current?.settled) return block('unknown');
  if (bindings.some(field => intent[field] !== current[field])) return block('target_changed');
  if (action !== 'commit' && head !== current.head) return block('head_changed');
  if (action !== 'push' && intent.payload !== current.payload) return block('payload_changed');

  // A receipt can contradict a live observation. It can never stand in for one.
  let found = null;
  if (action === 'commit') {
    if (intent.tree !== current.tree) return block('tree_changed');
    if (head !== current.head) {
      if (current.parent !== head) return block('head_changed');
      found = current.head;
    } else if (current.parent !== null) return block('unexpected_parent');
  } else if (action === 'push') {
    if (current.remote === head) found = head;
    else if (current.remote !== intent.remote) return block('remote_changed');
  } else {
    // Never discard a request just because it is closed. It may be the interrupted write.
    const candidates = new Map(current.effects.map(effect => [effect.id, effect]));
    for (const old of intent.prior ?? []) {
      const now = candidates.get(old.id);
      const unrelated = action === 'open-request'
        ? old.state === 'inactive' && (old.head !== head || old.payload !== intent.payload)
        : old.target === intent.target && old.payload !== intent.payload;
      if (!unrelated || !now || ['target','head','payload','state'].some(k => old[k] !== now[k])) {
        return block('history_conflict');
      }
      candidates.delete(old.id);
    }
    if (candidates.size > 1) return block('multiple_effects');
    const [effect] = candidates.values();
    if (effect) {
      if (effect.state !== 'active' || effect.target !== intent.target ||
          effect.head !== head || effect.payload !== intent.payload) return block('conflict');
      found = effect.id;
    }
  }
  if (receipt && (receipt.key !== intent.key || receipt.effect !== found)) return block('receipt_conflict');
  return found === null ? result('absent', 'unchanged') : result('completed', 'confirmed');
}
