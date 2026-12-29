// vs-06 (PANT-3951): `vulcan settings set`, `accept-deviation`, history lines,
// the weaken confirm, the lost-update check, container refusal and the
// provenance / last-change lines in `settings show`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { sha256, LAYERS } from '../lib/settings.mjs';
import {
  runSettingsSet,
  runAcceptDeviation,
  commitOwnerWrite,
  planLayerSet,
  lowersRequired,
  readMergedOverride
} from '../lib/settings-write.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { CREDENTIAL_FIXTURES, leakOf } from './fixtures/credentials.mjs';
import { sandboxEnv } from './helpers/sandbox-env.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(THIS_DIR, '..', 'bin', 'vulcan.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-settings-cli-'));

function ownerDoc() {
  return {
    schema_version: 1,
    base: 'ours',
    layers: {
      tickets: { choice: 'multica', strictness: 'preferred', why: 'We track work on tickets.' },
      git: {
        choice: 'dev-then-main-merge',
        strictness: 'required',
        why: 'Dev first, main on release.',
        details: { default_pr_base: 'dev', branch_strategy: 'per-story' }
      },
      main_language: { choice: 'node', strictness: 'preferred', why: 'Node first.' },
      models_keys: { source: 'env', refs: ['OPENAI_REF'], strictness: 'preferred', why: 'Keys from env.' }
    }
  };
}

function sandbox({ owner = ownerDoc() } = {}) {
  const root = tmp();
  const home = path.join(root, 'home');
  const codeRoot = path.join(root, 'code');
  const vh = path.join(home, '.vulcan');
  fs.mkdirSync(vh, { recursive: true });
  fs.mkdirSync(codeRoot, { recursive: true });
  const ownerFile = path.join(vh, 'settings.yaml');
  if (owner) fs.writeFileSync(ownerFile, yaml.dump(owner), { mode: 0o600 });
  const env = { VULCAN_HOME: vh, VULCAN_CODE_ROOT: codeRoot };
  return { root, home, codeRoot, vh, ownerFile, env, historyFile: path.join(vh, 'settings-history.jsonl') };
}

function cliEnv(sb, extra = {}) {
  const env = sandboxEnv(sb.home, { VULCAN_HOME: sb.vh, VULCAN_CODE_ROOT: sb.codeRoot, ...extra });
  delete env.VULCAN_SETTINGS;
  delete env.VULCAN_SETTINGS_SET;
  if (!('VULCAN_CONTAINER' in extra)) delete env.VULCAN_CONTAINER;
  return env;
}
// stdin is not a TTY here (spawnSync pipes it), so no interactive confirm.
const cli = (sb, args, extra) => spawnSync(process.execPath, [BIN, 'settings', ...args], { env: cliEnv(sb, extra), encoding: 'utf8' });
const history = (sb) =>
  fs.existsSync(sb.historyFile)
    ? fs.readFileSync(sb.historyFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
const readOwner = (sb) => yaml.load(fs.readFileSync(sb.ownerFile, 'utf8'), { schema: yaml.CORE_SCHEMA });
const libOpts = (sb, extra = {}) => {
  const opts = { env: sb.env, home: sb.home, codeRoot: sb.codeRoot };
  return { ...opts, readOwner: () => loadSettings({ ...opts, mutating: true }), ...extra };
};

// ---------------------------------------------------------------------------
// AC1: set one detail
// ---------------------------------------------------------------------------

test('settings set git --detail branch_strategy=per-epic changes only that field, atomic 0600, get shows it (AC1)', () => {
  const sb = sandbox();
  fs.chmodSync(sb.ownerFile, 0o644);
  const before = readOwner(sb);
  const r = cli(sb, ['set', 'git', '--detail', 'branch_strategy=per-epic'], { VULCAN_SETTINGS_TRACE: '1' });
  assert.equal(r.stderr.match(/vulcan: settings loaded/g)?.length, 1, r.stderr);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /git\.details\.branch_strategy: per-story -> per-epic/);
  const after = readOwner(sb);
  const expected = JSON.parse(JSON.stringify(before));
  expected.layers.git.details.branch_strategy = 'per-epic';
  assert.deepEqual(after, expected);
  assert.equal(fs.statSync(sb.ownerFile).mode & 0o777, 0o600);
  // atomic write leaves no temp file behind
  assert.deepEqual(fs.readdirSync(sb.vh).filter((f) => f.endsWith('.tmp')), []);
  const get = cli(sb, ['get', 'git']);
  assert.equal(get.status, 0);
  assert.match(get.stdout, /details: default_pr_base dev, branch_strategy per-epic/);
  assert.match(get.stdout, /source: owner:/);
});

