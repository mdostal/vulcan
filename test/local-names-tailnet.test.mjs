// Tailnet names (PANT-4789, docs/local-names.md section 9). No tailnet here:
// `start` stands in for the helper, and the tests speak to the front door's
// private socket the way the helper does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startLocalApp } from '../lib/local-names/app.mjs';
import { control } from '../lib/local-names/control.mjs';
import { startFrontDoor } from '../lib/local-names/front-door.mjs';
import { checkTailnetName, isTailnetAddress } from '../lib/local-names/tailnet-check.mjs';
import { renderPage } from '../lib/local-names/tailnet-page.mjs';
import { helperPath, safeAuthUrl, spawnNode } from '../lib/local-names/tailnet.mjs';
import {
  PROOF_HEADER,
  changeSettings,
  proofKey,
  readSettings,
  setAllowed,
  setSwitch,
  tailnetDir
} from '../lib/local-names/tailnet-settings.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'local-names.mjs');
const OWNER = 'owner@example.com';
const GUEST = 'guest@example.com';
const HOST = 'widget.example.test';
const skip = process.platform === 'win32' && 'tailnet names are off on Windows';

const until = async (what, f, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

function request(options, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ agent: false, ...options }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
    });
    req.on('upgrade', (res, socket) => resolve({ status: 101, socket }));
    req.on('error', reject);
    req.end(body);
  });
}

/** An app that says who it was told is asking. */
function whoApp() {
  const server = http.createServer((req, res) => {
    if (req.url === '/healthz') return res.end('ok');
    res.end(
      JSON.stringify({ user: req.tailnetUser ?? null, headers: req.headers, raw: req.rawHeaders })
    );
  });
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n');
  });
  return server;
}

/** A front door whose devices are `nodes`: name -> { config, say, die, stopped }. */
async function world(t, options = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ln-tn-'));
  const dir = path.join(base, 'list');
  const state = tailnetDir(dir);
  const nodes = new Map();
  let started = 0;
  const door = await startFrontDoor({
    dir,
    ports: [0],
    tailnet: {
      tickMs: 40,
      helper: () => '/helper',
      start(file, config, { onState, onExit }) {
        started++;
        const node = {
          config,
          stopped: false,
          say: onState,
          die: onExit,
          async stop() {
            node.stopped = true;
          }
        };
        nodes.set(config.name, node);
        return node;
      },
      ...options
    }
  });
  const apps = [];
  t.after(async () => {
    for (const a of apps) await a.stop();
    await door.close();
    fs.rmSync(base, { recursive: true, force: true });
  });
  const app = async (opts = {}) => {
    const a = await startLocalApp(whoApp(), {
      name: 'widget',
      tailnet: 'identity',
      dir,
      frontDoor: false,
      ...opts
    });
    apps.push(a);
    return a;
  };
  const view = async (name = 'widget') =>
    (await control('tailnet', dir)).tailnet.apps.find((a) => a.name === name);
  /** Ask as a device would. */
  const ask = (headers = {}, more = {}) =>
    request({
      socketPath: path.join(dir, '.tn'),
      path: '/',
      headers: {
        host: HOST,
        'x-local-names-node': 'widget',
        'tailscale-user-login': OWNER,
        ...headers
      },
      ...more
    });
  const open = async () => {
    setSwitch(state, 'widget', true);
    const node = await until('the device starts', () => {
      const n = nodes.get('widget');
      return n && !n.stopped && n;
    });
    node.say({ state: 'ready', host: HOST, owner: OWNER });
    await until('the name opens', async () => (await view())?.state === 'ready');
    return node;
  };
  return { dir, state, nodes, door, app, view, ask, open, started: () => started };
}

test(
  'tailnet: off by default; a running app starts no device and writes nothing',
  { skip },
  async (t) => {
    const w = await world(t);
    await w.app();
    assert.equal((await w.view()).state, 'off');
    await new Promise((r) => setTimeout(r, 300)); // several passes of the watcher
    assert.equal(w.started(), 0);
    assert.equal(fs.existsSync(w.state), false);
    assert.equal(proofKey(w.dir), null);
  }
);

test(
  'tailnet: without the helper the app runs as before, and only the status says why',
  { skip },
  async (t) => {
    const w = await world(t, { helper: () => null });
    setSwitch(w.state, null, true);
    const app = await w.app();
    assert.equal((await fetch(`${app.directUrl}/`)).status, 200);
    assert.equal((await w.view()).state, 'no_helper');
    assert.equal(w.started(), 0);
  }
);

test(
  'tailnet: only an app that opted in gets a device, also with every app on',
  { skip },
  async (t) => {
    const w = await world(t);
    setSwitch(w.state, null, true);
    await w.app();
    await w.app({ name: 'plain', tailnet: undefined });
    await until('the device starts', () => w.nodes.get('widget'));
    assert.equal((await w.view('plain')).state, 'not_supported');
    assert.equal(w.nodes.has('plain'), false);
  }
);

