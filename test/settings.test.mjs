// vs-02 (PANT-3947): settings model, shipped sets, validator, merge, loader,
// save, provenance, history and the read-only `vulcan settings show|get` CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import {
  LAYERS,
  LAYER_IDS,
  MAX_SETTINGS_BYTES,
  SettingsError,
  validateSettings,
  parseSettingsText,
  loadShippedSet,
  loadSettings,
  mergeSettings,
  saveSettings,
  provenance,
  appendHistory,
  atomicWriteFileSync,
  sha256,
  schemaWordProblems
} from '../lib/settings.mjs';
import { CREDENTIAL_FIXTURES, leakOf } from './fixtures/credentials.mjs';
import { sandboxEnv } from './helpers/sandbox-env.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(THIS_DIR, '..');
const BIN = path.join(REPO_ROOT, 'bin', 'vulcan.mjs');
const LIB_SRC = fs.readFileSync(path.join(REPO_ROOT, 'lib', 'settings.mjs'), 'utf8');

// Design §4.1, in table order.
const DESIGN_LAYERS = [
  'way_of_working', 'tickets', 'main_language', 'when_python', 'programs_talk', 'interface',
  'ui_framework', 'local_store', 'tests', 'merge_gate', 'git', 'look_and_motion', 'models_keys',
  'memory', 'updates', 'licence'
];
const OPEN_IN_BOTH = ['when_python', 'programs_talk', 'ui_framework', 'local_store', 'licence'];

const tmp = (prefix = 'vulcan-settings-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const clone = (v) => JSON.parse(JSON.stringify(v));
const ours = () => clone(loadShippedSet('ours').doc);
const plain = () => clone(loadShippedSet('plain').doc);
const rules = (res) => res.errors.map((e) => e.rule);
const paths = (res) => res.errors.map((e) => e.path);

/** A minimal valid owner file. */
function ownerDoc(extra = {}) {
  return {
    schema_version: 1,
    base: 'ours',
    layers: {
      tickets: { choice: 'multica', strictness: 'preferred', why: 'We track work on tickets.' }
    },
    ...extra
  };
}

/** Isolated env for loadSettings: no host VULCAN_* settings, temp code root. */
function sandbox() {
  const root = tmp();
  const home = path.join(root, 'home');
  const codeRoot = path.join(root, 'code');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(codeRoot, { recursive: true });
  const env = { VULCAN_HOME: path.join(home, '.vulcan'), VULCAN_CODE_ROOT: codeRoot };
  return { root, home, codeRoot, env, ownerFile: path.join(home, '.vulcan', 'settings.yaml') };
}
function writeOwner(file, docOrText) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof docOrText === 'string' ? docOrText : yaml.dump(docOrText));
}

/** CLI env: HOME sandboxed, host settings vars dropped. */
function cliEnv(sb, extra = {}) {
  const env = sandboxEnv(sb.home, { VULCAN_HOME: sb.env.VULCAN_HOME, VULCAN_CODE_ROOT: sb.codeRoot, ...extra });
  delete env.VULCAN_SETTINGS;
  delete env.VULCAN_SETTINGS_SET;
  if (extra.VULCAN_SETTINGS) env.VULCAN_SETTINGS = extra.VULCAN_SETTINGS;
  return env;
}
function runCli(args, env) {
  return spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8' });
}

// ---------------------------------------------------------------------------
// A1-A5: shipped sets
// ---------------------------------------------------------------------------

for (const name of ['ours', 'plain']) {
  test(`settings/${name}.yaml validates, every chosen layer has a why, the five ask-layers are open (A1-A5)`, () => {
    const { doc } = loadShippedSet(name);
    assert.equal(doc.base, name);
    assert.deepEqual(validateSettings(doc, { kind: 'set' }), { ok: true, errors: [] });
    assert.deepEqual(Object.keys(doc.layers), DESIGN_LAYERS);
    for (const id of LAYER_IDS) {
      const rec = doc.layers[id];
      if (rec.not_chosen) continue;
      assert.equal(typeof rec.why, 'string', `${name}.${id} has a why`);
      assert.ok(rec.why.trim().length > 10, `${name}.${id} why is a real sentence`);
    }
    for (const id of OPEN_IN_BOTH) assert.deepEqual(doc.layers[id], { not_chosen: true }, `${name}.${id}`);
  });
}

test('ours matches design §4.1 and today\'s defaults', () => {
  const { layers, places } = ours();
  assert.equal(layers.way_of_working.choice, 'hive');
  assert.equal(layers.way_of_working.strictness, 'required');
  assert.deepEqual(layers.way_of_working.details, {
    pr_style: 'single-commit', commit_granularity: 'medium', review_depth: 'thorough',
    collaborative_review: true, metrics: true, github_forwarding: false, state_dir: '.pHive', escalation: 'consus'
  });
  assert.deepEqual(layers.tickets.details, { gate_mode: 'warning' });
  assert.equal(layers.merge_gate.choice, 'verify-plus-pantheon-gate');
  assert.equal(layers.merge_gate.details.no_github_actions, true);
  assert.equal(layers.git.details.default_pr_base, 'dev');
  assert.equal(layers.models_keys.source, 'portunus');
  assert.equal(layers.memory.choice, 'mnemosyne');
  assert.equal(places.reference_agent, 'auriga-build');
  assert.deepEqual(places.promotion, { lag_commits: 50, lag_days: 14, stale_days: 7 });
  assert.deepEqual(places.branch_policy, {
    allow_rebase_merge: false, allow_squash_merge: false, allow_merge_commit: true, delete_branch_on_merge: false
  });
});

