export function redactConfig(config, sensitiveKeys = []) {
  const blocked = new Set(sensitiveKeys.map((k) => k.toLowerCase()));
  const out = {};
  for (const [key, value] of Object.entries(config)) {
    out[key] = blocked.has(key.toLowerCase()) ? '[REDACTED]' : value;
  }
  return out;
}
