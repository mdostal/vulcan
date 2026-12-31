// vs-07 (PANT-3952): `vulcan settings init`, the first-run walk. Scripted
// answers for ours, plain, skip, an open layer, interrupts (EOF and SIGINT),
// the credential fixture table, an existing owner file and the container.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { LAYER_IDS, loadShippedSet, loadSettings } from '../lib/settings.mjs';
import { runSettingsInit, walkSteps, stepLines, lineAsker, INTERRUPTED } from '../lib/settings-walk.mjs';
import { formatHistoryEntry } from '../lib/settings-write.mjs';
import { CREDENTIAL_FIXTURES, leakOf } from './fixtures/credentials.mjs';
import { sandboxEnv } from './helpers/sandbox-env.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(THIS_DIR, '..', 'bin', 'vulcan.mjs');
const OPEN_IN_BOTH = ['when_python', 'programs_talk', 'ui_framework', 'local_store', 'licence'];
const ours = () => loadShippedSet('ours').doc;
const plain = () => loadShippedSet('plain').doc;

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-settings-walk-'));
  const home = path.join(root, 'home');
  const codeRoot = path.join(root, 'code');
  const vh = path.join(home, '.vulcan');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(codeRoot, { recursive: true });
  return {
    root,
    home,
    codeRoot,
    vh,
    ownerFile: path.join(vh, 'settings.yaml'),
    historyFile: path.join(vh, 'settings-history.jsonl'),
    env: { VULCAN_HOME: vh, VULCAN_CODE_ROOT: codeRoot }
  };
}

function cliEnv(sb, extra = {}) {
  const env = sandboxEnv(sb.home, { VULCAN_HOME: sb.vh, VULCAN_CODE_ROOT: sb.codeRoot, ...extra });
  for (const k of ['VULCAN_SETTINGS', 'VULCAN_SETTINGS_SET', 'VULCAN_CONTAINER']) if (!(k in extra)) delete env[k];
  return env;
}
const cli = (sb, args, input, extra) =>
  spawnSync(process.execPath, [BIN, 'settings', 'init', ...args], { env: cliEnv(sb, extra), input, encoding: 'utf8' });
