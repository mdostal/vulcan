// The local-names standard (vulcan#134, PANT-4425): the list of running apps,
// the app-side helper and the front door. Everything runs on loopback in a
// temporary registry folder (LOCAL_NAMES_DIR is never the real one).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  NameTakenError,
  STALE_AGE_MS,
  isStale,
  addressFor,
  checkName,
  hostAllowed,
  isLoopbackUrl,
  listLive,
  nameFromHost,
  pickName,
  prune,
  register,
  registryDir,
  unregister
} from '../lib/local-names/registry.mjs';
import { ensureFrontDoor, startLocalApp } from '../lib/local-names/app.mjs';
import { darwinPeerIsUs, linuxPeerUid, startFrontDoor } from '../lib/local-names/front-door.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CRASHING_APP = path.join(HERE, 'fixtures', 'local-names', 'crashing-app.mjs');
const isPosix = process.platform !== 'win32';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'local-names-'));
}

/** A dead pid: a child that has already exited. */
async function deadPid() {
  const c = spawn(process.execPath, ['-e', '']);
  await new Promise((r) => c.on('exit', r));
  return c.pid;
}

function get(port, { host, path: p = '/', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: p,
        headers: { host: host ?? `127.0.0.1:${port}`, ...headers }
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function echoApp(label) {
  const server = http.createServer((req, res) => {
    if (req.url === '/healthz') return res.end('ok');
    if (req.url === '/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      // The second part only goes out when the test says the first one arrived.
      server.releaseStream = () => res.end('data: second\n\n');
      return undefined;
    }
    res.end(
      JSON.stringify({
        app: label,
        host: req.headers.host,
        fwd: req.headers['x-forwarded-host'] ?? null
      })
    );
  });
  // A minimal WebSocket-style upgrade: answer 101, then echo bytes back uppercased.
  server.on('upgrade', (req, socket) => {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n'
    );
    socket.on('data', (d) => socket.write(String(d).toUpperCase()));
  });
  return server;
}

async function withSetup(fn) {
  const dir = tmpDir();
  const cleanups = [];
  try {
    await fn({ dir, cleanups });
  } finally {
    for (const c of cleanups.reverse()) await c();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function startApp(dir, cleanups, label, opts = {}) {
  const server = echoApp(label);
  const app = await startLocalApp(server, { name: label, dir, frontDoor: false, ...opts });
  cleanups.push(() => app.stop());
  return { app, server };
}

async function startDoor(dir, cleanups, opts = {}) {
  const fd = await startFrontDoor({ dir, ports: [0], peerCheck: () => true, ...opts });
  cleanups.push(() => fd.close());
  return fd;
}

// --- the list ---------------------------------------------------------------

test('registryDir: env override, per-platform defaults', () => {
  assert.equal(registryDir({ LOCAL_NAMES_DIR: '/x/y' }), path.resolve('/x/y'));
  assert.equal(registryDir({ HOME: '/h' }, 'darwin'), '/h/Library/Application Support/local-names');
  assert.equal(
    registryDir({ HOME: '/h', XDG_RUNTIME_DIR: '/run/user/1' }, 'linux'),
    '/run/user/1/local-names'
  );
  const noRun = () => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  };
  assert.equal(
    registryDir({ HOME: '/h' }, 'linux', { uid: 1000, stat: noRun }),
    '/h/.local/state/local-names'
  );
  assert.equal(
    registryDir({ HOME: '/h', XDG_STATE_HOME: '/s' }, 'linux', { uid: 1000, stat: noRun }),
    '/s/local-names'
  );
});

test('registryDir (G2): without XDG_RUNTIME_DIR, /run/user/<uid> when it is ours', () => {
  const dirOwnedBy = (uid) => (p) => {
    assert.equal(p, '/run/user/1000');
    return { isDirectory: () => true, uid };
  };
  assert.equal(
    registryDir({ HOME: '/h' }, 'linux', { uid: 1000, stat: dirOwnedBy(1000) }),
    '/run/user/1000/local-names'
  );
  // Someone else's folder (or none) is never used: back to the state folder.
  assert.equal(
    registryDir({ HOME: '/h' }, 'linux', { uid: 1000, stat: dirOwnedBy(0) }),
    '/h/.local/state/local-names'
  );
  // XDG_RUNTIME_DIR still comes first.
  assert.equal(
    registryDir({ HOME: '/h', XDG_RUNTIME_DIR: '/x' }, 'linux', {
      uid: 1000,
      stat: dirOwnedBy(1000)
    }),
    '/x/local-names'
  );
});

test('names: one lowercase DNS label, reserved names refused', () => {
  assert.equal(checkName('Sosia'), 'sosia');
  assert.equal(checkName('sosia-2'), 'sosia-2');
  for (const bad of ['', 'a.b', '-x', 'x-', 'a_b', 'x'.repeat(64), 'localhost', 'front-door']) {
    assert.throws(() => checkName(bad), undefined, bad);
  }
});

test(
  'the list: entry written owner-only, holds no secrets, read back live',
  { skip: !isPosix },
  async () => {
    const dir = path.join(tmpDir(), 'reg');
    const e = await register(
      'sosia',
      { url: 'http://127.0.0.1:4321', version: '1.0.0', connect: '/connect' },
      { dir }
    );
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    const file = path.join(dir, 'sosia.json');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(Object.keys(onDisk).sort(), [
      'connect',
      'health',
      'id',
      'name',
      'pid',
      'schema',
      'started_at',
      'url',
      'version'
    ]);
    assert.equal(onDisk.pid, process.pid);
    assert.deepEqual(
      (await listLive({ dir })).map((x) => x.name),
      ['sosia']
    );
    unregister('sosia', e.id, { dir });
    assert.equal(fs.existsSync(file), false);
  }
);

test('the list: a folder open to others is tightened before use', { skip: !isPosix }, async () => {
  const dir = tmpDir();
  fs.chmodSync(dir, 0o755);
  await register('a', { url: 'http://127.0.0.1:1' }, { dir });
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
});

test('the list: only loopback http addresses can be listed', async () => {
  assert.equal(isLoopbackUrl('http://127.0.0.1:80'), true);
  assert.equal(isLoopbackUrl('http://[::1]:8080'), true);
  assert.equal(isLoopbackUrl('http://192.168.1.5:80'), false);
  assert.equal(isLoopbackUrl('https://127.0.0.1:80'), false);
  assert.equal(isLoopbackUrl('http://localhost:5000'), true);
  assert.equal(isLoopbackUrl('http://127.0.0.2.example:80'), false);
  assert.equal(isLoopbackUrl('http://127.0.0.1'), false, 'the port must be explicit');
  await assert.rejects(() => register('x', { url: 'http://10.0.0.1:80' }, { dir: tmpDir() }));
});

test('a second app claiming a taken name is refused, and told why', async () => {
  const dir = tmpDir();
  await register('sosia', { url: 'http://127.0.0.1:1' }, { dir });
  await assert.rejects(
    () => register('sosia', { url: 'http://127.0.0.1:2', pid: process.ppid }, { dir }),
    (e) => e instanceof NameTakenError && /already used by a running app/.test(e.message)
  );
});

test('two installs of the same product get two names', async () => {
  const dir = tmpDir();
  const first = await pickName('sosia', { dir });
  await register(first, { url: 'http://127.0.0.1:1' }, { dir });
  const second = await pickName('sosia', { dir });
  assert.deepEqual([first, second], ['sosia', 'sosia-2']);
});

test('after a crash a stale entry is ignored and its name can be taken again', async () => {
  const dir = tmpDir();
  const pid = await deadPid();
  await register('sosia', { url: 'http://127.0.0.1:1', pid }, { dir });
  assert.deepEqual(await listLive({ dir }), []);
  assert.equal(await pickName('sosia', { dir }), 'sosia');
  const again = await register('sosia', { url: 'http://127.0.0.1:2' }, { dir });
  assert.equal(again.pid, process.pid);
  await register('old', { url: 'http://127.0.0.1:3', pid }, { dir });
  assert.deepEqual(prune({ dir }), ['old']);
});

/** A loopback port nothing listens on. */
async function closedPort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
}

/** Make an entry look older than the start-up grace period. */
function ageEntry(dir, name, ms = STALE_AGE_MS + 5000) {
  const file = path.join(dir, `${name}.json`);
  const e = JSON.parse(fs.readFileSync(file, 'utf8'));
  e.started_at = new Date(Date.now() - ms).toISOString();
  fs.writeFileSync(file, JSON.stringify(e));
}

test('after a crash a reused pid does not block the name (G3)', async () => {
  const dir = tmpDir();
  // The crashed app's pid now belongs to an unrelated, alive process (our parent),
  // and nothing answers at its old address.
  const url = `http://127.0.0.1:${await closedPort()}`;
  await register('sosia', { url, pid: process.ppid }, { dir });
  const fast = { gapMs: 20 };
  // While young it is still starting: the name stays taken.
  await assert.rejects(
    () => register('sosia', { url: 'http://127.0.0.1:2' }, { dir, stale: fast }),
    NameTakenError
  );
  assert.equal(await pickName('sosia', { dir, stale: fast }), 'sosia-2');
  // Older than 30 s and failing its health check twice: stale.
  ageEntry(dir, 'sosia');
  assert.equal(await pickName('sosia', { dir, stale: fast }), 'sosia');
  const mine = await register('sosia', { url: 'http://127.0.0.1:2' }, { dir, stale: fast });
  assert.equal(mine.pid, process.pid);
});

test('G3: an old entry counts as stale only after two failed health checks, 1 s apart', async () => {
  const entry = {
    pid: process.pid,
    started_at: new Date(Date.now() - STALE_AGE_MS - 1).toISOString()
  };
  const calls = [];
  const seq =
    (...answers) =>
    async () => {
      calls.push(Date.now());
      return answers.shift();
    };
  assert.equal(await isStale(entry, { health: seq(true) }), false);
  calls.length = 0;
  assert.equal(
    await isStale(entry, { health: seq(false, true), gapMs: 30 }),
    false,
    'one blip is not stale'
  );
  assert.equal(calls.length, 2);
  assert.ok(calls[1] - calls[0] >= 25, 'the second check waits');
  assert.equal(await isStale(entry, { health: seq(false, false), gapMs: 1 }), true);
  const young = { ...entry, started_at: new Date().toISOString() };
  assert.equal(await isStale(young, { health: seq(false, false), gapMs: 1 }), false);
  assert.equal(await isStale({ ...entry, pid: await deadPid() }), true);
});

test('the front door routes only to healthy entries', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    await register('ghost', { url: `http://127.0.0.1:${await closedPort()}` }, { dir });
    const fd = await startDoor(dir, cleanups);
    const r = await get(fd.port, { host: 'ghost.localhost' });
    assert.equal(r.status, 502);
    assert.match(r.body, /health/);
  });
});

