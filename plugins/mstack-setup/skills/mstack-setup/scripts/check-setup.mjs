#!/usr/bin/env node
// Report what the mstack skills need on this machine, for one host. Reads the environment and the disk; writes nothing.
//   node check-setup.mjs --host <claude|codex|antigravity> [--platform <linux|darwin|win32>] [--needs <ids and groups>] [--vendors not-checked] [--json]
// Each line: <state>  <tier>  <id>  <detail>, state ok | MISSING | LOGIN | SKIP | WARN | not checked.
// WARN is a row the host cannot offer at all (ui-ux-pro-max in Antigravity): it never fails a run without --needs.
// Vendor rows: <vendor>-cli and <vendor>-login for each of claude and codex that is not the host's own (Antigravity has all
// four). A channel is ready when both of its rows are ok. No row checks Antigravity sign-in; claude and codex carry an
// optional agy-cli row (a reviewer in mstack-code-review). All vendor rows are optional:
// mstack works with one client installed, so without --needs they never block and never fail a run.
// --vendors not-checked is for a run that cannot see the clients (inside Antigravity's sandbox, after the run outside it was
// refused): no client is looked for or started, and the vendor rows read `not checked`, which is not ok for a caller that needs them.
// Each host carries mstack-build as an optional row (and reports any installed removed workflow as replaced by mstack-build); only Claude Code carries codex-plugin.
// --needs is for one calling skill: a comma-separated list of row IDs and of the groups `reviewer` and `codegraph`.
// Only those rows and `node` then block, whatever their tier. The group `reviewer` is the host's vendor rows, and one ready
// channel meets it: the first ready channel's rows block and the other vendor rows do not. With none ready, none of them
// blocks: mstack works with one client, and the caller then reviews with its fallback. A vendor row named by its ID blocks.
// Without --needs, every mandatory row blocks and no other row does, on every host.
// Exit 0 when no blocking item is MISSING or LOGIN (with --needs: when every blocking item is ok), 1 otherwise,
// 2 on a usage error, which includes a name in --needs that is no row and no group, and a --needs with no name in it.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { delimiter as hostDelimiter, join } from 'node:path';

const args = process.argv.slice(2);
let host = '', platform = process.platform, json = false, needs = null, vendors = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--host') host = args[++i] ?? '';
  else if (a.startsWith('--host=')) host = a.slice(7);
  else if (a === '--platform') platform = args[++i] ?? '';
  else if (a.startsWith('--platform=')) platform = a.slice(11);
  else if (a === '--needs') needs = args[++i] ?? '';
  else if (a.startsWith('--needs=')) needs = a.slice(8);
  else if (a === '--vendors') vendors = args[++i] ?? '';
  else if (a.startsWith('--vendors=')) vendors = a.slice(10);
  else if (a === '--json') json = true;
  else { console.error(`unknown option: ${a}`); process.exit(2); }
}
if (!['claude', 'codex', 'antigravity'].includes(host) || (vendors !== null && vendors !== 'not-checked')) {
  console.error('usage: check-setup.mjs --host <claude|codex|antigravity> [--platform <linux|darwin|win32>] [--needs <ids and groups>] [--vendors not-checked] [--json]');
  process.exit(2);
}
const supported = ['linux', 'darwin', 'win32'].includes(platform);
const win = platform === 'win32';
const env = process.env;
const home = (win ? env.USERPROFILE : env.HOME) || env.HOME || env.USERPROFILE || '';
if (!home) { console.error('neither HOME nor USERPROFILE is set, so the user folders cannot be found'); process.exit(2); }
const claudeDir = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
const codexDir = env.CODEX_HOME || join(home, '.codex');
// Antigravity keeps skills, plugins and mcp_config.json in ~/.gemini/config. Its skills folder is also the global folder of the
// skills CLI's `antigravity` agent (skills@1.9.0), for which ~/.agents/skills is a workspace folder and no global one.
const agyDir = join(home, '.gemini', 'config');
const hostDir = host === 'claude' ? claudeDir : host === 'codex' ? codexDir : agyDir;

// Find an executable by scanning PATH, adding each PATHEXT extension on Windows.
function which(name) {
  // On the real platform use its own separator; a simulated win32 run on POSIX keeps ':' so tests can build PATH.
  const sep = win && process.platform === 'win32' ? ';' : hostDelimiter;
  const exts = win ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of (env.PATH || '').split(sep).filter(Boolean)) {
    for (const ext of exts) {
      for (const cand of win ? [name + ext, name + ext.toLowerCase()] : [name]) {
        const p = join(dir, cand);
        // On POSIX a file that may not be executed is no program: go on to the next folder. Windows decides by PATHEXT.
        try { if (statSync(p).isFile()) { if (!win) accessSync(p, constants.X_OK); return p; } } catch { /* not here, or not executable */ }
      }
    }
  }
  return null;
}

