// HTTP-level tests for server/index.mjs's workspace routes, using Fastify's
// own recommended `app.inject()` pattern (in-process, no real network/port
// binding — see https://fastify.dev/docs/latest/Guides/Testing/). File I/O
// is isolated per test via a real fs.mkdtempSync()'d temp file passed as
// `opts.workspacesFile` to buildServer() — matching this project's existing
// preference for real-temp-files-over-mocked-fs (see
// test/workspace-cli.test.mjs's sandboxed-HOME convention and
// lib/workspace.mjs's own test suite, which exercises real manifest text
// end to end rather than mocking fs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildServer } from '../../server/index.mjs';

function makeWorkspacesFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-workspaces-'));
  return path.join(dir, 'workspaces.yaml');
}

function buildTestApp() {
  return buildServer({ workspacesFile: makeWorkspacesFile() });
}

// --- POST /workspaces -------------------------------------------------

test('POST /workspaces creates a workspace and returns 201 with the new entry', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const res = await app.inject({
    method: 'POST',
    url: '/workspaces',
    payload: { id: 'acme', name: 'Acme Co', description: 'The Acme workspace' }
  });

  assert.equal(res.statusCode, 201);
  const body = res.json();
  assert.equal(body.id, 'acme');
  assert.equal(body.name, 'Acme Co');
  assert.equal(body.metadata.description, 'The Acme workspace');
  assert.deepEqual(body.projects, []);
  // createWorkspace() always stores a freshly-scaffolded all-'missing'
  // checklist on the entry itself (lib/workspace.mjs); it's the separate
  // /status route (computeWorkspaceChecklist) that derives has_metadata
  // dynamically from metadata.description — covered below.
  assert.deepEqual(body.checklist, {
    has_metadata: 'missing',
    has_branding: 'missing',
    has_vision: 'missing',
    has_adapters: 'missing'
  });
});

test('POST /workspaces with a duplicate id returns 400, not 500', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const first = await app.inject({
    method: 'POST',
    url: '/workspaces',
    payload: { id: 'acme', name: 'Acme Co' }
  });
  assert.equal(first.statusCode, 201);

  const dup = await app.inject({
    method: 'POST',
    url: '/workspaces',
    payload: { id: 'acme', name: 'Acme Co Again' }
  });
  assert.equal(dup.statusCode, 400);
  const body = dup.json();
  assert.match(body.error, /already exists/);
});

test('POST /workspaces with a missing name returns 400, not 500', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const res = await app.inject({
    method: 'POST',
    url: '/workspaces',
    payload: { id: 'acme' }
  });

  assert.equal(res.statusCode, 400);
  const body = res.json();
  assert.match(body.error, /name/);
});

test('POST /workspaces with a missing id returns 400, not 500', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const res = await app.inject({
    method: 'POST',
    url: '/workspaces',
    payload: { name: 'Acme Co' }
  });

  assert.equal(res.statusCode, 400);
  const body = res.json();
  assert.match(body.error, /id/);
});

// --- GET /workspaces ----------------------------------------------------

test('GET /workspaces lists every created workspace', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  await app.inject({ method: 'POST', url: '/workspaces', payload: { id: 'acme', name: 'Acme Co' } });
  await app.inject({ method: 'POST', url: '/workspaces', payload: { id: 'globex', name: 'Globex Corp' } });

  const res = await app.inject({ method: 'GET', url: '/workspaces' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.length, 2);
  assert.deepEqual(
    body.map((w) => w.id).sort(),
    ['acme', 'globex']
  );
});

test('GET /workspaces on an empty manifest returns []', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/workspaces' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), []);
});

// --- GET /workspaces/:id -------------------------------------------------

test('GET /workspaces/:id returns the matching entry', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  await app.inject({ method: 'POST', url: '/workspaces', payload: { id: 'acme', name: 'Acme Co' } });

  const res = await app.inject({ method: 'GET', url: '/workspaces/acme' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.id, 'acme');
  assert.equal(body.name, 'Acme Co');
});

test('GET /workspaces/:id returns 404 for an unknown id', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/workspaces/does-not-exist' });
  assert.equal(res.statusCode, 404);
  const body = res.json();
  assert.match(body.error, /does-not-exist/);
});

// --- GET /workspaces/:id/status -------------------------------------------

test('GET /workspaces/:id/status returns the full computed checklist shape', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  await app.inject({
    method: 'POST',
    url: '/workspaces',
    payload: { id: 'acme', name: 'Acme Co', description: 'The Acme workspace' }
  });

  const res = await app.inject({ method: 'GET', url: '/workspaces/acme/status' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    has_metadata: 'done',
    has_branding: 'missing',
    has_vision: 'missing',
    has_adapters: 'missing'
  });
});

test('GET /workspaces/:id/status returns 404 for an unknown id', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/workspaces/does-not-exist/status' });
  assert.equal(res.statusCode, 404);
  const body = res.json();
  assert.match(body.error, /does-not-exist/);
});
