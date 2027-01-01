import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveFleetRepos } from '../lib/fleet-check.mjs';
import { planRemoteReap, applyRemoteReap, formatRemoteReap } from '../lib/reap-remote.mjs';

const SLUG = 'acme/widget';
const NOW = Date.parse('2027-01-10T12:00:00Z');
const sha = (c) => c.repeat(40);
const json = (rows) => ({
  code: 0,
  stdout: rows.map((r) => JSON.stringify(r)).join('\n'),
  stderr: ''
});

/** A fake GitHub: answers the calls reap --remote makes and really deletes from its own branch list. */
function github({ branches, pulls = [], repo = {}, pages = null, contained = {}, upstream = [] }) {
  const gh = { branches: new Map(Object.entries(branches)), pulls, calls: [], fail: null };
  gh.run = (cmd, args, opts = {}) => {
    gh.calls.push(args);
    const url = args.find((a) => a.startsWith('repos/')) || args[1];
    if (gh.fail?.(url)) return { code: 1, stdout: '', stderr: 'HTTP 502' };
    if (url === `repos/${SLUG}`) {
      const base = { id: 'R_1', slug: SLUG, default: 'dev', archived: false, push: true };
      return json([{ ...base, pages: Boolean(pages), ...repo }]);
    }
    if (url.endsWith('/pages')) return json([{ branch: pages }]);
    if (url.includes('/branches?')) {
      return json(
        [...gh.branches].map(([name, s]) => ({ name, sha: s, protected: name === 'prot' }))
      );
    }
    if (url.includes('/activity?')) {
      const at = contained[decodeURIComponent(/ref=([^&]*)/.exec(url)[1]).slice(11)];
      return { code: 0, stdout: `${at}\n`, stderr: '' };
    }
    if (url.startsWith('repos/up/stream/pulls?')) return json(upstream);
    if (url.includes('/pulls?')) {
      const open = url.includes('state=open');
      return json(gh.pulls.filter((p) => !open || p.state === 'open'));
    }
    assert.equal(url, 'graphql');
    const { query, variables } = JSON.parse(opts.input);
    if (query.startsWith('query')) {
      const ref = {};
      for (const [k, v] of Object.entries(variables)) {
        if (!/^b\d+$/.test(k)) continue;
        const name = v.replace('refs/heads/', '');
        const c = contained[name];
        ref[`c${k.slice(1)}`] = {
          aheadBy: c ? 0 : 3,
          headTarget: { oid: gh.branches.get(name) }
        };
      }
      return { code: 0, stdout: JSON.stringify({ data: { repository: { ref } } }), stderr: '' };
    }
    const ups = variables.input.refUpdates;
    assert.ok(ups.every((u) => u.afterOid === sha('0')));
    const stale = ups.find((u) => gh.branches.get(u.name.slice(11)) !== u.beforeOid);
    if (stale) return { code: 1, stdout: '', stderr: `${stale.name} has moved` };
    for (const u of ups) gh.branches.delete(u.name.slice(11));
    return { code: 0, stdout: '{"data":{"updateRefs":{"clientMutationId":null}}}', stderr: '' };
  };
  return gh;
}

let n = 0;
const pr = (head, s, extra = {}) => ({
  number: ++n,
  state: 'closed',
  merged: true,
  mergedAt: '2027-01-01T00:00:00Z',
  closedAt: '2027-01-01T00:00:00Z',
  url: `https://github.com/${SLUG}/pull/${n}`,
  head,
  sha: s,
  headRepo: SLUG,
  base: 'dev',
  ...extra
});
const repos = [{ slug: SLUG, fleet: 'managed', workingBranch: 'dev' }];
const plan = (gh, extra = {}) => planRemoteReap({ repos, run: gh.run, now: NOW, ...extra });
const logFile = () =>
  path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-reap-remote-')), 'x', 'log.jsonl');
const a = sha('a');
const b = sha('b');

