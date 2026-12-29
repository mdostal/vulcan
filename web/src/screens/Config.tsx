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
//
// Look (vs-19): .pHive/design/app-look/7-config.html. The band names the
// repo and the file's full path, both from GET /config/source (vs-22), so the
// owner of many repos sees which one this is. Until that answers, or if it
// fails, the band names the file alone. Settings has no route yet, so its
// line is plain text.
import { useEffect, useState } from 'react';
import {
  getConfig,
  getConfigSource,
  patchConfig,
  type ConfigSource,
  type HiveConfig,
  type HiveConfigDeveloper
} from '../api';
import { Band, EmberScope, Icon, Mark, Waiting, plainError, useEmber } from '../parts';

/** The draft, the save and its outcome for one field — the same pattern as
 *  WorkspaceDetail.tsx's EditableField (draft state, disabled-until-dirty
 *  Save button, inline error on failure, edit buffer never reverted). */
function useFieldSave<T>(id: string, value: T, onSave: (next: T) => Promise<void>) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only for the look: "Saved" stays under the field until it is changed again.
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const changed = draft !== value;
  const { go, touch } = useEmber(id, changed);

  async function handleSave() {
    setError(null);
    setSaving(true);
    try {
      await onSave(draft);
      setSaved(true);
    } catch (err) {
      setError(plainError(err, 'Change the value, then save again.'));
    } finally {
      setSaving(false);
    }
  }

  function change(next: T) {
    setDraft(next);
    setSaved(false);
    touch();
  }

  return { draft, change, saving, error, saved, changed, go, handleSave };
}

type Field = ReturnType<typeof useFieldSave<never>>;

function fieldClass(field: Pick<Field, 'changed' | 'error'>, extra = ''): string {
  return `editable-field${extra}${field.changed ? ' changed' : ''}${field.error ? ' failed' : ''}`;
}

function SaveButton({ field, label }: { field: Pick<Field, 'go' | 'saving' | 'changed' | 'handleSave'>; label: string }) {
  return (
    <button
      className={`btn${field.go ? ' go' : ''}`}
      type="button"
      onClick={field.handleSave}
      disabled={field.saving || !field.changed}
    >
      {field.saving ? 'Saving…' : 'Save'}
      <span className="sr"> {label}</span>
    </button>
  );
}

function Outcome({ id, field }: { id: string; field: Pick<Field, 'error' | 'changed' | 'saved'> }) {
  return field.error ? (
    <p className="err" role="alert" id={`${id}-e`}>
      <Icon name="cross" />
      <span>Not saved. {field.error}</span>
    </p>
  ) : (
    <Mark state={field.changed ? 'changed' : field.saved ? 'saved' : 'idle'} />
  );
}

function describedBy(id: string, error: string | null): string {
  return error ? `${id}-h ${id}-e` : `${id}-h`;
}

/** One editable text field, independently dirty-tracked and saved. */
function EditableTextField({
  id,
  label,
  hint,
  value,
  onSave
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  onSave: (next: string) => Promise<void>;
}) {
  const field = useFieldSave(id, value, onSave);
  return (
    <div className={fieldClass(field)}>
      <label className="fl" htmlFor={id}>
        {label}
      </label>
      <p className="hint" id={`${id}-h`}>
        {hint}
      </p>
      <div className="fr">
        <input
          className={`field${field.error ? ' bad' : ''}`}
          id={id}
          value={field.draft}
          aria-invalid={field.error ? true : undefined}
          aria-describedby={describedBy(id, field.error)}
          onChange={(event) => field.change(event.target.value)}
        />
        <SaveButton field={field} label={label} />
      </div>
      <Outcome id={id} field={field} />
    </div>
  );
}

/** Same per-field dirty-track/Save/error pattern as EditableTextField, for
 *  a checkbox instead of a text input. */
function EditableCheckboxField({
  id,
  label,
  hint,
  value,
  onSave
}: {
  id: string;
  label: string;
  hint: string;
  value: boolean;
  onSave: (next: boolean) => Promise<void>;
}) {
  const field = useFieldSave(id, value, onSave);
  return (
    <div className={fieldClass(field, ' check')}>
      <p className="hint" id={`${id}-h`}>
        {hint}
      </p>
      <div className="fr">
        <label className="tick" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={field.draft}
            aria-describedby={describedBy(id, field.error)}
            onChange={(event) => field.change(event.target.checked)}
          />
          {label}
        </label>
        <SaveButton field={field} label={label} />
      </div>
      <Outcome id={id} field={field} />
    </div>
  );
}