test('the list with health: an entry whose health check fails is ignored', async () => {
  const dir = tmpDir();
  // Our own pid is alive, but nothing listens at this address.
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  await register('ghost', { url: `http://127.0.0.1:${port}` }, { dir });
  assert.equal((await listLive({ dir })).length, 1);
  assert.equal((await listLive({ dir, health: true })).length, 0);
});

test('Host check: own name and own loopback address only', () => {
  const own = { name: 'sosia', port: 5000 };
  for (const ok of [
    'sosia.localhost',
    'sosia.localhost:47080',
    'SOSIA.localhost',
    '127.0.0.1:5000',
    'localhost:5000',
    '[::1]:5000'
  ]) {
    assert.equal(hostAllowed(ok, own), true, ok);
  }
  for (const bad of [
    'evil.example:5000',
    'other.localhost',
    'a.sosia.localhost',
    '127.0.0.1:5001',
    'localhost',
    '',
    undefined
  ]) {
    assert.equal(hostAllowed(bad, own), false, String(bad));
  }
  assert.equal(nameFromHost('sosia.localhost:80'), 'sosia');
  assert.equal(nameFromHost('sosia.localhost.'), 'sosia');
  assert.equal(nameFromHost('sosia.example'), null);
});

// --- the apps and the front door --------------------------------------------

