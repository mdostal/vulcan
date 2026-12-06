// test/multica-workspace.test.mjs — lib/multica-workspace.mjs's own coverage.
// Same node:test conventions as the rest of this repo: an injected fake
// run(), asserting on the exact argv passed and the exact return shape.
import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveWorkspaceId, workspaceIdArgs } from '../lib/multica-workspace.mjs';

test('resolveWorkspaceId: undefined/empty input resolves ok with no id, and never shells out', () => {
  const run = () => {
    throw new Error('must never shell out when no workspace override is given');
  };
  assert.deepEqual(resolveWorkspaceId(run, undefined), { ok: true, id: undefined });
  assert.deepEqual(resolveWorkspaceId(run, ''), { ok: true, id: undefined });
});

test('resolveWorkspaceId: matches by slug (case-insensitive), and forwards --profile', () => {
  const run = (cmd, args) => {
    assert.deepEqual(args, ['workspace', 'list', '--output', 'json', '--profile', 'dostal']);
    return { code: 0, stdout: JSON.stringify([{ id: 'ws-1', slug: 'firefly-events', name: 'Firefly Events' }]), stderr: '' };
  };
  assert.deepEqual(resolveWorkspaceId(run, 'Firefly-Events', 'dostal'), { ok: true, id: 'ws-1' });
});

test('resolveWorkspaceId: matches by name (case-insensitive) when slug does not match', () => {
  const run = () => ({ code: 0, stdout: JSON.stringify([{ id: 'ws-1', slug: 'ffe', name: 'Firefly Events' }]), stderr: '' });
  assert.deepEqual(resolveWorkspaceId(run, 'firefly events'), { ok: true, id: 'ws-1' });
});

test('resolveWorkspaceId: matches by exact id, bypassing slug/name comparison entirely', () => {
  const run = () => ({ code: 0, stdout: JSON.stringify([{ id: 'ws-1', slug: 'ffe', name: 'Firefly Events' }]), stderr: '' });
  assert.deepEqual(resolveWorkspaceId(run, 'ws-1'), { ok: true, id: 'ws-1' });
});

test('resolveWorkspaceId: not-ok with a clear error when nothing matches', () => {
  const run = () => ({ code: 0, stdout: JSON.stringify([{ id: 'ws-1', slug: 'other', name: 'Other' }]), stderr: '' });
  const result = resolveWorkspaceId(run, 'firefly-events');
  assert.equal(result.ok, false);
  assert.match(result.error, /firefly-events.*not found/);
});

test('resolveWorkspaceId: not-ok with the real stderr when `multica workspace list` itself fails', () => {
  const run = () => ({ code: 1, stdout: '', stderr: 'Error: 401 Unauthorized' });
  const result = resolveWorkspaceId(run, 'firefly-events');
  assert.equal(result.ok, false);
  assert.match(result.error, /401 Unauthorized/);
});

test('resolveWorkspaceId: not-ok on invalid JSON, never throws', () => {
  const run = () => ({ code: 0, stdout: 'not json', stderr: '' });
  const result = resolveWorkspaceId(run, 'firefly-events');
  assert.equal(result.ok, false);
  assert.match(result.error, /invalid JSON/);
});

test('workspaceIdArgs: undefined -> empty array (let the CLI use the profile default)', () => {
  assert.deepEqual(workspaceIdArgs(undefined), []);
});

test('workspaceIdArgs: a real id -> the actual global flag pair', () => {
  assert.deepEqual(workspaceIdArgs('ws-1'), ['--workspace-id', 'ws-1']);
});

// PANT-1312: the profile was hard-coded to 'dostal'. It now comes from
// --profile / VULCAN_MULTICA_PROFILE, defaults to the CLI's own config (no
// --profile flag at all), and a named profile that doesn't exist throws.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  profileArgs,
  resolveProfile,
  assertMulticaProfile,
  MULTICA_PROFILE_ENV
} from '../lib/multica-workspace.mjs';

function mkMulticaHome(...profiles) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-multica-home-'));
  for (const p of profiles) {
    fs.mkdirSync(path.join(home, 'profiles', p), { recursive: true });
    fs.writeFileSync(path.join(home, 'profiles', p, 'config.json'), '{}');
  }
  return home;
}

test('profileArgs: no profile -> no --profile flag (the CLI default config)', () => {
  assert.deepEqual(profileArgs(), []);
  assert.deepEqual(profileArgs(undefined), []);
  assert.deepEqual(profileArgs('dragon'), ['--profile', 'dragon']);
});

test('resolveProfile: explicit flag > VULCAN_MULTICA_PROFILE > undefined', () => {
  assert.equal(MULTICA_PROFILE_ENV, 'VULCAN_MULTICA_PROFILE');
  assert.equal(resolveProfile('flag', { VULCAN_MULTICA_PROFILE: 'env' }), 'flag');
  assert.equal(resolveProfile(undefined, { VULCAN_MULTICA_PROFILE: 'env' }), 'env');
  assert.equal(resolveProfile(undefined, {}), undefined);
  assert.equal(resolveProfile('', { VULCAN_MULTICA_PROFILE: '' }), undefined);
});

test('assertMulticaProfile: passes for an existing profile or no profile, throws for a missing one', () => {
  const multicaHome = mkMulticaHome('dragon');
  try {
    assert.doesNotThrow(() => assertMulticaProfile(undefined, { multicaHome }));
    assert.doesNotThrow(() => assertMulticaProfile('dragon', { multicaHome }));
    assert.throws(() => assertMulticaProfile('dostal', { multicaHome }), /Multica profile "dostal" not found/);
  } finally {
    fs.rmSync(multicaHome, { recursive: true, force: true });
  }
});

test('resolveWorkspaceId: no profile -> no --profile flag', () => {
  const run = (cmd, args) => {
    assert.deepEqual(args, ['workspace', 'list', '--output', 'json']);
    return { code: 0, stdout: JSON.stringify([{ id: 'ws-1', slug: 'ffe', name: 'FFE' }]), stderr: '' };
  };
  assert.deepEqual(resolveWorkspaceId(run, 'ffe'), { ok: true, id: 'ws-1' });
});
