// CLI-level coverage for `vulcan workspace <create|list|add-project|status>`.
//
// bin/vulcan.mjs has no exports (it's argv-parse-then-dispatch, all logic
// inline in main()) and no earlier test in this repo exercises it directly —
// the closest existing convention is test/provision.e2e.test.mjs /
// test/provision.test.mjs, which call lib/provision.mjs's functions directly
// with an overridden codeRoot/metaRepo, since bin/vulcan.mjs itself never
// exposes those paths as flags. The `workspace` subcommand group has the
// same problem (its file path is DEFAULT_WORKSPACES_FILE, resolved from
// os.homedir() at module-load time, with no override flag), so the only way
// to test it via the real CLI entrypoint without ever touching the
// operator's actual ~/Documents/work/dostal/code/Dostal-Pantheon-Hive-v1
// is to invoke bin/vulcan.mjs as a real subprocess (execFileSync — already
// used elsewhere in this suite, e.g. test/provision.test.mjs's git
// bootstrapping) with HOME pointed at a throwaway temp directory. That
// redirects DEFAULT_CODE_ROOT / DEFAULT_META_REPO / DEFAULT_WORKSPACES_FILE
// into the sandbox for the lifetime of that one child process, and is the
// most pragmatic true end-to-end test of the CLI dispatch + read/write-file
// wiring this story adds around lib/workspace.mjs's pure functions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(THIS_DIR, '..');
const BIN = path.join(REPO_ROOT, 'bin', 'vulcan.mjs');

function makeSandboxHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-workspace-cli-home-'));
}

function workspacesFilePath(home) {
  return path.join(home, 'Documents/work/dostal/code', 'Dostal-Pantheon-Hive-v1', 'workspaces.yaml');
}

/** Run the real CLI as a subprocess against a sandboxed HOME. Returns parsed
 * JSON stdout on success; throws the raw execFileSync error (with .status/
 * .stderr/.stdout) on a non-zero exit, for the error-path tests to inspect. */
// Strip the host's VULCAN_* path overrides (dragon sets VULCAN_CODE_ROOT) so
// the sandboxed HOME alone decides where workspaces.yaml lives.
function sandboxEnv(home, extra = {}) {
  const env = { ...process.env, HOME: home, ...extra };
  for (const k of ['VULCAN_CODE_ROOT', 'VULCAN_META_REPO', 'VULCAN_WORKSPACES_FILE']) {
    if (!(k in extra)) delete env[k];
  }
  return env;
}

function runCli(args, home) {
  const stdout = execFileSync(process.execPath, [BIN, ...args], {
    env: sandboxEnv(home),
    encoding: 'utf8'
  });
  return JSON.parse(stdout);
}

function runCliExpectFailure(args, home) {
  try {
    execFileSync(process.execPath, [BIN, ...args], {
      env: sandboxEnv(home),
      encoding: 'utf8'
    });
    assert.fail(`expected "vulcan ${args.join(' ')}" to exit non-zero`);
  } catch (e) {
    if (e.constructor && e.constructor.name === 'AssertionError') throw e;
    return e;
  }
}

test('workspace create: happy path writes the new workspace into workspaces.yaml and prints it as JSON', () => {
  const home = makeSandboxHome();
  const entry = runCli(
    ['workspace', 'create', 'acme', '--name', 'Acme Co', '--description', 'The Acme workspace'],
    home
  );

  assert.equal(entry.id, 'acme');
  assert.equal(entry.name, 'Acme Co');
  assert.equal(entry.metadata.description, 'The Acme workspace');

  const filePath = workspacesFilePath(home);
  assert.ok(fs.existsSync(filePath), 'expected workspaces.yaml to be written');
  const onDisk = fs.readFileSync(filePath, 'utf8');
  assert.match(onDisk, /id: acme/);
  assert.match(onDisk, /name: Acme Co/);
});

