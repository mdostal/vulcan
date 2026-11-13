// CLI-level coverage for `vulcan workspace sync <id> --adapter <name>` (see
// bin/vulcan.mjs's `workspace` subcommand group).
//
// Same subprocess-invocation-against-a-sandboxed-HOME approach as
// test/workspace-cli.test.mjs (see that file's own header comment for the
// full rationale: bin/vulcan.mjs exposes no override flag for
// DEFAULT_WORKSPACES_FILE, so execFileSync + HOME redirection is the only
// way to exercise the real CLI entrypoint without touching the operator's
// actual meta repo).
//
// ADAPTER UNDER TEST: test/fixtures/fake-sync-adapter.mjs, NOT any of
// w-04/w-05/w-06's real multica/pantheon/linear/jira adapters -- per w-07's
// explicit scope, this story proves the CLI-to-ABI wiring using a fake
// conforming module, independent of those adapters' own real
// implementations. Loaded via loadAdapter's filesystem-path resolution (a
// config value containing '/' loads directly): --adapter is given the
// fixture's absolute path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { sandboxEnv } from './helpers/sandbox-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(THIS_DIR, '..');
const BIN = path.join(REPO_ROOT, 'bin', 'vulcan.mjs');
const FAKE_ADAPTER = path.join(THIS_DIR, 'fixtures', 'fake-sync-adapter.mjs');

function makeSandboxHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-workspace-sync-home-'));
}

/** Run the real CLI as a subprocess against a sandboxed HOME (and, per-call,
 * extra env vars -- e.g. FAKE_SYNC_ADAPTER_FAIL_SLUG). Returns parsed JSON
 * stdout on success; throws the raw execFileSync error (with .status/
 * .stderr/.stdout) on a non-zero exit, for the error-path tests to inspect. */
function runCli(args, home, extraEnv = {}) {
  const stdout = execFileSync(process.execPath, [BIN, ...args], {
    env: sandboxEnv(home, extraEnv),
    encoding: 'utf8'
  });
  return JSON.parse(stdout);
}

function runCliExpectFailure(args, home, extraEnv = {}) {
  try {
    execFileSync(process.execPath, [BIN, ...args], {
      env: sandboxEnv(home, extraEnv),
      encoding: 'utf8'
    });
    assert.fail(`expected "vulcan ${args.join(' ')}" to exit non-zero`);
  } catch (e) {
    if (e.constructor && e.constructor.name === 'AssertionError') throw e;
    return e;
  }
}

test('workspace sync: happy path syncs every project via the fake adapter and marks checklist.has_adapters done', () => {
  const home = makeSandboxHome();
  runCli(['workspace', 'create', 'acme', '--name', 'Acme Co'], home);
  runCli(['workspace', 'add-project', 'acme', 'acme/widgets'], home);
  runCli(['workspace', 'add-project', 'acme', 'acme/gadgets'], home);

  const results = runCli(['workspace', 'sync', 'acme', '--adapter', FAKE_ADAPTER], home);

  assert.equal(results.length, 2);
  assert.deepEqual(results.map((r) => r.repoSlug).sort(), ['acme/gadgets', 'acme/widgets']);
  for (const r of results) {
    assert.equal(r.ok, true);
    assert.equal(r.result.ok, true);
    assert.equal(r.result.projectId, `fake-${r.repoSlug}`);
  }

  const checklist = runCli(['workspace', 'status', 'acme'], home);
  assert.equal(checklist.has_adapters, 'done');
});

test('workspace sync: partial failure -- one bad project does not stop the others, and results report the mix', () => {
  const home = makeSandboxHome();
  runCli(['workspace', 'create', 'acme', '--name', 'Acme Co'], home);
  runCli(['workspace', 'add-project', 'acme', 'acme/widgets'], home);
  runCli(['workspace', 'add-project', 'acme', 'acme/gadgets'], home);
  runCli(['workspace', 'add-project', 'acme', 'acme/gizmos'], home);

  const results = runCli(['workspace', 'sync', 'acme', '--adapter', FAKE_ADAPTER], home, {
    FAKE_SYNC_ADAPTER_FAIL_SLUG: 'acme/gadgets'
  });

  assert.equal(results.length, 3);
  const bySlug = Object.fromEntries(results.map((r) => [r.repoSlug, r]));

  assert.equal(bySlug['acme/widgets'].ok, true);
  assert.equal(bySlug['acme/gizmos'].ok, true);
  assert.equal(bySlug['acme/gadgets'].ok, false);
  assert.match(bySlug['acme/gadgets'].error, /simulated syncProject failure/);
  assert.equal(bySlug['acme/widgets'].result.ok, true);
  assert.equal(bySlug['acme/gizmos'].result.ok, true);

  // At least one project succeeded -> checklist.has_adapters still flips.
  const checklist = runCli(['workspace', 'status', 'acme'], home);
  assert.equal(checklist.has_adapters, 'done');
});

test("workspace sync: unknown adapter name surfaces loadAdapter's own clear error, not a generic crash", () => {
  const home = makeSandboxHome();
  runCli(['workspace', 'create', 'acme', '--name', 'Acme Co'], home);
  runCli(['workspace', 'add-project', 'acme', 'acme/widgets'], home);

  const err = runCliExpectFailure(
    ['workspace', 'sync', 'acme', '--adapter', 'not-a-real-adapter'],
    home
  );

  assert.notEqual(err.status, 0);
  assert.match(err.stderr, /vulcan:.*not-a-real-adapter.*not a built-in adapter/);
  assert.doesNotMatch(err.stderr, /at Object|at Module|\.mjs:\d+:\d+/);

  // No adapter ever ran -> checklist untouched.
  const checklist = runCli(['workspace', 'status', 'acme'], home);
  assert.equal(checklist.has_adapters, 'missing');
});

test('workspace sync: unknown workspace id fails cleanly (non-zero exit, clear message, no stack trace)', () => {
  const home = makeSandboxHome();
  const err = runCliExpectFailure(['workspace', 'sync', 'nope', '--adapter', FAKE_ADAPTER], home);

  assert.notEqual(err.status, 0);
  assert.match(err.stderr, /vulcan:.*no workspace with id "nope"/);
  assert.doesNotMatch(err.stderr, /at Object|at Module|\.mjs:\d+:\d+/);
});
