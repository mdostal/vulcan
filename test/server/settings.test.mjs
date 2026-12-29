// HTTP-level tests for the settings routes (vs-12, design §6.6) and the
// app-wide Host/Origin hook (S-21). app.inject() against a temp VULCAN_HOME
// with a real owner file; one test listens on an ephemeral port for S-20.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { buildServer, startServer, hostAllowed, SERVER_HOST } from '../../server/index.mjs';
import { ensureServerToken, readServerToken, shownPath } from '../../server/settings-routes.mjs';
import { validateSettings, LAYER_IDS } from '../../lib/settings.mjs';
import { runSettingsInit } from '../../lib/settings-walk.mjs';
import { CREDENTIAL_FIXTURES, leakOf } from '../fixtures/credentials.mjs';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function ownerDoc() {
  return {
    schema_version: 1,
    base: 'ours',
    layers: {
      tickets: { choice: 'multica', strictness: 'preferred', why: 'We track work on tickets.' },
      git: {
        choice: 'dev-then-main-merge',
        strictness: 'required',
        why: 'Dev first, main on release.',
        details: { default_pr_base: 'dev', branch_strategy: 'per-story' }
      },
      main_language: { choice: 'node', strictness: 'preferred', why: 'Node first.' },
      models_keys: { source: 'env', refs: ['OPENAI_REF'], strictness: 'preferred', why: 'Keys from env.' }
    }
  };
}

function sandbox({ owner = ownerDoc(), env: extraEnv = {}, token = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-settings-server-'));
  const home = path.join(root, 'home');
  const vh = path.join(home, '.vulcan');
  fs.mkdirSync(vh, { recursive: true });
  const ownerFile = path.join(vh, 'settings.yaml');
  if (owner) fs.writeFileSync(ownerFile, yaml.dump(owner), { mode: 0o600 });
  const env = { VULCAN_HOME: vh, VULCAN_CODE_ROOT: path.join(root, 'code'), ...extraEnv };
  const tok = token ? ensureServerToken({ env, home }).token : null;
  const app = buildServer({ env, home, workspacesFile: path.join(root, 'workspaces.yaml'), hiveConfigPath: path.join(root, 'hive.config.yaml') });
  const historyFile = path.join(vh, 'settings-history.jsonl');
  return {
    root,
    home,
    env,
    app,
    ownerFile,
    historyFile,
    token: tok,
    bytes: () => (fs.existsSync(ownerFile) ? fs.readFileSync(ownerFile) : null),
    history: () =>
      fs.existsSync(historyFile)
        ? fs.readFileSync(historyFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
        : [],
    historyText: () => (fs.existsSync(historyFile) ? fs.readFileSync(historyFile, 'utf8') : '')
  };
}

async function etagOf(sb) {
  const r = await sb.app.inject({ method: 'GET', url: '/settings' });
  return r.headers.etag;
}

async function patch(sb, layer, body, { headers = {}, ifMatch, auth = true, raw } = {}) {
  const h = { 'content-type': 'application/json', ...headers };
  if (auth) h.authorization = `Bearer ${sb.token}`;
  const tag = ifMatch === undefined ? await etagOf(sb) : ifMatch;
  if (tag !== null) h['if-match'] = tag;
  return sb.app.inject({ method: 'PATCH', url: `/settings/layers/${layer}`, headers: h, payload: raw ?? JSON.stringify(body) });
}

// ---------------------------------------------------------------------------
// GET
// ---------------------------------------------------------------------------

test('GET /settings: layers, options, counts, base, path, writable, ETag = sha256(file) (S-26)', async () => {
  const sb = sandbox();
  const r = await sb.app.inject({ method: 'GET', url: '/settings' });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(r.headers.etag, `"${sha256(fs.readFileSync(sb.ownerFile))}"`);
  assert.equal(body.path, sb.ownerFile);
  assert.equal(body.shown_path, '~/.vulcan/settings.yaml'); // vs-20: as the drawing shows it
  assert.equal(body.writable, true);
  assert.equal(body.base, 'ours');
  assert.deepEqual(body.layers.map((l) => l.layer), LAYER_IDS);
  assert.equal(body.layers.find((l) => l.layer === 'tickets').choice, 'multica');
  assert.deepEqual(body.options.map((o) => o.layer), LAYER_IDS);
  assert.ok(body.options.find((o) => o.layer === 'git').details.default_pr_base.values.includes('develop'));
  assert.equal(body.counts.layers, LAYER_IDS.length);
  assert.equal(body.counts.chosen + body.counts.open, LAYER_IDS.length);
});

test('GET /settings options carry the words for every layer, choice, source and detail (PANT-4053)', async () => {
  const sb = sandbox();
  const body = (await sb.app.inject({ method: 'GET', url: '/settings' })).json();
  for (const o of body.options) {
    assert.ok(o.about, `${o.layer} has an about line`);
    for (const id of o.choices ?? o.sources) assert.ok(o.labels[id]?.label, `${o.layer}.${id} has a label`);
  }
  const gate = body.options.find((o) => o.layer === 'merge_gate');
  assert.deepEqual(gate.labels['verify-plus-pantheon-gate'], { label: 'scripts/verify, then the Pantheon gate' });
  const iface = body.options.find((o) => o.layer === 'interface');
  assert.equal(iface.labels['product-standard'].about, 'A full interface, runs alone, ends as a download.');
  const keys = body.options.find((o) => o.layer === 'models_keys');
  assert.equal(keys.labels.env.label, 'Keys from the environment');
  const style = body.options.find((o) => o.layer === 'way_of_working').details.pr_style;
  assert.equal(style.label, 'Pull requests');
  assert.equal(style.labels['single-commit'].label, 'One commit each');
});

test('GET /settings with no owner file: shipped ours, not writable, no ETag', async () => {
  const sb = sandbox({ owner: null });
  const r = await sb.app.inject({ method: 'GET', url: '/settings' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().writable, false);
  assert.equal(r.json().exists, false);
  assert.equal(r.headers.etag, undefined);
});

test('GET /settings/layers/:layer returns the row and the ETag', async () => {
  const sb = sandbox();
  const r = await sb.app.inject({ method: 'GET', url: '/settings/layers/git' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().strictness, 'required');
  assert.equal(r.headers.etag, `"${sha256(fs.readFileSync(sb.ownerFile))}"`);
});

test('a :layer outside the schema is 404 on GET and PATCH, prototype names included (S-24)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  for (const layer of ['nope', '__proto__', 'constructor', 'toString', '..%2Fsettings']) {
    const g = await sb.app.inject({ method: 'GET', url: `/settings/layers/${layer}` });
    assert.equal(g.statusCode, 404, `GET ${layer}`);
    const p = await patch(sb, layer, { why: 'x' });
    assert.equal(p.statusCode, 404, `PATCH ${layer}`);
  }
  assert.deepEqual(sb.bytes(), before);
  assert.equal(sb.history().length, 0);
});

test('no query or body field selects the file (S-24)', async () => {
  const sb = sandbox();
  const other = path.join(sb.root, 'other.yaml');
  const r = await sb.app.inject({ method: 'GET', url: `/settings?path=${encodeURIComponent(other)}&file=${encodeURIComponent(other)}` });
  assert.equal(r.json().path, sb.ownerFile);
  const p = await patch(sb, 'tickets', { path: other });
  assert.equal(p.statusCode, 422);
  assert.equal(p.json().errors[0].rule, 'unknown-key');
  assert.equal(fs.existsSync(other), false);
});

test('GET /settings/differences returns the vs-08 report and per-layer counts', async () => {
  const sb = sandbox();
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    return { status: 1, stdout: '', stderr: 'offline in tests' };
  };
  const app = buildServer({ env: sb.env, home: sb.home, workspacesFile: path.join(sb.root, 'w2.yaml'), run, differenceEntries: [{ slug: 'acme/app' }] });
  const r = await app.inject({ method: 'GET', url: '/settings/differences' });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.repos.length, 1);
  assert.equal(body.repos[0].slug, 'acme/app');
  assert.ok(body.repos[0].error);
  assert.equal(body.ok, false);
  assert.deepEqual(Object.keys(body.counts), LAYER_IDS);
  assert.deepEqual(Object.keys(body.choice_counts), LAYER_IDS);
  assert.deepEqual(body.choice_counts.tickets, {}, 'an unreadable repo counts toward no choice');
  assert.ok(calls.length > 0, 'the injected runner was used');
});

