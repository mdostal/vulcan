// vs-15: the repo differences screen, routed at "/settings/differences"
// (App.tsx). Look: .pHive/design/app-look/3-differences.html; words:
// .pHive/epics/vulcan-settings/docs/ui-notes.md §4 and §7.
//
// It draws GET /settings/differences (server/settings-routes.mjs, vs-08's
// report): per repo and override entry, the owner value, the repo value,
// strictness, reason, the commit it was read at, and the status the server
// gave; where each reason stands (waiting, or accepted on a date); a rule file
// the repo wrote itself; and the header totals. Only server fields are shown;
// the one thing worked out here is which of the three words (Blocking,
// Advisory, Information) a status reads as.
//
// Read-only. The screen never writes a repo override and never accepts a
// deviation: that stays `vulcan settings accept-deviation` (B8, S-25), and the
// screen shows the command. Its controls only filter rows and read again.
//
// Reasons come from other repos' files, so they are text and only text
// (S-6, S-27): React escapes them, nothing is parsed as HTML or Markdown, and
// an @mention is just characters.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  getSettings,
  getSettingsDifferences,
  type SettingsDifferenceRepo,
  type SettingsDifferenceRow,
  type SettingsDifferenceTotals,
  type SettingsDifferences as DifferencesBody,
  type SettingsLayerOptions
} from '../api';
import { ChoiceText } from '../components/ChoiceText';
import { NotChosenPill, StrictnessBadge } from '../components/StrictnessBadge';
import { Band, Icon, Waiting, plainError, type IconName } from '../parts';

export const ACCEPT_COMMAND = 'vulcan settings accept-deviation';

type Kind = 'blocking' | 'advisory' | 'information';

const KIND: Record<Kind, { word: string; icon: IconName }> = {
  blocking: { word: 'Blocking', icon: 'octagon' },
  advisory: { word: 'Advisory', icon: 'page' },
  information: { word: 'Information', icon: 'info' }
};

/** One difference: a row the server sent that isn't the same as the owner's. */
interface Difference {
  key: string;
  repo: SettingsDifferenceRepo;
  row: SettingsDifferenceRow;
  kind: Kind;
  /** A required layer the repo differs on, not accepted yet: the CLI can accept it. */
  waits: boolean;
  /** A rule file the repo wrote itself: its path. Not an override row. */
  rule?: string;
}

/** The filter value and title of the repo-owned rule file row (not a layer id). */
const RULE_FILE = 'rule_file';

/**
 * Which word a server status reads as (lib/settings.mjs resolveRepoOverride):
 * a refused file or an unaccepted deviation blocks; an accepted deviation, a
 * Preferred layer or a missing reason is advice; anything else is information.
 */
function kindOf(row: SettingsDifferenceRow): Kind {
  const s = row.status;
  if (row.layer === null || s.startsWith('refused') || s.startsWith('deviation (blocking)')) return 'blocking';
  if (s.startsWith('deviation, accepted') || row.strictness === 'preferred' || s.includes('reason missing')) return 'advisory';
  return 'information';
}

/** Rows equal to the owner's don't differ; the server's per-layer counts skip them too. */
function differs(row: SettingsDifferenceRow): boolean {
  return !row.status.startsWith('same as owner');
}

function differencesOf(body: DifferencesBody): Difference[] {
  const out: Difference[] = [];
  for (const repo of body.repos) {
    if (repo.error) continue;
    repo.rows.filter(differs).forEach((row, i) => {
      out.push({
        key: `${repo.slug}:${row.layer ?? 'file'}:${i}`,
        repo,
        row,
        kind: kindOf(row),
        waits: row.status.startsWith('deviation (blocking)')
      });
    });
    if (repo.rule_file?.state === 'repo_owned') {
      out.push({
        key: `${repo.slug}:${RULE_FILE}`,
        repo,
        row: {
          layer: null,
          owner: 'The file Vulcan writes',
          repo: 'Its own file',
          strictness: null,
          reason: null,
          status: 'repo_owned'
        },
        kind: 'information',
        waits: false,
        rule: repo.rule_file.path
      });
    }
  }
  // Blocking rows first, then Advisory, then Information, as drawn (vs-20);
  // within a kind the server's order stays.
  return out.sort((x, y) => KIND_ORDER[x.kind] - KIND_ORDER[y.kind]);
}

const KIND_ORDER: Record<Kind, number> = { blocking: 0, advisory: 1, information: 2 };

