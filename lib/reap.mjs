// reap: find agent worktrees and scratch output that can go once their PR is
// merged (PANT-3800, vulcan#55). /pantheon on dragon reached 98% on
// 2026-12-17 with ~8G of merged worktrees and ~12G of stale scratch.
//
// This first version is REPORT-ONLY. It reads git, gh, df/du and the process
// and systemd tables, and prints a plan: what it would remove, the bytes that
// would free, and what it keeps and why. It deletes nothing. An operator reads
// the plan; removal comes in a later change once the plan has been checked
// against real disks.
//
// A worktree is a removal candidate only when all of these hold:
//   - it is on a branch with an upstream configured;
//   - the branch's PR is MERGED, or CLOSED longer ago than the grace period;
//   - local HEAD equals the PR's headRefOid or is an ancestor of it, so
//     nothing is unpushed (this is what lets squash-merged PRs go);
//   - `git status` shows no tracked changes;
//   - no process has its cwd inside it and no systemd unit references it.
// Anything else is kept, with the reason.
import fs from 'node:fs';
import path from 'node:path';
import { run as defaultRun } from './exec.mjs';

export const DEFAULTS = {
  // Days a CLOSED (unmerged) PR's worktree is kept before it is a candidate.
  graceDays: 7,
  // Days a scratch task dir must be untouched before it is a candidate.
  scratchDays: 7,
  // Days a cache under scratch must be untouched before it is a candidate.
  cacheDays: 7,
  // /pantheon usage at or above this percentage raises an alert.
  alertPercent: 85
};

/** Directory names (and tarball suffixes) under scratch treated as caches. */
const CACHE_NAMES = new Set([
  'go-build',
  'go-cache',
  'gocache',
  'npm-cache',
  '.npm',
  'pip-cache',
  'yarn-cache',
  'pnpm-store'
]);
const CACHE_SUFFIXES = ['.tar', '.tar.gz', '.tgz', '.tar.zst'];

const DAY_MS = 24 * 60 * 60 * 1000;
const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 300);

const realPath = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** owner/repo from a GitHub remote URL (https or ssh), or null. */
export function slugFromRemote(url) {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec((url || '').trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** Parse `git worktree list --porcelain` into [{ path, head, branch, prunable }]. */
export function parseWorktreeList(text) {
  const out = [];
  let cur = null;
  for (const line of (text || '').split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice(9), head: null, branch: null, prunable: false, bare: false };
      out.push(cur);
    } else if (!cur) {
      continue;
    } else if (line.startsWith('HEAD ')) {
      cur.head = line.slice(5);
    } else if (line.startsWith('branch ')) {
      cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    } else if (line.startsWith('prunable')) {
      cur.prunable = true;
    } else if (line === 'bare') {
      cur.bare = true;
    }
  }
  return out;
}

/** True when `p` is `dir` or inside it. */
export function isWithin(p, dir) {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Every process's cwd. Linux reads /proc/<pid>/cwd; elsewhere `lsof -d cwd`.
 * Returns { cwds, unreadable, method }. `unreadable` counts processes whose cwd
 * could not be read (another user's, without root), so the report can say the
 * check was partial.
 */
export function probeProcessCwds({ run = defaultRun, procRoot = '/proc' } = {}) {
  if (fs.existsSync(path.join(procRoot, 'self', 'cwd'))) {
    const cwds = [];
    let unreadable = 0;
    for (const pid of fs.readdirSync(procRoot)) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        cwds.push(fs.readlinkSync(path.join(procRoot, pid, 'cwd')));
      } catch (e) {
        if (e.code !== 'ENOENT') unreadable++;
      }
    }
    return { cwds, unreadable, method: 'proc' };
  }
  const r = run('lsof', ['-a', '-d', 'cwd', '-Fn']);
  if (r.code !== 0 && !r.stdout) return { cwds: [], unreadable: 0, method: 'unavailable' };
  const cwds = r.stdout
    .split('\n')
    .filter((l) => l.startsWith('n/'))
    .map((l) => l.slice(1));
  return { cwds, unreadable: 0, method: 'lsof' };
}