test('workspace list: happy path lists every created workspace', () => {
  const home = makeSandboxHome();
  runCli(['workspace', 'create', 'acme', '--name', 'Acme Co'], home);
  runCli(['workspace', 'create', 'globex', '--name', 'Globex Corp'], home);

  const all = runCli(['workspace', 'list'], home);
  assert.equal(all.length, 2);
  assert.deepEqual(
    all.map((w) => w.id).sort(),
    ['acme', 'globex']
  );
});

test('workspace list: an unprovisioned sandbox (no workspaces.yaml yet) degrades to an empty list, not an error', () => {
  const home = makeSandboxHome();
  const all = runCli(['workspace', 'list'], home);
  assert.deepEqual(all, []);
});

test('workspace add-project: happy path adds the repo, and is idempotent (no duplicate on a second add)', () => {
  const home = makeSandboxHome();
  runCli(['workspace', 'create', 'acme', '--name', 'Acme Co'], home);

  runCli(['workspace', 'add-project', 'acme', 'acme/widgets'], home);
  runCli(['workspace', 'add-project', 'acme', 'acme/widgets'], home);

  const all = runCli(['workspace', 'list'], home);
  const acme = all.find((w) => w.id === 'acme');
  assert.deepEqual(acme.projects, ['acme/widgets']);
});

test('workspace status: happy path returns the derived checklist shape', () => {
  const home = makeSandboxHome();
  runCli(
    ['workspace', 'create', 'acme', '--name', 'Acme Co', '--description', 'The Acme workspace'],
    home
  );

  const checklist = runCli(['workspace', 'status', 'acme'], home);
  assert.deepEqual(checklist, {
    has_metadata: 'done',
    has_branding: 'missing',
    has_vision: 'missing',
    has_adapters: 'missing'
  });
});

test('workspace add-project: unknown workspace id fails cleanly (non-zero exit, clear message, no stack trace)', () => {
  const home = makeSandboxHome();
  const err = runCliExpectFailure(['workspace', 'add-project', 'nope', 'acme/widgets'], home);

  assert.notEqual(err.status, 0);
  assert.match(err.stderr, /vulcan:.*no workspace with id "nope"/);
  assert.doesNotMatch(err.stderr, /at Object|at Module|\.mjs:\d+:\d+/);
});

test('workspace status: unknown workspace id fails cleanly (non-zero exit, clear message, no stack trace)', () => {
  const home = makeSandboxHome();
  const err = runCliExpectFailure(['workspace', 'status', 'nope'], home);

  assert.notEqual(err.status, 0);
  assert.match(err.stderr, /vulcan:.*no workspace with id "nope"/);
  assert.doesNotMatch(err.stderr, /at Object|at Module|\.mjs:\d+:\d+/);
});

test('vulcan workspace honors VULCAN_CODE_ROOT and VULCAN_WORKSPACES_FILE (PANT-1316)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-ws-env-home-'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-ws-env-root-'));
  const run = (args, extra) =>
    execFileSync(process.execPath, [BIN, ...args], { env: sandboxEnv(home, extra), encoding: 'utf8' });

  run(['workspace', 'create', 'w-root', '--name', 'W'], { VULCAN_CODE_ROOT: root });
  const underRoot = path.join(root, 'Dostal-Pantheon-Hive-v1', 'workspaces.yaml');
  assert.match(fs.readFileSync(underRoot, 'utf8'), /id: w-root/);
  assert.equal(fs.existsSync(workspacesFilePath(home)), false);

  const custom = path.join(root, 'custom.yaml');
  run(['workspace', 'create', 'w-file', '--name', 'W'], { VULCAN_CODE_ROOT: root, VULCAN_WORKSPACES_FILE: custom });
  assert.match(fs.readFileSync(custom, 'utf8'), /id: w-file/);
  assert.doesNotMatch(fs.readFileSync(underRoot, 'utf8'), /w-file/);
});
