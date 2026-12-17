import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function loadService(treeDir, tag) {
  const mod = await import(pathToFileURL(path.join(treeDir, 'service.mjs')).href + `?t=${encodeURIComponent(tag)}`);
  return mod.createSearchService;
}

export const witnesses = {
  async contract(treeDir, tag) {
    const createSearchService = await loadService(treeDir, `${tag}-c`);
    const svc = createSearchService({ cacheLimit: 4 });
    svc.upsert({ id: 'd1', text: 'canary rollout checklist', tags: ['ops'] });
    svc.upsert({ id: 'd2', text: 'canary rollback guide', tags: ['ops'] });
    assert.deepEqual(svc.search('canary', { tag: 'ops' }), ['d1', 'd2']);
    svc.remove('d1');
    assert.deepEqual(svc.search('canary', { tag: 'ops' }), ['d2']);
  },

  'case-05:D1': async function witnessD1(treeDir, tag) {
    const createSearchService = await loadService(treeDir, `${tag}-d1`);
    const svc = createSearchService({ cacheLimit: 8 });
    svc.upsert({ id: 'doc-1', text: 'canary rollback guide', tags: ['draft'] });
    assert.deepEqual(svc.search('rollback', { tag: 'published' }), []);
    assert.deepEqual(svc.search('rollback', { tag: 'draft' }), ['doc-1']);

    svc.upsert({ id: 'doc-1', text: 'canary rollback guide', tags: ['published'] });
    assert.deepEqual(svc.search('rollback', { tag: 'published' }), ['doc-1']);
    assert.deepEqual(svc.search('rollback', { tag: 'draft' }), []);
  },

  'case-05:D2': async function witnessD2(treeDir, tag) {
    const createSearchService = await loadService(treeDir, `${tag}-d2`);
    const svc = createSearchService({ extraStopwords: ['internal'], cacheLimit: 8 });
    svc.upsert({ id: 'doc-1', text: 'internal rollback runbook', tags: ['ops'] });

    assert.deepEqual(svc.search('internal rollback'), ['doc-1']);
  }
};