test('a fixed port is not the default: the system picks one at each start', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    const { app } = await startApp(dir, cleanups, 'sosia');
    assert.ok(app.port > 0);
    assert.notEqual(app.port, 3000);
    assert.equal(app.directUrl, `http://127.0.0.1:${app.port}`);
  });
});

test('two products and an unrelated program on port 3000 run together; both open by name', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    // The unrelated program: holds 3000 if it is free. If something else already
    // holds it, that is the same situation for the test.
    const other = http.createServer((req, res) => res.end('unrelated'));
    const held = await new Promise((r) => {
      other.once('error', () => r(false));
      other.listen(3000, '127.0.0.1', () => r(true));
    });
    if (held) cleanups.push(() => new Promise((r) => other.close(r)));

    await startApp(dir, cleanups, 'sosia');
    await startApp(dir, cleanups, 'fama');
    const fd = await startDoor(dir, cleanups);

    const a = await get(fd.port, { host: `sosia.localhost:${fd.port}` });
    const b = await get(fd.port, { host: `fama.localhost:${fd.port}` });
    assert.equal(JSON.parse(a.body).app, 'sosia');
    assert.equal(JSON.parse(b.body).app, 'fama');
    // The original Host is passed on.
    assert.equal(JSON.parse(a.body).host, `sosia.localhost:${fd.port}`);
    if (held) assert.equal((await get(3000)).body, 'unrelated');
  });
});