test('POST /settings/differences/check runs a check in the background with progress, no token (PANT-4057)', async () => {
  const sb = sandbox();
  const run = () => ({ status: 1, stdout: '', stderr: 'offline in tests' });
  const entries = [{ slug: 'acme/app' }, { slug: 'acme/site' }];
  const app = buildServer({ env: sb.env, home: sb.home, workspacesFile: path.join(sb.root, 'w2.yaml'), run, differenceEntries: entries });

  const never = await app.inject({ method: 'GET', url: '/settings/differences/last' });
  assert.deepEqual(never.json(), { checked_at: null, report: null });
  assert.equal((await app.inject({ method: 'GET', url: '/settings/differences/check' })).json().running, false);

  const started = await app.inject({ method: 'POST', url: '/settings/differences/check' });
  assert.equal(started.statusCode, 202);
  assert.deepEqual(started.json(), { running: true, total: 2, done: 0, current: 'acme/app', checked_at: null, error: null });
  // A second start while one runs joins it.
  assert.equal((await app.inject({ method: 'POST', url: '/settings/differences/check' })).json().total, 2);

  let state;
  for (let i = 0; i < 50; i++) {
    state = (await app.inject({ method: 'GET', url: '/settings/differences/check' })).json();
    if (!state.running) break;
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(state.running, false);
  assert.ok(state.checked_at);
  const last = (await app.inject({ method: 'GET', url: '/settings/differences/last' })).json();
  assert.equal(last.checked_at, state.checked_at);
  assert.deepEqual(last.report.repos.map((r) => r.slug), ['acme/app', 'acme/site']);
  assert.equal(last.report.ok, false);
  assert.deepEqual(Object.keys(last.report.counts), LAYER_IDS);
  assert.equal(last.report.totals.checked, 2);
  assert.ok(last.report.choice_counts);
});

test('GET /settings/differences is remembered as the last check (PANT-4057)', async () => {
  const sb = sandbox();
  const run = () => ({ status: 1, stdout: '', stderr: 'offline in tests' });
  const app = buildServer({ env: sb.env, home: sb.home, workspacesFile: path.join(sb.root, 'w2.yaml'), run, differenceEntries: [{ slug: 'acme/app' }] });
  await app.inject({ method: 'GET', url: '/settings/differences' });
  const last = (await app.inject({ method: 'GET', url: '/settings/differences/last' })).json();
  assert.ok(last.checked_at);
  assert.equal(last.report.repos[0].slug, 'acme/app');
});

test('GET /settings/differences lists a repo-owned rule file and the header totals (PANT-4055)', async () => {
  const sb = sandbox();
  const SHA = 'c'.repeat(40);
  const run = (cmd, args) => {
    const rest = String(args[1] || '').replace(/^repos\/acme\/archive\//, '');
    if (rest === 'branches/dev') return { code: 0, stdout: 'dev\n', stderr: '' };
    if (rest.startsWith('branches/')) return { code: 1, stdout: '', stderr: 'HTTP 404' };
    if (rest === 'commits/dev') return { code: 0, stdout: SHA, stderr: '' };
    if (rest.startsWith('contents/.vulcan/')) return { code: 1, stdout: '', stderr: 'HTTP 404' };
    if (rest.startsWith('contents/')) return { code: 0, stdout: Buffer.from('# Our own rules\n').toString('base64'), stderr: '' };
    return { code: 1, stdout: '', stderr: 'HTTP 404' };
  };
  const app = buildServer({ env: sb.env, home: sb.home, workspacesFile: path.join(sb.root, 'w3.yaml'), run, differenceEntries: [{ slug: 'acme/archive' }] });
  const body = (await app.inject({ method: 'GET', url: '/settings/differences' })).json();
  assert.equal(body.ok, true, 'a repo-owned rule file never blocks');
  assert.equal(body.repos[0].rule_file.state, 'repo_owned');
  assert.match(body.repos[0].rule_file.path, /\.md$/);
  assert.deepEqual(body.totals, { checked: 1, follow: 0, differ: 1, block: 0, unread: 0 });
});

test('GET /settings/differences counts, per layer, the repos that use each choice (PANT-4056)', async () => {
  const sb = sandbox();
  const sha = 'b'.repeat(40);
  const override = 'schema_version: 1\noverrides:\n  - layer: tickets\n    choice: "github-issues"\n    reason: "issues live on GitHub"\n';
  const run = (_cmd, args) => {
    const m = String(args[1]).match(/^repos\/([^/]+\/[^/]+)\/(.*)$/);
    if (!m) return { code: 1, stdout: '', stderr: 'HTTP 404' };
    const [, slug, rest] = m;
    if (slug === 'acme/gone') return { code: 1, stdout: '', stderr: 'HTTP 404' };
    if (rest === 'branches/dev') return { code: 0, stdout: 'dev\n', stderr: '' };
    if (rest.startsWith('branches/')) return { code: 1, stdout: '', stderr: 'HTTP 404' };
    if (rest === 'commits/dev') return { code: 0, stdout: sha, stderr: '' };
    if (slug === 'acme/issues') return { code: 0, stdout: Buffer.from(override).toString('base64'), stderr: '' };
    return { code: 1, stdout: '', stderr: 'HTTP 404' };
  };
  const app = buildServer({
    env: sb.env,
    home: sb.home,
    workspacesFile: path.join(sb.root, 'w3.yaml'),
    run,
    differenceEntries: [{ slug: 'acme/plain' }, { slug: 'acme/other' }, { slug: 'acme/issues' }, { slug: 'acme/gone' }]
  });
  const r = await app.inject({ method: 'GET', url: '/settings/differences' });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  const owner = (await sb.app.inject({ method: 'GET', url: '/settings' })).json();
  const ownerTickets = owner.layers.find((l) => l.layer === 'tickets');
  // Two repos without an override use the owner's choice; one declares its own;
  // the repo without a working branch is left out.
  assert.equal(body.repos.find((x) => x.slug === 'acme/issues').choices.tickets, 'github-issues');
  assert.deepEqual(body.choice_counts.tickets, { [ownerTickets.choice]: 2, 'github-issues': 1 });
  assert.equal(body.choice_counts.git[owner.layers.find((l) => l.layer === 'git').choice], 3);
});

// ---------------------------------------------------------------------------
// Host / Origin / CORS (S-20, S-21, S-9)
// ---------------------------------------------------------------------------

test('Host evil.example is 400 on every route (S-21)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  const host = { host: 'evil.example' };
  for (const [method, url] of [
    ['GET', '/settings'],
    ['GET', '/settings/layers/git'],
    ['GET', '/settings/differences'],
    ['GET', '/workspaces'],
    ['GET', '/config'],
    ['PATCH', '/config'],
    ['POST', '/workspaces']
  ]) {
    const r = await sb.app.inject({ method, url, headers: host, payload: method === 'GET' ? undefined : {} });
    assert.equal(r.statusCode, 400, `${method} ${url}`);
  }
  const p = await patch(sb, 'tickets', { choice: 'linear' }, { headers: host, ifMatch: '"x"' });
  assert.equal(p.statusCode, 400);
  assert.deepEqual(sb.bytes(), before);
});

test('hostAllowed: names and ports', () => {
  assert.equal(hostAllowed('127.0.0.1:4200', 4200), true);
  assert.equal(hostAllowed('localhost:4200', 4200), true);
  assert.equal(hostAllowed('localhost:4201', 4200), false);
  assert.equal(hostAllowed('127.0.0.1', 4200), false);
  assert.equal(hostAllowed('evil.example:4200', 4200), false);
  assert.equal(hostAllowed('127.0.0.1.evil.example:4200', 4200), false);
  assert.equal(hostAllowed('localhost:80', undefined), true);
  assert.equal(hostAllowed(undefined, undefined), false);
});

test('a foreign Origin on PATCH is 403; an allowed or missing Origin passes (S-21)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  for (const origin of ['https://evil.example', 'null', 'http://127.0.0.1:5174', 'http://localhost.evil.example:5173']) {
    const r = await patch(sb, 'tickets', { choice: 'linear' }, { headers: { origin } });
    assert.equal(r.statusCode, 403, origin);
  }
  const c = await sb.app.inject({ method: 'PATCH', url: '/config', headers: { origin: 'https://evil.example' }, payload: {} });
  assert.equal(c.statusCode, 403, 'the hook covers /config too');
  assert.deepEqual(sb.bytes(), before);

  const ok = await patch(sb, 'tickets', { choice: 'linear' }, { headers: { origin: 'http://127.0.0.1:5173' } });
  assert.equal(ok.statusCode, 200);
  const noOrigin = await patch(sb, 'tickets', { choice: 'jira' });
  assert.equal(noOrigin.statusCode, 200);
  const get = await sb.app.inject({ method: 'GET', url: '/settings', headers: { origin: 'https://evil.example' } });
  assert.equal(get.statusCode, 200, 'reads are not state-changing');
});

