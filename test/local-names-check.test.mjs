// ln-05 (PANT-4449): the local-names check vulcan maintain and the check-up
// report, against the fixture repos in test/fixtures/repos/local-names/.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProfile, readProductStandard } from '../lib/product-standard.mjs';
import {
  checkLocalNames,
  checkOnList,
  commandIsProduct,
  findFixedPorts,
  formatLocalNames,
  listDir,
  localNamesPiece,
  nameOfProduct,
  pickScanFiles,
  readLiveEntries,
  readLocalNamesBlock,
  tailnetChoiceProblem
} from '../lib/local-names-check.mjs';

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'repos',
  'local-names'
);
const PROFILE = '.pHive/project-profile.yaml';

/** The probe maintain passes (tree + read), over a fixture folder. */
function folderProbe(root) {
  const files = new Map();
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, d.name);
      if (d.isDirectory()) walk(abs);
      else files.set(path.relative(root, abs).split(path.sep).join('/'), '100644');
    }
  };
  walk(root);
  return {
    tree: () => ({ ok: true, files }),
    read: (rel) => (files.has(rel) ? fs.readFileSync(path.join(root, rel), 'utf8') : null)
  };
}

function checkFixture(name, opts = {}) {
  const root = path.join(FIXTURES, name);
  const probe = folderProbe(root);
  const profile = parseProfile(probe.read(PROFILE));
  return checkLocalNames({
    profile,
    standard: readProductStandard(profile),
    probe,
    repo: 'widget',
    ...opts
  });
}

const checks = (r) => r.findings.map((f) => f.check);

test('fixed default port: a PORT || 3000 default and a vite --port are reported, tests are not read', () => {
  const r = checkFixture('fixed-port');
  const ports = r.findings.filter((f) => f.check === 'fixed-default-port');
  assert.deepEqual(ports.map((f) => [f.file, f.actual]).sort(), [
    ['package.json', 5173],
    ['server/index.mjs', 3000]
  ]);
  assert.match(ports.find((f) => f.actual === 3000).detail, /server\/index\.mjs:6 /);
  assert.ok(!r.findings.some((f) => f.file?.startsWith('test/')), 'test files are not read');
  assert.ok(!checks(r).includes('no-name'), 'it declares and registers widget');
  assert.equal(localNamesPiece(r).status, 'missing');
});

test('fixed default port: Python os.environ.get("PORT", 8000) is reported', () => {
  const r = checkFixture('python-port');
  assert.deepEqual(
    r.findings.map((f) => [f.check, f.actual, f.file]),
    [['fixed-default-port', 8000, 'app.py']]
  );
});

test('no name: a profile without local_names is reported', () => {
  const r = checkFixture('no-name');
  assert.deepEqual(checks(r), ['no-name']);
  assert.equal(r.findings[0].actual, 'no local_names block');
  assert.equal(r.nameSource, 'repo name');
});

test('no name: a declared name that no source file registers is reported', () => {
  const r = checkFixture('unregistered');
  assert.deepEqual(checks(r), ['no-name']);
  assert.equal(r.findings[0].actual, 'not registered');
  assert.match(r.findings[0].detail, /declares widget/);
});