test('two installs of the same product open by two names', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    const { app: one } = await startApp(dir, cleanups, 'sosia');
    const { app: two } = await startApp(dir, cleanups, 'sosia');
    assert.deepEqual([one.name, two.name], ['sosia', 'sosia-2']);
    const fd = await startDoor(dir, cleanups);
    assert.equal((await get(fd.port, { host: 'sosia-2.localhost' })).status, 200);
    assert.equal(two.address.url, `http://sosia-2.localhost:${fd.port}`);
  });
});

test('after a crash the stale entry does not break the name', { skip: !isPosix }, async () => {
  await withSetup(async ({ dir, cleanups }) => {
    const fd = await startDoor(dir, cleanups);
    const child = spawn(process.execPath, [CRASHING_APP, 'sosia', dir], {
      stdio: ['ignore', 'pipe', 'inherit']
    });
    const first = await new Promise((r) =>
      child.stdout.once('data', (d) => r(JSON.parse(String(d))))
    );
    assert.equal(first.name, 'sosia');
    assert.equal((await get(fd.port, { host: 'sosia.localhost' })).body, 'crashing-app\n');

    child.kill('SIGKILL');
    await new Promise((r) => child.on('exit', r));
    assert.ok(fs.existsSync(path.join(dir, 'sosia.json')), 'a killed app leaves its entry behind');
    assert.equal((await get(fd.port, { host: 'sosia.localhost' })).status, 404);

    const { app } = await startApp(dir, cleanups, 'sosia');
    assert.equal(app.name, 'sosia');
    assert.equal(JSON.parse((await get(fd.port, { host: 'sosia.localhost' })).body).app, 'sosia');
  });
});

test('streamed answers pass through as they are written', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    const { server } = await startApp(dir, cleanups, 'sosia');
    const fd = await startDoor(dir, cleanups);
    const chunks = await new Promise((resolve, reject) => {
      const got = [];
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: fd.port,
          path: '/stream',
          headers: { host: 'sosia.localhost' }
        },
        (res) => {
          res.setEncoding('utf8');
          res.on('data', (d) => {
            got.push(d);
            // The first part arrived while the app still holds the answer open.
            if (got.length === 1) server.releaseStream();
          });
          res.on('end', () => resolve(got));
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(chunks.join(''), 'data: first\n\ndata: second\n\n');
    assert.equal(chunks[0], 'data: first\n\n');
  });
});

test('WebSocket upgrades pass through both ways', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    await startApp(dir, cleanups, 'sosia');
    const fd = await startDoor(dir, cleanups);
    const reply = await new Promise((resolve, reject) => {
      const s = net.connect(fd.port, '127.0.0.1', () => {
        s.write(
          'GET /ws HTTP/1.1\r\nHost: sosia.localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
        );
      });
      let buf = '';
      s.on('data', (d) => {
        buf += d;
        if (buf.includes('\r\n\r\n') && !buf.includes('HELLO')) s.write('hello');
        if (buf.includes('HELLO')) {
          s.destroy();
          resolve(buf);
        }
      });
      s.on('error', reject);
    });
    assert.match(reply, /^HTTP\/1\.1 101/);
    assert.match(reply, /HELLO$/);
  });
});

