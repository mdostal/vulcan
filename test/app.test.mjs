// PANT-4453: vulcan app install|start|stop|update|record. A fake runner
// stands in for gh, hdiutil, open, gtk-launch and the rest, and a temp folder
// is the home: nothing is installed for real.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import {
  dataChecksum,
  localNameEntry,
  pickPackage,
  readEvidence,
  realIo,
  resolveProduct,
  runApp
} from '../lib/app.mjs';
import { readInstallRecord } from '../lib/installed.mjs';

const ASSETS_14 = [
  'gigradar_1.4.0_amd64.AppImage',
  'gigradar_1.4.0_aarch64.AppImage',
  'gigradar_1.4.0_amd64.deb',
  'GigRadar_1.4.0_aarch64.dmg',
  'GigRadar_1.4.0_x64.dmg',
  'latest.json'
];
const ASSETS_15 = ASSETS_14.map((a) => a.replace(/1\.4\.0/g, '1.5.0'));

function sandbox(platform, arch = 'x64') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-app-test-'));
  test.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const sys = {
    platform,
    arch,
    home,
    vulcanHome: path.join(home, '.vulcan'),
    localNamesDir: path.join(home, 'local-names')
  };
  const io = {
    ...realIo,
    // The mounted .dmg holds one app bundle.
    readdir: (p) => (p.includes('vulcan-dmg-') ? ['GigRadar.app'] : realIo.readdir(p)),
    writable: () => false,
    sleep: () => {}
  };
  return { home, sys, io };
}

// A fake runner: `release` is the latest release, `running` whether pgrep
// finds the product. Every call is kept in `calls`.
function fakeRun(world) {
  const calls = [];
  const run = (cmd, args = []) => {
    calls.push([cmd, ...args]);
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
    if (cmd === 'gh' && args[0] === 'api') {
      if (!world.release) return { code: 1, stdout: '', stderr: 'HTTP 404: Not Found' };
      return ok([world.release.tag, ...world.release.assets].join('\n'));
    }
    if (cmd === 'gh' && args[0] === 'release')
      return world.downloadFails ? { code: 1, stdout: '', stderr: 'boom' } : ok();
    if (cmd === 'pgrep') return world.running ? ok('123') : { code: 1, stdout: '', stderr: '' };
    if (cmd === 'open' || cmd === 'gtk-launch') {
      world.running = !world.neverRuns;
      return ok();
    }
    if (cmd === 'osascript' || cmd === 'pkill' || cmd === 'kill') {
      world.running = false;
      return ok();
    }
    if (cmd === 'sudo')
      return world.noSudo ? { code: 1, stdout: '', stderr: 'a password is required' } : ok();
    if (cmd === 'dpkg-deb') return ok('gigradar\n');
    if (cmd === 'dpkg')
      return ok('/usr/bin/gigradar\n/usr/share/applications/gigradar.desktop\n/usr/share/doc/x\n');
    if (cmd === 'sw_vers') return ok('15.2\n');
    if (cmd === 'sh') return ok('Ubuntu 24.04 LTS\n');
    return ok();
  };
  return { run, calls };
}

const cmds = (calls, name) => calls.filter((c) => c[0] === name);

test('pickPackage: AppImage before deb, the right arch, never the other one', () => {
  assert.deepEqual(pickPackage(ASSETS_14, 'linux', 'x64'), {
    kind: 'appimage',
    asset: 'gigradar_1.4.0_amd64.AppImage'
  });
  assert.deepEqual(pickPackage(ASSETS_14, 'linux', 'arm64'), {
    kind: 'appimage',
    asset: 'gigradar_1.4.0_aarch64.AppImage'
  });
  assert.deepEqual(pickPackage(['a_amd64.deb'], 'linux', 'x64'), {
    kind: 'deb',
    asset: 'a_amd64.deb'
  });
  assert.equal(pickPackage(['a_amd64.deb'], 'linux', 'arm64'), null);
  assert.deepEqual(pickPackage(ASSETS_14, 'macos', 'arm64'), {
    kind: 'dmg',
    asset: 'GigRadar_1.4.0_aarch64.dmg'
  });
  // A universal .dmg (no arch in the name) fits both.
  assert.deepEqual(pickPackage(['App_1.0_universal.dmg'], 'macos', 'x64'), {
    kind: 'dmg',
    asset: 'App_1.0_universal.dmg'
  });
  assert.equal(pickPackage(['src.tar.gz'], 'macos', 'arm64'), null);
});

