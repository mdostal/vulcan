// lib/adapters/multica.mjs — the Multica WorkspaceAdapter (see
// lib/adapters/base.mjs for the shared ABI this conforms to).
//
// Request/response only, no periodic behavior: every method here shells out
// once via the injected `run()` and returns. There is nothing here that
// polls or reconciles on a timer — that's the Pantheon adapter's job
// (`reconcile_capable`, a later story), not this one's.
//
// COMMAND SHAPE: mirrors lib/provision.mjs's create-multica-project step —
// resolve the caller's workspace name/slug to a real uuid (see
// lib/multica-workspace.mjs), then `multica project create --workspace-id
// <uuid> --title <name>` / `multica project list --workspace-id <uuid>
// --output json`. REAL BUG FIXED 2026-09-12 (Firefly Events onboarding):
// this used to shell out to `--workspace <name>` directly, a flag that does
// not exist on the real CLI at all — see lib/multica-workspace.mjs's header
// comment for the full story.
//
// INJECTION SHAPE: base.mjs's WorkspaceAdapter contract is fixed —
// `dispatch(req)`, a single AdapterRequest argument — so `dispatch` itself
// must remain the module's primary export, callable with just `req` (that's
// exactly how loadAdapter()/dispatchWithGate() call it in production, via a
// real `import()`). To stay testable without a real `multica` CLI on PATH,
// `dispatch` accepts an OPTIONAL second, opts-bag argument carrying `run` —
// same property name every other injectable-run() function in this codebase
// uses (lib/provision.mjs's probeState/provision, lib/dispatch.mjs's
// dispatchAndDefer), just split across two positional args instead of one
// mixed bag, since AdapterRequest's shape ({method, params}) isn't ours to
// change. Production callers never pass this second argument (defaulting to
// the real lib/exec.mjs `run`); tests import this module directly and pass
// `dispatch(req, { run: fakeRun })`. A factory (`createMulticaAdapter({run})
// -> {dispatch}`) was considered and rejected: it would mean the module's
// primary export is no longer a bare `dispatch` function, forcing an
// awkward `export const dispatch = createMulticaAdapter().dispatch` shim
// just to satisfy loadAdapter's contract for zero real benefit here (this
// adapter carries no other per-instance state worth a factory).
import { run as defaultRun } from '../exec.mjs';
import { extractMulticaProjectId, parseSlug } from '../provision.mjs';
import { resolveWorkspaceId, workspaceIdArgs, profileArgs } from '../multica-workspace.mjs';
import { AdapterError, AUTH_FAILURE, INTERNAL_ERROR, OPERATION_UNSUPPORTED } from './base.mjs';

export const ABI_VERSION = 1;

// No `reconcile_capable` flag here — that's the Pantheon adapter's own
// distinguishing feature (a later story), not this one's.
export const SUPPORTED_METHODS = ['createWorkspace', 'getWorkspace', 'syncProject'];

/** Heuristic: does this raw multica CLI stderr/stdout text look like an auth
 * problem (bad/expired token, missing credentials, permission denial) as
 * opposed to a generic failure? Best-effort only — anything that doesn't
 * match falls back to INTERNAL_ERROR, the general-purpose fallback code. */
function looksLikeAuthFailure(text = '') {
  return /\b401\b|\b403\b|unauthoriz|unauthentic|forbidden|permission denied|invalid (api[- ]?)?(key|token|credential)|not logged in|auth(entication)? failed/i.test(
    text
  );
}

/** Build an AdapterError from a failed run() result, carrying the REAL
 * stderr/stdout text in the message — never swallowed, never generic — with
 * the error code picked by looksLikeAuthFailure()'s heuristic. */
function cliFailure(context, r) {
  const raw = (r.stderr || r.stdout || '').trim() || 'multica CLI exited non-zero with no output';
  const code = looksLikeAuthFailure(raw) ? AUTH_FAILURE : INTERNAL_ERROR;
  return new AdapterError(code, `${context}: ${raw}`);
}

/** Parse `multica project list --output json` stdout into an array of
 * entries. Tolerant of both an array of bare name strings (the shape
 * lib/provision.mjs's own probeState()/hasMulticaProject check assumes,
 * e.g. `["newrepo"]`) and an array of richer objects (e.g.
 * `[{id, name}, ...]`) — the real multica CLI's exact output shape isn't
 * pinned down anywhere else in this codebase yet, so both are handled
 * rather than guessing wrong. Never throws: unparsable/non-array JSON
 * degrades to an empty list. */