test('only the exact head of a merged PR, or a contained branch, is deletable', () => {
  const branches = {
    dev: a,
    main: a,
    prot: a,
    site: a,
    kept: a,
    done: a,
    open: a,
    stackbase: a,
    nopr: a,
    closed: a,
    moved: b,
    reused: b,
    orphan: a,
    fresh: a,
    forkname: a,
    inline: a,
    justcut: a
  };
  const gh = github({
    branches,
    pages: 'site',
    contained: { inline: '2026-12-01T00:00:00Z', justcut: '2027-01-09T00:00:00Z' },
    pulls: [
      ...['dev', 'main', 'prot', 'site', 'kept', 'done'].map((h) => pr(h, a)),
      pr('open', a),
      pr('open', a, { state: 'open', merged: false }),
      pr('stackbase', a),
      pr('child', b, { state: 'open', merged: false, base: 'stackbase' }),
      pr('closed', a, { merged: false }),
      pr('moved', a),
      pr('reused', a),
      pr('reused', b),
      pr('orphan', a, { base: 'vanished' }),
      pr('fresh', a, { mergedAt: '2027-01-10T01:00:00Z' }),
      pr('forkname', a, { headRepo: 'someone/widget' })
    ]
  });
  const p = plan(gh, { keep: ['kept'] });
  assert.deepEqual(Object.fromEntries(p.repos[0].branches.map((x) => [x.name, x.reason])), {
    dev: 'default',
    main: 'long-lived',
    prot: 'protected',
    site: 'pages',
    kept: 'long-lived',
    done: 'merged',
    open: 'pr-open',
    stackbase: 'base-of-open-pr',
    nopr: 'no-pr',
    closed: 'closed-unmerged',
    moved: 'moved-since-merge',
    reused: 'reused',
    orphan: 'base-gone',
    fresh: 'merged-recently',
    forkname: 'no-pr',
    inline: 'contained',
    justcut: 'no-pr'
  });
  assert.equal(p.totals.remove, 2);
  assert.match(formatRemoteReap(p), /delete done \(merged\)[\s\S]*keep nopr \(no-pr\)/);
  assert.match(formatRemoteReap(p), /nothing deleted[\s\S]*17 branches, 2 to delete/);
});

test('branches that outlive a merge are kept by name, by pattern and by use', () => {
  const names = [
    'Production',
    'next',
    'release/1.x',
    '2.4.x',
    'keep/this',
    'hub',
    'release/fix-login'
  ];
  const gh = github({
    branches: { dev: a, ...Object.fromEntries(names.map((x) => [x, a])) },
    pulls: [
      ...names.map((x) => pr(x, a)),
      pr('p1', b, { base: 'hub' }),
      pr('p2', b, { base: 'hub' })
    ]
  });
  const p = plan(gh, { keep: ['keep/*'] });
  const gone = p.repos[0].branches.filter((x) => x.action === 'remove').map((x) => x.name);
  assert.deepEqual(gone, ['release/fix-login']);
  assert.equal(p.repos[0].branches.find((x) => x.name === 'hub').reason, 'integration');
});

test('work merged into a parent after the parent itself was merged is kept', () => {
  const gh = github({
    branches: { dev: a, child: b },
    pulls: [pr('parent', a), pr('child', b, { base: 'parent', mergedAt: '2027-01-05T00:00:00Z' })]
  });
  assert.equal(plan(gh).repos[0].branches[1].reason, 'base-gone');
});

test("a fork's branch with an open PR in the parent repo is kept, at plan and at apply", () => {
  const repo = { parent: 'up/stream', source: 'up/stream' };
  const upstream = [pr('x', a, { state: 'open', merged: false, base: 'main' })];
  const gh = github({ branches: { dev: a, x: a }, pulls: [pr('x', a)], repo, upstream });
  assert.equal(plan(gh).repos[0].branches[1].reason, 'pr-open');
  const late = upstream.splice(0);
  const p = plan(gh);
  assert.equal(p.totals.remove, 1);
  upstream.push(...late);
  applyRemoteReap(p, { run: gh.run, logPath: logFile() });
  assert.equal(gh.branches.size, 2);
});

test('apply deletes, and logs the way back before it does', () => {
  const gh = github({ branches: { dev: a, x: a, y: b, z: a }, pulls: [pr('x', a), pr('y', b)] });
  const logPath = logFile();
  const p = applyRemoteReap(plan(gh), { run: gh.run, logPath });
  assert.deepEqual([...gh.branches.keys()], ['dev', 'z']);
  assert.deepEqual(p.applied, { deleted: 2, kept: 0, failed: 0, log: logPath });
  const rows = fs.readFileSync(logPath, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    rows.map((r) => r.result),
    ['deleting', 'deleting', 'deleted', 'deleted']
  );
  assert.equal(rows[0].restore, `gh api repos/${SLUG}/git/refs -f ref=refs/heads/x -f sha=${a}`);
});

test('a branch that moved after the check survives, and does not hold up the others', () => {
  const gh = github({ branches: { dev: a, x: a, y: a }, pulls: [pr('x', a), pr('y', a)] });
  const p = plan(gh);
  gh.branches.set('x', b);
  applyRemoteReap(p, { run: gh.run, logPath: logFile() });
  assert.deepEqual([...gh.branches.keys()], ['dev', 'x']);
  assert.equal(p.applied.failed, 1);
});

