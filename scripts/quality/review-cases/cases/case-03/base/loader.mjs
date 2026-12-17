import { mergeLayers } from './merge.mjs';
import { redactConfig } from './redact.mjs';

export function loadConfig({ layers = [], sensitiveKeys = [] } = {}) {
  const config = mergeLayers(layers);
  const diagnostic = redactConfig(config, sensitiveKeys);
  return { config, diagnostic };
}
