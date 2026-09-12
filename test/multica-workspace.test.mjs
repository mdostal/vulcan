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

test('resolveWorkspaceId: matches by slug (case-insensitive), and defaults --profile dostal', () => {
  const run = (cmd, args) => {
    assert.deepEqual(args, ['workspace', 'list', '--output', 'json', '--profile', 'dostal']);
    return { code: 0, stdout: JSON.stringify([{ id: 'ws-1', slug: 'firefly-events', name: 'Firefly Events' }]), stderr: '' };
  };
  assert.deepEqual(resolveWorkspaceId(run, 'Firefly-Events'), { ok: true, id: 'ws-1' });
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