const history = (sb) =>
  fs.existsSync(sb.historyFile)
    ? fs.readFileSync(sb.historyFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
const readOwner = (sb) => yaml.load(fs.readFileSync(sb.ownerFile, 'utf8'), { schema: yaml.CORE_SCHEMA });
const enters = (n = 16) => '\n'.repeat(n);

/** Scripted `ask`: answers by step, prompts recorded. A missing answer is EOF. */
function scripted(answers) {
  const queue = [...answers];
  const prompts = [];
  const said = [];
  return {
    ask: async (p) => {
      prompts.push(p);
      return queue.length ? queue.shift() : null;
    },
    say: (l) => said.push(l),
    prompts,
    said,
    left: () => queue.length
  };
}
const idx = (id) => LAYER_IDS.indexOf(id);
/** 16 Enters with `edits` ({index: [answers...]}) spliced in at their step. */
function answersWith(edits) {
  const out = [];
  for (let i = 0; i < LAYER_IDS.length; i++) out.push(...(edits[i] || ['']));
  return out;
}
const lib = (sb, extra = {}) => ({ env: sb.env, home: sb.home, codeRoot: sb.codeRoot, ...extra });

// ---------------------------------------------------------------------------
// AC1: 16 Enters write ours
// ---------------------------------------------------------------------------

test('AC1: 16 Enters on the CLI write one owner file with base ours, every layer equal to ours, one init history line', () => {
  const sb = sandbox();
  const r = cli(sb, [], enters());
  assert.equal(r.status, 0, r.stderr);
  const doc = readOwner(sb);
  assert.equal(doc.base, 'ours');
  assert.equal(doc.schema_version, 1);
  assert.deepEqual(doc.layers, ours().layers);
  assert.deepEqual(fs.readdirSync(sb.vh).sort(), ['settings-history.jsonl', 'settings.yaml']);
  assert.equal(fs.statSync(sb.ownerFile).mode & 0o777, 0o600);
  const h = history(sb);
  assert.equal(h.length, 1);
  assert.equal(h[0].actor, 'init');
  assert.equal(h[0].field, 'init');
  assert.equal(h[0].base, 'ours');
  assert.deepEqual(h[0].not_chosen.sort(), [...OPEN_IN_BOTH].sort());
  assert.deepEqual(h[0].changed, []);
  assert.equal(h[0].kept.length, 16 - OPEN_IN_BOTH.length);
  assert.equal(h[0].file_sha_before, null);
  assert.match(h[0].file_sha_after, /^[0-9a-f]{64}$/);
  assert.match(r.stdout, /wrote .*settings\.yaml/);
  // The written file loads as a mutating owner file and reads the same as ours.
  const loaded = loadSettings({ env: sb.env, home: sb.home, codeRoot: sb.codeRoot, mutating: true });
  assert.equal(loaded.base, 'ours');
  assert.match(formatHistoryEntry(h[0]), /init wrote the owner file from ours \(11 kept, 0 changed, 5 not chosen\)/);
});

test('every step shows the layer, the set value, strictness and why; steps run in LAYERS order', async () => {
  const sb = sandbox();
  const s = scripted(answersWith({}));
  const r = await runSettingsInit(lib(sb, { ask: s.ask, say: s.say }));
  assert.equal(r.status, 0, r.err.join('\n'));
  const heads = s.said.filter((l) => /^\[\d+\/16\]/.test(l));
  assert.deepEqual(heads.map((l) => l.match(/\(([a-z_]+)\)$/)[1]), LAYER_IDS);
  assert.ok(s.said.includes('  ours: node, preferred'));
  assert.ok(s.said.includes('  ours: source portunus, required'));
  assert.ok(s.said.some((l) => l.startsWith('  why: Most gods and products are Node')));
});

// ---------------------------------------------------------------------------
// AC2: --set plain
// ---------------------------------------------------------------------------

test('AC2: --set plain prefills from plain and records base plain', () => {
  const sb = sandbox();
  const r = cli(sb, ['--set', 'plain'], enters());
  assert.equal(r.status, 0, r.stderr);
  const doc = readOwner(sb);
  assert.equal(doc.base, 'plain');
  assert.deepEqual(doc.layers, plain().layers);
  assert.match(r.stderr, /plain: hive, required|plain leaves this open/);
  assert.doesNotMatch(r.stderr, /\bours: /);
  assert.equal(history(sb)[0].base, 'plain');
});

test('--set with an unknown name is refused before any question', async () => {
  const sb = sandbox();
  const s = scripted([]);
  const r = await runSettingsInit(lib(sb, { set: 'mine', ask: s.ask, say: s.say }));
  assert.equal(r.status, 1);
  assert.match(r.err[0], /usage: vulcan settings init/);
  assert.equal(s.prompts.length, 0);
  assert.equal(fs.existsSync(sb.ownerFile), false);
});

// ---------------------------------------------------------------------------
// AC3: s records not_chosen
// ---------------------------------------------------------------------------

test('AC3: `s` on a chosen layer records exactly {not_chosen: true}, never off, none or ""', async () => {
  const sb = sandbox();
  const s = scripted(answersWith({ [idx('tickets')]: ['s'], [idx('models_keys')]: ['s'], [idx('git')]: ['skip'] }));
  const r = await runSettingsInit(lib(sb, { ask: s.ask, say: s.say }));
  assert.equal(r.status, 0, r.err.join('\n'));
  const text = fs.readFileSync(sb.ownerFile, 'utf8');
  const doc = readOwner(sb);
  for (const id of ['tickets', 'models_keys', 'git']) assert.deepEqual(doc.layers[id], { not_chosen: true }, id);
  assert.doesNotMatch(text, /strictness: off|choice: (none|off|'')|source: none/);
  assert.equal(s.left(), 0);
  const h = history(sb)[0];
  assert.ok(h.not_chosen.includes('tickets') && h.not_chosen.includes('models_keys'));
});

// ---------------------------------------------------------------------------
// AC4: open layers are never prefilled; answered layers come from the set file
// ---------------------------------------------------------------------------

test('AC4: a layer the set leaves open has no prefilled value; Enter and s both record not_chosen', async () => {
  const sb = sandbox();
  const s = scripted(answersWith({ [idx('when_python')]: [''], [idx('licence')]: ['s'] }));
  const r = await runSettingsInit(lib(sb, { ask: s.ask, say: s.say }));
  assert.equal(r.status, 0);
  const doc = readOwner(sb);
  for (const id of OPEN_IN_BOTH) assert.deepEqual(doc.layers[id], { not_chosen: true }, id);
  // The open layers' prompts carry no [default] and their text proposes nothing.
  const steps = walkSteps('ours');
  for (const id of OPEN_IN_BOTH) {
    const lines = stepLines(steps[idx(id)], idx(id), 'ours');
    assert.match(lines.join('\n'), /ours leaves this open \(not chosen yet\)/);
    assert.doesNotMatch(lines.join('\n'), /\bours: |why: /);
  }
  const open = s.prompts.filter((p) => p === '> ');
  assert.equal(open.length, OPEN_IN_BOTH.length);
});

test('AC4: an answered layer is prefilled from the set file, never from a repo override or what repos use', () => {
  const sb = sandbox();
  // A checkout under the code root that asks for something else: init must not look at it.
  const repo = path.join(sb.codeRoot, 'somerepo', '.vulcan');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(
    path.join(repo, 'settings.yaml'),
    yaml.dump({ schema_version: 1, overrides: [{ layer: 'main_language', choice: 'python', reason: 'we use python' }] })
  );
  const steps = walkSteps('ours');
  for (const step of steps) assert.deepEqual(step.record, ours().layers[step.id]);
  const r = cli(sb, [], enters());
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readOwner(sb).layers.main_language.choice, 'node');
  assert.match(r.stderr, /\[node\] > /);
});

