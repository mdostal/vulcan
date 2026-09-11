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

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Checklist status -> a short CSS class suffix, for at-a-glance visual
 *  distinction between done/missing/pending-decision (green/red/amber,
 *  via web/src/index.css or an inline style — see ChecklistItem below).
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

function ChecklistItem({ label, status }: { label: string; status: ChecklistStatus }) {
  return (
    <li className={`checklist-status ${statusClass(status)}`} data-testid={`checklist-${label.toLowerCase()}`}>
      <strong>{label}</strong>: <span data-testid={`checklist-status-${label.toLowerCase()}`}>{statusLabel(status)}</span>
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
  value,
  onSave
}: {
  id: string;
  label: string;
  value: string;
  onSave: (next: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    } catch (err) {
      // Preserve the operator's typed edit — do not revert `draft`.
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="editable-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} value={draft} onChange={(event) => setDraft(event.target.value)} />
      <button type="button" onClick={handleSave} disabled={saving || draft === value}>
        {saving ? 'Saving…' : 'Save'}
      </button>
      {error && <p role="alert">{error}</p>}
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
        setSyncError(errorText(err));
      })
      .finally(() => {
        syncInFlightRef.current = false;
        setSyncing(false);
      });
  }

  return (
    <>
      <h2>Adapter Sync</h2>
      <div className="sync-controls">
        <label htmlFor="sync-adapter">Adapter</label>
        <select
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

        <label htmlFor="sync-pantheon-home">Pantheon home</label>
        <input
          id="sync-pantheon-home"
          data-testid="sync-pantheon-home"
          value={pantheonHome}
          onChange={(event) => setPantheonHome(event.target.value)}
          disabled={syncing}
        />

        <label htmlFor="sync-workspace">Multica workspace</label>
        <input
          id="sync-workspace"
          data-testid="sync-workspace"
          value={workspaceParam}
          onChange={(event) => setWorkspaceParam(event.target.value)}
          disabled={syncing}
        />

        <button type="button" onClick={handleSync} disabled={syncing} data-testid="sync-button">
          {syncing ? 'Syncing…' : 'Sync'}
        </button>
        {syncing && <span data-testid="sync-in-progress">Sync in progress…</span>}
      </div>

      {syncError && (
        <p role="alert" data-testid="sync-error">
          Sync failed: {syncError}
        </p>
      )}

      {syncResults && (
        <ul data-testid="sync-results">
          {syncResults.map((result) => (
            <li key={result.repoSlug} data-testid={`sync-result-${result.repoSlug}`}>
              <strong>{result.repoSlug}</strong>:{' '}
              <span data-testid={`sync-result-status-${result.repoSlug}`}>{result.ok ? 'OK' : 'Failed'}</span>
              {!result.ok && result.error && <span> — {result.error}</span>}
            </li>
          ))}
        </ul>
      )}
    </>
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
        if (!cancelled) setLoadError(errorText(err));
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

  return (
    <section>
      {/* Small, screen-local stylesheet — this is the only place in the app
          that needs checklist-status color-coding, and there's no shared
          CSS infrastructure yet (see main.tsx), so it's scoped here rather
          than standing up a design system for one screen. */}
      <style>{`
        .checklist-status--done { color: #1a7f37; }
        .checklist-status--missing { color: #b42318; }
        .checklist-status--pending { color: #b26b00; }
      `}</style>
      <p>
        <Link to="/">&larr; Back to workspaces</Link>
      </p>

      {loadError && <p role="alert">Failed to load workspace: {loadError}</p>}
      {!loadError && workspace === null && <p>Loading workspace…</p>}

      {!loadError && workspace !== null && (
        <>
          <h1>{workspace.name}</h1>
          <p>ID: {workspace.id}</p>

          <h2>Metadata</h2>
          <EditableField
            id="workspace-description"
            label="Description"
            value={workspace.metadata.description}
            onSave={(next) => saveMetadata('description', next)}
          />

          <h2>Branding</h2>
          <EditableField
            id="workspace-logo-ref"
            label="Logo ref"
            value={workspace.branding.logo_ref ?? ''}
            onSave={(next) => saveBranding('logo_ref', next)}
          />
          <EditableField
            id="workspace-primary-color"
            label="Primary color"
            value={workspace.branding.primary_color ?? ''}
            onSave={(next) => saveBranding('primary_color', next)}
          />

          <h2>Vision</h2>
          <EditableField
            id="workspace-vision-goal"
            label="Goal"
            value={workspace.vision.goal}
            onSave={(next) => saveVision('goal', next)}
          />
          <EditableField
            id="workspace-vision-audience"
            label="Audience"
            value={workspace.vision.audience}
            onSave={(next) => saveVision('audience', next)}
          />
          <EditableField
            id="workspace-vision-expected-scale"
            label="Expected scale"
            value={workspace.vision.expected_scale}
            onSave={(next) => saveVision('expected_scale', next)}
          />
          <EditableField
            id="workspace-vision-pain-points"
            label="Pain points"
            value={workspace.vision.pain_points}
            onSave={(next) => saveVision('pain_points', next)}
          />

          <h2>Projects</h2>
          <p>
            <Link to={`/workspaces/${workspaceId}/map`}>View project map &rarr;</Link>
          </p>
          {workspace.projects.length === 0 ? (
            <p>No projects yet</p>
          ) : (
            <ul>
              {workspace.projects.map((project) => (
                <li key={project}>{project}</li>
              ))}
            </ul>
          )}

          <h2>Checklist</h2>
          {checklist && (
            <ul className="checklist">
              {CHECKLIST_ITEMS.map(({ key, label }) => (
                <ChecklistItem key={key} label={label} status={checklist[key]} />
              ))}
            </ul>
          )}

          <SyncSection workspaceId={workspaceId} />
        </>
      )}
    </section>
  );
}