test('setting the same value twice writes nothing and no second history line (idempotency)', () => {
  const sb = sandbox();
  assert.equal(cli(sb, ['set', 'git', '--detail', 'branch_strategy=per-epic']).status, 0);
  const sha = sha256(fs.readFileSync(sb.ownerFile, 'utf8'));
  const r = cli(sb, ['set', 'git', '--detail', 'branch_strategy=per-epic']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /no change/);
  assert.equal(sha256(fs.readFileSync(sb.ownerFile, 'utf8')), sha);
  assert.equal(history(sb).length, 1);
});

test('a layer missing from the owner file starts from the shipped record; an open layer needs a full record', () => {
  const sb = sandbox();
  const r = cli(sb, ['set', 'tests', '--choice', 'tdd']);
  assert.equal(r.status, 0, r.stderr);
  const rec = readOwner(sb).layers.tests;
  assert.equal(rec.choice, 'tdd');
  assert.ok(rec.why && rec.strictness);
  // licence is open in ours: a choice alone is not a full record
  const open = cli(sb, ['set', 'licence', '--choice', 'mit']);
  assert.equal(open.status, 1);
  assert.match(open.stderr, /layers\.licence\.strictness: is required \[missing-key\]/);
  assert.match(open.stderr, /layers\.licence\.why: .*\[missing-why\]/);
  const full = cli(sb, ['set', 'licence', '--choice', 'mit', '--strictness', 'preferred', '--why', 'Open source by default.']);
  assert.equal(full.status, 0, full.stderr);
  assert.deepEqual(readOwner(sb).layers.licence, { choice: 'mit', strictness: 'preferred', why: 'Open source by default.' });
});

test('bad values are refused with a path and rule: choice, strictness, unknown detail, boolean detail, models_keys', () => {
  const sb = sandbox();
  const sha = sha256(fs.readFileSync(sb.ownerFile, 'utf8'));
  const cases = [
    [['set', 'tickets', '--choice', 'trello'], /layers\.tickets\.choice: not an allowed choice .*\[bad-choice\]/],
    [['set', 'tickets', '--strictness', 'mandatory'], /layers\.tickets\.strictness: .*\[bad-strictness\]/],
    [['set', 'git', '--detail', 'colour=blue'], /layers\.git\.details: unknown detail; known: default_pr_base, branch_strategy \[unknown-key\]/],
    [['set', 'git', '--detail', 'nokey'], /\[bad-detail\]/],
    [['set', 'merge_gate', '--detail', 'no_github_actions=maybe'], /layers\.merge_gate\.details\.no_github_actions: must be true or false \[not-a-boolean\]/],
    [['set', 'models_keys', '--choice', 'env'], /\[choice-not-allowed\]/],
    [['set', 'tickets', '--source', 'env'], /--source and --ref apply to models_keys only/],
    [['set', 'tickets', '--why', 'two\nlines'], /layers\.tickets\.why: .*\[bad-text\]/]
  ];
  for (const [args, re] of cases) {
    const r = cli(sb, args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, re, args.join(' '));
    assert.match(r.stderr, /nothing was written/);
  }
  assert.equal(sha256(fs.readFileSync(sb.ownerFile, 'utf8')), sha);
  const ok = cli(sb, ['set', 'merge_gate', '--detail', 'no_github_actions=false']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(readOwner(sb).layers.merge_gate.details.no_github_actions, false);
  const mk = cli(sb, ['set', 'models_keys', '--source', 'none', '--ref', 'A_REF', '--ref', 'B_REF']);
  assert.equal(mk.status, 0, mk.stderr);
  assert.deepEqual(readOwner(sb).layers.models_keys.refs, ['A_REF', 'B_REF']);
});

test('no owner file, unknown layer, no change flags: refused, nothing written', () => {
  const sb = sandbox({ owner: null });
  const r = cli(sb, ['set', 'tickets', '--why', 'x']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no owner settings file/);
  assert.equal(fs.existsSync(sb.ownerFile), false);
  const sb2 = sandbox();
  assert.equal(cli(sb2, ['set', 'nope', '--why', 'x']).status, 1);
  const bare = cli(sb2, ['set', 'tickets']);
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /usage: vulcan settings set/);
  assert.equal(history(sb2).length, 0);
});

