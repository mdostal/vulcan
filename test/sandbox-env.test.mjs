// The test helper that isolates CLI subprocesses from the host's VULCAN_*
// path overrides (dragon sets VULCAN_CODE_ROOT; PANT-1316 review).
import test from 'node:test';
import assert from 'node:assert/strict';
import { sandboxEnv, VULCAN_PATH_ENV_VARS } from './helpers/sandbox-env.mjs';

test('sandboxEnv drops host VULCAN_* path overrides and sets HOME', (t) => {
  for (const k of VULCAN_PATH_ENV_VARS) {
    const prev = process.env[k];
    process.env[k] = `/host/${k}`;
    t.after(() => (prev === undefined ? delete process.env[k] : (process.env[k] = prev)));
  }
  const env = sandboxEnv('/sandbox/home');
  assert.equal(env.HOME, '/sandbox/home');
  for (const k of VULCAN_PATH_ENV_VARS) assert.equal(k in env, false, `${k} leaked`);
  assert.equal(env.PATH, process.env.PATH);
});

test('sandboxEnv lets a test set a VULCAN_* path override on purpose', () => {
  const env = sandboxEnv('/sandbox/home', { VULCAN_CODE_ROOT: '/sandbox/code' });
  assert.equal(env.VULCAN_CODE_ROOT, '/sandbox/code');
});
