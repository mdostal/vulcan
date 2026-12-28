// PANT-3801: the working branch -> main promotion audit.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADVISORY_CHECKS,
  DEFAULT_THRESHOLDS,
  PROMOTION_MERGE,
  checkPromotion,
  promotionPolicy
} from '../lib/promotion.mjs';

const SLUG = 'acme/widget';
const NOW = new Date('2026-12-28T12:00:00Z');
const HEAD = 'a'.repeat(40);
const daysAgo = (n) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

/** A gh runner over an in-memory GitHub; every call is recorded. */
function fakeGh(over = {}) {
  const gh = {
    defaultBranch: 'main',
    branches: ['main', 'dev'],
    heads: { dev: HEAD },
    lag: { ahead_by: 0, behind_by: 0, oldest: null },
    pulls: [],
    pullsFail: false,
    ...over
  };
  const calls = [];
  const ok = (stdout) => ({ code: 0, stdout, stderr: '' });
  const notFound = { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    const p = args[1];
    if (p === `repos/${SLUG}` && args[3] === '.default_branch') return ok(`${gh.defaultBranch}\n`);
    if (p.startsWith(`repos/${SLUG}/pulls?state=open&base=main`)) {
      return gh.pullsFail
        ? { code: 1, stdout: '', stderr: 'HTTP 403: rate limited' }
        : ok(JSON.stringify(gh.pulls));
    }
    if (p.startsWith(`repos/${SLUG}/branches/`)) {
      const b = p.split('/branches/')[1];
      return gh.branches.includes(b) ? ok(`${gh.heads[b] ?? 'f'.repeat(40)}\n`) : notFound;
    }
    if (p.startsWith(`repos/${SLUG}/compare/`)) {
      return gh.branches.includes('main') ? ok(JSON.stringify(gh.lag)) : notFound;
    }
    throw new Error(`unexpected run: ${cmd} ${args.join(' ')}`);
  };
  return { run, calls, gh };
}

const policy = (entry, { host = false } = {}) =>
  promotionPolicy({
    ok: true,
    baseBranch: 'dev',
    entry: host ? undefined : entry,
    hostEntry: host ? entry : undefined
  });
const registered = policy({
  name: 'widget',
  repo: SLUG,
  working_branch: 'dev',
  human_merge: false
});
const checks = (r) => r.findings.map((f) => f.check);
const promoPr = (o = {}) => ({
  number: 40,
  head: 'promo/2026-12-27',
  sha: HEAD,
  created_at: daysAgo(1),
  url: 'https://github.com/acme/widget/pull/40',
  title: 'Promote dev to main (2026-12-27)',
  ...o
});

test('policy is read from the registry entry, never guessed', () => {
  assert.deepEqual(registered, {
    source: 'pantheon-v2 dev:pantheon.gods.yaml',
    registered: true,
    entryKind: 'god',
    workingBranch: 'dev',
    humanMerge: false,
    promotionMerge: PROMOTION_MERGE
  });
  assert.equal(PROMOTION_MERGE.mode, 'human');
  const development = policy({ repo: SLUG, working_branch: 'development', human_merge: true });
  assert.equal(development.workingBranch, 'development');
  assert.equal(development.humanMerge, true);
  // No entry: nothing is assumed, not even `dev`.
  const none = promotionPolicy({ ok: true, baseBranch: 'dev' });
  assert.equal(none.registered, false);
  assert.equal(none.workingBranch, null);
  assert.equal(none.humanMerge, null);
});

test('the host (pantheon-v2) entry counts as registered', () => {
  const host = policy({ repo: SLUG, working_branch: 'dev' }, { host: true });
  assert.equal(host.entryKind, 'host');
  assert.equal(host.workingBranch, 'dev');
});

test('covered and current: no findings, state reported', () => {
  const { run } = fakeGh();
  const r = checkPromotion(run, SLUG, registered, { now: NOW });
  assert.deepEqual(r.findings, []);
  assert.equal(r.state.defaultBranch, 'main');
  assert.equal(r.state.workingBranch, 'dev');
  assert.equal(r.state.aheadBy, 0);
  assert.deepEqual(r.state.thresholds, DEFAULT_THRESHOLDS);
});

