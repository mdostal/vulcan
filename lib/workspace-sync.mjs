// lib/workspace-sync.mjs — the one real implementation of "sync every
// project in a workspace to a tracker/Pantheon adapter", shared between
// bin/vulcan.mjs's `workspace sync` command and server/index.mjs's
// `POST /workspaces/:id/sync` route.
//
// Extracted out of bin/vulcan.mjs (where this loop originally lived inline
// in the `workspace` switch-case) rather than imported from bin/vulcan.mjs
// directly: bin/vulcan.mjs's top-level code (`main().catch(...)` at the
// bottom of the file) runs unconditionally on import, with no
// `import.meta.url === file://process.argv[1]` entrypoint guard — unlike
// server/index.mjs's own guard around its `app.listen()` call. Importing
// bin/vulcan.mjs from server/index.mjs would therefore kick off a real CLI
// run (argv parsing, process.exit on a bad/no subcommand) as a side effect
// of merely loading the HTTP server module. A standalone lib module is the
// safe, import-clean home for this logic; both bin/vulcan.mjs and
// server/index.mjs import it, so there is exactly one sync loop to
// maintain, not two copies that can drift.
//
// This module intentionally owns ONLY the adapter-resolution + per-project
// dispatch loop — not workspaces.yaml file I/O (bin/vulcan.mjs and
// server/index.mjs each read/write that file their own way already: the CLI
// via readWorkspacesFile/writeWorkspacesFile against resolvePaths().workspacesFile,
// the server via the same pair scoped to its own resolved workspacesFile) and not the
// checklist.has_adapters update (both callers already have direct access to
// lib/workspace.mjs's setWorkspaceChecklistField and their own manifest
// text/write helpers — reusing that pure function directly is simpler than
// this module reaching back into either caller's file-handling).
import { loadAdapter } from './adapters/base.mjs';

/**
 * Syncs every project (repo slug) in `entry.projects` to the adapter named
 * by `adapterConfig` (a built-in name or a filesystem path — see
 * lib/adapters/base.mjs's loadAdapter/resolveAdapterPath), calling that
 * adapter's `syncProject` method once per project.
 *
 * loadAdapter's own AdapterError (unknown built-in name, not a filesystem
 * path either — see resolveAdapterPath) is intentionally left to propagate
 * UNCAUGHT: it happens once, before any per-project work starts, and both
 * callers want to handle it distinctly (the CLI calls die(e.message); the
 * server replies 400 with e.message) rather than have it folded into the
 * per-project results array below.
 *
 * Each per-project `syncProject` call, by contrast, is wrapped in its own
 * try/catch — a single project's failure is caught and recorded, never
 * allowed to stop the rest of the workspace's projects from being attempted
 * (continue-past-failure, mirroring lib/adapters/pantheon-reconcile.mjs's
 * runReconcile()).
 *
 * @param {{projects?: string[]}} entry - a workspace entry (from
 *   lib/workspace.mjs's getWorkspace), as returned by the manifest — only
 *   `.projects` is read.
 * @param {string} workspaceId - the workspace id, passed through to each
 *   syncProject call's params (adapters may use it to scope/namespace).
 * @param {string | {adapter: string}} adapterConfig - resolved via
 *   loadAdapter (built-in name, filesystem path, or `{adapter: <either>}`).
 * @param {object} [extraParams] - adapter-specific params passed through
 *   as-is alongside `workspaceId`/`repoSlug` (e.g. pantheonHome, workspace —
 *   an adapter that doesn't need a given param simply ignores it).
 * @returns {Promise<Array<{repoSlug: string, ok: boolean, result?: any, error?: string}>>}
 */
export async function syncWorkspaceProjects(entry, workspaceId, adapterConfig, extraParams = {}) {
  const adapter = await loadAdapter(adapterConfig);

  const projects = Array.isArray(entry?.projects) ? entry.projects : [];
  const results = [];
  for (const repoSlug of projects) {
    try {
      const result = await adapter.dispatch({
        method: 'syncProject',
        params: { workspaceId, repoSlug, ...extraParams }
      });
      results.push({ repoSlug, ok: true, result });
    } catch (e) {
      results.push({ repoSlug, ok: false, error: e.message });
    }
  }
  return results;
}
