// lib/adapters/jira.mjs — the Jira WorkspaceAdapter stub (see
// lib/adapters/base.mjs for the shared ABI this conforms to).
//
// DELIBERATELY INERT: this proves the adapter seam (loadAdapter's built-in
// name resolution, dispatchWithGate's method dispatch, the ABI error codes)
// is real and extensible without committing to an untested integration
// against Jira's actual REST API. capabilities() answers truthfully —
// `supported_methods: []`, zero methods actually implemented — and every
// other call (createWorkspace, getWorkspace, syncProject, or anything else)
// throws AdapterError(OPERATION_UNSUPPORTED) with a message naming both this
// adapter and the requested method, so a caller (or an operator reading a
// surfaced CLI error) sees exactly why nothing happened, never a stack
// trace or a silent no-op.
//
// No `reconcile_capable` flag here either — same omission convention
// multica.mjs uses for adapters that aren't reconcile-capable (see that
// module's own header comment). A stub that supports nothing is certainly
// not reconcile-capable.
//
// Replacing this with a real adapter later: implement the method(s) you
// want inside the switch below, add them to SUPPORTED_METHODS, and delete
// the corresponding OPERATION_UNSUPPORTED case — the ABI shape
// (`dispatch(req, opts={})`, capabilities() first) doesn't change. See
// lib/adapters/linear.mjs — its near-identical sibling stub — for the same
// pattern applied to a different adapter name.
//
// INJECTION SHAPE: same `dispatch(req, opts={})` shape as the other
// adapters (multica.mjs, pantheon.mjs) — see multica.mjs's own header
// comment for the full reasoning. This stub never actually uses `opts.run`
// (it never shells out or calls a network API), but the parameter is kept
// for signature parity with every other adapter module loadAdapter() may
// resolve to.
import { AdapterError, OPERATION_UNSUPPORTED } from './base.mjs';

export const ABI_VERSION = 1;

// Truthfully empty: this stub implements zero real methods. Not the same
// as omitting supported_methods entirely — an empty array is an honest,
// explicit answer to "what can you do", not a missing one.
export const SUPPORTED_METHODS = [];

const ADAPTER_NAME = 'jira';

/**
 * The Jira WorkspaceAdapter's dispatch(). See the module header comment
 * above for why this is deliberately inert.
 *
 * @param {{method: string, params?: object}} req
 * @param {{run?: Function}} [opts] - accepted for signature parity with the
 *   other adapter modules; unused here (this stub never shells out).
 */
export async function dispatch(req = {}, opts = {}) {
  void opts; // unused — kept only for signature parity, see header comment
  const { method } = req;

  if (method === 'capabilities') {
    return { abi_version: ABI_VERSION, supported_methods: SUPPORTED_METHODS };
  }

  throw new AdapterError(
    OPERATION_UNSUPPORTED,
    `${ADAPTER_NAME} adapter: "${method}" is not supported — the ${ADAPTER_NAME} adapter is an ` +
      `interface-only stub with no methods implemented yet (supports: none; see lib/adapters/base.mjs ` +
      `for the ABI this stub conforms to, and lib/adapters/multica.mjs for a real adapter implementation).`
  );
}