test('typing a new choice asks strictness and why; set details and why never carry over', async () => {
  const sb = sandbox();
  const s = scripted(
    answersWith({
      [idx('tickets')]: ['linear', '', 'We use Linear.'],
      [idx('when_python')]: ['never', 'required', '', 'No Python here.'],
      [idx('models_keys')]: ['env', 'OPENAI_REF, ANTHROPIC_REF', 'preferred', 'Keys from env.'],
      [idx('main_language')]: ['node']
    })
  );
  const r = await runSettingsInit(lib(sb, { ask: s.ask, say: s.say }));
  assert.equal(r.status, 0, r.err.join('\n'));
  const doc = readOwner(sb);
  assert.deepEqual(doc.layers.tickets, { choice: 'linear', strictness: 'preferred', why: 'We use Linear.' });
  assert.deepEqual(doc.layers.when_python, { choice: 'never', strictness: 'required', why: 'No Python here.' });
  assert.deepEqual(doc.layers.models_keys, { source: 'env', refs: ['OPENAI_REF', 'ANTHROPIC_REF'], strictness: 'preferred', why: 'Keys from env.' });
  assert.deepEqual(doc.layers.main_language, ours().layers.main_language);
  assert.ok(s.said.includes('  a chosen layer needs a why line'));
  const h = history(sb)[0];
  assert.deepEqual(h.changed.sort(), ['models_keys', 'tickets', 'when_python']);
  assert.ok(h.kept.includes('main_language'));
});

test('a bad choice or strictness is refused at the end with a path and rule; nothing written', async () => {
  const sb = sandbox();
  const s = scripted(answersWith({ [idx('tests')]: ['karma', 'sometimes', 'We like it.'] }));
  const r = await runSettingsInit(lib(sb, { ask: s.ask, say: s.say }));
  assert.equal(r.status, 1);
  const err = r.err.join('\n');
  assert.match(err, /layers\.tests\.choice: .*\[bad-choice\]/);
  assert.match(err, /layers\.tests\.strictness: .*\[bad-strictness\]/);
  assert.doesNotMatch(err, /karma|sometimes/);
  assert.equal(fs.existsSync(sb.ownerFile), false);
});