test('no CORS headers: no *, no reflected Origin, no credentials (S-9)', async () => {
  const sb = sandbox();
  for (const [method, url] of [
    ['GET', '/settings'],
    ['OPTIONS', '/settings/layers/git'],
    ['GET', '/workspaces']
  ]) {
    for (const origin of ['https://evil.example', 'http://127.0.0.1:5173']) {
      const r = await sb.app.inject({ method, url, headers: { origin, 'access-control-request-method': 'PATCH' } });
      const cors = Object.keys(r.headers).filter((h) => h.startsWith('access-control-'));
      assert.deepEqual(cors, [], `${method} ${url} from ${origin}`);
    }
  }
});

test('the server binds 127.0.0.1 only, whatever the env, and settings routes are served there (S-20)', async () => {
  const sb = sandbox({ env: { HOST: '0.0.0.0', VULCAN_HOST: '0.0.0.0' }, token: false });
  const app = await startServer({ port: 0, env: sb.env, home: sb.home, workspacesFile: path.join(sb.root, 'w3.yaml'), log: () => {} });
  try {
    const addr = app.server.address();
    assert.equal(SERVER_HOST, '127.0.0.1');
    assert.equal(addr.address, '127.0.0.1');
    const res = await fetch(`http://127.0.0.1:${addr.port}/settings`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).path, sb.ownerFile);
    // Once listening, the Host port is checked too.
    const wrongPort = await app.inject({ method: 'GET', url: '/settings', headers: { host: `127.0.0.1:${addr.port + 1}` } });
    assert.equal(wrongPort.statusCode, 400);
    // startServer wrote a fresh token, mode 0600 (S-22).
    const tokenFile = path.join(sb.env.VULCAN_HOME, 'server-token');
    assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
    assert.match(readServerToken({ env: sb.env, home: sb.home }), /^[0-9a-f]{64}$/);
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------
// PATCH guards
// ---------------------------------------------------------------------------

test('PATCH without the bearer token, with a wrong one, or with a 0644 token file is 401 (S-22)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  const none = await patch(sb, 'tickets', { choice: 'linear' }, { auth: false });
  assert.equal(none.statusCode, 401);
  const wrong = await patch(sb, 'tickets', { choice: 'linear' }, { auth: false, headers: { authorization: 'Bearer nope' } });
  assert.equal(wrong.statusCode, 401);
  fs.chmodSync(path.join(sb.env.VULCAN_HOME, 'server-token'), 0o644);
  const loose = await patch(sb, 'tickets', { choice: 'linear' });
  assert.equal(loose.statusCode, 401);
  fs.rmSync(path.join(sb.env.VULCAN_HOME, 'server-token'));
  const missing = await patch(sb, 'tickets', { choice: 'linear' });
  assert.equal(missing.statusCode, 401);
  assert.deepEqual(sb.bytes(), before);
});

test('PATCH as text/plain is 415 (S-23)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  const r = await patch(sb, 'tickets', null, { headers: { 'content-type': 'text/plain' }, raw: '{"choice":"linear"}' });
  assert.equal(r.statusCode, 415);
  assert.deepEqual(sb.bytes(), before);
});