/**
 * The text of every systemd service unit (system and user, transient ones
 * included): Id, WorkingDirectory, ExecStart, Environment. Returns
 * { units: [{ id, text }], method }. Without systemctl, method is
 * 'unavailable' and units is empty.
 */
export function probeSystemdUnits({ run = defaultRun } = {}) {
  const units = [];
  let reachable = false;
  for (const scope of [[], ['--user']]) {
    const list = run('systemctl', [
      ...scope,
      'list-units',
      '--all',
      '--type=service',
      '--plain',
      '--no-legend',
      '--no-pager'
    ]);
    if (list.code !== 0) continue;
    reachable = true;
    const ids = list.stdout
      .split('\n')
      .map((l) => l.trim().split(/\s+/)[0])
      .filter((id) => id && id.endsWith('.service'));
    if (!ids.length) continue;
    const show = run('systemctl', [
      ...scope,
      'show',
      ...ids,
      '-p',
      'Id',
      '-p',
      'WorkingDirectory',
      '-p',
      'ExecStart',
      '-p',
      'Environment',
      '--no-pager'
    ]);
    if (show.code !== 0) continue;
    for (const block of show.stdout.split(/\n\s*\n/)) {
      const id = /^Id=(.*)$/m.exec(block)?.[1];
      if (id) units.push({ id: scope.length ? `user:${id}` : id, text: block });
    }
  }
  return { units, method: reachable ? 'systemctl' : 'unavailable' };
}

/** Units whose text mentions `dir` as a path (dir itself or below it). */
export function unitsReferencing(units, dir) {
  const re = new RegExp(`${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[/\\s;"'=:])`, 'm');
  return units.filter((u) => re.test(u.text)).map((u) => u.id);
}

/** Disk usage of the filesystem holding `p`: { percent, availKb } or null. */
export function probeDisk(run, p) {
  const r = run('df', ['-Pk', p]);
  if (r.code !== 0) return null;
  const line = r.stdout.trim().split('\n')[1];
  if (!line) return null;
  const cols = line.trim().split(/\s+/);
  return {
    filesystem: cols[0],
    availKb: Number(cols[3]),
    percent: Number(cols[4].replace('%', ''))
  };
}

/** Bytes used under `p` (du -sk), or null. */
export function probeBytes(run, p) {
  const r = run('du', ['-sk', p]);
  if (r.code !== 0 && !r.stdout) return null;
  const kb = Number(r.stdout.trim().split(/\s+/)[0]);
  return Number.isFinite(kb) ? kb * 1024 : null;
}

/**
 * The newest mtime under `dir` (not following symlinks). Stops early, and
 * returns that mtime, as soon as it finds one newer than `stopAfterMs`.
 */
export function newestMtime(dir, stopAfterMs = Infinity) {
  let newest = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let st;
    try {
      st = fs.lstatSync(d);
    } catch {
      continue;
    }
    if (st.mtimeMs > newest) newest = st.mtimeMs;
    if (newest > stopAfterMs) return newest;
    if (!st.isDirectory()) continue;
    let names;
    try {
      names = fs.readdirSync(d);
    } catch {
      continue;
    }
    for (const n of names) stack.push(path.join(d, n));
  }
  return newest;
}

/**
 * The PRs for `branch` in `slug`, cached per run. Returns { prs } or
 * { error }. Each PR: { number, state, headRefOid, mergedAt, closedAt, url }.
 */
function makePrLookup(run) {
  const cache = new Map();
  return (slug, branch) => {
    const key = `${slug}#${branch}`;
    if (cache.has(key)) return cache.get(key);
    const r = run('gh', [
      'pr',
      'list',
      '--repo',
      slug,
      '--head',
      branch,
      '--state',
      'all',
      '--json',
      'number,state,headRefOid,mergedAt,closedAt,url'
    ]);
    let res;
    if (r.code !== 0) res = { error: errText(r) || 'gh pr list failed' };
    else {
      try {
        res = { prs: JSON.parse(r.stdout || '[]') };
      } catch {
        res = { error: 'gh pr list returned non-JSON output' };
      }
    }
    cache.set(key, res);
    return res;
  };
}

