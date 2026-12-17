export function createCheckoutService({ inventory, reservations, now = () => Date.now() }) {
  function expireStale() {
    const expired = reservations.findExpired(now());
    for (const res of expired) {
      for (const alloc of res.allocations) {
        inventory.release(alloc.warehouseId, alloc.sku, alloc.qty);
      }
      reservations.markStatus(res.id, 'expired');
    }
    return expired.length;
  }

  function hold(orderId, items, ttlMs) {
    expireStale();
    const committedAllocs = [];
    for (const item of items) {
      const allocs = inventory.allocate(item.sku, item.qty);
      if (!allocs) {
        for (const prev of committedAllocs) {
          inventory.release(prev.warehouseId, prev.sku, prev.qty);
        }
        return { ok: false, reason: 'insufficient_stock' };
      }
      committedAllocs.push(...allocs);
    }
    const res = reservations.create({ orderId, allocations: committedAllocs, expiresAt: now() + ttlMs });
    return { ok: true, reservationId: res.id, allocations: committedAllocs };
  }

  function commit(reservationId) {
    expireStale();
    const res = reservations.get(reservationId);
    if (!res) return { ok: false, reason: 'not_found' };
    if (res.status === 'expired') return { ok: false, reason: 'expired' };
    if (res.status !== 'active') return { ok: false, reason: 'not_active' };
    if (res.expiresAt <= now()) {
      reservations.markStatus(reservationId, 'expired');
      return { ok: false, reason: 'expired' };
    }
    for (const alloc of res.allocations) {
      inventory.commit(alloc.warehouseId, alloc.sku, alloc.qty);
    }
    reservations.markStatus(reservationId, 'committed');
    return { ok: true };
  }

  function release(reservationId) {
    expireStale();
    const res = reservations.get(reservationId);
    if (!res || res.status !== 'active') return { ok: false, reason: 'not_active' };
    for (const alloc of res.allocations) {
      inventory.release(alloc.warehouseId, alloc.sku, alloc.qty);
    }
    reservations.markStatus(reservationId, 'released');
    return { ok: true };
  }

  return { hold, expireStale, commit, release };
}
