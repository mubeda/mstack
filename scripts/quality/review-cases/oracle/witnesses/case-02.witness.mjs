import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function loadScheduler(treeDir, tag) {
  const mod = await import(pathToFileURL(path.join(treeDir, 'scheduler.mjs')).href + `?t=${encodeURIComponent(tag)}`);
  return mod.createScheduler;
}

export const witnesses = {
  async contract(treeDir, tag) {
    const createScheduler = await loadScheduler(treeDir, `${tag}-c`);
    const scheduler = createScheduler([
      { id: 'extract', maxRetries: 0 },
      { id: 'transform', dependsOn: ['extract'] },
      { id: 'load', dependsOn: ['transform'] }
    ]);
    assert.deepEqual(scheduler.nextBatch(0), ['extract']);
    scheduler.markFailed('extract', 10);
    assert.equal(scheduler.getStatus('transform'), 'cancelled');
    assert.equal(scheduler.getStatus('load'), 'cancelled');
  },

  'case-02:D1': async function witnessD1(treeDir, tag) {
    const createScheduler = await loadScheduler(treeDir, `${tag}-d1`);
    const scheduler = createScheduler([
      { id: 'fetch', maxRetries: 2, baseDelayMs: 100 },
      { id: 'parse', dependsOn: ['fetch'] },
      { id: 'store', dependsOn: ['parse'] }
    ]);

    assert.deepEqual(scheduler.nextBatch(0), ['fetch']);
    scheduler.markFailed('fetch', 10);
    assert.equal(scheduler.getStatus('parse'), 'pending');
    assert.equal(scheduler.getStatus('store'), 'pending');

    assert.deepEqual(scheduler.nextBatch(109), []);
    assert.deepEqual(scheduler.nextBatch(110), ['fetch']);
    scheduler.markSucceeded('fetch');
    assert.deepEqual(scheduler.nextBatch(120), ['parse']);
  },

  'case-02:D2': async function witnessD2(treeDir, tag) {
    const createScheduler = await loadScheduler(treeDir, `${tag}-d2`);
    const scheduler = createScheduler(
      [
        { id: 'db-1', group: 'db', priority: 10 },
        { id: 'db-2', group: 'db', priority: 9 },
        { id: 'db-3', group: 'db', priority: 8 },
        { id: 'mail-1', group: 'mail', priority: 1 }
      ],
      { maxConcurrent: 2, maxPerGroup: 1 }
    );

    const batch = scheduler.nextBatch(0);
    assert.deepEqual(batch, ['db-1', 'mail-1']);
  }
};