// ---------------------------------------------------------------------------
// AC5: interrupts write nothing
// ---------------------------------------------------------------------------

test('AC5: EOF mid-walk exits without writing anything', () => {
  const sb = sandbox();
  const r = cli(sb, [], enters(7));
  assert.equal(r.status, INTERRUPTED);
  assert.match(r.stderr, /interrupted; nothing was written/);
  assert.equal(fs.existsSync(sb.ownerFile), false);
  assert.deepEqual(history(sb), []);
});

test('AC5: EOF inside a change (before why) writes nothing', async () => {
  const sb = sandbox();
  const s = scripted(['', 'linear', '']);
  const r = await runSettingsInit(lib(sb, { ask: s.ask, say: s.say }));
  assert.equal(r.status, INTERRUPTED);
  assert.equal(fs.existsSync(sb.ownerFile), false);
});

test('AC5: SIGINT mid-walk exits without writing anything', async () => {
  const sb = sandbox();
  const child = spawn(process.execPath, [BIN, 'settings', 'init'], { env: cliEnv(sb), stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  const prompted = new Promise((resolve) => {
    child.stderr.on('data', (d) => {
      stderr += d;
      if (/\[4\/16\]/.test(stderr)) resolve();
    });
  });
  child.stdin.write(enters(3));
  await prompted;
  const exit = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  child.kill('SIGINT');
  const { code, signal } = await exit;
  assert.ok(signal === 'SIGINT' || code !== 0, `code ${code} signal ${signal}`);
  assert.equal(fs.existsSync(sb.ownerFile), false);
  assert.deepEqual(history(sb), []);
});

test('lineAsker: a readline SIGINT or end of input resolves the pending question to null', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();
  const a = lineAsker({ input, output });
  input.write('first\nsecond\n');
  assert.equal(await a.ask('> '), 'first');
  assert.equal(await a.ask('> '), 'second');
  const pending = a.ask('> ');
  input.end();
  assert.equal(await pending, null);
  assert.equal(await a.ask('> '), null);

  const input2 = new PassThrough();
  const b = lineAsker({ input: input2, output });
  const pending2 = b.ask('> ');
  b.close();
  assert.equal(await pending2, null);
});

// ---------------------------------------------------------------------------
// AC6: the credential fixture table typed as answers (S-11, S-13, S-14)
// ---------------------------------------------------------------------------

function credentialAnswers(row) {
  if (row.where === 'why') return answersWith({ [idx('tickets')]: ['linear', '', row.value] });
  if (row.where === 'ref') return answersWith({ [idx('models_keys')]: ['env', row.value, '', 'Keys from env.'] });
  // 'choice' and 'key' (a secret-like name typed where a name goes) are typed as a choice.
  return answersWith({ [idx('main_language')]: [row.value, '', 'Our language.'] });
}
const expectedPath = { why: 'layers.tickets.why', ref: 'layers.models_keys.refs[0]', choice: 'layers.main_language.choice', key: 'layers.main_language.choice' };

for (const row of CREDENTIAL_FIXTURES) {
  test(`AC6: init refuses ${row.name} typed as an answer: path and rule, no echo, nothing written`, async () => {
    const sb = sandbox();
    const s = scripted(credentialAnswers(row));
    const r = await runSettingsInit(lib(sb, { ask: s.ask, say: s.say }));
    assert.equal(r.status, 1);
    const all = [...r.out, ...r.err].join('\n');
    assert.match(all, /settings refused; nothing was written/);
    const line = r.err.find((l) => l.startsWith(`  ${expectedPath[row.where]}: `));
    assert.ok(line, `no error line for ${expectedPath[row.where]}:\n${all}`);
    if (row.where !== 'key') assert.match(line, new RegExp(`\\[${row.rule}\\]$`));
    else assert.match(line, /\[[a-z:-]+\]$/);
    assert.ok(!all.includes(leakOf(row)), 'value echoed');
    assert.equal(fs.existsSync(sb.ownerFile), false);
    const h = history(sb);
    assert.equal(h.length, 1);
    assert.deepEqual(Object.keys(h[0]).sort(), ['actor', 'path', 'rule', 'ts']);
    assert.equal(h[0].actor, 'init');
    assert.ok(!fs.readFileSync(sb.historyFile, 'utf8').includes(leakOf(row)));
  });
}

test('AC6: a credential typed on the CLI is refused without echo on stdout or stderr', () => {
  const sb = sandbox();
  const row = CREDENTIAL_FIXTURES.find((f) => f.rule === 'credential:github-token' && f.where === 'why');
  const lines = credentialAnswers(row).map((a) => `${a}\n`).join('');
  const r = cli(sb, [], lines);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /layers\.tickets\.why: .*\[credential:github-token\]/);
  assert.ok(!r.stderr.includes(row.value) && !r.stdout.includes(row.value));
  assert.equal(fs.existsSync(sb.ownerFile), false);
});

