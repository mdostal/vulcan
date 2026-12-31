// vs-14: step 0 of the setup walk, as drawn in .pHive/design/app-look/2-setup.html.
// One radio card per shipped set. The name, the description and the counts
// all come from GET /settings/sets, so the app keeps no copy of a set.
import type { SettingsRecord, SettingsSet } from '../api';
import { NotChosenPill, StrictnessBadge } from './StrictnessBadge';

function setLabel(name: string): string {
  return name[0].toUpperCase() + name.slice(1);
}

function countText(set: SettingsSet): string {
  const { chosen, open } = set.counts;
  return `${chosen} ${chosen === 1 ? 'layer' : 'layers'} chosen, ${open} not chosen`;
}

interface Props {
  sets: SettingsSet[];
  value: string | null;
  onChange: (name: string) => void;
}

export function SetPicker({ sets, value, onChange }: Props) {
  return (
    <fieldset>
      <legend className="sr">Start from a set</legend>
      <div className="sets">
        {sets.map((set) => (
          <label className="setc" key={set.name}>
            <span className="sh">
              <input
                type="radio"
                name="set"
                value={set.name}
                checked={value === set.name}
                aria-describedby={`set-${set.name}`}
                onChange={() => onChange(set.name)}
              />
              <b>{setLabel(set.name)}</b>
            </span>
            <span id={`set-${set.name}`}>
              <span className="st">{set.description}</span> <span className="sc">{countText(set)}</span>
            </span>
            <span className="mini" aria-hidden="true">
              {set.steps.map((s) => (
                <span key={s.layer} className={`cell s-${s.open ? 'not' : (s.record.strictness ?? 'not')}`}>
                  <span>{s.title}</span>
                </span>
              ))}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** One cell of the compare table: the set's choice and how strict, or Not chosen. */
function CompareCell({ record }: { record: SettingsRecord | undefined }) {
  if (!record || record.not_chosen || !(record.choice ?? record.source)) {
    return (
      <div>
        <NotChosenPill />
      </div>
    );
  }
  const value = record.choice ?? `source ${record.source}`;
  return (
    <div>
      <span className="ch">{value}</span>
      {record.strictness ? <StrictnessBadge strictness={record.strictness} /> : <span />}
    </div>
  );
}

/** "Compare the two sets": every layer, one column per set (2-setup.html). */
export function SetCompare({ sets }: { sets: SettingsSet[] }) {
  const layers = sets[0].steps;
  const byLayer = sets.map((set) => new Map(set.steps.map((s) => [s.layer, s])));
  return (
    <details className="fold compare">
      <summary>Compare the {sets.length === 2 ? 'two' : sets.length} sets</summary>
      <table className="cmp">
        <caption className="sr">The sets, layer by layer</caption>
        <thead>
          <tr>
            <th scope="col">Layer</th>
            {sets.map((set) => (
              <th scope="col" key={set.name}>
                {setLabel(set.name)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {layers.map((step) => (
            <tr key={step.layer} data-testid="compare-row">
              <th scope="row">{step.title}</th>
              {byLayer.map((m, i) => {
                const s = m.get(step.layer);
                return (
                  <td key={sets[i].name}>
                    <CompareCell record={s && !s.open ? s.record : undefined} />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export { setLabel };
