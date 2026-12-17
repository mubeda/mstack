import { buildBucketKey } from './store.mjs';

export function createRateLimiter({ policy, store, now = () => Date.now() }) {
  function check({ tenantId, routeKey, cost }) {
    const nowMs = now();
    store.prune(nowMs);
    const rule = policy.resolve(tenantId, routeKey);
    const charge = cost ?? rule.cost;
    const windowStart = Math.floor(nowMs / rule.windowMs) * rule.windowMs;
    const key = buildBucketKey(rule.tenantId, rule.routeKey, windowStart);
    const current = store.get(key);
    if (current + charge > rule.limit) {
      return { allowed: false, remaining: Math.max(0, rule.limit - current), resetAt: windowStart + rule.windowMs };
    }
    const used = store.add(key, charge, nowMs);
    return { allowed: true, remaining: rule.limit - used, resetAt: windowStart + rule.windowMs };
  }

  function refund({ tenantId, routeKey, cost }) {
    const nowMs = now();
    store.prune(nowMs);
    const rule = policy.resolve(tenantId, routeKey);
    const credit = cost ?? rule.cost;
    const windowStart = Math.floor(nowMs / rule.windowMs) * rule.windowMs;
    const key = buildBucketKey(tenantId, routeKey, windowStart);
    const used = store.subtract(key, credit);
    return { remaining: Math.max(0, rule.limit - used), resetAt: windowStart + rule.windowMs };
  }

  return { check, refund };
}
