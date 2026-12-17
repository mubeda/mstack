export function buildBucketKey(tenantId, routeKey, windowStart) {
  return `${tenantId}:${routeKey}:${windowStart}`;
}

export function createBucketStore({ defaultWindowMs = 60_000 } = {}) {
  const buckets = new Map();

  function get(key) {
    return buckets.get(key)?.used ?? 0;
  }

  function add(key, amount, nowMs) {
    const existing = buckets.get(key);
    const used = (existing?.used ?? 0) + amount;
    buckets.set(key, { used, createdAt: existing?.createdAt ?? nowMs });
    return used;
  }

  function prune(nowMs) {
    for (const [key, entry] of buckets.entries()) {
      if (nowMs - entry.createdAt >= defaultWindowMs) {
        buckets.delete(key);
      }
    }
  }

  return { get, add, prune, size: () => buckets.size };
}
