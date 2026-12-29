// vs-13: pick a strictness. A fieldset with a legend and one labelled radio
// per value; each value carries its badge and what it means, in words.
import type { Strictness } from '../api';
import { StrictnessBadge } from './StrictnessBadge';

export const STRICTNESS_MEANS: Record<Strictness, string> = {
  required: 'Repos must use this. A difference blocks until the repo follows it, or gives a reason and you accept it.',
  preferred: 'Repos should use this. A difference is advice and never blocks.',
  allowed: 'Fine to use. A difference is only shown for information.',
  off: 'You decided: Vulcan does nothing here.'
};

interface Props {
  name: string;
  values: Strictness[];
  value: Strictness | null;
  onChange: (next: Strictness) => void;
}

export function StrictnessField({ name, values, value, onChange }: Props) {
  return (
    <fieldset className="strict">
      <legend className="fl">How strict</legend>
      {values.map((s) => (
        <label className="opt" key={s}>
          <input
            type="radio"
            name={name}
            value={s}
            checked={value === s}
            aria-describedby={`${name}-${s}-h`}
            onChange={() => onChange(s)}
          />
          <span className="ow">
            <StrictnessBadge strictness={s} />
          </span>
          <span className="hint" id={`${name}-${s}-h`}>
            {STRICTNESS_MEANS[s]}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