test('plain names no private service and never portunus', () => {
  const text = fs.readFileSync(path.join(REPO_ROOT, 'settings', 'plain.yaml'), 'utf8');
  assert.doesNotMatch(text, /pantheon|multica|mnemosyne|portunus|consus|core-api|gods\.yaml|dostal/i);
  const { layers } = plain();
  assert.equal(layers.models_keys.source, 'env');
  assert.equal(layers.way_of_working.details.escalation, 'none');
  assert.equal(layers.merge_gate.choice, 'verify-local');
  assert.equal(layers.merge_gate.details.no_github_actions, false);
  for (const id of ['tickets', 'main_language', 'look_and_motion', 'memory']) {
    assert.deepEqual(layers[id], { not_chosen: true }, id);
  }
});

// ---------------------------------------------------------------------------
// S-5: enumerated choices
// ---------------------------------------------------------------------------

test('every one of the 16 layers has an enumerated choice set (S-5)', () => {
  assert.deepEqual(LAYER_IDS, DESIGN_LAYERS);
  for (const id of LAYER_IDS) {
    const set = LAYERS[id].keyless ? LAYERS[id].sources : LAYERS[id].choices;
    assert.ok(Array.isArray(set) && set.length > 0, id);
    for (const d of Object.values(LAYERS[id].details || {})) {
      assert.ok(d.type === 'boolean' || (d.type === 'enum' && d.values.length), `${id} detail enumerated`);
    }
  }
});

for (const id of LAYER_IDS.filter((l) => !LAYERS[l].keyless)) {
  test(`a choice outside ${id}'s set is rejected naming the path (S-5)`, () => {
    const doc = ownerDoc({ layers: { [id]: { choice: 'something-else', strictness: 'preferred', why: 'x y z' } } });
    const res = validateSettings(doc, { kind: 'owner' });
    assert.equal(res.ok, false);
    assert.deepEqual(res.errors.map((e) => [e.path, e.rule]), [[`layers.${id}.choice`, 'bad-choice']]);
    assert.doesNotMatch(res.errors[0].message, /something-else/);
  });
}

test('a detail value outside its enum and a bad strictness are rejected', () => {
  const doc = ownerDoc({
    layers: {
      tickets: { choice: 'multica', strictness: 'mandatory', why: 'x', details: { gate_mode: 'loud' } }
    }
  });
  const res = validateSettings(doc, { kind: 'owner' });
  assert.deepEqual(res.errors.map((e) => [e.path, e.rule]).sort(), [
    ['layers.tickets.details.gate_mode', 'bad-value'],
    ['layers.tickets.strictness', 'bad-strictness']
  ]);
});

test('a chosen layer in an owner file needs a why; not_chosen is exactly {not_chosen: true}', () => {
  let res = validateSettings(ownerDoc({ layers: { tests: { choice: 'tdd', strictness: 'preferred' } } }));
  assert.deepEqual(rules(res), ['missing-why']);
  res = validateSettings(ownerDoc({ layers: { tests: { not_chosen: true, choice: 'tdd' } } }));
  assert.deepEqual(rules(res), ['bad-not-chosen']);
  res = validateSettings(ownerDoc({ layers: { tests: { not_chosen: false } } }));
  assert.deepEqual(rules(res), ['bad-not-chosen']);
});

// ---------------------------------------------------------------------------
// S-11, S-51: closed schema, prototype keys
// ---------------------------------------------------------------------------

const UNKNOWN_KEY_CASES = [
  ['top level', (d) => { d.extra = 1; }, 'extra'],
  ['layers', (d) => { d.layers.new_layer = { not_chosen: true }; }, 'layers.new_layer'],
  ['layer record', (d) => { d.layers.tickets.colour = 'red'; }, 'layers.tickets.colour'],
  ['details', (d) => { d.layers.tickets.details = { gate_mode: 'warning', extra: true }; }, 'layers.tickets.details.extra'],
  ['details on a layer without details', (d) => { d.layers.tests = { choice: 'tdd', strictness: 'allowed', why: 'x', details: {} }; }, 'layers.tests.details'],
  ['places', (d) => { d.places = { home_dir: '/x' }; }, 'places.home_dir'],
  ['places.promotion', (d) => { d.places = { promotion: { lag_commits: 1, lag_hours: 2 } }; }, 'places.promotion.lag_hours'],
  ['places.gate_steps[0]', (d) => { d.places = { gate_steps: [{ step: 'verify', command: 'scripts/verify', shell: 'bash' }] }; }, 'places.gate_steps[0].shell']
];
for (const [label, mutate, p] of UNKNOWN_KEY_CASES) {
  test(`an unknown key at ${label} is rejected (S-11)`, () => {
    const d = ownerDoc();
    mutate(d);
    const res = validateSettings(d, { kind: 'owner' });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.path === p && e.rule === 'unknown-key'), JSON.stringify(res.errors));
  });
}

