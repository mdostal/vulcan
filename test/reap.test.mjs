import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run as realRun } from '../lib/exec.mjs';
import {
  planReap,
  applyReap,
  formatReapReport,
  parseWorktreeList,
  slugFromRemote,
  unitsReferencing,
  decidingPr
} from '../lib/reap.mjs';

const SLUG = 'acme/widget';
const NOW = Date.parse('2026-12-28T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Vulcan Test',
  GIT_AUTHOR_EMAIL: 'vulcan-test@dostal.tech',
  GIT_COMMITTER_NAME: 'Vulcan Test',
  GIT_COMMITTER_EMAIL: 'vulcan-test@dostal.tech'
};

function git(cwd, ...args) {
  const r = realRun('git', args, { cwd, env: GIT_ENV });
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * A code root with one repo (`<root>/code/widget`, origin a local bare repo
 * whose URL is rewritten to github.com/acme/widget) and a scratch root.
 * `prs` maps branch -> PR list for the fake `gh pr list`; every other command
 * runs for real. Returns helpers to add worktrees and scratch dirs.
 */
function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-reap-')));
  const bare = path.join(root, 'origin.git');
  const codeRoot = path.join(root, 'code');
  const scratchRoot = path.join(root, 'scratch');
  const repo = path.join(codeRoot, 'widget');
  fs.mkdirSync(codeRoot);
  fs.mkdirSync(scratchRoot);
  git(root, 'init', '-q', '--bare', '-b', 'dev', bare);
  git(root, 'clone', '-q', bare, repo);
  fs.writeFileSync(path.join(repo, 'README.md'), 'widget\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  git(repo, 'push', '-q', 'origin', 'HEAD:dev');
  // slugFromRemote() reads the URL; pushes still go to the bare repo.
  git(repo, 'config', 'remote.origin.url', `https://github.com/${SLUG}.git`);
  git(repo, 'config', 'remote.origin.pushurl', bare);

  const prs = {};
  const calls = [];
  const run = (cmd, args = [], opts) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      const branch = args[args.indexOf('--head') + 1];
      return { code: 0, stdout: JSON.stringify(prs[branch] || []), stderr: '' };
    }
    return realRun(cmd, args, { ...opts, env: GIT_ENV });
  };

  /** A worktree on `name`, committed and pushed with an upstream unless told otherwise. */
  const worktree = (name, { push = true, upstream = true } = {}) => {
    const wt = path.join(codeRoot, 'worktrees', 'widget', name);
    git(repo, 'worktree', 'add', '-q', '-b', name, wt, 'dev');
    fs.writeFileSync(path.join(wt, `${name}.txt`), `${name}\n`);
    git(wt, 'add', '.');
    git(wt, 'commit', '-qm', name);
    if (push) git(wt, 'push', '-q', ...(upstream ? ['-u'] : []), 'origin', name);
    return { path: wt, head: git(wt, 'rev-parse', 'HEAD') };
  };
  const merged = (head, extra = {}) => ({
    number: 1,
    state: 'MERGED',
    headRefOid: head,
    mergedAt: '2026-12-20T00:00:00Z',
    closedAt: '2026-12-20T00:00:00Z',
    url: `https://github.com/${SLUG}/pull/1`,
    ...extra
  });
  const plan = (extra = {}) =>
    planReap({
      codeRoot,
      scratchRoot,
      run,
      now: NOW,
      processCwds: { cwds: [], unreadable: 0, method: 'proc' },
      systemdUnits: { units: [], method: 'systemctl' },
      ...extra
    });
  return { root, codeRoot, scratchRoot, repo, prs, calls, run, worktree, merged, plan };
}

const byPath = (plan, p) => [...plan.worktrees, ...plan.scratch].find((i) => i.path === p);
const age = (p, days) => {
  const t = new Date(NOW - days * DAY);
  const walk = (d) => {
    if (fs.lstatSync(d).isDirectory()) for (const n of fs.readdirSync(d)) walk(path.join(d, n));
    fs.utimesSync(d, t, t);
  };
  walk(p);
};

