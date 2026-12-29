// vs-10 (PANT-3955): the container reads a read-only owner file and changing
// commands fail closed without one (S-30 to S-33, S-12).
//
// The scenario worlds (test/helpers/golden-scenarios.mjs) put recording fakes
// for gh, git and multica on PATH, so "refuses before the first call" is
// checked as "the fakes recorded nothing".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS, runScenarioWithSettings } from './helpers/golden-scenarios.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'vulcan.mjs');
const scenario = (name) => {
  const s = SCENARIOS.find((x) => x.name === name);
  assert.ok(s, `scenario ${name}`);
  return s;
};
// No owner file, and no explicit set: the harness defaults VULCAN_SETTINGS_SET
// to ours, so clear it. VULCAN_SETTINGS points at a file that isn't there, so
// both candidates show up in the error.
const missingOwner = (extra = {}) => ({
  VULCAN_SETTINGS_SET: '',
  VULCAN_SETTINGS: '/etc/vulcan/settings.yaml',
  ...extra
});

// Each changing run the story names, plus fleet --apply (it runs maintain --fix).
const CHANGING = [
  'provision-kickoff',
  'import',
  'import-kickoff',
  'baseline-apply',
  'maintain-fix',
  'nurse',
  'nurse-kickoff-pantheon-home',
  'fleet-apply'
];