test('places.release_schedule belongs to the release scheduler: any map passes, anything else does not', () => {
  const d = ownerDoc();
  d.places = { ...d.places, release_schedule: { hosts: { box: { hours: 6 } }, repos: { 'a/b': { enabled: true } } } };
  assert.equal(validateSettings(d, { kind: 'owner' }).ok, true);
  d.places.release_schedule = 'twice a day';
  assert.deepEqual(
    validateSettings(d, { kind: 'owner' }).errors.map((e) => [e.path, e.rule]),
    [['places.release_schedule', 'not-an-object']]
  );
});

for (const key of ['__proto__', 'constructor', 'prototype']) {
  test(`a ${key} key is rejected, nested or top level, and the merge never runs on it (S-51)`, () => {
    const sb = sandbox();
    const texts = [
      `schema_version: 1\nbase: ours\n${key}:\n  polluted: true\n`,
      `schema_version: 1\nbase: ours\nlayers:\n  tickets:\n    choice: multica\n    strictness: preferred\n    why: w\n    ${key}:\n      polluted: true\n`
    ];
    for (const text of texts) {
      assert.throws(() => parseSettingsText(text), (e) => e instanceof SettingsError && e.errors.some((x) => x.rule === 'prototype-key'));
      writeOwner(sb.ownerFile, text);
      assert.throws(() => loadSettings({ env: sb.env, home: sb.home }), /prototype keys are not allowed/);
    }
    assert.equal({}.polluted, undefined);
    assert.equal(Object.prototype.polluted, undefined);
  });
}

test('validateSettings never throws on junk input', () => {
  for (const junk of [null, undefined, 42, 'text', [], [1, 2]]) {
    const res = validateSettings(junk);
    assert.equal(res.ok, false);
  }
});

// ---------------------------------------------------------------------------
// S-50: size, anchors, CORE_SCHEMA
// ---------------------------------------------------------------------------

test('a document over 64 KiB is refused before parsing (S-50)', () => {
  const text = `schema_version: 1\nbase: ours\n# ${'x'.repeat(MAX_SETTINGS_BYTES)}\n`;
  assert.throws(() => parseSettingsText(text), (e) => e.errors[0].rule === 'too-large');
  const sb = sandbox();
  writeOwner(sb.ownerFile, text);
  assert.throws(() => loadSettings({ env: sb.env, home: sb.home }), /over 65536 bytes/);
});

test('an override with YAML anchors or aliases is refused; quoted & and * text is fine (S-50)', () => {
  const withAnchor = [
    'schema_version: 1',
    'overrides:',
    '  - layer: tests',
    '    choice: &c tdd',
    '    reason: we write tests first',
    '  - layer: memory',
    '    choice: repo-notes',
    '    reason: *c'
  ].join('\n');
  assert.throws(() => parseSettingsText(withAnchor, { kind: 'override' }), (e) => e.errors[0].rule === 'anchors-not-allowed');
  const anchorOnly = 'schema_version: 1\noverrides: &o []\n';
  assert.throws(() => parseSettingsText(anchorOnly, { kind: 'override' }), (e) => e.errors[0].rule === 'anchors-not-allowed');
  const quoted = 'schema_version: 1\noverrides:\n  - layer: tests\n    choice: tdd\n    reason: "R&D *first* &x *y"\n';
  assert.equal(parseSettingsText(quoted, { kind: 'override' }).overrides[0].reason, 'R&D *first* &x *y');
});

