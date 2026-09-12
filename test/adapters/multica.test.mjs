// test/adapters/multica.test.mjs — same node:test conventions as
// lib/provision.mjs's create-multica-project coverage: an injected fake
// run() (never a real `multica` CLI call), asserting on the exact argv
// passed and the exact ABI-shaped response/AdapterError returned.
import test from 'node:test';
import assert from 'node:assert/strict';

import { dispatch, ABI_VERSION, SUPPORTED_METHODS } from '../../lib/adapters/multica.mjs';
import { AdapterError, AUTH_FAILURE, INTERNAL_ERROR, OPERATION_UNSUPPORTED } from '../../lib/adapters/base.mjs';

// REAL CLI SHAPE (fixed 2026-09-12, Firefly Events onboarding): `--workspace
// <name>` is not a real flag on `multica project list`/`create` at all
// (confirmed via the real CLI's own --help) -- workspace targeting is the
// GLOBAL --workspace-id flag, and it requires a real uuid, not a name/slug.
// So every params.workspace value below ("dostal") now resolves through a
// `multica workspace list` call first; this fake response is that
// resolution's answer for every test in this file, matching the fixed
// resolveWorkspaceId() in lib/multica-workspace.mjs.
const WORKSPACE_LIST_RESPONSE = { code: 0, stdout: JSON.stringify([{ id: 'ws-resolved-1', slug: 'dostal', name: 'dostal' }]), stderr: '' };
function isWorkspaceListCall(args) {
  return args[0] === 'workspace' && args[1] === 'list';
}

// --- capabilities --------------------------------------------------------

test('capabilities(): resolves the ABI-shaped response, no reconcile_capable flag', async () => {
  const run = () => {
    throw new Error('capabilities must never shell out');
  };
  const result = await dispatch({ method: 'capabilities' }, { run });
  assert.deepEqual(result, {
    abi_version: 1,
    supported_methods: ['createWorkspace', 'getWorkspace', 'syncProject']
  });
  assert.equal(result.abi_version, ABI_VERSION);
  assert.deepEqual(SUPPORTED_METHODS, ['createWorkspace', 'getWorkspace', 'syncProject']);
  assert.ok(!('reconcile_capable' in result), 'reconcile_capable is the Pantheon adapter\'s own feature, not this one\'s');
});

// --- createWorkspace -------------------------------------------------------

test('createWorkspace: resolves the workspace to a real uuid, then runs `multica project create --workspace-id <uuid> --title <name>` and parses a JSON project id', async () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push({ cmd, args });
    if (isWorkspaceListCall(args)) return WORKSPACE_LIST_RESPONSE;
    return { code: 0, stdout: JSON.stringify({ id: 'proj-42' }), stderr: '' };
  };

  const result = await dispatch(
    { method: 'createWorkspace', params: { name: 'newrepo', workspace: 'dostal' } },
    { run }
  );

  assert.deepEqual(calls, [
    { cmd: 'multica', args: ['workspace', 'list', '--output', 'json', '--profile', 'dostal'] },
    { cmd: 'multica', args: ['project', 'create', '--workspace-id', 'ws-resolved-1', '--title', 'newrepo', '--profile', 'dostal'] }
  ]);
  assert.deepEqual(result, { ok: true, projectId: 'proj-42' });
});

test('createWorkspace: falls back to raw trimmed stdout when the response is not JSON', async () => {
  const run = (cmd, args) => {
    if (isWorkspaceListCall(args)) return WORKSPACE_LIST_RESPONSE;
    return { code: 0, stdout: '  proj-raw-id  \n', stderr: '' };
  };

  const result = await dispatch(
    { method: 'createWorkspace', params: { name: 'newrepo', workspace: 'dostal' } },
    { run }
  );

  assert.deepEqual(result, { ok: true, projectId: 'proj-raw-id' });
});

// --- getWorkspace ----------------------------------------------------------

test('getWorkspace: resolves the workspace to a real uuid, then runs `multica project list --workspace-id <uuid> --output json` and returns the matching entry', async () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push({ cmd, args });
    if (isWorkspaceListCall(args)) return WORKSPACE_LIST_RESPONSE;
    return { code: 0, stdout: JSON.stringify([{ id: 'proj-1', name: 'other' }, { id: 'proj-42', name: 'newrepo' }]), stderr: '' };
  };

  const result = await dispatch(
    { method: 'getWorkspace', params: { workspace: 'dostal', name: 'newrepo' } },
    { run }
  );

  assert.deepEqual(calls, [
    { cmd: 'multica', args: ['workspace', 'list', '--output', 'json', '--profile', 'dostal'] },
    { cmd: 'multica', args: ['project', 'list', '--workspace-id', 'ws-resolved-1', '--output', 'json', '--profile', 'dostal'] }
  ]);
  assert.deepEqual(result, { id: 'proj-42', name: 'newrepo' });
});

test('getWorkspace: returns null when no project matches', async () => {
  const run = (cmd, args) => {
    if (isWorkspaceListCall(args)) return WORKSPACE_LIST_RESPONSE;
    return { code: 0, stdout: JSON.stringify(['other-repo']), stderr: '' };
  };

  const result = await dispatch(
    { method: 'getWorkspace', params: { workspace: 'dostal', name: 'newrepo' } },
    { run }
  );

  assert.equal(result, null);
});

