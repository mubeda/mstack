import { buildBucketKey } from './store.mjs';

export function createRateLimiter({ policy, store, now = () => Date.now() }) {
  function check({ tenantId, routeKey }) {
    const nowMs = now();
    store.prune(nowMs);
    const rule = policy.resolve(tenantId, routeKey);
    const windowStart = Math.floor(nowMs / rule.windowMs) * rule.windowMs;
    const key = buildBucketKey(rule.tenantId, rule.routeKey, windowStart);
    const current = store.get(key);
    if (current + 1 > rule.limit) {
      return { allowed: false, remaining: Math.max(0, rule.limit - current), resetAt: windowStart + rule.windowMs };
    }
    const used = store.add(key, 1, nowMs);
    return { allowed: true, remaining: rule.limit - used, resetAt: windowStart + rule.windowMs };
  }

  return { check };
}