// ---------------------------------------------------------------------------
// AC2: the shared credential fixture table
// ---------------------------------------------------------------------------

function argsFor(row) {
  switch (row.where) {
    case 'why':
      // --why=<v>: a value starting with "-" (a PEM block) is not taken as a flag
      return ['set', 'tickets', `--why=${row.value}`];
    case 'choice':
      return ['set', 'main_language', '--choice', row.value];
    case 'ref':
      return ['set', 'models_keys', '--ref', row.value];
    case 'key':
      return ['set', 'git', '--detail', `${row.value}=${row.leak}`];
    default:
      throw new Error(row.where);
  }
}

for (const row of CREDENTIAL_FIXTURES) {
  test(`settings set refuses ${row.name}: path and rule, no echo, nothing written, argv warning (AC2)`, () => {
    const sb = sandbox();
    const sha = sha256(fs.readFileSync(sb.ownerFile, 'utf8'));
    const r = cli(sb, argsFor(row));
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`\\[${row.rule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`));
    assert.match(r.stderr, /layers\.[a-z_]+/);
    assert.match(r.stderr, /shell history: rotate the credential/);
    const leak = leakOf(row);
    assert.ok(!r.stderr.includes(leak), 'stderr echoes the value');
    assert.ok(!r.stdout.includes(leak), 'stdout echoes the value');
    assert.equal(sha256(fs.readFileSync(sb.ownerFile, 'utf8')), sha);
    const lines = history(sb);
    assert.equal(lines.length, 1);
    assert.deepEqual(Object.keys(lines[0]).sort(), ['actor', 'path', 'rule', 'ts']);
    assert.equal(lines[0].rule, row.rule);
    assert.ok(!fs.readFileSync(sb.historyFile, 'utf8').includes(leak), 'history echoes the value');
  });
}

test('a credential-shaped detail KEY never appears in output or history', () => {
  const sb = sandbox();
  const key = CREDENTIAL_FIXTURES[0].value; // ghp_ shape
  const r = cli(sb, ['set', 'git', '--detail', `${key}=x`]);
  assert.equal(r.status, 1);
  assert.ok(!r.stderr.includes(key));
  assert.ok(!fs.readFileSync(sb.historyFile, 'utf8').includes(key));
  assert.match(r.stderr, /layers\.git\.details: .*\[credential:github-token\]/);
});

// ---------------------------------------------------------------------------
// AC3: history lines
// ---------------------------------------------------------------------------

