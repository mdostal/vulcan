import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { releaseGuard } from '../lib/release-guard.mjs';

const surface = {
  config: ['scan.threads'],
  routes: ['GET /jobs'],
  mcp: { search: ['query'] },
  schema_version: 2
};
const manifest = {
  schema: 'pantheon.release/v1',
  product: 'example/jobs',
  version: '1.2.0',
  kind: 'easy',
  commit: 'abcdef0',
  summary: 'Job search',
  changes: [],
  breaks: [],
  min_from: '1.0.0',
  data_reversible: true,
  checks: { gate: 'passed', steps: ['verify'] },
  breaking_versions: ['1.1.0'],
  files: [{ name: 'app', size: 42, sha256: 'a'.repeat(64) }]
};

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'release-guard-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const previous = join(cwd, 'previous.json');
  const candidate = join(cwd, 'candidate.json');
  function write(file, doc) {
    writeFileSync(join(cwd, file), JSON.stringify(doc));
  }
  write('previous.json', manifest);
  write('surface.json', surface);
  function stage(next, fields = {}) {
    write('new.json', next);
    write('candidate.json', { ...manifest, version: '1.3.0', surface: 'new.json', ...fields });
  }
  function run(...args) {
    const result = spawnSync(
      process.execPath,
      [resolve('bin/vulcan.mjs'), 'release-guard', previous, candidate, ...args],
      { cwd, encoding: 'utf8', timeout: 15000 }
    );
    assert.ifError(result.error);
    return result;
  }
  return { stage, write, run, cwd, check: () => releaseGuard(previous, candidate) };
}

function breaking(area, what) {
  return {
    kind: 'breaking',
    breaking_versions: ['1.1.0', '1.3.0'],
    breaks: [{ area, what, plain: 'Update your installation.' }]
  };
}

for (const [area, what, patch] of [
  ['config', 'scan.threads', { config: ['scan.workers'] }],
  ['api', 'GET /jobs', { routes: [] }],
  ['mcp', 'search', { mcp: {} }],
  ['mcp', 'search requires limit', { mcp: { search: ['query', 'limit'] } }],
  ['data', 'schema_version 2 -> 3', { schema_version: 3 }]
]) {
  test(`easy rejects and breaking accepts ${area}: ${what}`, (t) => {
    const { stage, run, check } = fixture(t);
    const next = { ...surface, ...patch };
    stage(next);
    const easy = run();
    assert.equal(easy.status, 1);
    assert.ok(easy.stderr.includes(what), easy.stderr);
    stage(next, breaking(area, what + 'Extra'));
    assert.equal(check().ok, false);
    stage(next, breaking(area, what));
    const declared = run('--json');
    assert.equal(declared.status, 0, declared.stderr);
    assert.deepEqual(JSON.parse(declared.stdout), {
      ok: true,
      changes: [{ area, what }],
      errors: []
    });
  });
}

test('all changes need a matching area and name including standard rename wording', (t) => {
  const { stage, check } = fixture(t);
  const next = { ...surface, config: ['scan.workers'], routes: [] };
  const fields = breaking('config', 'scan.threads is now scan.workers');
  fields.breaks.push(...breaking('config', 'GET /jobs').breaks);
  stage(next, fields);
  assert.deepEqual(check().errors, ['missing from breaks: api: GET /jobs']);
  fields.breaks[1].area = 'api';
  stage(next, fields);
  assert.equal(check().ok, true);
});

test('easy accepts additions, a new tool with required inputs and relaxed inputs', (t) => {
  const { stage, run } = fixture(t);
  stage({
    ...surface,
    config: [...surface.config, 'debug'],
    routes: [...surface.routes, 'POST /jobs'],
    mcp: { search: [], create: ['id'] }
  });
  assert.equal(run().status, 0);
});

test('rejects empty or malformed surfaces on either side and lost history even at the same length', (t) => {
  const { stage, write, check } = fixture(t);
  for (const invalid of [
    {},
    { config: [], routes: [], mcp: {} },
    { config: [''] },
    { mcp: { search: null } },
    { schema_version: -1 }
  ]) {
    stage(invalid);
    assert.throws(check, /surface/);
  }
  stage(surface, { breaking_versions: ['1.2.0'] });
  assert.deepEqual(check().errors, ['breaking_versions lost 1.1.0']);
  stage(surface, { ...breaking('api', 'GET /jobs'), breaking_versions: ['1.3.0'] });
  assert.equal(check().ok, false);
  write('surface.json', {});
  assert.throws(check, /empty surface/);
});

test('rejects invalid manifests, unrelated products, stale candidates and unsafe paths', (t) => {
  const { stage, check } = fixture(t);
  for (const fields of [
    { kind: 'unknown' },
    { product: 'other/jobs' },
    { version: '1.2.0' },
    { surface: '../other.json' }
  ]) {
    stage(surface, fields);
    assert.throws(check);
  }
});

test('explicit extraction reads candidate only and fails closed on script failure', (t) => {
  const { cwd, stage, run } = fixture(t);
  stage(surface);
  mkdirSync(join(cwd, 'scripts'));
  const script = join(cwd, 'scripts/release-surface');
  writeFileSync(script, `#!/bin/sh\necho '${JSON.stringify({ ...surface, routes: [] })}'\n`, {
    mode: 0o755
  });
  assert.equal(run().status, 0);
  const extracted = run('--extract');
  assert.equal(extracted.status, 1);
  assert.match(extracted.stderr, /GET \/jobs/);
  writeFileSync(script, '#!/bin/sh\nexit 2\n');
  assert.equal(run('--extract').status, 1);
});