test('ahead with a current promo/ PR is not drift (it waits on the human merge)', () => {
  const { run } = fakeGh({
    lag: { ahead_by: 3, behind_by: 0, oldest: daysAgo(2) },
    pulls: [promoPr()]
  });
  assert.deepEqual(checkPromotion(run, SLUG, registered, { now: NOW }).findings, []);
});

test('repo not in the registry: promotion-coverage', () => {
  const { run } = fakeGh();
  const r = checkPromotion(run, SLUG, promotionPolicy({ ok: true, baseBranch: 'dev' }), {
    now: NOW
  });
  assert.deepEqual(checks(r), ['promotion-coverage']);
  assert.equal(r.findings[0].actual, 'repo not in pantheon.gods.yaml');
  assert.equal(r.findings[0].fixable, false);
});

test('entry without working_branch: working-branch, and no compare is attempted', () => {
  const { run, calls } = fakeGh();
  const r = checkPromotion(run, SLUG, policy({ repo: SLUG }), { now: NOW });
  assert.deepEqual(checks(r), ['working-branch']);
  assert.equal(r.findings[0].actual, 'missing');
  assert.match(r.findings[0].detail, /never opens a promo\/ PR/);
  assert.ok(!calls.some((c) => c[2].includes('/compare/')));
});

test('working_branch: main is drift', () => {
  const { run } = fakeGh();
  const r = checkPromotion(run, SLUG, policy({ repo: SLUG, working_branch: 'main' }), { now: NOW });
  assert.deepEqual(checks(r), ['working-branch']);
  assert.equal(r.findings[0].actual, 'main');
});

test('registered working branch missing on GitHub: promotion-coverage', () => {
  const { run } = fakeGh({ branches: ['main'] });
  const r = checkPromotion(run, SLUG, registered, { now: NOW });
  assert.deepEqual(checks(r), ['promotion-coverage']);
  assert.equal(r.findings[0].actual, 'missing on GitHub');
});

test('no main branch: release-branch', () => {
  const { run } = fakeGh({ branches: ['dev'] });
  assert.deepEqual(checks(checkPromotion(run, SLUG, registered, { now: NOW })), ['release-branch']);
});

test('ahead of main with no promo/ PR open: promotion-pr', () => {
  const { run } = fakeGh({ lag: { ahead_by: 4, behind_by: 0, oldest: daysAgo(1) } });
  const r = checkPromotion(run, SLUG, registered, { now: NOW });
  assert.deepEqual(checks(r), ['promotion-pr']);
  assert.equal(r.findings[0].actual, 'none open');
});

