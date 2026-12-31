// d-08-tauri-wrapper's own config-shape assertion test (see this story's
// spec: "a config-shape assertion test... doesn't require a real Tauri
// build to run, and should be fast and always-green regardless of whether
// the full native build succeeds in this environment"). Parses
// src-tauri/tauri.conf.json and src-tauri/capabilities/default.json
// straight off disk (no Tauri CLI/Rust toolchain involved) and asserts:
//   - the web/ build/dev commands and frontendDist are wired correctly;
//   - the sidecar (node server/index.mjs, spawned from Rust -- see
//     src-tauri/src/lib.rs's module doc comment for why this project uses
//     the shell plugin's generic Command builder rather than Tauri's
//     externalBin/bundled-binary sidecar mechanism) is declared in the
//     capabilities ACL and points at the real server/index.mjs on disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TAURI_CONF_PATH = path.join(REPO_ROOT, 'src-tauri', 'tauri.conf.json');
const CAPABILITIES_PATH = path.join(REPO_ROOT, 'src-tauri', 'capabilities', 'default.json');
const LIB_RS_PATH = path.join(REPO_ROOT, 'src-tauri', 'src', 'lib.rs');
const CARGO_TOML_PATH = path.join(REPO_ROOT, 'src-tauri', 'Cargo.toml');

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

test('src-tauri/tauri.conf.json exists and is valid JSON', () => {
  assert.ok(fs.existsSync(TAURI_CONF_PATH), 'src-tauri/tauri.conf.json should exist');
  assert.doesNotThrow(() => readJson(TAURI_CONF_PATH));
});

test('tauri.conf.json wires the web/ build into build.frontendDist', () => {
  const conf = readJson(TAURI_CONF_PATH);
  assert.equal(conf.build.frontendDist, '../web/dist');
});

test('tauri.conf.json runs the web/ dev server before `tauri dev`, from the repo root', () => {
  const conf = readJson(TAURI_CONF_PATH);
  const before = conf.build.beforeDevCommand;
  assert.equal(typeof before, 'object', 'beforeDevCommand should be the {script, cwd} form');
  assert.equal(before.script, 'npm --prefix web run dev');
  // cwd is relative to src-tauri/, so ".." is the repo root -- required for
  // `npm --prefix web` to resolve to <repo>/web, not <repo>/src-tauri/web.
  assert.equal(before.cwd, '..');
});

test('tauri.conf.json builds the web/ production bundle before `tauri build`, from the repo root', () => {
  const conf = readJson(TAURI_CONF_PATH);
  const before = conf.build.beforeBuildCommand;
  assert.equal(typeof before, 'object', 'beforeBuildCommand should be the {script, cwd} form');
  assert.equal(before.script, 'npm --prefix web run build');
  assert.equal(before.cwd, '..');
});

test('tauri.conf.json declares a real product identity (not the tauri init default)', () => {
  const conf = readJson(TAURI_CONF_PATH);
  assert.equal(conf.productName, 'Vulcan');
  assert.notEqual(conf.identifier, 'com.tauri.dev');
  assert.match(conf.identifier, /^[a-z0-9.-]+$/i);
});

test('tauri.conf.json declares a full desktop icon set that exists on disk', () => {
  const conf = readJson(TAURI_CONF_PATH);
  assert.ok(Array.isArray(conf.bundle.icon) && conf.bundle.icon.length > 0);
  for (const rel of conf.bundle.icon) {
    const iconPath = path.join(REPO_ROOT, 'src-tauri', rel);
    assert.ok(fs.existsSync(iconPath), `declared icon missing on disk: ${rel}`);
    assert.ok(fs.statSync(iconPath).size > 0, `declared icon is empty: ${rel}`);
  }
});

test('capabilities/default.json exists and is valid JSON', () => {
  assert.ok(fs.existsSync(CAPABILITIES_PATH), 'src-tauri/capabilities/default.json should exist');
  assert.doesNotThrow(() => readJson(CAPABILITIES_PATH));
});

