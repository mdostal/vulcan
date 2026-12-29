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
import { Band, Icon, Waiting, plainError } from '../parts';

/** Cheap "N/4 complete" summary from computeWorkspaceChecklist()'s four
 *  fields (api.ts's Checklist type) — not a full checklist breakdown, just
 *  enough for an operator to eyeball progress at a glance in the list. */
function checklistSummary(workspace: Workspace): string {
  const statuses = Object.values(workspace.checklist);
  const done = statuses.filter((status) => status === 'done').length;
  return `${done}/${statuses.length} complete`;
}

/** The summary with its four little moulds, the first one per done item filled,
 *  as drawn. The moulds only repeat the words, so screen readers get the words alone. */
function Four({ workspace }: { workspace: Workspace }) {
  const statuses = Object.values(workspace.checklist);
  const done = statuses.filter((status) => status === 'done').length;
  return (
    <span className="four">
      <i aria-hidden="true">
        {statuses.map((_status, index) => (
          <b key={index} className={index < done ? 'on' : undefined} />
        ))}
      </i>
      {checklistSummary(workspace)}
    </span>
  );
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
        if (!cancelled) setLoadError(plainError(err, 'Reload the page.'));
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
      setCreateError(plainError(err, 'Change the ID or the name, then create it again.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Band>
        <h1>Workspaces</h1>
        <p className="say">Repos that belong together, with one look and one goal.</p>
      </Band>
      <div className="in body">
        <div className="split over">
          <section aria-label="All workspaces">
            {loadError && (
              <div className="note n-error" role="alert">
                <Icon name="cross" />
                <div>
                  <p>
                    <b>Could not load the workspaces.</b> {loadError}
                  </p>
                  <p>Your workspaces are still on this computer.</p>
                </div>
              </div>
            )}
            {!loadError && workspaces === null && (
              <div className="blank">
                <Waiting>Loading workspaces…</Waiting>
              </div>
            )}
            {!loadError && workspaces !== null && workspaces.length === 0 && (
              <div className="blank">
                <p className="big">No workspaces yet</p>
                <p>Create the first one with the form on this page.</p>
              </div>
            )}
            {!loadError && workspaces !== null && workspaces.length > 0 && (
              <ul role="list" className="wss">
                {workspaces.map((workspace) => (
                  <li key={workspace.id}>
                    <Link to={`/workspaces/${encodeURIComponent(workspace.id)}`}>
                      <strong>{workspace.name}</strong> <span className="mono">({workspace.id})</span>
                    </Link>{' '}
                    <Four workspace={workspace} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <form className="card" onSubmit={handleCreate}>
            <h2>Create workspace</h2>
            <div className="f">
              <label className="fl" htmlFor="workspace-id">
                ID
              </label>
              <input
                className="field mono"
                id="workspace-id"
                value={id}
                onChange={(event) => setId(event.target.value)}
                required
              />
            </div>
            <div className="f">
              <label className="fl" htmlFor="workspace-name">
                Name
              </label>
              <input
                className="field"
                id="workspace-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </div>
            <div className="f">
              <label className="fl" htmlFor="workspace-description">
                Description (optional)
              </label>
              <input
                className="field"
                id="workspace-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            {createError && (
              <div className="note n-error" role="alert">
                <Icon name="cross" />
                <div>
                  <p>
                    <b>Workspace not created.</b> {createError}
                  </p>
                </div>
              </div>
            )}
            <div className="acts">
              <button className="btn go" type="submit" disabled={submitting}>
                {submitting ? 'Creating…' : 'Create workspace'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </>
  );
}
