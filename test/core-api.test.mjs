import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CORE_API_ROUTES,
  coreApiUrl,
  redact,
  resolveCallerTokenFromPortunus,
  resolveCoreApiConfig,
  resolveCoreApiToken
} from '../lib/core-api.mjs';

test('resolveCoreApiConfig: returns baseUrl (trailing slashes stripped), token, and Bearer header when set', () => {
  const cfg = resolveCoreApiConfig({
    PANTHEON_API_URL: 'http://core-api.local:3000///',
    PANTHEON_CALLER_TOKEN: 'vulcan-secret-token'
  });

  assert.equal(cfg.ok, true);
  assert.equal(cfg.baseUrl, 'http://core-api.local:3000');
  assert.equal(cfg.token, 'vulcan-secret-token');
  assert.deepEqual(cfg.headers, { Authorization: 'Bearer vulcan-secret-token' });
});

test('resolveCoreApiConfig: fails cleanly naming PANTHEON_API_URL and PANTHEON_CALLER_TOKEN when missing', () => {
  const both = resolveCoreApiConfig({});
  assert.equal(both.ok, false);
  assert.deepEqual(both.missing, ['PANTHEON_API_URL', 'PANTHEON_CALLER_TOKEN']);
  assert.match(both.error, /PANTHEON_API_URL/);
  assert.match(both.error, /PANTHEON_CALLER_TOKEN/);

  const noUrl = resolveCoreApiConfig({ PANTHEON_CALLER_TOKEN: 'tok' });
  assert.equal(noUrl.ok, false);
  assert.deepEqual(noUrl.missing, ['PANTHEON_API_URL']);
  assert.match(noUrl.error, /PANTHEON_API_URL/);

  const noTok = resolveCoreApiConfig({ PANTHEON_API_URL: 'http://core-api:3000' });
  assert.equal(noTok.ok, false);
  assert.deepEqual(noTok.missing, ['PANTHEON_CALLER_TOKEN']);
  assert.match(noTok.error, /PANTHEON_CALLER_TOKEN/);
});

test('resolveCoreApiToken: reads from PANTHEON_CALLER_TOKEN_FILE and PANTHEON_SECRETS_DIR', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-core-api-secrets-'));
  try {
    const tokenFile = path.join(dir, 'custom-token');
    fs.writeFileSync(tokenFile, '  token-from-file\n', 'utf8');
    assert.equal(resolveCoreApiToken({ PANTHEON_CALLER_TOKEN_FILE: tokenFile }), 'token-from-file');

    fs.writeFileSync(path.join(dir, 'caller-token'), 'token-from-secrets-dir\n', 'utf8');
    assert.equal(resolveCoreApiToken({ PANTHEON_SECRETS_DIR: dir }), 'token-from-secrets-dir');

    // Direct env var wins over file/dir
    assert.equal(
      resolveCoreApiToken({
        PANTHEON_CALLER_TOKEN: 'direct-token',
        PANTHEON_CALLER_TOKEN_FILE: tokenFile,
        PANTHEON_SECRETS_DIR: dir
      }),
      'direct-token'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveCoreApiToken: PANTHEON_CALLER_TOKEN_REF reads the token through portunus resolve --exec (PANT-3788)', () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push({ cmd, args });
    return { code: 0, stdout: 'tok-from-vault\n', stderr: '' };
  };
  assert.equal(resolveCoreApiToken({ PANTHEON_CALLER_TOKEN_REF: 'vulcan-caller-token' }, { run }), 'tok-from-vault');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'portunus');
  assert.deepEqual(calls[0].args.slice(0, 4), ['resolve', '--exec', 'env', 'VULCAN_CALLER_TOKEN={{secret:vulcan-caller-token}}']);
  // The token is never in argv: only the reference marker is.
  assert.ok(!calls[0].args.join(' ').includes('tok-from-vault'));

  // Env/file sources win; portunus is never spawned when they resolve.
  calls.length = 0;
  assert.equal(resolveCoreApiToken({ PANTHEON_CALLER_TOKEN: 'd', PANTHEON_CALLER_TOKEN_REF: 'x' }, { run }), 'd');
  assert.equal(calls.length, 0);

  // No reference set: portunus is never spawned.
  assert.equal(resolveCoreApiToken({}, { run }), '');
  assert.equal(calls.length, 0);
});

test('resolveCallerTokenFromPortunus: failure, missing binary, or an unresolved marker gives no token', () => {
  assert.equal(resolveCallerTokenFromPortunus('r', { run: () => ({ code: 1, stdout: '', stderr: 'no grant' }) }), '');
  assert.equal(resolveCallerTokenFromPortunus('r', { run: () => ({ code: 127, stdout: '', stderr: 'ENOENT' }) }), '');
  assert.equal(resolveCallerTokenFromPortunus('r', { run: () => ({ code: 0, stdout: '{{secret:r}}', stderr: '' }) }), '');
  assert.equal(resolveCallerTokenFromPortunus('none', { run: () => { throw new Error('spawned'); } }), '');
});

test('resolveCoreApiConfig: a missing token message says how to get one', () => {
  const cfg = resolveCoreApiConfig({ PANTHEON_API_URL: 'http://core-api:3000' }, { run: () => ({ code: 1 }) });
  assert.equal(cfg.ok, false);
  assert.match(cfg.error, /PANTHEON_CALLER_TOKEN_REF/);
  assert.match(cfg.error, /portunus drop/);
  assert.match(cfg.error, /pantheon-secrets-vulcan/);
});

test('coreApiUrl and CORE_API_ROUTES build exact proxy URLs', () => {
  assert.equal(
    coreApiUrl('http://core-api:3000/', CORE_API_ROUTES.CONSUS_DECISIONS),
    'http://core-api:3000/api/consus/decisions'
  );
  assert.equal(
    coreApiUrl('http://core-api:3000', CORE_API_ROUTES.MEMORY_SCOPES),
    'http://core-api:3000/api/memory/scopes'
  );
  assert.equal(
    coreApiUrl('http://core-api:3000', CORE_API_ROUTES.MEMORY_LANES),
    'http://core-api:3000/api/memory/lanes'
  );
});

test('redact replaces every occurrence of the secret', () => {
  assert.equal(redact('err: tok and tok', 'tok'), 'err: [REDACTED] and [REDACTED]');
  assert.equal(redact('err: clean', ''), 'err: clean');
});
