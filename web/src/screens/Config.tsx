// d-05: defaults/config editor screen, routed at "/config" (App.tsx). On
// mount, fetches hive.config.yaml's current content via api.ts's
// getConfig() and renders a form over its known top-level fields:
//   - metrics.enabled (checkbox)
//   - execution.default_methodology (text input)
//   - developer.pr_style / commit_granularity / review_depth / notes
//     (text inputs, all under one top-level `developer` key)
//   - planning.collaborative_review (checkbox)
//
// Shallow-merge subtlety (see api.ts's HiveConfig header comment): PATCH
// /config replaces each top-level key WHOLESALE with whatever the request
// body provides for it — it does NOT recursively merge into that key's own
// nested fields. `developer` has FOUR known nested fields sharing that one
// top-level key, so saving just one of them (e.g. pr_style) must still send
// the OTHER THREE back unchanged, or they'd be silently wiped from
// hive.config.yaml. Every save function below spreads the last-known
// top-level sub-object (`config.<key> ?? {}`) before overriding the one
// field that changed, and sends that merged sub-object as the PATCH body's
// single top-level key — so this is handled uniformly for metrics/
// execution/planning too, not just developer, even though those three
// currently only have one known nested field each.
//
// Minimal-payload convention: only the ONE top-level key being changed is
// ever sent in a given patchConfig() call — matching WorkspaceDetail's
// discipline of never touching sibling top-level keys (metrics/execution/
// developer/planning/paths) on an unrelated save.
//
// Missing-config state: GET /config resolves to `null` (api.ts's
// getConfig()) when hive.config.yaml doesn't exist yet — rendered as a
// clear "not configured yet" message rather than an empty-looking form.
import { useEffect, useState } from 'react';
import {
  getConfig,
  patchConfig,
  type HiveConfig,
  type HiveConfigDeveloper
} from '../api';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** One editable text field, independently dirty-tracked and saved — mirrors
 *  WorkspaceDetail.tsx's EditableField exactly (draft state, disabled-until-
 *  dirty Save button, inline error on failure, edit buffer never reverted). */
function EditableTextField({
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

  useEffect(() => {
    setDraft(value);
  }, [value]);

  async function handleSave() {
    setError(null);
    setSaving(true);
    try {
      await onSave(draft);
    } catch (err) {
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

/** Same per-field dirty-track/Save/error pattern as EditableTextField, for
 *  a checkbox instead of a text input. */
function EditableCheckboxField({
  id,
  label,
  value,
  onSave
}: {
  id: string;
  label: string;
  value: boolean;
  onSave: (next: boolean) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  async function handleSave() {
    setError(null);
    setSaving(true);
    try {
      await onSave(draft);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="editable-field">
      <label htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          checked={draft}
          onChange={(event) => setDraft(event.target.checked)}
        />{' '}
        {label}
      </label>
      <button type="button" onClick={handleSave} disabled={saving || draft === value}>
        {saving ? 'Saving…' : 'Save'}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

const DEVELOPER_FIELDS: Array<{ key: keyof HiveConfigDeveloper; label: string }> = [
  { key: 'pr_style', label: 'PR style' },
  { key: 'commit_granularity', label: 'Commit granularity' },
  { key: 'review_depth', label: 'Review depth' },
  { key: 'notes', label: 'Notes' }
];

export function Config() {
  // `undefined` = fetch in flight; `null` = hive.config.yaml doesn't exist
  // (getConfig()'s null-on-404 contract) — distinct empty states.
  const [config, setConfig] = useState<HiveConfig | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getConfig()
      .then((result) => {
        if (!cancelled) setConfig(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function saveMetricsEnabled(next: boolean) {
    const updated = await patchConfig({ metrics: { ...(config?.metrics ?? {}), enabled: next } });
    setConfig(updated);
  }

  async function saveExecutionMethodology(next: string) {
    const updated = await patchConfig({
      execution: { ...(config?.execution ?? {}), default_methodology: next }
    });
    setConfig(updated);
  }

  // Sends the WHOLE `developer` object (all known fields, current value for
  // every field except the one being changed) as the `developer` top-level
  // key — required because PATCH /config replaces `developer` wholesale,
  // not field-by-field. See this file's header comment.
  async function saveDeveloperField(field: keyof HiveConfigDeveloper, next: string) {
    const updated = await patchConfig({
      developer: { ...(config?.developer ?? {}), [field]: next }
    });
    setConfig(updated);
  }

  async function savePlanningCollaborativeReview(next: boolean) {
    const updated = await patchConfig({
      planning: { ...(config?.planning ?? {}), collaborative_review: next }
    });
    setConfig(updated);
  }

  return (
    <section>
      <h1>Config</h1>

      {loadError && <p role="alert">Failed to load config: {loadError}</p>}
      {!loadError && config === undefined && <p>Loading config…</p>}
      {!loadError && config === null && <p>Not configured yet — no hive.config.yaml found.</p>}

      {!loadError && config !== undefined && config !== null && (
        <>
          <h2>Metrics</h2>
          <EditableCheckboxField
            id="config-metrics-enabled"
            label="Enabled"
            value={config.metrics?.enabled ?? false}
            onSave={saveMetricsEnabled}
          />

          <h2>Execution</h2>
          <EditableTextField
            id="config-execution-default-methodology"
            label="Default methodology"
            value={config.execution?.default_methodology ?? ''}
            onSave={saveExecutionMethodology}
          />

          <h2>Developer</h2>
          {DEVELOPER_FIELDS.map(({ key, label }) => (
            <EditableTextField
              key={key}
              id={`config-developer-${key.replace(/_/g, '-')}`}
              label={label}
              value={config.developer?.[key] ?? ''}
              onSave={(next) => saveDeveloperField(key, next)}
            />
          ))}

          <h2>Planning</h2>
          <EditableCheckboxField
            id="config-planning-collaborative-review"
            label="Collaborative review"
            value={config.planning?.collaborative_review ?? false}
            onSave={savePlanningCollaborativeReview}
          />
        </>
      )}
    </section>
  );
}
