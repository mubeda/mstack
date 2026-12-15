// Read-only. Keep this file identical in the five skills listed by check-marketplace.
import { spawnSync } from 'node:child_process';

function fail(message) {
  throw new Error(message);
}

function origin() {
  const result = spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' });
  if (result.status !== 0) fail('No origin. Supply the intended repository URL.');
  return result.stdout.replace(/\r?\n$/, '');
}

// A custom hostname alone cannot distinguish GitLab from GitHub Enterprise.
// Keep SSH transport ports out of web URLs. Never display remote credentials.
function resolveTarget(remote) {
  const invalid = 'Unsupported repository URL. Confirm the forge and its full web project URL.';
  if (/[\s\\?#]/.test(remote)) fail(invalid);
  const url = /^(https?|ssh):\/\/(?:[^/@]+@)?([a-z0-9.-]+)(?::(\d+))?\/(.+)$/i.exec(remote);
  const scp = !remote.includes('://') && /^(?:[\w.-]+@)?([a-z0-9.-]+):(.+)$/i.exec(remote);
  if (!url && !scp) fail(invalid);
  const hostname = (url ? url[2] : scp[1]).toLowerCase();
  if (!hostname.split('.').every(s => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s))) fail(invalid);
  const port = url?.[3];
  if (port && (Number(port) < 1 || Number(port) > 65535)) fail(invalid);
  const host = port && url[1].toLowerCase() !== 'ssh' ? hostname + ':' + port : hostname;
  const path = (url ? url[4] : scp[2]).replace(/\/$/, '').replace(/\.git$/, '');
  const parts = path.split('/');
  if (parts.includes('-')) fail('Use the project URL without the /-/ suffix.');
  if (parts.length < 2 || parts.some(s => !/^[\w.-]+$/.test(s) || s === '.' || s === '..')) fail(invalid);
  const forge = hostname === 'gitlab.com' ? 'gitlab' : hostname === 'github.com' ? 'github' : 'unknown';
  return { forge, host, path, project: encodeURIComponent(path) };
}

function gitlab({ host, project, forge }, action, value) {
  if (['check', 'issues', 'labels'].includes(action)) {
    if (value !== undefined) fail('Unexpected argument for GitLab read.');
  } else if (action === 'search') {
    if (!value?.trim()) fail('Supply search terms.');
  } else if (!['issue', 'mr', 'review', 'diff'].includes(action) ||
             !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    fail('Expected a GitLab read operation and a positive issue or merge request number.');
  }
  if (forge === 'github') fail('GitHub target. Refusing GitLab operations.');
  // glab api accepts only a hostname, even though auth status accepts a port.
  // Never strip the port unless the host profile targets that exact API address.
  const hostname = host.split(':')[0];
  if (host !== hostname) {
    const config = spawnSync('glab', ['config', 'get', 'api_host', '--host', hostname], { encoding: 'utf8' });
    if (config.error?.code === 'ENOENT') fail('Install glab from https://gitlab.com/gitlab-org/cli before using GitLab.');
    if (config.status !== 0 || config.stdout.trim().toLowerCase() !== host) {
      fail('Confirm the GitLab port. Configure glab auth login --hostname ' + hostname + ' --api-host ' + host);
    }
  }
  const auth = spawnSync('glab', ['auth', 'status', '--hostname', hostname], { stdio: 'ignore' });
  if (auth.error?.code === 'ENOENT') fail('Install glab from https://gitlab.com/gitlab-org/cli before using GitLab.');
  if (auth.status !== 0) fail('Check the network and GitLab access. To sign in run glab auth login --hostname ' +
    hostname + (host === hostname ? '' : ' --api-host ' + host));
  const root = 'projects/' + project + '/';
  function get(route, pages = false) {
    const args = ['api', '--hostname', hostname];
    if (pages) args.push('--paginate', '--output', 'ndjson');
    const response = spawnSync('glab', [...args, root + route], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (response.status !== 0 && route.endsWith('/raw_diffs')) {
      const status = response.stderr?.match(/HTTP [45]\d{2}\b/)?.[0] ?? 'status unavailable';
      fail('GitLab ' + host + '/' + root + route + ' failed (' + status +
        '). Check raw_diffs support, access and diff limits. No diff reconstructed.');
    }
    if (response.status !== 0) fail('GitLab read failed on ' + host + '. Check access, glab version and response size.');
    return response.stdout;
  }
  const one = route => JSON.parse(get(route));
  function many(route) {
    const rows = get(route, true).split(/\r?\n/).filter(s => s.trim()).map(s => JSON.parse(s));
    if (rows.some(r => !r || typeof r !== 'object' || Array.isArray(r))) fail('Expected paginated GitLab records.');
    return rows;
  }
  function issue(id) {
    const row = one('issues/' + id);
    if (row.iid !== Number(id)) fail('Wrong GitLab issue returned.');
    return { ...row, comments: many('issues/' + id + '/notes?order_by=created_at&sort=asc') };
  }
  function opened(retry = true) {
    const ids = many('issues?scope=all&state=opened&order_by=created_at&sort=asc').map(row => row.iid);
    if (ids.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length)
      fail('Invalid or duplicate GitLab issue numbers. Repeat collection.');
    const count = one('issues_statistics?scope=all')?.statistics?.counts?.opened;
    if (!Number.isSafeInteger(count) || count < 0) fail('Missing GitLab open issue count.');
    if (count !== ids.length) {
      if (retry) return opened(false);
      fail('Incomplete GitLab ' + project + ' (scope=all, state=opened): listed ' + ids.length + ', expected ' + count);
    }
    return ids.sort((a, b) => a - b);
  }
  if (action === 'issues') {
    const ids = opened();
    const rows = ids.map(issue);
    if (JSON.stringify(ids) !== JSON.stringify(opened())) fail('Open GitLab issues changed. Repeat collection.');
    return rows;
  }
  if (action === 'check') return { host, hostname, project };
  if (action === 'labels') return many('labels');
  if (action === 'search') return many('issues?scope=all&state=all&search=' + encodeURIComponent(value));
  if (action === 'issue') return issue(value);
  const mr = 'merge_requests/' + value;
  function readMr() {
    const row = one(mr);
    if (row?.iid !== Number(value) || !row.sha || typeof row.sha !== 'string') fail('Incomplete or wrong GitLab MR.');
    return row;
  }
  if (action === 'mr') return readMr();
  if (action === 'review') {
    return many(mr + '/discussions').map(thread => ({
      ...thread, notes: thread.notes.filter(note => !note.system)
    })).filter(thread => thread.notes.length);
  }
  if (action === 'diff') {
    const before = readMr();
    if (before.diff_refs?.head_sha !== before.sha) fail('GitLab diff version is not current. Retry later.');
    const diff = get(mr + '/raw_diffs');
    const after = readMr();
    if (after.sha !== before.sha || after.diff_refs?.head_sha !== after.sha ||
        after.diff_refs.base_sha !== before.diff_refs.base_sha ||
        after.diff_refs.start_sha !== before.diff_refs.start_sha ||
        after.changes_count !== before.changes_count)
      fail('GitLab diff version changed. Repeat collection.');
    if (!diff.startsWith('diff --git ')) fail('No readable GitLab diff. Check the MR and server diff limits.');
    // GitLab can return a valid diff prefix when the server file limit is hit.
    // A pending or capped count (e.g. "1000+") cannot prove completeness.
    if (!/^[1-9]\d*$/.test(before.changes_count) ||
        (diff.match(/^diff --git /gm) ?? []).length !== Number(before.changes_count)) {
      fail('Incomplete GitLab diff or unavailable file count. Check the MR and server diff limits.');
    }
    return diff;
  }
  fail('Unknown GitLab read operation.');
}

try {
  const args = process.argv.slice(2);
  const remote = args[0] === '--repo' ? args.splice(0, 2)[1] : origin();
  if (!remote || (args[0] === 'detect' ? args.length !== 1 : args[0] !== 'gitlab' || args.length > 3))
    fail('Expected [--repo URL] detect or gitlab ACTION [ARG].');
  const target = resolveTarget(remote);
  const result = args[0] === 'detect' ? target : gitlab(target, args[1], args[2]);
  process.stdout.write(typeof result === 'string' ? result : JSON.stringify(result) + '\n');
} catch (err) {
  console.error(err instanceof SyntaxError ? 'Invalid JSON from GitLab.' : err.message);
  process.exitCode = 1;
}