test('parsing uses js-yaml load with CORE_SCHEMA (dates stay strings, no custom tags) (S-50)', () => {
  assert.match(LIB_SRC, /yaml\.load\(text, \{\s*schema: yaml\.CORE_SCHEMA/);
  assert.doesNotMatch(LIB_SRC, /yaml\.loadAll|DEFAULT_SCHEMA|FAILSAFE/);
  // Under the default schema 2026-01-01 becomes a Date and fails the why check.
  const doc = parseSettingsText(
    'schema_version: 1\nbase: ours\nlayers:\n  tests:\n    choice: tdd\n    strictness: preferred\n    why: 2026-01-01\n'
  );
  assert.equal(doc.layers.tests.why, '2026-01-01');
  assert.throws(() => parseSettingsText('schema_version: 1\nbase: !!js/undefined ~\n'), (e) => e.errors[0].rule === 'yaml-parse');
});

test('a YAML syntax error reports a line, never the text', () => {
  const secret = 'some-line-content-4419';
  assert.throws(
    () => parseSettingsText(`schema_version: 1\nbase: [${secret}\n`),
    (e) => e.errors[0].rule === 'yaml-parse' && !e.message.includes(secret) && /line \d+/.test(e.message)
  );
});

// ---------------------------------------------------------------------------
// S-10: models_keys
// ---------------------------------------------------------------------------

test('models_keys accepts only {source, refs} (plus strictness and why) (S-10)', () => {
  const ok = ownerDoc({
    layers: { models_keys: { source: 'env', refs: ['OPENAI_KEY', 'team/anthropic.main-1'], strictness: 'preferred', why: 'w' } }
  });
  assert.deepEqual(validateSettings(ok), { ok: true, errors: [] });
  let res = validateSettings(ownerDoc({ layers: { models_keys: { source: 'env', choice: 'env', strictness: 'preferred', why: 'w' } } }));
  assert.deepEqual(paths(res), ['layers.models_keys.choice']);
  assert.deepEqual(rules(res), ['choice-not-allowed']);
  res = validateSettings(ownerDoc({ layers: { models_keys: { source: 'env', details: {}, strictness: 'preferred', why: 'w' } } }));
  assert.deepEqual(res.errors.map((e) => [e.path, e.rule]), [['layers.models_keys.details', 'unknown-key']]);
  res = validateSettings(ownerDoc({ layers: { models_keys: { source: 'vault', strictness: 'preferred', why: 'w' } } }));
  assert.deepEqual(res.errors.map((e) => [e.path, e.rule]), [['layers.models_keys.source', 'bad-value']]);
});

test('each models_keys ref must match ^[A-Za-z0-9_.\\-/]{1,128}$ (S-10)', () => {
  for (const bad of ['', 'has space', 'semi;colon', 'a'.repeat(129), 'dollar$', 'new\nline']) {
    const res = validateSettings(ownerDoc({ layers: { models_keys: { source: 'env', refs: ['GOOD', bad], strictness: 'preferred', why: 'w' } } }));
    assert.deepEqual(res.errors.map((e) => [e.path, e.rule]), [['layers.models_keys.refs[1]', 'bad-ref']], JSON.stringify(bad));
  }
  const max = validateSettings(ownerDoc({ layers: { models_keys: { source: 'env', refs: ['a'.repeat(128)], strictness: 'preferred', why: 'w' } } }));
  assert.equal(max.ok, true);
});

test('the plain set\'s models_keys source is env or not_chosen, never portunus (S-10)', () => {
  const d = plain();
  d.layers.models_keys = { source: 'portunus', strictness: 'preferred', why: 'w' };
  assert.deepEqual(validateSettings(d, { kind: 'set' }).errors.map((e) => [e.path, e.rule]), [
    ['layers.models_keys.source', 'plain-no-portunus']
  ]);
  d.layers.models_keys = { not_chosen: true };
  assert.equal(validateSettings(d, { kind: 'set' }).ok, true);
  d.layers.models_keys = { source: 'env', strictness: 'preferred', why: 'w' };
  assert.equal(validateSettings(d, { kind: 'set' }).ok, true);
});

// ---------------------------------------------------------------------------
// S-11, S-13, S-14, S-15: shared credential table through the loader
// ---------------------------------------------------------------------------

function docWithCredential(row) {
  const d = ownerDoc();
  if (row.where === 'why') d.layers.tickets.why = row.value;
  else if (row.where === 'choice') d.layers.main_language = { choice: row.value, strictness: 'preferred', why: 'w' };
  else if (row.where === 'ref') d.layers.models_keys = { source: 'env', refs: [row.value], strictness: 'preferred', why: 'w' };
  else if (row.where === 'key') d.layers.tickets.details = { [row.value]: row.leak };
  return d;
}
const expectedPath = {
  why: 'layers.tickets.why',
  choice: 'layers.main_language.choice',
  ref: 'layers.models_keys.refs[0]'
};

for (const row of CREDENTIAL_FIXTURES) {
  test(`credential fixture refused by the loader with path and rule, value never echoed: ${row.name} (S-13, S-14, S-15)`, () => {
    const sb = sandbox();
    const d = docWithCredential(row);
    const text = yaml.dump(d);
    writeOwner(sb.ownerFile, text);
    let caught;
    try {
      loadSettings({ env: sb.env, home: sb.home });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof SettingsError, 'refused');
    const p = row.where === 'key' ? `layers.tickets.details.${row.value}` : expectedPath[row.where];
    assert.ok(
      caught.errors.some((e) => e.path === p && e.rule === row.rule),
      `expected ${p} ${row.rule}, got ${JSON.stringify(caught.errors)}`
    );
    const leak = leakOf(row);
    assert.ok(!caught.message.includes(leak), 'value not in message');
    assert.ok(!JSON.stringify(caught.errors).includes(leak), 'value not in errors');
    // Not stripped silently: the file is unchanged and nothing loaded.
    assert.equal(fs.readFileSync(sb.ownerFile, 'utf8'), text);

    // CLI: refused, value on neither stream.
    const r = runCli(['settings', 'show'], cliEnv(sb));
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(p.replace(/[.[\]]/g, '\\$&')));
    assert.ok(!r.stderr.includes(leak) && !r.stdout.includes(leak), 'value not on stderr/stdout');

    // History rejection line carries no value.
    const hist = path.join(sb.root, 'history.jsonl');
    for (const e of caught.errors) appendHistory({ actor: 'cli', rejected: true, path: e.path, rule: e.rule, value: leak }, { file: hist });
    assert.ok(!fs.readFileSync(hist, 'utf8').includes(leak), 'value not in history');
    assert.equal(fs.readFileSync(sb.ownerFile, 'utf8'), text);
  });
}

test('saveSettings refuses a credential and writes nothing (S-13)', () => {
  const sb = sandbox();
  const row = CREDENTIAL_FIXTURES[0];
  assert.throws(() => saveSettings(sb.ownerFile, docWithCredential(row), { env: sb.env, home: sb.home }), SettingsError);
  assert.equal(fs.existsSync(sb.ownerFile), false);
});

test('the scanner does not fire on the shipped sets or ordinary names', () => {
  for (const ref of ['OPENAI_API_KEY_REF', 'team/models.main', 'skeleton-key-docs', 'AKIA-not-a-key']) {
    // key-name rule only applies to mapping keys, not to ref values
    const res = validateSettings(ownerDoc({ layers: { models_keys: { source: 'env', refs: [ref], strictness: 'preferred', why: 'w' } } }));
    assert.equal(res.ok, true, `${ref}: ${JSON.stringify(res.errors)}`);
  }
});

// ---------------------------------------------------------------------------
// Merge (S-1, S-35, B6)
// ---------------------------------------------------------------------------

test('owner file with base: plain missing a layer takes it from plain only, never ours (S-35)', () => {
  const sb = sandbox();
  writeOwner(sb.ownerFile, {
    schema_version: 1,
    base: 'plain',
    layers: { tests: { choice: 'tdd', strictness: 'required', why: 'Tests first.' } }
  });
  const loaded = loadSettings({ env: sb.env, home: sb.home });
  const m = loaded.merged;
  assert.deepEqual(m.layers.tickets, { not_chosen: true });
  assert.deepEqual(m.layers.memory, { not_chosen: true });
  assert.equal(m.layers.models_keys.source, 'env');
  assert.equal(m.layers.merge_gate.choice, 'verify-local');
  assert.equal(m.layers.way_of_working.details.escalation, 'none');
  assert.equal(m.sources.tickets, 'shipped:plain');
  assert.equal(m.layers.tests.choice, 'tdd');
  assert.equal(m.sources.tests, `owner:${sb.ownerFile}`);
  assert.equal(m.places.reference_agent, '');
  assert.equal(loaded.base, 'plain');
});

test('owner file with no base: a mutating run refuses it; a read-only run labels it (S-35, B6)', () => {
  const sb = sandbox();
  writeOwner(sb.ownerFile, { schema_version: 1, layers: { tests: { choice: 'tdd', strictness: 'preferred', why: 'w' } } });
  assert.throws(() => loadSettings({ env: sb.env, home: sb.home, mutating: true }), (e) => e.errors[0].rule === 'missing-base');
  const ro = loadSettings({ env: sb.env, home: sb.home });
  assert.equal(ro.base, null);
  assert.equal(ro.base_assumed, true);
});

test('no owner file: a mutating run refuses unless VULCAN_SETTINGS_SET names a set (S-30)', () => {
  const sb = sandbox();
  assert.throws(() => loadSettings({ env: sb.env, home: sb.home, mutating: true }), (e) => e.errors[0].rule === 'no-owner-file');
  const l = loadSettings({ env: { ...sb.env, VULCAN_SETTINGS_SET: 'plain' }, home: sb.home, mutating: true });
  assert.equal(l.base, 'plain');
  assert.equal(l.source, 'shipped:plain (VULCAN_SETTINGS_SET)');
  assert.throws(() => loadSettings({ env: { ...sb.env, VULCAN_SETTINGS_SET: 'mine' }, home: sb.home }), SettingsError);
});

test('a repo override on a required layer: the owner\'s choice wins and the override is a deviation (S-1)', () => {
  const base = ours();
  const owner = ownerDoc();
  const override = parseSettingsText(
    'schema_version: 1\noverrides:\n  - layer: merge_gate\n    choice: verify-local\n    reason: this repo has no gate yet\n  - layer: git\n    details:\n      default_pr_base: development\n    reason: repo uses development\n',
    { kind: 'override' }
  );
  const m = mergeSettings({ base, owner, override, repo: 'acme/widgets' });
  assert.equal(m.layers.merge_gate.choice, 'verify-plus-pantheon-gate');
  assert.equal(m.sources.merge_gate, 'shipped:ours');
  assert.equal(m.deviations.length, 1);
  assert.deepEqual(
    { ...m.deviations[0], reason_sha256: undefined },
    { repo: 'acme/widgets', layer: 'merge_gate', choice: 'verify-local', effective: 'verify-plus-pantheon-gate', reason: 'this repo has no gate yet', reason_sha256: undefined, accepted: false }
  );
  // Overridable detail on a required layer still applies; the choice does not change.
  assert.equal(m.layers.git.choice, 'dev-then-main-merge');
  assert.equal(m.layers.git.details.default_pr_base, 'development');
  assert.equal(m.layers.git.details.branch_strategy, 'per-story');

  // Accepted deviation is matched by repo, layer and reason hash.
  const accepted = ownerDoc({
    accepted_deviations: [{ repo: 'acme/widgets', layer: 'merge_gate', reason_sha256: sha256('this repo has no gate yet'), accepted_at: '2026-12-29T00:00:00Z' }]
  });
  assert.equal(validateSettings(accepted).ok, true);
  const m2 = mergeSettings({ base, owner: accepted, override, repo: 'acme/widgets' });
  assert.equal(m2.deviations[0].accepted, true);
  assert.equal(m2.layers.merge_gate.choice, 'verify-plus-pantheon-gate');
});

test('a repo override on a non-required layer applies; on an open layer it becomes preferred', () => {
  const override = parseSettingsText(
    'schema_version: 1\noverrides:\n  - layer: tests\n    choice: tdd\n    reason: tests first here\n  - layer: licence\n    choice: mit\n    reason: open source\n',
    { kind: 'override' }
  );
  const m = mergeSettings({ base: ours(), owner: null, override, repo: 'a/b' });
  assert.equal(m.layers.tests.choice, 'tdd');
  assert.equal(m.sources.tests, 'override');
  assert.deepEqual(m.layers.licence, { strictness: 'preferred', choice: 'mit', reason: 'open source' });
  assert.equal(m.deviations.length, 0);
});

test('overrides may not set places, non-overridable details or models_keys choice (S-4)', () => {
  let res = validateSettings({ schema_version: 1, overrides: [], places: { code_root: '/x' } }, { kind: 'override' });
  assert.deepEqual(res.errors.map((e) => [e.path, e.rule]), [['places', 'unknown-key']]);
  res = validateSettings(
    { schema_version: 1, overrides: [{ layer: 'way_of_working', details: { escalation: 'none' }, reason: 'r' }] },
    { kind: 'override' }
  );
  assert.deepEqual(res.errors.map((e) => [e.path, e.rule]), [['overrides[0].details.escalation', 'detail-not-overridable']]);
  res = validateSettings({ schema_version: 1, overrides: [{ layer: 'models_keys', choice: 'env', reason: 'r' }] }, { kind: 'override' });
  assert.deepEqual(rules(res), ['choice-not-allowed']);
  // A missing reason is valid (vs-08: an advisory reason-missing finding instead).
  res = validateSettings({ schema_version: 1, overrides: [{ layer: 'tests', choice: 'tdd' }] }, { kind: 'override' });
  assert.equal(res.ok, true);
  res = validateSettings({ schema_version: 1, overrides: [{ layer: 'tests', choice: 'tdd', reason: 3 }] }, { kind: 'override' });
  assert.deepEqual(res.errors.map((e) => [e.path, e.rule]), [['overrides[0].reason', 'not-a-string']]);
});

test('precedence: base < owner < override < env < flags', () => {
  const owner = ownerDoc({ layers: { tests: { choice: 'classic', strictness: 'preferred', why: 'w' } }, places: { reference_agent: 'owner-agent' } });
  const override = { schema_version: 1, overrides: [{ layer: 'tests', choice: 'tdd', reason: 'r' }] };
  const env = { layers: { tests: { choice: 'detect-from-epics' } }, places: { reference_agent: 'env-agent' } };
  const flags = { places: { reference_agent: 'flag-agent' } };
  for (const p of [env, flags]) assert.equal(validateSettings(p, { kind: 'patch' }).ok, true);
  let m = mergeSettings({ base: ours(), owner, override, repo: 'a/b' });
  assert.equal(m.layers.tests.choice, 'tdd');
  m = mergeSettings({ base: ours(), owner, override, repo: 'a/b', env, flags });
  assert.equal(m.layers.tests.choice, 'detect-from-epics');
  assert.equal(m.sources.tests, 'env');
  assert.equal(m.places.reference_agent, 'flag-agent');
});

test('patch kind refuses schema_version, base and accepted_deviations', () => {
  const res = validateSettings({ base: 'plain', schema_version: 1, accepted_deviations: [] }, { kind: 'patch' });
  assert.deepEqual(rules(res).sort(), ['not-writable', 'not-writable', 'not-writable']);
});

// ---------------------------------------------------------------------------
// S-34, S-16: paths and save
// ---------------------------------------------------------------------------

test('VULCAN_SETTINGS resolving under VULCAN_CODE_ROOT after realpath is refused (S-34)', () => {
  const sb = sandbox();
  const inside = path.join(sb.codeRoot, 'some-repo', 'settings.yaml');
  writeOwner(inside, ownerDoc());
  assert.throws(() => loadSettings({ env: { ...sb.env, VULCAN_SETTINGS: inside }, home: sb.home }), (e) => e.errors[0].rule === 'under-code-root');
  // A symlink outside the code root that points inside is still refused.
  const link = path.join(sb.root, 'outside-link.yaml');
  fs.symlinkSync(inside, link);
  assert.throws(() => loadSettings({ env: { ...sb.env, VULCAN_SETTINGS: link }, home: sb.home }), (e) => e.errors[0].rule === 'under-code-root');
  // A symlinked directory too.
  const dirLink = path.join(sb.root, 'linked-dir');
  fs.symlinkSync(path.join(sb.codeRoot, 'some-repo'), dirLink);
  assert.throws(() => loadSettings({ env: { ...sb.env, VULCAN_SETTINGS: path.join(dirLink, 'settings.yaml') }, home: sb.home }), /under the code root/);
});

test('$VULCAN_HOME/settings.yaml under the code root is refused, load and save (S-34)', () => {
  const sb = sandbox();
  const vh = path.join(sb.codeRoot, '.vulcan');
  writeOwner(path.join(vh, 'settings.yaml'), ownerDoc());
  const env = { ...sb.env, VULCAN_HOME: vh };
  assert.throws(() => loadSettings({ env, home: sb.home }), /under the code root/);
  assert.throws(() => saveSettings(path.join(vh, 'other.yaml'), ownerDoc(), { env, home: sb.home }), /under the code root/);
  assert.equal(fs.existsSync(path.join(vh, 'other.yaml')), false);
});

test('saveSettings writes atomically with mode 0600 and round-trips (S-16)', () => {
  const sb = sandbox();
  const r1 = saveSettings(sb.ownerFile, ownerDoc(), { env: sb.env, home: sb.home });
  assert.equal(r1.sha256_before, null);
  assert.equal(fs.statSync(sb.ownerFile).mode & 0o777, 0o600);
  assert.equal(sha256(fs.readFileSync(sb.ownerFile, 'utf8')), r1.sha256_after);
  fs.chmodSync(sb.ownerFile, 0o644);
  const d2 = ownerDoc({ layers: { tests: { choice: 'tdd', strictness: 'preferred', why: 'w' } } });
  const r2 = saveSettings(sb.ownerFile, d2, { env: sb.env, home: sb.home });
  assert.equal(r2.sha256_before, r1.sha256_after);
  assert.equal(fs.statSync(sb.ownerFile).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(sb.ownerFile)), ['settings.yaml'], 'no temp file left behind');
  const loaded = loadSettings({ env: sb.env, home: sb.home });
  assert.deepEqual(loaded.doc, d2);
  // A rejected save leaves the old file as it was.
  const before = fs.readFileSync(sb.ownerFile, 'utf8');
  assert.throws(() => saveSettings(sb.ownerFile, { ...d2, extra: 1 }, { env: sb.env, home: sb.home }), SettingsError);
  assert.equal(fs.readFileSync(sb.ownerFile, 'utf8'), before);
});