test('PATCH with a body over 64 KiB is 413 (S-23)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  const r = await patch(sb, 'tickets', { why: 'a'.repeat(70 * 1024) });
  assert.equal(r.statusCode, 413);
  assert.deepEqual(sb.bytes(), before);
});

test('PATCH with malformed JSON is 400 and never echoes the body', async () => {
  const sb = sandbox();
  const leak = CREDENTIAL_FIXTURES[0].value;
  const r = await patch(sb, 'tickets', null, { raw: `{"why": "${leak}"` });
  assert.equal(r.statusCode, 400);
  assert.ok(!r.body.includes(leak));
});

test('PATCH with an unknown key at any depth is 422 (S-23)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  for (const [layer, body, p] of [
    ['tickets', { colour: 'blue' }, 'layers.tickets.colour'],
    ['git', { details: { nope: 'x' } }, 'layers.git.details.nope'],
    ['models_keys', { choice: 'env' }, 'layers.models_keys.choice'],
    ['tickets', { details: { gate_mode: 'off', extra: { deeper: 1 } } }, 'layers.tickets.details.extra']
  ]) {
    const r = await patch(sb, layer, body);
    assert.equal(r.statusCode, 422, JSON.stringify(body));
    assert.ok(r.json().errors.some((e) => e.path === p), `${p} in ${r.body}`);
  }
  assert.deepEqual(sb.bytes(), before);
});