test('a squash-merged PR (HEAD equals headRefOid) is planned for removal', () => {
  const f = fixture();
  const wt = f.worktree('feat-a');
  f.prs['feat-a'] = [f.merged(wt.head)];
  const p = f.plan();
  const item = byPath(p, wt.path);
  assert.equal(item.action, 'remove');
  assert.equal(item.reason, 'merged');
  assert.equal(item.pr.number, 1);
  assert.ok(item.bytes > 0);
  assert.deepEqual(item.commands[0], ['git', '-C', f.repo, 'worktree', 'remove', wt.path]);
  assert.deepEqual(item.commands[1], ['git', '-C', f.repo, 'branch', '-D', 'feat-a']);
  assert.equal(p.totals.remove, 1);
  assert.equal(p.mode, 'report-only');
});

test('HEAD that is an ancestor of the PR head is removable', () => {
  const f = fixture();
  const wt = f.worktree('feat-b');
  // The PR gained a commit pushed from elsewhere; the local worktree is behind.
  const other = path.join(f.root, 'other');
  git(f.root, 'clone', '-q', '-b', 'feat-b', git(f.repo, 'config', 'remote.origin.pushurl'), other);
  fs.writeFileSync(path.join(other, 'more.txt'), 'more\n');
  git(other, 'add', '.');
  git(other, 'commit', '-qm', 'more');
  git(other, 'push', '-q', 'origin', 'feat-b');
  const prHead = git(other, 'rev-parse', 'HEAD');
  git(wt.path, 'fetch', '-q', git(f.repo, 'config', 'remote.origin.pushurl'), 'feat-b');
  f.prs['feat-b'] = [f.merged(prHead)];
  assert.equal(byPath(f.plan(), wt.path).reason, 'recent');
  age(wt.path, 10);
  assert.equal(byPath(f.plan(), wt.path).action, 'remove');
});

test('unpushed commits are kept', () => {
  const f = fixture();
  const wt = f.worktree('feat-c');
  f.prs['feat-c'] = [f.merged(wt.head)];
  fs.writeFileSync(path.join(wt.path, 'late.txt'), 'late\n');
  git(wt.path, 'add', '.');
  git(wt.path, 'commit', '-qm', 'after merge');
  const item = byPath(f.plan(), wt.path);
  assert.equal(item.action, 'keep');
  assert.equal(item.reason, 'unpushed');
  assert.equal(item.commands, undefined);
});

test('a PR head that is not fetched locally is kept (cannot prove HEAD is pushed)', () => {
  const f = fixture();
  const wt = f.worktree('feat-d');
  f.prs['feat-d'] = [f.merged('0123456789abcdef0123456789abcdef01234567')];
  assert.equal(byPath(f.plan(), wt.path).reason, 'pr-head-not-local');
});

test('tracked changes and untracked files are kept', () => {
  const f = fixture();
  const wt = f.worktree('feat-e');
  f.prs['feat-e'] = [f.merged(wt.head)];
  const note = path.join(wt.path, 'notes.md');
  fs.writeFileSync(note, 'untracked\n');
  // A user's own setting must not hide them.
  git(f.repo, 'config', 'status.showUntrackedFiles', 'no');
  assert.equal(byPath(f.plan(), wt.path).reason, 'untracked-files');
  fs.rmSync(note);
  assert.equal(byPath(f.plan(), wt.path).action, 'remove');
  fs.appendFileSync(path.join(wt.path, 'feat-e.txt'), 'edit\n');
  const item = byPath(f.plan(), wt.path);
  assert.equal(item.action, 'keep');
  assert.equal(item.reason, 'tracked-changes');
});

