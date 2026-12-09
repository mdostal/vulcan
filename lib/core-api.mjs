// Core-API client configuration for Pantheon god-to-god writes (PANT-2116).
// Vulcan routes Consus decision writes and Mnemosyne scope/lane calls through
// Pantheon core-api rather than calling Consus or Mnemosyne directly.
import fs from 'node:fs';
import path from 'node:path';

export const CORE_API_ROUTES = Object.freeze({
  CONSUS_DECISIONS: '/api/consus/decisions',
  MEMORY_SCOPES: '/api/memory/scopes',
  MEMORY_LANES: '/api/memory/lanes'
});

/** Replace any occurrence of `secret` in `text` so it can never leak into an error. */
export function redact(text, secret) {
  if (!secret || !text) return text;
  return String(text).split(secret).join('[REDACTED]');
}

function readTokenFile(filePath) {
  if (!filePath) return '';
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * Resolve the Vulcan core-api caller token from env or a mounted secrets dir:
 *   1. PANTHEON_CALLER_TOKEN
 *   2. PANTHEON_CALLER_TOKEN_FILE (path to a file containing the token)
 *   3. PANTHEON_SECRETS_DIR/caller-token (or pantheon-caller-token)
 */
export function resolveCoreApiToken(env = process.env) {
  const direct = String(env.PANTHEON_CALLER_TOKEN || '').trim();
  if (direct) return direct;

  const explicitFile = String(env.PANTHEON_CALLER_TOKEN_FILE || '').trim();
  if (explicitFile) {
    const fromFile = readTokenFile(explicitFile);
    if (fromFile) return fromFile;
  }

  const secretsDir = String(env.PANTHEON_SECRETS_DIR || '').trim();
  if (secretsDir) {
    for (const filename of ['caller-token', 'pantheon-caller-token']) {
      const fromDir = readTokenFile(path.join(secretsDir, filename));
      if (fromDir) return fromDir;
    }
  }

  return '';
}

/**
 * Resolve core-api base URL and caller token. Never falls back to direct
 * Consus or Mnemosyne URLs — if required config is missing, returns
 * `{ ok: false, missing, error }` naming the exact missing variable(s).
 */
export function resolveCoreApiConfig(env = process.env) {
  const baseUrl = String(env.PANTHEON_API_URL || '').trim().replace(/\/+$/, '');
  const token = resolveCoreApiToken(env);

  const missing = [];
  if (!baseUrl) missing.push('PANTHEON_API_URL');
  if (!token) missing.push('PANTHEON_CALLER_TOKEN');

  if (missing.length > 0) {
    const hint = missing.includes('PANTHEON_CALLER_TOKEN')
      ? ' (or PANTHEON_CALLER_TOKEN_FILE / PANTHEON_SECRETS_DIR)'
      : '';
    return {
      ok: false,
      baseUrl,
      token,
      missing,
      error: `Pantheon core-api config missing: set ${missing.join(' and ')}${hint}`
    };
  }

  return {
    ok: true,
    baseUrl,
    token,
    headers: { Authorization: `Bearer ${token}` }
  };
}

export function coreApiUrl(baseUrl, route) {
  const normalized = String(baseUrl || '').trim().replace(/\/+$/, '');
  return `${normalized}${route}`;
}
