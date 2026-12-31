// dispatch-and-defer — the shared primitive for "Vulcan needs a creative/content
// decision it must never make itself." It dispatches a real task to a Multica
// agent (via the injected run(), same shell-out pattern as lib/provision.mjs's
// register-multica step) and files the eventual choice as a real Consus
// decision (via the injected runHttp()) for a human to resolve.
//
// This is deliberately deferred infrastructure, not a poll loop: step 2 files
// the decision with whatever options decisionSpec carries (a placeholder array
// is fine when the dispatched task hasn't resolved yet). A caller that wants
// the resolved options re-invokes with an updated decisionSpec once the
// Multica task completes — see the story's idempotency note.
import { run as defaultRun, runHttp as defaultRunHttp } from './exec.mjs';
import { workspaceIdArgs, profileArgs } from './multica-workspace.mjs';
import { CORE_API_ROUTES, coreApiUrl, redact, resolveCoreApiConfig } from './core-api.mjs';

/** Best-effort task id extraction from `multica issue create` stdout. */
function extractTaskId(stdout = '') {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed.id ?? parsed.taskId ?? parsed.task_id ?? undefined;
  } catch {
    return trimmed;
  }
}

/**
 * Dispatch a real Multica task for `taskBrief`, then file the result as a real
 * Consus decision described by `decisionSpec`.
 *
 * @param {object} args
 * @param {{title?: string, body?: string, description?: string}} args.taskBrief
 * @param {{decision_type?: string, title?: string, options?: any[]}} args.decisionSpec
 * @param {string} [args.profile] - multica --profile to target (omitted when unset)
 * @param {string} [args.workspaceId] - resolved workspace UUID for --workspace-id (omitted when unset)
 * @param {typeof defaultRun} [args.run] - injectable CLI runner (tests: fake)
 * @param {typeof defaultRunHttp} [args.runHttp] - injectable HTTP runner (tests: fake)
 * @returns {Promise<
 *   | { ok: true, decisionId: any, decisionUrl: any, taskId: any }
 *   | { ok: false, error: string, stage: 'config' }
 *   | { ok: false, error: string, stage: 'dispatch' }
 *   | { ok: false, error: string, stage: 'decision', taskId: any }
 * >}
 */
export async function dispatchAndDefer({
  taskBrief = {},
  decisionSpec = {},
  profile,
  workspaceId,
  run = defaultRun,
  runHttp = defaultRunHttp,
  env = process.env
} = {}) {
  // --- Step 0: core-api config before any side effect -----------------------
  // PANT-3788: the config used to be read after `multica issue create`, so a
  // run without a caller token left a stray ticket behind, and another one on
  // every rerun. Nothing is created until the decision can be filed.
  const coreApi = resolveCoreApiConfig(env, { run });
  if (!coreApi.ok) {
    return { ok: false, error: coreApi.error, stage: 'config' };
  }

  // --- Step 1: dispatch a real Multica task ---------------------------------
  const title = taskBrief.title || '';
  const body = taskBrief.body || taskBrief.description || '';
  // REAL BUG FIXED 2026-09-28 (PANT-891): this used to pass `--body`, which is
  // not a flag of `multica issue create` at all (real flags: --description,
  // --description-file, --description-stdin), so every dispatch with a body
  // failed. --description is a single argv element (execFileSync, no shell),
  // so multi-line bodies pass through intact; --description-file is avoided
  // because the CLI rejects paths outside the cwd without an extra opt-in.
  // Profile/workspace targeting mirrors every other multica call in
  // lib/provision.mjs (see lib/multica-workspace.mjs).
  const issueArgs = ['issue', 'create', ...workspaceIdArgs(workspaceId), '--title', title];
  if (body) issueArgs.push('--description', body);
  if (profile) issueArgs.push(...profileArgs(profile));

  const dispatchResult = run('multica', issueArgs);
  if (dispatchResult.code !== 0) {
    return {
      ok: false,
      error: (dispatchResult.stderr || dispatchResult.stdout || 'multica issue create failed')
        .trim()
        .slice(0, 500),
      stage: 'dispatch'
    };
  }

  const taskId = extractTaskId(dispatchResult.stdout);

  // --- Step 2: file a real Consus decision via Pantheon core-api ------------
  const decisionBody = {
    decision_type: decisionSpec.decision_type || 'choose',
    title: decisionSpec.title,
    options: decisionSpec.options || [],
    task_id: taskId
  };

  const decisionResult = await runHttp('POST', coreApiUrl(coreApi.baseUrl, CORE_API_ROUTES.CONSUS_DECISIONS), {
    headers: coreApi.headers,
    body: decisionBody
  });

  if (decisionResult.code < 200 || decisionResult.code >= 300) {
    const raw = decisionResult.stderr || decisionResult.stdout || `HTTP ${decisionResult.code}`;
    return {
      ok: false,
      error: redact(`consus decision create failed: ${raw}`, coreApi.token).slice(0, 500),
      stage: 'decision',
      taskId
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(decisionResult.stdout || '');
  } catch {
    return {
      ok: false,
      error: 'consus decision create returned a schema mismatch: response body was not valid JSON',
      stage: 'decision',
      taskId
    };
  }

  if (!parsed || typeof parsed !== 'object' || parsed.id === undefined || parsed.url === undefined) {
    return {
      ok: false,
      error: 'consus decision create returned a schema mismatch: expected { id, url } in response body',
      stage: 'decision',
      taskId
    };
  }

  return {
    ok: true,
    decisionId: parsed.id,
    decisionUrl: parsed.url,
    taskId
  };
}
