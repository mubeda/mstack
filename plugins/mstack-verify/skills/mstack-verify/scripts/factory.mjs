#!/usr/bin/env node
import { run } from './factory-input.mjs';
import { verify, validateVerification, evidence } from './factory-verification.mjs';

function report(operation) {
  return input => {
    const result = operation(input);
    return [result, result.overall === 'Verified'];
  };
}
await run({verify: report(verify), validate: report(validateVerification), evidence: report(evidence)});
