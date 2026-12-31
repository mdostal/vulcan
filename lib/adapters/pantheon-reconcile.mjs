#!/usr/bin/env node
// lib/adapters/pantheon-reconcile.mjs — a standalone, periodic wrapper
// around lib/adapters/pantheon.mjs's dispatch({method:'syncProject'}).
//
// ONE ABI, TWO CALLING PATTERNS: this script does NOT fork or reimplement
// any of pantheon.mjs's registration logic. For every project in every
// workspace, it calls the SAME dispatch() function a direct request/
// response caller would call, with the SAME method name and params shape
// ({method:'syncProject', params:{repoSlug, pantheonHome, workspaceId}}).
// There is no hidden state anywhere that distinguishes "called directly"
// from "called from this reconcile loop" — see test/adapters/
// pantheon-reconcile.test.mjs's direct-call-vs-reconcile-triggered parity
// test for the proof.
//
// DIFF-AND-REPAIR SHAPE: mirrors pantheon-v2's own
// core/plugins/god-project-reconciler.ts (a different repo on this
// machine, read-only reference) — iterate every candidate item, try to
// reconcile it, and on a per-item failure LOG AND CONTINUE rather than
// aborting the whole run. Unlike that reconciler (which returns void and
// only logs), runReconcile() here also returns a structured summary so a
// human or a future scheduler can see exactly what happened, per this
// story's own acceptance criteria.
//
// TESTABLE-FUNCTION-PLUS-CLI-ENTRYPOINT SPLIT: runReconcile() itself takes
// no file-I/O dependency at all (it's handed an already-parsed `workspaces`
// array plus an injectable `run`/`dispatch`), so tests exercise it with a
// plain fixture and a fake run()/dispatch(), no real workspaces.yaml or
// pantheon-v2 checkout anywhere. The `if (import.meta.url === ...)` guard
// below is the one place this module touches the real filesystem: it reads
// the real workspaces.yaml (lib/workspace.mjs's own listWorkspaces(),
// same file-read pattern bin/vulcan.mjs's `workspace` subcommands already
// established for that exact file) and calls runReconcile() with the real
// pantheon.mjs dispatch + lib/exec.mjs run().
import fs from 'node:fs';
import { listWorkspaces } from '../workspace.mjs';
import { resolvePaths } from '../provision.mjs';
import { run as defaultRun } from '../exec.mjs';
import { dispatch as pantheonDispatch } from './pantheon.mjs';

/**
 * For every workspace in `workspaces`, for every repo slug in that
 * workspace's `projects` list, calls `dispatch({method:'syncProject', ...})`
 * (defaulting to the real Pantheon adapter's dispatch — see the module
 * header for why this must be the SAME function a direct caller uses, never
 * a forked copy). Logs (console.warn) and CONTINUES past any single
 * project's failure — one bad project must never block reconciling the
 * rest, mirroring god-project-reconciler.ts's own per-god continue-past-
 * failure behavior.
 *
 * Always resolves (never rejects) with a summary of every project attempted
 * — partial failures are reported in the return value, not thrown. The CLI
 * entrypoint below always exits 0 for the same reason: this is a periodic
 * maintenance script, not a fatal CI-breaking check.
 *
 * @param {{
 *   workspaces: Array<{id?: string, projects?: string[]}>,
 *   pantheonHome: string,
 *   run?: Function,
 *   dispatch?: (req: object, opts?: {run?: Function}) => Promise<any>
 * }} opts
 * @returns {Promise<{summary: Array<{workspaceId: (string|undefined), repoSlug: string, ok: boolean, error?: string, result?: any}>}>}
 */
export async function runReconcile({ workspaces = [], pantheonHome, run = defaultRun, dispatch = pantheonDispatch } = {}) {
  const summary = [];

  for (const workspace of workspaces) {
    const projects = Array.isArray(workspace?.projects) ? workspace.projects : [];
    for (const repoSlug of projects) {
      try {
        const result = await dispatch(
          {
            method: 'syncProject',
            params: { workspaceId: workspace.id, repoSlug, pantheonHome }
          },
          { run }
        );
        summary.push({ workspaceId: workspace.id, repoSlug, ok: true, result });
      } catch (e) {
        console.warn(
          `vulcan pantheon-reconcile: failed to sync "${repoSlug}" (workspace "${workspace.id}"): ${e.message}`
        );
        summary.push({ workspaceId: workspace.id, repoSlug, ok: false, error: e.message });
      }
    }
  }

  return { summary };
}

/** Read the real workspaces.yaml, located via resolvePaths()
 * (VULCAN_WORKSPACES_FILE / VULCAN_META_REPO / VULCAN_CODE_ROOT, PANT-1316).
 * A missing file degrades to '' — same degrade-safe pattern
 * bin/vulcan.mjs's own readWorkspacesFile() and every lib/workspace.mjs read
 * already establish. */
function readWorkspacesFile() {
  try {
    return fs.readFileSync(resolvePaths().workspacesFile, 'utf8');
  } catch {
    return '';
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const pantheonHome = process.env.VULCAN_PANTHEON_HOME;
  const workspaces = listWorkspaces(readWorkspacesFile());
  const { summary } = await runReconcile({ workspaces, pantheonHome });

  console.log(JSON.stringify({ summary }, null, 2));

  const failures = summary.filter((s) => !s.ok);
  if (failures.length > 0) {
    console.warn(
      `vulcan pantheon-reconcile: ${failures.length}/${summary.length} project(s) failed to sync (see summary above). ` +
        `Continuing — this is a periodic maintenance script, not a fatal check.`
    );
  }
  // Always exit 0 (see runReconcile's own doc comment above): partial
  // failures are reported in the summary, never treated as fatal here.
  process.exit(0);
}
