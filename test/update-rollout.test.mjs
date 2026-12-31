import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateRollout } from '../lib/update-rollout.mjs';

const row = (slug, extra = {}) => ({
  slug,
  mode: 'managed',
  status: 'ok',
  update: {
    state: 'fail',
    checks: [
      { check: 'update.manifest', state: 'fail' },
      { check: 'update.lag', state: 'unknown' },
      { check: 'update.config', state: 'pass' }
    ]
  },
  ...extra
});
const ok = (value) => ({ code: 0, stdout: JSON.stringify(value) });

test('preview, file and repeat using paginated issues, independently of baseline drift', () => {
  const report = {
    results: [
      row('org/app'),
      row('org/lib', { update: { state: 'exempt', reason: 'library', checks: [] } }),
      row('org/client', { mode: 'audit-only' }),
      row('org/offline', { status: 'error' }),
      row('org/healthy', { status: 'drift', update: { state: 'pass', checks: [] } }),
      row('org/unverified', { update: { state: 'unknown', checks: [] } })
    ]
  };
  const issues = [];
  const run = (command, args, { input }) => {
    assert.equal(command, 'gh');
    assert.equal(args[0], 'api');
    if (!input) {
      assert.deepEqual(args.slice(1), [
        'repos/org/app/issues?state=open&per_page=100',
        '--paginate',
        '--slurp'
      ]);
      return ok([[{ ...issues[0], pull_request: {} }], issues]);
    }
    assert.equal(args[1], 'repos/org/app/issues');
    const issue = { number: 23, ...JSON.parse(input) };
    issues.push(issue);
    return ok(issue);
  };
  assert.match(updateRollout(report, { run }), /Would file/);
  assert.equal(issues.length, 0);
  const first = updateRollout(report, { run, file: true });
  assert.equal(updateRollout(report, { run, file: true }), first);
  assert.equal(issues.length, 1);
  assert.match(issues[0].body, /vulcan\/issues\/3\b/);
  assert.match(issues[0].body, /docs\/self-update.md/);
  assert.match(issues[0].body, /update.manifest/);
  assert.doesNotMatch(issues[0].body, /update.lag|update.config/);
  assert.match(first, /org\/app\/issues\/23/);
  assert.match(first, /org\/lib .*exempt/);
  assert.equal(first.split('\n').length, 8);
});

test('GigRadar uses #667 and requires links before accepting it', () => {
  const report = { results: [row('mdostal/gigradar')] };
  const issue = { number: 667 };
  const run = (_, args, { input }) => {
    assert.equal(input, undefined);
    return ok([[issue]]);
  };
  assert.throws(() => updateRollout(report, { run, file: true }), /Add the tracker/);
  issue.body =
    'https://github.com/mdostal/vulcan/issues/3 https://github.com/mdostal/vulcan/blob/dev/docs/self-update.md';
  assert.match(updateRollout(report, { run, file: true }), /gigradar\/issues\/667/);
  issue.body = issue.body.replace('issues/3', 'issues/64'); // filed before the public release
  assert.match(updateRollout(report, { run, file: true }), /gigradar\/issues\/667/);
  issue.body = issue.body.replace('issues/64', 'issues/33');
  assert.throws(() => updateRollout(report, { run, file: true }), /Add the tracker/);
  issue.body = null;
  assert.throws(() => updateRollout(report, { run, file: true }), /Add the tracker/);
});

test('do not file on failed lookup, duplicate matches or duplicate input', () => {
  const report = { results: [row('a/b')] };
  const file = true;
  assert.throws(
    () => updateRollout(report, { file, run: () => ({ code: 1, stderr: 'rate limited' }) }),
    /rate limited/
  );
  const issue = { body: '<!-- vulcan:product-self-update:v1 -->' };
  assert.throws(() => updateRollout(report, { file, run: () => ok([[issue, issue]]) }), /Multiple/);
  report.results.push(row('A/B'));
  assert.throws(() => updateRollout(report, { file, run: () => assert.fail() }), /repeated/);
});