test('resolveProduct: owner/repo gives a local name; a bare name must be installed', () => {
  const { sys, io } = sandbox('linux');
  assert.deepEqual(resolveProduct('mdostal/GigRadar', { sys, io }), {
    slug: 'mdostal/GigRadar',
    name: 'gigradar'
  });
  assert.deepEqual(resolveProduct('mdostal/gigradar', { name: 'gigradar-2', sys, io }), {
    slug: 'mdostal/gigradar',
    name: 'gigradar-2'
  });
  assert.match(resolveProduct('gigradar', { sys, io }).error, /not installed/);
  assert.match(resolveProduct('mdostal/x', { name: 'Bad Name', sys, io }).error, /local name/);
  assert.match(resolveProduct('../x/y', { sys, io }).error, /not a repo/);
});

test('ignore invalid local-name entries before probing a process', () => {
  const { sys, io } = sandbox('linux');
  const file = path.join(sys.localNamesDir, 'gigradar.json');
  const entry = { schema: 1, name: 'gigradar', pid: 123, url: 'http://[::1]:12345' };
  for (const change of [
    { schema: 2 },
    { name: 'other' },
    { pid: 0 },
    { pid: -1 },
    { pid: 4294967295 },
    { url: 'http://example.org:12345' },
    { url: 'http://localhost:65536' }
  ]) {
    io.writeFile(file, JSON.stringify({ ...entry, ...change }));
    let probed = false;
    assert.equal(
      localNameEntry(sys, entry.name, io, () => (probed = true)),
      null
    );
    assert.equal(probed, false);
  }
  io.writeFile(file, JSON.stringify(entry));
  assert.deepEqual(
    localNameEntry(sys, entry.name, io, () => true),
    entry
  );
  assert.match(resolveProduct('mdostal/front-door', { sys, io }).error, /local name/);
});

test('a different repository cannot control or claim evidence for the same name', () => {
  const { sys, io } = sandbox('linux');
  const { run, calls } = fakeRun({ release: { tag: 'v1.4.0', assets: ASSETS_14 } });
  const opts = { sys, io, run, product: 'other/gigradar' };
  assert.ok(runApp('install', { ...opts, product: 'mdostal/gigradar' }).ok);
  assert.equal(runApp('record', opts).ok, false);
  const before = calls.length;
  for (const action of ['start', 'stop', 'update']) assert.equal(runApp(action, opts).ok, false);
  assert.equal(calls.length, before);
});

