// vs-03 (PANT-3948): what commands write, read off loaded settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  desiredBranchPolicy,
  hiveRecords,
  legacyGateStepsLower,
  legacyWorkingBranch,
  ticketsAdapter
} from '../lib/layer-records.mjs';
import { hiveDefaults } from '../lib/kickoff-setup.mjs';
import { minimalHiveConfig, patchHiveConfig } from '../lib/ways-of-working.mjs';
import { DESIRED_BRANCH_POLICY } from '../lib/provision.mjs';
import { shippedSettings } from '../lib/settings.mjs';

const ours = () => structuredClone(shippedSettings('ours'));
const withLayer = (id, record) => {
  const s = ours();
  s.merged.layers[id] = record;
  return s;
};
const keys = (rows) => rows.map((r) => (r.key === null ? r.section : `${r.section}.${r.key}`));

test('ours: the full and minimal renderers read the same records; defaults unchanged', () => {
  const full = hiveDefaults({ baseBranch: 'dev' });
  assert.equal(full.length, 13);
  assert.deepEqual(hiveDefaults({ baseBranch: 'dev', settings: ours() }), full);
  const minimal = minimalHiveConfig({ defaultPrBase: 'dev' });
  for (const line of ['paths:', 'state_dir:', 'default_pr_base: dev', 'adapter: multica']) {
    assert.ok(minimal.includes(line), line);
  }
  const fullValues = new Map(full.map(([s, k, v]) => [`${s}.${k}`, v]));
  assert.equal(fullValues.get('git_flow.default_pr_base'), 'dev');
  assert.equal(fullValues.get('task_tracking.adapter'), 'multica');
  assert.equal(fullValues.get('git_flow.branch_strategy'), 'per-story');
});

test('ours: branch policy equals DESIRED_BRANCH_POLICY (same keys, same order)', () => {
  assert.deepEqual(desiredBranchPolicy(), DESIRED_BRANCH_POLICY);
  assert.deepEqual(Object.keys(desiredBranchPolicy()), Object.keys(DESIRED_BRANCH_POLICY));
});

test('§6.1: required and preferred write; allowed, off and not_chosen write nothing new', () => {
  const git = shippedSettings('ours').merged.layers.git;
  for (const strictness of ['required', 'preferred']) {
    const s = withLayer('git', { ...git, strictness });
    assert.ok(keys(hiveRecords(s, {})).includes('git_flow.branch_strategy'), strictness);
    assert.deepEqual(desiredBranchPolicy(s), DESIRED_BRANCH_POLICY);
  }
  for (const record of [
    { ...git, strictness: 'allowed' },
    { ...git, strictness: 'off' },
    { not_chosen: true }
  ]) {
    const s = withLayer('git', record);
    const k = keys(hiveRecords(s, {}));
    assert.ok(!k.includes('git_flow.branch_strategy'));
    assert.ok(!k.includes('git_flow.default_pr_base'));
    assert.equal(desiredBranchPolicy(s), null);
  }
  const tests = shippedSettings('ours').merged.layers.tests;
  for (const record of [{ ...tests, strictness: 'allowed' }, { not_chosen: true }]) {
    const k = keys(hiveRecords(withLayer('tests', record), { methodology: 'tdd' }));
    assert.ok(!k.includes('execution.default_methodology'));
  }
});

test('plain: tickets not chosen adds no adapter and no finding', () => {
  const plain = shippedSettings('plain');
  assert.equal(ticketsAdapter(plain), null);
  const text = 'schema_version: "1.2"\ntask_tracking:\n  adapter: null\n';
  assert.deepEqual(patchHiveConfig(text, { settings: plain }), { changed: false, content: text });
  assert.ok(!minimalHiveConfig({ settings: plain }).includes('adapter'));
  assert.equal(ticketsAdapter(), 'multica');
  assert.equal(patchHiveConfig(text).changed, true);
});

test('S-8: a legacy working_branch main cannot lower the required git layer', () => {
  const r = legacyWorkingBranch(undefined, 'main');
  assert.equal(r.branch, null);
  assert.match(r.ignored, /ignored/);
  assert.deepEqual(legacyWorkingBranch(undefined, 'development'), {
    branch: 'development',
    ignored: null
  });
  // Plain's git layer is only preferred: the registry's main stands.
  assert.deepEqual(legacyWorkingBranch(shippedSettings('plain'), 'main'), {
    branch: 'main',
    ignored: null
  });
});

test('S-8: gate_steps without verify lower the required merge gate', () => {
  assert.match(
    legacyGateStepsLower(undefined, [{ step: 'lint', command: 'npm run lint' }]),
    /verify/
  );
  assert.equal(
    legacyGateStepsLower(undefined, [{ step: 'verify', command: 'scripts/verify' }]),
    null
  );
  assert.equal(
    legacyGateStepsLower(undefined, [{ step: 'all', command: './scripts/verify --fast' }]),
    null
  );
  const gate = shippedSettings('ours').merged.layers.merge_gate;
  const preferred = withLayer('merge_gate', { ...gate, strictness: 'preferred' });
  assert.equal(legacyGateStepsLower(preferred, [{ step: 'lint', command: 'x' }]), null);
});
