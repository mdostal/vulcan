// Run in a fresh Linux user/network namespace (see docs/local-names.md).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { control } from '../../../lib/local-names/control.mjs';
import { startLocalApp } from '../../../lib/local-names/app.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ln-'));
const daemon = path.resolve('lib/local-names/daemon.mjs');
const app = await startLocalApp(
  http.createServer((req, res) => res.end('app')),
  { name: 'sample', dir, frontDoor: false }
);
const other = http.createServer((req, res) => res.end('original'));
async function check(launcher, port) {
  const child = spawn(
    'setpriv',
    [
      ...(launcher ? ['--bounding-set=-all,+net_bind_service', launcher] : ['--bounding-set=-all']),
      process.execPath,
      daemon,
      dir
    ],
    { stdio: 'inherit' }
  );
  const exited = once(child, 'exit');
  try {
    let state;
    for (let i = 0; i < 100 && !state; i++) {
      await pause(30);
      state = await control('status', dir);
    }
    assert.equal(state?.pid, child.pid);
    assert.equal(state.port, port);
    assert.match(fs.readFileSync('/proc/' + child.pid + '/status', 'utf8'), /^CapEff:\s+0+$/m);
    assert.equal(app.address.url, 'http://sample.localhost' + (port === 80 ? '' : ':' + port));
    const body = await new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, headers: { host: 'sample.localhost' } }, (res) => {
          let data = '';
          res.on('data', (chunk) => {
            data += chunk;
          });
          res.on('end', () => resolve(data));
        })
        .on('error', reject);
    });
    assert.equal(body, 'app');
    console.log(launcher ? 'launcher' : 'plain', app.address.url, 'Node CapEff=0');
  } finally {
    child.kill();
    await exited;
  }
}
try {
  await check(null, 47080);
  await check(process.argv[2], 80);
  other.listen(80, '127.0.0.1');
  await once(other, 'listening');
  await check(process.argv[2], 47080);
  assert.equal(await (await fetch('http://127.0.0.1')).text(), 'original');
  console.log('original server still answers on port 80');
} finally {
  other.close();
  await app.stop();
  fs.rmSync(dir, { recursive: true, force: true });
}