test('linux: install, start, stop, update, record', () => {
  const { home, sys, io } = sandbox('linux');
  const world = { release: { tag: 'v1.4.0', assets: ASSETS_14 }, running: false };
  const { run, calls } = fakeRun(world);
  const opts = { run, io, sys, waitMs: 0 };

  const inst = runApp('install', { ...opts, product: 'mdostal/gigradar' });
  assert.equal(inst.ok, true, inst.why);
  assert.equal(inst.version, '1.4.0');
  assert.equal(inst.package, 'gigradar_1.4.0_amd64.AppImage');
  const dl = cmds(calls, 'gh').find((c) => c[1] === 'release');
  assert.deepEqual(dl.slice(0, 7), [
    'gh',
    'release',
    'download',
    'v1.4.0',
    '-R',
    'mdostal/gigradar',
    '-p'
  ]);
  const dest = path.join(home, 'Applications', 'gigradar.AppImage');
  assert.equal(cmds(calls, 'install')[0].at(-1), dest);
  const desktop = fs.readFileSync(
    path.join(home, '.local/share/applications/vulcan-gigradar.desktop'),
    'utf8'
  );
  assert.match(desktop, /Terminal=false/);
  assert.ok(desktop.includes(`Exec="${dest}" %U`));

  // A second install is refused: update is the way.
  assert.match(
    runApp('install', { ...opts, product: 'mdostal/gigradar' }).why,
    /already installed/
  );

  // By bare name once installed; no port: it names the local name only when
  // the app wrote itself to the local-names list.
  fs.mkdirSync(sys.localNamesDir, { recursive: true });
  fs.writeFileSync(
    path.join(sys.localNamesDir, 'gigradar.json'),
    JSON.stringify({ schema: 1, name: 'gigradar', pid: 4242, url: 'http://127.0.0.1:55202' })
  );
  const start = runApp('start', { ...opts, product: 'gigradar', alive: (pid) => pid === 4242 });
  assert.equal(start.ok, true, start.why);
  assert.deepEqual(cmds(calls, 'gtk-launch').at(-1), ['gtk-launch', 'vulcan-gigradar']);
  assert.equal(start.local_url, 'http://gigradar.localhost');
  assert.equal(start.steps.first_start, 'pass');
  assert.equal(start.steps.local_name, 'pass');

  // stop sends TERM to the pid from the list.
  const stop = runApp('stop', {
    ...opts,
    product: 'gigradar',
    alive: (pid) => pid === 4242 && world.running
  });
  assert.equal(stop.ok, true, stop.why);
  assert.deepEqual(cmds(calls, 'kill').at(-1), ['kill', '-TERM', '4242']);
  fs.rmSync(path.join(sys.localNamesDir, 'gigradar.json'));

  // Update: same tag is a no-op.
  const same = runApp('update', { ...opts, product: 'gigradar' });
  assert.equal(same.ok, true);
  assert.equal(same.up_to_date, true);

  // Update to 1.5.0 with a data folder: checksummed before and after, untouched.
  const data = path.join(home, 'data');
  fs.mkdirSync(path.join(data, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(data, 'db.sqlite'), 'rows');
  fs.writeFileSync(path.join(data, 'sub', 'x.json'), '{}');
  const sum = dataChecksum(data);
  world.release = { tag: 'v1.5.0', assets: ASSETS_15 };
  world.running = true;
  const upd = runApp('update', { ...opts, product: 'gigradar', dataDir: data });
  assert.equal(upd.ok, true, upd.why);
  const pattern = cmds(calls, 'pkill').at(-1).at(-1);
  assert.ok(pattern.startsWith('^' + home));
  assert.ok(pattern.endsWith('gigradar\\.AppImage([[:space:]]|$)'));
  assert.equal(upd.from_version, '1.4.0');
  assert.equal(upd.version, '1.5.0');
  assert.equal(upd.data_unchanged, true);
  assert.equal(upd.data_before, sum);
  assert.equal(upd.restarted, true, 'it was running, so it starts again');
  assert.equal(upd.steps.data_unchanged, 'pass');
  assert.equal(dataChecksum(data), sum);
  // Nothing the update ran names the data folder.
  assert.ok(!calls.flat().some((a) => String(a).includes(data)));

  const ev = readEvidence(sys, 'gigradar', io);
  assert.deepEqual(
    ev.map((e) => e.action),
    ['install', 'install', 'start', 'stop', 'update', 'update']
  );
  assert.ok(ev.every((e) => Array.isArray(e.commands)));

  // The draft record is a valid install-test record once clean_system is set.
  const rec = runApp('record', {
    ...opts,
    product: 'gigradar',
    name: undefined,
    cleanSystem: true,
    tester: 'hive'
  });
  assert.equal(rec.ok, true);
  const doc = yaml.load(rec.yaml);
  assert.equal(doc.platform, 'linux');
  assert.equal(doc.version, '1.5.0');
  assert.equal(doc.from_version, '1.4.0');
  assert.equal(doc.package, 'gigradar_1.5.0_amd64.AppImage');
  assert.equal(doc.system, 'Ubuntu 24.04 LTS (x64)');
  assert.equal(doc.steps.install, 'pass');
  assert.equal(doc.steps.first_start, 'pass');
  assert.equal(doc.steps.update, 'pass');
  assert.equal(doc.steps.data_unchanged, 'pass');
  assert.equal(doc.steps.login_start, '', 'not checked by vulcan app');
  const read = readInstallRecord(doc);
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.equal(read.steps.update, 'pass');
});

test('macos: dmg into ~/Applications, open -a, quit, update replaces the bundle', () => {
  const { home, sys, io } = sandbox('macos', 'arm64');
  const world = { release: { tag: 'v1.4.0', assets: ASSETS_14 }, running: false };
  const { run, calls } = fakeRun(world);
  const opts = { run, io, sys, waitMs: 0, alive: () => false };

  const inst = runApp('install', { ...opts, product: 'mdostal/gigradar' });
  assert.equal(inst.ok, true, inst.why);
  assert.equal(inst.package, 'GigRadar_1.4.0_aarch64.dmg');
  const app = path.join(home, 'Applications', 'GigRadar.app');
  assert.equal(inst.path, app);
  const attach = cmds(calls, 'hdiutil').find((c) => c[1] === 'attach');
  assert.ok(attach.includes('-nobrowse') && attach.includes('-readonly'));
  assert.ok(
    cmds(calls, 'hdiutil').some((c) => c[1] === 'detach'),
    'the dmg is detached'
  );
  assert.equal(cmds(calls, 'ditto')[0].at(-1), app);

  assert.equal(runApp('start', { ...opts, product: 'gigradar' }).ok, true);
  assert.deepEqual(cmds(calls, 'open').at(-1), ['open', '-a', app]);
  assert.equal(runApp('stop', { ...opts, product: 'gigradar' }).ok, true);
  assert.deepEqual(cmds(calls, 'osascript').at(-1), ['osascript', '-e', 'quit app "GigRadar"']);

  world.release = { tag: 'v1.5.0', assets: ASSETS_15 };
  const upd = runApp('update', { ...opts, product: 'gigradar' });
  assert.equal(upd.ok, true, upd.why);
  assert.equal(upd.version, '1.5.0');
  assert.equal(upd.data_checked, false);
  assert.equal(upd.restarted, undefined, 'it was not running');
  // Installed again into the same folder it was in.
  assert.equal(cmds(calls, 'ditto').at(-1).at(-1), app);
});

test('failures are evidence too, and exit not-ok', () => {
  const { sys, io } = sandbox('linux');
  const world = { release: null };
  const { run } = fakeRun(world);
  const opts = { run, io, sys, waitMs: 0 };
  const none = runApp('install', { ...opts, product: 'mdostal/gigradar' });
  assert.equal(none.ok, false);
  assert.match(none.why, /latest release missing/);

  world.release = { tag: 'v1.0.0', assets: ['src.tar.gz'] };
  assert.match(
    runApp('install', { ...opts, product: 'mdostal/gigradar' }).why,
    /no AppImage or .deb/
  );

  world.release = { tag: 'v1.0.0', assets: ['g_1.0.0_amd64.deb'] };
  world.noSudo = true;
  const deb = runApp('install', { ...opts, product: 'mdostal/gigradar' });
  assert.equal(deb.ok, false);
  assert.match(deb.why, /needs root; run: sudo dpkg -i/);
  assert.equal(deb.steps.install, 'fail');

  world.noSudo = false;
  const ok = runApp('install', { ...opts, product: 'mdostal/gigradar' });
  assert.equal(ok.ok, true, ok.why);
  world.neverRuns = true;
  const start = runApp('start', { ...opts, product: 'gigradar', alive: () => false });
  assert.equal(start.ok, false);
  assert.equal(start.steps.first_start, 'fail');

  assert.equal(readEvidence(sys, 'gigradar', io).filter((e) => !e.ok).length, 4);
  assert.match(runApp('nope', { ...opts, product: 'mdostal/gigradar' }).why, /unknown action/);
  assert.match(runApp('stop', { ...opts, product: 'mdostal/other' }).why, /not installed/);
});

test('update reports a changed data folder as a failure', () => {
  const { home, sys, io } = sandbox('linux');
  const world = { release: { tag: 'v1.4.0', assets: ASSETS_14 } };
  const fake = fakeRun(world);
  const data = path.join(home, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'a'), '1');
  // A runner whose download step changes the data folder, as a bad update would.
  const run = (cmd, args) => {
    if (cmd === 'gh' && args[0] === 'release' && world.release.tag === 'v1.5.0')
      fs.writeFileSync(path.join(data, 'a'), '2');
    return fake.run(cmd, args);
  };
  const opts = { run, io, sys, waitMs: 0 };
  assert.equal(runApp('install', { ...opts, product: 'mdostal/gigradar' }).ok, true);
  world.release = { tag: 'v1.5.0', assets: ASSETS_15 };
  const upd = runApp('update', { ...opts, product: 'gigradar', dataDir: data });
  assert.equal(upd.ok, false);
  assert.equal(upd.data_unchanged, false);
  assert.equal(upd.steps.data_unchanged, 'fail');
});