test('atomicWriteFileSync keeps its server behaviour: creates dirs, replaces the file, no mode change by default', () => {
  const dir = tmp();
  const f = path.join(dir, 'a', 'b', 'config.json');
  atomicWriteFileSync(f, '{"x":1}');
  assert.equal(fs.readFileSync(f, 'utf8'), '{"x":1}');
  atomicWriteFileSync(f, '{"x":2}');
  assert.equal(fs.readFileSync(f, 'utf8'), '{"x":2}');
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['config.json']);
  const server = fs.readFileSync(path.join(REPO_ROOT, 'server', 'index.mjs'), 'utf8');
  assert.match(server, /import \{ atomicWriteFileSync \} from '\.\.\/lib\/settings\.mjs'/);
  assert.doesNotMatch(server, /function atomicWriteFileSync/);
});

// ---------------------------------------------------------------------------
// S-40 provenance, S-41 history
// ---------------------------------------------------------------------------

test('provenance returns {source, sha256, base, schema_version, overrides: []} (S-40)', () => {
  const sb = sandbox();
  const shipped = loadSettings({ env: sb.env, home: sb.home });
  assert.deepEqual(provenance(shipped), {
    source: 'shipped:ours (no owner file)',
    sha256: loadShippedSet('ours').sha256,
    base: 'ours',
    schema_version: 1,
    overrides: []
  });
  writeOwner(sb.ownerFile, ownerDoc({ base: 'plain' }));
  const owned = loadSettings({ env: sb.env, home: sb.home });
  const p = provenance(owned);
  assert.deepEqual(Object.keys(p), ['source', 'sha256', 'base', 'schema_version', 'overrides']);
  assert.equal(p.source, sb.ownerFile);
  assert.equal(p.sha256, sha256(fs.readFileSync(sb.ownerFile, 'utf8')));
  assert.equal(p.base, 'plain');
  assert.deepEqual(p.overrides, []);
});

