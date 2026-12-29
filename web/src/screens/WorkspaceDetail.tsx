// d-04: workspace detail/edit screen, routed at "/workspaces/:id" (App.tsx).
// On mount, fetches the workspace record and its checklist in parallel
// (getWorkspace(id) + getWorkspaceStatus(id) — both cheap independent GETs,
// nothing about one depends on the other's result) and renders:
//   - editable fields for metadata.description, branding.logo_ref,
//     branding.primary_color, and the 4 vision fields
//   - the read-only projects list
//   - the checklist, each item visually distinguishable by status
//   - (d-07) an adapter sync trigger + per-project result display — see
//     SyncSection below
//
// Minimal-payload PATCH convention: each editable field is its own small
// controlled <input>, independently "dirty-tracked" against the last-saved
// value for that field alone. Saving a field calls api.ts's
// patchWorkspace(id, updates) with an `updates` object containing ONLY that
// one field's sub-object/key — e.g. editing just branding.logo_ref sends
// `{branding: {logo_ref: <value>}}`, never the whole branding (or metadata/
// vision) object back. This matches patchWorkspace()'s (lib/workspace.mjs)
// partial-merge contract: unspecified fields on a sub-object, and omitted
// sub-objects entirely, are left completely untouched server-side, so the
// story's intent (send exactly what changed) is met by construction, not
// just "harmless because the values match anyway".
//
// Optimistic-update convention (matching WorkspaceList's own choice, see
// its header comment): PATCH /workspaces/:id's 200 response body is the
// full updated Workspace record, so a successful save updates local state
// directly from that response rather than refetching.
//
// Save-failure convention: on a failed save, the field's own edit buffer is
// left exactly as the operator typed it (never reset to the last-saved
// value) and an inline error is shown next to that field — no silent
// revert of unsaved work.
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  getWorkspace,
  getWorkspaceStatus,
  patchWorkspace,
  syncWorkspace,
  type Checklist,
  type ChecklistStatus,
  type SyncResult,
  type Workspace
} from '../api';
import { Band, EmberScope, Icon, Mark, Waiting, plainError, useEmber, type IconName } from '../parts';

/** Checklist status -> a short CSS class suffix, for at-a-glance visual
 *  distinction between done/missing/pending-decision (app.css colours the
 *  status word and its icon by this class — see ChecklistItem below).
 *  Kept as its own function so the mapping is asserted directly in tests
 *  without depending on literal color values. */
function statusClass(status: ChecklistStatus): string {
  switch (status) {
    case 'done':
      return 'checklist-status--done';
    case 'pending-decision':
      return 'checklist-status--pending';
    case 'missing':
    default:
      return 'checklist-status--missing';
  }
}

function statusLabel(status: ChecklistStatus): string {
  switch (status) {
    case 'done':
      return 'Done';
    case 'pending-decision':
      return 'Pending decision';
    case 'missing':
    default:
      return 'Missing';
  }
}

const CHECKLIST_ITEMS: Array<{ key: keyof Checklist; label: string }> = [
  { key: 'has_metadata', label: 'Metadata' },
  { key: 'has_branding', label: 'Branding' },
  { key: 'has_vision', label: 'Vision' },
  { key: 'has_adapters', label: 'Adapters' }
];

const STATUS_ICON: Record<ChecklistStatus, IconName> = {
  done: 'tick',
  'pending-decision': 'question',
  missing: 'circle'
};

/** The first empty field behind a checklist item, so an item that is not
 *  done can lead straight to it. The adapters item has no field here. */
type EmptyField = { id: string; label: string };

function ChecklistItem({ label, status, empty }: { label: string; status: ChecklistStatus; empty?: EmptyField }) {
  return (
    <li className={`checklist-status ${statusClass(status)}`} data-testid={`checklist-${label.toLowerCase()}`}>
      <strong>{label}</strong>
      <span data-testid={`checklist-status-${label.toLowerCase()}`}>
        <Icon name={STATUS_ICON[status] ?? 'circle'} />
        {statusLabel(status)}
      </span>
      {status !== 'done' && empty && (
        <a
          className="lk"
          href={`#${empty.id}`}
          onClick={(event) => {
            const field = document.getElementById(empty.id);
            if (!field) return;
            event.preventDefault();
            field.focus();
          }}
        >
          {empty.label} is empty
        </a>
      )}
    </li>
  );
}