// Every SKILL.md path under a folder, at most `depth` levels down.
function findFiles(root, match, depth = 7) {
  const out = [];
  const walk = (d, n) => {
    let names; try { names = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const p = join(d, e.name);
      if (e.isDirectory() && n > 0) walk(p, n - 1);
      else if (e.isFile() && match(p)) out.push(p);
    }
  };
  walk(root, depth);
  return out;
}

const skillRoots = host === 'antigravity' ? [join(agyDir, 'skills')] : [join(hostDir, 'skills'), join(home, '.agents', 'skills')];
// Antigravity's `agy plugin install` writes the plugin folder itself and no install record, so every plugin folder counts.
const cache = host === 'antigravity' ? join(agyDir, 'plugins') : join(hostDir, 'plugins', 'cache');
const norm = (p) => p.split('\\').join('/');
const cacheSkills = findFiles(cache, (p) => p.endsWith('SKILL.md')).map(norm);

const projectSkillRoots = host === 'antigravity'
  ? [join(process.cwd(), '.agents', 'skills')]
  : host === 'claude'
    ? [join(process.cwd(), '.claude', 'skills'), join(process.cwd(), '.agents', 'skills')]
    : [join(process.cwd(), '.codex', 'skills'), join(process.cwd(), '.agents', 'skills')];
const skillsCliAgent = host === 'claude' ? 'claude-code' : host;

function isSkillFile(p) {
  if (host !== 'antigravity') return existsSync(p);
  try { return statSync(p).isFile(); } catch { return false; }
}

// Report every install location of `name` on this host:
// - recorded plugin of this host (Claude installed_plugins.json, Codex enabled config.toml, Antigravity ~/.gemini/config/plugins/<pl>)
// - skills-CLI install in user's skill folder
// - skills-CLI install in project's skill folder
function skillInstalls(name) {
  const installs = [];
  if (host === 'claude') {
    try {
      const plugins = JSON.parse(readFileSync(join(claudeDir, 'plugins', 'installed_plugins.json'), 'utf8')).plugins ?? {};
      for (const [key, entries] of Object.entries(plugins)) {
        const [pl, market] = key.split('@');
        if (!pl || !market) continue;
        const hasInCache = cacheSkills.some((p) => p.endsWith(`/${market}/${pl}/skills/${name}/SKILL.md`) || (p.includes(`/${market}/${pl}/`) && p.endsWith(`/skills/${name}/SKILL.md`)));
        if (pl === name || hasInCache) {
          const list = Array.isArray(entries) && entries.length ? entries : [{ scope: 'user' }];
          const seen = new Set();
          for (const e of list) {
            const scope = (e && typeof e.scope === 'string' && e.scope) || 'user';
            const projectPath = e && typeof e.projectPath === 'string' && e.projectPath ? e.projectPath : null;
            const dedupeKey = `${scope}\0${projectPath ?? ''}`;
            if (seen.has(dedupeKey)) continue;
            seen.add(dedupeKey);
            const baseCmd = `claude plugin uninstall ${key} -s ${scope}`;
            const entry = {
              method: 'plugin',
              scope,
              command: projectPath ? `cd "${projectPath}" && ${baseCmd}` : baseCmd,
            };
            if (projectPath) entry.projectPath = projectPath;
            installs.push(entry);
          }
        }
      }
    } catch { /* no installed_plugins.json */ }
  } else if (host === 'codex') {
    try {
      const text = readFileSync(join(codexDir, 'config.toml'), 'utf8');
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].trim().match(/^\[plugins\."([^"]+)"\]$/);
        if (!m) continue;
        const key = m[1];
        const rest = lines.slice(i + 1);
        const end = rest.findIndex((l) => /^\s*\[/.test(l));
        const disabled = (end < 0 ? rest : rest.slice(0, end)).some((l) => /^\s*enabled\s*=\s*false/.test(l));
        if (disabled) continue;
        const [pl, market] = key.split('@');
        if (!pl || !market) continue;
        const hasInCache = cacheSkills.some((p) => p.includes(`/${market}/${pl}/`) && p.endsWith(`/skills/${name}/SKILL.md`));
        if (pl === name || hasInCache) {
          installs.push({
            method: 'plugin',
            scope: 'user',
            command: `codex plugin remove ${key}`,
          });
        }
      }
    } catch { /* no config.toml */ }
  } else {
    let plugins = [];
    try { plugins = readdirSync(cache); } catch { /* none */ }
    for (const pl of plugins) {
      if (isSkillFile(join(cache, pl, 'skills', name, 'SKILL.md'))) {
        installs.push({
          method: 'plugin',
          scope: 'user',
          command: `agy plugin uninstall ${pl}`,
        });
      }
    }
  }
  if (skillRoots.some((r) => isSkillFile(join(r, name, 'SKILL.md')))) {
    installs.push({
      method: 'skills-cli',
      scope: 'user',
      command: `npx skills remove ${name} -g -a ${skillsCliAgent} -y`,
    });
  }
  if (projectSkillRoots.some((r) => isSkillFile(join(r, name, 'SKILL.md')))) {
    installs.push({
      method: 'skills-cli',
      scope: 'project',
      command: `npx skills remove ${name} -a ${skillsCliAgent} -y`,
    });
  }
  return installs;
}