test('a product that listens on port 0 and registers its name has no findings', () => {
  const r = checkFixture('named');
  assert.deepEqual(r.findings, []);
  assert.equal(r.name, 'widget');
  assert.deepEqual(localNamesPiece(r), { status: 'there', why: 'opens as widget.localhost' });
  assert.match(
    formatLocalNames(r)[0],
    /^local names: no findings \(read 1 of 1 source files; on the list: not checked/
  );
});

test('no tailnet name: a named product must choose, and its source must opt in', () => {
  const code = (options) => `import { register } from 'vulcan/lib/local-names/app.mjs';
register('widget', server${options});`;
  const check = (local_names, text) =>
    checkLocalNames({
      profile: { local_names: { name: 'widget', ...local_names } },
      standard: readProductStandard({}),
      probe: {
        tree: () => ({ ok: true, files: new Map([['server/index.mjs', {}]]) }),
        read: () => text
      },
      repo: 'widget'
    }).findings.map((f) => [f.check, f.actual]);

  assert.deepEqual(check({}, code('')), [['no-tailnet-name', 'not set']]);
  assert.deepEqual(check({ tailnet: 'open' }, code('')), [['no-tailnet-name', 'open']]);
  assert.deepEqual(check({ tailnet: 'identity' }, code('')), [['no-tailnet-name', 'identity']]);
  assert.deepEqual(check({ tailnet: 'identity' }, code(", { tailnet: 'identity' }")), []);
  assert.deepEqual(check({ tailnet: 'none' }, code('')), [['no-tailnet-name', 'none']]);
  assert.deepEqual(check({ tailnet: 'none', tailnet_reason: 'a desktop toy' }, code('')), []);
  // No registered name: that is the one finding.
  assert.deepEqual(check({}, 'serve();'), [['no-name', 'not registered']]);
  assert.equal(tailnetChoiceProblem({ local_names: { tailnet: 'own-sign-in' } }), null);
});

test('an exempt library is not reported, even with a fixed port and no name', () => {
  const r = checkFixture('library');
  assert.equal(r.exempt, true);
  assert.deepEqual(r.findings, []);
  assert.equal(localNamesPiece(r).status, 'not_needed');
  assert.deepEqual(formatLocalNames(r), [
    'local names: exempt (library: shared SDK with a demo server, no users)'
  ]);
});

test('a library without exempt_reason is read like a product', () => {
  const probe = folderProbe(path.join(FIXTURES, 'library'));
  const profile = { kind: 'library' };
  const r = checkLocalNames({ profile, standard: readProductStandard(profile), probe, repo: 'w' });
  assert.deepEqual(checks(r).sort(), ['fixed-default-port', 'no-name']);
});

test('an unreadable tree is unknown, never a finding', () => {
  const r = checkLocalNames({
    profile: { local_names: { name: 'widget' } },
    standard: readProductStandard({}),
    probe: { tree: () => ({ ok: false, error: 'HTTP 502' }), read: () => null },
    repo: 'widget'
  });
  assert.deepEqual(r.findings, []);
  assert.equal(localNamesPiece(r).status, 'unknown');
  assert.match(localNamesPiece(r).why, /HTTP 502/);
});

test('findFixedPorts: what counts and what does not', () => {
  const yes = [
    'const port = process.env.PORT || 3000;',
    "const port = process.env.PORT ?? '4200';",
    'const port = Number(process.env.PORT) || 4200;',
    'server.listen(8080);',
    "app.listen(':8080')",
    'app.listen({ port: 3000, host: "127.0.0.1" })',
    'http.ListenAndServe(":8080", nil)',
    'uvicorn.run(app, host="127.0.0.1", port=8000)',
    'const DEFAULT_PORT = 4200;',
    'const port = 3000;',
    'port = 5000',
    'PORT="${PORT:-3000}"',
    'export default { server: { port: 5173 } }'
  ];
  for (const line of yes) assert.equal(findFixedPorts(line).length, 1, line);
  const no = [
    'server.listen(0, "127.0.0.1");',
    "server.listen(process.env.PORT, '127.0.0.1');",
    'const port = process.env.PORT ? Number(process.env.PORT) : 0;',
    '// default was process.env.PORT || 3000',
    '# port = 8000',
    'const dbPort = 5432;',
    'server.listen(99999);'
  ];
  for (const line of no) assert.deepEqual(findFixedPorts(line), [], line);
});

test('readLocalNamesBlock: names follow the contract', () => {
  assert.deepEqual(readLocalNamesBlock({ local_names: { name: 'sosia' } }), {
    state: 'ok',
    name: 'sosia'
  });
  assert.equal(readLocalNamesBlock({}).state, 'missing');
  assert.equal(readLocalNamesBlock(null).state, 'missing');
  assert.equal(readLocalNamesBlock({ local_names: {} }).state, 'invalid');
  assert.equal(readLocalNamesBlock({ local_names: { name: 'Sosia' } }).state, 'invalid');
  assert.equal(readLocalNamesBlock({ local_names: { name: 'front-door' } }).state, 'invalid');
  assert.equal(readLocalNamesBlock({ local_names: { name: '-x' } }).state, 'invalid');
});

test('pickScanFiles: skips tests, docs, vendored code and caps the reads', () => {
  const paths = [
    'src/server.mjs',
    'src/util.ts',
    'test/a.test.mjs',
    'src/a.spec.ts',
    'docs/x.js',
    'node_modules/x/index.js',
    'README.md',
    'package.json',
    'types.d.ts'
  ];
  const { files, total } = pickScanFiles(paths, 2);
  assert.equal(total, 3);
  assert.deepEqual(files, ['package.json', 'src/server.mjs']);
});

test('listDir: LOCAL_NAMES_DIR, macOS and Linux XDG paths', () => {
  assert.equal(listDir({ LOCAL_NAMES_DIR: '/x' }, 'linux'), '/x');
  assert.equal(
    listDir({ HOME: '/Users/a' }, 'darwin'),
    '/Users/a/Library/Application Support/local-names'
  );
  assert.equal(
    listDir({ HOME: '/h', XDG_RUNTIME_DIR: '/run/user/9' }, 'linux'),
    '/run/user/9/local-names'
  );
});

// Not on the list: a fake process table and a temp list folder.
const LISTENING = [
  { pid: 4101, command: 'node /home/me/code/widget/server/index.mjs' },
  { pid: 4102, command: '/usr/sbin/sshd -D' }
];
function fakeProcs(procs = LISTENING, { lsofFails = false } = {}) {
  return (cmd) => {
    if (cmd === 'lsof') {
      if (lsofFails) return { code: 127, stdout: '', stderr: 'lsof: command not found' };
      return { code: 0, stdout: procs.map((p) => `p${p.pid}`).join('\n') + '\n', stderr: '' };
    }
    if (cmd === 'ps') {
      const lines = [...procs, { pid: 1, command: 'launchd' }].map((p) => `${p.pid} ${p.command}`);
      return { code: 0, stdout: lines.join('\n') + '\n', stderr: '' };
    }
    throw new Error(`unexpected ${cmd}`);
  };
}
function listFolder(entries) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-ln05-'));
  for (const e of entries) {
    fs.writeFileSync(
      path.join(dir, `${e.name}.json`),
      JSON.stringify({ schema: 1, id: 'x', health: '/healthz', started_at: 'now', ...e })
    );
  }
  fs.writeFileSync(path.join(dir, 'front-door.state.json'), '{"pid":1,"port":47080}');
  return dir;
}
const alive = (pid) => pid === 4101 || pid === 4102;

