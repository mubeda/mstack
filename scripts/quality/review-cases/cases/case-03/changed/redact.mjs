function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function redactConfig(config, sensitiveKeys = []) {
  const blocked = new Set(sensitiveKeys.map((k) => String(k).trim().toLowerCase()).filter(Boolean));

  function walk(node, prefix) {
    if (Array.isArray(node)) {
      return node.map((item) => walk(item, prefix));
    }
    if (!isPlainObject(node)) {
      return node;
    }
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      const dotted = prefix ? `${prefix}.${key}` : key;
      if (blocked.has(key.toLowerCase()) || blocked.has(dotted.toLowerCase())) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = walk(value, dotted);
      }
    }
    return out;
  }

  return walk(config, '');
}
