// HTTP-level tests for server/index.mjs's adapter/sync/project-status
// routes (w-09), matching test/server/workspace-routes.test.mjs's
// conventions exactly: Fastify's own `app.inject()` pattern (in-process, no
// real network/port binding) and a real fs.mkdtempSync()'d temp file passed
// as `opts.workspacesFile` to buildServer() for per-test isolation.
//
// POST /workspaces/:id/sync is exercised against
// test/fixtures/fake-sync-adapter.mjs -- the SAME fake adapter fixture
// w-07's own CLI-level sync tests (test/workspace-sync.test.mjs) established,
// loaded here via its absolute filesystem path (loadAdapter resolves
// relative adapter paths against process.cwd(), not the test file's own
// directory -- see lib/adapters/base.mjs's resolveAdapterPath comment, hence
// the absolute path built from import.meta.url below).
//
// GET /workspaces/:id/projects/:owner/:repo/status is exercised against
// lib/provision.mjs's real probeState(), with a fake `run()` injected via
// buildServer's `opts.probeStateOpts` (spread straight into every
// probeState() call) -- the same injection mechanism
// test/provision.test.mjs's own probeState() tests use, just reached
// through buildServer() instead of calling probeState() directly.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildServer } from '../../server/index.mjs';
import { addProjectToWorkspace } from '../../lib/workspace.mjs';
import { branchesReply } from '../helpers/gh-branches.mjs';
import { countInPlace, PROJECT_CHECKLIST_KEYS } from '../../lib/project-checklist.mjs';

const FAKE_SYNC_ADAPTER_PATH = fileURLToPath(
  new URL('../fixtures/fake-sync-adapter.mjs', import.meta.url)
);

function makeWorkspacesFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-adapter-'));
  return path.join(dir, 'workspaces.yaml');
}

// A minimal fake `run(cmd, args)` for probeState(): answers just enough of
// the gh/multica shell-outs probeState() makes with no --pantheon-home set
// (gh repo view, gh api .../branches, gh api <repo> --jq {...}, multica repo
// list) for probeState() to complete without ever touching a real gh/git/
// multica binary. Mirrors test/provision.test.mjs's own fake `run()`
// fixtures.
function makeFakeRun({ repoExists = true } = {}) {
  return (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return repoExists
        ? { code: 0, stdout: '{"name":"newrepo"}', stderr: '' }
        : { code: 1, stdout: '', stderr: 'not found' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1]).includes('/branches')) {
      return branchesReply(args, ['main', 'dev']);
    }
    if (cmd === 'gh' && args[0] === 'api') {
      return {
        code: 0,
        stdout: JSON.stringify({
          allow_rebase_merge: false,
          allow_squash_merge: true,
          allow_merge_commit: false,
          delete_branch_on_merge: true
        }),
        stderr: ''
      };
    }
    if (cmd === 'multica') {
      return { code: 0, stdout: '[]', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `unexpected fake run() call: ${cmd} ${args.join(' ')}` };
  };
}

function buildTestApp(extraOpts = {}) {
  return buildServer({ workspacesFile: makeWorkspacesFile(), ...extraOpts });
}

async function createWorkspaceWithProjects(app, id, repoSlugs) {
  const created = await app.inject({
    method: 'POST',
    url: '/workspaces',
    payload: { id, name: id }
  });
  assert.equal(created.statusCode, 201);

  // No HTTP route adds a project to a workspace (out of this story's
  // scope) -- seed the same temp workspacesFile the running app already
  // points at directly via lib/workspace.mjs's own pure
  // addProjectToWorkspace(), exactly the read-modify-write shape
  // bin/vulcan.mjs's `workspace add-project` command and server/index.mjs's
  // own routes already use.
  const workspacesFile = app.vulcanTestWorkspacesFile;
  let text = fs.readFileSync(workspacesFile, 'utf8');
  for (const slug of repoSlugs) {
    text = addProjectToWorkspace(text, id, slug);
  }
  fs.writeFileSync(workspacesFile, text);
}

// buildTestApp() above discards the generated workspacesFile path once
// passed into buildServer() -- recover it here so
// createWorkspaceWithProjects() above can read/write the exact same file
// the running app uses, without re-deriving or guessing its path.
function buildTestAppWithFile(extraOpts = {}) {
  const workspacesFile = makeWorkspacesFile();
  const app = buildServer({ workspacesFile, ...extraOpts });
  app.vulcanTestWorkspacesFile = workspacesFile;
  return app;
}

