// Connections (vulcan#135, PANT-4426): the shared piece in lib/connections.mjs
// against the contract in docs/connections.md. Stores live in temp dirs; the
// end-to-end tests run two apps as real loopback HTTP servers with a fake list
// of running apps, so nothing touches the operator's own apps or folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  ASK_TTL_MS,
  CODE_TTL_MS,
  MISSING_AFTER_MS,
  authorizeRequest,
  connectClient,
  connectionsView,
  createConnectHandler,
  createConnectionStore,
  watchApps
} from '../lib/connections.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-connections-'));

const FLAYR = { id: 'app-flayr-1', name: 'flayr', version: '2.0.0' };
const FAMA = { id: 'app-fama-1', name: 'fama', version: '1.4.0' };
const FLAYR_SCOPES = {
  'posts.read': { label: 'read your posts' },
  'drafts.write': { label: 'save drafts' }
};
const FAMA_SCOPES = { 'campaigns.read': { label: 'read your campaigns' } };

function clock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => {
    t += ms;
  };
  return now;
}

test('ask -> yes -> key: only the allowed scopes, for that pair', () => {
  const flayr = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES });
  const { ask_id, poll_token } = flayr.ask({
    from: FAMA,
    asks: [
      { scope: 'posts.read', why: 'show posts next to drafts' },
      { scope: 'drafts.write', why: 'save drafts' }
    ]
  });
  assert.deepEqual(flayr.poll(ask_id, poll_token), { status: 'pending' });

  const [open] = flayr.openAsks();
  assert.equal(open.from.name, 'fama');
  assert.deepEqual(
    open.items.map((i) => i.label),
    ['read your posts', 'save drafts'],
    'the owner sees the asked app its own labels'
  );

  flayr.allow(ask_id, ['posts.read']);
  const got = flayr.poll(ask_id, poll_token);
  assert.equal(got.status, 'granted');
  assert.deepEqual(got.scopes, ['posts.read']);
  assert.throws(
    () => flayr.poll(ask_id, poll_token),
    { code: 'not_found' },
    'the key is handed out once'
  );

  assert.equal(flayr.authorize({ key: got.key, appId: FAMA.id, scope: 'posts.read' }).ok, true);
  assert.deepEqual(flayr.authorize({ key: got.key, appId: FAMA.id, scope: 'drafts.write' }), {
    ok: false,
    status: 403,
    code: 'scope_not_granted'
  });
  assert.equal(
    flayr.authorize({ key: got.key, appId: 'someone-else', scope: 'posts.read' }).code,
    'not_connected',
    'the key works only for the app it was made for'
  );
});

test('an ask is refused for unknown scopes, no scopes, or itself', () => {
  const s = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES });
  assert.throws(() => s.ask({ from: FAMA, asks: [{ scope: 'secrets.read' }] }), {
    code: 'unknown_scope'
  });
  assert.throws(() => s.ask({ from: FAMA, asks: [] }), { code: 'bad_ask' });
  assert.throws(() => s.ask({ from: FLAYR, asks: [{ scope: 'posts.read' }] }), { code: 'bad_ask' });
  assert.throws(() => s.ask({ asks: [{ scope: 'posts.read' }] }), { code: 'bad_ask' });
});

test('a no gives no key, and a wrong poll token reveals nothing', () => {
  const s = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES });
  const a = s.ask({ from: FAMA, asks: [{ scope: 'posts.read' }] });
  assert.throws(() => s.poll(a.ask_id, 'wrong'), { code: 'not_found' });
  s.deny(a.ask_id);
  assert.deepEqual(s.poll(a.ask_id, a.poll_token), { status: 'denied' });
  assert.equal(s.grants().length, 0);
});

test('a new ask from the same app replaces the open one; asks expire', () => {
  const now = clock();
  const s = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES, now });
  const first = s.ask({ from: FAMA, asks: [{ scope: 'posts.read' }] });
  s.ask({ from: FAMA, asks: [{ scope: 'drafts.write' }] });
  assert.equal(s.openAsks().length, 1);
  assert.throws(() => s.allow(first.ask_id), { code: 'not_found' });
  now.advance(ASK_TTL_MS + 1);
  assert.equal(s.openAsks().length, 0);
});

test('a key nobody collected expires with its ask, and so does its grant', () => {
  const now = clock();
  const s = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES, now });
  const a = s.ask({ from: FAMA, asks: [{ scope: 'posts.read' }] });
  s.allow(a.ask_id);
  now.advance(ASK_TTL_MS + 1);
  assert.throws(() => s.poll(a.ask_id, a.poll_token), { code: 'not_found' });
  assert.equal(s.grants().length, 0);
});