/**
 * Pick the PR that decides a branch: an OPEN one keeps it; otherwise the
 * MERGED one; otherwise the most recently closed one.
 */
export function decidingPr(prs) {
  const open = prs.find((p) => p.state === 'OPEN');
  if (open) return open;
  const merged = prs.find((p) => p.state === 'MERGED');
  if (merged) return merged;
  return [...prs].sort((a, b) => String(b.closedAt).localeCompare(String(a.closedAt)))[0] || null;
}

/**
 * Check one git checkout (worktree or scratch clone) against its PR. Returns
 * { keep, reason, detail, branch, slug, pr }: keep=false means its PR is done
 * and nothing in it is lost by removing it. `reason` is a short code:
 * no-branch, no-upstream, tracked-changes, no-remote, pr-lookup-failed, no-pr,
 * pr-open, closed-in-grace, pr-head-not-local, unpushed, merged, closed.
 */
export function checkCheckout(dir, { run, prLookup, now, graceDays, branch: knownBranch }) {
  const git = (...args) => run('git', ['-C', dir, ...args]);
  let branch = knownBranch;
  if (branch === undefined) {
    const b = git('symbolic-ref', '--quiet', '--short', 'HEAD');
    branch = b.code === 0 ? b.stdout.trim() : null;
  }
  const base = { branch, slug: null, pr: null };
  if (!branch) return { ...base, keep: true, reason: 'no-branch', detail: 'detached HEAD' };

  const up = git('for-each-ref', '--format=%(upstream:short)', `refs/heads/${branch}`);
  const upstream = up.code === 0 ? up.stdout.trim() : '';
  if (!upstream) {
    return { ...base, keep: true, reason: 'no-upstream', detail: `${branch} has no upstream` };
  }

  const st = git('status', '--porcelain', '--untracked-files=no');
  if (st.code !== 0) {
    return {
      ...base,
      keep: true,
      reason: 'tracked-changes',
      detail: `git status failed: ${errText(st)}`
    };
  }
  if (st.stdout.trim()) {
    const n = st.stdout.trim().split('\n').length;
    return {
      ...base,
      keep: true,
      reason: 'tracked-changes',
      detail: `${n} changed tracked file(s)`
    };
  }

  const remoteName = upstream.split('/')[0];
  const url = git('remote', 'get-url', remoteName);
  const slug = url.code === 0 ? slugFromRemote(url.stdout) : null;
  if (!slug) {
    return {
      ...base,
      keep: true,
      reason: 'no-remote',
      detail: `remote ${remoteName} is not a GitHub repo`
    };
  }
  const withSlug = { ...base, slug };

  const found = prLookup(slug, branch);
  if (found.error)
    return { ...withSlug, keep: true, reason: 'pr-lookup-failed', detail: found.error };
  const pr = decidingPr(found.prs);
  if (!pr) return { ...withSlug, keep: true, reason: 'no-pr', detail: `no PR for ${branch}` };
  const withPr = { ...withSlug, pr };
  if (pr.state === 'OPEN') return { ...withPr, keep: true, reason: 'pr-open', detail: pr.url };
  if (pr.state === 'CLOSED') {
    const closedMs = Date.parse(pr.closedAt);
    if (!(now - closedMs >= graceDays * DAY_MS)) {
      return { ...withPr, keep: true, reason: 'closed-in-grace', detail: `closed ${pr.closedAt}` };
    }
  }

  // Nothing unpushed: HEAD is the PR head or an ancestor of it.
  const head = git('rev-parse', 'HEAD').stdout.trim();
  if (head !== pr.headRefOid) {
    if (git('cat-file', '-e', `${pr.headRefOid}^{commit}`).code !== 0) {
      return {
        ...withPr,
        keep: true,
        reason: 'pr-head-not-local',
        detail: `PR head ${pr.headRefOid.slice(0, 12)} is not fetched; cannot prove HEAD is pushed`
      };
    }
    if (git('merge-base', '--is-ancestor', head, pr.headRefOid).code !== 0) {
      return {
        ...withPr,
        keep: true,
        reason: 'unpushed',
        detail: `HEAD ${head.slice(0, 12)} is not in PR #${pr.number}'s head`
      };
    }
  }
  return {
    ...withPr,
    keep: false,
    reason: pr.state === 'MERGED' ? 'merged' : 'closed',
    detail: pr.url
  };
}