test('an accepted write appends exactly one full line; several fields in one set are still one line (AC3)', () => {
  const sb = sandbox();
  const shaBefore = sha256(fs.readFileSync(sb.ownerFile, 'utf8'));
  assert.equal(cli(sb, ['set', 'git', '--detail', 'branch_strategy=per-epic']).status, 0);
  let lines = history(sb);
  assert.equal(lines.length, 1);
  assert.deepEqual(Object.keys(lines[0]), [
    'ts', 'actor', 'layer', 'field', 'before', 'after', 'weakened_required', 'file_sha_before', 'file_sha_after'
  ]);
  assert.equal(lines[0].actor, 'cli');
  assert.equal(lines[0].layer, 'git');
  assert.equal(lines[0].field, 'details.branch_strategy');
  assert.equal(lines[0].before, 'per-story');
  assert.equal(lines[0].after, 'per-epic');
  assert.equal(lines[0].weakened_required, false);
  assert.equal(lines[0].file_sha_before, shaBefore);
  assert.equal(lines[0].file_sha_after, sha256(fs.readFileSync(sb.ownerFile, 'utf8')));
  assert.equal(fs.statSync(sb.historyFile).mode & 0o777, 0o600);

  assert.equal(cli(sb, ['set', 'tickets', '--choice', 'linear', '--why', 'Moved to Linear.']).status, 0);
  lines = history(sb);
  assert.equal(lines.length, 2);
  assert.match(lines[1].field, /^choice,why(,|$)/);
  assert.equal(lines[1].before.choice, 'multica');
  assert.equal(lines[1].after.choice, 'linear');
  assert.equal(lines[1].after.why, 'Moved to Linear.');
});

test('a rejected write appends one {ts, actor, path, rule} line with no value (AC3)', () => {
  const sb = sandbox();
  const r = cli(sb, ['set', 'tickets', '--choice', 'not-a-choice-4471']);
  assert.equal(r.status, 1);
  const lines = history(sb);
  assert.equal(lines.length, 1);
  assert.deepEqual(Object.keys(lines[0]), ['ts', 'actor', 'path', 'rule']);
  assert.deepEqual({ actor: lines[0].actor, path: lines[0].path, rule: lines[0].rule }, { actor: 'cli', path: 'layers.tickets.choice', rule: 'bad-choice' });
  assert.ok(!fs.readFileSync(sb.historyFile, 'utf8').includes('not-a-choice-4471'));
  assert.ok(!r.stderr.includes('not-a-choice-4471'));
});

// ---------------------------------------------------------------------------
// AC4: lowering a required layer
// ---------------------------------------------------------------------------

test('lowering a required layer on a non-TTY without --yes refuses; --yes writes with weakened_required (AC4)', () => {
  const sb = sandbox();
  const sha = sha256(fs.readFileSync(sb.ownerFile, 'utf8'));
  for (const args of [
    ['set', 'git', '--strictness', 'preferred'],
    ['set', 'git', '--choice', 'trunk']
  ]) {
    const r = cli(sb, args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /git is required and this lowers it .*pass --yes; nothing was written/);
  }
  assert.equal(sha256(fs.readFileSync(sb.ownerFile, 'utf8')), sha);
  assert.ok(history(sb).every((l) => !l.layer && l.rule === 'weaken-not-confirmed'));

  // a required layer's why or details can change without confirmation
  const why = cli(sb, ['set', 'git', '--why', 'Still dev first.']);
  assert.equal(why.status, 0, why.stderr);
  assert.equal(history(sb).at(-1).weakened_required, false);

  const r = cli(sb, ['set', 'git', '--choice', 'trunk', '--yes']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readOwner(sb).layers.git.choice, 'trunk');
  const last = history(sb).at(-1);
  assert.equal(last.weakened_required, true);
  assert.equal(last.field, 'choice');
  assert.match(r.stdout, /lowered a required layer/);
});

