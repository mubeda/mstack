export function createCheckoutService({ inventory, reservations, defaultWarehouse, now = () => Date.now() }) {
  function hold(orderId, items, ttlMs) {
    const allocations = [];
    for (const item of items) {
      if (!inventory.reserve(defaultWarehouse, item.sku, item.qty)) {
        for (const prev of allocations) {
          inventory.release(prev.warehouseId, prev.sku, prev.qty);
        }
        return { ok: false, reason: 'insufficient_stock' };
      }
      allocations.push({ warehouseId: defaultWarehouse, sku: item.sku, qty: item.qty });
    }
    const res = reservations.create({ orderId, allocations, expiresAt: now() + ttlMs });
    return { ok: true, reservationId: res.id, allocations };
  }

  function commit(reservationId) {
    const res = reservations.get(reservationId);
    if (!res || res.status !== 'active') return { ok: false, reason: 'not_active' };
    for (const alloc of res.allocations) {
      inventory.commit(alloc.warehouseId, alloc.sku, alloc.qty);
    }
    reservations.markStatus(reservationId, 'committed');
    return { ok: true };
  }

  function release(reservationId) {
    const res = reservations.get(reservationId);
    if (!res || res.status !== 'active') return { ok: false, reason: 'not_active' };
    for (const alloc of res.allocations) {
      inventory.release(alloc.warehouseId, alloc.sku, alloc.qty);
    }
    reservations.markStatus(reservationId, 'released');
    return { ok: true };
  }

  return { hold, commit, release };
}