/** What the layer filter and Layer column go by: the layer id, or the rule file row's. */
function layerOf(d: Difference): string | null {
  return d.rule ? RULE_FILE : d.row.layer;
}

const pad = (n: number) => String(n).padStart(2, '0');
const dayMonth = (d: Date, now: Date) =>
  d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });

/** "today at 10:14", or "on 28 December at 10:14" once the day has turned. */
export function checkedWhen(at: Date, now = new Date()): string {
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  return at.toDateString() === now.toDateString() ? `today at ${time}` : `on ${dayMonth(at, now)} at ${time}`;
}

/** "12 December" for an accepted_at, or null when it doesn't read as a date. */
export function acceptedOn(iso: string | undefined, now = new Date()): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : dayMonth(d, now);
}

const SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA = /^[0-9a-f]{7,64}$/i;

/** The override file on GitHub at the commit that was read, when slug and sha look like GitHub's. */
function fileUrl(repo: SettingsDifferenceRepo): string | null {
  if (!SLUG.test(repo.slug) || !repo.commit_sha || !SHA.test(repo.commit_sha)) return null;
  return `https://github.com/${repo.slug}/blob/${repo.commit_sha}/.vulcan/settings.yaml`;
}

function StatusBadge({ kind }: { kind: Kind }) {
  return (
    <span className={`badge b-${kind}`} data-kind={kind}>
      <Icon name={KIND[kind].icon} />
      {KIND[kind].word}
    </span>
  );
}

function Strictness({ value }: { value: SettingsDifferenceRow['strictness'] }) {
  if (value === 'open') return <NotChosenPill />;
  if (!value) return null;
  return <StrictnessBadge strictness={value} />;
}

/** The server's totals; worked out from the rows only when a server sends none. */
function totalsOf(body: DifferencesBody, diffs: Difference[]): SettingsDifferenceTotals {
  if (body.totals) return body.totals;
  const checked = body.repos.length;
  const unread = body.repos.filter((r) => r.error).length;
  const differ = new Set(diffs.map((d) => d.repo.slug)).size;
  const block = new Set(diffs.filter((d) => d.kind === 'blocking').map((d) => d.repo.slug)).size;
  return { checked, follow: checked - unread - differ, differ, block, unread };
}

function countLine({ checked: n, follow, differ, block, unread }: SettingsDifferenceTotals): string {
  const parts = [`${follow} ${follow === 1 ? 'follows' : 'follow'} every layer`, `${differ} ${differ === 1 ? 'differs' : 'differ'}`];
  if (differ) parts[1] += `, ${block} of those ${block === 1 ? 'blocks' : 'block'}`;
  if (unread) parts.push(`${unread} could not be read`);
  return `${n} ${n === 1 ? 'repo' : 'repos'} checked: ${parts.join(', ')}.`;
}

type Show = 'all' | 'noreason' | 'required';

