// PANT-4054: the rack, as drawn over the band in .pHive/design/app-look/
// 1-settings.html and 2c-setup-review.html. One cell per layer the server
// sent (a 17th layer is a 17th cell), filled as strictly as it is held; a
// layer a repo differs on carries a small Blocking or Advisory mark.
//
// Wide screens get links that jump to the layer's row; narrow ones get the
// mini rack, a picture of the same cells hidden from screen readers, because
// the rows below say the same in words.
import type { Strictness } from '../api';
import type { LayerFlag } from '../differences';
import { KIND } from '../differences';
import { Icon } from '../parts';
import { NotChosenPill, StrictnessBadge } from './StrictnessBadge';

export interface RackCell {
  layer: string;
  title: string;
  /** null: not chosen. */
  strictness: Strictness | null;
  flag?: LayerFlag;
}

function cellClass(c: RackCell): string {
  return `cell s-${c.strictness ?? 'not'}`;
}

/** Only Blocking and Advisory get a mark in a cell; Information is said in the row. */
function Dot({ flag, as: Tag }: { flag?: LayerFlag; as: 'span' | 'i' }) {
  if (!flag || flag.kind === 'information') return null;
  const icon = flag.kind === 'advisory' && flag.noReason ? 'blank' : KIND[flag.kind].icon;
  return (
    <Tag className={`dot b-${flag.kind}`} data-flag={flag.kind}>
      <Icon name={icon} />
      {Tag === 'span' && <span className="sr">{`, ${flag.kind}: ${flag.text}`}</span>}
    </Tag>
  );
}

interface Props {
  cells: RackCell[];
  /** Prefix of the row ids the cells jump to: "" on Settings, "r-" on the review. */
  idPrefix?: string;
}

export function LayerRack({ cells, idPrefix = '' }: Props) {
  return (
    <div className="over" data-testid="rack">
      <nav className="wide" aria-label="Layers">
        <ol role="list" className="rack">
          {cells.map((c) => (
            <li key={c.layer}>
              <a className={cellClass(c)} data-cell={c.layer} href={`#${idPrefix}${c.layer}`}>
                <span className="cn">{c.title}</span>
                <span className="cs">
                  {c.strictness ? <StrictnessBadge strictness={c.strictness} /> : <NotChosenPill />}
                  <Dot flag={c.flag} as="span" />
                </span>
              </a>
            </li>
          ))}
        </ol>
      </nav>
      <div className="narrow">
        <span className="mini" aria-hidden="true">
          {cells.map((c) => (
            <span key={c.layer} className={cellClass(c)} data-mini={c.layer}>
              <span>{c.title}</span>
              <Dot flag={c.flag} as="i" />
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}