test('an interactive confirm writes on yes and refuses on no (AC4)', async () => {
  const sb = sandbox();
  const no = await runSettingsSet(libOpts(sb, { layer: 'git', change: { strictness: 'allowed' }, confirm: async () => false }));
  assert.equal(no.status, 1);
  assert.match(no.err.join('\n'), /not confirmed/);
  assert.equal(readOwner(sb).layers.git.strictness, 'required');
  let asked = null;
  const yes = await runSettingsSet(
    libOpts(sb, { layer: 'git', change: { strictness: 'allowed' }, confirm: async (l) => ((asked = l), true) })
  );
  assert.equal(yes.status, 0, yes.err.join('\n'));
  assert.equal(asked, 'git');
  assert.equal(readOwner(sb).layers.git.strictness, 'allowed');
  assert.equal(history(sb).at(-1).weakened_required, true);
});

test('lowersRequired: strictness drop, choice change and models_keys source change count; raising does not', () => {
  const req = { choice: 'a', strictness: 'required', why: 'w' };
  assert.equal(lowersRequired('git', req, { ...req, strictness: 'preferred' }), true);
  assert.equal(lowersRequired('git', req, { ...req, choice: 'b' }), true);
  assert.equal(lowersRequired('git', req, { not_chosen: true }), true);
  assert.equal(lowersRequired('git', req, { ...req, why: 'x' }), false);
  assert.equal(lowersRequired('git', { ...req, strictness: 'preferred' }, req), false);
  const mk = { source: 'portunus', strictness: 'required', why: 'w' };
  assert.equal(lowersRequired('models_keys', mk, { ...mk, source: 'env' }), true);
  assert.equal(lowersRequired('models_keys', mk, { ...mk, refs: ['X'] }), false);
  assert.ok(LAYERS.models_keys.keyless);
});

// ---------------------------------------------------------------------------
// AC5: lost update
// ---------------------------------------------------------------------------

test('a change on disk between read and write is detected; nothing is lost (AC5)', async () => {
  const sb = sandbox();
  const r = await runSettingsSet(
    libOpts(sb, {
      layer: 'git',
      change: { details: ['branch_strategy=per-epic'] },
      beforeWrite: () => {
        const doc = readOwner(sb);
        doc.layers.tickets.why = 'Another writer got here first.';
        fs.writeFileSync(sb.ownerFile, yaml.dump(doc));
      }
    })
  );
  assert.equal(r.status, 1);
  assert.match(r.err.join('\n'), /changed on disk since it was read; nothing was written/);
  const doc = readOwner(sb);
  assert.equal(doc.layers.tickets.why, 'Another writer got here first.');
  assert.equal(doc.layers.git.details.branch_strategy, 'per-story');
  assert.deepEqual(
    history(sb).map((l) => l.rule),
    ['changed-on-disk']
  );
});

test('commitOwnerWrite refuses a stale sha and an invalid document', () => {
  const sb = sandbox();
  const doc = readOwner(sb);
  assert.throws(() => commitOwnerWrite(sb.ownerFile, doc, undefined, libOpts(sb)), /sha required/);
  assert.throws(() => commitOwnerWrite(sb.ownerFile, doc, 'f'.repeat(64), libOpts(sb)), /changed on disk/);
  const sha = sha256(fs.readFileSync(sb.ownerFile, 'utf8'));
  const bad = { ...doc, layers: { ...doc.layers, tickets: { choice: 'nope', strictness: 'preferred', why: 'w' } } };
  assert.throws(() => commitOwnerWrite(sb.ownerFile, bad, sha, libOpts(sb)), /bad|not an allowed choice/);
  assert.equal(sha256(fs.readFileSync(sb.ownerFile, 'utf8')), sha);
});

// ---------------------------------------------------------------------------
// AC6: container and read-only file
// ---------------------------------------------------------------------------

