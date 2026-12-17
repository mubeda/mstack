export function createInventory(initialStock = []) {
  const warehouses = new Map();
  const order = [];
  for (const row of initialStock) {
    if (!warehouses.has(row.warehouseId)) {
      warehouses.set(row.warehouseId, new Map());
      order.push(row.warehouseId);
    }
    warehouses.get(row.warehouseId).set(row.sku, { onHand: row.onHand, reserved: 0 });
  }

  function available(warehouseId, sku) {
    const entry = warehouses.get(warehouseId)?.get(sku);
    return entry ? entry.onHand - entry.reserved : 0;
  }

  function totalAvailable(sku) {
    let total = 0;
    for (const warehouseId of order) {
      total += available(warehouseId, sku);
    }
    return total;
  }

  function reserve(warehouseId, sku, qty) {
    const entry = warehouses.get(warehouseId)?.get(sku);
    if (!entry || entry.onHand - entry.reserved < qty) return false;
    entry.reserved += qty;
    return true;
  }

  function allocate(sku, qty) {
    if (totalAvailable(sku) < qty) return null;
    let remaining = qty;
    const allocations = [];
    for (const warehouseId of order) {
      if (remaining === 0) break;
      const avail = available(warehouseId, sku);
      if (avail <= 0) continue;
      const take = Math.min(avail, remaining);
      reserve(warehouseId, sku, take);
      allocations.push({ warehouseId, sku, qty: take });
      remaining -= take;
    }
    return allocations;
  }

  function release(warehouseId, sku, qty) {
    const entry = warehouses.get(warehouseId)?.get(sku);
    if (!entry) return;
    entry.reserved = Math.max(0, entry.reserved - qty);
  }

  function commit(warehouseId, sku, qty) {
    const entry = warehouses.get(warehouseId)?.get(sku);
    if (!entry) return;
    entry.reserved = Math.max(0, entry.reserved - qty);
    entry.onHand = Math.max(0, entry.onHand - qty);
  }

  return { available, totalAvailable, reserve, allocate, release, commit };
}