test('a long-lived branch name is kept, and no PR lookup is made for it', () => {
  const f = fixture();
  const wt = f.worktree('live', { upstream: false });
  const p = f.plan();
  assert.equal(byPath(p, wt.path).reason, 'long-lived');
  assert.match(formatReapReport(p), /Keeping:[\s\S]*live\s+\[worktree, long-lived/);
  assert.ok(!f.calls.some((c) => c[0] === 'gh' && c.includes('live')));
});

test('a branch with no upstream is matched by its own name on origin', () => {
  const f = fixture();
  const wt = f.worktree('feat-nu', { upstream: false });
  assert.equal(byPath(f.plan(), wt.path).reason, 'no-pr');
  f.prs['feat-nu'] = [f.merged(wt.head)];
  assert.equal(byPath(f.plan(), wt.path).action, 'remove');
});

test('ignored files that no build makes again keep the worktree', () => {
  const f = fixture();
  const wt = f.worktree('feat-env');
  f.prs['feat-env'] = [f.merged(wt.head)];
  fs.appendFileSync(
    path.join(f.repo, '.git', 'info', 'exclude'),
    'node_modules\n.env*\nsecrets\nbuild/*\n'
  );
  const put = (file) => {
    const to = path.join(wt.path, file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, 'x');
    return to;
  };
  put('node_modules/a/index.js');
  assert.equal(byPath(f.plan(), wt.path).action, 'remove');
  for (const file of ['.env.local', 'secrets/prod.pem', 'build/render.mp4']) {
    const at = put(file);
    assert.equal(byPath(f.plan(), wt.path).reason, 'ignored-files', file);
    fs.rmSync(path.join(wt.path, file.split('/')[0]), { recursive: true });
    assert.ok(!fs.existsSync(at));
  }
  put('node_modules/linked/.git');
  assert.equal(byPath(f.plan(), wt.path).reason, 'ignored-files', 'a checkout in node_modules');
});

test('a worktree just cut from a merged branch is kept until it is idle', () => {
  const f = fixture();
  const parent = f.worktree('parent');
  f.prs.parent = [f.merged(parent.head)];
  const wt = path.join(f.codeRoot, 'worktrees', 'widget', 'child');
  git(f.repo, 'update-ref', 'refs/remotes/origin/parent', parent.head);
  git(f.repo, 'worktree', 'add', '-q', '--track', '-b', 'child', wt, 'origin/parent');
  age(wt, 1);
  assert.equal(byPath(f.plan(), wt).reason, 'recent');
  age(wt, 10);
  assert.equal(byPath(f.plan(), wt).action, 'remove');
});

test('edits hidden from git status keep the worktree', () => {
  const f = fixture();
  const wt = f.worktree('feat-hid');
  f.prs['feat-hid'] = [f.merged(wt.head)];
  git(wt.path, 'update-index', '--skip-worktree', 'README.md');
  assert.equal(byPath(f.plan(), wt.path).reason, 'hidden-edits');
});

test('a locked worktree, and one with another worktree inside it, are kept', () => {
  const f = fixture();
  const outer = f.worktree('outer');
  const locked = f.worktree('locked');
  f.prs.outer = [f.merged(outer.head)];
  f.prs.locked = [f.merged(locked.head)];
  fs.appendFileSync(path.join(f.repo, '.git', 'info', 'exclude'), '.next\n');
  git(f.repo, 'worktree', 'add', '-q', '-b', 'inner', path.join(outer.path, '.next', 'in'), 'dev');
  git(f.repo, 'worktree', 'lock', locked.path);
  const p = f.plan();
  assert.equal(byPath(p, outer.path).action, 'keep');
  assert.equal(byPath(p, locked.path).reason, 'locked');
});

test('a process is found through a symlinked worktree folder', () => {
  const f = fixture();
  const wt = f.worktree('feat-ln');
  f.prs['feat-ln'] = [f.merged(wt.head)];
  const at = path.join(f.codeRoot, 'worktrees');
  const moved = path.join(f.codeRoot, 'bigger-disk');
  const p = f.plan();
  fs.renameSync(at, moved);
  fs.symlinkSync(moved, at);
  const cwds = [path.join(moved, 'widget', 'feat-ln')];
  const busy = { processCwds: { ...free, cwds } };
  assert.equal(byPath(f.plan(busy), wt.path).reason, 'in-use');
  apply(f, p, busy);
  assert.ok(fs.existsSync(path.join(wt.path, 'README.md')));
});

test('a worktree outside the code and scratch roots is never removed', () => {
  const f = fixture();
  const wt = path.join(f.root, 'elsewhere', 'feat-out');
  git(f.repo, 'worktree', 'add', '-q', '-b', 'feat-out', wt, 'dev');
  f.prs['feat-out'] = [f.merged(git(wt, 'rev-parse', 'HEAD'))];
  assert.equal(byPath(f.plan(), wt).reason, 'outside-roots');
});

test('no PR but every commit in the main line: a branch goes, a worktree only once idle', () => {
  const f = fixture();
  git(f.repo, 'update-ref', 'refs/remotes/origin/dev', 'dev');
  git(f.repo, 'branch', 'spare', 'dev');
  git(f.repo, 'branch', 'just-cut', 'dev');
  git(f.repo, 'symbolic-ref', 'refs/heads/alias', 'refs/heads/dev');
  const reflog = path.join(f.repo, '.git', 'logs', 'refs', 'heads', 'spare');
  const made = Math.floor((NOW - 10 * DAY) / 1000);
  fs.writeFileSync(reflog, fs.readFileSync(reflog, 'utf8').replace(/> \d+ /, `> ${made} `));
  const wt = path.join(f.codeRoot, 'worktrees', 'widget', 'started');
  git(f.repo, 'worktree', 'add', '-q', '-b', 'started', wt, 'dev');
  const own = f.worktree('own-work');
  age(wt, 1);
  let p = f.plan();
  assert.equal(p.branches.find((b) => b.branch === 'spare').reason, 'contained');
  assert.equal(p.branches.find((b) => b.branch === 'just-cut').reason, 'recent');
  assert.ok(!p.branches.some((b) => b.branch === 'alias'), 'a symbolic ref is never listed');
  assert.equal(byPath(p, wt).reason, 'recent');
  assert.equal(byPath(p, own.path).reason, 'no-pr');
  age(wt, 10);
  p = f.plan();
  assert.equal(byPath(p, wt).action, 'remove');
});

const free = { cwds: [], unreadable: 0, method: 'proc' };
const apply = (f, plan, extra = {}) =>
  applyReap(plan, {
    run: f.run,
    now: NOW,
    processCwds: free,
    systemdUnits: { units: [], method: 'systemctl' },
    logPath: path.join(f.root, 'log', 'reap.jsonl'),
    ...extra
  });
const has = (f, b) => git(f.repo, 'branch', '--list', b) !== '';

test('apply removes merged worktrees and branches, logs them, and leaves the rest', () => {
  const f = fixture();
  const done = f.worktree('feat-done');
  f.prs['feat-done'] = [f.merged(done.head)];
  const open = f.worktree('feat-open');
  f.prs['feat-open'] = [f.merged(open.head, { state: 'OPEN' })];
  git(f.repo, 'branch', 'feat-bare', done.head);
  f.prs['feat-bare'] = [f.merged(done.head)];
  const stale = path.join(f.scratchRoot, 'go-build');
  fs.mkdirSync(stale);
  age(stale, 30);

  const p = apply(f, f.plan());
  assert.deepEqual({ ...p.applied, log: null }, { worktrees: 1, branches: 1, kept: 0, log: null });
  assert.ok(!fs.existsSync(done.path) && !has(f, 'feat-done') && !has(f, 'feat-bare'));
  assert.ok(fs.existsSync(open.path) && has(f, 'feat-open'));
  assert.ok(fs.existsSync(stale), 'scratch is never removed');
  const rows = fs.readFileSync(p.applied.log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    rows.map((r) => [r.branch, r.result, r.sha]),
    [
      ['feat-done', 'removing', done.head],
      ['feat-done', 'removed', done.head],
      ['feat-bare', 'removing', done.head],
      ['feat-bare', 'removed', done.head]
    ]
  );
  assert.match(formatReapReport(p), /removed 1 worktree\(s\) and 1 local branch\(es\)/);
});

test('apply checks again: changes after the plan keep the worktree and the branch', () => {
  const f = fixture();
  const names = ['committed', 'edited', 'untracked', 'entered', 'moved', 'taken'];
  const wt = {};
  for (const n of names) {
    wt[n] = f.worktree(n);
    f.prs[n] = [f.merged(wt[n].head)];
  }
  for (const n of ['moved', 'taken']) git(f.repo, 'worktree', 'remove', wt[n].path);
  const p = f.plan();
  assert.equal(p.totals.remove, 4);
  assert.equal(p.totals.branchesToRemove, 2);

  fs.writeFileSync(path.join(wt.committed.path, 'new.txt'), 'x');
  git(wt.committed.path, 'add', '.');
  git(wt.committed.path, 'commit', '-qm', 'late');
  fs.appendFileSync(path.join(wt.edited.path, 'edited.txt'), 'x');
  fs.writeFileSync(path.join(wt.untracked.path, 'notes.md'), 'x');
  git(f.repo, 'update-ref', 'refs/heads/moved', wt.committed.head);
  git(f.repo, 'worktree', 'add', '-q', wt.taken.path, 'taken');

  apply(f, p, { processCwds: { ...free, cwds: [path.join(wt.entered.path, 'src')] } });
  assert.deepEqual({ ...p.applied, log: null }, { worktrees: 0, branches: 0, kept: 6, log: null });
  for (const n of names) assert.ok(has(f, n), n);
  for (const n of names.filter((x) => x !== 'moved')) assert.ok(fs.existsSync(wt[n].path), n);
});

test('a branch in the middle of a rebase is not deleted', () => {
  const f = fixture();
  const wt = f.worktree('rebasing');
  f.prs.rebasing = [f.merged(wt.head)];
  git(wt.path, 'config', 'sequence.editor', 'sed -i.bak 1s/pick/edit/');
  git(wt.path, 'rebase', '-q', '-i', 'HEAD~1');
  apply(f, f.plan());
  assert.ok(has(f, 'rebasing'));
});

test('with processes it cannot read, apply takes only worktrees idle for a day', () => {
  const f = fixture();
  const wt = f.worktree('feat-part');
  f.prs['feat-part'] = [f.merged(wt.head)];
  const partial = { processCwds: { ...free, unreadable: 3 } };
  age(wt.path, 0);
  apply(f, f.plan(), partial);
  assert.ok(fs.existsSync(wt.path));
  age(wt.path, 2);
  apply(f, f.plan(), partial);
  assert.ok(!fs.existsSync(wt.path));
});

test('apply removes nothing when it cannot see which processes run', () => {
  const f = fixture();
  const wt = f.worktree('feat-blind');
  f.prs['feat-blind'] = [f.merged(wt.head)];
  const p = apply(f, f.plan(), { processCwds: { ...free, method: 'unavailable' } });
  assert.equal(p.applied.worktrees, 0);
  assert.ok(fs.existsSync(wt.path));
});

test('a detached worktree is kept', () => {
  const f = fixture();
  const wt = path.join(f.codeRoot, 'worktrees', 'widget', 'demo');
  git(f.repo, 'worktree', 'add', '-q', '--detach', wt, 'dev');
  assert.equal(byPath(f.plan(), wt).reason, 'no-branch');
});

test('a worktree used by a process or a systemd unit is kept', () => {
  const f = fixture();
  const wt = f.worktree('feat-f');
  f.prs['feat-f'] = [f.merged(wt.head)];
  const byProc = byPath(
    f.plan({ processCwds: { cwds: [path.join(wt.path, 'src')], unreadable: 0, method: 'proc' } }),
    wt.path
  );
  assert.equal(byProc.action, 'keep');
  assert.equal(byProc.reason, 'in-use');
  assert.match(byProc.detail, /1 process/);

  const unit = {
    id: 'user:gigradar-dashboard.service',
    text: `Id=gigradar-dashboard.service\nWorkingDirectory=${wt.path}\n`
  };
  const byUnit = byPath(f.plan({ systemdUnits: { units: [unit], method: 'systemctl' } }), wt.path);
  assert.equal(byUnit.reason, 'in-use');
  assert.match(byUnit.detail, /gigradar-dashboard/);
});

test('open PRs are kept; closed PRs are kept through the grace period', () => {
  const f = fixture();
  const open = f.worktree('feat-open');
  f.prs['feat-open'] = [f.merged(open.head, { state: 'OPEN', mergedAt: null, closedAt: null })];
  const recent = f.worktree('feat-closed-recent');
  f.prs['feat-closed-recent'] = [
    f.merged(recent.head, {
      state: 'CLOSED',
      mergedAt: null,
      closedAt: new Date(NOW - 2 * DAY).toISOString()
    })
  ];
  const old = f.worktree('feat-closed-old');
  f.prs['feat-closed-old'] = [
    f.merged(old.head, {
      state: 'CLOSED',
      mergedAt: null,
      closedAt: new Date(NOW - 30 * DAY).toISOString()
    })
  ];
  const noPr = f.worktree('feat-no-pr');
  const p = f.plan();
  assert.equal(byPath(p, open.path).reason, 'pr-open');
  assert.equal(byPath(p, recent.path).reason, 'closed-in-grace');
  assert.equal(byPath(p, old.path).action, 'remove');
  assert.equal(byPath(p, old.path).reason, 'closed');
  assert.equal(byPath(p, noPr.path).reason, 'no-pr');
});

test('a worktree whose directory is gone is reported, never pruned', () => {
  const f = fixture();
  const wt = f.worktree('feat-gone');
  fs.rmSync(wt.path, { recursive: true, force: true });
  const item = byPath(f.plan(), wt.path);
  assert.equal(item.action, 'keep');
  assert.equal(item.reason, 'missing');
});

test('reap is report-only: running it twice changes nothing and gives the same plan', () => {
  const f = fixture();
  const wt = f.worktree('feat-g');
  f.prs['feat-g'] = [f.merged(wt.head)];
  const first = f.plan();
  assert.ok(fs.existsSync(wt.path));
  assert.match(git(f.repo, 'branch', '--list', 'feat-g'), /feat-g/);
  const second = f.plan();
  assert.deepEqual({ ...second, disk: null }, { ...first, disk: null });
  // Nothing destructive was ever invoked.
  const destructive = f.calls.filter((c) => {
    const a = c.join(' ');
    return c[0] === 'rm' || / worktree (remove|prune)\b/.test(a) || / branch -D\b/.test(a);
  });
  assert.deepEqual(destructive, []);
});

test('scratch: stale caches go, recent ones stay', () => {
  const f = fixture();
  const goBuild = path.join(f.scratchRoot, 'go-build');
  fs.mkdirSync(goBuild);
  fs.writeFileSync(path.join(goBuild, 'obj'), 'x');
  age(goBuild, 10);
  const tarball = path.join(f.scratchRoot, 'proj', 'image.tar');
  fs.mkdirSync(path.dirname(tarball));
  fs.writeFileSync(tarball, 'img');
  const p = f.plan();
  assert.equal(byPath(p, goBuild).action, 'remove');
  assert.equal(byPath(p, goBuild).reason, 'stale-cache');
  assert.equal(byPath(p, tarball).action, 'keep');
  assert.equal(byPath(p, tarball).reason, 'recent');
});

test('scratch: a task dir is removable only when old and every checkout in it has a done PR', () => {
  const f = fixture();
  const bare = git(f.repo, 'config', 'remote.origin.pushurl');
  const mkTask = (name, branch) => {
    const task = path.join(f.scratchRoot, 'widget', name);
    const clone = path.join(task, 'src');
    fs.mkdirSync(task, { recursive: true });
    // --no-hardlinks: local clones share object inodes, so aging one would un-age the others.
    git(task, 'clone', '-q', '--no-hardlinks', bare, clone);
    git(clone, 'config', 'remote.origin.url', `https://github.com/${SLUG}.git`);
    git(clone, 'config', 'remote.origin.pushurl', bare);
    git(clone, 'checkout', '-q', '-b', branch);
    fs.writeFileSync(path.join(clone, `${branch}.txt`), branch);
    git(clone, 'add', '.');
    git(clone, 'commit', '-qm', branch);
    git(clone, 'push', '-q', '-u', 'origin', branch);
    return { task, clone, head: git(clone, 'rev-parse', 'HEAD') };
  };
  const done = mkTask('t-done', 'task-done');
  f.prs['task-done'] = [f.merged(done.head)];
  age(done.task, 10);

  const dirty = mkTask('t-dirty', 'task-dirty');
  f.prs['task-dirty'] = [f.merged(dirty.head)];
  fs.appendFileSync(path.join(dirty.clone, 'README.md'), 'edit\n');
  age(dirty.task, 10);

  const fresh = mkTask('t-fresh', 'task-fresh');
  f.prs['task-fresh'] = [f.merged(fresh.head)];

  const plain = path.join(f.scratchRoot, 'widget', 't-plain');
  fs.mkdirSync(plain);
  fs.writeFileSync(path.join(plain, 'out.bin'), 'x');
  age(plain, 10);

  const spare = mkTask('t-spare', 'task-spare');
  git(spare.clone, 'update-ref', 'refs/remotes/origin/dev', spare.head);
  age(spare.task, 10);

  const p = f.plan();
  assert.equal(byPath(p, spare.task).action, 'remove');
  assert.equal(byPath(p, done.task).action, 'remove');
  assert.deepEqual(byPath(p, done.task).commands, [['rm', '-rf', done.task]]);
  assert.equal(byPath(p, dirty.task).reason, 'tracked-changes');
  assert.equal(byPath(p, fresh.task).reason, 'recent');
  assert.equal(byPath(p, plain).reason, 'no-linked-pr');
});

test('scratch is skipped without a scratch root', () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.scratchRoot, 'go-build'));
  const p = f.plan({ scratchRoot: undefined });
  assert.deepEqual(p.scratch, []);
  assert.match(formatReapReport(p), /scratch root: not scanned/);
});

