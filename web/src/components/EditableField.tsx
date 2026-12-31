// vs-13: the one editable field every screen shares, taken out of Config.tsx
// (EditableTextField / EditableCheckboxField) and WorkspaceDetail.tsx
// (EditableField), which had three copies of the same pattern. Each field has
// its own draft, a Save button that stays disabled until the draft differs,
// a "Saving…" label, an inline role="alert" error, and keeps the edit buffer
// when a save fails. `value` is the last-known-good (server) value; `onSave`
// gets the draft and must resolve on success.
import { useEffect, useState } from 'react';
import { Icon, Mark, plainError, useEmber } from '../parts';

/** The draft, the save and its outcome for one field. */
export function useFieldSave<T>(id: string, value: T, onSave: (next: T) => Promise<void>) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only for the look: "Saved" stays under the field until it is changed again.
  const [saved, setSaved] = useState(false);

  // Follows the server value when it changes (an initial fetch, or this
  // field's own save), not on every parent render.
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
      // Keep what was typed: the draft is never reverted.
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

function describedBy(id: string, hint: string | undefined, error: string | null): string | undefined {
  return [hint ? `${id}-h` : '', error ? `${id}-e` : ''].filter(Boolean).join(' ') || undefined;
}

interface FieldProps<T> {
  id: string;
  label: string;
  hint?: string;
  value: T;
  onSave: (next: T) => Promise<void>;
}

/** One editable text field, independently dirty-tracked and saved. */
export function EditableField({ id, label, hint, value, onSave }: FieldProps<string>) {
  const field = useFieldSave(id, value, onSave);
  return (
    <div className={fieldClass(field)}>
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
          className={`field${field.error ? ' bad' : ''}`}
          id={id}
          value={field.draft}
          aria-invalid={field.error ? true : undefined}
          aria-describedby={describedBy(id, hint, field.error)}
          onChange={(event) => field.change(event.target.value)}
        />
        <SaveButton field={field} label={label} />
      </div>
      <Outcome id={id} field={field} />
    </div>
  );
}

/** The same pattern for a checkbox. */
export function EditableCheckboxField({ id, label, hint, value, onSave }: FieldProps<boolean>) {
  const field = useFieldSave(id, value, onSave);
  return (
    <div className={fieldClass(field, ' check')}>
      {hint && (
        <p className="hint" id={`${id}-h`}>
          {hint}
        </p>
      )}
      <div className="fr">
        <label className="tick" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={field.draft}
            aria-describedby={describedBy(id, hint, field.error)}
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
