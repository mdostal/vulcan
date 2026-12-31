// PANT-4054: what needs the owner first, as drawn under the rack in
// .pHive/design/app-look/1-settings.html: the repos that block, the layers
// not chosen yet, and one line of how many other repos differ, linking to
// the differences screen. A panel with no rows is not drawn. The blocking
// list and the line come from GET /settings/differences; when that could not
// be read, only the link stays. Slugs come from other repos' files, so they
// are text (S-27).
import { Link } from 'react-router-dom';
import type { SettingsLayer } from '../api';
import { KIND, noteOf, type DifferenceSummary, type Kind } from '../differences';
import { Icon } from '../parts';

function KindBadge({ kind }: { kind: Kind }) {
  return (
    <span className={`badge b-${kind}`} data-kind={kind}>
      <Icon name={KIND[kind].icon} />
      {KIND[kind].word}
    </span>
  );
}

function repos(n: number): string {
  return `${n} ${n === 1 ? 'repo' : 'repos'}`;
}

interface Props {
  layers: SettingsLayer[];
  /** null while GET /settings/differences is unread or could not be read. */
  summary: DifferenceSummary | null;
}

export function SettingsSummary({ layers, summary }: Props) {
  const titles = new Map(layers.map((l) => [l.layer, l.title]));
  const open = layers.filter((l) => l.open);
  const blocking = summary?.blocking ?? [];
  const others = summary?.otherRepos ?? 0;

  return (
    <section className="first" aria-labelledby="nh" data-testid="summary">
      <h2 className="sr" id="nh">
        What needs you
      </h2>
      {blocking.length > 0 && (
        <div className="blk" data-testid="blocking">
          <h3>
            <KindBadge kind="blocking" /> {repos(summary!.blockingRepos)}
          </h3>
          <ul role="list">
            {blocking.map((d) => {
              const what = d.row.layer === null ? 'Settings file' : (titles.get(d.row.layer) ?? d.row.layer);
              const note = noteOf(d);
              const why = note === 'waits for your yes' ? 'its reason waits for your yes' : note;
              const to = d.row.layer ? `/settings/differences?layer=${encodeURIComponent(d.row.layer)}` : '/settings/differences';
              return (
                <li key={d.key}>
                  <Link className="lk" to={to}>
                    <span>
                      <b className="mono">{d.repo.slug}</b> blocks: {what}
                      {why ? `, ${why}` : ''}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <p className="hint">While a repo blocks, Vulcan’s check of that repo fails. Your setting stays as it is.</p>
        </div>
      )}
      {open.length > 0 && (
        <div className="opn" data-testid="not-chosen">
          <h3>
            {open.length === 1 ? '1 layer is not chosen' : `${open.length} layers are not chosen`}
          </h3>
          <ul role="list">
            {open.map((l) => (
              <li key={l.layer} data-open={l.layer}>
                <a className="lk" href={`#${l.layer}`}>
                  {l.title}
                </a>
              </li>
            ))}
          </ul>
          <p className="hint">Vulcan writes and checks nothing here until you choose.</p>
        </div>
      )}
      <div className="strip" data-testid="differ">
        {summary &&
          (others > 0 ? (
            <>
              <p>
                {others} {blocking.length ? 'other ' : ''}
                {others === 1 ? 'repo differs' : 'repos differ'}:
              </p>
              <ul role="list">
                {(['advisory', 'information'] as const)
                  .filter((k) => summary.others[k] > 0)
                  .map((k) => (
                    <li key={k}>
                      <KindBadge kind={k} /> {summary.others[k]}
                      <span className="sr"> {summary.others[k] === 1 ? 'repo' : 'repos'}</span>
                    </li>
                  ))}
              </ul>
            </>
          ) : (
            <p>{blocking.length ? 'No other repo differs.' : 'No repo differs from these settings.'}</p>
          ))}
        <Link className="lk" to="/settings/differences">
          See all repo differences
        </Link>
      </div>
    </section>
  );
}
