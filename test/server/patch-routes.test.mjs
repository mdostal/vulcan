// HTTP-level tests for server/index.mjs's write routes (d-03):
// PATCH /workspaces/:id, GET/PATCH /config, GET/PATCH
// /projects/:owner/:repo/profile. Matches test/server/workspace-routes.
// test.mjs's and test/server/adapter-routes.test.mjs's exact conventions:
// Fastify's own `app.inject()` pattern (in-process, no real network/port
// binding), real fs.mkdtempSync()'d temp files/dirs for per-test isolation,
// injected via buildServer()'s opts overrides (workspacesFile, plus this
// story's new codeRoot/hiveConfigPath).
//
// The story's KEY risk (per structured-outline R-5, and this repo's own
// d-03-server-patch-routes.yaml tracking file) is that a PATCH route could
// silently clobber fields it wasn't asked to touch. Every "survives
// unchanged" assertion below therefore checks BYTE-IDENTICAL values (deep
// equality against a snapshot taken before the patch), not just "still
// present" — proving the merge is genuinely partial, not a claimed one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { buildServer } from '../../server/index.mjs';

function makeWorkspacesFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-patch-ws-'));
  return path.join(dir, 'workspaces.yaml');
}

function makeHiveConfigPath(initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-patch-config-'));
  const configPath = path.join(dir, 'hive.config.yaml');
  if (initial !== undefined) {
    fs.writeFileSync(configPath, yaml.dump(initial));
  }
  return configPath;
}

function makeCodeRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-patch-code-'));
}

function seedProjectProfile(codeRoot, repo, content) {
  const profileDir = path.join(codeRoot, repo, '.pHive');
  fs.mkdirSync(profileDir, { recursive: true });
  const profilePath = path.join(profileDir, 'project-profile.yaml');
  fs.writeFileSync(profilePath, yaml.dump(content));
  return profilePath;
}

function buildTestApp(extraOpts = {}) {
  return buildServer({ workspacesFile: makeWorkspacesFile(), ...extraOpts });
}

// --- PATCH /workspaces/:id -------------------------------------------------

test('PATCH /workspaces/:id: {metadata: {description}} only changes metadata.description -- branding/vision/projects/checklist are byte-identical', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const created = await app.inject({
    method: 'POST',
    url: '/workspaces',
    payload: { id: 'acme', name: 'Acme Co', description: 'original description' }
  });
  assert.equal(created.statusCode, 201);
  const before = created.json();

  const res = await app.inject({
    method: 'PATCH',
    url: '/workspaces/acme',
    payload: { metadata: { description: 'new' } }
  });

  assert.equal(res.statusCode, 200);
  const after = res.json();

  assert.equal(after.metadata.description, 'new');
  // Every OTHER metadata field (created_at) must survive untouched.
  assert.equal(after.metadata.created_at, before.metadata.created_at);
  // branding/vision/projects/checklist: not just "still present" -- deep
  // equal (byte-identical in effect) to what they were pre-patch.
  assert.deepEqual(after.branding, before.branding);
  assert.deepEqual(after.vision, before.vision);
  assert.deepEqual(after.projects, before.projects);
  assert.deepEqual(after.checklist, before.checklist);
  assert.equal(after.id, before.id);
  assert.equal(after.name, before.name);

  // And GET confirms the write actually persisted, not just the response.
  const get = await app.inject({ method: 'GET', url: '/workspaces/acme' });
  assert.deepEqual(get.json(), after);
});

test('PATCH /workspaces/:id: partial branding merge leaves unspecified branding fields untouched', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  await app.inject({ method: 'POST', url: '/workspaces', payload: { id: 'acme', name: 'Acme Co' } });
  const first = await app.inject({
    method: 'PATCH',
    url: '/workspaces/acme',
    payload: { branding: { primary_color: '#123456' } }
  });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().branding.primary_color, '#123456');
  assert.equal(first.json().branding.logo_ref, null);

  const second = await app.inject({
    method: 'PATCH',
    url: '/workspaces/acme',
    payload: { branding: { logo_ref: 'assets/logo.svg' } }
  });
  assert.equal(second.statusCode, 200);
  const body = second.json();
  // logo_ref changed, but the primary_color set in the PRIOR patch survives
  // -- proves patches compose as true partial merges, not replaces.
  assert.equal(body.branding.logo_ref, 'assets/logo.svg');
  assert.equal(body.branding.primary_color, '#123456');
});