// --- POST /workspaces/:id/sync -------------------------------------------

test('POST /workspaces/:id/sync: happy path -- all projects succeed, checklist updates, 200 with per-project results', async (t) => {
  const app = buildTestAppWithFile();
  t.after(() => app.close());

  await createWorkspaceWithProjects(app, 'acme', ['mdostal/repo-a', 'mdostal/repo-b']);

  const res = await app.inject({
    method: 'POST',
    url: '/workspaces/acme/sync',
    payload: { adapter: FAKE_SYNC_ADAPTER_PATH }
  });

  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.length, 2);
  assert.deepEqual(body.map((r) => r.repoSlug).sort(), ['mdostal/repo-a', 'mdostal/repo-b']);
  for (const r of body) {
    assert.equal(r.ok, true);
    assert.equal(r.result.projectId, `fake-${r.repoSlug}`);
  }

  const status = await app.inject({ method: 'GET', url: '/workspaces/acme/status' });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().has_adapters, 'done');
});

test('POST /workspaces/:id/sync: partial failure -- mixed results, still 200, checklist still updates on at least one success', async (t) => {
  const app = buildTestAppWithFile();
  t.after(() => app.close());
  t.after(() => delete process.env.FAKE_SYNC_ADAPTER_FAIL_SLUG);

  await createWorkspaceWithProjects(app, 'acme', ['mdostal/repo-a', 'mdostal/repo-b']);
  process.env.FAKE_SYNC_ADAPTER_FAIL_SLUG = 'mdostal/repo-b';

  const res = await app.inject({
    method: 'POST',
    url: '/workspaces/acme/sync',
    payload: { adapter: FAKE_SYNC_ADAPTER_PATH }
  });

  assert.equal(res.statusCode, 200);
  const body = res.json();
  const byRepo = Object.fromEntries(body.map((r) => [r.repoSlug, r]));
  assert.equal(byRepo['mdostal/repo-a'].ok, true);
  assert.equal(byRepo['mdostal/repo-b'].ok, false);
  assert.match(byRepo['mdostal/repo-b'].error, /simulated syncProject failure/);

  const status = await app.inject({ method: 'GET', url: '/workspaces/acme/status' });
  assert.equal(status.json().has_adapters, 'done');
});

test("POST /workspaces/:id/sync: unknown adapter name/path returns 400 with the loader's own message", async (t) => {
  const app = buildTestAppWithFile();
  t.after(() => app.close());

  await createWorkspaceWithProjects(app, 'acme', ['mdostal/repo-a']);

  const res = await app.inject({
    method: 'POST',
    url: '/workspaces/acme/sync',
    payload: { adapter: 'not-a-real-adapter' }
  });

  assert.equal(res.statusCode, 400);
  const body = res.json();
  assert.match(body.error, /not a built-in adapter/);
  assert.match(body.error, /not-a-real-adapter/);
});

test('POST /workspaces/:id/sync: unknown workspace id returns 404', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const res = await app.inject({
    method: 'POST',
    url: '/workspaces/does-not-exist/sync',
    payload: { adapter: FAKE_SYNC_ADAPTER_PATH }
  });

  assert.equal(res.statusCode, 404);
  const body = res.json();
  assert.match(body.error, /does-not-exist/);
});

// --- GET /workspaces/:id/projects/:owner/:repo/status ---------------------

test("GET /workspaces/:id/projects/:owner/:repo/status: happy path returns probeState()'s shape", async (t) => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-adapter-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-adapter-meta-'));
  t.after(() => {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  });

  const app = buildTestAppWithFile({
    probeStateOpts: { run: makeFakeRun(), codeRoot, metaRepo }
  });
  t.after(() => app.close());

  await createWorkspaceWithProjects(app, 'acme', ['mdostal/newrepo']);

  const res = await app.inject({
    method: 'GET',
    url: '/workspaces/acme/projects/mdostal/newrepo/status'
  });

  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.slug, 'mdostal/newrepo');
  assert.equal(body.repo, 'newrepo');
  assert.equal(body.repoExists, true);
  assert.equal(body.hasDevBranch, true);
  assert.equal(body.inMulticaRegistry, false);
});