test('PATCH with __proto__, constructor or prototype keys is 422 (S-23)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  for (const raw of [
    '{"__proto__": {"strictness": "off"}}',
    '{"details": {"__proto__": {"gate_mode": "off"}}}',
    '{"constructor": {"prototype": {"x": 1}}}'
  ]) {
    const r = await patch(sb, 'tickets', null, { raw });
    assert.equal(r.statusCode, 422, raw);
    assert.equal(r.json().errors[0].rule, 'prototype-key');
  }
  assert.deepEqual(sb.bytes(), before);
  assert.equal({}.strictness, undefined);
});

test('PATCH with schema_version, base or accepted_deviations is 422 not-writable (S-23)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  for (const body of [{ schema_version: 2 }, { base: 'plain' }, { accepted_deviations: [] }, { base: 'plain', why: 'x' }]) {
    const r = await patch(sb, 'tickets', body);
    assert.equal(r.statusCode, 422, JSON.stringify(body));
    assert.ok(r.json().errors.some((e) => e.rule === 'not-writable'), r.body);
  }
  assert.deepEqual(sb.bytes(), before);
});

test('PATCH without If-Match is 428; with a stale one 412; the file is unchanged (S-26)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  const missing = await patch(sb, 'tickets', { choice: 'linear' }, { ifMatch: null });
  assert.equal(missing.statusCode, 428);
  const stale = await patch(sb, 'tickets', { choice: 'linear' }, { ifMatch: `"${sha256('older')}"` });
  assert.equal(stale.statusCode, 412);
  assert.deepEqual(sb.bytes(), before);

  // A tag read before another writer changed the file is stale too.
  const tag = await etagOf(sb);
  assert.equal((await patch(sb, 'tickets', { choice: 'jira' })).statusCode, 200);
  const late = await patch(sb, 'tickets', { choice: 'linear' }, { ifMatch: tag });
  assert.equal(late.statusCode, 412);
  assert.match(fs.readFileSync(sb.ownerFile, 'utf8'), /jira/);
});

test('PATCH with no owner file, or in the container, is 409 and writes nothing', async () => {
  const none = sandbox({ owner: null });
  const r = await patch(none, 'tickets', { choice: 'linear' }, { ifMatch: '"x"' });
  assert.equal(r.statusCode, 409);
  assert.equal(fs.existsSync(none.ownerFile), false);

  const box = sandbox({ env: { VULCAN_CONTAINER: '1' } });
  const before = box.bytes();
  const c = await patch(box, 'tickets', { choice: 'linear' });
  assert.equal(c.statusCode, 409);
  assert.equal(c.json().errors[0].rule, 'read-only');
  assert.deepEqual(box.bytes(), before);
});

// ---------------------------------------------------------------------------
// Secrets (S-11, S-13, S-14)
// ---------------------------------------------------------------------------

function fixtureBody(row) {
  if (row.where === 'why') return ['tickets', { why: row.value }];
  if (row.where === 'choice') return ['main_language', { choice: row.value }];
  if (row.where === 'ref') return ['models_keys', { refs: [row.value] }];
  return ['git', { details: { [row.value]: row.leak } }];
}

