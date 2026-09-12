// lib/multica-workspace.mjs — resolves a Multica workspace name/slug/id into
// the real `--workspace-id <uuid>` flag pair every other multica-project/
// agent CLI call needs.
//
// REAL BUG FOUND 2026-09-12 (Firefly Events onboarding): both lib/provision.mjs
// and lib/adapters/multica.mjs shelled out to `multica project create/list
// --workspace <value>` -- a flag that does not exist on the real CLI at all
// (confirmed via `multica project list --help`/`multica project create --help`).
// Workspace targeting is a GLOBAL, inherited flag -- `--workspace-id <uuid>` --
// and it requires a real UUID, not a name/slug (confirmed live: `--workspace-id
// firefly-events` fails "invalid workspace_id"; the real UUID works).
// provision.mjs additionally defaulted an unresolved workspace override to the
// *profile* name (`workspace || profile`) -- a profile and a workspace are
// different things; a profile has its own stored default workspace, so the
// correct behavior when no explicit override is given is to pass no
// --workspace-id at all and let the CLI fall back to that default.
// SECOND real, systemic bug found in the same investigation: every multica
// project/agent call in this codebase (except register-multica's own `repo
// add`/`repo list`) was ALSO missing --profile entirely -- confirmed live,
// the real CLI rejects a profile-less call outright ("No server configured.
// Run 'multica setup' first."), even though process.env is inherited
// correctly. 'dostal' matches this codebase's own existing hardcoded
// default (lib/provision.mjs's `profile = opts.profile || 'dostal'').
export function profileArgs(profile = 'dostal') {
  return profile ? ['--profile', profile] : [];
}

export function resolveWorkspaceId(run, nameOrSlugOrId, profile = 'dostal') {
  if (!nameOrSlugOrId) return { ok: true, id: undefined };
  const r = run('multica', ['workspace', 'list', '--output', 'json', ...profileArgs(profile)]);
  if (r.code !== 0) {
    return { ok: false, error: (r.stderr || r.stdout || 'multica workspace list failed').trim().slice(0, 300) };
  }
  let workspaces;
  try {
    workspaces = JSON.parse(r.stdout || '[]');
  } catch {
    return { ok: false, error: 'multica workspace list returned invalid JSON' };
  }
  const needle = String(nameOrSlugOrId).toLowerCase();
  const match = (workspaces || []).find(
    (w) => w && (w.id === nameOrSlugOrId || String(w.slug || '').toLowerCase() === needle || String(w.name || '').toLowerCase() === needle)
  );
  if (!match) {
    return { ok: false, error: `workspace "${nameOrSlugOrId}" not found (checked id/slug/name against multica workspace list)` };
  }
  return { ok: true, id: match.id };
}

/** `[]` when id is undefined (let the CLI use its own default-workspace
 * resolution), else the real `--workspace-id <uuid>` flag pair to splice
 * into any multica CLI args array. */
export function workspaceIdArgs(id) {
  return id ? ['--workspace-id', id] : [];
}
