// A fixture WorkspaceAdapter that violates the ABI contract by returning a
// capabilities() response missing supported_methods. Used to prove
// getCapabilities()/validateCapabilities() reject a malformed response with
// a clear AdapterError rather than silently accepting it (this module's
// documented "capabilities() response shape is validated before any other
// method is trusted" cross-cutting concern).
export async function dispatch({ method } = {}) {
  if (method === 'capabilities') {
    return { abi_version: 1 }; // missing supported_methods
  }
  return { ok: true };
}