// --- syncProject (the idempotent operation) ---------------------------------

test('syncProject: skips creation and reports alreadyExists:true when a project for repoSlug already exists', async () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push({ cmd, args });
    if (isWorkspaceListCall(args)) return WORKSPACE_LIST_RESPONSE;
    if (args[0] === 'project' && args[1] === 'create') {
      throw new Error('multica project create must never be called when the project already exists');
    }
    return { code: 0, stdout: JSON.stringify([{ id: 'proj-42', name: 'newrepo' }]), stderr: '' };
  };

  const result = await dispatch(
    {
      method: 'syncProject',
      params: { workspaceId: 'ws-1', repoSlug: 'mdostal/newrepo', workspace: 'dostal' }
    },
    { run }
  );

  assert.deepEqual(result, { ok: true, alreadyExists: true, projectId: 'proj-42' });
  assert.equal(calls.filter((c) => c.args[1] === 'create').length, 0);
  const listCall = calls.find((c) => c.args[0] === 'project' && c.args[1] === 'list');
  assert.deepEqual(listCall.args, ['project', 'list', '--workspace-id', 'ws-resolved-1', '--output', 'json', '--profile', 'dostal']);
});

test('syncProject: creates a fresh project and reports alreadyExists:false when none exists yet', async () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push({ cmd, args });
    if (isWorkspaceListCall(args)) return WORKSPACE_LIST_RESPONSE;
    if (args[0] === 'project' && args[1] === 'list') {
      return { code: 0, stdout: JSON.stringify([]), stderr: '' };
    }
    if (args[0] === 'project' && args[1] === 'create') {
      return { code: 0, stdout: JSON.stringify({ id: 'proj-99' }), stderr: '' };
    }
    throw new Error(`unexpected run() call: ${cmd} ${JSON.stringify(args)}`);
  };

  const result = await dispatch(
    {
      method: 'syncProject',
      params: { workspaceId: 'ws-1', repoSlug: 'mdostal/newrepo', workspace: 'dostal' }
    },
    { run }
  );

  assert.deepEqual(result, { ok: true, alreadyExists: false, projectId: 'proj-99' });
  const createCall = calls.find((c) => c.args[1] === 'create');
  assert.deepEqual(createCall.args, ['project', 'create', '--workspace-id', 'ws-resolved-1', '--title', 'newrepo', '--profile', 'dostal']);
});

// --- CLI failures: real stderr surfaced, never swallowed --------------------

test('a multica CLI failure surfaces AdapterError(INTERNAL_ERROR) with the real stderr in the message', async () => {
  const rawStderr = 'multica: workspace "dostal" not found';
  const run = () => ({ code: 1, stdout: '', stderr: rawStderr });

  await assert.rejects(
    () => dispatch({ method: 'createWorkspace', params: { name: 'newrepo', workspace: 'dostal' } }, { run }),
    (err) => {
      assert.ok(err instanceof AdapterError);
      assert.equal(err.code, INTERNAL_ERROR);
      assert.match(err.message, /workspace "dostal" not found/);
      return true;
    }
  );
});

test('a multica CLI auth failure surfaces AdapterError(AUTH_FAILURE) with the real stderr in the message', async () => {
  const rawStderr = 'Error: 401 Unauthorized — invalid API token';
  const run = () => ({ code: 1, stdout: '', stderr: rawStderr });

  await assert.rejects(
    () => dispatch({ method: 'getWorkspace', params: { workspace: 'dostal', name: 'newrepo' } }, { run }),
    (err) => {
      assert.ok(err instanceof AdapterError);
      assert.equal(err.code, AUTH_FAILURE);
      assert.match(err.message, /401 Unauthorized/);
      return true;
    }
  );
});

test('syncProject: a list-check CLI failure surfaces AdapterError with the real stderr, never swallowed', async () => {
  const rawStderr = 'multica: connection refused';
  const run = () => ({ code: 1, stdout: '', stderr: rawStderr });

  await assert.rejects(
    () =>
      dispatch(
        { method: 'syncProject', params: { workspace: 'dostal', repoSlug: 'mdostal/newrepo' } },
        { run }
      ),
    (err) => {
      assert.ok(err instanceof AdapterError);
      assert.match(err.message, /connection refused/);
      return true;
    }
  );
});

// --- unsupported methods ----------------------------------------------------

test('an unsupported method throws AdapterError(OPERATION_UNSUPPORTED) naming the method', async () => {
  const run = () => {
    throw new Error('must never shell out for an unsupported method');
  };

  await assert.rejects(
    () => dispatch({ method: 'deleteEverything' }, { run }),
    (err) => {
      assert.ok(err instanceof AdapterError);
      assert.equal(err.code, OPERATION_UNSUPPORTED);
      assert.match(err.message, /deleteEverything/);
      return true;
    }
  );
});

test('capabilities() lists exactly the methods this adapter self-reports as supported', async () => {
  const run = () => {
    throw new Error('must never shell out');
  };
  const caps = await dispatch({ method: 'capabilities' }, { run });
  for (const method of ['createWorkspace', 'getWorkspace', 'syncProject']) {
    assert.ok(caps.supported_methods.includes(method));
  }
});
