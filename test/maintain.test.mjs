import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkDrift, maintain, formatMaintainReport } from '../lib/maintain.mjs';
import {
  CANONICAL_WORKFLOWS_DIR,
  CI_SCAFFOLD_BRANCH,
  CI_SCAFFOLD_FILES,
  DESIRED_BRANCH_POLICY
} from '../lib/provision.mjs';

const SLUG = 'acme/widget';
const canonical = (name) => fs.readFileSync(path.join(CANONICAL_WORKFLOWS_DIR, name), 'utf8');

/**
 * A fake gh/git runner over an in-memory remote. Reads answer from `remote`;
 * the writes the --fix steps make (dev push, settings PATCH, scaffold PR)
 * update it, so the post-fix re-check sees their effect. A scaffold PR is
 * opened, not merged, so its workflows stay missing on dev.
 */
function fakeRemote(overrides = {}) {
  const remote = {
    repoExists: true,
    branches: ['main', 'dev'],
    settings: { ...DESIRED_BRANCH_POLICY },
    workflows: Object.fromEntries(CI_SCAFFOLD_FILES.map((n) => [n, canonical(n)])),
    ...overrides
  };
  const calls = [];
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const notFound = { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
  const run = (cmd, args = []) => {
    calls.push([cmd, ...args]);
    const a = args.join(' ');
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return remote.repoExists ? ok('{"name":"widget"}') : notFound;
    }
    if (cmd === 'gh' && a === `api repos/${SLUG}/branches`) {
      return ok(JSON.stringify(remote.branches.map((name) => ({ name }))));
    }
    if (cmd === 'gh' && args[1] === `repos/${SLUG}` && args[2] === '-X') {
      for (let i = 3; i < args.length; i++) {
        if (args[i] === '-f') {
          const [k, v] = args[++i].split('=');
          remote.settings[k] = v === 'true';
        }
      }
      return ok('{}');
    }
    if (cmd === 'gh' && args[1] === `repos/${SLUG}` && args[2] === '--jq') {
      return ok(JSON.stringify(remote.settings));
    }
    const wf = args[1]?.match(/contents\/\.github\/workflows\/([^?]+)\?ref=dev$/);
    if (cmd === 'gh' && wf) {
      const text = remote.branches.includes('dev') ? remote.workflows[wf[1]] : undefined;
      return text === undefined ? notFound : ok(Buffer.from(text).toString('base64') + '\n');
    }
    if (cmd === 'gh' && a.startsWith('pr list')) return ok('[]');
    if (cmd === 'gh' && a.startsWith('pr create'))
      return ok('https://github.com/acme/widget/pull/7\n');
    if (cmd === 'git' && args.includes('ls-remote')) return { code: 2, stdout: '', stderr: '' };
    if (cmd === 'git' && args.includes('push') && args.includes('dev')) {
      if (!remote.branches.includes('dev')) remote.branches.push('dev');
      return ok();
    }
    if (cmd === 'git') return ok();
    throw new Error(`unexpected run: ${cmd} ${a}`);
  };
  return { remote, calls, run };
}

const isWrite = (c) =>
  (c[0] === 'git' && (c.includes('push') || c.includes('clone'))) ||
  (c[0] === 'gh' && (c.includes('PATCH') || (c[1] === 'pr' && c[2] === 'create')));
const checks = (findings) => findings.map((f) => f.check);

test('no drift: ok, no findings, nothing written', () => {
  const { run, calls } = fakeRemote();
  const rep = maintain(SLUG, { run });
  assert.equal(rep.ok, true);
  assert.deepEqual(rep.findings, []);
  assert.equal(calls.filter(isWrite).length, 0);
  assert.match(formatMaintainReport(rep), /no drift/);
});

test('missing dev branch: dev-branch finding, and the CI workflows read as missing there', () => {
  const { run, calls } = fakeRemote({ branches: ['main'] });
  const rep = maintain(SLUG, { run });
  assert.equal(rep.ok, false);
  assert.deepEqual(checks(rep.findings), [
    'dev-branch',
    'ci-workflow:ci.yml',
    'ci-workflow:promote.yml'
  ]);
  const dev = rep.findings[0];
  assert.deepEqual(
    { expected: dev.expected, actual: dev.actual, fixable: dev.fixable, step: dev.step },
    { expected: 'present', actual: 'missing', fixable: true, step: 'seed-dev-branch' }
  );
  assert.equal(calls.filter(isWrite).length, 0, 'report-only must not write');
});

