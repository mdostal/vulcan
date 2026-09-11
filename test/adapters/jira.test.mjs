// test/adapters/jira.test.mjs — same node:test conventions as
// test/adapters/multica.test.mjs (and this stub's near-identical sibling,
// test/adapters/linear.test.mjs): asserts the ABI-shaped capabilities()
// response and that every other method uniformly throws
// AdapterError(OPERATION_UNSUPPORTED) naming both the adapter and the
// method — proving this stub doesn't special-case only the 3 known
// WorkspaceAdapter methods.
import test from 'node:test';
import assert from 'node:assert/strict';

import { dispatch, ABI_VERSION, SUPPORTED_METHODS } from '../../lib/adapters/jira.mjs';
import { AdapterError, OPERATION_UNSUPPORTED } from '../../lib/adapters/base.mjs';

// --- capabilities ------------------------------------------------------

test('capabilities(): resolves {abi_version: 1, supported_methods: []}, no reconcile_capable flag', async () => {
  const result = await dispatch({ method: 'capabilities' });
  assert.deepEqual(result, { abi_version: 1, supported_methods: [] });
  assert.equal(result.abi_version, ABI_VERSION);
  assert.deepEqual(SUPPORTED_METHODS, []);
  assert.ok(!('reconcile_capable' in result));
});

// --- every real ABI method is uniformly unsupported ---------------------

for (const method of ['createWorkspace', 'getWorkspace', 'syncProject']) {
  test(`${method}: throws AdapterError(OPERATION_UNSUPPORTED) naming "jira" and "${method}"`, async () => {
    await assert.rejects(
      () => dispatch({ method, params: {} }),
      (err) => {
        assert.ok(err instanceof AdapterError);
        assert.equal(err.code, OPERATION_UNSUPPORTED);
        assert.match(err.message, /jira/);
        assert.match(err.message, new RegExp(method));
        return true;
      }
    );
  });
}

// --- an unrecognized method is unsupported too, not just the 3 known ones

test('a made-up method also throws AdapterError(OPERATION_UNSUPPORTED) naming "jira" and the method', async () => {
  await assert.rejects(
    () => dispatch({ method: 'doSomethingJiraDoesNotDo' }),
    (err) => {
      assert.ok(err instanceof AdapterError);
      assert.equal(err.code, OPERATION_UNSUPPORTED);
      assert.match(err.message, /jira/);
      assert.match(err.message, /doSomethingJiraDoesNotDo/);
      return true;
    }
  );
});

test('opts is optional — dispatch(req) alone works, matching the sibling adapters\' signature', async () => {
  const result = await dispatch({ method: 'capabilities' });
  assert.deepEqual(result, { abi_version: 1, supported_methods: [] });
});
