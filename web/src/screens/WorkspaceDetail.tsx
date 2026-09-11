// d-04: workspace detail/edit screen, routed at "/workspaces/:id" (App.tsx).
// On mount, fetches the workspace record and its checklist in parallel
// (getWorkspace(id) + getWorkspaceStatus(id) — both cheap independent GETs,
// nothing about one depends on the other's result) and renders:
//   - editable fields for metadata.description, branding.logo_ref,
//     branding.primary_color, and the 4 vision fields
//   - the read-only projects list
//   - the checklist, each item visually distinguishable by status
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
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  getWorkspace,
  getWorkspaceStatus,
  patchWorkspace,
  type Checklist,
  type ChecklistStatus,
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
        </>
      )}
    </section>
  );
}