test('capabilities/default.json declares a shell:allow-execute scope for the server/index.mjs sidecar', () => {
  const caps = readJson(CAPABILITIES_PATH);
  assert.ok(Array.isArray(caps.permissions));

  const shellPermission = caps.permissions.find(
    (p) => typeof p === 'object' && p !== null && p.identifier === 'shell:allow-execute'
  );
  assert.ok(shellPermission, 'expected a shell:allow-execute permission entry');
  assert.ok(Array.isArray(shellPermission.allow) && shellPermission.allow.length > 0);

  const nodeRule = shellPermission.allow.find((rule) => rule.cmd === 'node');
  assert.ok(nodeRule, 'expected a scoped rule allowing the "node" command');
  assert.equal(nodeRule.sidecar, false, 'this is a plain system `node` invocation, not a bundled sidecar binary');

  // The rule's arg validator(s) must actually match server/index.mjs's
  // real path shape, so the ACL doesn't silently diverge from what
  // lib.rs's spawn_sidecar() actually invokes.
  assert.ok(Array.isArray(nodeRule.args) && nodeRule.args.length > 0);
  const validators = nodeRule.args
    .map((a) => (typeof a === 'object' && a !== null ? a.validator : undefined))
    .filter(Boolean);
  assert.ok(validators.length > 0, 'expected at least one arg validator regex');
  const samplePath = path.join(REPO_ROOT, 'server', 'index.mjs');
  assert.ok(
    validators.some((re) => new RegExp(re).test(samplePath)),
    `no arg validator matches the real server entrypoint path: ${samplePath}`
  );
});

test('server/index.mjs (the sidecar target) actually exists on disk', () => {
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'server', 'index.mjs')));
});

test('src-tauri/src/lib.rs spawns node server/index.mjs and kills it on app exit', () => {
  const src = fs.readFileSync(LIB_RS_PATH, 'utf8');
  assert.match(src, /\.command\(\s*"node"\s*\)/, 'expected a shell plugin `.command("node")` call');
  assert.match(src, /SERVER_ENTRY_RELATIVE\s*:\s*&str\s*=\s*"server\/index\.mjs"/);
  assert.match(src, /\.kill\(\)/, 'expected the sidecar child to be killed somewhere');
  assert.match(
    src,
    /RunEvent::ExitRequested|CloseRequested/,
    'expected a lifecycle hook (window close and/or app exit) that triggers the kill'
  );
});

test('src-tauri/Cargo.toml declares tauri-plugin-shell as a dependency', () => {
  const cargoToml = fs.readFileSync(CARGO_TOML_PATH, 'utf8');
  assert.match(cargoToml, /tauri-plugin-shell\s*=/);
});

test('root package.json declares the tauri script and @tauri-apps/cli devDependency', () => {
  const pkg = readJson(path.join(REPO_ROOT, 'package.json'));
  assert.equal(pkg.scripts.tauri, 'tauri');
  assert.ok(pkg.devDependencies['@tauri-apps/cli'], 'expected @tauri-apps/cli in devDependencies');
});

// vs-13 (ADR 0002/0003, S-27): the app has a content security policy, and it is
// at least ADR 0003's floor. Repo text is rendered as text; this is the net
// under that rule.
function cspDirectives(csp) {
  return Object.fromEntries(
    csp
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .filter((parts) => parts[0])
      .map(([name, ...values]) => [name, values])
  );
}

test('tauri.conf.json sets a content security policy (csp is not null)', () => {
  const conf = readJson(TAURI_CONF_PATH);
  const csp = conf.app.security.csp;
  assert.notEqual(csp, null, 'app.security.csp must not be null');
  assert.equal(typeof csp, 'string');
  const d = cspDirectives(csp);
  assert.deepEqual(d['default-src'], ["'self'"]);
  assert.deepEqual(d['script-src'], ["'self'"], 'no inline or remote script in the built app');
  assert.deepEqual(d['object-src'], ["'none'"]);
  assert.deepEqual(d['frame-src'], ["'none'"]);
  assert.ok(d['img-src'].every((v) => v === "'self'" || v === 'data:'), 'images only from the app or data: URLs');
  assert.ok(d['connect-src'].includes('http://127.0.0.1:4200'), "the app must reach Vulcan's local server");
  assert.ok(!Object.values(d).flat().includes('*'), 'no wildcard source');
});

// vs-21 (PANT-4006): the running window's icon follows app.icon.
test('src-tauri/src/lib.rs registers set_app_icon with only the maker and the furnace compiled in', () => {
  const src = fs.readFileSync(LIB_RS_PATH, 'utf8');
  assert.match(src, /#\[tauri::command\]\s*fn set_app_icon\(/);
  assert.match(src, /\.invoke_handler\(tauri::generate_handler!\[set_app_icon\]\)/);
  const names = [...src.matchAll(/include_image!\("icons\/window\/([a-z]+)\.png"\)/g)].map((m) => m[1]);
  assert.deepEqual(names, ['maker', 'furnace']);
  for (const name of names) {
    const png = fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'icons', 'window', `${name}.png`));
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', `${name}.png is a PNG`);
    assert.equal(png.readUInt32BE(16), 128, `${name}.png is 128 wide`);
    assert.equal(png.readUInt32BE(20), 128, `${name}.png is 128 high`);
  }
});

test('the installed bundle icon stays the maker', () => {
  const conf = readJson(TAURI_CONF_PATH);
  for (const file of conf.bundle.icon) assert.doesNotMatch(file, /furnace/);
});