function hasSkill(name) {
  if (skillRoots.some((r) => isSkillFile(join(r, name, 'SKILL.md')))) return true;
  // Antigravity: only <plugins>/<plugin>/skills/<name>/SKILL.md, the layout `agy plugin install` is documented to write and
  // mstack-find-skills reads. statSync follows a linked plugin folder or SKILL.md; a dangling link or a folder fails it.
  if (host === 'antigravity') {
    let plugins; try { plugins = readdirSync(cache); } catch { return false; }
    return plugins.some((pl) => isSkillFile(join(cache, pl, 'skills', name, 'SKILL.md')));
  }
  // A cache folder alone proves nothing (leftover clones and old versions stay there): the host must record the plugin.
  return cacheSkills.some((p) => p.endsWith(`/skills/${name}/SKILL.md`) && recorded(p));
}
// True when the cache path sits under <cache>/<marketplace>/<plugin>/ and the host records "<plugin>@<marketplace>".
function recorded(path) {
  const [market, plugin] = path.slice(norm(cache).length).replace(/^\/+/, '').split('/');
  return Boolean(market && plugin) && pluginRecorded(`${plugin}@${market}`);
}
function pluginRecorded(key) {
  if (host === 'claude') {
    try { return Object.hasOwn(JSON.parse(readFileSync(join(claudeDir, 'plugins', 'installed_plugins.json'), 'utf8')).plugins ?? {}, key); } catch { return false; }
  }
  let text;
  try { text = readFileSync(join(codexDir, 'config.toml'), 'utf8'); } catch { return false; }
  // The plugin's table, up to the next table header; switched off when it says enabled = false.
  const at = text.split(/\r?\n/).findIndex((l) => l.trim() === `[plugins."${key}"]`);
  if (at < 0) return false;
  const rest = text.split(/\r?\n/).slice(at + 1);
  const end = rest.findIndex((l) => /^\s*\[/.test(l));
  return !(end < 0 ? rest : rest.slice(0, end)).some((l) => /^\s*enabled\s*=\s*false/.test(l));
}
// A plugin is installed when the host records it: Claude Code in plugins/installed_plugins.json, Codex in config.toml.
// That record is what the host's own plugin list reads; a cache folder alone is not taken as proof.
function pluginInstalled(name) {
  if (host === 'claude') {
    try { return Object.keys(JSON.parse(readFileSync(join(claudeDir, 'plugins', 'installed_plugins.json'), 'utf8')).plugins ?? {}).some((k) => k.startsWith(`${name}@`)); } catch { return false; }
  }
  try { return new RegExp(`^\\s*\\[plugins\\."${name}@`, 'm').test(readFileSync(join(codexDir, 'config.toml'), 'utf8')); } catch { return false; }
}
function codegraphConnected() {
  if (host === 'antigravity') {
    // The entry the installer writes is an object with a command (`codegraph install --print-config antigravity`, codegraph 1.6.3).
    // It writes ~/.gemini/config/mcp_config.json, or the older ~/.gemini/antigravity/mcp_config.json on a machine not yet moved over.
    for (const dir of ['config', 'antigravity']) {
      try {
        const e = JSON.parse(readFileSync(join(home, '.gemini', dir, 'mcp_config.json'), 'utf8')).mcpServers?.codegraph;
        if (e && typeof e === 'object' && !Array.isArray(e) && typeof e.command === 'string' && e.command) return `~/.gemini/${dir}/mcp_config.json`;
      } catch { /* missing, empty or unparsable: not connected through this file */ }
    }
    return false;
  }
  if (host === 'claude') {
    const cfg = env.CLAUDE_CONFIG_DIR ? join(claudeDir, '.claude.json') : join(home, '.claude.json');
    try { return Boolean(JSON.parse(readFileSync(cfg, 'utf8')).mcpServers?.codegraph); } catch { return false; }
  }
  try { return /^\s*\[mcp_servers\.codegraph\]/m.test(readFileSync(join(codexDir, 'config.toml'), 'utf8')); } catch { return false; }
}
// The sign-in of a client, by the same rule as mstack-vendors' status script, so the two never disagree on one machine.
// `said` reads an answer that came with exit 0: true signed in, false signed out, undefined when it says neither.
const SIGN_IN = {
  // codex prints its answer on stderr. Exit 0 with "not logged in" contradicts itself, so it confirms nothing.
  codex: { args: ['login', 'status'], said: (r) => { const t = `${r.stdout}${r.stderr}`.toLowerCase(); return t.includes('logged in') && !t.includes('not logged in') ? true : undefined; }, fix: 'run codex login' },
  claude: { args: ['auth', 'status'], said: (r) => { try { const v = JSON.parse(r.stdout).loggedIn; return typeof v === 'boolean' ? v : undefined; } catch { return undefined; } }, fix: 'run claude auth login' },
};
// true when signed in, false when the client says it is signed out (a non-zero exit, or claude's "loggedIn": false), and a
// sentence when nothing is known: the command could not start, gave no answer in time, was ended, or exited 0 with no readable answer.
function loggedIn(vendor, path) {
  const { args: cmdArgs, said } = SIGN_IN[vendor];
  // A .cmd shim on real Windows only starts through the shell.
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(path);
  const r = spawnSync(path, cmdArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000, killSignal: 'SIGKILL', shell });
  if (r.error) return r.error.code === 'ETIMEDOUT' ? 'the command gave no answer within 15 seconds' : `the command could not start (${r.error.code ?? r.error.message})`;
  if (r.signal) return `the command was ended by ${r.signal}`;
  if (r.status !== 0 || said(r) === false) return false;
  return said(r) ? true : `${vendor} ${cmdArgs.join(' ')} exited 0 with an answer that could not be read`;
}

