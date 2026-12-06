// PANT-1312: the Multica profile was hard-coded to 'dostal' with no flag or env
// var. On dragon (no 'dostal' profile) `vulcan status` read a registered repo
// as "not registered". Now --profile / VULCAN_MULTICA_PROFILE set it, and a
// missing profile fails loudly. Run as a real subprocess with a sandboxed
// HOME (no ~/.multica at all), so nothing reaches gh or multica.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sandboxEnv } from './helpers/sandbox-env.mjs';
import { parseArgs } from '../lib/cli-args.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(THIS_DIR, '..', 'bin', 'vulcan.mjs');

function vulcan(args, extraEnv = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-profile-cli-home-'));
  try {
    return spawnSync(process.execPath, [BIN, ...args], {
      env: sandboxEnv(home, extraEnv),
      encoding: 'utf8'
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('parseArgs: --profile takes a value and never leaks into the positionals', () => {
  const { pos, flagVal } = parseArgs(['--profile', 'dragon', 'mdostal/fama']);
  assert.deepEqual(pos, ['mdostal/fama']);
  assert.equal(flagVal('--profile'), 'dragon');
});

test('vulcan status --profile <missing> exits non-zero with a clear message', () => {
  const r = vulcan(['status', 'mdostal/fama', '--profile', 'nope']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /vulcan: Multica profile "nope" not found/);
});

test('vulcan status with a missing VULCAN_MULTICA_PROFILE exits non-zero with a clear message', () => {
  const r = vulcan(['status', 'mdostal/fama'], { VULCAN_MULTICA_PROFILE: 'from-env' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /vulcan: Multica profile "from-env" not found/);
});

test('vulcan provision --profile <missing> fails before any step runs', () => {
  const r = vulcan(['provision', 'mdostal/fama', '--profile', 'nope', '--dry']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Multica profile "nope" not found/);
});
