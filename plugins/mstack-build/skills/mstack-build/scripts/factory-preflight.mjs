// Evaluate a proposed delivery using supplied observations only. No discovery or dispatch.
import { check, commit, exact, id, unique } from './factory-input.mjs';

const providers = ['claude', 'codex', 'antigravity'];
const known = p => providers.includes(p);
const roles = ['leader', 'writer', 'reviewer', 'reader', 'designer'];
const material = m => check(['checkout', 'plan', 'diff', 'issue', 'customer', 'evidence'].includes(m));
const pinKey = a => [a.role, a.provider, a.model, a.effort].join('/');

function restrictions(p) {
  exact(p, ['lanes', 'reader', 'review', 'routes', 'pins']);
  for (const mode of [p.lanes, p.reader]) check(['off', 'preferred', 'required'].includes(mode));
  check(['ordinary', 'cross-provider'].includes(p.review));
  if (p.routes !== null) {
    check(Array.isArray(p.routes));
    unique(p.routes.map(r => {
      exact(r, ['role', 'material', 'providers']);
      check(roles.includes(r.role));
      material(r.material);
      check(unique(r.providers).every(known));
      return r.role + '/' + r.material;
    }));
  }
  check(Array.isArray(p.pins));
  unique(p.pins.map(a => {
    exact(a, ['role', 'provider', 'model', 'effort']);
    check(roles.includes(a.role) && known(a.provider));
    id(a.model);
    id(a.effort);
    return pinKey(a);
  }));
}

export function preflight(input) {
  exact(input, ['version', 'repository', 'head', 'policy', 'observed']);
  check(input.version === 1);
  const { policy: p, observed: o } = input;
  restrictions(p);
  exact(o, ['repository', 'head', 'host', 'buildInstall', 'researchInstall', 'fresh',
    'setup', 'workspace', 'lanes', 'reader', 'priorWriters', 'actors']);
  check(known(o.host));
  for (const install of [o.buildInstall, o.researchInstall]) check(['plugin', 'skills-cli'].includes(install));
  for (const key of ['fresh', 'setup', 'lanes', 'reader']) check(typeof o[key] === 'boolean');
  check(['match', 'mismatch', 'invalid', 'unavailable'].includes(o.workspace));
  const observedProvider = v => known(v) || v === 'unknown' || v === 'other';
  check(unique(o.priorWriters).every(observedProvider));
  check(Array.isArray(o.actors) && o.actors.length <= 128);

  const blocked = new Set(), degraded = new Set();
  const sameRepository = id(input.repository) === id(o.repository);
  const sameHead = commit(input.head) === commit(o.head);
  if (!sameRepository || !sameHead) blocked.add('target_changed');
  if (!o.fresh) blocked.add('stale_observations');
  if (!o.setup) blocked.add('missing_prerequisite');
  if (o.workspace !== 'match') blocked.add('workspace_' + o.workspace);
  function capability(mode, available, gap) {
    if (available || mode === 'off') return;
    (mode === 'required' ? blocked : degraded).add(gap);
  }
  capability(p.lanes, o.lanes && (o.host !== 'antigravity' || o.buildInstall === 'plugin'), 'serial_only');
  capability(p.reader, o.reader && o.host !== 'codex' && o.researchInstall === 'plugin',
    o.host === 'antigravity' ? 'search_only' : 'reader_unrestricted');

  const writers = new Set(o.priorWriters), reviewers = [];
  for (const a of o.actors) {
    exact(a, ['role', 'provider', 'model', 'effort', 'materials', 'eligible', 'permitted']);
    check(roles.includes(a.role) && observedProvider(a.provider));
    check(typeof a.eligible === 'boolean' && typeof a.permitted === 'boolean');
    if (a.model !== null) id(a.model);
    if (a.effort !== null) id(a.effort);
    check(unique(a.materials).length > 0);
    a.materials.forEach(material);
    if (!a.eligible) blocked.add('ineligible_actor');
    if (!a.permitted) blocked.add('missing_permission');
    if (a.role === 'writer') writers.add(a.provider);
    if (a.role === 'reviewer') reviewers.push(a.provider);
    if (a.role === 'leader' && (o.host === 'antigravity' ? a.provider === 'codex' : a.provider !== o.host)) {
      blocked.add('leader_mismatch');
    }
    if (!known(a.provider)) {
      (p.routes !== null || p.review === 'cross-provider' || p.pins.some(pin => pin.role === a.role)
        ? blocked : degraded).add('provider_unknown');
    }
    if (['leader', 'writer', 'reviewer'].includes(a.role) && !a.materials.includes('checkout')) {
      blocked.add('checkout_omitted');
    }
    if (p.routes !== null && !a.materials.every(m => p.routes.some(r =>
      r.role === a.role && r.material === m && r.providers.includes(a.provider)))) blocked.add('route_denied');
  }
  for (const role of ['leader', 'writer', 'reviewer', ...(p.reader === 'off' ? [] : ['reader'])]) {
    const count = o.actors.filter(a => a.role === role).length;
    if (!count || (role === 'leader' && count !== 1)) blocked.add('incomplete_roster');
  }
  for (const role of new Set(p.pins.map(a => a.role))) {
    const expected = p.pins.filter(a => a.role === role).map(pinKey);
    const actual = new Set(o.actors.filter(a => a.role === role).map(pinKey));
    if (expected.length !== actual.size || !expected.every(key => actual.has(key))) blocked.add('pin_mismatch');
  }
  if ([...writers].some(w => !known(w)) || reviewers.some(r => !known(r) || writers.has(r))) {
    (p.review === 'cross-provider' ? blocked : degraded).add('review_not_cross_provider');
  }
  return { version: 1, status: blocked.size ? 'blocked' : degraded.size ? 'degraded' : 'ready',
    blockers: [...blocked].sort(), warnings: [...degraded].sort() };
}
