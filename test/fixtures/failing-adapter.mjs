// A fixture WorkspaceAdapter whose dispatch() always throws an AdapterError,
// used by test/adapters/base.test.mjs to prove dispatchWithGate() lets
// adapter-level AdapterErrors propagate unchanged (gate_mode only governs
// the "nothing configured" case, never adapter-level failures).
import { AdapterError, RATE_LIMIT } from '../../lib/adapters/base.mjs';

export async function dispatch({ method } = {}) {
  if (method === 'capabilities') {
    return { abi_version: 1, supported_methods: ['capabilities', 'createWorkspace'] };
  }
  throw new AdapterError(RATE_LIMIT, 'failing-adapter: simulated rate limit', {
    retry_after_ms: 5000
  });
}