for (const row of CREDENTIAL_FIXTURES) {
  test(`PATCH refuses ${row.name}: 422, path and rule only, nothing written (S-11, S-13, S-14)`, async () => {
    const sb = sandbox();
    const before = sb.bytes();
    const [layer, body] = fixtureBody(row);
    const r = await patch(sb, layer, body);
    assert.equal(r.statusCode, 422);
    const errors = r.json().errors;
    assert.ok(errors.some((e) => e.rule === row.rule), r.body);
    for (const e of errors) assert.deepEqual(Object.keys(e).sort(), ['message', 'path', 'rule']);
    assert.match(errors[0].path, /^layers\.[a-z_]+/);
    const leak = leakOf(row);
    assert.ok(!r.body.includes(leak), 'the 422 body echoes the value');
    assert.deepEqual(sb.bytes(), before);
    const lines = sb.history();
    assert.equal(lines.length, 1);
    assert.deepEqual(Object.keys(lines[0]).sort(), ['actor', 'path', 'rule', 'ts']);
    assert.equal(lines[0].actor, 'server');
    assert.equal(lines[0].rule, row.rule);
    assert.ok(!sb.historyText().includes(leak), 'history echoes the value');
  });
}

test('a credential-shaped KEY is refused at its parent path, never echoed', async () => {
  const sb = sandbox();
  const key = CREDENTIAL_FIXTURES[0].value;
  const r = await patch(sb, 'git', { details: { [key]: 'x' } });
  assert.equal(r.statusCode, 422);
  assert.equal(r.json().errors[0].rule, 'credential:github-token');
  assert.equal(r.json().errors[0].path, 'layers.git.details');
  assert.ok(!r.body.includes(key));
  assert.ok(!sb.historyText().includes(key));
});

test('a secret-like key with other capitals or a dot is refused like the plain spelling (vesta#23)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  for (const key of ['github.tOKEN', 'GitHub_Token', 'api.key', 'Private.Key', 'pass-word'.replace('-', '')]) {
    const r = await patch(sb, 'git', { details: { [key]: 'x' } });
    assert.equal(r.statusCode, 422, key);
    assert.equal(r.json().errors[0].rule, 'secret-key-name', key);
  }
  assert.deepEqual(sb.bytes(), before);
  // The same rule in the shared validator, so the loader and CLI agree.
  for (const key of ['github.tOKEN', 'api.key', 'private.key', 'API-KEY']) {
    const res = validateSettings({ layers: { git: { details: { [key]: 'x' } } } }, { kind: 'patch' });
    assert.equal(res.errors[0].rule, 'secret-key-name', key);
  }
});

// ---------------------------------------------------------------------------
// Accepted writes, weakening, history (S-25, S-41)
// ---------------------------------------------------------------------------

test('an accepted PATCH writes 0600, returns the new ETag and appends one server history line (S-41)', async () => {
  const sb = sandbox();
  const shaBefore = sha256(fs.readFileSync(sb.ownerFile));
  const r = await patch(sb, 'tickets', { choice: 'linear', why: 'Moving to Linear.' });
  assert.equal(r.statusCode, 200);
  const text = fs.readFileSync(sb.ownerFile, 'utf8');
  assert.equal(r.headers.etag, `"${sha256(text)}"`);
  assert.equal(yaml.load(text).layers.tickets.choice, 'linear');
  assert.equal(yaml.load(text).layers.git.choice, 'dev-then-main-merge', 'other layers untouched');
  assert.equal(fs.statSync(sb.ownerFile).mode & 0o777, 0o600);
  assert.equal(r.json().row.choice, 'linear');
  const lines = sb.history();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].actor, 'server');
  assert.equal(lines[0].layer, 'tickets');
  // Inherited multica details (gate_mode) drop with the choice, as in the CLI.
  assert.match(lines[0].field, /^choice,why\b/);
  assert.equal(lines[0].after.choice, 'linear');
  assert.equal(lines[0].after.why, 'Moving to Linear.');
  assert.equal(lines[0].weakened_required, false);
  assert.equal(lines[0].file_sha_before, shaBefore);
  assert.equal(lines[0].file_sha_after, sha256(text));
});

test('details merge onto the layer instead of replacing it', async () => {
  const sb = sandbox();
  const r = await patch(sb, 'git', { details: { default_pr_base: 'develop' } });
  assert.equal(r.statusCode, 200);
  const git = yaml.load(fs.readFileSync(sb.ownerFile, 'utf8')).layers.git;
  assert.deepEqual(git.details, { default_pr_base: 'develop', branch_strategy: 'per-story' });
  assert.equal(sb.history()[0].field, 'details.default_pr_base');
});

test('a PATCH that changes nothing writes nothing and logs nothing', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  const r = await patch(sb, 'tickets', { choice: 'multica' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().changed, false);
  assert.deepEqual(sb.bytes(), before);
  assert.equal(sb.history().length, 0);
});