test('history: an accepted write appends one full line; a rejection logs {ts, actor, path, rule} only (S-41)', () => {
  const sb = sandbox();
  const now = () => new Date('2026-12-29T10:00:00Z');
  const opts = { env: sb.env, home: sb.home, now };
  appendHistory({
    actor: 'cli', layer: 'tests', field: 'choice', before: 'classic', after: 'tdd',
    weakened_required: false, file_sha_before: 'a'.repeat(64), file_sha_after: 'b'.repeat(64), extra: 'dropped'
  }, opts);
  appendHistory({ actor: 'server', rejected: true, path: 'layers.tickets.why', rule: 'credential:jwt', value: 'should-not-appear-9932', before: 'x' }, opts);
  const file = path.join(sb.env.VULCAN_HOME, 'settings-history.jsonl');
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], {
    ts: '2026-12-29T10:00:00.000Z', actor: 'cli', layer: 'tests', field: 'choice', before: 'classic', after: 'tdd',
    weakened_required: false, file_sha_before: 'a'.repeat(64), file_sha_after: 'b'.repeat(64)
  });
  assert.deepEqual(lines[1], { ts: '2026-12-29T10:00:00.000Z', actor: 'server', path: 'layers.tickets.why', rule: 'credential:jwt' });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.throws(() => appendHistory({ actor: 'cli', layer: 'tickets', field: 'why', before: 'a', after: CREDENTIAL_FIXTURES[10].value }, opts), SettingsError);
  assert.throws(() => appendHistory({ actor: 'robot', rejected: true, path: 'x', rule: 'y' }, opts), /actor/);
});