test(
  'tailnet: the owner gets in and the app is told who, others are refused',
  { skip },
  async (t) => {
    const w = await world(t);
    const app = await w.app();
    await w.open();

    const mine = await w.ask({ 'tailscale-user-name': 'O', [PROOF_HEADER]: 'made-up' });
    assert.equal(mine.status, 200);
    const seen = JSON.parse(mine.body);
    assert.deepEqual(seen.user, { login: OWNER, name: 'O' });
    assert.equal(seen.headers[PROOF_HEADER], undefined, 'the app never sees the key');
    assert.ok(!mine.body.includes(proofKey(w.dir)));

    assert.equal((await w.ask({ 'tailscale-user-login': GUEST })).status, 403);
    assert.equal((await w.ask({ 'tailscale-user-login': '' })).status, 403);
    assert.equal((await w.ask({ 'tailscale-funnel-request': '?1' })).status, 403);
    assert.equal((await w.ask({ Tailscale_Funnel_Request: '?1' })).status, 403);
    assert.equal((await w.ask({ host: 'evil.example' })).status, 421);
    assert.equal((await w.ask({ host: 'widget.localhost' })).status, 421);
    assert.equal((await w.ask({ 'x-local-names-node': 'other' })).status, 404);

    // The same headers from any other program reach the app as nobody.
    const local = await request({
      port: app.port,
      host: '127.0.0.1',
      headers: { 'tailscale-user-login': OWNER, [PROOF_HEADER]: 'made-up' }
    });
    const nobody = JSON.parse(local.body);
    assert.equal(nobody.user, null);
    assert.ok(!nobody.raw.some((h) => /tailscale|proof/i.test(h)));
    // And through the .localhost address, whoever claims what.
    const front = await request({
      port: w.door.port,
      host: '127.0.0.1',
      headers: {
        host: 'widget.localhost',
        'tailscale-user-login': OWNER,
        Tailscale_User_Login: OWNER
      }
    });
    assert.equal(JSON.parse(front.body).user, null);
    assert.ok(!/owner@/.test(front.body));
  }
);

test(
  'tailnet: letting one person in, and taking them off ends what they have open',
  { skip },
  async (t) => {
    const w = await world(t);
    await w.app();
    await w.open();
    setAllowed(w.state, 'Guest@Example.com', true);
    await until(
      'the guest is let in',
      async () => (await w.ask({ 'tailscale-user-login': GUEST })).status === 200
    );
    const ws = await w.ask({ 'tailscale-user-login': GUEST, connection: 'Upgrade', upgrade: 'x' });
    assert.equal(ws.status, 101);
    const ended = new Promise((r) => ws.socket.on('close', r));
    ws.socket.on('error', () => {});
    ws.socket.resume();
    setAllowed(w.state, GUEST, false);
    await ended;
    assert.equal((await w.ask({ 'tailscale-user-login': GUEST })).status, 403);
    for (const bad of ['*', '*@example.com', 'a@b, c@d', '', 'nobody'])
      assert.throws(() => setAllowed(w.state, bad, true), /not one tailnet login/);
  }
);

test('tailnet: the name goes away with the switch and with the app', { skip }, async (t) => {
  const w = await world(t);
  let app = await w.app();
  let node = await w.open();
  setSwitch(w.state, 'widget', false);
  await until('the device stops', () => node.stopped);
  await until('the name is gone', async () => (await w.ask()).status === 404);

  w.nodes.clear();
  node = await w.open();
  await app.stop();
  await until('the device stops with the app', () => node.stopped);
  w.nodes.clear();
  app = await w.app();
  const again = await until('it comes back', () => w.nodes.get('widget'));
  assert.equal(again.config.dir, node.config.dir, 'the same device, so the same name');
});

test('tailnet: closed until the check passed, and down when it fails', { skip }, async (t) => {
  let answer;
  const w = await world(t, { check: () => new Promise((r) => (answer = r)) });
  await w.app();
  setSwitch(w.state, 'widget', true);
  const node = await until('the device starts', () => w.nodes.get('widget'));
  node.say({ state: 'ready', host: HOST, owner: OWNER });
  await until('the check runs', () => answer);
  assert.equal((await w.ask()).status, 503, 'not even the owner before the check');
  answer([{ id: 'loopback-only', result: 'failed', text: 'its port answers on the network' }]);
  await until('taken down', () => node.stopped);
  const v = await w.view();
  assert.equal(v.state, 'unsafe');
  assert.match(v.message, /answers on the network/);
  assert.equal((await w.ask()).status, 404);
  node.say({ state: 'ready', host: HOST, owner: OWNER });
  assert.equal((await w.view()).state, 'unsafe', 'it does not open itself again');
});