const items = [];
const add = (id, tier, ok, detail, state) => items.push({ id, tier, state: state ?? (ok ? 'ok' : 'MISSING'), detail });

add('node', 'mandatory', which('node'), 'Node.js, runs the skills\' scripts');
add('git', 'mandatory', which('git'), 'Git');
const cg = which('codegraph');
add('codegraph-cli', 'mandatory', cg, 'codegraph command-line tool (code index)');
const connected = cg && codegraphConnected();
add('codegraph-connected', 'mandatory', connected, !cg ? 'needs codegraph-cli first' : typeof connected === 'string' ? `codegraph server in Antigravity settings file ${connected}`
  : `codegraph server in the ${{ claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }[host]} configuration`);
// ponytail counts only as the plugin, because its hooks come with the plugin and not with the skill folder.
// In Antigravity the skills are what loads, and its hooks do not run, so the skills alone are the row.
const ponytailPlugin = pluginInstalled('ponytail') && cacheSkills.some((p) => p.endsWith('/skills/ponytail/SKILL.md'));
if (host === 'antigravity') add('ponytail', 'mandatory', hasSkill('ponytail'), 'ponytail skills (its hooks do not run in Antigravity)');
else add('ponytail', 'mandatory', ponytailPlugin, ponytailPlugin || !hasSkill('ponytail')
  ? (host === 'codex' ? 'ponytail plugin (its hooks need a trust step in Codex)' : 'ponytail plugin')
  : 'ponytail skill found without the plugin, so its hooks are missing');