// ---------------------------------------------------------------------------
// CLI: vulcan settings show / get
// ---------------------------------------------------------------------------

test('`vulcan settings show` with no owner file prints all 16 layers from shipped:ours; open layers say open', () => {
  const sb = sandbox();
  const out = execFileSync(process.execPath, [BIN, 'settings', 'show'], { env: cliEnv(sb), encoding: 'utf8' });
  assert.match(out, /^settings: shipped:ours \(no owner file\)$/m);
  for (const id of LAYER_IDS) assert.match(out, new RegExp(`^${id}: `, 'm'), id);
  assert.equal((out.match(/^ {2}source: shipped:ours \(no owner file\)$/gm) || []).length, 16);
  for (const id of OPEN_IN_BOTH) {
    assert.match(out, new RegExp(`^${id}: open \\(not chosen yet\\)$`, 'm'));
    assert.doesNotMatch(out, new RegExp(`^${id}: .*\\b(off|none)\\b`, 'm'));
  }
  assert.match(out, /^way_of_working: hive, required$/m);
  assert.match(out, /^ {2}why: Every repo runs the full Hive loop/m);
  assert.match(out, /^models_keys: source portunus, required$/m);

  const json = JSON.parse(execFileSync(process.execPath, [BIN, 'settings', 'show', '--json'], { env: cliEnv(sb), encoding: 'utf8' }));
  assert.equal(json.layers.length, 16);
  assert.equal(json.source, 'shipped:ours (no owner file)');
  for (const row of json.layers) {
    if (OPEN_IN_BOTH.includes(row.layer)) assert.equal(row.open, true);
    else assert.ok(row.choice && row.strictness && row.why, row.layer);
  }
});