function parseProjectList(stdout = '') {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** The bare project/repo name a list entry identifies, whether the entry is
 * a plain string or a richer object. */
function entryName(entry) {
  if (entry == null) return undefined;
  if (typeof entry === 'string') return entry;
  return entry.name ?? entry.repo ?? entry.slug;
}

/** The best available id for a list entry — same field-priority order as
 * extractMulticaProjectId() (id/projectId/project_id), falling back to the
 * entry's own name when it carries no separate id field (a bare-string
 * entry, or an object with no id — the name IS the only identifier multica
 * gave us). */
function entryId(entry) {
  if (entry == null) return undefined;
  if (typeof entry === 'string') return entry;
  return entry.id ?? entry.projectId ?? entry.project_id ?? entryName(entry);
}

/** Find the list entry matching `name` (a bare project/repo name, never a
 * full owner/repo slug) — either an exact match, or (for a string entry
 * that happens to carry a full slug, e.g. "mdostal/newrepo") a
 * slug-ends-with-/name match, mirroring probeState()'s own
 * normalizeSlug(...).includes(repo) tolerance for either shape. Returns
 * `null` (never `undefined`) when nothing matches — the ABI's documented
 * "not found" return value for getWorkspace. */
function findProject(projects, name) {
  if (!name) return null;
  const hit = projects.find((entry) => {
    const candidate = entryName(entry);
    if (typeof candidate !== 'string') return false;
    return candidate === name || candidate.endsWith(`/${name}`);
  });
  return hit ?? null;
}

/** Resolves `workspace` (a Vulcan-side name/slug) to a real Multica
 * workspace UUID via resolveWorkspaceId, throwing a real AdapterError if it
 * can't be resolved — every method below needs this before it can shell
 * out. See lib/multica-workspace.mjs's header comment for why this
 * resolution step exists at all (the CLI has no per-command --workspace
 * flag; targeting a non-default workspace requires the real UUID). */
function resolveOrThrow(run, workspace, profile) {
  const resolved = resolveWorkspaceId(run, workspace, profile);
  if (!resolved.ok) {
    // Same auth-vs-generic classification as cliFailure() below -- a `multica
    // workspace list` failure (e.g. an expired token) is exactly as much an
    // auth failure as any other multica CLI call failing the same way.
    const code = looksLikeAuthFailure(resolved.error) ? AUTH_FAILURE : INTERNAL_ERROR;
    throw new AdapterError(code, `multica adapter: ${resolved.error}`);
  }
  return resolved.id;
}

/** `multica project list --workspace-id <uuid> --output json`, parsed.
 * Throws a real AdapterError (see cliFailure) on a non-zero exit — this is
 * the one CLI surface every method below shares. */
function listProjects(run, workspace, profile) {
  const workspaceId = resolveOrThrow(run, workspace, profile);
  const r = run('multica', ['project', 'list', ...workspaceIdArgs(workspaceId), '--output', 'json', ...profileArgs(profile)]);
  if (r.code !== 0) {
    throw cliFailure('multica adapter: `multica project list` failed', r);
  }
  return parseProjectList(r.stdout);
}

/** `multica project create --workspace-id <uuid> --title <name>`, returning
 * the newly created project's id (via extractMulticaProjectId — reused
 * directly from lib/provision.mjs rather than reimplemented, per this
 * story's own reuse-don't-duplicate instruction). Throws a real
 * AdapterError on failure. */
function createProject(run, workspace, name, profile) {
  const workspaceId = resolveOrThrow(run, workspace, profile);
  const r = run('multica', ['project', 'create', ...workspaceIdArgs(workspaceId), '--title', name, ...profileArgs(profile)]);
  if (r.code !== 0) {
    throw cliFailure('multica adapter: `multica project create` failed', r);
  }
  return extractMulticaProjectId(r.stdout);
}

function requireParam(value, label) {
  if (!value) {
    throw new AdapterError(INTERNAL_ERROR, `multica adapter: missing required param "${label}"`);
  }
  return value;
}

/**
 * The Multica WorkspaceAdapter's dispatch(). See the module header comment
 * above for why `run` is threaded as an optional second argument rather than
 * folded into `req`.
 *
 * @param {{method: string, params?: object}} req
 * @param {{run?: typeof defaultRun}} [opts]
 */
export async function dispatch(req = {}, opts = {}) {
  const run = opts.run || defaultRun;
  const { method, params = {} } = req;

  switch (method) {
    case 'capabilities':
      return { abi_version: ABI_VERSION, supported_methods: SUPPORTED_METHODS };

    case 'createWorkspace': {
      const name = requireParam(params.name, 'name');
      const workspace = requireParam(params.workspace, 'workspace');
      const projectId = createProject(run, workspace, name, params.profile);
      return { ok: true, projectId };
    }

    case 'getWorkspace': {
      const workspace = requireParam(params.workspace, 'workspace');
      const projects = listProjects(run, workspace, params.profile);
      return findProject(projects, params.name);
    }

    case 'syncProject': {
      const workspace = requireParam(params.workspace || params.workspaceId, 'workspace');
      const repoSlug = requireParam(params.repoSlug, 'repoSlug');
      let name;
      try {
        ({ repo: name } = parseSlug(repoSlug));
      } catch (e) {
        throw new AdapterError(INTERNAL_ERROR, `multica adapter: invalid repoSlug "${repoSlug}": ${e.message}`);
      }

      const projects = listProjects(run, workspace, params.profile);
      const existing = findProject(projects, name);
      if (existing) {
        return { ok: true, alreadyExists: true, projectId: entryId(existing) };
      }

      const projectId = createProject(run, workspace, name, params.profile);
      return { ok: true, alreadyExists: false, projectId };
    }

    default:
      throw new AdapterError(
        OPERATION_UNSUPPORTED,
        `multica adapter: unsupported method "${method}" (supports: ${SUPPORTED_METHODS.join(', ')})`
      );
  }
}