test('refused: a foreign Host, at the front door and at the app', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    const { app } = await startApp(dir, cleanups, 'sosia');
    const fd = await startDoor(dir, cleanups);
    assert.equal((await get(fd.port, { host: `evil.example:${fd.port}` })).status, 421);
    assert.equal((await get(fd.port, { host: 'nobody.localhost' })).status, 404);
    // DNS rebinding: a page on evil.example rebinds its name to 127.0.0.1 and
    // calls the app directly. Its Host is still evil.example, so the app refuses.
    assert.equal((await get(app.port, { host: `evil.example:${app.port}` })).status, 421);
    assert.equal((await get(app.port, { host: 'fama.localhost' })).status, 421);
    // An upgrade with a foreign Host is refused too.
    const status = await new Promise((resolve) => {
      const s = net.connect(app.port, '127.0.0.1', () =>
        s.write(
          'GET / HTTP/1.1\r\nHost: evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
        )
      );
      s.on('data', (d) => resolve(String(d).split('\r\n')[0]));
    });
    assert.match(status, / 421 /);
  });
});

test('refused: another user of the computer (front door peer check)', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    await startApp(dir, cleanups, 'sosia');
    const fd = await startDoor(dir, cleanups, { peerCheck: () => false });
    const r = await get(fd.port, { host: 'sosia.localhost' });
    assert.equal(r.status, 403);
  });
});

// A real second user: a client run as `nobody` through passwordless sudo.
// Skipped, with the reason, where that is not possible (no sudo rights, no curl).
function sudoNobodyReason() {
  if (!['linux', 'darwin'].includes(process.platform)) return 'Linux and macOS only';
  const r = spawnSync('sudo', ['-n', '-u', 'nobody', 'curl', '--version'], { stdio: 'ignore' });
  return r.status === 0 ? false : 'needs passwordless `sudo -u nobody` and curl';
}

test(
  'refused, real: another user of the computer gets 403',
  { skip: sudoNobodyReason() },
  async () => {
    await withSetup(async ({ dir, cleanups }) => {
      await startApp(dir, cleanups, 'sosia');
      const fd = await startFrontDoor({ dir, ports: [0] });
      cleanups.push(() => fd.close());
      const r = await new Promise((resolve) => {
        execFile(
          'sudo',
          [
            '-n',
            '-u',
            'nobody',
            'curl',
            '-s',
            '-o',
            '/dev/null',
            '-w',
            '%{http_code}',
            '-H',
            'Host: sosia.localhost',
            `http://127.0.0.1:${fd.port}/`
          ],
          (err, out) => resolve(String(out).trim())
        );
      });
      assert.equal(r, '403');
      assert.equal(
        (await get(fd.port, { host: 'sosia.localhost' })).status,
        200,
        'we still get in'
      );
    });
  }
);

test('peer check: the client uid is read from /proc/net/tcp on Linux', () => {
  const proc = {
    '/proc/net/tcp':
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n' +
      '   0: 0100007F:B7F8 0100007F:D426 01 00000000:00000000 00:00000000 00000000  1001        0 1 1\n' +
      '   1: 0100007F:D426 0100007F:B7F8 01 00000000:00000000 00:00000000 00000000  1000        0 2 1\n'
  };
  const read = (f) => {
    if (!(f in proc)) throw new Error('ENOENT');
    return proc[f];
  };
  // Client port 0xD426 = 54310 talking to the front door on 0xB7F8 = 47096.
  assert.equal(linuxPeerUid({ clientPort: 54310, serverPort: 47096 }, read), 1000);
  assert.equal(linuxPeerUid({ clientPort: 47096, serverPort: 54310 }, read), 1001);
  assert.equal(linuxPeerUid({ clientPort: 1, serverPort: 2 }, read), null);
});