/** Repos directly under codeRoot (a `.git` directory, not a worktree's file). */
function listRepos(codeRoot) {
  let names;
  try {
    names = fs.readdirSync(codeRoot);
  } catch {
    return [];
  }
  return names
    .map((n) => path.join(codeRoot, n))
    .filter((p) => {
      try {
        return fs.statSync(path.join(p, '.git')).isDirectory();
      } catch {
        return false;
      }
    })
    .sort();
}

/** Git checkouts under `dir`, at most `depth` levels down (node_modules skipped). */
function findGitDirs(dir, depth = 3) {
  const found = [];
  const walk = (d, left) => {
    if (fs.existsSync(path.join(d, '.git'))) {
      found.push(d);
      return;
    }
    if (left === 0) return;
    let ents;
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (e.isDirectory() && e.name !== 'node_modules') walk(path.join(d, e.name), left - 1);
    }
  };
  walk(dir, depth);
  return found;
}

const isCacheName = (name) => CACHE_NAMES.has(name) || CACHE_SUFFIXES.some((s) => name.endsWith(s));

const listDir = (d) => {
  try {
    return fs.readdirSync(d, { withFileTypes: true });
  } catch {
    return [];
  }
};

/**
 * Build the reap plan. Reads only. Returns
 * { generatedAt, codeRoot, scratchRoot, disk, alert, probes, worktrees,
 *   scratch, totals }. Each item has action 'remove' or 'keep', a reason, and
 * for 'remove' the commands a later apply step would run.
 *
 * opts: codeRoot, scratchRoot (scratch is skipped without it), graceDays,
 * scratchDays, cacheDays, alertPercent, now (ms), run, and the probes
 * processCwds / systemdUnits (injected by tests).
 */