test('PATCH /workspaces/:id: an empty body is a no-op, not an error or a field-clearing operation', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const created = await app.inject({
    method: 'POST',
    url: '/workspaces',
    payload: { id: 'acme', name: 'Acme Co', description: 'original' }
  });
  const before = created.json();

  const res = await app.inject({ method: 'PATCH', url: '/workspaces/acme', payload: {} });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), before);
});

test('PATCH /workspaces/:id: unknown id returns 404, not a caught-exception 400', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const res = await app.inject({
    method: 'PATCH',
    url: '/workspaces/does-not-exist',
    payload: { metadata: { description: 'new' } }
  });
  assert.equal(res.statusCode, 404);
  assert.match(res.json().error, /does-not-exist/);
});

test('PATCH /workspaces/:id: projects/checklist in the body are silently ignored, never mutated via this route', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const created = await app.inject({ method: 'POST', url: '/workspaces', payload: { id: 'acme', name: 'Acme Co' } });
  const before = created.json();

  const res = await app.inject({
    method: 'PATCH',
    url: '/workspaces/acme',
    payload: {
      projects: ['mdostal/should-not-be-added'],
      checklist: { has_adapters: 'done' },
      metadata: { description: 'new' }
    }
  });

  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.metadata.description, 'new');
  assert.deepEqual(body.projects, before.projects);
  assert.deepEqual(body.checklist, before.checklist);
});

test('PATCH /workspaces/:id: a malformed (invalid JSON) body returns 400, not 500', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  await app.inject({ method: 'POST', url: '/workspaces', payload: { id: 'acme', name: 'Acme Co' } });

  const res = await app.inject({
    method: 'PATCH',
    url: '/workspaces/acme',
    payload: '{not valid json',
    headers: { 'content-type': 'application/json' }
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.statusCode < 500, true);
});

// --- GET /config -------------------------------------------------------

test('GET /config: happy path returns the parsed YAML content', async (t) => {
  const hiveConfigPath = makeHiveConfigPath({
    metrics: { enabled: true },
    developer: { pr_style: 'single-commit' }
  });
  const app = buildTestApp({ hiveConfigPath });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/config' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    metrics: { enabled: true },
    developer: { pr_style: 'single-commit' }
  });
});

test('GET /config: 404 when the file does not exist', async (t) => {
  const hiveConfigPath = makeHiveConfigPath(); // never written
  const app = buildTestApp({ hiveConfigPath });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/config' });
  assert.equal(res.statusCode, 404);
});

// --- PATCH /config -------------------------------------------------------

test('PATCH /config: shallow top-level merge -- unspecified top-level keys survive byte-identical', async (t) => {
  const initial = {
    metrics: { enabled: true },
    execution: { default_methodology: 'classic' },
    developer: { pr_style: 'single-commit', commit_granularity: 'medium', review_depth: 'standard', notes: null },
    planning: { collaborative_review: false },
    meta_team: { github_forwarding: false },
    paths: { state_dir: '.pHive' }
  };
  const hiveConfigPath = makeHiveConfigPath(initial);
  const app = buildTestApp({ hiveConfigPath });
  t.after(() => app.close());

  const res = await app.inject({
    method: 'PATCH',
    url: '/config',
    payload: { metrics: { enabled: false } }
  });

  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.deepEqual(body.metrics, { enabled: false });
  // Every OTHER top-level key: byte-identical (deepEqual) to the original.
  assert.deepEqual(body.execution, initial.execution);
  assert.deepEqual(body.developer, initial.developer);
  assert.deepEqual(body.planning, initial.planning);
  assert.deepEqual(body.meta_team, initial.meta_team);
  assert.deepEqual(body.paths, initial.paths);

  // And the write actually persisted to disk.
  const onDisk = yaml.load(fs.readFileSync(hiveConfigPath, 'utf8'));
  assert.deepEqual(onDisk, body);
});

