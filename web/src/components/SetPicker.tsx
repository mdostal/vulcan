// vs-14: step 0 of the setup walk, as drawn in .pHive/design/app-look/2-setup.html.
// One radio card per shipped set. The name, the description and the counts
// all come from GET /settings/sets, so the app keeps no copy of a set.
import type { SettingsSet } from '../api';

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

export { setLabel };
