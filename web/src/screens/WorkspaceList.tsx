// d-02: the first real dashboard screen. On mount, fetches every workspace
// via api.ts's listWorkspaces() and renders it (id, name, and a checklist
// completion summary — cheap to derive from the Workspace shape api.ts
// already types, so it's included rather than deferred). Includes a create
// form (id + required, name required, description optional) that calls
// api.ts's createWorkspace() on submit.
//
// Refetch vs. optimistic update: this uses an OPTIMISTIC APPEND, not a
// refetch. POST /workspaces's 201 response body is the full created
// Workspace record (see api.ts's createWorkspace() return type) — there's
// nothing a second GET /workspaces would tell us that the POST response
// doesn't already have, so appending the returned record avoids a
// redundant round trip. If a future story needs the list to reflect
// concurrent changes from other operators, that's the point to switch this
// to a refetch instead.
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { createWorkspace, listWorkspaces, type Workspace } from '../api';

/** Cheap "N/4 complete" summary from computeWorkspaceChecklist()'s four
 *  fields (api.ts's Checklist type) — not a full checklist breakdown, just
 *  enough for an operator to eyeball progress at a glance in the list. */
function checklistSummary(workspace: Workspace): string {
  const statuses = Object.values(workspace.checklist);
  const done = statuses.filter((status) => status === 'done').length;
  return `${done}/${statuses.length} complete`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function WorkspaceList() {
  // `null` = "fetch in flight" (loading state); `[]` once resolved is the
  // real empty state, distinct from "hasn't loaded yet".
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listWorkspaces()
      .then((result) => {
        if (!cancelled) setWorkspaces(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreateError(null);
    setSubmitting(true);
    try {
      const created = await createWorkspace(id, name, description.trim() ? description : undefined);
      setWorkspaces((prev) => (prev ? [...prev, created] : [created]));
      // Happy path only: clear the form for the next entry. On failure the
      // catch branch below leaves id/name/description untouched so the
      // operator isn't stuck retyping everything after e.g. a duplicate id.
      setId('');
      setName('');
      setDescription('');
    } catch (err) {
      setCreateError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section>
      <h1>Workspaces</h1>

      {loadError && <p role="alert">Failed to load workspaces: {loadError}</p>}
      {!loadError && workspaces === null && <p>Loading workspaces…</p>}
      {!loadError && workspaces !== null && workspaces.length === 0 && <p>No workspaces yet</p>}
      {!loadError && workspaces !== null && workspaces.length > 0 && (
        <ul>
          {workspaces.map((workspace) => (
            <li key={workspace.id}>
              <Link to={`/workspaces/${encodeURIComponent(workspace.id)}`}>
                <strong>{workspace.name}</strong> ({workspace.id})
              </Link>{' '}
              — {checklistSummary(workspace)}
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={handleCreate}>
        <h2>Create workspace</h2>
        {createError && <p role="alert">{createError}</p>}
        <div>
          <label htmlFor="workspace-id">ID</label>
          <input
            id="workspace-id"
            value={id}
            onChange={(event) => setId(event.target.value)}
            required
          />
        </div>
        <div>
          <label htmlFor="workspace-name">Name</label>
          <input
            id="workspace-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </div>
        <div>
          <label htmlFor="workspace-description">Description (optional)</label>
          <input
            id="workspace-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        <button type="submit" disabled={submitting}>
          {submitting ? 'Creating…' : 'Create workspace'}
        </button>
      </form>
    </section>
  );
}
