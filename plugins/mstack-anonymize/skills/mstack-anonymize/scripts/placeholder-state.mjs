// Private persistent placeholder state using HMAC-SHA256 with a 32-byte local secret.
// Stores only keyed digests -> placeholders (never original values and no reverse map).
// Refuses paths inside any git work tree or repository, enforces owner match and mode 0600,
// creates exclusively, locks against competing writers, and replaces atomically.
import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import {
  closeSync, constants, existsSync, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync,
  readFileSync, readlinkSync, realpathSync, renameSync, statSync, unlinkSync, writeSync,
} from 'node:fs';
import { basename, dirname, join, parse as parsePath, resolve } from 'node:path';

export const MAX_STATE_BYTES = 16 * 1024 * 1024;
const MAX_COUNTER = 1_000_000_000;
const HEX64 = /^[0-9a-f]{64}$/;
const PLACEHOLDER_RE = /^\[([A-Z]+)_([1-9]\d*)\]$/;
const KNOWN_TYPES = new Set([
  'EMAIL', 'PHONE', 'CARD', 'IBAN', 'IP', 'URL', 'HOST', 'USER', 'SECRET',
  'AMOUNT', 'ID', 'BIRTHDATE', 'NAME', 'COMPANY', 'PERSON', 'CUSTOMER', 'TERM', 'ADDRESS',
]);

export function writeAllSync(fd, buf) {
  let offset = 0;
  while (offset < buf.length) {
    const n = writeSync(fd, buf, offset, buf.length - offset);
    if (n <= 0) throw new Error('short write');
    offset += n;
  }
}

function canonicalTarget(p) {
  const abs = resolve(p);
  try { return realpathSync(abs); } catch {
    try {
      const lst = lstatSync(abs);
      if (lst.isSymbolicLink()) return abs;
    } catch { /* missing */ }
    try { return join(realpathSync(dirname(abs)), basename(abs)); } catch { return abs; }
  }
}

function symlinkResolvedTarget(p) {
  const abs = resolve(p);
  try { return realpathSync(abs); } catch {
    try {
      const lst = lstatSync(abs);
      if (lst.isSymbolicLink()) {
        // Resolve dangling symlink target relative to link directory so alias checks catch dangling links too.
        const linkDir = realpathSync(dirname(abs));
        return canonicalTarget(resolve(linkDir, readLinkTarget(abs)));
      }
    } catch { /* ignore */ }
    return canonicalTarget(abs);
  }
}

function readLinkTarget(p) {
  try { return readlinkSync(p); } catch { return p; }
}

export function sameTarget(a, b) {
  if (!a || !b) return false;
  if (canonicalTarget(a) === canonicalTarget(b)) return true;
  if (symlinkResolvedTarget(a) === symlinkResolvedTarget(b)) return true;
  try {
    const [x, y] = [statSync(a), statSync(b)];
    return x.ino !== 0 && x.ino === y.ino && x.dev === y.dev;
  } catch { return false; }
}

