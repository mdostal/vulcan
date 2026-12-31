import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AdapterError,
  NOT_FOUND,
  AUTH_FAILURE,
  RATE_LIMIT,
  UNKNOWN_METHOD,
  OPERATION_UNSUPPORTED,
  INTERNAL_ERROR,
  TIMEOUT,
  NO_ADAPTER,
  INVALID_ADAPTER_CONFIG,
  ADAPTER_ERROR_CODES,
  resolveAdapterPath,
  loadAdapter,
  getCapabilities,
  validateCapabilities,
  dispatchWithGate
} from '../../lib/adapters/base.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');
const FIXTURES_DIR = path.join(REPO_ROOT, 'test', 'fixtures');
const FAKE_ADAPTER_PATH = path.join(FIXTURES_DIR, 'fake-adapter.mjs');
const FAILING_ADAPTER_PATH = path.join(FIXTURES_DIR, 'failing-adapter.mjs');
const MALFORMED_CAPS_ADAPTER_PATH = path.join(FIXTURES_DIR, 'malformed-capabilities-adapter.mjs');

// --- error codes -------------------------------------------------------

test('ADAPTER_ERROR_CODES contains exactly the 8 ABI/Hive-virtual codes', () => {
  assert.deepEqual(
    [...ADAPTER_ERROR_CODES].sort(),
    [
      NOT_FOUND,
      AUTH_FAILURE,
      RATE_LIMIT,
      UNKNOWN_METHOD,
      OPERATION_UNSUPPORTED,
      INTERNAL_ERROR,
      TIMEOUT,
      NO_ADAPTER
    ].sort()
  );
  assert.equal(ADAPTER_ERROR_CODES.length, 8);
  assert.ok(!ADAPTER_ERROR_CODES.includes(INVALID_ADAPTER_CONFIG), 'the 9th config-error code stays out of the 8');
});

test('AdapterError carries code/message/retry_after_ms', () => {
  const err = new AdapterError(RATE_LIMIT, 'slow down', { retry_after_ms: 2500 });
  assert.ok(err instanceof Error);
  assert.equal(err.code, RATE_LIMIT);
  assert.equal(err.message, 'slow down');
  assert.equal(err.retry_after_ms, 2500);
});

test('AdapterError without retry_after_ms leaves it undefined', () => {
  const err = new AdapterError(NOT_FOUND, 'nope');
  assert.equal(err.code, NOT_FOUND);
  assert.equal(err.retry_after_ms, undefined);
});

// --- resolveAdapterPath / loadAdapter: built-in name resolution --------

test('resolveAdapterPath resolves each of the 4 built-in names under lib/adapters/', () => {
  const adaptersDir = path.join(REPO_ROOT, 'lib', 'adapters');
  assert.equal(resolveAdapterPath('multica'), path.join(adaptersDir, 'multica.mjs'));
  assert.equal(resolveAdapterPath('pantheon'), path.join(adaptersDir, 'pantheon.mjs'));
  assert.equal(resolveAdapterPath('linear'), path.join(adaptersDir, 'linear.mjs'));
  assert.equal(resolveAdapterPath('jira'), path.join(adaptersDir, 'jira.mjs'));
});

test('resolveAdapterPath accepts the {adapter: <name>} object shape', () => {
  const adaptersDir = path.join(REPO_ROOT, 'lib', 'adapters');
  assert.equal(resolveAdapterPath({ adapter: 'multica' }), path.join(adaptersDir, 'multica.mjs'));
});

test('resolveAdapterPath resolves an absolute path-shaped config directly', () => {
  assert.equal(resolveAdapterPath(FAKE_ADAPTER_PATH), FAKE_ADAPTER_PATH);
});

test('resolveAdapterPath resolves a relative path-shaped config against process.cwd()', () => {
  const relative = path.relative(process.cwd(), FAKE_ADAPTER_PATH);
  // Sanity check the fixture actually produces a '/'-containing relative
  // path worth testing (true whenever cwd is at/above the fixtures dir,
  // which is how `npm test`/`node --test` always invoke this suite).
  assert.ok(relative.includes(path.sep) || relative.includes('/'));
  assert.equal(resolveAdapterPath(relative), path.resolve(process.cwd(), relative));
});

test('resolveAdapterPath throws a clear AdapterError for an unrecognized bare string', () => {
  assert.throws(
    () => resolveAdapterPath('not-a-real-adapter'),
    (err) => {
      assert.ok(err instanceof AdapterError);
      assert.equal(err.code, INVALID_ADAPTER_CONFIG);
      assert.match(err.message, /not-a-real-adapter/);
      return true;
    }
  );
});

test('resolveAdapterPath throws a clear AdapterError when nothing is configured', () => {
  assert.throws(
    () => resolveAdapterPath(undefined),
    (err) => err instanceof AdapterError && err.code === INVALID_ADAPTER_CONFIG
  );
  assert.throws(
    () => resolveAdapterPath(''),
    (err) => err instanceof AdapterError && err.code === INVALID_ADAPTER_CONFIG
  );
});

// --- loadAdapter: real dynamic import against a throwaway fixture ------

test('loadAdapter genuinely imports a path-shaped config and returns the real module', async () => {
  const mod = await loadAdapter(FAKE_ADAPTER_PATH);
  assert.equal(typeof mod.dispatch, 'function');
  assert.equal(mod.EVALUATION_COUNT, 1);

  const capabilities = await mod.dispatch({ method: 'capabilities' });
  assert.deepEqual(capabilities, {
    abi_version: 1,
    supported_methods: ['capabilities', 'createWorkspace', 'getWorkspace'],
    fixture: 'fake-adapter'
  });
});