test('S-30 no owner file and no set: every changing command exits non-zero before any gh, git or multica call', async () => {
  for (const name of CHANGING) {
    const r = await runScenarioWithSettings(scenario(name), { extraEnv: missingOwner() });
    assert.notEqual(r.code, 0, `${name} exit`);
    assert.deepEqual(r.records, [], `${name} made calls: ${JSON.stringify(r.records.slice(0, 2))}`);
    assert.match(r.stderr, /no owner settings file \(tried /, name);
    // The error names both paths tried.
    assert.ok(r.stderr.includes('/etc/vulcan/settings.yaml'), `${name}: ${r.stderr}`);
    assert.match(r.stderr, /\.vulcan\/settings\.yaml/, name);
    assert.match(r.stderr, /VULCAN_SETTINGS_SET=ours\|plain/, name);
  }
});

test('S-30 the same runs do make calls once a set is given (the zero-call check is not vacuous)', async () => {
  for (const name of ['maintain-fix', 'nurse']) {
    const r = await runScenarioWithSettings(scenario(name), {
      extraEnv: missingOwner({ VULCAN_SETTINGS_SET: 'ours' })
    });
    assert.ok(r.records.length > 0, name);
  }
});

test('S-30 provision --json refusal still prints one JSON document with ok: false', async () => {
  const r = await runScenarioWithSettings(
    { name: 'provision-json', setup: (f) => ({ args: ['provision', 'mdostal/newrepo', '--json', '--code-root', path.join(f.root, 'code')] }) },
    { extraEnv: missingOwner() }
  );
  assert.equal(r.code, 1);
  assert.deepEqual(r.records, []);
  const doc = JSON.parse(r.stdout.trim());
  assert.equal(doc.ok, false);
  assert.equal(doc.command, 'provision');
  assert.match(doc.error, /no owner settings file \(tried /);
});

test('S-30 kickoff with no owner file refuses and writes no profile', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-vs10-'));
  try {
    const code = path.join(root, 'code');
    const home = path.join(root, 'vhome');
    fs.mkdirSync(path.join(code, 'widget'), { recursive: true });
    const env = { ...process.env, HOME: root, VULCAN_HOME: home };
    for (const k of Object.keys(env)) if (k.startsWith('VULCAN_') && k !== 'VULCAN_HOME') delete env[k];
    const r = spawnSync(process.execPath, [BIN, 'kickoff', 'acme/widget', '--code-root', code], {
      env,
      input: 'g\na\ns\np\n',
      encoding: 'utf8'
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /no owner settings file \(tried /);
    assert.ok(r.stderr.includes(path.join(home, 'settings.yaml')), r.stderr);
    assert.ok(!fs.existsSync(path.join(code, 'widget', '.pHive')), 'no profile written');
    assert.ok(!fs.existsSync(path.join(home, 'runs.jsonl')), 'no run logged');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Report-only runs and --dry, with no owner file: they continue on shipped ours.
const REPORT_ONLY = [
  ['provision-dry', []],
  ['baseline-report', []],
  ['maintain', []],
  ['fleet', []],
  ['nurse', ['--dry']]
];

test('S-30 report-only commands and --dry continue with settings source shipped:ours (no owner file)', async () => {
  for (const [name, extraArgs] of REPORT_ONLY) {
    const r = await runScenarioWithSettings(scenario(name), { extraEnv: missingOwner(), extraArgs });
    assert.doesNotMatch(r.stderr, /no owner settings file/, name);
    assert.ok(r.settings, `${name} printed settings provenance`);
    assert.equal(r.settings.source, 'shipped:ours (no owner file)', name);
    assert.equal(r.settings.base, 'ours', name);
  }
});

test('S-30 import --verify-only continues and its run log says shipped:ours (no owner file)', async () => {
  const vhome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-vs10-home-'));
  try {
    const r = await runScenarioWithSettings(scenario('import-verify-only'), {
      extraEnv: missingOwner({ VULCAN_HOME: vhome })
    });
    assert.equal(r.code, 0, r.stderr);
    const rec = JSON.parse(fs.readFileSync(path.join(vhome, 'runs.jsonl'), 'utf8').trim());
    assert.equal(rec.settings.source, 'shipped:ours (no owner file)');
  } finally {
    fs.rmSync(vhome, { recursive: true, force: true });
  }
});

test('S-31 VULCAN_SETTINGS_SET=plain lets a changing command run on plain and records it', async () => {
  const r = await runScenarioWithSettings(scenario('maintain-fix'), {
    extraEnv: missingOwner({ VULCAN_SETTINGS_SET: 'plain' })
  });
  assert.ok(r.records.length > 0, 'it ran');
  assert.equal(r.settings.source, 'shipped:plain (VULCAN_SETTINGS_SET)');
});

test('S-31 --settings-set plain lets a changing command run on plain and records the flag', async () => {
  const vhome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-vs10-home-'));
  try {
    const r = await runScenarioWithSettings(scenario('nurse'), {
      extraEnv: missingOwner({ VULCAN_HOME: vhome }),
      extraArgs: ['--settings-set', 'plain']
    });
    assert.ok(r.records.length > 0, 'it ran');
    assert.equal(r.settings.source, 'shipped:plain (--settings-set)');
    const rec = JSON.parse(fs.readFileSync(path.join(vhome, 'runs.jsonl'), 'utf8').trim().split('\n').pop());
    assert.equal(rec.settings.source, 'shipped:plain (--settings-set)');
  } finally {
    fs.rmSync(vhome, { recursive: true, force: true });
  }
});

test('S-31 an unknown set name is refused before any call', async () => {
  for (const extra of [{ extraEnv: missingOwner({ VULCAN_SETTINGS_SET: 'mine' }) }, { extraEnv: missingOwner(), extraArgs: ['--settings-set', 'mine'] }]) {
    const r = await runScenarioWithSettings(scenario('maintain-fix'), extra);
    assert.notEqual(r.code, 0);
    assert.deepEqual(r.records, []);
    assert.match(r.stderr, /(VULCAN_SETTINGS_SET|--settings-set) must be one of ours, plain/);
  }
});

test('S-32 the Dockerfile sets VULCAN_SETTINGS=/etc/vulcan/settings.yaml and VULCAN_CONTAINER=1 and ships the sets', () => {
  const docker = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
  // Only ENV instructions count, not comments.
  const envBlock = docker
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('#'))
    .join('\n')
    .match(/^ENV [\s\S]*?[^\\]$/gm)
    .join('\n');
  assert.match(envBlock, /\bVULCAN_SETTINGS=\/etc\/vulcan\/settings\.yaml\b/);
  assert.match(envBlock, /\bVULCAN_CONTAINER=1\b/);
  // /etc/vulcan is outside /work, the volume that holds checkouts.
  assert.doesNotMatch(envBlock, /VULCAN_SETTINGS=\/work/);
  // lib/settings.mjs reads the shipped sets from ../settings.
  assert.match(docker, /^COPY settings \.\/settings$/m);
});

test('S-32 docs/container.md documents the read-only mount, the fallback, S-12 and the rollout order', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'container.md'), 'utf8');
  assert.ok(doc.includes('-v ~/.vulcan/settings.yaml:/etc/vulcan/settings.yaml:ro'));
  assert.match(doc, /VULCAN_SETTINGS_SET=ours/);
  assert.match(doc, /--settings-set/);
  assert.match(doc, /S-12/);
  assert.match(doc, /never runs target-repo code/i);
  assert.match(doc, /## Rollout order/);
  assert.match(doc, /PANT-4060/);
});

test('S-33 with VULCAN_CONTAINER=1, settings set and settings init refuse and write nothing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-vs10-'));
  try {
    const vhome = path.join(root, 'vhome');
    const env = { ...process.env, HOME: root, VULCAN_HOME: vhome, VULCAN_CONTAINER: '1' };
    for (const k of Object.keys(env)) {
      if (k.startsWith('VULCAN_') && !['VULCAN_HOME', 'VULCAN_CONTAINER'].includes(k)) delete env[k];
    }
    const run = (args) => spawnSync(process.execPath, [BIN, 'settings', ...args], { env, input: '', encoding: 'utf8' });
    for (const args of [['init', '--yes'], ['set', 'tickets', '--choice', 'github-issues', '--why', 'x']]) {
      const r = run(args);
      assert.notEqual(r.status, 0, args.join(' '));
      assert.match(r.stderr, /read-only inside the Vulcan container \(VULCAN_CONTAINER=1\)/, args.join(' '));
    }
    assert.ok(!fs.existsSync(path.join(vhome, 'settings.yaml')), 'no owner file written');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