test('not on the list: a running install with no entry is reported (local check)', () => {
  const dir = listFolder([{ name: 'other', url: 'http://127.0.0.1:40001', pid: 4102 }]);
  const r = checkFixture('named', { local: true, run: fakeProcs(), dir, alive });
  assert.deepEqual(checks(r), ['not-on-the-list']);
  assert.deepEqual(r.findings[0].actual, [4101]);
  assert.match(
    r.findings[0].detail,
    /pid 4101 \(node \/home\/me\/code\/widget\/server\/index\.mjs\)/
  );
  assert.equal(r.onList, 'not-listed');
});

test('not on the list: a live entry for the product (or its -2) is listed', () => {
  for (const name of ['widget', 'widget-2']) {
    const dir = listFolder([{ name, url: 'http://127.0.0.1:40001', pid: 4101 }]);
    const r = checkFixture('named', { local: true, run: fakeProcs(), dir, alive });
    assert.deepEqual(r.findings, [], name);
    assert.equal(r.onList, 'listed');
  }
});

test('not on the list: a stale entry (dead pid, bad url, wrong schema) does not count', () => {
  const dir = listFolder([
    { name: 'widget', url: 'http://127.0.0.1:40001', pid: 999999 },
    { name: 'widget-2', url: 'http://10.0.0.5:40001', pid: 4101 },
    { name: 'widget-3', url: 'http://127.0.0.1:40003', pid: 4101, schema: 2 }
  ]);
  assert.deepEqual(readLiveEntries(dir, { alive }), []);
  const r = checkFixture('named', { local: true, run: fakeProcs(), dir, alive });
  assert.deepEqual(checks(r), ['not-on-the-list']);
});

test('not on the list: nothing running is no finding; no process table is unknown', () => {
  const dir = listFolder([]);
  const idle = checkFixture('named', {
    local: true,
    run: fakeProcs([LISTENING[1]]),
    dir,
    alive
  });
  assert.deepEqual(idle.findings, []);
  assert.equal(idle.onList, 'not-running');

  const blind = checkFixture('named', {
    local: true,
    run: fakeProcs(LISTENING, { lsofFails: true }),
    dir,
    alive
  });
  assert.deepEqual(blind.findings, []);
  assert.equal(localNamesPiece(blind).status, 'unknown');
  assert.match(blind.unknown[0], /lsof failed/);
});

test('not on the list: an exempt library is never checked', () => {
  let called = false;
  const r = checkFixture('library', {
    local: true,
    run: () => {
      called = true;
      return { code: 0, stdout: '' };
    },
    dir: listFolder([])
  });
  assert.equal(called, false);
  assert.deepEqual(r.findings, []);
});

test('commandIsProduct and nameOfProduct', () => {
  const names = new Set(['widget']);
  assert.ok(commandIsProduct('/Applications/Widget.app/Contents/MacOS/Widget', names));
  assert.ok(commandIsProduct('widget serve', names));
  assert.ok(commandIsProduct('python3 /srv/widget/app.py', names));
  assert.ok(!commandIsProduct('node /srv/widgets/app.mjs', names));
  assert.ok(!commandIsProduct('vim widget.md', names));
  assert.ok(nameOfProduct('widget', 'widget'));
  assert.ok(nameOfProduct('widget-12', 'widget'));
  assert.ok(!nameOfProduct('widget-1', 'widget'));
  assert.ok(!nameOfProduct('widgetx', 'widget'));
  assert.equal(
    checkOnList({ base: 'widget' }, { run: fakeProcs([]), dir: listFolder([]) }).state,
    'not-running'
  );
});