test(
  'tailnet: a required line that could not be tried keeps the name closed',
  { skip },
  async (t) => {
    let tried = 0;
    const w = await world(t, {
      check: async () => (
        tried++,
        [{ id: 'stranger', result: 'not_checked', required: true, text: '' }]
      )
    });
    await w.app();
    setSwitch(w.state, 'widget', true);
    (await until('the device starts', () => w.nodes.get('widget'))).say({
      state: 'ready',
      host: HOST,
      owner: OWNER
    });
    await until('the check ran', () => tried);
    assert.equal((await w.view()).state, 'checking');
    assert.equal((await w.ask()).status, 503);
  }
);

test('tailnet: a tagged device has no owner, so only named people get in', { skip }, async (t) => {
  const w = await world(t, { check: async () => [] });
  await w.app();
  setSwitch(w.state, 'widget', true);
  (await until('the device starts', () => w.nodes.get('widget'))).say({
    state: 'ready',
    host: HOST
  });
  await until('up', async () => (await w.view()).state === 'ready');
  assert.equal((await w.ask()).status, 403);
  assert.equal((await w.ask({ 'tailscale-user-login': 'null' })).status, 403);
});

test(
  'tailnet check: each line fails loudly when what it tries gets through',
  { skip },
  async (t) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ln-tn-'));
    const socket = path.join(base, 's');
    // A front door and an app that let everybody in.
    const wide = http.createServer((req, res) => res.end('hello'));
    await new Promise((r) => wide.listen(socket, r));
    const app = http.createServer((req, res) => res.end('hello'));
    await new Promise((r) => app.listen(0, '127.0.0.1', r));
    t.after(() => {
      wide.close();
      app.close();
      fs.rmSync(base, { recursive: true, force: true });
    });
    const entry = { name: 'widget', url: `http://127.0.0.1:${app.address().port}`, health: '/' };
    const results = async (o) =>
      Object.fromEntries(
        (
          await checkTailnetName({
            entry,
            host: 'widget.tail1.ts.net',
            owner: OWNER,
            socket,
            addresses: ['127.0.0.1'],
            lookup: async () => ['203.0.113.9'],
            ...o
          })
        ).map((r) => [r.id, r.result])
      );
    assert.deepEqual(await results({}), {
      stranger: 'failed',
      nobody: 'failed',
      funnel: 'failed',
      'other-host': 'failed',
      'past-the-front-door': 'failed',
      'loopback-only': 'failed',
      'not-public': 'failed'
    });
    const blind = await results({ socket: `${socket}-none`, lookup: async () => null });
    assert.equal(blind.stranger, 'not_checked');
    assert.equal(blind['not-public'], 'not_checked');
    assert.equal((await results({ lookup: async () => ['100.64.0.9'] }))['not-public'], 'passed');
    assert.ok(isTailnetAddress('fd7a:115c:a1e0::1'));
    assert.ok(!isTailnetAddress('100.128.0.1'));
  }
);

test(
  'tailnet page: shows the switches, and only its own forms can flip one',
  { skip },
  async (t) => {
    const w = await world(t);
    await w.app();
    const host = `front-door.localhost:${w.door.port}`;
    const page = (p, headers = {}, body) =>
      request(
        {
          port: w.door.port,
          host: '127.0.0.1',
          path: p,
          method: body === undefined ? 'GET' : 'POST',
          headers: { host, ...headers }
        },
        body
      );
    const own = { origin: `http://${host}`, 'content-type': 'application/x-www-form-urlencoded' };
    const first = await page('/');
    assert.equal(first.status, 200);
    assert.match(first.body, /Turn on widget/);
    assert.match(first.headers['content-security-policy'], /frame-ancestors 'none'/);

    for (const headers of [
      { ...own, origin: 'http://widget.localhost' },
      { ...own, origin: 'null' },
      { 'content-type': own['content-type'] },
      { ...own, 'sec-fetch-site': 'same-site' },
      { ...own, 'content-type': 'text/plain' }
    ])
      assert.equal((await page('/switch', headers, 'app=widget&on=yes')).status, 403);
    assert.equal(readSettings(w.state).apps.widget, undefined);
    assert.equal((await page('/switch', own, 'on=yes')).status, 400, 'no app named is not "all"');

    assert.equal((await page('/switch', own, 'app=widget&on=yes')).status, 303);
    assert.equal(readSettings(w.state).apps.widget, true);
    assert.equal((await page('/people', own, `login=${GUEST}&allow=yes`)).status, 303);
    assert.deepEqual(readSettings(w.state).allow, [GUEST]);
    assert.equal((await page('/switch', own, 'app=&on=no')).status, 303);
    assert.equal(readSettings(w.state).all, false);
    // The page is not reachable from the tailnet.
    await w.open();
    assert.equal((await w.ask({ host })).status, 421);

    const html = renderPage({
      apps: [{ name: 'widget', on: true, state: 'error', message: '<img src=x>' }],
      settings: { all: false, allow: [] }
    });
    assert.ok(!html.includes('<img'));
  }
);

