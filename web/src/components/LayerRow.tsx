// vs-13: one settings layer, as drawn in .pHive/design/app-look/1-settings.html.
// The read view shows the choice, the why line, the details, the source and a
// StrictnessBadge (or NotChosenPill when the layer is open). Edit opens the
// form inside the row; one layer is saved at a time, sending only what
// changed. Lowering a required layer asks first (lib/settings-write.mjs's
// lowersRequired) and then sends confirm_weaken. Every string from the server
// is rendered as React text, never as HTML (S-27).
//
// PANT-4057 (8-states.html): a save keeps the form open with "Saved. The next
// run uses this." and a "Saved now: …" line naming what was sent, until the
// next change. The lowering question names the repos the last differences
// check found on this layer.
import { Fragment, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  SettingsError,
  setSettingsToken,
  type LastDifferences,
  type SettingsLayer,
  type SettingsLayerChange,
  type SettingsLayerOptions,
  type SettingsProblem,
  type Strictness
} from '../api';
import { KIND, layerDifferences, type LayerFlag } from '../differences';
import { Icon, Mark, plainError } from '../parts';
import { choiceWords, detailLabel, detailValue, detailsText } from '../words';
import { ChoiceText, LayerAbout } from './ChoiceText';
import { ConfirmDialog } from './ConfirmDialog';
import { setLabel } from './SetPicker';
import { NotChosenPill } from './NotChosenPill';
import { StrictnessBadge, STRICTNESS_WORD } from './StrictnessBadge';
import { StrictnessField } from './StrictnessField';

interface Draft {
  choice: string;
  source: string;
  refs: string;
  strictness: Strictness | null;
  why: string;
  details: Record<string, string | boolean>;
}

/** A keyless layer's row reads "source X (refs: a, b)" (lib/settings.mjs's layerRow). */
function keylessParts(choice: string | null): { source: string; refs: string } {
  const m = /^source (\S+)(?: \(refs: (.*)\))?$/.exec(choice ?? '');
  return { source: m?.[1] ?? '', refs: m?.[2] ?? '' };
}

function draftOf(row: SettingsLayer, options: SettingsLayerOptions): Draft {
  const keyless = options.keyless ? keylessParts(row.choice) : { source: '', refs: '' };
  return {
    choice: options.keyless ? '' : (row.choice ?? ''),
    source: keyless.source,
    refs: keyless.refs,
    strictness: row.strictness,
    why: row.why ?? '',
    details: { ...(row.details ?? {}) }
  };
}

function splitRefs(refs: string): string[] {
  return refs
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);
}

/** Only the fields that differ from the row. An open layer sends everything filled in. */
function changeOf(row: SettingsLayer, options: SettingsLayerOptions, draft: Draft): SettingsLayerChange {
  const before = draftOf(row, options);
  const change: SettingsLayerChange = {};
  if (options.keyless) {
    if (row.open || draft.source !== before.source) change.source = draft.source;
    if (draft.refs !== before.refs) change.refs = splitRefs(draft.refs);
  } else if (row.open || draft.choice !== before.choice) {
    change.choice = draft.choice;
  }
  if (draft.strictness && (row.open || draft.strictness !== before.strictness)) change.strictness = draft.strictness;
  if (draft.why !== before.why) change.why = draft.why;
  const details = Object.fromEntries(Object.entries(draft.details).filter(([k, v]) => before.details[k] !== v));
  if (Object.keys(details).length) change.details = details;
  return change;
}

/** The UI side of lib/settings-write.mjs's lowersRequired(). */
export function lowersRequired(row: SettingsLayer, options: SettingsLayerOptions, change: SettingsLayerChange): boolean {
  if (row.open || row.strictness !== 'required') return false;
  if (change.not_chosen) return true;
  if (change.strictness && change.strictness !== 'required') return true;
  return options.keyless ? change.source !== undefined : change.choice !== undefined;
}

/** "Node.js, Preferred, “One set of tools for all repos.”": what a save sent, in the row's words. */
export function savedLine(change: SettingsLayerChange, options?: SettingsLayerOptions): string {
  if (change.not_chosen) return 'Not chosen';
  const parts: string[] = [];
  if (change.choice !== undefined) parts.push(choiceWords(options, change.choice).label);
  if (change.source !== undefined) parts.push(`source ${choiceWords(options, change.source).label}`);
  if (change.refs !== undefined) parts.push(change.refs.length ? `refs: ${change.refs.join(', ')}` : 'no refs');
  if (change.strictness) parts.push(STRICTNESS_WORD[change.strictness]);
  if (change.why !== undefined) parts.push(change.why ? `“${change.why}”` : 'no why');
  if (change.details) parts.push(detailsText(options, change.details));
  return parts.join(', ');
}

