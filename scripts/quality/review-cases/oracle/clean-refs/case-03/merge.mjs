function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function clearSourcePrefix(sources, prefix) {
  sources.delete(prefix);
  const childPrefix = `${prefix}.`;
  for (const key of [...sources.keys()]) {
    if (key.startsWith(childPrefix)) {
      sources.delete(key);
    }
  }
}

export function mergeLayers(layers, { allowDelete = false } = {}) {
  const result = {};
  const sources = new Map();
  for (const layer of layers) {
    const layerName = layer.name ?? 'anonymous';
    applyObject(result, layer.data ?? {}, layerName, '', sources, allowDelete);
  }
  return { config: result, sources: Object.fromEntries(sources.entries()) };
}

function applyObject(target, source, layerName, prefix, sources, allowDelete) {
  for (const key of Object.keys(source)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const val = source[key];
    if (val === undefined) continue;
    const dotted = prefix ? `${prefix}.${key}` : key;

    if (val === null && allowDelete) {
      delete target[key];
      clearSourcePrefix(sources, dotted);
      continue;
    }

    if (isPlainObject(val)) {
      if (!isPlainObject(target[key])) {
        clearSourcePrefix(sources, dotted);
        target[key] = {};
      }
      applyObject(target[key], val, layerName, dotted, sources, allowDelete);
      continue;
    }

    clearSourcePrefix(sources, dotted);
    target[key] = Array.isArray(val) ? structuredClone(val) : val;
    sources.set(dotted, layerName);
  }
}
