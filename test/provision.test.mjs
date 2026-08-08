import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSlug,
  parseSlug,
  sshUrl,
  localPathFor,
  metaEntryYaml,
  metaHasRepo,
  planProvision
} from '../lib/provision.mjs';

test('normalizeSlug strips git url forms', () => {
  assert.equal(normalizeSlug('git@github.com:mdostal/money-lab.git'), 'mdostal/money-lab');
  assert.equal(normalizeSlug('https://github.com/mdostal/money-lab'), 'mdostal/money-lab');
  assert.equal(normalizeSlug('mdostal/money-lab/'), 'mdostal/money-lab');
});

test('parseSlug splits owner/repo and rejects garbage', () => {
  assert.deepEqual(parseSlug('mdostal/vulcan'), {
    owner: 'mdostal',
    repo: 'vulcan',
    slug: 'mdostal/vulcan'
  });
  assert.throws(() => parseSlug('not-a-slug'));
});

test('sshUrl / localPathFor build canonical targets', () => {
  assert.equal(sshUrl('mdostal/x'), 'git@github.com:mdostal/x.git');
  assert.equal(localPathFor('x', '/code'), '/code/x');
});

test('metaEntryYaml + metaHasRepo round-trip', () => {
  const y = metaEntryYaml('mdostal/newrepo', { description: 'test repo' });
  assert.match(y, /- name: newrepo/);
  assert.match(y, /url: git@github.com:mdostal\/newrepo.git/);
  assert.match(y, /work_in: true/);
  assert.ok(metaHasRepo(y, 'mdostal/newrepo'));
  assert.ok(!metaHasRepo(y, 'mdostal/other'));
});

test('planProvision: greenfield empty repo gets full plan incl seed', () => {
  const steps = planProvision({
    repoExists: false,
    hasDefaultBranch: false,
    hasLocalCheckout: false,
    inMulticaRegistry: false,
    inMeta: false
  }).map((p) => p.step);
  assert.deepEqual(steps, [
    'create-github-repo',
    'seed-default-branch',
    'clone-local',
    'register-multica',
    'record-meta'
  ]);
});

test('planProvision: fully-provisioned repo only refreshes', () => {
  const steps = planProvision({
    repoExists: true,
    hasDefaultBranch: true,
    hasLocalCheckout: true,
    inMulticaRegistry: true,
    inMeta: true
  }).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
});

test('planProvision: existing empty repo (money-lab case) seeds branch + registers', () => {
  // money-lab: exists on GitHub but empty (no default branch) -> the PAN-6605 blocker.
  const steps = planProvision({
    repoExists: true,
    hasDefaultBranch: false,
    hasLocalCheckout: false,
    inMulticaRegistry: false,
    inMeta: false
  }).map((p) => p.step);
  assert.deepEqual(steps, [
    'seed-default-branch',
    'clone-local',
    'register-multica',
    'record-meta'
  ]);
});

test('planProvision: --no-seed skips seeding (safe wiring-only mode)', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: false,
      hasLocalCheckout: true,
      inMulticaRegistry: false,
      inMeta: true
    },
    { noSeed: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'register-multica']);
});

test('planProvision: --kickoff appends hive wiring', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasLocalCheckout: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { kickoff: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'hive-wiring']);
});