const DEVELOPER_FIELDS: Array<{ key: keyof HiveConfigDeveloper; label: string; hint: string }> = [
  { key: 'review_depth', label: 'Review depth', hint: 'How closely changes are reviewed: thorough, standard or light.' },
  {
    key: 'pr_style',
    label: 'PR style',
    hint: 'How a pull request is put together: single-commit, squash-merge, atomic-prs or bundled.'
  },
  {
    key: 'commit_granularity',
    label: 'Commit granularity',
    hint: 'One commit for each change (fine), task (medium) or story (coarse).'
  },
  { key: 'notes', label: 'Notes', hint: 'Anything else the agents should know about how you work.' }
];

export function Config() {
  // `undefined` = fetch in flight; `null` = hive.config.yaml doesn't exist
  // (getConfig()'s null-on-404 contract) — distinct empty states.
  const [config, setConfig] = useState<HiveConfig | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [source, setSource] = useState<ConfigSource | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Only for the head: without it the band names the file alone.
    getConfigSource()
      .then((result) => {
        if (!cancelled) setSource(result);
      })
      .catch(() => {});
    getConfig()
      .then((result) => {
        if (!cancelled) setConfig(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(plainError(err, 'Reload the page.'));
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
    <EmberScope>
      <Band>
        <div className="bh">
          <div>
            <h1>Repo config</h1>
            <p className="say" data-testid="config-repo">
              {source ? (
                <>
                  What the hive does in <b className="mono">{source.repo}</b>, and only there.
                </>
              ) : (
                'What the hive does in this repo, and only there.'
              )}
            </p>
          </div>
          <dl className="facts">
            <div>
              <dt>File</dt>
              <dd className="mono" data-testid="config-path">
                {source ? source.path : 'hive.config.yaml'}
              </dd>
            </div>
          </dl>
        </div>
        <p className="count">What holds for every repo is in Settings.</p>
      </Band>
      <div className="in body">
        {loadError && (
          <div className="note n-error over" role="alert">
            <Icon name="cross" />
            <div>
              <p>
                <b>Could not load the repo config.</b> {loadError}
              </p>
            </div>
          </div>
        )}
        {!loadError && config === undefined && (
          <div className="blank over">
            <Waiting>Loading config…</Waiting>
          </div>
        )}
        {!loadError && config === null && (
          <div className="blank over">
            <p className="big">Not configured yet — no hive.config.yaml found.</p>
            <p>Vulcan writes this file when it sets up the repo.</p>
          </div>
        )}

        {!loadError && config !== undefined && config !== null && (
          <div className="cfg over">
            <section className="card">
              <h2>Developer</h2>
              {DEVELOPER_FIELDS.map(({ key, label, hint }) => (
                <EditableTextField
                  key={key}
                  id={`config-developer-${key.replace(/_/g, '-')}`}
                  label={label}
                  hint={hint}
                  value={config.developer?.[key] ?? ''}
                  onSave={(next) => saveDeveloperField(key, next)}
                />
              ))}
            </section>
            <div className="stack">
              <section className="card">
                <h2>Execution</h2>
                <EditableTextField
                  id="config-execution-default-methodology"
                  label="Default methodology"
                  hint="How work is done when a plan does not say."
                  value={config.execution?.default_methodology ?? ''}
                  onSave={saveExecutionMethodology}
                />
              </section>
              <section className="card">
                <h2>Planning</h2>
                <EditableCheckboxField
                  id="config-planning-collaborative-review"
                  label="Collaborative review"
                  hint="Plans are reviewed by a team of agents before work starts."
                  value={config.planning?.collaborative_review ?? false}
                  onSave={savePlanningCollaborativeReview}
                />
              </section>
              <section className="card">
                <h2>Metrics</h2>
                <EditableCheckboxField
                  id="config-metrics-enabled"
                  label="Enabled"
                  hint="The hive writes down how its runs went."
                  value={config.metrics?.enabled ?? false}
                  onSave={saveMetricsEnabled}
                />
              </section>
            </div>
          </div>
        )}
      </div>
    </EmberScope>
  );
}
