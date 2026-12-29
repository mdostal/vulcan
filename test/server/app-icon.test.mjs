// vs-21 (PANT-4006): GET/PATCH /settings/app, the owner's icon choice.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { buildServer } from '../../server/index.mjs';
import { ensureServerToken } from '../../server/settings-routes.mjs';
import { loadSettings, provenance } from '../../lib/settings.mjs';

const OWNER = {
  schema_version: 1,
  base: 'ours',
  layers: { tickets: { choice: 'multica', strictness: 'preferred', why: 'We track work on tickets.' } }
};

function sandbox({ owner = OWNER, env: extraEnv = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-app-icon-server-'));
  const home = path.join(root, 'home');
  const vh = path.join(home, '.vulcan');
  fs.mkdirSync(vh, { recursive: true });
  const ownerFile = path.join(vh, 'settings.yaml');
  if (owner) fs.writeFileSync(ownerFile, yaml.dump(owner), { mode: 0o600 });
  const env = { VULCAN_HOME: vh, VULCAN_CODE_ROOT: path.join(root, 'code'), ...extraEnv };
  const token = ensureServerToken({ env, home }).token;
  const app = buildServer({ env, home, workspacesFile: path.join(root, 'workspaces.yaml'), hiveConfigPath: path.join(root, 'hive.config.yaml') });
  const historyFile = path.join(vh, 'settings-history.jsonl');
  return {
    env,
    home,
    app,
    ownerFile,
    token,
    text: () => (fs.existsSync(ownerFile) ? fs.readFileSync(ownerFile, 'utf8') : null),
    history: () =>
      fs.existsSync(historyFile) ? fs.readFileSync(historyFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [],
    done: async () => {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
}

async function etagOf(sb) {
  return (await sb.app.inject({ method: 'GET', url: '/settings' })).headers.etag;
}

async function patchApp(sb, body, { ifMatch, auth = true, raw } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth) headers.authorization = `Bearer ${sb.token}`;
  const tag = ifMatch === undefined ? await etagOf(sb) : ifMatch;
  if (tag !== null) headers['if-match'] = tag;
  return sb.app.inject({ method: 'PATCH', url: '/settings/app', headers, payload: raw ?? JSON.stringify(body) });
}

test('GET /settings/app and GET /settings say the maker when app.icon is absent; nothing is written (AC1)', async () => {
  const sb = sandbox();
  try {
    const before = sb.text();
    const r = await sb.app.inject({ method: 'GET', url: '/settings/app' });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.json(), { icon: 'maker', icons: ['maker', 'furnace'] });
    const all = await sb.app.inject({ method: 'GET', url: '/settings' });
    assert.deepEqual(all.json().app, { icon: 'maker', icons: ['maker', 'furnace'] });
    assert.equal(sb.text(), before);
    assert.deepEqual(sb.history(), []);
  } finally {
    await sb.done();
  }
});

test('GET /settings/app with no owner file still answers the maker', async () => {
  const sb = sandbox({ owner: null });
  try {
    const r = await sb.app.inject({ method: 'GET', url: '/settings/app' });
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().icon, 'maker');
    assert.equal(sb.text(), null);
  } finally {
    await sb.done();
  }
});

test('PATCH /settings/app {icon: furnace} saves, returns the new ETag, logs one history line; GET shows it (AC3)', async () => {
  const sb = sandbox();
  try {
    const p0 = provenance(loadSettings({ env: sb.env, home: sb.home }));
    const r = await patchApp(sb, { icon: 'furnace' });
    assert.equal(r.statusCode, 200, r.body);
    const body = r.json();
    assert.equal(body.changed, true);
    assert.equal(body.icon, 'furnace');
    assert.equal(r.headers.etag, `"${body.sha256}"`);
    assert.equal(await etagOf(sb), r.headers.etag);
    assert.match(sb.text(), /\napp:\n {2}icon: furnace\n$/);
    assert.equal((await sb.app.inject({ method: 'GET', url: '/settings/app' })).json().icon, 'furnace');
    const h = sb.history();
    assert.equal(h.length, 1);
    assert.equal(h[0].field, 'app.icon');
    assert.equal(h[0].before, 'maker');
    assert.equal(h[0].after, 'furnace');
    // The layers and every run's provenance are untouched.
    const layers = (await sb.app.inject({ method: 'GET', url: '/settings' })).json().layers;
    assert.ok(!JSON.stringify(layers).includes('furnace'));
    assert.deepEqual(provenance(loadSettings({ env: sb.env, home: sb.home })), p0);

    // The same value again: 200, unchanged, no second history line.
    const again = await patchApp(sb, { icon: 'furnace' });
    assert.equal(again.statusCode, 200);
    assert.equal(again.json().changed, false);
    assert.equal(sb.history().length, 1);
  } finally {
    await sb.done();
  }
});

test('a later layer PATCH keeps the chosen icon', async () => {
  const sb = sandbox();
  try {
    assert.equal((await patchApp(sb, { icon: 'furnace' })).statusCode, 200);
    const r = await sb.app.inject({
      method: 'PATCH',
      url: '/settings/layers/tickets',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${sb.token}`, 'if-match': await etagOf(sb) },
      payload: JSON.stringify({ why: 'Tickets keep the swarm aligned.' })
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await sb.app.inject({ method: 'GET', url: '/settings/app' })).json().icon, 'furnace');
  } finally {
    await sb.done();
  }
});

test('PATCH /settings/app refuses any other value with 422 naming app.icon; nothing written (AC5)', async () => {
  const sb = sandbox();
  try {
    const before = sb.text();
    for (const body of [{ icon: 'bob' }, { icon: 1 }, { icon: null }, { theme: 'dark' }, {}, ['furnace']]) {
      const r = await patchApp(sb, body);
      assert.equal(r.statusCode, 422, JSON.stringify(body));
      const paths = r.json().errors.map((e) => e.path);
      assert.ok(paths.some((p) => p.startsWith('app')), JSON.stringify(r.json()));
      if (body && body.icon !== undefined && !Array.isArray(body)) assert.ok(paths.includes('app.icon'));
    }
    assert.equal(sb.text(), before);
  } finally {
    await sb.done();
  }
});

test('PATCH /settings/app: 401 without the token, 428 without If-Match, 412 on a stale ETag', async () => {
  const sb = sandbox();
  try {
    const before = sb.text();
    assert.equal((await patchApp(sb, { icon: 'furnace' }, { auth: false })).statusCode, 401);
    assert.equal((await patchApp(sb, { icon: 'furnace' }, { ifMatch: null })).statusCode, 428);
    assert.equal((await patchApp(sb, { icon: 'furnace' }, { ifMatch: `"${'0'.repeat(64)}"` })).statusCode, 412);
    assert.equal(sb.text(), before);
  } finally {
    await sb.done();
  }
});

test('PATCH /settings/app: 409 with no owner file, and in a container', async () => {
  const none = sandbox({ owner: null });
  try {
    const r = await patchApp(none, { icon: 'furnace' }, { ifMatch: '*' });
    assert.equal(r.statusCode, 409);
    assert.equal(r.json().errors[0].rule, 'no-owner-file');
    assert.equal(none.text(), null);
  } finally {
    await none.done();
  }
  const box = sandbox({ env: { VULCAN_CONTAINER: '1' } });
  try {
    const before = box.text();
    const r = await patchApp(box, { icon: 'furnace' });
    assert.equal(r.statusCode, 409);
    assert.equal(r.json().errors[0].rule, 'read-only');
    assert.equal(box.text(), before);
  } finally {
    await box.done();
  }
});

test('a layer PATCH cannot carry app', async () => {
  const sb = sandbox();
  try {
    const r = await sb.app.inject({
      method: 'PATCH',
      url: '/settings/layers/tickets',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${sb.token}`, 'if-match': await etagOf(sb) },
      payload: JSON.stringify({ app: { icon: 'furnace' } })
    });
    assert.equal(r.statusCode, 422);
    assert.doesNotMatch(sb.text(), /furnace/);
  } finally {
    await sb.done();
  }
});