test('loadAdapter rejects with a clear AdapterError for an unrecognized bare-string config', async () => {
  await assert.rejects(
    () => loadAdapter('totally-bogus'),
    (err) => {
      assert.ok(err instanceof AdapterError);
      assert.equal(err.code, INVALID_ADAPTER_CONFIG);
      assert.match(err.message, /totally-bogus/);
      return true;
    }
  );
});

test('loadAdapter caches modules per-process: two loads of the same path-shaped config return the identical module object', async () => {
  const first = await loadAdapter(FAKE_ADAPTER_PATH);
  const second = await loadAdapter(FAKE_ADAPTER_PATH);
  assert.equal(first, second, 'expected the exact same module object (namespace) on both calls');
  assert.equal(first.EVALUATION_COUNT, 1, 'module top-level code must only have run once');
});

// --- getCapabilities / validateCapabilities -----------------------------

test('getCapabilities loads the adapter, calls capabilities() first, and returns a validated response', async () => {
  const caps = await getCapabilities(FAKE_ADAPTER_PATH);
  assert.equal(caps.abi_version, 1);
  assert.deepEqual(caps.supported_methods, ['capabilities', 'createWorkspace', 'getWorkspace']);
});

test('validateCapabilities accepts a well-formed response', () => {
  const response = { abi_version: 1, supported_methods: ['capabilities'] };
  assert.equal(validateCapabilities(response), response);
});

test('validateCapabilities rejects a non-object response', () => {
  assert.throws(
    () => validateCapabilities(null),
    (err) => err instanceof AdapterError && err.code === INTERNAL_ERROR
  );
});

test('validateCapabilities rejects a response with the wrong abi_version', () => {
  assert.throws(
    () => validateCapabilities({ abi_version: 2, supported_methods: [] }),
    (err) => err instanceof AdapterError && err.code === INTERNAL_ERROR
  );
});

test('validateCapabilities rejects a response missing supported_methods', () => {
  assert.throws(
    () => validateCapabilities({ abi_version: 1 }),
    (err) => err instanceof AdapterError && err.code === INTERNAL_ERROR
  );
});

test('getCapabilities surfaces a malformed adapter response as a clear AdapterError, not silent acceptance', async () => {
  await assert.rejects(
    () => getCapabilities(MALFORMED_CAPS_ADAPTER_PATH),
    (err) => err instanceof AdapterError && err.code === INTERNAL_ERROR
  );
});

// --- dispatchWithGate: no adapter configured ----------------------------

test('dispatchWithGate: warning mode with no adapter configured resolves to {ok:false, code:NO_ADAPTER} without throwing', async () => {
  const result = await dispatchWithGate(undefined, { method: 'getWorkspace' }, 'warning');
  assert.deepEqual(result, { ok: false, code: NO_ADAPTER });
});

test('dispatchWithGate: warning mode treats {} and "" as unconfigured too', async () => {
  assert.deepEqual(await dispatchWithGate({}, { method: 'getWorkspace' }, 'warning'), {
    ok: false,
    code: NO_ADAPTER
  });
  assert.deepEqual(await dispatchWithGate('', { method: 'getWorkspace' }, 'warning'), {
    ok: false,
    code: NO_ADAPTER
  });
});

test('dispatchWithGate: warning mode only warns once per process', async (t) => {
  const warnSpy = t.mock.method(console, 'warn', () => {});
  await dispatchWithGate(undefined, { method: 'getWorkspace' }, 'warning');
  await dispatchWithGate(undefined, { method: 'getWorkspace' }, 'warning');
  await dispatchWithGate(undefined, { method: 'getWorkspace' }, 'warning');
  // Some other test in this file may have already tripped the one-time
  // warning before this test runs (module-level state is shared across the
  // whole file) — so assert it fires AT MOST once here, not exactly once.
  assert.ok(warnSpy.mock.callCount() <= 1);
});

test('dispatchWithGate: hard mode with no adapter configured throws AdapterError(NO_ADAPTER)', async () => {
  await assert.rejects(
    () => dispatchWithGate(undefined, { method: 'getWorkspace' }, 'hard'),
    (err) => err instanceof AdapterError && err.code === NO_ADAPTER
  );
});

// --- dispatchWithGate: adapter configured -------------------------------

test('dispatchWithGate: adapter configured calls through to a real fixture dispatch() on success', async () => {
  const result = await dispatchWithGate(FAKE_ADAPTER_PATH, { method: 'createWorkspace', params: { id: 'ws-1' } }, 'warning');
  assert.deepEqual(result, { ok: true, id: 'ws-1' });
});

test('dispatchWithGate: adapter configured lets an AdapterError from the adapter propagate unchanged', async () => {
  await assert.rejects(
    () => dispatchWithGate(FAILING_ADAPTER_PATH, { method: 'createWorkspace' }, 'warning'),
    (err) => {
      assert.ok(err instanceof AdapterError);
      assert.equal(err.code, RATE_LIMIT);
      assert.equal(err.retry_after_ms, 5000);
      return true;
    }
  );
});

test('dispatchWithGate: gate_mode does not affect adapter-level failures even in hard mode', async () => {
  await assert.rejects(
    () => dispatchWithGate(FAILING_ADAPTER_PATH, { method: 'createWorkspace' }, 'hard'),
    (err) => err instanceof AdapterError && err.code === RATE_LIMIT
  );
});

test('dispatchWithGate: an adapter self-checks and rejects an unsupported method with OPERATION_UNSUPPORTED', async () => {
  await assert.rejects(
    () => dispatchWithGate(FAKE_ADAPTER_PATH, { method: 'deleteEverything' }, 'warning'),
    (err) => err instanceof AdapterError && err.code === OPERATION_UNSUPPORTED
  );
});
