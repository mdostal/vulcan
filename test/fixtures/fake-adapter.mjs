// Minimal, real WorkspaceAdapter-shaped fixture used by
// test/adapters/base.test.mjs to prove loadAdapter()/dispatchWithGate()
// genuinely dynamic-import and call through to a module on disk — not just
// exercise the string-mapping/resolution logic in isolation.
//
// EVALUATION_COUNT increments at module top-level evaluation time. Since
// this file is only ever evaluated once per resolved URL (Node's own ES
// module loader dedupes by resolved specifier, and lib/adapters/base.mjs's
// own adapterModuleCache Map additionally dedupes at the loadAdapter()
// level), a test that calls loadAdapter() twice against this fixture and
// still sees EVALUATION_COUNT === 1 has proven no second import happened.
let evaluationCount = 0;
evaluationCount += 1;
export const EVALUATION_COUNT = evaluationCount;

export const SUPPORTED_METHODS = ['capabilities', 'createWorkspace', 'getWorkspace'];

export async function dispatch({ method, params } = {}) {
  if (method === 'capabilities') {
    return { abi_version: 1, supported_methods: SUPPORTED_METHODS, fixture: 'fake-adapter' };
  }

  if (!SUPPORTED_METHODS.includes(method)) {
    const { AdapterError, OPERATION_UNSUPPORTED } = await import('../../lib/adapters/base.mjs');
    throw new AdapterError(OPERATION_UNSUPPORTED, `fake-adapter: unsupported method "${method}"`);
  }

  if (method === 'createWorkspace') {
    return { ok: true, id: params?.id };
  }

  if (method === 'getWorkspace') {
    return { ok: true, id: params?.id, found: true };
  }
}
