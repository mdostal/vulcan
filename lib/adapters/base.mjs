// The adapter ABI — the shared request/response contract every
// tracker/Pantheon adapter (Multica, Pantheon, Linear, Jira, or a
// hand-rolled custom module) implements so the rest of Vulcan can dispatch
// to any of them uniformly.
//
// SHAPE, NOT IMPORT: this mirrors the shape of plugin-hive's own
// task-tracking-dispatch module (dispatch({method, params}), a mandatory
// first capabilities() call, an ABI error-code enum, gate_mode semantics)
// because it's the only proven pluggable-adapter precedent in this
// ecosystem — but Vulcan is a standalone npm package with zero dependency
// on plugin-hive's code. Nothing here imports from, or is imported by,
// plugin-hive. It is then EXTENDED with the workspace-creation method group
// Hive's own ticket-scoped ABI doesn't need: createWorkspace, getWorkspace,
// syncProject (see the WorkspaceAdapter typedef below).
//
// This module owns three things:
//   1. AdapterError + the ABI error-code enum (8 codes + one Vulcan-only
//      9th "config error" code — see INVALID_ADAPTER_CONFIG below).
//   2. loadAdapter(config) — resolves a config value (built-in name,
//      filesystem path, or {adapter: <either>}) to an imported, cached
//      adapter module.
//   3. dispatchWithGate(adapterConfig, req, gateMode) — the gate_mode
//      wrapper that turns "nothing configured" into either a soft skip or a
//      hard failure, depending on how strict the caller wants to be.
//
// Real adapter implementations (lib/adapters/multica.mjs etc.) don't exist
// yet — they're later stories in this epic (w-04/w-05/w-06). This module is
// deliberately exercised only against a throwaway test fixture
// (test/fixtures/*.mjs), proving the real dynamic-import mechanism without
// depending on code that doesn't exist yet.

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// Error codes
// ---------------------------------------------------------------------------

// The 5 ABI codes — errors an adapter's own dispatch() can throw in response
// to a request it actually received and attempted.
export const NOT_FOUND = 'NOT_FOUND';
export const AUTH_FAILURE = 'AUTH_FAILURE';
export const RATE_LIMIT = 'RATE_LIMIT';
export const UNKNOWN_METHOD = 'UNKNOWN_METHOD';
export const OPERATION_UNSUPPORTED = 'OPERATION_UNSUPPORTED';

// The 3 Hive-virtual codes — not raised by an adapter's own business logic,
// but by the surrounding dispatch machinery (this module, or a future
// timeout/retry wrapper around it).
export const INTERNAL_ERROR = 'INTERNAL_ERROR';
export const TIMEOUT = 'TIMEOUT';
export const NO_ADAPTER = 'NO_ADAPTER';

/**
 * All 8 ABI/Hive-virtual codes, for validation use (e.g. "is this a known
 * ABI error code"). Deliberately does NOT include INVALID_ADAPTER_CONFIG —
 * see that constant's own comment for why it's a 9th, Vulcan-only concept
 * kept out of this set.
 */
export const ADAPTER_ERROR_CODES = [
  NOT_FOUND,
  AUTH_FAILURE,
  RATE_LIMIT,
  UNKNOWN_METHOD,
  OPERATION_UNSUPPORTED,
  INTERNAL_ERROR,
  TIMEOUT,
  NO_ADAPTER
];

/**
 * A 9th, Vulcan-only code — NOT one of the 8 ABI/Hive-virtual codes, and
 * deliberately excluded from ADAPTER_ERROR_CODES.
 *
 * Reasoning: the 8 ABI codes all describe the outcome of a dispatch() call
 * that was actually attempted against a real, resolved adapter (its target
 * was found or not, auth succeeded or not, the method exists or not, ...).
 * "loadAdapter was given a config value that names no known adapter and
 * isn't a filesystem path" isn't that kind of failure at all — it happens
 * before any adapter is even resolved, let alone dispatched to. It's a
 * caller/config bug (a typo'd adapter name in workspace config), not an
 * adapter's runtime answer.
 *
 * NOT_FOUND was considered and rejected: reusing it here would make
 * `err.code === NOT_FOUND` ambiguous between "the adapter says the
 * workspace/project doesn't exist" (a real, adapter-reported ABI outcome
 * downstream code may want to branch on) and "you misconfigured the
 * adapter name" (a setup bug that should fail loudly and distinctly, ideally
 * at config-validation time rather than discovered deep in dispatch logic).
 * Keeping it as its own code lets callers tell those apart.
 */