/** "example/site", "example/site and example/shop", "a, b, c and 2 more". */
function repoNames(slugs: string[]): ReactNode {
  const shown = slugs.length > 4 ? slugs.slice(0, 3) : slugs;
  const more = slugs.length - shown.length;
  return shown.map((slug, i) => (
    <Fragment key={slug}>
      {i > 0 && (i === shown.length - 1 && !more ? ' and ' : ', ')}
      <span className="mono">{slug}</span>
      {i === shown.length - 1 && more > 0 && ` and ${more} more`}
    </Fragment>
  ));
}

/** What lowering changes for the repos the last check found on this layer. */
function lowerRepos(layer: string, last: LastDifferences | null | undefined): ReactNode {
  if (!last?.report) return 'Vulcan has not checked the repos yet, so it can’t say which ones differ today.';
  const { blocking, other } = layerDifferences(last.report, layer);
  if (!blocking.length && !other.length) return 'No repo differs today.';
  const one = (n: number, a: string, b: string) => (n === 1 ? a : b);
  return (
    <>
      {blocking.length > 0 && (
        <>
          {repoNames(blocking)} {one(blocking.length, 'blocks', 'block')} today and will not after this.
        </>
      )}
      {blocking.length > 0 && other.length > 0 && ' '}
      {other.length > 0 && (
        <>
          {repoNames(other)} {one(other.length, 'differs', 'differ')} today and {one(other.length, 'is', 'are')} already
          accepted, so nothing changes there.
        </>
      )}
    </>
  );
}

/** Plain words for lib/settings.mjs's row.source ("shipped:ours (no owner file)", "owner:/path"). */
export function sourceText(source: string): string {
  const shipped = /^shipped:(\S+)/.exec(source);
  if (shipped) return `the shipped set ${setLabel(shipped[1])}`;
  if (source.startsWith('owner')) return 'your settings file';
  return source;
}

interface Props {
  row: SettingsLayer;
  options: SettingsLayerOptions;
  /** False when the file is read-only or missing: rows show, Edit does not. */
  canEdit: boolean;
  /** Sends the change with If-Match; the screen handles 412 (reload) itself and rethrows. */
  onSave: (layer: string, change: SettingsLayerChange) => Promise<void>;
  /** The last differences check, for the lowering question; null while unknown. */
  differences?: LastDifferences | null;
  /** PANT-4054: how other repos differ on this layer, from GET /settings/differences. */
  flag?: LayerFlag;
}