export function planReap(opts = {}) {
  const run = opts.run || defaultRun;
  const now = opts.now ?? Date.now();
  const graceDays = opts.graceDays ?? DEFAULTS.graceDays;
  const scratchDays = opts.scratchDays ?? DEFAULTS.scratchDays;
  const cacheDays = opts.cacheDays ?? DEFAULTS.cacheDays;
  const alertPercent = opts.alertPercent ?? DEFAULTS.alertPercent;
  // Real paths: git and /proc report them, and the in-use check compares paths.
  const codeRoot = realPath(opts.codeRoot);
  const scratchRoot = opts.scratchRoot ? realPath(opts.scratchRoot) : null;
  const prLookup = makePrLookup(run);

  const proc = opts.processCwds || probeProcessCwds({ run });
  const sysd = opts.systemdUnits || probeSystemdUnits({ run });
  const inUse = (dir) => {
    const reasons = [];
    const pids = proc.cwds.filter((c) => isWithin(c, dir));
    if (pids.length) reasons.push(`${pids.length} process(es) have their cwd here`);
    const units = unitsReferencing(sysd.units, dir);
    if (units.length) reasons.push(`referenced by ${units.join(', ')}`);
    return reasons;
  };

  const worktrees = [];
  for (const repo of listRepos(codeRoot)) {
    const list = run('git', ['-C', repo, 'worktree', 'list', '--porcelain']);
    if (list.code !== 0) continue;
    // The first entry is the main checkout; only linked worktrees are reaped.
    for (const wt of parseWorktreeList(list.stdout).slice(1)) {
      if (wt.bare) continue;
      const item = { kind: 'worktree', repo, path: wt.path, branch: wt.branch };
      if (wt.prunable) {
        worktrees.push({
          ...item,
          action: 'remove',
          reason: 'prunable',
          detail: 'directory is gone; only git metadata remains',
          bytes: 0,
          commands: [['git', '-C', repo, 'worktree', 'prune']]
        });
        continue;
      }
      const c = checkCheckout(wt.path, { run, prLookup, now, graceDays, branch: wt.branch });
      Object.assign(item, {
        slug: c.slug,
        pr: c.pr ? { number: c.pr.number, state: c.pr.state, url: c.pr.url } : null
      });
      const busy = c.keep ? [] : inUse(wt.path);
      if (c.keep || busy.length) {
        worktrees.push({
          ...item,
          action: 'keep',
          reason: c.keep ? c.reason : 'in-use',
          detail: c.keep ? c.detail : busy.join('; '),
          bytes: probeBytes(run, wt.path)
        });
        continue;
      }
      worktrees.push({
        ...item,
        action: 'remove',
        reason: c.reason,
        detail: c.detail,
        bytes: probeBytes(run, wt.path),
        commands: [
          ['git', '-C', repo, 'worktree', 'remove', wt.path],
          ['git', '-C', repo, 'branch', '-D', wt.branch],
          ['git', '-C', repo, 'worktree', 'prune']
        ]
      });
    }
  }

  const scratch = scratchRoot
    ? planScratch(scratchRoot, { run, now, prLookup, graceDays, scratchDays, cacheDays, inUse })
    : [];

  const items = [...worktrees, ...scratch];
  const sum = (xs) => xs.reduce((n, x) => n + (x.bytes || 0), 0);
  const removing = items.filter((i) => i.action === 'remove');
  const keeping = items.filter((i) => i.action === 'keep');
  const disk = probeDisk(run, codeRoot);

  return {
    generatedAt: new Date(now).toISOString(),
    mode: 'report-only',
    codeRoot,
    scratchRoot,
    settings: { graceDays, scratchDays, cacheDays, alertPercent },
    disk,
    alert:
      disk && disk.percent >= alertPercent
        ? `${disk.filesystem} is at ${disk.percent}% (alert at ${alertPercent}%)`
        : null,
    probes: {
      processCwds: proc.method,
      unreadableProcesses: proc.unreadable,
      systemdUnits: sysd.method
    },
    worktrees,
    scratch,
    totals: {
      remove: removing.length,
      keep: keeping.length,
      bytesFreed: sum(removing),
      bytesKept: sum(keeping)
    }
  };
}

/**
 * Scratch items under `<scratchRoot>/<project>/<task>/`. A cache (go-build,
 * npm-cache, an image tarball, ...) at the top or project level is removable
 * once untouched for cacheDays. A task dir is removable once untouched for
 * scratchDays when it holds at least one git checkout whose PR is done and
 * every checkout in it is safe to drop; a task dir with no checkout has no
 * linked PR and is kept.
 */
function planScratch(
  scratchRoot,
  { run, now, prLookup, graceDays, scratchDays, cacheDays, inUse }
) {
  const items = [];
  const cacheItem = (p) => {
    const cutoff = now - cacheDays * DAY_MS;
    const newest = newestMtime(p, cutoff);
    const busy = inUse(p);
    const base = {
      kind: 'cache',
      path: p,
      lastModified: new Date(newest).toISOString(),
      bytes: probeBytes(run, p)
    };
    if (newest > cutoff)
      return {
        ...base,
        action: 'keep',
        reason: 'recent',
        detail: `modified within ${cacheDays} days`
      };
    if (busy.length) return { ...base, action: 'keep', reason: 'in-use', detail: busy.join('; ') };
    return {
      ...base,
      action: 'remove',
      reason: 'stale-cache',
      detail: `untouched for ${cacheDays}+ days`,
      commands: [['rm', '-rf', p]]
    };
  };

  for (const top of listDir(scratchRoot)) {
    const topPath = path.join(scratchRoot, top.name);
    if (isCacheName(top.name)) {
      items.push(cacheItem(topPath));
      continue;
    }
    if (!top.isDirectory()) continue;
    for (const task of listDir(topPath)) {
      const taskPath = path.join(topPath, task.name);
      if (isCacheName(task.name)) {
        items.push(cacheItem(taskPath));
        continue;
      }
      if (!task.isDirectory()) continue;
      items.push(scratchTask(taskPath, { run, now, prLookup, graceDays, scratchDays, inUse }));
    }
  }
  return items;
}