test('VULCAN_CONTAINER=1 or a read-only owner file: set and accept-deviation refuse and write nothing (AC6)', () => {
  const sb = sandbox();
  const sha = sha256(fs.readFileSync(sb.ownerFile, 'utf8'));
  const c = cli(sb, ['set', 'tickets', '--why', 'x'], { VULCAN_CONTAINER: '1' });
  assert.equal(c.status, 1);
  assert.match(c.stderr, /read-only inside the Vulcan container \(VULCAN_CONTAINER=1\)/);
  const ca = cli(sb, ['accept-deviation', 'acme/widget', 'git'], { VULCAN_CONTAINER: '1' });
  assert.equal(ca.status, 1);
  assert.match(ca.stderr, /VULCAN_CONTAINER=1/);

  fs.chmodSync(sb.ownerFile, 0o400);
  const ro = cli(sb, ['set', 'tickets', '--why', 'x']);
  assert.equal(ro.status, 1);
  assert.match(ro.stderr, /is read-only; settings are not changed through a read-only file/);
  const roa = cli(sb, ['accept-deviation', 'acme/widget', 'git']);
  assert.equal(roa.status, 1);
  assert.match(roa.stderr, /is read-only/);
  fs.chmodSync(sb.ownerFile, 0o600);
  assert.equal(sha256(fs.readFileSync(sb.ownerFile, 'utf8')), sha);
  assert.equal(fs.existsSync(sb.historyFile), false);
});

// ---------------------------------------------------------------------------
// AC7: accept-deviation from the merged override
// ---------------------------------------------------------------------------

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Vulcan Test', GIT_AUTHOR_EMAIL: 'vulcan-test@example.com', GIT_COMMITTER_NAME: 'Vulcan Test', GIT_COMMITTER_EMAIL: 'vulcan-test@example.com' } });

/** A bare origin with a dev branch carrying `override`, cloned under the code root as `widget`. */
function repoWithOverride(sb, override, { prBranchOverride } = {}) {
  const origin = path.join(sb.root, 'origin.git');
  const seed = path.join(sb.root, 'seed');
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'dev', seed]);
  fs.writeFileSync(path.join(seed, 'README.md'), 'widget\n');
  if (override) {
    fs.mkdirSync(path.join(seed, '.vulcan'));
    fs.writeFileSync(path.join(seed, '.vulcan', 'settings.yaml'), yaml.dump(override));
  }
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'seed');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'dev');
  if (prBranchOverride) {
    git(seed, 'checkout', '-q', '-b', 'feature');
    fs.mkdirSync(path.join(seed, '.vulcan'), { recursive: true });
    fs.writeFileSync(path.join(seed, '.vulcan', 'settings.yaml'), yaml.dump(prBranchOverride));
    git(seed, 'add', '-A');
    git(seed, 'commit', '-q', '-m', 'pr override');
    git(seed, 'push', '-q', 'origin', 'feature');
  }
  const checkout = path.join(sb.codeRoot, 'widget');
  execFileSync('git', ['clone', '-q', '-b', 'dev', origin, checkout]);
  return { origin, seed, checkout, commit: git(seed, 'rev-parse', 'origin/dev').trim() };
}

const deviationOverride = (reason = 'This repo ships straight from trunk.') => ({
  schema_version: 1,
  overrides: [{ layer: 'git', choice: 'trunk', reason }]
});