test('pause refuses at once, switching back on works again', () => {
  const s = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES });
  const a = s.ask({ from: FAMA, asks: [{ scope: 'posts.read' }] });
  s.allow(a.ask_id);
  const { key } = s.poll(a.ask_id, a.poll_token);
  s.setPaused(FAMA.id, true);
  assert.equal(s.authorize({ key, appId: FAMA.id, scope: 'posts.read' }).code, 'paused');
  s.setPaused(FAMA.id, false);
  assert.equal(s.authorize({ key, appId: FAMA.id, scope: 'posts.read' }).ok, true);
});

test('a disconnected app key is refused at once, from either side', () => {
  const s = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES });
  const a = s.ask({ from: FAMA, asks: [{ scope: 'posts.read' }] });
  s.allow(a.ask_id);
  const { key } = s.poll(a.ask_id, a.poll_token);
  assert.equal(s.authorize({ key, appId: FAMA.id, scope: 'posts.read' }).ok, true);
  s.disconnect(FAMA.id);
  assert.equal(s.authorize({ key, appId: FAMA.id, scope: 'posts.read' }).status, 401);

  const b = s.ask({ from: FAMA, asks: [{ scope: 'posts.read' }] });
  s.allow(b.ask_id);
  const k2 = s.poll(b.ask_id, b.poll_token).key;
  assert.deepEqual(s.end(k2, FAMA.id), { ended: true });
  assert.equal(
    s.authorize({ key: k2, appId: FAMA.id }).status,
    401,
    'the holder ended its own key'
  );
});

test('an update asking for more needs a new yes; the yes replaces the old key', () => {
  const s = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES });
  const a = s.ask({ from: FAMA, asks: [{ scope: 'posts.read' }] });
  s.allow(a.ask_id);
  const k1 = s.poll(a.ask_id, a.poll_token).key;

  const b = s.ask({ from: { ...FAMA, version: '1.5.0' }, asks: [{ scope: 'drafts.write' }] });
  assert.equal(
    s.authorize({ key: k1, appId: FAMA.id, scope: 'drafts.write' }).code,
    'scope_not_granted',
    'not widened before the yes'
  );
  assert.equal(
    s.authorize({ key: k1, appId: FAMA.id, scope: 'posts.read' }).ok,
    true,
    'old scopes keep working'
  );
  s.allow(b.ask_id);
  const got = s.poll(b.ask_id, b.poll_token);
  assert.deepEqual(got.scopes, ['drafts.write', 'posts.read']);
  assert.equal(s.authorize({ key: got.key, appId: FAMA.id, scope: 'drafts.write' }).ok, true);
  assert.equal(s.authorize({ key: k1, appId: FAMA.id }).status, 401, 'the old key ends');
});

test('an app on another computer needs a one-time code, used once, and still the yes', () => {
  const now = clock();
  const s = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES, now });
  const asks = [{ scope: 'posts.read' }];
  assert.throws(() => s.ask({ from: FAMA, asks }, { remote: true }), { code: 'code_required' });
  const { code } = s.makeCode();
  const a = s.ask({ from: FAMA, asks, code, address: 'https://fama.example' }, { remote: true });
  assert.throws(() => s.ask({ from: FAMA, asks, code }, { remote: true }), {
    code: 'code_required'
  });
  assert.deepEqual(s.poll(a.ask_id, a.poll_token), { status: 'pending' }, 'the code is not a yes');
  const stale = s.makeCode().code;
  now.advance(CODE_TTL_MS + 1);
  assert.throws(() => s.ask({ from: FAMA, asks, code: stale }, { remote: true }), {
    code: 'code_required'
  });
});

test(
  'the store file is owner-only and holds no plain keys for grants',
  { skip: process.platform === 'win32' },
  () => {
    const dir = tmp();
    const file = path.join(dir, 'connections.json');
    const s = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES, file });
    const a = s.ask({ from: FAMA, asks: [{ scope: 'posts.read' }] });
    s.allow(a.ask_id);
    const { key } = s.poll(a.ask_id, a.poll_token);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.ok(!fs.readFileSync(file, 'utf8').includes(key));
    const again = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES, file });
    assert.equal(
      again.authorize({ key, appId: FAMA.id, scope: 'posts.read' }).ok,
      true,
      'survives a restart'
    );
  }
);