function scratchTask(taskPath, { run, now, prLookup, graceDays, scratchDays, inUse }) {
  const cutoff = now - scratchDays * DAY_MS;
  const newest = newestMtime(taskPath, cutoff);
  const base = {
    kind: 'scratch-task',
    path: taskPath,
    lastModified: new Date(newest).toISOString(),
    bytes: probeBytes(run, taskPath)
  };
  if (newest > cutoff)
    return {
      ...base,
      action: 'keep',
      reason: 'recent',
      detail: `modified within ${scratchDays} days`
    };

  const repos = findGitDirs(taskPath);
  if (!repos.length)
    return {
      ...base,
      action: 'keep',
      reason: 'no-linked-pr',
      detail: 'no git checkout to link a PR'
    };
  const checks = repos.map((r) => ({
    dir: r,
    ...checkCheckout(r, { run, prLookup, now, graceDays })
  }));
  const blocking = checks.find((c) => c.keep);
  if (blocking) {
    return {
      ...base,
      action: 'keep',
      reason: blocking.reason,
      detail: `${path.relative(taskPath, blocking.dir) || '.'}: ${blocking.detail}`
    };
  }
  const busy = inUse(taskPath);
  if (busy.length) return { ...base, action: 'keep', reason: 'in-use', detail: busy.join('; ') };
  return {
    ...base,
    action: 'remove',
    reason: 'merged',
    detail: checks.map((c) => c.pr.url).join(', '),
    commands: [['rm', '-rf', taskPath]]
  };
}

/** Human-readable byte count. */
export function formatBytes(n) {
  if (n === null || n === undefined) return '?';
  const units = ['B', 'K', 'M', 'G', 'T'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v.toFixed(1)}${units[i]}`;
}

const shellQuote = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

/** The plan as text: alert, totals, then each removal (with its commands) and each kept item. */
export function formatReapReport(plan) {
  const lines = [];
  lines.push(`vulcan reap (report-only, nothing removed) — ${plan.generatedAt}`);
  lines.push(`code root: ${plan.codeRoot}`);
  lines.push(
    `scratch root: ${plan.scratchRoot || 'not scanned (pass --scratch-root or set VULCAN_SCRATCH_ROOT)'}`
  );
  if (plan.disk)
    lines.push(
      `disk: ${plan.disk.filesystem} ${plan.disk.percent}% used, ${formatBytes(plan.disk.availKb * 1024)} free`
    );
  if (plan.alert) lines.push(`ALERT: ${plan.alert}`);
  const p = plan.probes;
  if (p.processCwds === 'unavailable')
    lines.push(
      'warning: process cwd check unavailable; in-use worktrees may be listed for removal'
    );
  if (p.unreadableProcesses)
    lines.push(
      `warning: ${p.unreadableProcesses} process(es) unreadable (run as root for a full in-use check)`
    );
  if (p.systemdUnits === 'unavailable')
    lines.push('note: systemctl unavailable; systemd units not checked');
  lines.push('');
  lines.push(
    `would remove ${plan.totals.remove} item(s), freeing ${formatBytes(plan.totals.bytesFreed)}; keeping ${plan.totals.keep} (${formatBytes(plan.totals.bytesKept)})`
  );

  const all = [...plan.worktrees, ...plan.scratch];
  const remove = all.filter((i) => i.action === 'remove');
  const keep = all.filter((i) => i.action === 'keep');
  if (remove.length) {
    lines.push('', 'Would remove:');
    for (const i of remove) {
      lines.push(
        `  ${i.path}  [${i.kind}, ${i.reason}, ${formatBytes(i.bytes)}] ${i.detail || ''}`.trimEnd()
      );
      for (const c of i.commands) lines.push(`      $ ${c.map(shellQuote).join(' ')}`);
    }
  }
  if (keep.length) {
    lines.push('', 'Keeping:');
    for (const i of keep) {
      lines.push(
        `  ${i.path}  [${i.kind}, ${i.reason}, ${formatBytes(i.bytes)}] ${i.detail || ''}`.trimEnd()
      );
    }
  }
  return lines.join('\n');
}
