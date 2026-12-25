// lib/adapters/pantheon.mjs — the Pantheon WorkspaceAdapter (see
// lib/adapters/base.mjs for the shared ABI this conforms to).
//
// UNLIKE multica.mjs, this adapter IS reconcile_capable: its capabilities()
// response carries an extra `reconcile_capable: true` flag (multica.mjs
// deliberately omits it — see that module's own header comment) because a
// second, standalone script (lib/adapters/pantheon-reconcile.mjs) exists
// that periodically re-syncs every workspace's projects by calling this
// SAME dispatch()/syncProject, not a forked copy of its logic. One ABI, two
// calling patterns (direct request/response, and periodic-via-reconcile) —
// no hidden state anywhere distinguishes which call site is driving a given
// syncProject call.
//
// REUSE, NOT REIMPLEMENT: every method here wraps lib/provision.mjs's own
// register-gods-yaml logic rather than re-deriving pantheon-v2's
// branch/patch/push/PR cross-repo flow a second time:
//   - checkGodsYamlRegistered() — the read-only idempotency probe (does
//     pantheon-v2's gods.yaml, on its live working branch (PANT-3439), already have an
//     entry for this repo).
//   - registerGodsYaml() — the full write flow (re-check, adopt an existing
//     open PR if one's already up, or branch/patch/push/open a fresh PR).
//     This was extracted out of provision()'s own 'register-gods-yaml'
//     switch case (lib/provision.mjs) specifically so this adapter could
//     import and call the identical, already-hardened flow instead of
//     duplicating it — provision()'s switch case now calls the exact same
//     function and just layers its own meta-manifest bookkeeping on top.
// Neither function is duplicated here; both are exported directly by
// lib/provision.mjs already (registerGodsYaml newly so, for this story —
// same minimal-additive pattern the multica-adapter teammate used for
// extractMulticaProjectId).
//
// INJECTION SHAPE: same `dispatch(req, opts={})` shape as multica.mjs — see
// that module's own header comment for the full reasoning (opts.run is
// optional-injectable, defaulting to lib/exec.mjs's real run(); production
// callers never pass it).
import { run as defaultRun } from '../exec.mjs';
import {
  checkGodsYamlRegistered,
  registerGodsYaml,
  pantheonV2CheckoutPath,
  parseSlug
} from '../provision.mjs';
import { AdapterError, AUTH_FAILURE, INTERNAL_ERROR, OPERATION_UNSUPPORTED } from './base.mjs';

export const ABI_VERSION = 1;

export const SUPPORTED_METHODS = ['createWorkspace', 'getWorkspace', 'syncProject'];

/** Heuristic: does this raw git/gh stderr/stdout text look like an auth
 * problem (bad/expired token, missing credentials, permission denial) as
 * opposed to a generic failure? Same heuristic shape as multica.mjs's own
 * looksLikeAuthFailure — duplicated rather than imported (it's a trivial,
 * dependency-free one-liner and multica.mjs doesn't export it), matching
 * this codebase's own established precedent for small single-purpose
 * heuristics (e.g. lib/provision.mjs's private redact()). */
function looksLikeAuthFailure(text = '') {
  return /\b401\b|\b403\b|unauthoriz|unauthentic|forbidden|permission denied|invalid (api[- ]?)?(key|token|credential)|not logged in|auth(entication)? failed/i.test(
    text
  );
}

/** Build an AdapterError from a failed registerGodsYaml()/
 * checkGodsYamlRegistered() result, carrying the REAL underlying detail
 * text in the message — never swallowed, never genericized away — with the
 * error code picked by looksLikeAuthFailure()'s heuristic. */
function registrationFailure(detail) {
  const code = looksLikeAuthFailure(detail) ? AUTH_FAILURE : INTERNAL_ERROR;
  return new AdapterError(code, detail);
}

function requireParam(value, label) {
  if (!value) {
    throw new AdapterError(INTERNAL_ERROR, `pantheon adapter: missing required param "${label}"`);
  }
  return value;
}

/** Parse repoSlug into its {slug, repo} parts, surfacing a clear
 * AdapterError (INTERNAL_ERROR — a caller/config mistake, not a real ABI
 * outcome) rather than letting parseSlug's own raw Error escape. */