// The channels to the other vendors: each client and its sign-in. Whether a vendor can review a given piece of work is not
// decided here (mstack-vendors answers that from the leader and the writers).
const channels = ['claude', 'codex'].filter((v) => v !== host).map((v) => {
  const ids = [`${v}-cli`, `${v}-login`];
  if (vendors) { for (const id of ids) add(id, 'optional', false, 'the run outside the sandbox was not approved', 'not checked'); return ids; }
  const cli = which(v);
  add(ids[0], 'optional', cli, `${v} command-line tool: the channel to ${v}; mstack-vendors answers whether it can review a given piece of work`);
  if (!cli) add(ids[1], 'optional', false, `needs ${v} first`, 'SKIP');
  else {
    const ok = loggedIn(v, cli);
    const detail = ok === true ? `${v} signed in: the ${v} channel is ready` : ok === false ? `not signed in: ${SIGN_IN[v].fix}`
      : `sign-in could not be checked: ${ok}`;
    add(ids[1], 'optional', ok === true, detail, ok === true ? 'ok' : 'LOGIN');
  }
  return ids;
});
for (const s of ['mstack-find-skills', 'mstack-best-model-for', 'mstack-receive-review', 'mstack-research', 'mstack-setup', 'mstack-vendors']) add(s, 'mandatory', hasSkill(s), 'mstack skill');
const uiOk = hasSkill('ui-ux-pro-max');
add('ui-ux-pro-max', 'optional', uiOk, host === 'antigravity' && !uiOk ? 'UI design skill: not available in Antigravity' : 'UI design skill', host === 'antigravity' && !uiOk ? 'WARN' : undefined);
add('archify', 'optional', hasSkill('archify'), 'diagram skill (mstack-explain-me-better offers diagrams with it)');
add('glab', 'optional', which('glab'), 'GitLab issues and merge requests');
add('gh', 'optional', which('gh'), 'GitHub command-line tool');
add('python3', 'optional', which('python3') || (win && (which('python') || which('py'))), 'Python 3');
if (host === 'claude') add('codex-plugin', 'optional', pluginInstalled('codex'), 'OpenAI Codex plugin (Codex as the developer in mstack-build)');
if (host === 'claude' || host === 'codex') add('agy-cli', 'optional', which('agy'), 'Antigravity command-line tool (optional reviewer and developer client across mstack skills)');
for (const s of ['mstack-plan', 'mstack-build', 'mstack-write-specs', 'mstack-brainstorm', 'mstack-diagnose', 'mstack-backlog-triage', 'mstack-handoff', 'mstack-skill-creator', 'mstack-chief-of-staff', 'mstack-explain-me-better', 'mstack-product-plan', 'mstack-epic', 'mstack-evidence', 'mstack-decisions', 'mstack-auto', 'mstack-write-issue', 'mstack-anonymize', 'mstack-web-ui', 'mstack-resolve-merge-conflicts', 'mstack-sharpen-prompt', 'mstack-code-review', 'mstack-verify', 'mstack-benchmark', 'mstack-learn']) {
  add(s, 'optional', hasSkill(s), 'mstack skill');
}
const REPLACED_WORKFLOWS = [
  'mstack-claude-led-review', 'mstack-claude-led-dev',
  'mstack-codex-led-review', 'mstack-codex-led-dev',
  'mstack-antigravity-led-review', 'mstack-antigravity-led-dev',
];
const replaced = [];
for (const oldName of REPLACED_WORKFLOWS) {
  for (const inst of skillInstalls(oldName)) {
    replaced.push({
      id: oldName,
      message: `${oldName}: replaced by mstack-build`,
      method: inst.method,
      scope: inst.scope,
      ...(inst.projectPath ? { projectPath: inst.projectPath } : {}),
      command: inst.command,
    });
  }
}

// Which rows block: every mandatory one, or with --needs the rows the calling skill named, and node.
// A caller that names the group `reviewer` is blocked through its first ready channel, and by no vendor row when none is ready.
const isOk = (id) => items.find((i) => i.id === id).state === 'ok';
const GROUPS = { __proto__: null, reviewer: channels.find((c) => c.every(isOk)) ?? [], codegraph: ['codegraph-cli', 'codegraph-connected'] };
let needed = null;
if (needs !== null) {
  const names = needs.split(',').map((n) => n.trim()).filter(Boolean);
  const known = (n) => Boolean(GROUPS[n]) || items.some((i) => i.id === n);
  if (!names.length) { console.error('--needs holds no name: give row IDs or groups, separated by commas'); process.exit(2); }
  const unknown = names.filter((n) => !known(n));
  if (unknown.length) { console.error(`--needs names no row and no group of this host: ${unknown.join(', ')}`); process.exit(2); }
  needed = new Set(['node', ...names.flatMap((n) => GROUPS[n] ?? [n])]);
}
for (const i of items) i.blocking = needed ? needed.has(i.id) : i.tier === 'mandatory';
const failed = items.some((i) => i.blocking && (needed ? i.state !== 'ok' : i.state === 'MISSING' || i.state === 'LOGIN'));
if (json) console.log(JSON.stringify({ host, platform, supported, items, replaced }, null, 2));
else {
  if (!supported) console.log(`platform ${platform} is not covered: status only, no install commands`);
  for (const i of items) console.log(`${i.state.padEnd(8)} ${i.tier.padEnd(9)} ${i.id.padEnd(30)} ${i.detail}`);
  for (const r of replaced) console.log(`${r.message}  (${r.method}, ${r.scope}): ${r.command}`);
}
process.exit(failed ? 1 : 0);
