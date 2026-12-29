// vs-14: the setup walk (ui-notes §6), as drawn in
// .pHive/design/app-look/2b-setup-step.html and 2c-setup-review.html.
//
// One step per layer, in the order GET /settings/sets sends them (the CLI's
// LAYERS order), then a review. Each step is prefilled from the chosen set's
// record; a layer the set leaves open shows empty fields. Skip records
// {not_chosen: true}. Back keeps later answers. Nothing is written until the
// review's one Save, which goes to POST /settings/init; a refusal for one
// layer sends the owner back to that step with the server's message. Under
// the picked choice, "Seen in N repos" says how many registered repos use it
// (GET /settings/differences's choice_counts); hidden when N is 0 or unknown.
// Every
// string from the server is rendered as React text (S-27).
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  SettingsError,
  setSettingsToken,
  type SettingsLayerOptions,
  type SettingsProblem,
  type SettingsRecord,
  type SettingsChoiceCounts,
  type SettingsSet,
  type SettingsSetStep,
  type Strictness
} from '../api';
import { Band, Icon, plainError } from '../parts';
import { choiceWords } from '../words';
import { ChoiceText, LayerAbout } from './ChoiceText';
import { ConfirmDialog } from './ConfirmDialog';
import { LayerRack } from './LayerRack';
import { StrictnessBadge, NotChosenPill } from './StrictnessBadge';
import { StrictnessField } from './StrictnessField';
import { setLabel } from './SetPicker';

const ALL_STRICTNESS: Strictness[] = ['required', 'preferred', 'allowed', 'off'];

type Mark = 'kept' | 'changed' | 'skipped';

interface Entry {
  mark: Mark;
  record: SettingsRecord;
}

interface Draft {
  choice: string;
  source: string;
  refs: string;
  strictness: Strictness | null;
  why: string;
}

const MARK_WORD: Record<Mark, string> = { kept: 'Kept', changed: 'Changed', skipped: 'Not chosen' };

function draftOf(record: SettingsRecord | undefined): Draft {
  if (!record || record.not_chosen)
    return { choice: '', source: '', refs: '', strictness: null, why: '' };
  return {
    choice: record.choice ?? '',
    source: record.source ?? '',
    refs: (record.refs ?? []).join(', '),
    strictness: record.strictness ?? null,
    why: record.why ?? ''
  };
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.choice === b.choice &&
    a.source === b.source &&
    a.refs === b.refs &&
    a.strictness === b.strictness &&
    a.why === b.why
  );
}

function hasValue(d: Draft): boolean {
  return Boolean(d.choice || d.source || d.refs || d.strictness || d.why);
}

/** The record a draft saves. The set's details are kept while its choice is kept. */
function recordOf(draft: Draft, step: SettingsSetStep, keyless: boolean): SettingsRecord {
  const record: SettingsRecord = {};
  if (keyless) {
    record.source = draft.source;
    const refs = draft.refs
      .split(',')
      .map((r) => r.trim())
      .filter(Boolean);
    if (refs.length) record.refs = refs;
  } else {
    record.choice = draft.choice;
  }
  if (draft.strictness) record.strictness = draft.strictness;
  if (draft.why.trim()) record.why = draft.why.trim();
  if (!keyless && step.record.details && draft.choice === step.record.choice)
    record.details = step.record.details;
  return record;
}

/** "layers.tickets.strictness" → "tickets". */
function layerOfPath(path: string): string | null {
  return /^layers\.([^.]+)/.exec(path)?.[1] ?? null;
}

interface Props {
  set: SettingsSet;
  /** GET /settings's options: the choices, sources and strictness each layer allows. */
  options: SettingsLayerOptions[];
  /** Repos that use each choice, per layer; null or missing while unknown. */
  fleet?: SettingsChoiceCounts | null;
  /** Where the file will be written (GET /settings's path). */
  path: string;
  /** Back from the first step: to the set picker. */
  onBack: () => void;
  /** POST /settings/init. Throws a SettingsError when the server refuses. */
  onSave: (layers: Record<string, SettingsRecord>) => Promise<void>;
  /** "Review all 16 now" opens on the review with every layer as the set has it. */
  startOnReview?: boolean;
}