test('accept-deviation records {repo, layer, reason_sha256, accepted_at} from the merged override (AC7)', () => {
  const sb = sandbox();
  const reason = 'This repo ships straight from trunk.';
  const repo = repoWithOverride(sb, deviationOverride(reason));
  // a working-tree edit is never read (S-3)
  fs.writeFileSync(path.join(repo.checkout, '.vulcan', 'settings.yaml'), yaml.dump(deviationOverride('local edit')));
  const r = cli(sb, ['accept-deviation', 'acme/widget', 'git'], { VULCAN_SETTINGS_TRACE: '1' });
  assert.equal(r.stderr.match(/vulcan: settings loaded/g)?.length, 1, r.stderr);
  assert.equal(r.status, 0, r.stderr);
  const list = readOwner(sb).accepted_deviations;
  assert.equal(list.length, 1);
  assert.deepEqual(Object.keys(list[0]), ['repo', 'layer', 'reason_sha256', 'accepted_at']);
  assert.equal(list[0].repo, 'acme/widget');
  assert.equal(list[0].layer, 'git');
  assert.equal(list[0].reason_sha256, sha256(reason));
  assert.ok(!Number.isNaN(Date.parse(list[0].accepted_at)));
  assert.match(r.stdout, new RegExp(`origin/dev @ ${repo.commit.slice(0, 12)}`));
  assert.equal(fs.statSync(sb.ownerFile).mode & 0o777, 0o600);
  const h = history(sb);
  assert.equal(h.length, 1);
  assert.equal(h[0].field, 'accepted_deviations.acme/widget');
  assert.equal(h[0].after, sha256(reason));

  // again: nothing written
  const again = cli(sb, ['accept-deviation', 'acme/widget', 'git']);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /already accepted/);
  assert.equal(history(sb).length, 1);

  // the repo edits its reason: the new hash replaces the old entry
  fs.writeFileSync(path.join(repo.seed, '.vulcan', 'settings.yaml'), yaml.dump(deviationOverride('New reason.')));
  git(repo.seed, 'commit', '-q', '-am', 'new reason');
  git(repo.seed, 'push', '-q', 'origin', 'dev');
  git(repo.checkout, 'checkout', '-q', '--', '.');
  const re = cli(sb, ['accept-deviation', 'acme/widget', 'git']);
  assert.equal(re.status, 0, re.stderr);
  const list2 = readOwner(sb).accepted_deviations;
  assert.equal(list2.length, 1);
  assert.equal(list2[0].reason_sha256, sha256('New reason.'));
  assert.equal(history(sb).at(-1).before, sha256(reason));
});

test('accept-deviation refuses: no checkout, no override, override only on a PR branch, not a deviation, bad args', () => {
  const sb = sandbox();
  const none = cli(sb, ['accept-deviation', 'acme/widget', 'git']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no checkout of acme\/widget/);
  assert.equal(cli(sb, ['accept-deviation', 'not-a-slug', 'git']).status, 1);
  assert.equal(cli(sb, ['accept-deviation', 'acme/widget', 'nope']).status, 1);

  const sb2 = sandbox();
  repoWithOverride(sb2, null, { prBranchOverride: deviationOverride() });
  const pr = cli(sb2, ['accept-deviation', 'acme/widget', 'git']);
  assert.equal(pr.status, 1);
  assert.match(pr.stderr, /has no \.vulcan\/settings\.yaml on its working branch/);

  const sb3 = sandbox();
  // tickets is preferred in the owner file: an override there is not a deviation
  repoWithOverride(sb3, { schema_version: 1, overrides: [{ layer: 'tickets', choice: 'linear', reason: 'Linear here.' }] });
  const nd = cli(sb3, ['accept-deviation', 'acme/widget', 'tickets']);
  assert.equal(nd.status, 1);
  assert.match(nd.stderr, /does not deviate from a required tickets/);
  assert.equal(readOwner(sb3).accepted_deviations, undefined);
});

test('readMergedOverride refuses a credential-shaped override without echoing it', () => {
  const sb = sandbox();
  const row = CREDENTIAL_FIXTURES.find((r) => r.where === 'why');
  repoWithOverride(sb, { schema_version: 1, overrides: [{ layer: 'git', choice: 'trunk', reason: row.value }] });
  assert.throws(
    () => readMergedOverride('acme/widget', { codeRoot: sb.codeRoot }),
    (e) => e.errors && e.errors[0].rule === row.rule && !e.message.includes(row.value)
  );
});

// ---------------------------------------------------------------------------
// AC8: show provenance and last history entry
// ---------------------------------------------------------------------------