/** One editable text field, independently dirty-tracked and saved.
 *  `value` is the last-known-good (server) value; `onSave` receives the
 *  edit buffer's current text and must return a Promise that resolves on
 *  success. On failure the edit buffer is left untouched (never reset) and
 *  the thrown error's message is shown inline. */
function EditableField({
  id,
  label,
  hint,
  value,
  onSave
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onSave: (next: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only for the look: "Saved" stays under the field until it is changed again.
  const [saved, setSaved] = useState(false);

  // Keep the draft in sync with the last-saved server value UNLESS the
  // operator currently has unsaved edits — otherwise a save on one field
  // would blow away in-progress typing on this one after a parallel
  // parent re-render (setWorkspace()). This only fires when `value`
  // actually changes (e.g. after this field's own successful save, or an
  // initial fetch), not on every parent render.
  useEffect(() => {
    setDraft(value);
  }, [value]);

  async function handleSave() {
    setError(null);
    setSaving(true);
    try {
      await onSave(draft);
      setSaved(true);
    } catch (err) {
      // Preserve the operator's typed edit — do not revert `draft`.
      setError(plainError(err, 'Change the value, then save again.'));
    } finally {
      setSaving(false);
    }
  }

  const changed = draft !== value;
  const { go, touch } = useEmber(id, changed);
  const describedBy = [hint ? `${id}-h` : '', error ? `${id}-e` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className={`editable-field${changed ? ' changed' : ''}${error ? ' failed' : ''}`}>
      <label className="fl" htmlFor={id}>
        {label}
      </label>
      {hint && (
        <p className="hint" id={`${id}-h`}>
          {hint}
        </p>
      )}
      <div className="fr">
        <input
          className={`field${error ? ' bad' : ''}`}
          id={id}
          value={draft}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => {
            setDraft(event.target.value);
            setSaved(false);
            touch();
          }}
        />
        <button className={`btn${go ? ' go' : ''}`} type="button" onClick={handleSave} disabled={saving || !changed}>
          {saving ? 'Saving…' : 'Save'}
          <span className="sr"> {label}</span>
        </button>
      </div>
      {error ? (
        <p className="err" role="alert" id={`${id}-e`}>
          <Icon name="cross" />
          <span>Not saved. {error}</span>
        </p>
      ) : (
        <Mark state={changed ? 'changed' : saved ? 'saved' : 'idle'} />
      )}
    </div>
  );
}

/** The 4 built-in adapters (lib/adapters/*.mjs, minus base.mjs and
 *  pantheon-reconcile.mjs which aren't directly selectable "sync adapter"
 *  names) — matching the exact set `vulcan workspace sync --adapter
 *  <name>` accepts. */
const ADAPTERS = ['multica', 'pantheon', 'linear', 'jira'] as const;

/** d-07: adapter selector + sync trigger + per-project result display,
 *  consuming the already-shipped POST /workspaces/:id/sync
 *  (syncWorkspace() in api.ts) — the dashboard equivalent of `vulcan
 *  workspace sync <id> --adapter <name> [--pantheon-home <path>]
 *  [--workspace <name>]`.
 *
 *  Double-submit guard: `syncInFlightRef` (a ref, not state) is checked and
 *  set SYNCHRONOUSLY at the very top of handleSync, before any state update
 *  or async work starts. This is deliberate rather than relying on the
 *  button's `disabled={syncing}` attribute alone: React state updates are
 *  not applied synchronously mid-event-handler, so two click events fired
 *  back-to-back (before a re-render lands `disabled` in the DOM) could
 *  otherwise both read `syncing === false` and both call syncWorkspace().
 *  A ref mutated in-line has no such gap — the second call's guard check
 *  always observes the first call's write. Matches ProjectMap.tsx's own
 *  ref-based (not state-based) race guard for the same reason (see that
 *  file's header comment).
 */
function SyncSection({ workspaceId }: { workspaceId: string }) {
  const [adapter, setAdapter] = useState<string>(ADAPTERS[0]);
  const [pantheonHome, setPantheonHome] = useState('');
  const [workspaceParam, setWorkspaceParam] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncResults, setSyncResults] = useState<SyncResult[] | null>(null);

  const syncInFlightRef = useRef(false);

  function handleSync() {
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setSyncing(true);
    setSyncError(null);

    const extra = {
      ...(pantheonHome ? { pantheonHome } : {}),
      ...(workspaceParam ? { workspace: workspaceParam } : {})
    };

    syncWorkspace(workspaceId, adapter, extra)
      .then((results) => {
        setSyncResults(results);
      })
      .catch((err: unknown) => {
        setSyncError(plainError(err, 'Check the three fields above, then press Sync again.'));
      })
      .finally(() => {
        syncInFlightRef.current = false;
        setSyncing(false);
      });
  }

  return (
    <section className="card">
      <h2>Add to your ticket tool</h2>
      <p className="hint lead2">Registers these projects in the tool that holds your tickets.</p>
      <div className="f">
        <label className="fl" htmlFor="sync-adapter">
          Ticket tool
        </label>
        <span className="sel">
          <select
            className="field"
            id="sync-adapter"
            data-testid="sync-adapter"
            value={adapter}
            onChange={(event) => setAdapter(event.target.value)}
            disabled={syncing}
          >
            {ADAPTERS.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </span>
      </div>
      <div className="f">
        <label className="fl" htmlFor="sync-pantheon-home">
          Pantheon home
        </label>
        <input
          className="field mono"
          id="sync-pantheon-home"
          data-testid="sync-pantheon-home"
          value={pantheonHome}
          onChange={(event) => setPantheonHome(event.target.value)}
          disabled={syncing}
        />
      </div>
      <div className="f">
        <label className="fl" htmlFor="sync-workspace">
          Multica workspace
        </label>
        <input
          className="field mono"
          id="sync-workspace"
          data-testid="sync-workspace"
          value={workspaceParam}
          onChange={(event) => setWorkspaceParam(event.target.value)}
          disabled={syncing}
        />
      </div>
      <div className="acts">
        <button className="btn" type="button" onClick={handleSync} disabled={syncing} data-testid="sync-button">
          {syncing ? 'Syncing…' : 'Sync'}
        </button>
        {syncing && <Waiting testId="sync-in-progress">Sync in progress…</Waiting>}
      </div>

      {syncError && (
        <div className="note n-error" role="alert" data-testid="sync-error">
          <Icon name="cross" />
          <div>
            <p>
              <b>The projects were not added to your ticket tool.</b> {syncError}
            </p>
          </div>
        </div>
      )}

      {syncResults && (
        <ul role="list" className="sync" data-testid="sync-results">
          {syncResults.map((result) => (
            <li
              key={result.repoSlug}
              className={result.ok ? 'ok' : 'bad'}
              data-testid={`sync-result-${result.repoSlug}`}
            >
              <strong className="mono">{result.repoSlug}</strong>
              <span className="w" data-testid={`sync-result-status-${result.repoSlug}`}>
                <Icon name={result.ok ? 'tick' : 'cross'} />
                {result.ok ? 'OK' : 'Failed'}
              </span>
              {!result.ok && result.error && <span className="msg">{result.error}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function WorkspaceDetail() {
  const { id } = useParams<{ id: string }>();

  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    Promise.all([getWorkspace(id), getWorkspaceStatus(id)])
      .then(([fetchedWorkspace, fetchedChecklist]) => {
        if (cancelled) return;
        setWorkspace(fetchedWorkspace);
        setChecklist(fetchedChecklist);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(plainError(err, 'Go back to the workspaces and open this one again.'));
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (!id) {
    return null;
  }
  // `id` is narrowed to `string` above, but that narrowing doesn't persist
  // into the nested closures below (TS treats them as possibly called after
  // a re-render with a different `id`) — bind it to its own const so the
  // closures capture a definitely-string value without a non-null
  // assertion at every call site.
  const workspaceId: string = id;

  async function saveMetadata(field: 'description', next: string) {
    const updated = await patchWorkspace(workspaceId, { metadata: { [field]: next } });
    setWorkspace(updated);
  }

  async function saveBranding(field: 'logo_ref' | 'primary_color', next: string) {
    const updated = await patchWorkspace(workspaceId, { branding: { [field]: next } });
    setWorkspace(updated);
  }

  async function saveVision(
    field: 'goal' | 'audience' | 'expected_scale' | 'pain_points',
    next: string
  ) {
    const updated = await patchWorkspace(workspaceId, { vision: { [field]: next } });
    setWorkspace(updated);
  }

  const { metadata, branding, vision } = workspace ?? {};
  const firstEmpty = (fields: Array<[string, string, string | null | undefined]>): EmptyField | undefined => {
    const hit = fields.find(([, , value]) => !value?.trim());
    return hit ? { id: hit[0], label: hit[1] } : undefined;
  };
  const emptyFields: Partial<Record<keyof Checklist, EmptyField>> = workspace
    ? {
        has_metadata: firstEmpty([['workspace-description', 'Description', metadata?.description]]),
        has_branding: firstEmpty([
          ['workspace-logo-ref', 'Logo location', branding?.logo_ref],
          ['workspace-primary-color', 'Primary color', branding?.primary_color]
        ]),
        has_vision: firstEmpty([
          ['workspace-vision-goal', 'Goal', vision?.goal],
          ['workspace-vision-audience', 'Audience', vision?.audience],
          ['workspace-vision-expected-scale', 'Expected use', vision?.expected_scale],
          ['workspace-vision-pain-points', 'Pain points', vision?.pain_points]
        ])
      }
    : {};

  const back = (
    <Link className="up" to="/">
      <Icon name="left" />
      Back to workspaces
    </Link>
  );

  if (loadError || workspace === null) {
    return (
      <>
        <Band>
          {back}
          <h1>Workspace</h1>
        </Band>
        <div className="in body">
          {loadError ? (
            <div className="note n-error over" role="alert">
              <Icon name="cross" />
              <div>
                <p>
                  <b>Could not load the workspace.</b> {loadError}
                </p>
              </div>
            </div>
          ) : (
            <div className="blank over">
              <Waiting>Loading workspace…</Waiting>
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <EmberScope>
      <Band>
        {back}
        <h1>{workspace.name}</h1>
        <p className="say mono">ID: {workspace.id}</p>
      </Band>
      <div className="in body">
        <section className="card over check4">
          <h2>Checklist</h2>
          {checklist && (
            <ul role="list" className="checklist">
              {CHECKLIST_ITEMS.map(({ key, label }) => (
                <ChecklistItem key={key} label={label} status={checklist[key]} empty={emptyFields[key]} />
              ))}
            </ul>
          )}
        </section>

        <div className="split">
          <div className="stack">
            <section className="card">
              <h2>Vision</h2>
              <EditableField
                id="workspace-vision-goal"
                label="Goal"
                hint="What is true when this has worked."
                value={workspace.vision.goal}
                onSave={(next) => saveVision('goal', next)}
              />
              <EditableField
                id="workspace-vision-audience"
                label="Audience"
                hint="Who uses it."
                value={workspace.vision.audience}
                onSave={(next) => saveVision('audience', next)}
              />
              <EditableField
                id="workspace-vision-expected-scale"
                label="Expected use"
                hint="How much use you expect: people, orders or files."
                value={workspace.vision.expected_scale}
                onSave={(next) => saveVision('expected_scale', next)}
              />
              <EditableField
                id="workspace-vision-pain-points"
                label="Pain points"
                hint="What goes wrong today."
                value={workspace.vision.pain_points}
                onSave={(next) => saveVision('pain_points', next)}
              />
            </section>

            <section className="card">
              <h2>Branding</h2>
              <EditableField
                id="workspace-logo-ref"
                label="Logo location"
                hint="Where the logo is: a path in a repo, or a link."
                value={workspace.branding.logo_ref ?? ''}
                onSave={(next) => saveBranding('logo_ref', next)}
              />
              <EditableField
                id="workspace-primary-color"
                label="Primary color"
                hint="One colour code."
                value={workspace.branding.primary_color ?? ''}
                onSave={(next) => saveBranding('primary_color', next)}
              />
            </section>

            <section className="card">
              <h2>Metadata</h2>
              <EditableField
                id="workspace-description"
                label="Description"
                value={workspace.metadata.description}
                onSave={(next) => saveMetadata('description', next)}
              />
            </section>
          </div>

          <div className="stack side">
            <section className="card">
              <h2>Projects</h2>
              {workspace.projects.length === 0 ? (
                <p>No projects yet</p>
              ) : (
                <ul role="list" className="repos">
                  {workspace.projects.map((project) => (
                    <li key={project} className="mono">
                      {project}
                    </li>
                  ))}
                </ul>
              )}
              <p>
                <Link className="lk" to={`/workspaces/${workspaceId}/map`}>
                  View project map
                  <Icon name="right" />
                </Link>
              </p>
            </section>

            <SyncSection workspaceId={workspaceId} />
          </div>
        </div>
      </div>
    </EmberScope>
  );
}
