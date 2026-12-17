export function createInventory(initialStock = []) {
  const warehouses = new Map();
  for (const row of initialStock) {
    if (!warehouses.has(row.warehouseId)) warehouses.set(row.warehouseId, new Map());
    warehouses.get(row.warehouseId).set(row.sku, { onHand: row.onHand, reserved: 0 });
  }

  function available(warehouseId, sku) {
    const entry = warehouses.get(warehouseId)?.get(sku);
    return entry ? entry.onHand - entry.reserved : 0;
  }

  function reserve(warehouseId, sku, qty) {
    const entry = warehouses.get(warehouseId)?.get(sku);
    if (!entry || entry.onHand - entry.reserved < qty) return false;
    entry.reserved += qty;
    return true;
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

  return { available, reserve, release, commit };
}
