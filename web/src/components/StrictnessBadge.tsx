// vs-13: a strictness as a word with a shape (the drawing's .badge). The bars
// fill 3, 2, 1 or 0 by strictness, and the word is always there, so the
// status never rests on colour alone (WCAG 1.4.1).
import type { CSSProperties } from 'react';
import type { Strictness } from '../api';

export const STRICTNESS_WORD: Record<Strictness, string> = {
  required: 'Required',
  preferred: 'Preferred',
  allowed: 'Allowed',
  off: 'Off'
};

const FILLED: Record<Strictness, number> = { required: 3, preferred: 2, allowed: 1, off: 0 };

function Bars({ filled }: { filled: number }) {
  return (
    <svg className="bars" viewBox="0 0 17 14" aria-hidden="true">
      {[1, 7, 13].map((x, i) => (
        <rect
          key={x}
          className={i < filled ? 'on' : undefined}
          x={x}
          y={1}
          width={3}
          height={12}
          style={{ '--i': i } as CSSProperties}
        />
      ))}
    </svg>
  );
}

export function StrictnessBadge({ strictness }: { strictness: Strictness }) {
  return (
    <span className={`badge b-${strictness}`} data-strictness={strictness}>
      <Bars filled={FILLED[strictness]} />
      <span className="bw">{STRICTNESS_WORD[strictness]}</span>
    </span>
  );
}

/** An open layer: nothing chosen yet. Never "no", "none", "off" or blank. */
export function NotChosenPill() {
  return (
    <span className="badge b-not" data-strictness="not-chosen">
      <Bars filled={0} />
      <span className="bw">Not chosen</span>
    </span>
  );
}
