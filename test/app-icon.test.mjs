// vs-21 (PANT-4006): app.icon, the owner's choice of the maker or the furnace.
//
// It lives in the owner file beside the layers, has no strictness, and never
// changes what a run reports: provision, check (baseline report) and report
// (maintain / nurse) output stays byte for byte the same with an icon chosen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  APP_ICONS,
  DEFAULT_APP_ICON,
  appIcon,
  appendHistory,
  loadSettings,
  provenance,
  saveAppIcon,
  sha256,
  validateSettings,
  withoutAppBlock,
  SettingsError
} from '../lib/settings.mjs';
import { renderRules } from '../lib/rule-file.mjs';
import { SCENARIOS, runScenarioWithSettings } from './helpers/golden-scenarios.mjs';

const OWNER = [
  'schema_version: 1',
  'base: ours',
  'layers:',
  '  tickets:',
  '    choice: multica',
  '    strictness: preferred',
  '    why: We track work on tickets.',
  ''
].join('\n');

function sandbox(text = OWNER) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-app-icon-'));
  const home = path.join(root, 'home');
  const codeRoot = path.join(root, 'code');
  fs.mkdirSync(path.join(home, '.vulcan'), { recursive: true });
  fs.mkdirSync(codeRoot);
  const env = { VULCAN_HOME: path.join(home, '.vulcan'), VULCAN_CODE_ROOT: codeRoot };
  const file = path.join(home, '.vulcan', 'settings.yaml');
  if (text !== null) fs.writeFileSync(file, text, { mode: 0o600 });
  return { root, home, codeRoot, env, file, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('the two icons are the maker (default) and the furnace', () => {
  assert.deepEqual([...APP_ICONS], ['maker', 'furnace']);
  assert.equal(DEFAULT_APP_ICON, 'maker');
});

test('AC1: with no app.icon the maker is shown and nothing is written', () => {
  const sb = sandbox();
  try {
    const before = fs.readFileSync(sb.file);
    const loaded = loadSettings({ env: sb.env, home: sb.home });
    assert.equal(appIcon(loaded.doc), 'maker');
    assert.equal(appIcon({ schema_version: 1 }), 'maker');
    assert.equal(appIcon(null), 'maker');
    assert.equal(appIcon({ app: { icon: 'bob' } }), 'maker');
    assert.deepEqual(fs.readFileSync(sb.file), before);
    assert.equal(fs.existsSync(path.join(sb.env.VULCAN_HOME, 'settings-history.jsonl')), false);
  } finally {
    sb.done();
  }
});

test('AC5: any other value is refused by the validator, which names the path', () => {
  for (const icon of ['bob', 'Maker', '', 1, null, true, ['maker'], { name: 'maker' }]) {
    const r = validateSettings({ schema_version: 1, app: { icon } }, { kind: 'owner' });
    assert.equal(r.ok, false, JSON.stringify(icon));
    assert.ok(r.errors.some((e) => e.path === 'app.icon'), JSON.stringify(r.errors));
    // Errors never echo the value.
    if (typeof icon === 'string' && icon) assert.doesNotMatch(JSON.stringify(r.errors), new RegExp(`"${icon}"`));
  }
  const extra = validateSettings({ schema_version: 1, app: { icon: 'maker', theme: 'dark' } }, { kind: 'owner' });
  assert.equal(extra.ok, false);
  assert.ok(extra.errors.some((e) => e.path === 'app.theme'), JSON.stringify(extra.errors));
  const notObj = validateSettings({ schema_version: 1, app: 'furnace' }, { kind: 'owner' });
  assert.equal(notObj.ok, false);
  assert.ok(notObj.errors.some((e) => e.path === 'app'), JSON.stringify(notObj.errors));
  for (const icon of APP_ICONS) {
    assert.deepEqual(validateSettings({ schema_version: 1, app: { icon } }, { kind: 'owner' }), { ok: true, errors: [] });
  }
});

test('app never reaches a repo: a repo override, a shipped set or a layer patch may not carry it', () => {
  for (const kind of ['override', 'patch', 'set']) {
    const r = validateSettings({ schema_version: 1, app: { icon: 'furnace' } }, { kind });
    assert.equal(r.ok, false, kind);
  }
});

test('withoutAppBlock drops only the top-level app block', () => {
  assert.equal(withoutAppBlock(OWNER), OWNER);
  assert.equal(withoutAppBlock(`${OWNER}app:\n  icon: furnace\n`), OWNER);
  assert.equal(withoutAppBlock(`schema_version: 1\napp: {icon: furnace}\nbase: ours\n`), 'schema_version: 1\nbase: ours\n');
  assert.equal(withoutAppBlock(`schema_version: 1\napp:\n  icon: maker\n\nbase: ours\n`), 'schema_version: 1\n\nbase: ours\n');
  // A layer detail named app is not the top-level block.
  const nested = 'schema_version: 1\nlayers:\n  git:\n    app: x\n';
  assert.equal(withoutAppBlock(nested), nested);
});

test('saveAppIcon appends the block, keeps every other byte, 0600, and the provenance hash stays', () => {
  const sb = sandbox();
  try {
    const p0 = provenance(loadSettings({ env: sb.env, home: sb.home }));
    const r = saveAppIcon(sb.file, 'furnace', { env: sb.env, home: sb.home, expectedSha: sha256(OWNER) });
    assert.equal(r.changed, true);
    assert.equal(r.before, 'maker');
    assert.equal(r.icon, 'furnace');
    const text = fs.readFileSync(sb.file, 'utf8');
    assert.equal(text, `${OWNER}app:\n  icon: furnace\n`);
    assert.equal(r.sha256_after, sha256(text));
    assert.equal(fs.statSync(sb.file).mode & 0o777, 0o600);
    const loaded = loadSettings({ env: sb.env, home: sb.home });
    assert.equal(appIcon(loaded.doc), 'furnace');
    assert.deepEqual(provenance(loaded), p0);
    assert.equal(loaded.sha256, sha256(text), 'the ETag hash is still the whole file');

    // Back to the maker: replaced in place, still the same provenance.
    const r2 = saveAppIcon(sb.file, 'maker', { env: sb.env, home: sb.home });
    assert.equal(r2.before, 'furnace');
    assert.equal(fs.readFileSync(sb.file, 'utf8'), `${OWNER}app:\n  icon: maker\n`);
    assert.deepEqual(provenance(loadSettings({ env: sb.env, home: sb.home })), p0);

    // Same value again: nothing written.
    const mtime = fs.statSync(sb.file).mtimeMs;
    const r3 = saveAppIcon(sb.file, 'maker', { env: sb.env, home: sb.home });
    assert.equal(r3.changed, false);
    assert.equal(fs.statSync(sb.file).mtimeMs, mtime);
  } finally {
    sb.done();
  }
});

test('saveAppIcon replaces an app block in the middle of the file in place', () => {
  const text = `schema_version: 1\napp:\n  icon: maker\nbase: ours\nlayers:\n  tickets:\n    choice: multica\n    strictness: preferred\n    why: We track work on tickets.\n`;
  const sb = sandbox(text);
  try {
    saveAppIcon(sb.file, 'furnace', { env: sb.env, home: sb.home });
    assert.equal(fs.readFileSync(sb.file, 'utf8'), text.replace('icon: maker', 'icon: furnace'));
  } finally {
    sb.done();
  }
});

test('saveAppIcon on a file without a trailing newline adds one before the block', () => {
  const sb = sandbox(OWNER.trimEnd());
  try {
    saveAppIcon(sb.file, 'furnace', { env: sb.env, home: sb.home });
    assert.equal(fs.readFileSync(sb.file, 'utf8'), `${OWNER}app:\n  icon: furnace\n`);
  } finally {
    sb.done();
  }
});

test('saveAppIcon refuses a bad icon, a stale sha and a file under the code root; nothing is written', () => {
  const sb = sandbox();
  try {
    assert.throws(
      () => saveAppIcon(sb.file, 'bob', { env: sb.env, home: sb.home }),
      (e) => e instanceof SettingsError && e.errors[0].path === 'app.icon'
    );
    assert.throws(
      () => saveAppIcon(sb.file, 'furnace', { env: sb.env, home: sb.home, expectedSha: 'f'.repeat(64) }),
      (e) => e.errors[0].rule === 'changed-on-disk'
    );
    assert.equal(fs.readFileSync(sb.file, 'utf8'), OWNER);
    const inside = path.join(sb.codeRoot, 'settings.yaml');
    fs.writeFileSync(inside, OWNER);
    assert.throws(() => saveAppIcon(inside, 'furnace', { env: sb.env, home: sb.home }), /under the code root/);
    assert.equal(fs.readFileSync(inside, 'utf8'), OWNER);
  } finally {
    sb.done();
  }
});

test('history: an app line holds icon names only', () => {
  const sb = sandbox();
  try {
    const file = path.join(sb.root, 'h.jsonl');
    const rec = appendHistory(
      { actor: 'server', app: true, before: 'maker', after: 'furnace', file_sha_before: 'a', file_sha_after: 'b', extra: 'x' },
      { file, now: () => new Date('2026-12-29T00:00:00Z') }
    );
    assert.deepEqual(rec, {
      ts: '2026-12-29T00:00:00.000Z',
      actor: 'server',
      field: 'app.icon',
      before: 'maker',
      after: 'furnace',
      file_sha_before: 'a',
      file_sha_after: 'b'
    });
    const odd = appendHistory({ actor: 'server', app: true, before: 'sk-secret', after: 'furnace' }, { file });
    assert.equal(odd.before, null);
  } finally {
    sb.done();
  }
});

test('the rule file a repo gets is the same with an icon chosen', () => {
  const sb = sandbox();
  try {
    const before = renderRules(loadSettings({ env: sb.env, home: sb.home }));
    saveAppIcon(sb.file, 'furnace', { env: sb.env, home: sb.home });
    const after = renderRules(loadSettings({ env: sb.env, home: sb.home }));
    assert.equal(after, before);
    assert.doesNotMatch(after, /furnace|app\.icon/);
  } finally {
    sb.done();
  }
});

// AC6: provision, check (baseline report) and report (maintain, nurse) runs
// against the recording fakes, once with the plain owner file and once after
// the furnace was chosen in it: stdout, stderr, pushes, PRs, Multica calls and
// the settings provenance are all the same.
for (const name of ['provision-kickoff', 'provision-dry', 'baseline-report', 'maintain', 'nurse']) {
  test(`AC6: ${name} output is byte for byte the same with an icon chosen`, async () => {
    const sb = sandbox();
    try {
      const scenario = SCENARIOS.find((s) => s.name === name);
      const run = () => runScenarioWithSettings(scenario, { extraEnv: { VULCAN_SETTINGS: sb.file } });
      const before = await run();
      assert.equal(before.settings.source, sb.file, before.golden.stderr);
      saveAppIcon(sb.file, 'furnace', { env: sb.env, home: sb.home });
      const after = await run();
      assert.equal(JSON.stringify(after.golden), JSON.stringify(before.golden));
      assert.equal(JSON.stringify(after.settings), JSON.stringify(before.settings));
      assert.equal(after.stderr, before.stderr);
    } finally {
      sb.done();
    }
  });
}