test('main lagging by commits beyond the threshold: main-lag', () => {
  const { run } = fakeGh({
    lag: { ahead_by: 50, behind_by: 0, oldest: daysAgo(1) },
    pulls: [promoPr()]
  });
  const r = checkPromotion(run, SLUG, registered, { now: NOW });
  assert.deepEqual(checks(r), ['main-lag']);
  assert.deepEqual(r.findings[0].actual, { aheadBy: 50, oldestUnpromotedDays: 1 });
  assert.match(r.findings[0].detail, /merge promotion PR #40 \(a human step\)/);
});

test('main lagging by age beyond the threshold: main-lag; thresholds can be overridden', () => {
  const lag = { ahead_by: 2, behind_by: 0, oldest: daysAgo(20) };
  const { run } = fakeGh({ lag, pulls: [promoPr()] });
  assert.deepEqual(checks(checkPromotion(run, SLUG, registered, { now: NOW })), ['main-lag']);
  const relaxed = checkPromotion(run, SLUG, registered, {
    now: NOW,
    thresholds: { lagDays: 30 }
  });
  assert.deepEqual(relaxed.findings, []);
  assert.equal(relaxed.state.thresholds.lagCommits, DEFAULT_THRESHOLDS.lagCommits);
});

test('stale promo/ PR: behind the working branch head, or open too long', () => {
  const lag = { ahead_by: 2, behind_by: 0, oldest: daysAgo(1) };
  const behind = fakeGh({ lag, pulls: [promoPr({ sha: 'b'.repeat(40) })] });
  const r1 = checkPromotion(behind.run, SLUG, registered, { now: NOW });
  assert.deepEqual(checks(r1), ['stale-promotion-pr']);
  assert.match(r1.findings[0].actual.reasons[0], /head bbbbbbb is not dev head aaaaaaa/);

  const old = fakeGh({ lag, pulls: [promoPr({ created_at: daysAgo(9) })] });
  const r2 = checkPromotion(old.run, SLUG, registered, { now: NOW });
  assert.deepEqual(checks(r2), ['stale-promotion-pr']);
  assert.deepEqual(r2.findings[0].actual.reasons, ['open 9 days']);
});

test('two open promo/ PRs: promotion-pr asks to keep one', () => {
  const { run } = fakeGh({
    lag: { ahead_by: 1, behind_by: 0, oldest: daysAgo(1) },
    pulls: [promoPr(), promoPr({ number: 41, head: 'promo/2026-12-28' })]
  });
  const r = checkPromotion(run, SLUG, registered, { now: NOW });
  assert.deepEqual(checks(r), ['promotion-pr']);
  assert.deepEqual(r.findings[0].actual, [40, 41]);
});

test('promote.yml dev -> main PR left open: superseded-promotion-pr, report only', () => {
  const legacy = {
    number: 30,
    head: 'dev',
    sha: 'c'.repeat(40),
    created_at: daysAgo(100),
    url: 'https://github.com/acme/widget/pull/30',
    title: 'Promote dev to main'
  };
  const other = { ...legacy, number: 31, head: 'hotfix/x', url: 'u31' };
  const { run, calls } = fakeGh({
    lag: { ahead_by: 1, behind_by: 0, oldest: daysAgo(1) },
    pulls: [legacy, other, promoPr()]
  });
  const r = checkPromotion(run, SLUG, registered, { now: NOW });
  assert.deepEqual(checks(r), ['superseded-promotion-pr']);
  assert.deepEqual(r.findings[0].actual, [
    { number: 30, head: 'dev', url: 'https://github.com/acme/widget/pull/30', openDays: 100 }
  ]);
  assert.match(r.findings[0].detail, /^close: a dev -> main PR \(promote\.yml\)/);
  // Only reads: no PATCH, POST or PR close.
  assert.ok(calls.every((c) => !c.includes('-X') && c[1] !== 'pr'));
});

test('superseded PRs are still reported for an entry with no working branch (promote.yml used dev)', () => {
  const { run } = fakeGh({
    pulls: [{ number: 2, head: 'dev', sha: 'd', created_at: daysAgo(130), url: 'u2' }]
  });
  const r = checkPromotion(run, SLUG, policy({ repo: SLUG }), { now: NOW });
  assert.deepEqual(checks(r), ['working-branch', 'superseded-promotion-pr']);
});

test('a failed PR read is a finding, not "no drift"', () => {
  const { run } = fakeGh({ pullsFail: true });
  const r = checkPromotion(run, SLUG, registered, { now: NOW });
  assert.deepEqual(checks(r), ['promotion-prs']);
  assert.equal(r.findings[0].actual, 'probe failed');
});

test('state checks are advisory; registration gaps and failed reads block', () => {
  const lagging = checkPromotion(
    fakeGh({
      lag: { ahead_by: 80, behind_by: 0, oldest: daysAgo(30) },
      pulls: [promoPr({ sha: 'b'.repeat(40) }), promoPr({ number: 30, head: 'dev' })]
    }).run,
    SLUG,
    registered,
    { now: NOW }
  );
  assert.ok(lagging.findings.length >= 3, JSON.stringify(lagging.findings));
  for (const f of lagging.findings) {
    assert.ok(ADVISORY_CHECKS.has(f.check), f.check);
    assert.equal(f.advisory, true, f.check);
  }
  const blocking = [
    checkPromotion(fakeGh().run, SLUG, policy({ repo: SLUG }), { now: NOW }),
    checkPromotion(fakeGh({ branches: ['dev'] }).run, SLUG, registered, { now: NOW }),
    checkPromotion(fakeGh({ pullsFail: true }).run, SLUG, registered, { now: NOW })
  ].flatMap((r) => r.findings);
  assert.deepEqual(
    blocking.map((f) => [f.check, Boolean(f.advisory)]),
    [
      ['working-branch', false],
      ['release-branch', false],
      ['promotion-prs', false]
    ]
  );
});
