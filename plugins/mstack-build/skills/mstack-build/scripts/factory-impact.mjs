// Map changed paths to additional checks. No filesystem, command or network access.
import { check, commit, exact, id, unique } from './factory-input.mjs';

function list(values, validate, required = false) {
  unique(values);
  if (required) check(values.length > 0);
  for (const value of values) validate(value);
}

function path(value) {
  check(typeof value === 'string' && value.length <= 4096 && !/[\\:\x00-\x1f\x7f*?]/u.test(value));
  for (const segment of value.split('/')) {
    check(segment && segment !== '.' && segment !== '..' && segment.toLowerCase() !== '.git');
  }
}

function covers(prefix, changed) {
  return changed === prefix || changed.startsWith(prefix + '/');
}

function componentGraph(components) {
  list(components, component => {
    exact(component, ['id', 'owner', 'paths', 'checks', 'dependsOn', 'downstream']);
    id(component.id);
    id(component.owner);
    list(component.paths, path, true);
    list(component.checks, id, true);
    list(component.dependsOn, id);
    list(component.downstream, id);
  }, true);
  const graph = new Map(components.map(c => [c.id, c]));
  check(graph.size === components.length);

  // Walk dependencies first so a single forward pass finds every affected consumer.
  const sorted = new Set();
  const visiting = new Set();
  function visit(key) {
    check(graph.has(key) && !visiting.has(key));
    const component = graph.get(key);
    if (sorted.has(component)) return;
    visiting.add(key);
    for (const dep of component.dependsOn) visit(dep);
    visiting.delete(key);
    sorted.add(component);
  }
  for (const key of graph.keys()) visit(key);
  return sorted;
}

function evidenceIndex(input, known) {
  list(input.targets, t => {
    exact(t, ['repository', 'head', 'approval']);
    check(known.has(t.repository));
    commit(t.head);
    if (t.approval !== null) id(t.approval);
  });
  unique(input.targets.map(t => t.repository));
  unique(input.targets.map(t => t.approval).filter(a => a !== null));
  list(input.receipts, r => {
    exact(r, ['repository', 'head', 'source', 'sourceHead', 'evidence', 'approval', 'status']);
    check(known.has(r.repository));
    commit(r.head);
    id(r.source);
    commit(r.sourceHead);
    id(r.evidence);
    id(r.approval);
    check(['passed', 'failed', 'pending'].includes(r.status));
  });
  unique(input.receipts.map(r => r.repository));
  unique(input.receipts.map(r => r.evidence));
  unique(input.receipts.map(r => r.approval));

  return repository => {
    const pin = input.targets.find(t => t.repository === repository);
    const receipt = input.receipts.find(r => r.repository === repository);
    if (!pin) return 'unpinned';
    if (!pin.approval) return 'unapproved';
    if (!receipt) return 'missing';
    if (receipt.source !== input.repository || receipt.sourceHead !== input.head ||
        receipt.head !== pin.head || receipt.approval !== pin.approval) return 'stale';
    return receipt.status;
  };
}

export function impact(input) {
  exact(input, ['version', 'repository', 'head', 'paths', 'components', 'shared', 'fullChecks', 'targets', 'receipts']);
  check(input.version === 1);
  id(input.repository);
  commit(input.head);
  list(input.shared, path);
  list(input.fullChecks, id, true);
  const graph = componentGraph(input.components);
  const known = new Set(input.components.flatMap(c => c.downstream));
  check(!known.has(input.repository) && known.size <= 128);
  check(new Set([...input.fullChecks, ...input.components.flatMap(c => c.checks)]).size <= 128);
  const evidence = evidenceIndex(input, known);

  const affected = new Set();
  const reasons = new Set();
  if (input.paths === 'all') reasons.add('full_requested');
  else {
    list(input.paths, path, true);
    for (const changed of input.paths) {
      if (input.shared.some(p => covers(p, changed))) reasons.add('shared_path');
      const matches = input.components.filter(c => c.paths.some(p => covers(p, changed)));
      if (!matches.length) reasons.add('unknown_path');
      else if (matches.length > 1) reasons.add('overlapping_owners');
      else affected.add(matches[0].id);
    }
  }
  const broad = reasons.size > 0;
  for (const c of graph) {
    if (broad || c.dependsOn.some(d => affected.has(d))) affected.add(c.id);
  }
  const selected = input.components.filter(c => affected.has(c.id));
  const collect = (field, extra = []) => [...new Set([...selected.flatMap(c => c[field]), ...extra])].sort();
  const downstream = collect('downstream').map(repository => ({ repository, state: evidence(repository) }));
  const blocked = downstream.filter(row => row.state !== 'passed');
  for (const row of blocked) reasons.add('downstream_' + row.state);
  return {
    version: 1,
    status: blocked.length ? 'blocked' : 'ready',
    scope: broad ? 'full' : 'focused',
    components: [...affected].sort(),
    owners: collect('owner'),
    requiredChecks: collect('checks', broad ? input.fullChecks : []),
    downstream,
    reasons: [...reasons].sort(),
  };
}