test(
  'tailnet settings: private files, unreadable means off, "all" resets each app',
  { skip },
  () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ln-tn-'));
    try {
      const dir = path.join(base, 'list');
      const state = tailnetDir(dir);
      assert.equal(readSettings(state).all, false);
      setSwitch(state, 'widget', false);
      setSwitch(state, null, true);
      const file = path.join(state, 'settings.json');
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.equal(fs.statSync(state).mode & 0o777, 0o700);
      assert.equal(readSettings(state).all, true);
      fs.writeFileSync(file, '{');
      assert.equal(readSettings(state).all, false);
      assert.match(readSettings(state).error, /not valid; tailnet names are off/);

      fs.mkdirSync(dir, { mode: 0o700 });
      const key = proofKey(dir, { create: true });
      assert.ok(key.length >= 32);
      assert.equal(proofKey(dir), key);
      fs.chmodSync(path.join(dir, '.tailnet-proof'), 0o644);
      assert.equal(proofKey(dir), null, 'a key others can read proves nothing');

      const home = { HOME: '/h' };
      assert.equal(
        tailnetDir('/h/.local/state/local-names', home, 'linux').startsWith('/h/'),
        true
      );
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
);

test('tailnet: the helper gets its config on stdin and ends with it', { skip }, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ln-tn-'));
  try {
    const fake = path.join(base, 'helper');
    fs.writeFileSync(
      fake,
      `#!${process.execPath}
let n = 0;
process.stdin.on('data', (d) => { if (!n++) console.log('noise\\n' + JSON.stringify({ state: 'ready', got: JSON.parse(d), argv: process.argv.length })); });
process.stdin.on('end', () => process.exit(0));
`,
      { mode: 0o755 }
    );
    let state;
    let exits = 0;
    const node = spawnNode(
      fake,
      { name: 'widget', auth_key: 'k' },
      { onState: (s) => (state = s), onExit: () => exits++ }
    );
    await until('the helper answers', () => state);
    assert.deepEqual(state, { state: 'ready', got: { name: 'widget', auth_key: 'k' }, argv: 2 });
    await node.stop();
    assert.equal(exits, 1);

    let failed = 0;
    await spawnNode(path.join(base, 'none'), {}, { onState() {}, onExit: () => failed++ }).stop();
    assert.equal(failed, 1);
    assert.equal(helperPath(base, {}), null);
    assert.equal(helperPath(base, { LOCAL_NAMES_TAILNET_HELPER: fake }), fake);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
  assert.equal(safeAuthUrl('https://login.tailscale.com/a/1'), 'https://login.tailscale.com/a/1');
  for (const bad of [
    'http://login.tailscale.com/a',
    'https://login.tailscale.com.evil.example/',
    'javascript:1',
    undefined
  ])
    assert.equal(safeAuthUrl(bad), null);
});

test(
  'tailnet command: switches, one login, a key by its path, and a loud check',
  { skip },
  async (t) => {
    const w = await world(t);
    await w.app();
    const cli = (...args) =>
      new Promise((resolve) => {
        execFile(
          process.execPath,
          [CLI, 'tailnet', ...args],
          { env: { ...process.env, LOCAL_NAMES_DIR: w.dir } },
          (e, stdout, stderr) => resolve({ code: e?.code ?? 0, stdout, stderr })
        );
      });
    assert.match((await cli()).stdout, /every app: off/);
    assert.equal((await cli('on')).code, 2, 'every app needs --all');
    assert.equal((await cli('on', 'widget')).code, 0);
    assert.equal(readSettings(w.state).apps.widget, true);
    assert.equal((await cli('allow', GUEST)).code, 0);
    assert.deepEqual(readSettings(w.state).allow, [GUEST]);
    assert.equal((await cli('key', '/run/keys/tailnet')).code, 0);
    assert.equal(readSettings(w.state).auth_key_file, '/run/keys/tailnet');

    const node = await w.open();
    assert.match((await w.view()).key_error ?? '', /could not be read|^$/);
    const good = await cli('check');
    assert.equal(good.code, 0, good.stdout);
    assert.match(good.stdout, /ok\twidget/);
    assert.match(good.stdout, /not checked: a real try from a device outside the tailnet/);

    // A name that was taken down fails the check too.
    changeSettings(w.state, (s) => (s.allow = []));
    node.die();
    assert.equal((await w.view()).state, 'error');
  }
);
