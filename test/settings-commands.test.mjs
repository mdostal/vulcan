// vs-03 (PANT-3948): every command reads merged settings, once, and says which.
//
// The scenario goldens (test/goldens.test.mjs) split the top-level `settings`
// key off JSON stdout; these tests assert it, the runs.jsonl record, the
// single load and that an owner file changes what provision pushes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS, runScenarioWithSettings } from './helpers/golden-scenarios.mjs';
import { provenance, shippedSettings } from '../lib/settings.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const scenario = (name) => SCENARIOS.find((s) => s.name === name);
const OURS = provenance(shippedSettings('ours'));
// vs-10: the scenario harness runs on VULCAN_SETTINGS_SET=ours, as Pantheon's
// dispatcher does; changing commands refuse with no owner file and no set.
const SET_SOURCE = 'shipped:ours (VULCAN_SETTINGS_SET)';
const OURS_SET = provenance(shippedSettings('ours', { source: SET_SOURCE }));
const NO_SET = { VULCAN_SETTINGS_SET: '' };
const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-vs03-'));

// The JSON-printing report-only scenario per settings-reading command (nurse
// always changes something, so it runs on the explicit set).
const JSON_SCENARIOS = {
  provision: 'provision-dry',
  import: 'import-verify-only',
  baseline: 'baseline-report',
  maintain: 'maintain',
  nurse: 'nurse',
  fleet: 'fleet'
};

test('vs-03 with no owner file the JSON result says shipped:ours (no owner file)', async () => {
  assert.equal(OURS.source, 'shipped:ours (no owner file)');
  assert.deepEqual(OURS.overrides, []);
  for (const [command, name] of Object.entries(JSON_SCENARIOS)) {
    if (command === 'import') continue; // import prints text; its report is below
    const changing = command === 'nurse';
    const { settings } = await runScenarioWithSettings(scenario(name), {
      extraEnv: changing ? {} : NO_SET
    });
    assert.deepEqual(settings, changing ? OURS_SET : OURS, command);
    assert.deepEqual(Object.keys(settings).sort(), [
      'base',
      'overrides',
      'schema_version',
      'sha256',
      'source'
    ]);
  }
});

test('vs-03 the runs.jsonl record of each command carries settings provenance', async () => {
  for (const name of [
    'provision-kickoff',
    'import',
    'baseline-report',
    'maintain',
    'nurse',
    'fleet'
  ]) {
    const home = tmpdir();
    try {
      const { golden } = await runScenarioWithSettings(scenario(name), {
        extraEnv: { VULCAN_HOME: home }
      });
      // A drifted repo exits 1 (maintain, baseline-report); the run is still logged.
      assert.equal(golden.signal, undefined, name);
      const lines = fs.readFileSync(path.join(home, 'runs.jsonl'), 'utf8').trim().split('\n');
      assert.ok(lines.length >= 1, name);
      for (const line of lines) assert.deepEqual(JSON.parse(line).settings, OURS_SET, name);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
});

test('vs-03 kickoff records settings provenance in its result and run log', () => {
  const root = tmpdir();
  try {
    const code = path.join(root, 'code');
    const home = path.join(root, 'vhome');
    fs.mkdirSync(path.join(code, 'widget', '.pHive'), { recursive: true });
    fs.mkdirSync(home);
    fs.writeFileSync(
      path.join(code, 'widget', '.pHive', 'project-profile.yaml'),
      'north_star:\n  goal: g\n  audience: a\n  expected_scale: s\n  pain_points: p\n'
    );
    const env = { ...process.env, HOME: root, VULCAN_HOME: home, VULCAN_SETTINGS_TRACE: '1' };
    for (const k of Object.keys(env)) {
      if (k.startsWith('VULCAN_') && !['VULCAN_HOME', 'VULCAN_SETTINGS_TRACE'].includes(k))
        delete env[k];
    }
    // vs-10: kickoff writes the profile, so it needs an explicit set (S-31).
    env.VULCAN_SETTINGS_SET = 'ours';
    const r = spawnSync(
      process.execPath,
      [
        path.join(ROOT, 'bin', 'vulcan.mjs'),
        'kickoff',
        'acme/widget',
        '--json',
        '--code-root',
        code
      ],
      { env, input: '', encoding: 'utf8' }
    );
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).settings, OURS_SET);
    assert.equal(r.stderr.match(/vulcan: settings loaded/g).length, 1);
    const rec = JSON.parse(fs.readFileSync(path.join(home, 'runs.jsonl'), 'utf8').trim());
    assert.equal(rec.command, 'kickoff');
    assert.deepEqual(rec.settings, OURS_SET);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('vs-03 loadSettings runs exactly once per run', async () => {
  for (const name of [
    'provision-kickoff',
    'import',
    'baseline-apply',
    'maintain-fix',
    'nurse-kickoff-pantheon-home',
    'fleet-apply'
  ]) {
    const { stderr } = await runScenarioWithSettings(scenario(name), {
      extraEnv: { VULCAN_SETTINGS_TRACE: '1' }
    });
    const loads = stderr.split('\n').filter((l) => l.startsWith('vulcan: settings loaded'));
    assert.deepEqual(loads, [`vulcan: settings loaded (${SET_SOURCE})`], name);
  }
});

test('vs-03 an owner file with branch_strategy per-epic makes provision --kickoff push per-epic', async () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, 'settings.yaml');
    fs.writeFileSync(
      file,
      [
        'schema_version: 1',
        'base: ours',
        'layers:',
        '  git:',
        '    choice: dev-then-main-merge',
        '    strictness: required',
        '    why: Epic branches for this owner.',
        '    details:',
        '      default_pr_base: dev',
        '      branch_strategy: per-epic',
        ''
      ].join('\n')
    );
    const { golden, settings } = await runScenarioWithSettings(scenario('provision-kickoff'), {
      extraEnv: { VULCAN_SETTINGS: file }
    });
    assert.equal(golden.exit, 0, golden.stderr);
    assert.equal(settings.source, file);
    assert.equal(settings.base, 'ours');
    const pushed = JSON.stringify(golden.pushes ?? golden);
    assert.match(pushed, /branch_strategy: per-epic/);
    assert.doesNotMatch(pushed, /branch_strategy: per-story/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('vs-03 no module outside lib/settings.mjs parses settings; only the CLI loads them', () => {
  const files = [
    ...fs.readdirSync(path.join(ROOT, 'lib')).map((f) => path.join('lib', f)),
    ...fs.readdirSync(path.join(ROOT, 'bin')).map((f) => path.join('bin', f))
  ].filter((f) => f.endsWith('.mjs'));
  for (const rel of files) {
    if (rel === path.join('lib', 'settings.mjs')) continue;
    // Code only: doc comments may name the functions.
    const src = fs
      .readFileSync(path.join(ROOT, rel), 'utf8')
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join('\n');
    for (const name of [
      'parseSettingsText',
      'loadShippedSet',
      'mergeSettings',
      'validateSettings'
    ]) {
      assert.ok(!new RegExp(`\\b${name}\\s*\\(`).test(src), `${rel} calls ${name}`);
    }
    const loads = (src.match(/\bloadSettings\s*\(/g) || []).length;
    if (rel === path.join('bin', 'vulcan.mjs'))
      assert.equal(loads, 2, rel); // runSettings + `settings`
    else assert.equal(loads, 0, `${rel} calls loadSettings`);
  }
});
