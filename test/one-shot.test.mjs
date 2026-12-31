// PANT-2113: `vulcan provision <owner/repo> --json` is the containerized
// one-shot runner's entrypoint. stdout must be exactly one JSON document and
// the exit code must reflect it. The CLI runs as a real subprocess with a
// sandboxed HOME and a PATH whose gh/git/multica are stubs that always fail,
// so nothing reaches GitHub or Multica.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sandboxEnv } from './helpers/sandbox-env.mjs';
import { oneShotResult } from '../lib/one-shot.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(THIS_DIR, '..', 'bin', 'vulcan.mjs');

function vulcan(args) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-one-shot-home-'));
  const stubs = path.join(home, 'bin');
  fs.mkdirSync(stubs);
  for (const tool of ['gh', 'git', 'multica', 'claude']) {
    const file = path.join(stubs, tool);
    fs.writeFileSync(file, `#!/bin/sh\necho "${tool} stub: no credentials" >&2\nexit 1\n`);
    fs.chmodSync(file, 0o755);
  }
  try {
    const r = spawnSync(process.execPath, [BIN, ...args, '--code-root', path.join(home, 'code')], {
      // vs-10: the dispatcher's explicit set; a changing run refuses without one (S-31).
      env: sandboxEnv(home, {
        PATH: stubs,
        GH_TOKEN: '',
        MULTICA_TOKEN: '',
        VULCAN_SETTINGS_SET: 'ours'
      }),
      encoding: 'utf8'
    });
    return { ...r, home };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

/** stdout must be exactly one JSON document on one line. */
function onlyDocument(stdout) {
  const lines = stdout.split('\n').filter((l) => l.trim());
  assert.equal(lines.length, 1, `expected one stdout line, got:\n${stdout}`);
  return JSON.parse(lines[0]);
}

test('provision --dry --json prints one plan document and exits 0', () => {
  const r = vulcan(['provision', 'mdostal/vulcan-smoke-fixture', '--dry', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const doc = onlyDocument(r.stdout);
  assert.equal(doc.ok, true);
  assert.equal(doc.command, 'provision');
  assert.equal(doc.slug, 'mdostal/vulcan-smoke-fixture');
  assert.equal(doc.dry, true);
  assert.deepEqual(doc.failed, []);
  assert.ok(doc.steps.length > 0);
  assert.ok(doc.steps.every((s) => s.planned === true));
  assert.equal(doc.plan[0], 'create-github-repo');
  assert.equal(doc.run_log, path.join(r.home, '.vulcan', 'runs.jsonl'));
});

test('provision --json with failing steps prints one document and exits 1', () => {
  const r = vulcan(['provision', 'mdostal/vulcan-smoke-fixture', '--json', '--no-brand']);
  assert.equal(r.status, 1, r.stderr);
  const doc = onlyDocument(r.stdout);
  assert.equal(doc.ok, false);
  assert.equal(doc.dry, false);
  assert.ok(doc.failed.includes('create-github-repo'), JSON.stringify(doc.failed));
  assert.ok(doc.steps.some((s) => s.step === 'create-github-repo' && s.ok === false));
});

test('provision --json errors before any step still print one document and exit 1', () => {
  for (const args of [
    ['provision', 'not-a-slug', '--json'],
    ['provision', 'mdostal/x', '--json', '--phase', 'bogus'],
    ['provision', 'mdostal/x', '--json', '--profile', 'nope']
  ]) {
    const r = vulcan(args);
    assert.equal(r.status, 1, args.join(' '));
    const doc = onlyDocument(r.stdout);
    assert.equal(doc.ok, false);
    assert.equal(typeof doc.error, 'string');
    assert.match(r.stderr, /^vulcan: /);
  }
});

test('import --verify-only --json reports the plan without executing', () => {
  const r = vulcan([
    'import',
    'mdostal/vulcan-smoke-fixture',
    '--verify-only',
    '--json',
    '--report-path',
    '/dev/null'
  ]);
  assert.equal(r.status, 0, r.stderr);
  const doc = onlyDocument(r.stdout);
  assert.equal(doc.ok, true);
  assert.equal(doc.verifyOnly, true);
  assert.equal(doc.reportPath, '/dev/null');
});

test('provision without --json keeps the pretty full record', () => {
  const r = vulcan(['provision', 'mdostal/vulcan-smoke-fixture', '--dry']);
  assert.equal(r.status, 0, r.stderr);
  const rep = JSON.parse(r.stdout);
  assert.ok(rep.state, 'full record includes probed state');
  assert.ok(r.stdout.split('\n').length > 1);
});

test('oneShotResult: a real run is ok only when every step is ok', () => {
  const base = {
    slug: 'o/r',
    local: '/c/r',
    url: 'git@github.com:o/r.git',
    plan: [{ step: 'a' }, { step: 'b' }]
  };
  const good = oneShotResult(
    'provision',
    {
      ...base,
      results: [
        { step: 'a', ok: true, detail: 'x', duration_ms: 3 },
        { step: 'b', ok: true }
      ]
    },
    { runLog: '/l' }
  );
  assert.equal(good.ok, true);
  assert.deepEqual(good.failed, []);
  assert.deepEqual(good.steps[1], { step: 'b', ok: true, detail: null, duration_ms: null });
  assert.equal(good.run_log, '/l');
  assert.deepEqual(good.plan, ['a', 'b']);

  const bad = oneShotResult('import', {
    ...base,
    results: [
      { step: 'a', ok: true },
      { step: 'b', ok: false, detail: 'boom' }
    ]
  });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.failed, ['b']);
  assert.equal(bad.command, 'import');
});
