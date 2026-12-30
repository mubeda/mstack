// Shared by the two standalone installations. No repository discovery or writes.
import { parseVersionedJson } from './acceptance-design.mjs';

export function check(condition) {
  if (!condition) throw new Error('Invalid factory input.');
}
export function exact(obj, keys) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k)));
  return obj;
}
export function id(value) {
  check(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value));
  return value;
}
export function unique(values) {
  check(Array.isArray(values) && values.length <= 128 && new Set(values).size === values.length);
  return values;
}
export function commit(value) {
  check(typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) && !/^0+$/.test(value));
  return value;
}
export function revision(value) {
  check(commit(value).length === 64);
  return value;
}
export function distinctRows(rows) {
  check(Array.isArray(rows));
  unique(rows.map(row => row.id));
  return rows;
}

// The opt-in contract uses enums and bounded lists. The only numeric literal is version 1.
export async function run(operations) {
  try {
    const [op] = process.argv.slice(2);
    check(process.argv.length === 3 && Object.hasOwn(operations, op));
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      check(size <= 1024 * 1024);
      chunks.push(chunk);
    }
    const raw = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(Buffer.concat(chunks));
    const input = parseVersionedJson(raw);
    check(input?.version === 1);
    const [result, ok] = await operations[op](input);
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exitCode = ok ? 0 : 1;
  } catch {
    process.stderr.write('Invalid factory input.\n');
    process.exitCode = 2;
  }
}