test('lowering a required layer needs confirm_weaken = the layer name (S-25)', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  for (const body of [
    { strictness: 'preferred' },
    { choice: 'trunk' },
    { strictness: 'off', confirm_weaken: 'tickets' },
    { not_chosen: true }
  ]) {
    const r = await patch(sb, 'git', body);
    assert.equal(r.statusCode, 422, JSON.stringify(body));
  }
  assert.deepEqual(sb.bytes(), before);
  const refused = sb.history();
  assert.equal(refused.length, 4);
  for (const line of refused) assert.deepEqual(Object.keys(line).sort(), ['actor', 'path', 'rule', 'ts']);

  const ok = await patch(sb, 'git', { strictness: 'preferred', confirm_weaken: 'git' });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().weakened_required, true);
  const doc = yaml.load(fs.readFileSync(sb.ownerFile, 'utf8'));
  assert.equal(doc.layers.git.strictness, 'preferred');
  assert.equal('confirm_weaken' in doc.layers.git, false);
  const last = sb.history().at(-1);
  assert.equal(last.actor, 'server');
  assert.equal(last.weakened_required, true);
  assert.equal(last.field, 'strictness');
});

test('not_chosen: true clears a layer that is not required', async () => {
  const sb = sandbox();
  const r = await patch(sb, 'tickets', { not_chosen: true });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(yaml.load(fs.readFileSync(sb.ownerFile, 'utf8')).layers.tickets, { not_chosen: true });
  assert.equal(r.json().row.open, true);
});

test('a rejected PATCH appends exactly one line with no value (S-41)', async () => {
  const sb = sandbox();
  const r = await patch(sb, 'tickets', { strictness: 'sometimes' });
  assert.equal(r.statusCode, 422);
  const lines = sb.history();
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0], { ts: lines[0].ts, actor: 'server', path: 'layers.tickets.strictness', rule: 'bad-strictness' });
  assert.ok(!sb.historyText().includes('sometimes'));
});

// ---------------------------------------------------------------------------
// vs-14: GET /settings/sets and POST /settings/init (the web first-run walk)
// ---------------------------------------------------------------------------

async function setsOf(sb) {
  const r = await sb.app.inject({ method: 'GET', url: '/settings/sets' });
  assert.equal(r.statusCode, 200);
  return r.json().sets;
}

async function answersFor(sb, name) {
  const set = (await setsOf(sb)).find((s) => s.name === name);
  return Object.fromEntries(set.steps.map((s) => [s.layer, s.record]));
}

function init(sb, body, { auth = true, headers = {}, raw } = {}) {
  const h = { 'content-type': 'application/json', ...headers };
  if (auth) h.authorization = `Bearer ${sb.token}`;
  return sb.app.inject({ method: 'POST', url: '/settings/init', headers: h, payload: raw ?? JSON.stringify(body) });
}

test('GET /settings/sets: both sets, description from the set file, counts, steps in LAYERS order', async () => {
  const sb = sandbox({ owner: null });
  const sets = await setsOf(sb);
  assert.deepEqual(sets.map((s) => s.name), ['ours', 'plain']);
  for (const set of sets) {
    assert.deepEqual(set.steps.map((s) => s.layer), LAYER_IDS);
    assert.equal(set.counts.chosen + set.counts.open, LAYER_IDS.length);
    assert.equal(set.counts.open, set.steps.filter((s) => s.open).length);
    assert.ok(set.description.length > 10, 'card text comes from the set file');
    for (const step of set.steps) if (step.open) assert.deepEqual(step.record, { not_chosen: true });
  }
  const plain = sets.find((s) => s.name === 'plain');
  assert.match(plain.description, /neutral starting point/);
  assert.equal(plain.steps.find((s) => s.layer === 'tickets').open, true, 'plain leaves tickets not chosen');
  assert.equal(plain.steps.find((s) => s.layer === 'way_of_working').record.choice, 'hive');
});

test('POST /settings/init writes the owner file once, 0600, with base, and one server history line (S-16, S-41)', async () => {
  const sb = sandbox({ owner: null });
  const layers = await answersFor(sb, 'plain');
  layers.way_of_working = { not_chosen: true };
  const r = await init(sb, { set: 'plain', layers });
  assert.equal(r.statusCode, 201, r.body);
  const doc = yaml.load(fs.readFileSync(sb.ownerFile, 'utf8'));
  assert.equal(doc.base, 'plain');
  assert.deepEqual(doc.layers.way_of_working, { not_chosen: true }, 'a skip saves {not_chosen: true}');
  assert.deepEqual(doc.layers.tickets, { not_chosen: true });
  assert.equal(fs.statSync(sb.ownerFile).mode & 0o777, 0o600);
  assert.equal(r.headers.etag, `"${sha256(fs.readFileSync(sb.ownerFile))}"`);
  const lines = sb.history();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].actor, 'server');
  assert.equal(lines[0].field, 'init');
  assert.equal(lines[0].base, 'plain');
  assert.ok(lines[0].not_chosen.includes('way_of_working'));
  const get = (await sb.app.inject({ method: 'GET', url: '/settings' })).json();
  assert.equal(get.exists, true);
  assert.equal(get.writable, true);
});