function parseRepoSlug(repoSlug) {
  try {
    return parseSlug(repoSlug);
  } catch (e) {
    throw new AdapterError(INTERNAL_ERROR, `pantheon adapter: invalid repoSlug "${repoSlug}": ${e.message}`);
  }
}

/** The register-gods-yaml write flow (checkGodsYamlRegistered's re-check +
 * registerGodsYaml's adopt-or-open-PR flow), reused directly for both
 * createWorkspace and syncProject's "not yet registered" branch. Throws a
 * real AdapterError (never swallowed) on any underlying failure. */
function registerRepo(run, pantheonHome, repoSlug, { phase, shape } = {}) {
  const { slug, repo } = parseRepoSlug(repoSlug);
  const pantheonV2Path = pantheonV2CheckoutPath(pantheonHome);
  const result = registerGodsYaml(run, { pantheonV2Path, repo, slug, phase, shape });
  if (!result.ok) {
    throw registrationFailure(result.detail);
  }
  return {
    ok: true,
    alreadyExists: !!result.alreadyRegistered,
    adopted: !!result.adopted,
    prUrl: result.prUrl,
    detail: result.detail
  };
}

/**
 * The Pantheon WorkspaceAdapter's dispatch(). See the module header comment
 * above for why `run` is threaded as an optional second argument rather than
 * folded into `req` — same shape as lib/adapters/multica.mjs's dispatch().
 *
 * @param {{method: string, params?: object}} req
 * @param {{run?: typeof defaultRun}} [opts]
 */
export async function dispatch(req = {}, opts = {}) {
  const run = opts.run || defaultRun;
  const { method, params = {} } = req;

  switch (method) {
    case 'capabilities':
      return {
        abi_version: ABI_VERSION,
        supported_methods: SUPPORTED_METHODS,
        // This adapter's own distinguishing signal (see module header) —
        // multica.mjs's capabilities() response deliberately has no such
        // flag.
        reconcile_capable: true
      };

    case 'createWorkspace': {
      const pantheonHome = requireParam(params.pantheonHome, 'pantheonHome');
      const repoSlug = requireParam(params.repoSlug, 'repoSlug');
      return registerRepo(run, pantheonHome, repoSlug, {
        phase: params.phase,
        shape: params.shape
      });
    }

    case 'getWorkspace': {
      const pantheonHome = requireParam(params.pantheonHome, 'pantheonHome');
      const repoSlug = requireParam(params.repoSlug, 'repoSlug');
      const { slug, repo } = parseRepoSlug(repoSlug);
      const pantheonV2Path = pantheonV2CheckoutPath(pantheonHome);
      const check = checkGodsYamlRegistered(run, pantheonV2Path, repo, slug);
      if (!check.ok) {
        throw registrationFailure(check.error);
      }
      if (!check.hasEntry) return null;
      return {
        repoSlug,
        repo,
        registered: true,
        defaultBranch: check.defaultBranch,
        baseBranch: check.baseBranch
      };
    }

    case 'syncProject': {
      const pantheonHome = requireParam(params.pantheonHome, 'pantheonHome');
      const repoSlug = requireParam(params.repoSlug, 'repoSlug');
      const { slug, repo } = parseRepoSlug(repoSlug);
      const pantheonV2Path = pantheonV2CheckoutPath(pantheonHome);

      // getWorkspace-equivalent check first...
      const check = checkGodsYamlRegistered(run, pantheonV2Path, repo, slug);
      if (!check.ok) {
        throw registrationFailure(check.error);
      }
      if (check.hasEntry) {
        return { ok: true, alreadyExists: true };
      }

      // ...createWorkspace-equivalent registration if missing.
      return registerRepo(run, pantheonHome, repoSlug, {
        phase: params.phase,
        shape: params.shape
      });
    }

    default:
      throw new AdapterError(
        OPERATION_UNSUPPORTED,
        `pantheon adapter: unsupported method "${method}" (supports: ${SUPPORTED_METHODS.join(', ')})`
      );
  }
}