test('`vulcan settings get tickets` prints that one layer; an unknown layer exits 1', () => {
  const sb = sandbox();
  const out = execFileSync(process.execPath, [BIN, 'settings', 'get', 'tickets'], { env: cliEnv(sb), encoding: 'utf8' });
  assert.equal(
    out.trim(),
    [
      'tickets: multica, preferred',
      '  why: Work is tracked on Multica tickets; the ticket gate warns rather than blocks.',
      '  details: gate_mode warning',
      '  source: shipped:ours (no owner file)'
    ].join('\n')
  );
  const r = runCli(['settings', 'get', 'nope'], cliEnv(sb));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown layer "nope"/);
  const bad = runCli(['settings', 'set', 'tickets'], cliEnv(sb));
  assert.equal(bad.status, 1);
});

test('`vulcan settings show` reads the owner file and writes nothing', () => {
  const sb = sandbox();
  writeOwner(sb.ownerFile, ownerDoc({ base: 'plain' }));
  const before = fs.readdirSync(path.dirname(sb.ownerFile));
  const out = execFileSync(process.execPath, [BIN, 'settings', 'show'], { env: cliEnv(sb), encoding: 'utf8' });
  assert.match(out, new RegExp(`^settings: ${sb.ownerFile.replace(/[.]/g, '\\.')}$`, 'm'));
  assert.match(out, /^base: plain$/m);
  assert.match(out, /^tickets: multica, preferred$/m);
  assert.match(out, /^memory: open \(not chosen yet\)$/m);
  assert.match(out, /^ {2}source: shipped:plain$/m);
  assert.deepEqual(fs.readdirSync(path.dirname(sb.ownerFile)), before);
});

test('schema words: every layer has an about line, every choice, source and detail value a label (PANT-4053)', () => {
  assert.deepEqual(schemaWordProblems(), []);
  for (const id of LAYER_IDS) {
    const spec = LAYERS[id];
    for (const c of spec.keyless ? spec.sources : spec.choices) assert.notEqual(spec.labels[c].label, c, `${id}.${c} label is not the bare id`);
  }
});

test('schema words: a missing label, an extra label, a two-line about and a credential are refused', () => {
  const broken = {
    tests: {
      title: 'Tests',
      about: 'one\ntwo',
      choices: ['tdd', 'classic'],
      labels: { tdd: { label: 'Tests first' }, extra: { label: 'Extra' } },
      details: { mode: { type: 'enum', label: 'Mode', values: ['a'], labels: { a: { label: 'ghp_' + 'a'.repeat(36) } } } }
    }
  };
  const rules = schemaWordProblems(broken).map((e) => `${e.path} ${e.rule}`);
  assert.deepEqual(rules, [
    'layers.tests.about bad-text',
    'layers.tests.labels.classic missing-key',
    'layers.tests.labels.extra unknown-key',
    'layers.tests.details.mode.labels.a.label credential:github-token'
  ]);
});