export function LayerRow({ row, options, canEdit, onSave, differences, flag }: Props) {
  const id = row.layer;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => draftOf(row, options));
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState<SettingsProblem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tokenAsk, setTokenAsk] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [pending, setPending] = useState<SettingsLayerChange | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  // After a save the server's row is the new start, so the form reads as unchanged.
  useEffect(() => {
    setDraft(draftOf(row, options));
  }, [row]);

  const change = changeOf(row, options, draft);
  const changed = Object.keys(change).length > 0;
  const mark = changed ? 'changed' : saved !== null ? 'saved' : 'idle';

  function open() {
    setSaved(null);
    setDraft(draftOf(row, options));
    setProblems([]);
    setError(null);
    setTokenAsk(null);
    setEditing(true);
  }

  function close() {
    setSaved(null);
    setEditing(false);
    setPending(null);
    document.getElementById(`le-${id}`)?.focus();
  }

  async function send(next: SettingsLayerChange) {
    setProblems([]);
    setError(null);
    setSaving(true);
    try {
      await onSave(id, next);
      setTokenAsk(null);
      setPending(null);
      setSaved(savedLine(next, options));
      // Save layer goes quiet, so Cancel (now "close") takes the focus.
      document.getElementById(`lc-${id}`)?.focus();
    } catch (err) {
      if (err instanceof SettingsError && err.status === 401) {
        setTokenAsk(err.problems[0]?.message ?? 'Vulcan’s server needs its token to save.');
      } else if (err instanceof SettingsError && err.status === 412) {
        // The screen has read the file again and says so; this form is stale.
        setEditing(false);
      } else if (
        err instanceof SettingsError &&
        err.status === 422 &&
        err.problems.some((p) => p.rule === 'weaken-not-confirmed')
      ) {
        setPending(next);
      } else if (err instanceof SettingsError && err.problems.length) {
        setProblems(err.problems);
      } else {
        setError(plainError(err, 'Change the layer, then save again.'));
      }
    } finally {
      setSaving(false);
    }
  }

  function save(next: SettingsLayerChange) {
    if (lowersRequired(row, options, next)) setPending(next);
    else void send(next);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (changed) save(change);
  }

  function applyToken() {
    setSettingsToken(token);
    setToken('');
    void send(pending ?? change);
  }

  const lowerTo = pending?.not_chosen
    ? 'not chosen'
    : pending?.strictness && pending.strictness !== 'required'
      ? STRICTNESS_WORD[pending.strictness]
      : null;

  return (
    <li
      className={`layer${row.open ? ' empty' : ''}${editing ? ' open' : ''}${editing && changed ? ' changed' : ''}`}
      id={id}
      tabIndex={-1}
      data-testid="layer-row"
    >
      <div className="ln">
        <h3>{row.title}</h3>
        <LayerAbout options={options} />
      </div>
      <div className="lb">
        <div className="lw">
          {row.open ? (
            <p className="ch">Vulcan writes and checks nothing here until you choose.</p>
          ) : (
            <>
              <p className="ch">{row.choice && <ChoiceText options={options} value={row.choice} />}</p>
              {row.why && (
                <p className="why" title={`Why: ${row.why}`}>
                  Why: {row.why}
                </p>
              )}
              {row.details && Object.keys(row.details).length > 0 && (
                <p className="why" title={detailsText(options, row.details)}>
                  {detailsText(options, row.details)}
                </p>
              )}
            </>
          )}
          <p className="why" title={row.source}>From {sourceText(row.source)}</p>
        </div>
        {flag && (
          <Link className="rd" to={`/settings/differences?layer=${encodeURIComponent(id)}`} data-flag={flag.kind}>
            <span className={`badge b-${flag.kind}`}>
              <Icon name={flag.kind === 'advisory' && flag.noReason ? 'blank' : KIND[flag.kind].icon} />
              {KIND[flag.kind].word}
            </span>
            <span>{flag.text}</span>
          </Link>
        )}
      </div>
      <div className="ls">{row.open || !row.strictness ? <NotChosenPill /> : <StrictnessBadge strictness={row.strictness} />}</div>
      {canEdit && (
        <button
          className="btn le"
          id={`le-${id}`}
          type="button"
          aria-expanded={editing}
          aria-controls={`f-${id}`}
          aria-label={`${row.open ? 'Choose' : 'Edit'} ${row.title}`}
          onClick={() => (editing ? close() : open())}
        >
          {row.open ? 'Choose' : 'Edit'}
        </button>
      )}
      {canEdit && (
        <form className="form" id={`f-${id}`} hidden={!editing} onSubmit={submit} aria-label={`Edit ${row.title}`}>
          <div className="two">
            <div>
              {options.keyless ? (
                <>
                  <div className="f">
                    <label className="fl" htmlFor={`${id}-source`}>
                      Source
                    </label>
                    {options.sources ? (
                      <span className="sel">
                        <select
                          className="field"
                          id={`${id}-source`}
                          value={draft.source}
                          onChange={(e) => setDraft({ ...draft, source: e.target.value })}
                        >
                          {!draft.source && <option value="">Pick a source</option>}
                          {options.sources.map((s) => (
                            <option key={s} value={s} title={s}>
                              {choiceWords(options, s).label}
                            </option>
                          ))}
                        </select>
                      </span>
                    ) : (
                      <input
                        className="field"
                        id={`${id}-source`}
                        value={draft.source}
                        onChange={(e) => setDraft({ ...draft, source: e.target.value })}
                      />
                    )}
                  </div>
                  <div className="f">
                    <label className="fl" htmlFor={`${id}-refs`}>
                      Refs
                    </label>
                    <p className="hint" id={`${id}-refs-h`}>
                      Names only, split by commas. Never a key.
                    </p>
                    <input
                      className="field"
                      id={`${id}-refs`}
                      value={draft.refs}
                      aria-describedby={`${id}-refs-h`}
                      onChange={(e) => setDraft({ ...draft, refs: e.target.value })}
                    />
                  </div>
                </>
              ) : (
                <div className="f">
                  <label className="fl" htmlFor={`${id}-choice`}>
                    Choice
                  </label>
                  {options.choices ? (
                    <span className="sel">
                      <select
                        className="field"
                        id={`${id}-choice`}
                        value={draft.choice}
                        aria-describedby={draft.choice && choiceWords(options, draft.choice).about ? `${id}-choice-a` : undefined}
                        onChange={(e) => setDraft({ ...draft, choice: e.target.value })}
                      >
                        {!draft.choice && <option value="">Pick a choice</option>}
                        {options.choices.map((c) => (
                          <option key={c} value={c} title={c}>
                            {choiceWords(options, c).label}
                          </option>
                        ))}
                      </select>
                    </span>
                  ) : (
                    <input
                      className="field"
                      id={`${id}-choice`}
                      value={draft.choice}
                      onChange={(e) => setDraft({ ...draft, choice: e.target.value })}
                    />
                  )}
                  {draft.choice && choiceWords(options, draft.choice).about && (
                    <p className="hint" id={`${id}-choice-a`}>
                      {choiceWords(options, draft.choice).about}
                    </p>
                  )}
                </div>
              )}
              <div className="f">
                <label className="fl" htmlFor={`${id}-why`}>
                  Why
                </label>
                <p className="hint" id={`${id}-why-h`}>
                  One line. It is written into every repo’s rule file.
                </p>
                <input
                  className="field"
                  id={`${id}-why`}
                  value={draft.why}
                  aria-describedby={`${id}-why-h`}
                  onChange={(e) => setDraft({ ...draft, why: e.target.value })}
                />
              </div>
              {options.details && (
                <fieldset className="details">
                  <legend>Details</legend>
                  {Object.entries(options.details).map(([key, spec]) =>
                    spec.type === 'boolean' ? (
                      <div className="f" key={key}>
                        <label className="tick" htmlFor={`${id}-d-${key}`}>
                          <input
                            id={`${id}-d-${key}`}
                            type="checkbox"
                            checked={draft.details[key] === true}
                            onChange={(e) => setDraft({ ...draft, details: { ...draft.details, [key]: e.target.checked } })}
                          />
                          {detailLabel(options, key)}
                        </label>
                      </div>
                    ) : (
                      <div className="f" key={key}>
                        <label className="fl" htmlFor={`${id}-d-${key}`}>
                          {detailLabel(options, key)}
                        </label>
                        <span className="sel">
                          <select
                            className="field"
                            id={`${id}-d-${key}`}
                            value={String(draft.details[key] ?? '')}
                            onChange={(e) => setDraft({ ...draft, details: { ...draft.details, [key]: e.target.value } })}
                          >
                            {draft.details[key] === undefined && <option value="">Pick one</option>}
                            {(spec.values ?? []).map((v) => (
                              <option key={v} value={v} title={v}>
                                {detailValue(options, key, v)}
                              </option>
                            ))}
                          </select>
                        </span>
                      </div>
                    )
                  )}
                </fieldset>
              )}
            </div>
            <StrictnessField
              name={`${id}-strictness`}
              values={options.strictness}
              value={draft.strictness}
              onChange={(s) => setDraft({ ...draft, strictness: s })}
            />
          </div>

          {problems.length > 0 && (
            <div className="note n-error" role="alert">
              <Icon name="cross" />
              <div>
                <p>
                  <b>Not saved.</b> Vulcan’s server refused this layer:
                </p>
                <ul>
                  {problems.map((p, i) => (
                    <li key={i}>
                      <code>{p.path || id}</code> breaks the rule <code>{p.rule}</code>: {p.message}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          {error && (
            <p className="err" role="alert">
              <Icon name="cross" />
              <span>Not saved. {error}</span>
            </p>
          )}
          {tokenAsk && (
            <div className="note n-info" role="alert">
              <Icon name="question" />
              <div>
                <p>
                  <b>Vulcan needs its token to save.</b> {tokenAsk}
                </p>
                <p>Paste it here. It is kept only until you close Vulcan.</p>
                <div className="f">
                  <label className="fl" htmlFor={`${id}-token`}>
                    Server token
                  </label>
                  <input
                    className="field"
                    id={`${id}-token`}
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                  />
                </div>
                <div className="acts">
                  <button className="btn" type="button" disabled={!token.trim() || saving} onClick={applyToken}>
                    Use token and save
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="acts">
            <button
              className={`btn${changed ? ' go' : ''}`}
              type="submit"
              disabled={saving || !changed}
              aria-label={`${saving ? 'Saving' : 'Save layer'} ${row.title}`}
            >
              {saving ? 'Saving…' : 'Save layer'}
            </button>
            <button className="btn" type="button" id={`lc-${id}`} onClick={close}>
              Cancel
            </button>
            {!row.open && (
              <button className="btn txt" type="button" disabled={saving} onClick={() => save({ not_chosen: true })}>
                Mark as not chosen
              </button>
            )}
            <div className="said">
              <Mark state={mark} saved="Saved. The next run uses this." />
              {mark === 'saved' && saved && (
                <p className="hint saved-now" data-testid="saved-now">
                  Saved now: {saved}.
                </p>
              )}
            </div>
          </div>
        </form>
      )}
      <ConfirmDialog
        open={pending !== null}
        title={lowerTo ? `Lower ${row.title} to ${lowerTo}?` : `Lower ${row.title}?`}
        body={
          <>
            {lowerTo
              ? 'A repo that differs will no longer block.'
              : `${row.title} is Required. Changing its choice means repos that differ stop being blocked.`}{' '}
            {lowerRepos(id, differences)} The next run writes the new rule into every repo.
          </>
        }
        confirmLabel={lowerTo ? `Lower to ${lowerTo}` : 'Change it'}
        cancelLabel="Keep Required"
        onConfirm={() => {
          const next = pending;
          setPending(null);
          if (next) void send({ ...next, confirm_weaken: id });
        }}
        onCancel={() => setPending(null)}
      />
    </li>
  );
}