export function Walk({
  set,
  options,
  fleet = null,
  path,
  onBack,
  onSave,
  startOnReview = false
}: Props) {
  const steps = set.steps;
  const total = steps.length;
  const optionsOf = new Map(options.map((o) => [o.layer, o]));
  const [index, setIndex] = useState(startOnReview ? total : 0);
  const [reached, setReached] = useState(startOnReview ? total : 0);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [draft, setDraft] = useState<Draft>(() => draftOf(steps[0]?.record));
  const [askSkip, setAskSkip] = useState(false);
  const [need, setNeed] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, SettingsProblem[]>>({});
  const [saveProblems, setSaveProblems] = useState<SettingsProblem[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [tokenAsk, setTokenAsk] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, [index]);

  const onReview = index >= total;
  const step = onReview ? null : steps[index];
  const opt: SettingsLayerOptions | null = step
    ? (optionsOf.get(step.layer) ?? {
        layer: step.layer,
        title: step.title,
        keyless: step.record.source !== undefined,
        choices: null,
        sources: null,
        strictness: ALL_STRICTNESS,
        details: null
      })
    : null;
  const prefill = step ? draftOf(step.record) : null;
  const changed = step && prefill ? step.open || !sameDraft(draft, prefill) : false;

  function goTo(next: number) {
    setNeed(null);
    setAskSkip(false);
    setIndex(next);
    setReached((r) => Math.max(r, next));
    if (next < total) {
      const s = steps[next];
      setDraft(draftOf(entries[s.layer]?.record ?? s.record));
    }
  }

  function answer(entry: Entry) {
    if (!step) return;
    setEntries((e) => ({ ...e, [step.layer]: entry }));
    setProblems((p) => ({ ...p, [step.layer]: [] }));
    goTo(index + 1);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!step || !opt || !prefill) return;
    if (!changed) {
      answer({ mark: step.open ? 'skipped' : 'kept', record: step.record });
      return;
    }
    const value = opt.keyless ? draft.source : draft.choice;
    if (!value || !draft.strictness) {
      setNeed(`Pick a ${opt.keyless ? 'source' : 'choice'} and how strict, or skip this layer.`);
      return;
    }
    answer({ mark: 'changed', record: recordOf(draft, step, opt.keyless) });
  }

  function skip() {
    if (hasValue(draft)) setAskSkip(true);
    else answer({ mark: 'skipped', record: { not_chosen: true } });
  }

  function back() {
    if (index === 0) onBack();
    else goTo(index - 1);
  }

  const layers: Record<string, SettingsRecord> = Object.fromEntries(
    steps.map((s) => [s.layer, entries[s.layer]?.record ?? s.record])
  );
  const counts = { kept: 0, changed: 0, skipped: 0 };
  for (const s of steps) counts[entries[s.layer]?.mark ?? (s.open ? 'skipped' : 'kept')] += 1;

  async function save() {
    setSaveProblems([]);
    setSaveError(null);
    setSaving(true);
    try {
      await onSave(layers);
      setTokenAsk(null);
    } catch (err) {
      if (err instanceof SettingsError && err.status === 401) {
        setTokenAsk(err.problems[0]?.message ?? 'Vulcan’s server needs its token to save.');
      } else if (err instanceof SettingsError && err.problems.length) {
        const first = steps.findIndex((s) =>
          err.problems.some((p) => layerOfPath(p.path) === s.layer)
        );
        if (first >= 0) {
          const byLayer: Record<string, SettingsProblem[]> = {};
          for (const p of err.problems) {
            const l = layerOfPath(p.path);
            if (l) (byLayer[l] ??= []).push(p);
          }
          setProblems(byLayer);
          goTo(first);
        } else {
          setSaveProblems(err.problems);
        }
      } else {
        setSaveError(plainError(err, 'Try Save settings again.'));
      }
    } finally {
      setSaving(false);
    }
  }

  function applyToken() {
    setSettingsToken(token);
    setToken('');
    void save();
  }

  const progress = (
    <div className="prog">
      <p>
        <b>{onReview ? 'Review' : `Step ${index + 1} of ${total}`}</b>
      </p>
      <ol aria-hidden="true">
        {steps.map((s, i) => {
          const e = entries[s.layer];
          const cls =
            i === index ? 'here' : e ? (e.mark === 'skipped' ? 'skipped' : 'answered') : '';
          return <li key={s.layer} className={cls} />;
        })}
      </ol>
    </div>
  );

  const rail = (
    <nav aria-label="Steps" className="rail">
      <ol role="list" className="steps">
        {steps.map((s, i) => {
          const e = entries[s.layer];
          const inner = (
            <>
              <span className="no">{i + 1}</span>
              <span className="sn">{s.title}</span>
              <span className="sw">
                {i === index ? (
                  'You are here'
                ) : e ? (
                  MARK_WORD[e.mark]
                ) : (
                  <span className="sr">Not reached yet</span>
                )}
              </span>
            </>
          );
          return (
            <li key={s.layer} className={i === index ? 'here' : ''}>
              {i === index ? (
                <span aria-current="step">{inner}</span>
              ) : i <= reached ? (
                <button type="button" className="btn txt" onClick={() => goTo(i)}>
                  {inner}
                </button>
              ) : (
                <span>{inner}</span>
              )}
            </li>
          );
        })}
        <li className={onReview ? 'here' : ''}>
          {onReview ? (
            <span aria-current="step">
              <span className="no" />
              <span className="sn">Review</span>
              <span className="sw">You are here</span>
            </span>
          ) : reached >= total ? (
            <button type="button" className="btn txt" onClick={() => goTo(total)}>
              <span className="no" />
              <span className="sn">Review</span>
              <span className="sw" />
            </button>
          ) : (
            <span>
              <span className="no" />
              <span className="sn">Review</span>
              <span className="sw">
                <span className="sr">Not reached yet</span>
              </span>
            </span>
          )}
        </li>
      </ol>
    </nav>
  );

  if (onReview) {
    const reviewRow = (s: SettingsSetStep, i: number) => {
      const rec = layers[s.layer];
      const mark = entries[s.layer]?.mark ?? (s.open ? 'skipped' : 'kept');
      const value = rec.not_chosen
        ? null
        : (rec.choice ?? (rec.source ? `source ${rec.source}` : null));
      return (
        <li
          key={s.layer}
          className={`layer${rec.not_chosen ? ' empty' : ''}`}
          id={`r-${s.layer}`}
          tabIndex={-1}
          data-testid="review-row"
        >
          <div className="ln">
            <h3>{s.title}</h3>
            <LayerAbout options={optionsOf.get(s.layer)} />
          </div>
          <button className="btn le" type="button" onClick={() => goTo(i)}>
            {rec.not_chosen ? 'Choose' : 'Edit'}
            <span className="sr"> {s.title}</span>
          </button>
          <div className="lb">
            {value ? (
              <p className="ch">
                <ChoiceText options={optionsOf.get(s.layer)} value={value} />
              </p>
            ) : (
              <p className="why">Vulcan writes and checks nothing here until you choose.</p>
            )}
          </div>
          <p className={`did d-${mark}`}>{MARK_WORD[mark]}</p>
          <div className="ls">
            {rec.not_chosen || !rec.strictness ? (
              <NotChosenPill />
            ) : (
              <StrictnessBadge strictness={rec.strictness} />
            )}
          </div>
        </li>
      );
    };
    const markOf = (s: SettingsSetStep) => entries[s.layer]?.mark ?? (s.open ? 'skipped' : 'kept');
    const indexed = steps.map((s, i) => ({ s, i }));
    const open = indexed.filter(({ s }) => markOf(s) !== 'kept');
    const kept = indexed.filter(({ s }) => markOf(s) === 'kept');
    return (
      <>
        <Band>
          <h1 id="rev-h" tabIndex={-1} ref={headingRef}>
            Review
          </h1>
          <p className="say">This is how every repo will be made. Nothing is saved yet.</p>
          <p className="count">
            Based on {setLabel(set.name)}: {counts.kept} kept, {counts.changed} changed,{' '}
            {counts.skipped} not chosen.
          </p>
        </Band>
        <div className="in body">
          <LayerRack
            idPrefix="r-"
            cells={steps.map((s) => {
              const rec = layers[s.layer];
              return {
                layer: s.layer,
                title: s.title,
                strictness: rec.not_chosen ? null : (rec.strictness ?? null)
              };
            })}
          />
          <section className="review" aria-labelledby="rev-h">
            {open.length > 0 && (
              <>
                <h2>Changed or not chosen</h2>
                <ol role="list" className="layers rev">
                  {open.map(({ s, i }) => reviewRow(s, i))}
                </ol>
              </>
            )}
            {kept.length > 0 && (
              <details className="fold kept" open>
                <summary>
                  {kept.length} kept from {setLabel(set.name)}
                </summary>
                <ol role="list" className="layers rev">
                  {kept.map(({ s, i }) => reviewRow(s, i))}
                </ol>
              </details>
            )}
            {saveProblems.length > 0 && (
              <div className="note n-error" role="alert">
                <Icon name="cross" />
                <div>
                  <p>
                    <b>Not saved.</b> Vulcan’s server refused the settings:
                  </p>
                  <ul>
                    {saveProblems.map((p, i) => (
                      <li key={i}>
                        {p.path && <code>{p.path}</code>} {p.message}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
            {saveError && (
              <p className="err" role="alert">
                <Icon name="cross" />
                <span>Not saved. {saveError}</span>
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
                    <label className="fl" htmlFor="setup-token">
                      Server token
                    </label>
                    <input
                      className="field"
                      id="setup-token"
                      type="password"
                      autoComplete="off"
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                    />
                  </div>
                  <div className="acts">
                    <button
                      className="btn go"
                      type="button"
                      disabled={!token.trim() || saving}
                      onClick={applyToken}
                    >
                      Use token and save
                    </button>
                  </div>
                </div>
              </div>
            )}
            <div className="savebar">
              <p>
                Saves one file, <span className="mono">{path}</span>. No repo changes until the next
                run.
              </p>
              <div className="acts">
                <button
                  className="btn go"
                  type="button"
                  disabled={saving}
                  onClick={() => void save()}
                >
                  {saving ? 'Saving…' : 'Save settings'}
                </button>
                <button className="btn back" type="button" onClick={back}>
                  <Icon name="left" />
                  Back
                </button>
              </div>
            </div>
          </section>
        </div>
      </>
    );
  }

  if (!step || !opt) return null;
  const id = `w-${step.layer}`;
  const stepProblems = problems[step.layer] ?? [];
  const picked = opt.keyless ? draft.source : draft.choice;
  const seen = picked && fleet?.[step.layer] ? (fleet[step.layer][picked] ?? 0) : 0;

  return (
    <>
      <Band>
        <h1>Set up settings</h1>
        <p className="say">Starting from {setLabel(set.name)}. Nothing is saved until the end.</p>
        {progress}
      </Band>
      <div className="in body">
        <div className="walk over">
          <form className="card" onSubmit={submit} aria-labelledby={`${id}-h`} noValidate>
            <h2 id={`${id}-h`} tabIndex={-1} ref={headingRef}>
              <span className="sr">{`Step ${index + 1} of ${total}: `}</span> {step.title}
            </h2>
            {opt.about && <p className="lead">{opt.about}</p>}
            {step.open ? (
              <p className="prefill">
                We haven’t chosen this yet. Choose now, or skip to leave it not chosen.
              </p>
            ) : (
              <p className="prefill">
                {set.name === 'ours' ? 'Our' : `${setLabel(set.name)}’s`} choice is filled in. Keep
                it, change it or skip it.
              </p>
            )}
            <div className="two">
              <div>
                {opt.keyless ? (
                  <>
                    <div className="f">
                      <label className="fl" htmlFor={`${id}-source`}>
                        Source
                      </label>
                      {opt.sources ? (
                        <span className="sel">
                          <select
                            className="field"
                            id={`${id}-source`}
                            value={draft.source}
                            onChange={(e) => setDraft({ ...draft, source: e.target.value })}
                          >
                            {!draft.source && <option value="">Pick a source</option>}
                            {opt.sources.map((s) => (
                              <option key={s} value={s} title={s}>
                                {choiceWords(opt, s).label}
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
                      <input
                        className="field"
                        id={`${id}-refs`}
                        value={draft.refs}
                        aria-describedby={`${id}-refs-h`}
                        onChange={(e) => setDraft({ ...draft, refs: e.target.value })}
                      />
                      <p className="hint" id={`${id}-refs-h`}>
                        Names only, split by commas. Never a key.
                      </p>
                    </div>
                  </>
                ) : (
                  <div className="f">
                    <label className="fl" htmlFor={`${id}-choice`}>
                      Choice
                    </label>
                    {opt.choices ? (
                      <span className="sel">
                        <select
                          className="field"
                          id={`${id}-choice`}
                          value={draft.choice}
                          aria-describedby={draft.choice && choiceWords(opt, draft.choice).about ? `${id}-choice-a` : undefined}
                          onChange={(e) => setDraft({ ...draft, choice: e.target.value })}
                        >
                          {!draft.choice && <option value="">Pick a choice</option>}
                          {opt.choices.map((c) => (
                            <option key={c} value={c} title={c}>
                              {choiceWords(opt, c).label}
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
                    {draft.choice && choiceWords(opt, draft.choice).about && (
                      <p className="hint" id={`${id}-choice-a`}>
                        {choiceWords(opt, draft.choice).about}
                      </p>
                    )}
                  </div>
                )}
                <div className="f">
                  <label className="fl" htmlFor={`${id}-why`}>
                    Why
                  </label>
                  <input
                    className="field"
                    id={`${id}-why`}
                    value={draft.why}
                    aria-describedby={`${id}-why-h`}
                    onChange={(e) => setDraft({ ...draft, why: e.target.value })}
                  />
                  <p className="hint" id={`${id}-why-h`}>
                    One line. It is written into every repo’s rule file.
                  </p>
                </div>
                {seen > 0 && (
                  <div className="note n-info" data-testid="fleet-hint">
                    <Icon name="info" />
                    <div>
                      <p>
                        <b>Good to know.</b> Seen in {seen} {seen === 1 ? 'repo' : 'repos'}:{' '}
                        <span title={picked}>{choiceWords(opt, picked).label}</span>. This is only what
                        Vulcan found. It changes nothing.
                      </p>
                    </div>
                  </div>
                )}
              </div>
              <StrictnessField
                name={`${id}-strictness`}
                values={opt.strictness}
                value={draft.strictness}
                onChange={(s) => setDraft({ ...draft, strictness: s })}
              />
            </div>

            {stepProblems.length > 0 && (
              <div className="note n-error" role="alert">
                <Icon name="cross" />
                <div>
                  <p>
                    <b>Not saved.</b> Vulcan’s server refused this layer:
                  </p>
                  <ul>
                    {stepProblems.map((p, i) => (
                      <li key={i}>
                        <code>{p.path}</code> breaks the rule <code>{p.rule}</code>: {p.message}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
            {need && (
              <p className="err" role="alert">
                <Icon name="cross" />
                <span>{need}</span>
              </p>
            )}

            <div className="acts walkacts">
              <button className="btn go" type="submit">
                {changed ? 'Save choice and continue' : 'Keep and continue'}
              </button>
              <button
                className="btn"
                type="button"
                aria-describedby={`${id}-skip-h`}
                onClick={skip}
              >
                Skip this layer
              </button>
              <button
                className="btn txt"
                type="button"
                aria-describedby={`${id}-skip-h`}
                onClick={() => goTo(total)}
              >
                Review all {total} now
              </button>
              <button className="btn back" type="button" onClick={back}>
                <Icon name="left" />
                Back
              </button>
              <p className="hint" id={`${id}-skip-h`}>
                Skipping records “Not chosen”. You can choose later in Settings. The review opens
                with the layers you have not answered as this set has them. It saves nothing.
              </p>
            </div>
          </form>
          {rail}
        </div>
      </div>
      <ConfirmDialog
        open={askSkip}
        title={`Skip ${step.title}?`}
        body="Skip clears your choice for this layer and records Not chosen."
        confirmLabel="Skip"
        cancelLabel="Keep it"
        onConfirm={() => {
          setAskSkip(false);
          answer({ mark: 'skipped', record: { not_chosen: true } });
        }}
        onCancel={() => setAskSkip(false)}
      />
    </>
  );
}
