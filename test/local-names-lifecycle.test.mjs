import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startLocalApp } from '../lib/local-names/app.mjs';
import { control } from '../lib/local-names/control.mjs';
import { FRONT_DOOR_FILE } from '../lib/local-names/registry.mjs';

test(
  'auto apps share one detached door and vulcan can list, stop and restart it',
  { timeout: 20000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ln-'));
    const cli = async (...args) =>
      JSON.parse(
        (
          await promisify(execFile)(
            process.execPath,
            ['bin/vulcan.mjs', 'local-names', ...args, '--json'],
            { env: { ...process.env, LOCAL_NAMES_DIR: dir }, timeout: 5000 }
          )
        ).stdout
      );
    const door = async (action) => (await cli('front-door', action)).frontDoor;
    t.after(async () => {
      await control('stop', dir);
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const launch = async (name) => {
      const app = await startLocalApp(
        http.createServer((req, res) => res.end(name)),
        { dir, name, frontDoor: 'auto' }
      );
      t.after(() => app.stop());
      return app;
    };
    const apps = await Promise.all(['one', 'two', 'three'].map(launch));
    const state = await door('status');
    assert.notEqual(state.pid, process.pid);
    assert.equal((await door('start')).pid, state.pid);
    const list = await cli('list');
    assert.equal(list.apps.length, 3);
    for (const app of apps) {
      assert.ok(app.address.named);
      assert.equal(list.apps.find((row) => row.name === app.name).open, app.address.url);
    }
    await door('stop');
    assert.equal(await door('status'), null);
    assert.equal(await (await fetch(apps[0].address.url)).text(), 'one');
    // A reused pid in an old state file cannot turn stop into a kill.
    fs.writeFileSync(
      path.join(dir, FRONT_DOOR_FILE),
      JSON.stringify({ pid: process.pid, port: 80 })
    );
    assert.equal(await door('stop'), null);
    const restarted = await door('start');
    assert.notEqual(restarted.pid, state.pid);
    assert.notEqual(restarted.pid, process.pid);
  }
);

test('an unusable control path still leaves the direct address available', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x'.repeat(110)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = http.createServer((req, res) => res.end('direct'));
  t.after(() => server.close());
  const app = await startLocalApp(server, { name: 'sample', dir, frontDoor: 'auto' });
  try {
    assert.equal(app.address.named, false);
    assert.equal(await (await fetch(app.address.url)).text(), 'direct');
  } finally {
    await app.stop();
  }
});
