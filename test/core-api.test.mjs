import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CORE_API_ROUTES,
  coreApiUrl,
  redact,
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
