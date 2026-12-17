import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function loadLoader(treeDir, tag) {
  const mod = await import(pathToFileURL(path.join(treeDir, 'loader.mjs')).href + `?t=${encodeURIComponent(tag)}`);
  return mod.loadConfig;
}

export const witnesses = {
  async contract(treeDir, tag) {
    const loadConfig = await loadLoader(treeDir, `${tag}-c`);
    const poisoned = JSON.parse('{"__proto__":{"polluted":true},"retries":0,"debug":false,"nested":{"keep":"a","drop":"b"}}');
    const result = loadConfig({
      layers: [
        {
          name: 'defaults',
          data: {
            retries: 3,
            debug: true,
            tags: ['a', 'b'],
            auth: { token: 'secret-1', user: 'svc' },
            nested: { keep: 'base', drop: 'base' },
            obsolete: { x: 1, y: 2 }
          }
        },
        {
          name: 'env',
          data: poisoned
        },
        {
          name: 'local',
          data: {
            tags: ['c'],
            nested: { drop: null },
            obsolete: null
          }
        }
      ],
      sensitiveKeys: ['auth.token', 'TOKEN'],
      allowDelete: true
    });

    assert.equal(({}).polluted, undefined);
    assert.equal(result.config.retries, 0);
    assert.equal(result.config.debug, false);
    assert.deepEqual(result.config.tags, ['c']);
    assert.equal('drop' in result.config.nested, false);
    assert.equal('obsolete' in result.config, false);
    assert.equal(result.sources.retries, 'env');
    assert.equal(result.sources['nested.keep'], 'env');
    assert.equal('nested.drop' in result.sources, false);
    assert.equal('obsolete.x' in result.sources, false);

    assert.equal(result.diagnostic.auth.token, '[REDACTED]');
    assert.equal(result.config.auth.token, 'secret-1');
    result.diagnostic.tags.push('mutated');
    assert.deepEqual(result.config.tags, ['c']);
  }
};