export const INVALID_ADAPTER_CONFIG = 'INVALID_ADAPTER_CONFIG';

/**
 * An ABI-shaped error. `code` should normally be one of ADAPTER_ERROR_CODES
 * (or INVALID_ADAPTER_CONFIG for adapter-resolution failures) but this
 * isn't enforced at construction time — adapters may need headroom for
 * codes this module doesn't know about yet.
 */
export class AdapterError extends Error {
  /**
   * @param {string} code - one of the ABI error codes above
   * @param {string} message
   * @param {{retry_after_ms?: number}} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message);
    this.name = 'AdapterError';
    this.code = code;
    this.message = message;
    if (opts.retry_after_ms !== undefined) {
      this.retry_after_ms = opts.retry_after_ms;
    }
  }
}

// ---------------------------------------------------------------------------
// WorkspaceAdapter contract (documented shape, not runtime-enforced beyond
// what dispatchWithGate/getCapabilities check below)
// ---------------------------------------------------------------------------

/**
 * @typedef {object} CapabilitiesResponse
 * @property {1} abi_version - the ABI version this adapter speaks. Only `1`
 *   exists today; a future breaking change to this contract bumps it.
 * @property {string[]} supported_methods - every method name this adapter's
 *   dispatch() will actually handle (must include at least 'capabilities').
 */

/**
 * @typedef {object} AdapterRequest
 * @property {string} method - 'capabilities' | 'createWorkspace' |
 *   'getWorkspace' | 'syncProject' | (adapter-specific extension methods)
 * @property {object} [params]
 */

/**
 * @typedef {object} WorkspaceAdapter
 * @property {(req: AdapterRequest) => Promise<any>} dispatch - every
 *   conforming adapter module exports this. The FIRST call any consumer
 *   makes MUST be `dispatch({method: 'capabilities'})`, resolving to a
 *   CapabilitiesResponse. Consumers should treat any OTHER method call as
 *   unsafe until they've seen that method name in `supported_methods`.
 *
 *   dispatch() is expected to self-check: if called with a `method` this
 *   adapter does not support, it should throw `AdapterError(
 *   OPERATION_UNSUPPORTED, ...)` itself rather than relying on the caller
 *   to have checked capabilities() first (see module header comment for the
 *   reasoning — defense in depth beats trusting every call site).
 *
 *   UNKNOWN_METHOD vs OPERATION_UNSUPPORTED: UNKNOWN_METHOD is for a
 *   `method` that isn't part of the ABI's method vocabulary at all (a
 *   typo, or a method from some other contract entirely).
 *   OPERATION_UNSUPPORTED is for a real ABI method (createWorkspace,
 *   syncProject, ...) that THIS adapter simply doesn't implement — e.g. a
 *   read-only tracker adapter that supports getWorkspace but not
 *   createWorkspace.
 */

// ---------------------------------------------------------------------------
// loadAdapter — config resolution + caching + dynamic import
// ---------------------------------------------------------------------------

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Built-in adapter names -> their module filename, relative to this file's
 * own directory (lib/adapters/). None of these files exist yet — they're
 * later stories in this epic — but the resolution logic is correct today
 * and will "just work" once they land. */
const BUILTIN_ADAPTERS = {
  multica: 'multica.mjs',
  pantheon: 'pantheon.mjs',
  linear: 'linear.mjs',
  jira: 'jira.mjs'
};

/**
 * Accepts either a bare string (`'multica'`, `'./my-adapter.mjs'`) or an
 * object `{ adapter: <either of the above> }`, and returns the bare string,
 * or `undefined` if nothing is actually configured.
 *
 * The bare string is the PRIMARY shape: it's what loadAdapter/
 * resolveAdapterPath operate on internally, and it's the simplest possible
 * value a workspace config file can hold (`adapter: multica` in YAML today
 * literally parses to a bare string). The `{adapter: ...}` object shape is
 * accepted for forward compatibility with a workspace config block that
 * wants to carry adapter-specific options alongside the name (e.g.
 * `{adapter: 'jira', base_url: '...'}`) — this ABI layer only ever reads
 * the `.adapter` field out of it; any sibling fields are the adapter's own
 * concern, not this module's.
 */
export function normalizeAdapterConfig(config) {
  if (typeof config === 'string') {
    return config.trim() === '' ? undefined : config;
  }
  if (config && typeof config === 'object' && typeof config.adapter === 'string') {
    return normalizeAdapterConfig(config.adapter);
  }
  return undefined;
}

/**
 * Pure, synchronous, no I/O: resolves a config value (bare string or
 * `{adapter}`) to an ABSOLUTE filesystem path for the module it names, or
 * throws a clear `AdapterError(INVALID_ADAPTER_CONFIG, ...)` if it names
 * neither a built-in adapter nor something path-shaped.
 *
 * Exported specifically so the path-resolution logic (built-in name ->
 * lib/adapters/<name>.mjs, matching lib/provision.mjs's
 * CANONICAL_WORKFLOWS_DIR precedent for import.meta.url-relative
 * resolution) can be tested directly, without needing a real dynamic
 * import of a not-yet-built adapter file.
 *
 * Path-shaped detection: a config value containing '/' (covers both
 * './relative.mjs' and 'nested/relative.mjs') OR for which
 * `path.isAbsolute()` is true (covers '/abs/path.mjs' — already caught by
 * the '/' check on POSIX, but kept explicit for clarity and for platforms
 * where an absolute path might not contain '/'). Relative paths are
 * resolved against `process.cwd()` (the operator's shell cwd at the moment
 * Vulcan runs), NOT this file's own directory — a custom adapter is
 * user-supplied code living in the CONSUMER's project, not in Vulcan's own
 * package tree, so cwd-relative is the intuitive resolution base (the same
 * way a CLI tool's `--config ./foo.js` flag is normally cwd-relative).
 */
export function resolveAdapterPath(config) {
  const name = normalizeAdapterConfig(config);
  if (!name) {
    throw new AdapterError(
      INVALID_ADAPTER_CONFIG,
      `resolveAdapterPath: no adapter configured (received ${JSON.stringify(config)})`
    );
  }

  if (Object.prototype.hasOwnProperty.call(BUILTIN_ADAPTERS, name)) {
    return path.join(THIS_DIR, BUILTIN_ADAPTERS[name]);
  }

  if (name.includes('/') || path.isAbsolute(name)) {
    return path.resolve(process.cwd(), name);
  }

  throw new AdapterError(
    INVALID_ADAPTER_CONFIG,
    `resolveAdapterPath: "${name}" is not a built-in adapter (one of ` +
      `${Object.keys(BUILTIN_ADAPTERS).join(', ')}) and is not a filesystem path. ` +
      `Use a built-in name, or a path containing "/" to load a custom adapter module.`
  );
}

/** Per-process cache of loaded adapter modules, keyed by the resolved
 * absolute path. A simple Map is sufficient here — unlike Hive's
 * SHA1-of-multiple-fields cache key (which has to account for per-tenant
 * state_dir), Vulcan's adapters have no multi-tenant state to fold into the
 * key, so the resolved module path alone uniquely identifies "which module
 * is this". Caches the in-flight import PROMISE (not just the resolved
 * module) so two concurrent loadAdapter() calls for the same adapter before
 * the first import settles still share one dynamic import, not two. */
const adapterModuleCache = new Map();

/**
 * Resolves `config` (bare adapter name, filesystem path, or `{adapter}`)
 * to its adapter module, dynamically importing it on first use and
 * returning the cached module on every subsequent call for the same
 * resolved path. Throws `AdapterError(INVALID_ADAPTER_CONFIG, ...)`
 * (synchronously, via the returned rejected promise, since this function is
 * async) if `config` names neither a built-in adapter nor a filesystem
 * path.
 *
 * @param {string | {adapter: string}} config
 * @returns {Promise<WorkspaceAdapter>}
 */
export async function loadAdapter(config) {
  const resolvedPath = resolveAdapterPath(config);

  if (!adapterModuleCache.has(resolvedPath)) {
    adapterModuleCache.set(resolvedPath, import(pathToFileURL(resolvedPath).href));
  }

  return adapterModuleCache.get(resolvedPath);
}

// ---------------------------------------------------------------------------
// capabilities() validation
// ---------------------------------------------------------------------------

/**
 * Validates that `response` is a well-formed CapabilitiesResponse
 * (`{abi_version: 1, supported_methods: string[]}`). Returns `response`
 * unchanged when valid; throws `AdapterError(INTERNAL_ERROR, ...)`
 * otherwise.
 *
 * INTERNAL_ERROR (not INVALID_ADAPTER_CONFIG) is the right code here: by
 * the time this runs, `config` already resolved to a real, loadable
 * adapter module — the module ITSELF is violating its half of the ABI
 * contract (returning a malformed capabilities() response), which is an
 * internal-consistency failure of the adapter layer, not a caller/config
 * mistake.
 */
export function validateCapabilities(response) {
  if (!response || typeof response !== 'object') {
    throw new AdapterError(
      INTERNAL_ERROR,
      `validateCapabilities: capabilities() must resolve to an object, got ${JSON.stringify(response)}`
    );
  }
  if (response.abi_version !== 1) {
    throw new AdapterError(
      INTERNAL_ERROR,
      `validateCapabilities: capabilities() must resolve to {abi_version: 1, ...}, got abi_version=${JSON.stringify(response.abi_version)}`
    );
  }
  if (
    !Array.isArray(response.supported_methods) ||
    !response.supported_methods.every((m) => typeof m === 'string')
  ) {
    throw new AdapterError(
      INTERNAL_ERROR,
      'validateCapabilities: capabilities() must resolve to {supported_methods: string[], ...}'
    );
  }
  return response;
}

/**
 * Loads `adapterConfig`, calls its mandatory first `capabilities()` method,
 * validates the response shape (see validateCapabilities above — a
 * malformed response is a clear AdapterError, never silently accepted),
 * and returns it. This is the ABI's documented entry point for "the loader
 * validates capabilities() before any other method is trusted": call this
 * before calling anything else on an adapter you haven't talked to yet.
 *
 * @param {string | {adapter: string}} adapterConfig
 * @returns {Promise<CapabilitiesResponse>}
 */
export async function getCapabilities(adapterConfig) {
  const mod = await loadAdapter(adapterConfig);
  const response = await mod.dispatch({ method: 'capabilities' });
  return validateCapabilities(response);
}

// ---------------------------------------------------------------------------
// dispatchWithGate — gate_mode semantics
// ---------------------------------------------------------------------------

// Tracks whether the one-time "no adapter configured" warning has already
// fired this process. A single process-wide flag (not a Set of contexts)
// is a deliberate simplification: Vulcan today has exactly one workspace
// adapter slot per process invocation, so there is no per-context identity
// to key a Set by yet. If a future story adds multiple concurrently-gated
// adapter contexts in one process, this can grow into a Set keyed by
// whatever identifies a "context" then — no consumer of dispatchWithGate
// needs to change for that.
let hasWarnedNoAdapter = false;

/**
 * Implements gate_mode semantics for "no adapter is configured at all".
 *
 * - `adapterConfig` falsy (undefined/null/''/{}) -> nothing is configured:
 *   - gateMode 'warning': resolves to `{ok: false, code: NO_ADAPTER}`,
 *     logging a one-time (per process) console warning instead of
 *     throwing, so a workspace command degrades gracefully when no tracker
 *     adapter has been set up yet.
 *   - gateMode 'hard': throws `AdapterError(NO_ADAPTER, ...)` — the caller
 *     has opted into treating a missing adapter as fatal.
 * - `adapterConfig` set -> loads it via loadAdapter() and calls its
 *   dispatch(req). gate_mode governs ONLY the "nothing configured" case
 *   above; any AdapterError the adapter itself throws (NOT_FOUND,
 *   AUTH_FAILURE, RATE_LIMIT, UNKNOWN_METHOD, OPERATION_UNSUPPORTED, or
 *   anything else) propagates unchanged — gate_mode doesn't reinterpret or
 *   swallow adapter-level failures, only the total-absence-of-an-adapter
 *   case.
 *
 * @param {string | {adapter: string} | undefined | null} adapterConfig
 * @param {AdapterRequest} req
 * @param {'warning' | 'hard'} gateMode
 */
export async function dispatchWithGate(adapterConfig, req, gateMode) {
  const name = normalizeAdapterConfig(adapterConfig);

  if (!name) {
    if (gateMode === 'hard') {
      throw new AdapterError(
        NO_ADAPTER,
        'dispatchWithGate: no adapter is configured and gate_mode is "hard"; refusing to proceed.'
      );
    }
    if (!hasWarnedNoAdapter) {
      hasWarnedNoAdapter = true;
      console.warn(
        'vulcan: no tracker/Pantheon adapter is configured for this workspace; ' +
          'skipping (gate_mode: "warning"). Set gate_mode: "hard" to fail instead, ' +
          'or configure an adapter to stop seeing this warning.'
      );
    }
    return { ok: false, code: NO_ADAPTER };
  }

  const adapter = await loadAdapter(adapterConfig);
  return adapter.dispatch(req);
}