test('GET /workspaces/:id/projects/:owner/:repo/status: repo not in the workspace projects list returns 404', async (t) => {
  const app = buildTestAppWithFile();
  t.after(() => app.close());

  await createWorkspaceWithProjects(app, 'acme', ['mdostal/repo-a']);

  const res = await app.inject({
    method: 'GET',
    url: '/workspaces/acme/projects/mdostal/some-other-repo/status'
  });

  assert.equal(res.statusCode, 404);
  const body = res.json();
  assert.match(body.error, /mdostal\/some-other-repo/);
});

test('GET /workspaces/:id/projects/:owner/:repo/status: unknown workspace id returns 404', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const res = await app.inject({
    method: 'GET',
    url: '/workspaces/does-not-exist/projects/mdostal/newrepo/status'
  });

  assert.equal(res.statusCode, 404);
  const body = res.json();
  assert.match(body.error, /does-not-exist/);
});

// --- GET /workspaces/:id/projects/summary (vs-22) -------------------------

test('GET /workspaces/:id/projects/summary: counts the points in place for every project, in order', async (t) => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-adapter-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-adapter-meta-'));
  t.after(() => {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  });

  const app = buildTestAppWithFile({
    probeStateOpts: { run: makeFakeRun(), codeRoot, metaRepo }
  });
  t.after(() => app.close());

  await createWorkspaceWithProjects(app, 'acme', ['mdostal/repo-a', 'mdostal/repo-b']);

  const single = await app.inject({ method: 'GET', url: '/workspaces/acme/projects/mdostal/repo-a/status' });
  const expected = countInPlace(single.json());

  const res = await app.inject({ method: 'GET', url: '/workspaces/acme/projects/summary' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.deepEqual(
    body.map((row) => row.slug),
    ['mdostal/repo-a', 'mdostal/repo-b']
  );
  assert.equal(body[0].total, 15);
  assert.equal(body[0].inPlace, expected.inPlace);
  // repoExists is true and the link conflict is false: at least those two count.
  assert.ok(body[0].inPlace >= 2);
  assert.ok(body[0].inPlace < 15);
});

test('GET /workspaces/:id/projects/summary: unknown workspace id returns 404', async (t) => {
  const app = buildTestApp();
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/workspaces/does-not-exist/projects/summary' });
  assert.equal(res.statusCode, 404);
  assert.match(res.json().error, /does-not-exist/);
});

test('countInPlace: false is the good answer for the link conflict, true for every other point', () => {
  const all = Object.fromEntries(PROJECT_CHECKLIST_KEYS.map((key) => [key, true]));
  assert.deepEqual(countInPlace({ ...all, hasPantheonLinkConflict: false }), { inPlace: 15, total: 15 });
  assert.deepEqual(countInPlace(all), { inPlace: 14, total: 15 });
  assert.deepEqual(countInPlace({}), { inPlace: 0, total: 15 });
});

// --- GET /config/source (vs-22) -------------------------------------------

test('GET /config/source: names the repo from the git remote and the full path of the file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-config-source-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hiveConfigPath = path.join(dir, 'hive.config.yaml');
  fs.writeFileSync(hiveConfigPath, 'metrics:\n  enabled: true\n');
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    return { code: 0, stdout: 'git@github.com:example/planner.git\n', stderr: '' };
  };

  // vs-20: under the home folder, shown_path starts with ~.
  const app = buildTestApp({ hiveConfigPath, run, home: dir });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/config/source' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    repo: 'example/planner',
    path: hiveConfigPath,
    shown_path: '~/hive.config.yaml',
    exists: true
  });
  assert.deepEqual(calls, [['git', '-C', dir, 'remote', 'get-url', 'origin']]);
});

test('GET /config/source: without a GitHub remote, the repo is the folder name, and a missing file is not a 404', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-config-source-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hiveConfigPath = path.join(dir, 'hive.config.yaml');
  const run = () => ({ code: 2, stdout: '', stderr: 'error: No such remote' });

  // Outside the home folder, shown_path is the full path.
  const app = buildTestApp({ hiveConfigPath, run, home: path.join(dir, 'elsewhere') });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/config/source' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { repo: path.basename(dir), path: hiveConfigPath, shown_path: hiveConfigPath, exists: false });
});