test('protection off: one finding per drifted merge-button setting', () => {
  const { run } = fakeRemote({
    settings: { ...DESIRED_BRANCH_POLICY, allow_squash_merge: true, allow_rebase_merge: true }
  });
  const { findings } = checkDrift(SLUG, { run });
  assert.deepEqual(checks(findings), [
    'branch-policy.allow_rebase_merge',
    'branch-policy.allow_squash_merge'
  ]);
  for (const f of findings) {
    assert.equal(f.expected, false);
    assert.equal(f.actual, true);
    assert.equal(f.fixable, true);
    assert.equal(f.step, 'configure-branch-policy');
  }
});

test('missing CI workflow: reported as missing and fixable', () => {
  const { run, remote } = fakeRemote();
  delete remote.workflows['promote.yml'];
  const { findings } = checkDrift(SLUG, { run });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].check, 'ci-workflow:promote.yml');
  assert.equal(findings[0].actual, 'missing');
  assert.equal(findings[0].fixable, true);
  assert.equal(findings[0].step, 'scaffold-ci-workflows');
});

test('modified CI workflow: reported as modified, not fixable', () => {
  const { run, remote } = fakeRemote();
  remote.workflows['ci.yml'] = canonical('ci.yml') + '\n# local tweak\n';
  const { findings } = checkDrift(SLUG, { run });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].check, 'ci-workflow:ci.yml');
  assert.equal(findings[0].actual, 'modified');
  assert.equal(findings[0].fixable, false);
});

test('CRLF line endings alone are not drift', () => {
  const { run, remote } = fakeRemote();
  remote.workflows['ci.yml'] = canonical('ci.yml').replace(/\n/g, '\r\n');
  assert.deepEqual(checkDrift(SLUG, { run }).findings, []);
});

test('missing repo: single unfixable finding, no further probes', () => {
  const { run, calls } = fakeRemote({ repoExists: false });
  const { findings } = checkDrift(SLUG, { run });
  assert.deepEqual(checks(findings), ['repo']);
  assert.equal(findings[0].fixable, false);
  assert.equal(calls.length, 1);
});

test('--fix runs only the drifted step (policy only)', () => {
  const { run, calls } = fakeRemote({
    settings: { ...DESIRED_BRANCH_POLICY, allow_squash_merge: true }
  });
  const rep = maintain(SLUG, { run, fix: true });
  assert.deepEqual(
    rep.fixes.map((f) => f.step),
    ['configure-branch-policy']
  );
  assert.ok(rep.fixes[0].ok);
  const writes = calls.filter(isWrite);
  assert.equal(writes.length, 1);
  assert.ok(writes[0].includes('PATCH'));
  assert.deepEqual(rep.remaining, []);
  assert.equal(rep.ok, true);
});

test('--fix with dev missing: seeds dev, then scaffolds CI; policy untouched', () => {
  const { run, calls, remote } = fakeRemote({ branches: ['main'], workflows: {} });
  const rep = maintain(SLUG, { run, fix: true });
  assert.deepEqual(
    rep.fixes.map((f) => f.step),
    ['seed-dev-branch', 'scaffold-ci-workflows']
  );
  assert.ok(rep.fixes.every((f) => f.ok));
  assert.ok(remote.branches.includes('dev'));
  assert.equal(calls.filter((c) => c.includes('PATCH')).length, 0);
  assert.ok(
    calls.some((c) => c[0] === 'gh' && c[2] === 'create' && c.includes(CI_SCAFFOLD_BRANCH)),
    'scaffold PR opened'
  );
  // The scaffold PR isn't merged yet, so the workflows are still drift.
  assert.equal(rep.fixes[1].prUrl, 'https://github.com/acme/widget/pull/7');
  assert.deepEqual(checks(rep.remaining), ['ci-workflow:ci.yml', 'ci-workflow:promote.yml']);
  assert.equal(rep.ok, false);
});

test('--fix leaves a modified workflow alone', () => {
  const { run, calls, remote } = fakeRemote();
  remote.workflows['ci.yml'] = 'name: custom\n';
  const rep = maintain(SLUG, { run, fix: true });
  assert.deepEqual(rep.fixes, []);
  assert.equal(calls.filter(isWrite).length, 0);
  assert.deepEqual(checks(rep.remaining), ['ci-workflow:ci.yml']);
  assert.equal(rep.ok, false);
});