test('PATCH /config: writes atomically -- no leftover temp file after a successful write', async (t) => {
  const initial = { metrics: { enabled: true } };
  const hiveConfigPath = makeHiveConfigPath(initial);
  const app = buildTestApp({ hiveConfigPath });
  t.after(() => app.close());

  await app.inject({ method: 'PATCH', url: '/config', payload: { metrics: { enabled: false } } });

  const dirEntries = fs.readdirSync(path.dirname(hiveConfigPath));
  assert.deepEqual(dirEntries, ['hive.config.yaml']);
});

// --- GET /projects/:owner/:repo/profile -----------------------------------

test('GET /projects/:owner/:repo/profile: happy path returns the parsed YAML content', async (t) => {
  const codeRoot = makeCodeRoot();
  seedProjectProfile(codeRoot, 'newrepo', {
    project_name: 'newrepo',
    type: 'greenfield',
    north_star: { goal: 'unknown', audience: 'unknown', expected_scale: 'unknown', pain_points: 'unknown' }
  });
  const app = buildTestApp({ codeRoot });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/projects/mdostal/newrepo/profile' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.project_name, 'newrepo');
  assert.equal(body.north_star.goal, 'unknown');
});

test('GET /projects/:owner/:repo/profile: 404 when the profile does not exist locally', async (t) => {
  const codeRoot = makeCodeRoot();
  const app = buildTestApp({ codeRoot });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/projects/mdostal/no-such-repo/profile' });
  assert.equal(res.statusCode, 404);
});

// --- PATCH /projects/:owner/:repo/profile ---------------------------------

test('PATCH /projects/:owner/:repo/profile: shallow top-level merge -- unspecified top-level keys survive byte-identical', async (t) => {
  const codeRoot = makeCodeRoot();
  const initial = {
    project_name: 'newrepo',
    type: 'greenfield',
    north_star: { goal: 'unknown', audience: 'unknown', expected_scale: 'unknown', pain_points: 'unknown' }
  };
  const profilePath = seedProjectProfile(codeRoot, 'newrepo', initial);
  const app = buildTestApp({ codeRoot });
  t.after(() => app.close());

  const res = await app.inject({
    method: 'PATCH',
    url: '/projects/mdostal/newrepo/profile',
    payload: { north_star: { goal: 'Ship the thing', audience: 'unknown', expected_scale: 'unknown', pain_points: 'unknown' } }
  });

  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.north_star.goal, 'Ship the thing');
  // Unspecified top-level keys survive byte-identical.
  assert.equal(body.project_name, initial.project_name);
  assert.equal(body.type, initial.type);

  const onDisk = yaml.load(fs.readFileSync(profilePath, 'utf8'));
  assert.deepEqual(onDisk, body);
});

test('PATCH /projects/:owner/:repo/profile: 404 when the profile does not exist yet -- patch never creates one', async (t) => {
  const codeRoot = makeCodeRoot();
  const app = buildTestApp({ codeRoot });
  t.after(() => app.close());

  const res = await app.inject({
    method: 'PATCH',
    url: '/projects/mdostal/no-such-repo/profile',
    payload: { project_name: 'no-such-repo' }
  });
  assert.equal(res.statusCode, 404);

  const profilePath = path.join(codeRoot, 'no-such-repo', '.pHive', 'project-profile.yaml');
  assert.equal(fs.existsSync(profilePath), false);
});

test('PATCH /projects/:owner/:repo/profile: a malformed (invalid JSON) body returns 400, not 500', async (t) => {
  const codeRoot = makeCodeRoot();
  seedProjectProfile(codeRoot, 'newrepo', { project_name: 'newrepo' });
  const app = buildTestApp({ codeRoot });
  t.after(() => app.close());

  const res = await app.inject({
    method: 'PATCH',
    url: '/projects/mdostal/newrepo/profile',
    payload: '{not valid json',
    headers: { 'content-type': 'application/json' }
  });
  assert.equal(res.statusCode, 400);
});

// --- malformed body: also cover wrong-shape (not just invalid JSON) -------

test('PATCH /config: a non-object JSON body (wrong shape) does not 500', async (t) => {
  const hiveConfigPath = makeHiveConfigPath({ metrics: { enabled: true } });
  const app = buildTestApp({ hiveConfigPath });
  t.after(() => app.close());

  const res = await app.inject({
    method: 'PATCH',
    url: '/config',
    payload: '"just a string"',
    headers: { 'content-type': 'application/json' }
  });
  assert.equal(res.statusCode < 500, true);
});