test('peer check: on macOS the client end must be one of our own sockets', async () => {
  const fake = (out) => (cmd, args, opts, cb) => cb(null, out);
  const ours = 'p100\nn127.0.0.1:47080->127.0.0.1:50000\np200\nn127.0.0.1:50000->127.0.0.1:47080\n';
  const onlyServer = 'p100\nn127.0.0.1:47080->127.0.0.1:50000\n';
  assert.equal(await darwinPeerIsUs({ clientPort: 50000, serverPort: 47080 }, fake(ours)), true);
  assert.equal(
    await darwinPeerIsUs({ clientPort: 50000, serverPort: 47080 }, fake(onlyServer)),
    false
  );
});

test(
  'peer check, real: our own connection is accepted',
  { skip: !['linux', 'darwin'].includes(process.platform) },
  async () => {
    await withSetup(async ({ dir, cleanups }) => {
      await startApp(dir, cleanups, 'sosia');
      const fd = await startFrontDoor({ dir, ports: [0] });
      cleanups.push(() => fd.close());
      assert.equal((await get(fd.port, { host: 'sosia.localhost' })).status, 200);
    });
  }
);

test('refused: another device (front door and apps listen on loopback only)', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    const { app } = await startApp(dir, cleanups, 'sosia');
    const fd = await startDoor(dir, cleanups);
    const lan = Object.values(os.networkInterfaces())
      .flat()
      .find((i) => i && i.family === 'IPv4' && !i.internal);
    if (!lan) return; // no network address on this machine: nothing else to try
    for (const port of [fd.port, app.port]) {
      const err = await new Promise((resolve) => {
        const s = net.connect(port, lan.address, () => {
          s.destroy();
          resolve(null);
        });
        s.on('error', (e) => resolve(e.code));
      });
      assert.equal(err, 'ECONNREFUSED', `port ${port} must not answer on ${lan.address}`);
    }
  });
});

test('every product still opens with the front door stopped', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    const { app } = await startApp(dir, cleanups, 'sosia');
    const fd = await startFrontDoor({ dir, ports: [0], peerCheck: () => true });
    assert.equal(app.address.named, true);
    await fd.close();
    assert.equal(app.address.url, app.directUrl);
    assert.equal(JSON.parse((await get(app.port)).body).app, 'sosia');
  });
});

test('front door: one per user, a held port is skipped and left alone', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    const holder = net.createServer();
    await new Promise((r) => holder.listen(0, '127.0.0.1', r));
    const taken = holder.address().port;
    cleanups.push(() => new Promise((r) => holder.close(r)));

    const fd = await startFrontDoor({ dir, ports: [taken, 0], peerCheck: () => true });
    cleanups.push(() => fd.close());
    assert.notEqual(fd.port, taken);
    const second = await startFrontDoor({ dir, ports: [0] });
    assert.equal(second.already.port, fd.port);
    assert.equal(
      addressFor({ name: 'x', url: 'http://127.0.0.1:1' }, { dir }).url,
      `http://x.localhost:${fd.port}`
    );
  });
});

test('a refused name leaves the app running at its direct address', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    await register('sosia', { url: 'http://127.0.0.1:1', pid: process.ppid }, { dir });
    const server = echoApp('second');
    const app = await startLocalApp(server, {
      name: 'sosia',
      exactName: true,
      dir,
      frontDoor: false
    });
    cleanups.push(() => app.stop());
    assert.equal(app.name, null);
    assert.ok(app.error instanceof NameTakenError);
    assert.equal(JSON.parse((await get(app.port)).body).app, 'second');
  });
});

test('the front door starts with the first app that needs it, as its own process', async () => {
  await withSetup(async ({ dir, cleanups }) => {
    const state = await ensureFrontDoor({ dir });
    assert.ok(state?.port, 'front door came up');
    assert.notEqual(state.pid, process.pid);
    cleanups.push(() => {
      try {
        process.kill(state.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    });
    const again = await ensureFrontDoor({ dir });
    assert.equal(again.pid, state.pid, 'one per user: a second app reuses it');
    await startApp(dir, cleanups, 'sosia');
    // The real same-user check runs in the spawned front door.
    assert.equal((await get(state.port, { host: 'sosia.localhost' })).status, 200);
  });
});