// ---------------------------------------------------------------------------
// AC7: an existing owner file
// ---------------------------------------------------------------------------

test('AC7: an existing owner file is refused without --force and points at settings set', () => {
  const sb = sandbox();
  assert.equal(cli(sb, [], enters()).status, 0);
  const before = fs.readFileSync(sb.ownerFile, 'utf8');
  const r = cli(sb, ['--set', 'plain'], enters());
  assert.equal(r.status, 1);
  assert.match(r.stderr, /already exists at .*settings\.yaml; change a layer with `vulcan settings set <layer>`/);
  assert.equal(fs.readFileSync(sb.ownerFile, 'utf8'), before);
  assert.equal(history(sb).length, 1);
});

test('AC7: --force walks again and replaces the file; lowered required layers are recorded', () => {
  const sb = sandbox();
  assert.equal(cli(sb, [], enters()).status, 0);
  const first = history(sb)[0].file_sha_after;
  const skipGit = enters(idx('git')) + 's\n' + enters(16 - idx('git') - 1);
  const r = cli(sb, ['--force'], skipGit);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readOwner(sb).layers.git, { not_chosen: true });
  const h = history(sb);
  assert.equal(h.length, 2);
  assert.equal(h[1].file_sha_before, first);
  assert.equal(h[1].weakened_required, true);
  assert.match(r.stdout, /lowered required layers from the old file: git/);
});

test('VULCAN_SETTINGS names the file init writes', () => {
  const sb = sandbox();
  const target = path.join(sb.root, 'elsewhere', 'mine.yaml');
  const r = cli(sb, ['--yes'], '', { VULCAN_SETTINGS: target });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(yaml.load(fs.readFileSync(target, 'utf8')).base, 'ours');
  assert.equal(fs.existsSync(sb.ownerFile), false);
});

test('an owner file path under the code root is refused before the walk', async () => {
  const sb = sandbox();
  const s = scripted([]);
  const r = await runSettingsInit(lib(sb, { env: { ...sb.env, VULCAN_SETTINGS: path.join(sb.codeRoot, 'settings.yaml') }, ask: s.ask, say: s.say }));
  assert.equal(r.status, 1);
  assert.equal(s.prompts.length, 0);
  assert.equal(fs.existsSync(path.join(sb.codeRoot, 'settings.yaml')), false);
});

// ---------------------------------------------------------------------------
// --yes, AC8 container
// ---------------------------------------------------------------------------

test('--set plain --yes writes plain unchanged without asking', () => {
  const sb = sandbox();
  const r = cli(sb, ['--set', 'plain', '--yes'], '');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readOwner(sb), { schema_version: 1, base: 'plain', layers: plain().layers });
  assert.doesNotMatch(r.stderr, /\[1\/16\]/);
  assert.equal(history(sb)[0].base, 'plain');
});

test('AC8: VULCAN_CONTAINER=1 refuses init (S-33)', () => {
  const sb = sandbox();
  const r = cli(sb, ['--yes'], '', { VULCAN_CONTAINER: '1' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /read-only inside the Vulcan container \(VULCAN_CONTAINER=1\)/);
  assert.equal(fs.existsSync(sb.vh), false);
});
