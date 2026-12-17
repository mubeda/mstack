function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function mergeLayers(layers) {
  const result = {};
  for (const layer of layers) {
    applyObject(result, layer.data ?? {});
  }
  return result;
}

function applyObject(target, source) {
  for (const key of Object.keys(source)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const val = source[key];
    if (val === undefined) continue;
    if (isPlainObject(val) && isPlainObject(target[key])) {
      applyObject(target[key], val);
    } else if (isPlainObject(val)) {
      const next = {};
      applyObject(next, val);
      target[key] = next;
    } else if (Array.isArray(val)) {
      target[key] = structuredClone(val);
    } else {
      target[key] = val;
    }
  }
}
