import { mergeLayers } from './merge.mjs';
import { redactConfig } from './redact.mjs';

export function loadConfig({ layers = [], sensitiveKeys = [], allowDelete = false } = {}) {
  const { config, sources } = mergeLayers(layers, { allowDelete });
  const diagnostic = redactConfig(config, sensitiveKeys);
  return { config, diagnostic, sources };
}
