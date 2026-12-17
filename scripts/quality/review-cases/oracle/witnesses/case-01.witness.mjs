import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function loadModules(treeDir, tag) {
  const q = `?t=${encodeURIComponent(tag)}`;
  const [{ createPolicy }, { createBucketStore }, { createRateLimiter }] = await Promise.all([
    import(pathToFileURL(path.join(treeDir, 'policy.mjs')).href + q),
    import(pathToFileURL(path.join(treeDir, 'store.mjs')).href + q),
    import(pathToFileURL(path.join(treeDir, 'limiter.mjs')).href + q)
  ]);
  return { createPolicy, createBucketStore, createRateLimiter };
}

export const witnesses = {
  async contract(treeDir, tag) {
    const { createPolicy, createBucketStore, createRateLimiter } = await loadModules(treeDir, `${tag}-c`);
    let clock = 10_000;
    const policy = createPolicy({
      defaults: { limit: 10, windowMs: 60_000, cost: 1 },
      tenants: {
        alpha: { routes: { '/v1/search': { limit: 5, cost: 2 } } }
      }
    });
    const store = createBucketStore({ defaultWindowMs: 60_000 });
    const limiter = createRateLimiter({ policy, store, now: () => clock });
    const first = limiter.check({ tenantId: 'alpha', routeKey: '/v1/search' });
    assert.equal(first.allowed, true);
    assert.equal(first.remaining, 3);
    const second = limiter.check({ tenantId: 'ALPHA', routeKey: '/V1/SEARCH' });
    assert.equal(second.allowed, true);
    assert.equal(second.remaining, 1);
    const third = limiter.check({ tenantId: 'alpha', routeKey: '/v1/search' });
    assert.equal(third.allowed, false);
  },

  'case-01:D1': async function witnessD1(treeDir, tag) {
    const { createPolicy, createBucketStore, createRateLimiter } = await loadModules(treeDir, `${tag}-d1`);
    let clock = 10_000;
    const policy = createPolicy({
      defaults: { limit: 4, windowMs: 60_000, cost: 1 },
      tenants: {
        acmecorp: { routes: { '/v1/import': { limit: 2, cost: 2 } } }
      }
    });
    const store = createBucketStore({ defaultWindowMs: 60_000 });
    const limiter = createRateLimiter({ policy, store, now: () => clock });

    const spent = limiter.check({ tenantId: 'AcmeCorp', routeKey: '/v1/Import' });
    assert.equal(spent.allowed, true);
    assert.equal(spent.remaining, 0);

    const refunded = limiter.refund({ tenantId: 'AcmeCorp', routeKey: '/v1/Import', cost: 2 });
    assert.equal(refunded.remaining, 2);

    const retry = limiter.check({ tenantId: 'acmecorp', routeKey: '/v1/import', cost: 1 });
    assert.equal(retry.allowed, true);
    assert.equal(retry.remaining, 1);
  },

  'case-01:D2': async function witnessD2(treeDir, tag) {
    const { createPolicy, createBucketStore, createRateLimiter } = await loadModules(treeDir, `${tag}-d2`);
    let clock = 1_000;
    const policy = createPolicy({
      defaults: { limit: 10, windowMs: 60_000, cost: 1 },
      tenants: {
        beta: { routes: { '/v1/export': { limit: 2, windowMs: 300_000, cost: 1 } } }
      }
    });
    const store = createBucketStore({ defaultWindowMs: 60_000 });
    const limiter = createRateLimiter({ policy, store, now: () => clock });

    assert.equal(limiter.check({ tenantId: 'beta', routeKey: '/v1/export' }).allowed, true);
    assert.equal(limiter.check({ tenantId: 'beta', routeKey: '/v1/export' }).allowed, true);
    assert.equal(limiter.check({ tenantId: 'beta', routeKey: '/v1/export' }).allowed, false);

    clock = 70_000;
    limiter.check({ tenantId: 'beta', routeKey: '/v1/ping' });

    const stillInWindow = limiter.check({ tenantId: 'beta', routeKey: '/v1/export' });
    assert.equal(stillInWindow.allowed, false);
    assert.equal(stillInWindow.remaining, 0);
  }
};
