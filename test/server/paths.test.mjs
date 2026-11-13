// PANT-1316: the server (and so the dashboard) must honor VULCAN_CODE_ROOT /
// VULCAN_META_REPO / VULCAN_WORKSPACES_FILE via resolvePaths(), exactly like
// the CLI does since PANT-1279, instead of the laptop-path constants. On
// dragon the code root is /pantheon/code, not ~/Documents/work/dostal/code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { buildServer, startServer } from '../../server/index.mjs';
import { META_REPO_NAME, VISION_SCAFFOLD_RELPATH } from '../../lib/provision.mjs';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-server-paths-'));
}

function writeProfile(codeRoot, repo, data) {
  const p = path.join(codeRoot, repo, VISION_SCAFFOLD_RELPATH);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, yaml.dump(data));
}

test('buildServer: VULCAN_CODE_ROOT moves the code root and the default meta repo / workspaces file', async (t) => {
  const root = tmpRoot();
  const app = buildServer({ env: { VULCAN_CODE_ROOT: root } });
  t.after(() => app.close());
  assert.deepEqual(app.vulcanPaths, {
    codeRoot: root,
    metaRepo: path.join(root, META_REPO_NAME),
    workspacesFile: path.join(root, META_REPO_NAME, 'workspaces.yaml')
  });
});

test('buildServer: /projects/:owner/:repo/profile reads checkouts under VULCAN_CODE_ROOT', async (t) => {
  const root = tmpRoot();
  writeProfile(root, 'fama', { goal: 'social' });
  const app = buildServer({ env: { VULCAN_CODE_ROOT: root } });
  t.after(() => app.close());
  const res = await app.inject({ method: 'GET', url: '/projects/mdostal/fama/profile' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { goal: 'social' });
});

test('buildServer: workspace routes read <VULCAN_META_REPO>/workspaces.yaml', async (t) => {
  const meta = tmpRoot();
  fs.writeFileSync(
    path.join(meta, 'workspaces.yaml'),
    yaml.dump({ workspaces: [{ id: 'fama-ws', name: 'Fama', projects: [] }] })
  );
  const app = buildServer({ env: { VULCAN_CODE_ROOT: tmpRoot(), VULCAN_META_REPO: meta } });
  t.after(() => app.close());
  assert.equal(app.vulcanPaths.metaRepo, meta);
  const res = await app.inject({ method: 'GET', url: '/workspaces' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    res.json().map((w) => w.id),
    ['fama-ws']
  );
});

test('buildServer: VULCAN_WORKSPACES_FILE overrides the workspaces file alone', async (t) => {
  const dir = tmpRoot();
  const file = path.join(dir, 'custom-workspaces.yaml');
  const app = buildServer({ env: { VULCAN_CODE_ROOT: dir, VULCAN_WORKSPACES_FILE: file } });
  t.after(() => app.close());
  assert.equal(app.vulcanPaths.workspacesFile, file);
  assert.equal(app.vulcanPaths.metaRepo, path.join(dir, META_REPO_NAME));
  const res = await app.inject({
    method: 'POST',
    url: '/workspaces',
    payload: { id: 'w1', name: 'W1' }
  });
  assert.equal(res.statusCode, 201);
  assert.match(fs.readFileSync(file, 'utf8'), /id: w1/);
});

test('buildServer: explicit opts still win over env vars (test seam)', async (t) => {
  const envRoot = tmpRoot();
  const optRoot = tmpRoot();
  const file = path.join(optRoot, 'ws.yaml');
  const app = buildServer({
    codeRoot: optRoot,
    workspacesFile: file,
    env: { VULCAN_CODE_ROOT: envRoot, VULCAN_WORKSPACES_FILE: path.join(envRoot, 'x.yaml') }
  });
  t.after(() => app.close());
  assert.equal(app.vulcanPaths.codeRoot, optRoot);
  assert.equal(app.vulcanPaths.workspacesFile, file);
});

test('startServer: binds 127.0.0.1 explicitly and logs the resolved paths', async (t) => {
  const root = tmpRoot();
  const lines = [];
  const app = await startServer({
    port: 0,
    env: { VULCAN_CODE_ROOT: root },
    log: (l) => lines.push(l)
  });
  t.after(() => app.close());
  const addr = app.server.address();
  assert.equal(addr.address, '127.0.0.1');
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`127\\.0\\.0\\.1:${addr.port}`));
  assert.ok(lines[0].includes(`code root: ${root}`), lines[0]);
  assert.ok(lines[0].includes(`meta repo: ${path.join(root, META_REPO_NAME)}`), lines[0]);
  assert.ok(
    lines[0].includes(`workspaces: ${path.join(root, META_REPO_NAME, 'workspaces.yaml')}`),
    lines[0]
  );
});

test('buildServer: project status probes the checkout and meta repo under the env paths', async (t) => {
  const root = tmpRoot();
  const meta = tmpRoot();
  const notFound = () => ({ code: 1, stdout: '', stderr: 'not found' });
  fs.writeFileSync(
    path.join(meta, 'workspaces.yaml'),
    yaml.dump({ workspaces: [{ id: 'ws', name: 'WS', projects: ['mdostal/fama'] }] })
  );
  const app = buildServer({
    env: { VULCAN_CODE_ROOT: root, VULCAN_META_REPO: meta },
    probeStateOpts: { run: notFound, runHttp: async () => ({ code: 1, stdout: '', stderr: '' }) }
  });
  t.after(() => app.close());
  const res = await app.inject({
    method: 'GET',
    url: '/workspaces/ws/projects/mdostal/fama/status'
  });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  assert.equal(body.local, path.join(root, 'fama'));
  assert.ok(body.metaFile.startsWith(meta + path.sep), body.metaFile);
});
