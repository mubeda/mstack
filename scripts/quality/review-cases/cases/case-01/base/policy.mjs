export function createPolicy({ defaults = {}, tenants = {} } = {}) {
  const base = {
    limit: defaults.limit ?? 60,
    windowMs: defaults.windowMs ?? 60_000
  };

  function resolve(tenantId, routeKey) {
    const tenantRule = tenants[tenantId] ?? {};
    const routeRule = tenantRule.routes?.[routeKey] ?? {};
    return {
      tenantId,
      routeKey,
      limit: routeRule.limit ?? tenantRule.limit ?? base.limit,
      windowMs: base.windowMs
    };
  }

  return { resolve };
}