test('connectionsView: found, connected, stopped, missing, remote', () => {
  const now = clock();
  const s = createConnectionStore({ self: FLAYR, catalogue: FLAYR_SCOPES, now });
  const entry = (app, port, connect = '/connect') => ({
    ...app,
    url: `http://127.0.0.1:${port}`,
    connect
  });
  const GIG = { id: 'app-gig-1', name: 'gigradar', version: '0.1.0' };

  let v = connectionsView({
    apps: [entry(FLAYR, 1), entry(FAMA, 2), entry(GIG, 3, null)],
    store: s,
    now: now()
  });
  assert.deepEqual(
    v.onThisComputer.map((r) => [r.name, r.canConnect]),
    [
      ['fama', true],
      ['gigradar', false]
    ],
    'itself is not listed; an app without a connect path cannot be connected'
  );

  const a = s.ask({ from: FAMA, asks: [{ scope: 'posts.read' }] });
  v = connectionsView({ apps: [entry(FAMA, 2)], store: s, now: now() });
  assert.equal(v.asks.length, 1);
  s.allow(a.ask_id);
  s.keep(FAMA, {
    key: 'k-from-fama',
    scopes: ['campaigns.read'],
    labels: { 'campaigns.read': 'read your campaigns' }
  });

  v = connectionsView({ apps: [entry(FAMA, 2)], store: s, now: now() });
  assert.equal(v.onThisComputer.length, 0);
  assert.deepEqual(v.connected[0].theyMay, [{ scope: 'posts.read', label: 'read your posts' }]);
  assert.deepEqual(v.connected[0].weMay, [
    { scope: 'campaigns.read', label: 'read your campaigns' }
  ]);
  assert.equal(v.connected[0].state, 'running');

  now.advance(1000);
  v = connectionsView({ apps: [], store: s, now: now() });
  assert.equal(v.connected[0].state, 'stopped', 'a stopped app is shown as such');
  now.advance(MISSING_AFTER_MS + 1);
  v = connectionsView({ apps: [], store: s, now: now() });
  assert.equal(v.connected[0].state, 'missing');

  s.keep(GIG, { key: 'k-remote', scopes: ['jobs.read'], address: 'https://other.example' });
  v = connectionsView({ apps: [], store: s, now: now() });
  assert.deepEqual(
    v.somewhereElse.map((r) => r.name),
    ['gigradar']
  );
});

test('watchApps tells the screen when an app joins or leaves', async () => {
  let apps = [];
  const seen = [];
  const stop = watchApps(
    async () => apps,
    (list) => seen.push(list.map((e) => e.name)),
    { intervalMs: 10 }
  );
  await new Promise((r) => setTimeout(r, 30));
  apps = [{ id: 'x', name: 'fama', url: 'http://127.0.0.1:5' }];
  await new Promise((r) => setTimeout(r, 40));
  apps = [{ id: 'x', name: 'fama', url: 'http://127.0.0.1:6' }];
  await new Promise((r) => setTimeout(r, 40));
  stop();
  assert.deepEqual(seen, [[], ['fama'], ['fama']], 'joins and new ports are both changes');
});

// --- two apps over HTTP -----------------------------------------------------

/** One app: its connect endpoint at /connect, and one data route per scope. */
async function startApp(app, catalogue, file, data) {
  const store = createConnectionStore({ self: app, catalogue, file });
  const connect = createConnectHandler(store);
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const url = new URL(req.url, 'http://x');
    let out;
    if (url.pathname === '/connect' || url.pathname.startsWith('/connect/')) {
      out = await connect({
        method: req.method,
        path: url.pathname.slice('/connect'.length),
        headers: req.headers,
        body: raw ? JSON.parse(raw) : null
      });
    } else if (url.pathname.startsWith('/api/')) {
      const scope = url.pathname.slice('/api/'.length);
      const auth = authorizeRequest(store, req.headers, scope);
      out = auth.ok
        ? { status: 200, body: data[scope] }
        : { status: auth.status, body: { error: auth.code } };
    } else {
      out = { status: 404, body: { error: 'not_found' } };
    }
    res.writeHead(out.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out.body));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const entry = { ...app, url: `http://127.0.0.1:${server.address().port}`, connect: '/connect' };
  return { store, server, entry, stop: () => new Promise((r) => server.close(r)) };
}