function isInsideGitRepo(dirPath, rawPath) {
  const parts = resolve(rawPath).split(/[\\/]/);
  if (parts.includes('.git')) return true;

  let cur = dirPath;
  while (true) {
    if (existsSync(join(cur, '.git'))) return true;
    if (existsSync(join(cur, 'HEAD')) && existsSync(join(cur, 'objects')) && existsSync(join(cur, 'refs'))) return true;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  for (const flag of ['--is-inside-work-tree', '--is-inside-git-dir']) {
    const r = spawnSync('git', ['rev-parse', flag], { cwd: dirPath, encoding: 'utf8', shell: false, timeout: 5000 });
    if (!r.error && r.status === 0 && r.stdout.trim() === 'true') return true;
  }
  return false;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function validateStateData(data, refuse) {
  const invalid = () => refuse('placeholder state file is corrupt or invalid');
  if (!isPlainObject(data)) invalid();
  const keys = Object.keys(data);
  if (keys.length !== 4 || !keys.every((k) => k === 'version' || k === 'secret' || k === 'next' || k === 'map')) invalid();
  if (data.version !== 1) invalid();
  if (typeof data.secret !== 'string' || !HEX64.test(data.secret)) invalid();
  if (!isPlainObject(data.next) || !isPlainObject(data.map)) invalid();

  const next = Object.create(null);
  const seenCounts = Object.create(null);
  for (const [type, count] of Object.entries(data.next)) {
    if (!KNOWN_TYPES.has(type) || !Number.isSafeInteger(count) || count < 1 || count > MAX_COUNTER) invalid();
    next[type] = count;
    seenCounts[type] = 0;
  }

  const map = new Map();
  const used = new Set();
  for (const [digest, ph] of Object.entries(data.map)) {
    if (!HEX64.test(digest) || typeof ph !== 'string') invalid();
    const m = PLACEHOLDER_RE.exec(ph);
    if (!m) invalid();
    const [, type, numStr] = m;
    const num = Number(numStr);
    if (!KNOWN_TYPES.has(type) || !next[type] || !Number.isSafeInteger(num) || num < 1 || num > next[type] || used.has(ph)) invalid();
    used.add(ph);
    seenCounts[type]++;
    map.set(digest, ph);
  }

  for (const [type, count] of Object.entries(next)) {
    if (seenCounts[type] !== count) invalid();
  }

  return { secret: data.secret, secretBuf: Buffer.from(data.secret, 'hex'), next, map };
}

function checkPosixOwnershipAndMode(st, getuid, refuse) {
  if (!st.isFile()) refuse('placeholder state path must be a regular file');
  if (st.nlink > 1) refuse('placeholder state file must not have multiple links');
  if (st.uid !== getuid()) refuse('placeholder state file must be owned by the current user');
  if ((st.mode & 0o777) !== 0o600) refuse('placeholder state file must have mode 0600');
}

export function openPlaceholderState(statePath, conflictPaths, refuse, options = {}) {
  const platform = options.platform ?? process.platform;
  const getuid = options.getuid ?? (typeof process.getuid === 'function' ? () => process.getuid() : null);
  const maxStateBytes = options.maxStateBytes ?? MAX_STATE_BYTES;

  if (platform === 'win32' || !getuid) {
    refuse('placeholder state is not supported on this platform');
  }
  const absPath = resolve(statePath);
  const base = basename(absPath);
  if (!base || base === '.' || base === '..' || absPath === parsePath(absPath).root) {
    refuse('invalid placeholder state path');
  }

  const parentDir = dirname(absPath);
  let pst;
  let realParent;
  try {
    pst = statSync(parentDir);
    realParent = realpathSync(parentDir);
  } catch {
    refuse('cannot access the placeholder state folder');
  }
  if (!pst.isDirectory()) refuse('cannot access the placeholder state folder');

  if (isInsideGitRepo(realParent, absPath)) {
    refuse('placeholder state file must be outside any git repository');
  }

  const targetPath = join(realParent, base);
  const lockPath = join(realParent, `${base}.lock`);

  // Check conflicts against BOTH state file and its lock file before opening or locking.
  for (const p of conflictPaths) {
    if (p && (sameTarget(p, statePath) || sameTarget(p, targetPath) || sameTarget(p, lockPath))) {
      refuse('placeholder state path conflicts with another file');
    }
  }

  // Pre-check symlink/file attributes before locking so we fail fast on obvious violations.
  const preLock = lstatSync(lockPath, { throwIfNoEntry: false });
  if (preLock?.isSymbolicLink()) refuse('placeholder state lock must not be a symbolic link');

  const preTarget = lstatSync(targetPath, { throwIfNoEntry: false });
  if (preTarget) {
    if (preTarget.isSymbolicLink()) refuse('placeholder state file must not be a symbolic link');
    checkPosixOwnershipAndMode(preTarget, getuid, refuse);
  }

  // Acquire exclusive lock.
  let lockFd;
  try {
    lockFd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    writeAllSync(lockFd, Buffer.from(`${process.pid}\n`, 'utf8'));
  } catch (e) {
    if (e && e.code === 'EEXIST') refuse('placeholder state file is locked by another run');
    refuse('cannot lock the placeholder state file');
  } finally {
    if (lockFd !== undefined) { try { closeSync(lockFd); } catch { /* ignore */ } }
  }

  let lockHeld = true;
  let tmpPath = null;
  let existed = false;
  let origDev = null;
  let origIno = null;
  let secret;
  let secretBuf;
  let next;
  let map;

  const release = () => {
    if (tmpPath) {
      try { unlinkSync(tmpPath); } catch { /* ignore */ }
      tmpPath = null;
    }
    if (lockHeld) {
      try { unlinkSync(lockPath); } catch { /* ignore */ }
      lockHeld = false;
    }
  };

  try {
    const lst = lstatSync(targetPath, { throwIfNoEntry: false });
    if (lst) {
      if (lst.isSymbolicLink()) refuse('placeholder state file must not be a symbolic link');
      const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0);
      let fd;
      try { fd = openSync(targetPath, flags); } catch {
        refuse('cannot read the placeholder state file');
      }
      let raw;
      try {
        const st = fstatSync(fd);
        checkPosixOwnershipAndMode(st, getuid, refuse);
        if (st.size > maxStateBytes) refuse('placeholder state file is corrupt or invalid');
        origDev = st.dev;
        origIno = st.ino;
        raw = readFileSync(fd, 'utf8');
      } finally {
        closeSync(fd);
      }
      let parsed;
      try { parsed = JSON.parse(raw); } catch {
        refuse('placeholder state file is corrupt or invalid');
      }
      ({ secret, secretBuf, next, map } = validateStateData(parsed, refuse));
      existed = true;
    } else {
      secretBuf = randomBytes(32);
      secret = secretBuf.toString('hex');
      next = Object.create(null);
      map = new Map();
      existed = false;
    }
  } catch (e) {
    release();
    throw e;
  }

  function lookup(type, norm) {
    if (!KNOWN_TYPES.has(type)) refuse('placeholder state file is corrupt or invalid');
    const digest = createHmac('sha256', secretBuf).update(`${type}\u0000${norm}`, 'utf8').digest('hex');
    if (!map.has(digest)) {
      const cur = next[type] || 0;
      if (cur >= MAX_COUNTER) refuse('placeholder state counter limit reached');
      next[type] = cur + 1;
      map.set(digest, `[${type}_${next[type]}]`);
    }
    return map.get(digest);
  }

  function stage() {
    const payload = JSON.stringify({
      version: 1,
      secret,
      next: Object.fromEntries(Object.entries(next)),
      map: Object.fromEntries(map.entries()),
    }, null, 2) + '\n';
    const buf = Buffer.from(payload, 'utf8');
    if (buf.length > maxStateBytes) refuse('placeholder state file exceeds size limit');
    const candidate = join(realParent, `.${base}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
    let fd;
    try {
      fd = openSync(candidate, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      tmpPath = candidate;
      fchmodSync(fd, 0o600);
      writeAllSync(fd, buf);
      fsyncSync(fd);
    } catch {
      refuse('cannot write the placeholder state file');
    } finally {
      if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
    }
  }

  function commit() {
    if (!tmpPath) stage();
    if (!existed) {
      try {
        linkSync(tmpPath, targetPath);
      } catch (e) {
        if (e && e.code === 'EEXIST') refuse('placeholder state file appeared during the run');
        refuse('cannot write the placeholder state file');
      }
      try { unlinkSync(tmpPath); } catch { /* ignore */ }
      tmpPath = null;
      return;
    }
    const cur = lstatSync(targetPath, { throwIfNoEntry: false });
    if (!cur || cur.isSymbolicLink() || cur.dev !== origDev || cur.ino !== origIno || cur.nlink > 1) {
      refuse('placeholder state file changed during the run');
    }
    try {
      renameSync(tmpPath, targetPath);
      tmpPath = null;
    } catch {
      refuse('cannot write the placeholder state file');
    }
  }

  return { targetPath, lockPath, lookup, stage, commit, release };
}