test('a PR opened after the check keeps its head and its base', () => {
  const gh = github({ branches: { dev: a, x: a, y: a }, pulls: [pr('x', a), pr('y', a)] });
  const p = plan(gh);
  gh.pulls.push(pr('x', a, { state: 'open', merged: false, base: 'y' }));
  applyRemoteReap(p, { run: gh.run, logPath: logFile() });
  assert.equal(gh.branches.size, 3);
  assert.equal(p.applied.kept, 2);
});

test('nothing is deleted when any part of the repo could not be read', () => {
  for (const part of ['/branches?', '/pulls?', '/pages']) {
    const gh = github({ branches: { dev: a, x: a }, pulls: [pr('x', a)], pages: 'site' });
    gh.fail = (url) => url.includes(part);
    const p = applyRemoteReap(plan(gh), { run: gh.run, logPath: logFile() });
    assert.match(p.repos[0].error, /HTTP 502/);
    assert.equal(gh.branches.size, 2);
  }
  const gh = github({ branches: { dev: a, x: a }, pulls: [pr('x', a)] });
  const p = plan(gh);
  gh.fail = (url) => url.includes('state=open');
  applyRemoteReap(p, { run: gh.run, logPath: logFile() });
  assert.equal(gh.branches.size, 2);
  assert.equal(p.applied.failed, 1);
});

test('audit-only, excluded, archived and read-only repos are never changed', () => {
  const cases = [
    [{ fleet: 'audit-only' }, {}],
    [{ fleet: 'exclude' }, {}],
    [{}, { archived: true }],
    [{}, { push: false }]
  ];
  for (const [mode, repo] of cases) {
    const gh = github({ branches: { dev: a, x: a }, pulls: [pr('x', a)], repo });
    const p = plan(gh, { repos: [{ ...repos[0], ...mode }] });
    applyRemoteReap(p, { run: gh.run, logPath: logFile() });
    assert.equal(gh.branches.size, 2);
  }
});

test('the command refuses what it would otherwise misread', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-reap-cli-'));
  const cases = [
    [['--remote', '--apply'], /needs --repos/],
    [['--remote', '--apply', '--repos', 'a/b'], /no registry/],
    [['--apply', '--repos', 'a/b'], /does not take --repos/],
    [['--remote', '--fleet-wide', '--no-registry'], /--no-registry needs --repos/],
    [['--apply=false'], /--apply takes no value/],
    [['--apply', '--dry-run'], /does not take --dry-run/],
    [['--apply', '--help'], /does not take --help/],
    [['--remote', '--grace-days', '3'], /does not take --grace-days/]
  ];
  for (const [args, message] of cases) {
    const r = spawnSync(
      process.execPath,
      [path.resolve(import.meta.dirname, '../bin/vulcan.mjs'), 'reap', ...args],
      { encoding: 'utf8', env: { PATH: '/nonexistent', HOME: home, VULCAN_CODE_ROOT: home } }
    );
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, message);
  }
});

test('a deferred repo asked for by name keeps its audit-only mode', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-reap-reg-')), 'gods.yaml');
  const entry = '{name: x, repo: acme/client, phase: deferred, fleet: audit-only}';
  fs.writeFileSync(file, `gods:\n  - ${entry}\n`);
  const [r] = resolveFleetRepos({ repos: 'acme/client', godsYaml: file, codeRoot: '/nonexistent' });
  assert.equal(r.fleet, 'audit-only');
});

test('a deferred row never hides an audit-only row for the same repo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-reap-reg-'));
  const file = path.join(dir, 'pantheon.gods.yaml');
  const mode = () =>
    resolveFleetRepos({ repos: 'acme/client', godsYaml: file, codeRoot: dir })[0].fleet;
  const deferred = '  - {name: x, repo: acme/client, phase: deferred}\n';
  fs.writeFileSync(
    file,
    `gods:\n${deferred}  - {name: y, repo: acme/client, phase: building, fleet: audit-only}\n`
  );
  assert.equal(mode(), 'audit-only');
  fs.writeFileSync(file, `gods:\n${deferred}`);
  fs.writeFileSync(
    path.join(dir, 'pantheon.client-repos.yaml'),
    'clients:\n  acme:\n    - {name: client, source: acme/client}\n'
  );
  assert.equal(mode(), 'audit-only');
});