/** What an app's Connect button does: ask, the other owner says yes, collect, keep. */
async function connect(fromApp, toApp, asks) {
  const client = connectClient({ self: fromApp.store.self });
  const r = await client.ask(toApp.entry, asks);
  assert.equal(r.status, 202);
  assert.deepEqual(Object.keys(r.body).sort(), ['ask_id', 'poll_token']);
  assert.equal(
    (await client.poll(toApp.entry, r.body.ask_id, r.body.poll_token)).body.status,
    'pending'
  );
  toApp.store.allow(toApp.store.openAsks()[0].ask_id);
  const got = await client.poll(toApp.entry, r.body.ask_id, r.body.poll_token);
  assert.equal(got.body.status, 'granted');
  fromApp.store.keep(toApp.store.self, { key: got.body.key, scopes: got.body.scopes });
}

/** What an adapter does: look the peer up on the list by id, call with the held key. */
async function use(fromApp, peerId, scope, list) {
  const entry = list.find((e) => e.id === peerId);
  const key = fromApp.store.keyFor(peerId);
  const res = await fetch(`${entry.url}/api/${scope}`, {
    headers: {
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      'x-app-id': fromApp.store.self.id
    }
  });
  return { status: res.status, body: await res.json() };
}

test('two apps: connect, use, pause and disconnect in both directions, and survive new ports', async () => {
  const dir = tmp();
  const flayrFile = path.join(dir, 'flayr.json');
  const famaFile = path.join(dir, 'fama.json');
  let flayr = await startApp(FLAYR, FLAYR_SCOPES, flayrFile, { 'posts.read': ['post 1'] });
  let fama = await startApp(FAMA, FAMA_SCOPES, famaFile, { 'campaigns.read': ['spring'] });
  try {
    let list = [flayr.entry, fama.entry];

    // Without a yes, nothing but the public list entry can be read.
    assert.equal((await use(fama, FLAYR.id, 'posts.read', list)).status, 401);
    assert.equal((await use(flayr, FAMA.id, 'campaigns.read', list)).status, 401);
    const peek = await connectClient({ self: FAMA }).check(flayr.entry, 'guess');
    assert.equal(peek.status, 401);

    await connect(fama, flayr, [{ scope: 'posts.read', why: 'show posts' }]);
    await connect(flayr, fama, [{ scope: 'campaigns.read', why: 'tag posts by campaign' }]);
    assert.deepEqual((await use(fama, FLAYR.id, 'posts.read', list)).body, ['post 1']);
    assert.deepEqual((await use(flayr, FAMA.id, 'campaigns.read', list)).body, ['spring']);
    assert.equal(
      (await use(fama, FLAYR.id, 'drafts.write', list)).status,
      403,
      'only what was agreed'
    );

    // Pause on flayr's side holds fama's calls to flayr.
    flayr.store.setPaused(FAMA.id, true);
    assert.equal((await use(fama, FLAYR.id, 'posts.read', list)).body.error, 'paused');
    flayr.store.setPaused(FAMA.id, false);

    // Both restart on new ports; the connection is stored by id, so it holds.
    await flayr.stop();
    await fama.stop();
    flayr = await startApp(FLAYR, FLAYR_SCOPES, flayrFile, { 'posts.read': ['post 1'] });
    fama = await startApp(FAMA, FAMA_SCOPES, famaFile, { 'campaigns.read': ['spring'] });
    const oldPorts = list.map((e) => e.url);
    list = [flayr.entry, fama.entry];
    assert.notDeepEqual(
      list.map((e) => e.url),
      oldPorts
    );
    assert.deepEqual((await use(fama, FLAYR.id, 'posts.read', list)).body, ['post 1']);
    assert.deepEqual((await use(flayr, FAMA.id, 'campaigns.read', list)).body, ['spring']);

    // Disconnect on fama's Connected row ends the pair, both directions:
    // fama forgets its key and ends it on flayr; flayr's key ends with fama's grant.
    const keyBefore = fama.store.keyFor(FLAYR.id);
    const held = fama.store.disconnect(FLAYR.id);
    assert.equal((await connectClient({ self: FAMA }).end(flayr.entry, held.key)).status, 200);
    const reuse = await fetch(`${flayr.entry.url}/api/posts.read`, {
      headers: { authorization: `Bearer ${keyBefore}`, 'x-app-id': FAMA.id }
    });
    assert.equal(reuse.status, 401, 'a disconnected key is refused at once');
    assert.equal((await use(flayr, FAMA.id, 'campaigns.read', list)).status, 401);
    assert.equal(flayr.store.grants().length, 0);
  } finally {
    await flayr.stop();
    await fama.stop();
  }
});