export function SettingsDifferences() {
  const [params] = useSearchParams();
  const [body, setBody] = useState<DifferencesBody | null>(null);
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  const [options, setOptions] = useState<Map<string, SettingsLayerOptions>>(new Map());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [layer, setLayer] = useState<string>(params.get('layer') ?? '');
  const [show, setShow] = useState<Show>('all');

  const load = useCallback(async () => {
    setChecking(true);
    try {
      setBody(await getSettingsDifferences());
      setCheckedAt(new Date());
      setLoadError(null);
    } catch (err) {
      setLoadError(plainError(err, 'Check again, or run vulcan settings differences.'));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // Layer titles and choice words are a nicety: the list works on ids if settings can't be read.
    getSettings().then(
      (s) => {
        setTitles(new Map(s.layers.map((l) => [l.layer, l.title])));
        setOptions(new Map((s.options ?? []).map((o) => [o.layer, o])));
      },
      () => {}
    );
  }, [load]);

  const diffs = useMemo(() => (body ? differencesOf(body) : []), [body]);
  const title = (id: string | null) => (id === null ? 'Settings file' : id === RULE_FILE ? 'Rule file' : titles.get(id) ?? id);

  const band = (
    <Band>
      <Link className="up" to="/settings">
        <Icon name="left" />
        Back to settings
      </Link>
      <h1>Repo differences</h1>
      <p className="say">A repo may differ. Vulcan shows how and why, and leaves it alone.</p>
      {body && (
        <p className="count" data-testid="differences-count">
          {countLine(totalsOf(body, diffs))}
        </p>
      )}
    </Band>
  );

  if (!body && loadError) {
    return (
      <div className="differences">
        {band}
        <div className="in body">
          <div className="note n-error" role="alert">
            <Icon name="cross" />
            <div>
              <p>
                <b>Repo differences could not be read.</b> {loadError}
              </p>
              <div className="acts">
                <button className="btn" type="button" onClick={() => void load()}>
                  Check again
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!body) {
    return (
      <div className="differences">
        {band}
        <div className="in body">
          <Waiting testId="differences-loading">Reading each repo’s settings…</Waiting>
        </div>
      </div>
    );
  }

  const layers = [...new Set(diffs.map(layerOf).filter((l): l is string => l !== null))];
  const shown = diffs.filter(
    (d) =>
      (!layer || layerOf(d) === layer) &&
      (show !== 'noreason' || (!d.row.reason && !d.rule)) &&
      (show !== 'required' || d.row.strictness === 'required')
  );
  const unread = body.repos.filter((r) => r.error);
  const waiting = diffs.filter((d) => d.waits);

  return (
    <div className="differences">
      {band}
      <div className="in body">
        <dl className="means over" aria-label="What the words mean">
          <div>
            <dt>
              <StatusBadge kind="blocking" />
            </dt>
            <dd>
              A Required layer the repo differs on, or a settings file Vulcan refused. Vulcan’s check of that repo fails until
              the repo follows the layer, or you accept its difference on the command line:{' '}
              <code className="mono">{ACCEPT_COMMAND} &lt;repo&gt; &lt;layer&gt;</code>. Your setting stays as it is.
            </dd>
          </div>
          <div>
            <dt>
              <StatusBadge kind="advisory" />
            </dt>
            <dd>Only advice: a Preferred layer, a difference you accepted, or a difference with no reason written.</dd>
          </div>
          <div>
            <dt>
              <StatusBadge kind="information" />
            </dt>
            <dd>Shown so that you know. There is nothing to do.</dd>
          </div>
        </dl>

        {loadError && (
          <div className="note n-error" role="alert">
            <Icon name="cross" />
            <div>
              <p>
                <b>Checking again did not work.</b> {loadError} These are the differences from the last check.
              </p>
            </div>
          </div>
        )}

        <form className="tools" aria-label="Filter differences" onSubmit={(e) => e.preventDefault()}>
          {layers.length > 0 && (
            <>
              <div className="f">
                <label className="fl" htmlFor="diff-layer">
                  Layer
                </label>
                <span className="sel">
                  <select className="field" id="diff-layer" value={layer} onChange={(e) => setLayer(e.target.value)}>
                    <option value="">All layers</option>
                    {layers.map((id) => (
                      <option key={id} value={id}>
                        {title(id)}
                      </option>
                    ))}
                    {layer && !layers.includes(layer) && <option value={layer}>{title(layer)}</option>}
                  </select>
                </span>
              </div>
              <fieldset className="seg">
                <legend className="fl">Show</legend>
                <div>
                  {(
                    [
                      ['all', 'All'],
                      ['noreason', 'No reason'],
                      ['required', 'Required only']
                    ] as Array<[Show, string]>
                  ).map(([value, word]) => (
                    <label key={value}>
                      <input type="radio" name="show" value={value} checked={show === value} onChange={() => setShow(value)} />
                      <span>{word}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          )}
          <div className="chk">
            <p className="hint">
              {checking ? 'Checking…' : checkedAt ? `Last checked ${checkedWhen(checkedAt)}` : 'Never checked.'}
            </p>
            <button className="btn" type="button" onClick={() => void load()} disabled={checking}>
              Check again
            </button>
          </div>
        </form>

        {diffs.length === 0 && unread.length === 0 ? (
          <div className="note n-done" role="status" data-testid="differences-empty">
            <Icon name="tick" />
            <div>
              <p>
                <b>Every repo follows the owner settings.</b>{' '}
                {body.repos.length === 0
                  ? 'There are no repos to check yet.'
                  : 'No repo’s .vulcan/settings.yaml differs from your settings.'}
              </p>
            </div>
          </div>
        ) : (
          diffs.length > 0 && (
            <>
              <p className="sr" role="status">
                {shown.length === 1 ? '1 difference shown.' : `${shown.length} differences shown.`}
              </p>
              <table className="diffs" role="table">
                <caption className="sr">Repos that differ from your settings</caption>
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      Status
                    </th>
                    <th role="columnheader" scope="col">
                      Repo and commit
                    </th>
                    <th role="columnheader" scope="col">
                      Layer
                    </th>
                    <th role="columnheader" scope="col">
                      The repo has
                    </th>
                    <th role="columnheader" scope="col">
                      Your setting and strictness
                    </th>
                    <th role="columnheader" scope="col">
                      Reason
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {shown.map((d) => {
                    const url = fileUrl(d.repo);
                    const accepted = d.row.reason_state === 'accepted' ? acceptedOn(d.row.accepted_at) : null;
                    return (
                      <tr role="row" key={d.key} className={`r-${d.kind}`} data-testid="difference-row" data-kind={d.kind}>
                        <td role="cell" data-l="Status">
                          <StatusBadge kind={d.kind} />
                          <span className="sha" data-testid="server-status" title={d.rule}>
                            {d.row.status}
                          </span>
                        </td>
                        <th role="rowheader" scope="row">
                          {url ? (
                            <a className="lk mono" href={url} target="_blank" rel="noreferrer noopener">
                              {d.repo.slug}
                            </a>
                          ) : (
                            <span className="mono">{d.repo.slug}</span>
                          )}
                          {d.repo.commit_sha && (
                            <span className="sha">
                              at <span className="mono">{d.repo.commit_sha.slice(0, 7)}</span>
                              {d.repo.ref && <> on {d.repo.ref}</>}
                            </span>
                          )}
                        </th>
                        <td role="cell" data-l="Layer">
                          <span className="ly">{title(layerOf(d))}</span>
                        </td>
                        <td role="cell" data-l="The repo has">
                          <span className="ch">
                            {d.row.repo ? <ChoiceText options={d.row.layer ? options.get(d.row.layer) : undefined} value={d.row.repo} /> : '—'}
                          </span>
                        </td>
                        <td role="cell" data-l="Your setting">
                          <span>
                            {d.row.owner ? <ChoiceText options={d.row.layer ? options.get(d.row.layer) : undefined} value={d.row.owner} /> : '—'}
                          </span>
                          {d.row.strictness && (
                            <span className="str">
                              <Strictness value={d.row.strictness} />
                            </span>
                          )}
                        </td>
                        <td role="cell" data-l="Reason">
                          {d.rule ? (
                            <p className="why" data-testid="repo-owned">
                              The repo wrote this file itself, so Vulcan does not replace it.
                            </p>
                          ) : d.row.reason ? (
                            <p data-testid="reason">“{d.row.reason}”</p>
                          ) : (
                            <p className="none">
                              <b>No reason written.</b>
                            </p>
                          )}
                          {d.row.reason_state === 'waiting' && (
                            <p className="none" data-testid="waiting">
                              <b>Waits for your yes.</b>
                            </p>
                          )}
                          {accepted && (
                            <p className="why" data-testid="accepted-on">
                              Accepted by you on {accepted}.
                            </p>
                          )}
                          {d.waits && d.row.layer && (
                            <p className="why">
                              Accept on the command line:{' '}
                              <code className="mono">
                                {ACCEPT_COMMAND} {d.repo.slug} {d.row.layer}
                              </code>
                            </p>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )
        )}

        {unread.length > 0 && (
          <section aria-labelledby="unread-h">
            <h2 id="unread-h">Repos Vulcan could not read</h2>
            <ul role="list" className="checklist">
              {unread.map((r) => (
                <li key={r.slug} data-testid="unread-repo">
                  <StatusBadge kind="blocking" /> <span className="mono">{r.slug}</span>: {r.error}
                </li>
              ))}
            </ul>
          </section>
        )}

        {waiting.length > 0 && (
          <section className="how" aria-labelledby="hh">
            <h2 id="hh">To stop a repo from blocking</h2>
            <p>
              Either the repo follows the layer (a pull request to its <span className="mono">.vulcan/settings.yaml</span>), or,
              if you agree with its reason, you accept the difference on the command line. Vulcan never accepts one from this
              screen. From then on it is Advisory; if the reason changes, it blocks again.
            </p>
            <ul role="list">
              {waiting.map((d) => (
                <li key={d.key}>
                  <pre className="cmd">
                    <code>
                      {ACCEPT_COMMAND} {d.repo.slug} {d.row.layer}
                    </code>
                  </pre>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