test('POST /settings/init writes the same file as `vulcan settings init` (the same lib function, S-11)', async () => {
  const web = sandbox({ owner: null });
  const r = await init(web, { set: 'plain', layers: await answersFor(web, 'plain') });
  assert.equal(r.statusCode, 201, r.body);
  const cli = sandbox({ owner: null });
  const res = await runSettingsInit({ set: 'plain', yes: true, env: cli.env, home: cli.home });
  assert.equal(res.status, 0, res.err.join('\n'));
  assert.deepEqual(web.bytes(), cli.bytes());
  const src = fs.readFileSync(new URL('../../server/settings-routes.mjs', import.meta.url), 'utf8');
  assert.match(src, /import \{[^}]*runSettingsInit[^}]*\} from '\.\.\/lib\/settings-walk\.mjs'/);
});

test('POST /settings/init refuses when an owner file exists: 409, the file is unchanged, nothing logged', async () => {
  const sb = sandbox();
  const before = sb.bytes();
  const r = await init(sb, { set: 'plain', layers: await answersFor(sb, 'plain') });
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().errors[0].rule, 'owner-file-exists');
  assert.deepEqual(sb.bytes(), before);
  assert.equal(sb.history().length, 0);
});

test('POST /settings/init without the bearer token, with a wrong one, or as text/plain is refused before the body (S-22, S-23)', async () => {
  const sb = sandbox({ owner: null });
  const layers = await answersFor(sb, 'ours');
  assert.equal((await init(sb, { set: 'ours', layers }, { auth: false })).statusCode, 401);
  assert.equal((await init(sb, { set: 'ours', layers }, { auth: false, headers: { authorization: 'Bearer nope' } })).statusCode, 401);
  const text = await sb.app.inject({
    method: 'POST',
    url: '/settings/init',
    headers: { authorization: `Bearer ${sb.token}`, 'content-type': 'text/plain' },
    payload: JSON.stringify({ set: 'ours', layers })
  });
  assert.equal(text.statusCode, 415);
  assert.equal(fs.existsSync(sb.ownerFile), false);
});

test('POST /settings/init from a foreign Origin is 403; in the container it is 409 read-only (S-21, S-33)', async () => {
  const sb = sandbox({ owner: null });
  const layers = await answersFor(sb, 'ours');
  const r = await init(sb, { set: 'ours', layers }, { headers: { origin: 'https://evil.example' } });
  assert.equal(r.statusCode, 403);
  const box = sandbox({ owner: null, env: { VULCAN_CONTAINER: '1' } });
  const c = await init(box, { set: 'ours', layers });
  assert.equal(c.statusCode, 409);
  assert.equal(c.json().errors[0].rule, 'read-only');
  assert.equal(fs.existsSync(sb.ownerFile) || fs.existsSync(box.ownerFile), false);
});

test('POST /settings/init runs the one validator: bad records, unknown layers, prototype keys, secrets and missing layers are 422 with one line', async () => {
  const sb = sandbox({ owner: null });
  const good = await answersFor(sb, 'ours');
  const leak = CREDENTIAL_FIXTURES.find((f) => f.where === 'why');
  const cases = [
    [{ set: 'ours', layers: { ...good, tickets: { choice: 'multica', strictness: 'sometimes', why: 'x' } } }, 'bad-strictness'],
    [{ set: 'ours', layers: { ...good, nope: { not_chosen: true } } }, null],
    [{ set: 'ours', layers: { ...good, tickets: { choice: 'multica', strictness: 'preferred', why: leak.value } } }, null],
    [{ set: 'ours', layers: Object.fromEntries(Object.entries(good).filter(([k]) => k !== 'tickets')) }, 'missing-layer'],
    [{ set: 'mine', layers: good }, 'bad-base'],
    [{ set: 'ours', layers: good, force: true }, 'unknown-key'],
    [{ set: 'ours', layers: [] }, 'not-an-object']
  ];
  for (const [body, rule] of cases) {
    const r = await init(sb, body);
    assert.equal(r.statusCode, 422, JSON.stringify(r.json()));
    if (rule) assert.equal(r.json().errors[0].rule, rule);
    if (body.layers?.tickets?.why === leak.value) assert.ok(!r.body.includes(leak.value), 'a secret is never echoed');
  }
  const proto = await init(sb, null, { raw: `{"set":"ours","layers":{"__proto__":{"not_chosen":true}}}` });
  assert.equal(proto.statusCode, 422);
  assert.equal(fs.existsSync(sb.ownerFile), false, 'nothing written on any refusal');
  assert.ok(sb.history().every((l) => l.actor === 'server' && l.rule && !('after' in l)));
  assert.ok(!sb.historyText().includes(leak.value));
});

test('shownPath: ~ for the home folder and below it, anything else unchanged (vs-20)', () => {
  assert.equal(shownPath('/home/me/.vulcan/settings.yaml', '/home/me'), '~/.vulcan/settings.yaml');
  assert.equal(shownPath('/home/me/.vulcan/settings.yaml', '/home/me/'), '~/.vulcan/settings.yaml');
  assert.equal(shownPath('/home/me', '/home/me'), '~');
  assert.equal(shownPath('/home/meadow/x.yaml', '/home/me'), '/home/meadow/x.yaml');
  assert.equal(shownPath('/etc/vulcan/settings.yaml', '/home/me'), '/etc/vulcan/settings.yaml');
  assert.equal(shownPath('', '/home/me'), '');
});