test('the disk alert fires at the threshold', () => {
  const f = fixture();
  const df = (pct) => (cmd, args, opts) =>
    cmd === 'df'
      ? {
          code: 0,
          stdout: `Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/x 100 ${pct} ${100 - pct} ${pct}% /pantheon\n`,
          stderr: ''
        }
      : f.run(cmd, args, opts);
  assert.match(f.plan({ run: df(86) }).alert, /86% \(alert at 85%\)/);
  assert.equal(f.plan({ run: df(84) }).alert, null);
  assert.match(formatReapReport(f.plan({ run: df(98) })), /ALERT: \/dev\/x is at 98%/);
});

test('helpers: worktree porcelain, remote slug, unit matching, deciding PR', () => {
  const wts = parseWorktreeList(
    'worktree /c/w\nHEAD abc\nbranch refs/heads/dev\n\nworktree /c/worktrees/w/x\nHEAD def\nbranch refs/heads/x\nprunable gitdir file points to non-existent location\n\nworktree /c/worktrees/w/y\nHEAD 123\ndetached\n'
  );
  assert.deepEqual(
    wts.map((w) => [w.path, w.branch, w.prunable]),
    [
      ['/c/w', 'dev', false],
      ['/c/worktrees/w/x', 'x', true],
      ['/c/worktrees/w/y', null, false]
    ]
  );
  assert.equal(slugFromRemote('git@github.com:mdostal/vulcan.git'), 'mdostal/vulcan');
  assert.equal(slugFromRemote('https://github.com/mdostal/vulcan'), 'mdostal/vulcan');
  assert.equal(slugFromRemote('/tmp/origin.git'), null);
  const units = [
    { id: 'a.service', text: 'WorkingDirectory=/pantheon/code/worktrees/gigradar/live\n' },
    { id: 'b.service', text: 'ExecStart={ path=/pantheon/code/worktrees/gigradar/live2/bin ; }\n' }
  ];
  assert.deepEqual(unitsReferencing(units, '/pantheon/code/worktrees/gigradar/live'), [
    'a.service'
  ]);
  assert.equal(decidingPr([{ state: 'MERGED' }, { state: 'OPEN' }]).state, 'OPEN');
  assert.equal(
    decidingPr([
      { state: 'CLOSED', closedAt: '2026-01-01' },
      { state: 'CLOSED', closedAt: '2026-06-01' }
    ]).closedAt,
    '2026-06-01'
  );
});
