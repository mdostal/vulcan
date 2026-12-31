// Core-API client configuration for Pantheon god-to-god writes (PANT-2116).
// Vulcan routes Consus decision writes and Mnemosyne scope/lane calls through
// Pantheon core-api rather than calling Consus or Mnemosyne directly.
import fs from 'node:fs';
import path from 'node:path';
import { run as defaultRun } from './exec.mjs';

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

/** The Portunus reference name the docs tell operators to store the caller
 * token under (PANT-3788). Vulcan reads Portunus only when
 * PANTHEON_CALLER_TOKEN_REF is set, so no run spawns portunus unasked. */
export const DEFAULT_CALLER_TOKEN_REF = 'vulcan-caller-token';

/** How an operator gets a caller token to the CLI: printed whenever none
 * resolves, so a missing token is never a dead end. */
export const CALLER_TOKEN_HELP =
  'Get one of: PANTHEON_CALLER_TOKEN, PANTHEON_CALLER_TOKEN_FILE, PANTHEON_SECRETS_DIR ' +
  '(the vulcan container mounts the pantheon-secrets-vulcan volume there), or a Portunus ' +
  `reference (PANTHEON_CALLER_TOKEN_REF=${DEFAULT_CALLER_TOKEN_REF}). To use ` +
  'Vulcan from a host shell, store the token once with `docker run --rm -v ' +
  'pantheon-secrets-vulcan:/s:ro alpine cat /s/caller-token | portunus drop ' +
  `${DEFAULT_CALLER_TOKEN_REF} ${DEFAULT_CALLER_TOKEN_REF} --stdin\`, then export ` +
  `PANTHEON_CALLER_TOKEN_REF=${DEFAULT_CALLER_TOKEN_REF}; Vulcan reads it through ` +
  '`portunus resolve --exec` and never prints it (docs/core-api-token.md).';

/**
 * Read the caller token from Portunus without it touching argv, a file or a
 * log: `portunus resolve --exec env VULCAN_CALLER_TOKEN={{secret:<ref>}} node
 * -e <write that env var to stdout>`. The `env NAME=...` form is the one both
 * Portunus CLIs accept (the host vault substitutes the marker into env's argv;
 * a runtime container's shim sets it as an env var). Returns '' on any
 * failure: a missing portunus binary, an unknown reference, no grant.
 */
export function resolveCallerTokenFromPortunus(ref, { run = defaultRun } = {}) {
  const name = String(ref || '').trim();
  if (!name || name.toLowerCase() === 'none') return '';
  const r = run(
    'portunus',
    [
      'resolve',
      '--exec',
      'env',
      `VULCAN_CALLER_TOKEN={{secret:${name}}}`,
      process.execPath,
      '-e',
      'process.stdout.write(process.env.VULCAN_CALLER_TOKEN || "")'
    ],
    { timeout: 30000 }
  );
  if (r.code !== 0) return '';
  const token = String(r.stdout || '').trim();
  // An unresolved marker coming back verbatim is not a token.
  return token.includes('{{secret:') ? '' : token;
}

/**
 * Resolve the Vulcan core-api caller token, first hit wins:
 *   1. PANTHEON_CALLER_TOKEN
 *   2. PANTHEON_CALLER_TOKEN_FILE (path to a file containing the token)
 *   3. PANTHEON_SECRETS_DIR/caller-token (or pantheon-caller-token)
 *   4. Portunus, when PANTHEON_CALLER_TOKEN_REF names a reference
 *      (PANT-3788: from a host shell the token lives only in the
 *      pantheon-secrets-vulcan volume, which only the container mounts)
 */
export function resolveCoreApiToken(env = process.env, { run = defaultRun } = {}) {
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

  return resolveCallerTokenFromPortunus(env.PANTHEON_CALLER_TOKEN_REF, { run });
}

/**
 * Resolve core-api base URL and caller token. Never falls back to direct
 * Consus or Mnemosyne URLs — if required config is missing, returns
 * `{ ok: false, missing, error }` naming the exact missing variable(s).
 */
export function resolveCoreApiConfig(env = process.env, { run = defaultRun } = {}) {
  const baseUrl = String(env.PANTHEON_API_URL || '').trim().replace(/\/+$/, '');
  const token = resolveCoreApiToken(env, { run });

  const missing = [];
  if (!baseUrl) missing.push('PANTHEON_API_URL');
  if (!token) missing.push('PANTHEON_CALLER_TOKEN');

  if (missing.length > 0) {
    const hint = missing.includes('PANTHEON_CALLER_TOKEN') ? `. ${CALLER_TOKEN_HELP}` : '';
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