test('settings show after a write shows per-layer source and the last history entry (AC8)', () => {
  const sb = sandbox();
  const pre = cli(sb, ['show']);
  assert.match(pre.stdout, /^last change: none recorded$/m);
  assert.equal(cli(sb, ['set', 'git', '--detail', 'branch_strategy=per-epic']).status, 0);
  const r = cli(sb, ['show']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^last change: \S+ cli git\.details\.branch_strategy per-story -> per-epic$/m);
  assert.match(r.stdout, /^git: dev-then-main-merge, required\n(?:.*\n)*? {2}source: owner:/m);
  assert.match(r.stdout, /^memory: [\s\S]*? {2}source: shipped:ours$/m);
  const json = JSON.parse(cli(sb, ['show', '--json']).stdout);
  assert.equal(json.last_change.field, 'details.branch_strategy');
  assert.match(json.layers.find((l) => l.layer === 'git').source, /^owner:/);
  assert.equal(json.layers.find((l) => l.layer === 'memory').source, 'shipped:ours');
});

test('settings show --repo labels overridden layers override:<repo>@<sha> and lists deviations (AC8)', () => {
  const sb = sandbox();
  const repo = repoWithOverride(sb, {
    schema_version: 1,
    overrides: [
      { layer: 'tickets', choice: 'linear', reason: 'Linear here.' },
      { layer: 'git', choice: 'trunk', reason: 'Trunk here.' }
    ]
  });
  const r = cli(sb, ['show', '--repo', 'acme/widget']);
  assert.equal(r.status, 0, r.stderr);
  const sha12 = repo.commit.slice(0, 12);
  assert.match(r.stdout, new RegExp(`^repo override: acme/widget origin/dev@${sha12} `, 'm'));
  assert.match(r.stdout, /^deviation: git in acme\/widget wants trunk, owner requires dev-then-main-merge \(not accepted\)$/m);
  assert.match(r.stdout, new RegExp(`^tickets: linear, preferred\\n(?:.*\\n)*? {2}source: override:acme/widget@${sha12}$`, 'm'));
  assert.match(r.stdout, /^git: dev-then-main-merge, required\n(?:.*\n)*? {2}source: owner:/m);
  const json = JSON.parse(cli(sb, ['show', '--repo', 'acme/widget', '--json']).stdout);
  assert.equal(json.override.commit_sha, repo.commit);
  assert.equal(json.deviations.length, 1);
  assert.equal(json.deviations[0].accepted, false);
  assert.ok(!('reason' in json.deviations[0]));
});

test('a why-only change does not report details inherited from the shipped set as unset', () => {
  const sb = sandbox();
  const r = cli(sb, ['set', 'tickets', '--why', 'Tickets for everything.']);
  assert.equal(r.status, 0, r.stderr);
  const last = history(sb).at(-1);
  assert.equal(last.field, 'why');
  assert.ok(!/unset/.test(r.stdout), r.stdout);
});

test('planLayerSet reports field changes against the effective owner-side record', () => {
  const sb = sandbox();
  const loaded = loadSettings({ ...libOpts(sb), mutating: true });
  const p = planLayerSet(loaded, 'git', { details: ['default_pr_base=development'] });
  assert.equal(p.ok, true);
  assert.deepEqual(p.changes, [{ field: 'details.default_pr_base', before: 'dev', after: 'development' }]);
  assert.equal(p.weakened, false);
  const bad = planLayerSet(loaded, 'nope', { why: 'x' });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].rule, 'unknown-layer');
});

test('accept-deviation through the library with an injected clock', async () => {
  const sb = sandbox();
  repoWithOverride(sb, deviationOverride());
  const r = await runAcceptDeviation(libOpts(sb, { repo: 'acme/widget', layer: 'git', now: () => new Date('2026-12-29T12:00:00Z') }));
  assert.equal(r.status, 0, r.err.join('\n'));
  assert.equal(readOwner(sb).accepted_deviations[0].accepted_at, '2026-12-29T12:00:00.000Z');
});
