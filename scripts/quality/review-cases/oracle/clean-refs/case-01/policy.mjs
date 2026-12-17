export function normalizeId(value) {
  return String(value ?? '').trim().toLowerCase();
}

export function createPolicy({ defaults = {}, tenants = {} } = {}) {
  const base = {
    limit: defaults.limit ?? 60,
    windowMs: defaults.windowMs ?? 60_000,
    cost: defaults.cost ?? 1
  };

  const normalizedTenants = new Map();
  for (const [tenantKey, tenantCfg] of Object.entries(tenants)) {
    const routes = new Map();
    for (const [routeKey, routeCfg] of Object.entries(tenantCfg.routes ?? {})) {
      routes.set(normalizeId(routeKey), routeCfg);
    }
    normalizedTenants.set(normalizeId(tenantKey), {
      limit: tenantCfg.limit,
      windowMs: tenantCfg.windowMs,
      cost: tenantCfg.cost,
      routes
    });
  }

  function resolve(tenantId, routeKey) {
    const normTenant = normalizeId(tenantId);
    const normRoute = normalizeId(routeKey);
    const tenantRule = normalizedTenants.get(normTenant);
    const routeRule = tenantRule?.routes.get(normRoute);
    return {
      tenantId: normTenant,
      routeKey: normRoute,
      limit: routeRule?.limit ?? tenantRule?.limit ?? base.limit,
      windowMs: routeRule?.windowMs ?? tenantRule?.windowMs ?? base.windowMs,
      cost: routeRule?.cost ?? tenantRule?.cost ?? base.cost
    };
  }

  return { resolve };
}
