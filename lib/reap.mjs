// reap: find agent worktrees and scratch output that can go once their PR is
// merged (PANT-3800, vulcan#55). Left alone, merged worktrees and stale scratch
// fill the disk.
//
// planReap() only reads: git, gh, df/du and the process and systemd tables. It
// says what would go, the bytes that would free, and what is kept and why.
// applyReap() (PANT-4930) removes the planned worktrees and local branches,
// checking each one again just before it goes. Scratch stays report-only.
//
// A worktree is a removal candidate only when all of these hold:
//   - it is on a branch, and a pull request exists for it (found by its
//     upstream's name, or by its own name on `origin` when it has none);
//   - the branch's PR is MERGED, or CLOSED longer ago than the grace period;
//   - local HEAD equals the PR's headRefOid or is an ancestor of it, so
//     nothing is unpushed (this is what lets squash-merged PRs go);
//   - `git status` shows no tracked changes;
//   - no process has its cwd inside it and no systemd unit references it.
// Anything else is kept, with the reason.
import fs from 'node:fs';
import path from 'node:path';
import { run as defaultRun } from './exec.mjs';
import { listPulls, isLongLived, keepMatcher } from './reap-remote.mjs';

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

const BIG = { maxBuffer: 256 * 1024 * 1024 };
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
      cur = {
        path: line.slice(9),
        head: null,
        branch: null,
        prunable: false,
        locked: false,
        bare: false
      };
      out.push(cur);
    } else if (!cur) {
      continue;
    } else if (line.startsWith('HEAD ')) {
      cur.head = line.slice(5);
    } else if (line.startsWith('branch ')) {
      cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    } else if (line.startsWith('prunable')) {
      cur.prunable = true;
    } else if (line === 'locked' || line.startsWith('locked ')) {
      cur.locked = true;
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
  // lsof without root says nothing about other users' processes.
  return { cwds, unreadable: process.getuid?.() === 0 ? 0 : 1, method: 'lsof' };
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
  let partial = false;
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
    if (list.code !== 0) {
      partial = true;
      continue;
    }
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
    if (show.code !== 0) {
      partial = true;
      continue;
    }
    for (const block of show.stdout.split(/\n\s*\n/)) {
      const id = /^Id=(.*)$/m.exec(block)?.[1];
      if (id) units.push({ id: scope.length ? `user:${id}` : id, text: block });
    }
  }
  return {
    units,
    method: reachable ? 'systemctl' : 'unavailable',
    partial: partial && (reachable || fs.existsSync('/run/systemd/system'))
  };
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
  const whole = new Map();
  const lookup = (slug, branch) => {
    const key = `${slug}#${branch}`;
    if (cache.has(key)) return cache.get(key);
    if (whole.has(slug)) {
      const prs = whole.get(slug).filter((p) => p.head === branch);
      return {
        prs: prs.map((p) => ({
          number: p.number,
          state: p.merged ? 'MERGED' : p.state.toUpperCase(),
          headRefOid: p.sha,
          mergedAt: p.mergedAt,
          closedAt: p.closedAt,
          url: p.url
        }))
      };
    }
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
  /** Read every PR of `slug` once, for a repo with many branches. On failure lookups stay one by one. */
  lookup.prefetch = (slug) => {
    if (whole.has(slug)) return;
    try {
      whole.set(slug, listPulls(run, slug));
    } catch {
      // Nothing cached: each lookup asks GitHub itself and reports its own error.
    }
  };
  return lookup;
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

/** The GitHub repo and branch name a local branch stands for: { slug, head } or { reason, detail }. */
function remoteSide(git, branch) {
  const up = git(
    'for-each-ref',
    '--format=%(upstream:remotename) %(upstream:short)',
    `refs/heads/${branch}`
  );
  const [remote, short = ''] = up.code === 0 ? up.stdout.trim().split(' ') : [''];
  const remoteName = remote || 'origin';
  const url = git('remote', 'get-url', remoteName);
  const slug = url.code === 0 ? slugFromRemote(url.stdout) : null;
  if (!slug) {
    return { reason: 'no-remote', detail: `remote ${remoteName} is not a GitHub repo` };
  }
  // A branch cut from origin/dev may still track origin/dev: then its own name counts.
  const tracked = remote && remote !== '.' ? short.slice(remote.length + 1) : '';
  return { slug, head: tracked && !isLongLived(tracked) ? tracked : branch };
}

/** The remote main line that already holds every commit of `branch`: { sha, detail }, or null. */
function containedIn(git, branch) {
  const at = git('rev-parse', '--verify', `refs/heads/${branch}`);
  if (at.code !== 0) return null;
  const sha = at.stdout.trim();
  for (const line of ['HEAD', 'dev', 'development', 'develop', 'main', 'master']) {
    const ref = `refs/remotes/origin/${line}`;
    if (git('rev-parse', '--verify', '--quiet', ref).code !== 0) continue;
    if (git('merge-base', '--is-ancestor', sha, ref).code === 0) {
      return { sha, detail: `no PR; every commit is in origin/${line}` };
    }
  }
  return null;
}

/**
 * Check a local branch against its PR. Returns { keep, reason, detail, branch,
 * slug, pr, sha }: keep=false means its PR is done and every commit on it is in
 * that PR, or it has no PR and every commit on it is in the remote's main line
 * (`contained`). `reason` is a short code: long-lived, no-remote,
 * pr-lookup-failed, no-pr, pr-open, closed-in-grace, pr-head-not-local, unpushed, merged, closed.
 */
export function checkBranch(dir, branch, { run, prLookup, now, graceDays }) {
  const git = (...args) => run('git', ['-C', dir, ...args]);
  const base = { branch, slug: null, pr: null };
  if (isLongLived(branch)) {
    return { ...base, keep: true, reason: 'long-lived', detail: `${branch} is kept by name` };
  }
  const side = remoteSide(git, branch);
  if (!side.slug) return { ...base, keep: true, ...side };
  const withSlug = { ...base, slug: side.slug };

  const found = prLookup(side.slug, side.head);
  if (found.error)
    return { ...withSlug, keep: true, reason: 'pr-lookup-failed', detail: found.error };
  const pr = decidingPr(found.prs);
  if (!pr) {
    const at = containedIn(git, branch);
    if (at) return { ...withSlug, keep: false, reason: 'contained', ...at };
    return { ...withSlug, keep: true, reason: 'no-pr', detail: `no PR for ${side.head}` };
  }
  const withPr = { ...withSlug, pr };
  if (pr.state === 'OPEN') return { ...withPr, keep: true, reason: 'pr-open', detail: pr.url };
  if (pr.state === 'CLOSED') {
    const closedMs = Date.parse(pr.closedAt);
    if (!(now - closedMs >= graceDays * DAY_MS)) {
      return { ...withPr, keep: true, reason: 'closed-in-grace', detail: `closed ${pr.closedAt}` };
    }
  }

  // Nothing unpushed: the branch is the PR head or an ancestor of it.
  const at = git('rev-parse', '--verify', `refs/heads/${branch}`);
  const sha = at.stdout.trim();
  if (at.code !== 0 || !sha) {
    return { ...withPr, keep: true, reason: 'unpushed', detail: `cannot read ${branch}` };
  }
  if (sha !== pr.headRefOid) {
    if (git('cat-file', '-e', `${pr.headRefOid}^{commit}`).code !== 0) {
      return {
        ...withPr,
        keep: true,
        reason: 'pr-head-not-local',
        detail: `PR head ${pr.headRefOid.slice(0, 12)} is not fetched; cannot prove ${sha.slice(0, 12)} is pushed`
      };
    }
    if (git('merge-base', '--is-ancestor', sha, pr.headRefOid).code !== 0) {
      return {
        ...withPr,
        keep: true,
        reason: 'unpushed',
        detail: `HEAD ${sha.slice(0, 12)} is not in PR #${pr.number}'s head`
      };
    }
  }
  return {
    ...withPr,
    sha,
    // Not the PR's own branch or not its last commit: perhaps one just cut from it.
    young: side.head !== branch || sha !== pr.headRefOid,
    keep: false,
    reason: pr.state === 'MERGED' ? 'merged' : 'closed',
    detail: pr.url
  };
}

// Ignored directories that only a tool writes and the next install or run makes again. Names such as
// `build`, `dist`, `out`, `target` and `venv` are left out: people keep results in them.
const REBUILT_DIRS = new Set(
  (
    'node_modules .next .nuxt .turbo .svelte-kit .astro .parcel-cache __pycache__ ' +
    '.pytest_cache .mypy_cache .ruff_cache .tox .gradle .expo'
  ).split(' ')
);
const REBUILT_FILE_RE = /^(\.DS_Store|\.eslintcache|next-env\.d\.ts|.*\.tsbuildinfo|.*\.pyc)$/;

/** What removing the checkout at `dir` would lose that git has no copy of: { reason, detail }, or null. */
function losses(dir, run) {
  const git = (...args) =>
    run('git', ['-C', dir, '-c', 'status.showUntrackedFiles=all', ...args], BIG);
  const few = (xs) =>
    `${xs.slice(0, 3).join(', ')}${xs.length > 3 ? ` and ${xs.length - 3} more` : ''}`;
  const st = git('status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none');
  if (st.code !== 0) {
    return { reason: 'tracked-changes', detail: `git status failed: ${errText(st)}` };
  }
  const rows = st.stdout.split('\n').filter(Boolean);
  const tracked = rows.filter((l) => !l.startsWith('??'));
  if (tracked.length) {
    return { reason: 'tracked-changes', detail: `${tracked.length} changed tracked file(s)` };
  }
  if (rows.length) {
    return { reason: 'untracked-files', detail: `holds ${few(rows.map((l) => l.slice(3)))}` };
  }
  // `skip-worktree` and `assume-unchanged` hide edits from git status.
  const tags = git('ls-files', '-v');
  const hidden = tags.stdout.split('\n').filter((l) => /^[a-zS] /.test(l));
  if (tags.code !== 0 || hidden.length) {
    return {
      reason: 'hidden-edits',
      detail: `git does not watch ${few(hidden.map((l) => l.slice(2)))}`
    };
  }
  const list = git('ls-files', '--others', '--ignored', '--exclude-standard', '--directory');
  const ignored = list.stdout
    .split('\n')
    .filter(Boolean)
    .filter((f) => {
      const name = path.basename(f);
      if (!f.endsWith('/')) return !REBUILT_FILE_RE.test(name);
      if (!REBUILT_DIRS.has(name)) return true;
      // Even there, a git checkout is someone's work. Unreadable counts as holding one.
      const git = run('find', [path.join(dir, f), '-name', '.git', '-print', '-quit'], BIG);
      return git.code !== 0 || git.stdout.trim() !== '';
    });
  if (list.code !== 0 || ignored.length) {
    return { reason: 'ignored-files', detail: `git ignores ${few(ignored)}, and has no copy` };
  }
  return null;
}

/**
 * Check one git checkout (worktree or scratch clone): its branch as in
 * checkBranch(), plus no-branch (detached) and the reasons of losses():
 * tracked-changes, untracked-files, hidden-edits, ignored-files.
 */
export function checkCheckout(dir, { run, prLookup, now, graceDays, branch: knownBranch }) {
  let branch = knownBranch;
  if (branch === undefined) {
    const b = run('git', ['-C', dir, 'symbolic-ref', '--quiet', '--short', 'HEAD']);
    branch = b.code === 0 ? b.stdout.trim() : null;
  }
  if (!branch) {
    return {
      branch,
      slug: null,
      pr: null,
      keep: true,
      reason: 'no-branch',
      detail: 'detached HEAD'
    };
  }
  const c = checkBranch(dir, branch, { run, prLookup, now, graceDays });
  const lost = c.keep ? null : losses(dir, run);
  return lost ? { ...c, keep: true, ...lost } : c;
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
  const roots = [codeRoot, scratchRoot].filter(Boolean);
  const keepName = keepMatcher(opts.keep);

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
  const branches = [];
  for (const repo of listRepos(codeRoot)) {
    const list = run('git', ['-C', repo, 'worktree', 'list', '--porcelain']);
    if (list.code !== 0) continue;
    const entries = parseWorktreeList(list.stdout);
    branches.push(...planBranches(repo, entries, { run, prLookup, now, graceDays, keepName }));
    // The first entry is the main checkout; only linked worktrees are reaped.
    for (const wt of entries.slice(1)) {
      if (wt.bare) continue;
      const item = { kind: 'worktree', repo, path: wt.path, branch: wt.branch };
      if (wt.prunable || !fs.existsSync(wt.path)) {
        // Only reported: pruning a worktree that was moved or unmounted would orphan its commits.
        const detail =
          'directory is gone; `git worktree repair` if it moved, `git worktree prune` if not';
        worktrees.push({ ...item, action: 'keep', reason: 'missing', detail, bytes: 0 });
        continue;
      }
      // Git may know it by a path through a symlink; processes report the real one.
      const real = realPath(wt.path);
      let c = checkCheckout(wt.path, { run, prLookup, now, graceDays, branch: wt.branch });
      const hold = (reason, detail) => (c = { ...c, keep: true, reason, detail });
      const inner = entries.find((e) => e !== wt && isWithin(realPath(e.path), real));
      if (!c.keep && wt.locked) hold('locked', 'locked with `git worktree lock`');
      if (!c.keep && keepName(wt.branch)) hold('long-lived', 'kept by name');
      if (!c.keep && inner) hold('holds-worktree', `${inner.path} is inside it`);
      if (!c.keep && !roots.some((d) => isWithin(real, d))) {
        hold('outside-roots', 'not under the code or scratch root; whoever made it removes it');
      }
      if (!c.keep && needsAge(c)) c = idleOnly(c, wt.path, now, graceDays);
      Object.assign(item, {
        slug: c.slug,
        pr: c.pr ? { number: c.pr.number, state: c.pr.state, url: c.pr.url } : null
      });
      const busy = c.keep ? [] : inUse(real);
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
        sha: c.sha,
        bytes: probeBytes(run, wt.path),
        commands: [
          ['git', '-C', repo, 'worktree', 'remove', wt.path],
          ['git', '-C', repo, 'branch', '-D', wt.branch]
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
    branches,
    scratch,
    totals: {
      branchesToRemove: branches.filter((b) => b.action === 'remove').length,
      remove: removing.length,
      keep: keeping.length,
      bytesFreed: sum(removing),
      bytesKept: sum(keeping)
    }
  };
}

/** True when the PR alone does not show the branch is finished: it may have been cut a minute ago. */
const needsAge = (c) => c.reason === 'contained' || c.young;

/** Such a worktree may be one an agent has only just started: it goes once untouched for graceDays. */
function idleOnly(c, dir, now, graceDays) {
  const cutoff = now - graceDays * DAY_MS;
  const newest = newestMtime(dir, cutoff);
  if (newest <= cutoff) return c;
  const detail = `changed within ${graceDays} day(s)`;
  return { ...c, keep: true, reason: 'recent', detail };
}

// Above this many branches, a repo's PRs are read in one listing instead of one call a branch.
const BULK_BRANCHES = 15;

/** The repo's local branches that no worktree has checked out. */
function planBranches(repo, entries, { run, prLookup, now, graceDays, keepName }) {
  const format = '--format=%(refname:lstrip=2) %(symref)';
  const r = run('git', ['-C', repo, 'for-each-ref', format, 'refs/heads']);
  if (r.code !== 0) return [];
  const taken = new Set(entries.map((e) => e.branch).filter(Boolean));
  const names = r.stdout
    .split('\n')
    .map((l) => l.split(' '))
    .filter(([n, symref]) => n && !symref && !taken.has(n) && !isLongLived(n) && !keepName(n))
    .map(([n]) => n);
  if (names.length > BULK_BRANCHES) {
    const origin = run('git', ['-C', repo, 'remote', 'get-url', 'origin']);
    const slug = origin.code === 0 ? slugFromRemote(origin.stdout) : null;
    if (slug) prLookup.prefetch(slug);
  }
  return names.map((name) => {
    let c = checkBranch(repo, name, { run, prLookup, now, graceDays });
    if (!c.keep && needsAge(c)) {
      // The reflog says when the branch was made or last moved; its commit may be much older.
      const log = run('git', [
        '-C',
        repo,
        'reflog',
        'show',
        '-1',
        '--date=unix',
        '--format=%gd',
        `refs/heads/${name}`
      ]);
      const moved = Number(/@\{(\d+)\}/.exec(log.stdout)?.[1]) * 1000;
      if (!(now - moved >= graceDays * DAY_MS)) {
        const detail = moved ? `moved within ${graceDays} day(s)` : 'its age is unknown';
        c = { ...c, keep: true, reason: 'recent', detail };
      }
    }
    return {
      kind: 'branch',
      repo,
      branch: name,
      slug: c.slug,
      pr: c.pr ? { number: c.pr.number, state: c.pr.state, url: c.pr.url } : null,
      action: c.keep ? 'keep' : 'remove',
      reason: c.reason,
      detail: c.detail,
      ...(c.keep ? {} : { sha: c.sha, commands: [['git', '-C', repo, 'branch', '-D', name]] })
    };
  });
}

/**
 * Remove what the plan lists: worktrees, then local branches. Scratch is never
 * touched. Each worktree is checked again right before it goes, and `git
 * worktree remove` is never forced. A branch goes
 * only while it still points at the commit that was checked. Every removal is
 * logged to `logPath` first. Sets `result` ('removed' | 'kept') on each item.
 */
export function applyReap(plan, opts = {}) {
  const run = opts.run || defaultRun;
  const { logPath } = opts;
  if (!logPath) throw new Error('applyReap needs a log path');
  const now = opts.now ?? Date.now();
  const graceDays = plan.settings.graceDays;
  const prLookup = makePrLookup(run);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const log = (item, result, why) => {
    const { kind, repo, branch, sha } = item;
    const row = { at: new Date().toISOString(), kind, repo, path: item.path, branch, sha, result };
    const restore = result === 'removing' ? `git -C ${repo} branch ${branch} ${sha}` : undefined;
    fs.appendFileSync(logPath, `${JSON.stringify({ ...row, why, restore })}\n`);
  };
  const done = { worktrees: 0, branches: 0, kept: 0 };
  const settle = (item, ok, why) => {
    item.result = ok ? 'removed' : 'kept';
    if (why) item.why = why;
    if (ok) done[item.kind === 'branch' ? 'branches' : 'worktrees']++;
    else done.kept++;
    log(item, item.result, why);
  };
  // `git branch -D` also refuses a branch that is checked out, being rebased or bisected.
  const dropBranch = ({ repo, branch, sha }) => {
    const at = run('git', ['-C', repo, 'rev-parse', '--verify', `refs/heads/${branch}`]);
    if (at.stdout.trim() !== sha) return 'the branch moved since the check';
    const r = run('git', ['-C', repo, 'branch', '-D', '--', branch]);
    return r.code === 0 ? null : errText(r);
  };

  for (const item of plan.worktrees.filter((w) => w.action === 'remove')) {
    // Processes and units are read afresh for every worktree: an agent may have started in it meanwhile.
    const real = realPath(item.path);
    const proc = opts.processCwds || probeProcessCwds({ run });
    const sysd = opts.systemdUnits || probeSystemdUnits({ run });
    if (proc.method === 'unavailable') {
      settle(item, false, 'cannot tell whether a process is using it');
      continue;
    }
    const users = [real, item.path].some(
      (d) => proc.cwds.some((c) => isWithin(c, d)) || unitsReferencing(sysd.units, d).length
    );
    if (users) {
      settle(item, false, 'a process or service uses it');
      continue;
    }
    let c = checkCheckout(item.path, { run, prLookup, now, graceDays });
    if (!c.keep && needsAge(c)) c = idleOnly(c, item.path, now, graceDays);
    // Some processes can't be seen: only a worktree nobody touched for a day is surely free.
    if (!c.keep && (proc.unreadable || sysd.partial)) c = idleOnly(c, item.path, now, 1);
    const list = run('git', ['-C', item.repo, 'worktree', 'list', '--porcelain']);
    const nested = parseWorktreeList(list.stdout).some(
      (w) => w.path !== item.path && isWithin(realPath(w.path), real)
    );
    if (c.keep || nested || list.code !== 0 || c.branch !== item.branch || c.sha !== item.sha) {
      settle(item, false, c.keep ? c.detail : 'it changed since the check');
      continue;
    }
    log(item, 'removing');
    const clean = ['-c', 'status.showUntrackedFiles=all'];
    const r = run('git', ['-C', item.repo, ...clean, 'worktree', 'remove', item.path]);
    if (r.code !== 0) {
      const now = run('git', ['-C', item.repo, 'worktree', 'list', '--porcelain']);
      const gone =
        now.code === 0 && !parseWorktreeList(now.stdout).some((w) => w.path === item.path);
      settle(
        item,
        false,
        `${gone ? `HALF REMOVED, delete ${item.path} by hand: ` : ''}${errText(r)}`
      );
      continue;
    }
    const left = dropBranch(item);
    settle(item, true, left ? `branch left: ${left}` : undefined);
  }

  for (const item of plan.branches.filter((b) => b.action === 'remove')) {
    log(item, 'removing');
    const left = dropBranch(item);
    settle(item, !left, left || undefined);
  }
  plan.mode = 'applied';
  plan.applied = { ...done, log: logPath };
  return plan;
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
    detail: checks.map((c) => c.pr?.url || c.detail).join(', '),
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

const label = (i) =>
  i.kind === 'branch'
    ? `${i.repo} ${i.branch}  [branch, ${i.reason}]`
    : `${i.path}  [${i.kind}, ${i.reason}, ${formatBytes(i.bytes)}]`;

/** The plan as text: alert, totals, then each removal (with its commands) and each kept item. */
export function formatReapReport(plan) {
  const lines = [];
  lines.push(
    plan.applied
      ? `vulcan reap --apply — ${plan.generatedAt}`
      : `vulcan reap (report-only, nothing removed) — ${plan.generatedAt}`
  );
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
    `${plan.applied ? 'planned' : 'would remove'} ${plan.totals.remove} item(s), freeing ${formatBytes(plan.totals.bytesFreed)}; keeping ${plan.totals.keep} (${formatBytes(plan.totals.bytesKept)})`
  );

  lines.push(
    `local branches with no worktree: ${plan.totals.branchesToRemove} of ${plan.branches.length} are merged or closed and can go`
  );
  if (plan.applied) {
    const a = plan.applied;
    lines.push(
      `removed ${a.worktrees} worktree(s) and ${a.branches} local branch(es); kept ${a.kept} after a second check`,
      `log: ${a.log}`
    );
    for (const i of [...plan.worktrees, ...plan.branches])
      if (i.result === 'kept') lines.push(`  kept ${i.path || `${i.repo} ${i.branch}`}: ${i.why}`);
    return lines.join('\n');
  }

  const all = [...plan.worktrees, ...plan.branches, ...plan.scratch];
  const remove = all.filter((i) => i.action === 'remove');
  const keep = all.filter((i) => i.action === 'keep');
  if (remove.length) {
    lines.push('', 'Would remove:');
    for (const i of remove) {
      lines.push(`  ${label(i)} ${i.detail || ''}`.trimEnd());
      for (const c of i.commands) lines.push(`      $ ${c.map(shellQuote).join(' ')}`);
    }
  }
  if (keep.length) {
    lines.push('', 'Keeping:');
    for (const i of keep) {
      lines.push(`  ${label(i)} ${i.detail || ''}`.trimEnd());
    }
  }
  return lines.join('\n');
}
