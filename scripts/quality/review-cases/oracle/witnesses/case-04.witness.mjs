import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function loadModules(treeDir, tag) {
  const q = `?t=${encodeURIComponent(tag)}`;
  const [{ createInventory }, { createReservationStore }, { createCheckoutService }] = await Promise.all([
    import(pathToFileURL(path.join(treeDir, 'inventory.mjs')).href + q),
    import(pathToFileURL(path.join(treeDir, 'reservations.mjs')).href + q),
    import(pathToFileURL(path.join(treeDir, 'checkout.mjs')).href + q)
  ]);
  return { createInventory, createReservationStore, createCheckoutService };
}

export const witnesses = {
  async contract(treeDir, tag) {
    const { createInventory, createReservationStore, createCheckoutService } = await loadModules(treeDir, `${tag}-c`);
    let clock = 1000;
    const inventory = createInventory([
      { warehouseId: 'east', sku: 'item-1', onHand: 2 },
      { warehouseId: 'west', sku: 'item-1', onHand: 3 }
    ]);
    const reservations = createReservationStore();
    const checkout = createCheckoutService({ inventory, reservations, now: () => clock });
    const held = checkout.hold('ord-1', [{ sku: 'item-1', qty: 4 }], 500);
    assert.equal(held.ok, true);
    assert.equal(inventory.totalAvailable('item-1'), 1);
    assert.equal(checkout.commit(held.reservationId).ok, true);
    assert.equal(inventory.totalAvailable('item-1'), 1);
  },

  'case-04:D1': async function witnessD1(treeDir, tag) {
    const { createInventory, createReservationStore, createCheckoutService } = await loadModules(treeDir, `${tag}-d1`);
    let clock = 1000;
    const inventory = createInventory([
      { warehouseId: 'east', sku: 'sku-a', onHand: 3 },
      { warehouseId: 'west', sku: 'sku-a', onHand: 1 }
    ]);
    const reservations = createReservationStore();
    const checkout = createCheckoutService({ inventory, reservations, now: () => clock });

    const failed = checkout.hold('ord-too-large', [{ sku: 'sku-a', qty: 5 }], 500);
    assert.equal(failed.ok, false);
    assert.equal(inventory.available('east', 'sku-a'), 3);
    assert.equal(inventory.available('west', 'sku-a'), 1);

    const next = checkout.hold('ord-fits', [{ sku: 'sku-a', qty: 4 }], 500);
    assert.equal(next.ok, true);
  },

  'case-04:D2': async function witnessD2(treeDir, tag) {
    const { createInventory, createReservationStore, createCheckoutService } = await loadModules(treeDir, `${tag}-d2`);
    let clock = 1000;
    const inventory = createInventory([
      { warehouseId: 'east', sku: 'sku-b', onHand: 5 }
    ]);
    const reservations = createReservationStore();
    const checkout = createCheckoutService({ inventory, reservations, now: () => clock });

    const held = checkout.hold('ord-exp', [{ sku: 'sku-b', qty: 5 }], 500);
    assert.equal(held.ok, true);

    clock = 1500;
    const commitRes = checkout.commit(held.reservationId);
    assert.equal(commitRes.ok, false);
    assert.equal(commitRes.reason, 'expired');

    clock = 1600;
    assert.equal(inventory.available('east', 'sku-b'), 5);
    const reheld = checkout.hold('ord-after', [{ sku: 'sku-b', qty: 5 }], 500);
    assert.equal(reheld.ok, true);
  }
};
