// The small parts every screen shares (vs-19), after .pHive/design/app-look/parts.js:
// the line icons, the place under a field where "Changed" and "Saved" take
// turns, and the band at the top of a screen.
import { createContext, useContext, useState, type ReactNode } from 'react';

const PATHS = {
  pencil: <path d="M2 14l1-4 8-8 3 3-8 8z" />,
  tick: <path d="M2.5 8.5l3.5 4 7.5-9" />,
  cross: <path d="M3 3l10 10M13 3L3 13" />,
  question: (
    <>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M6 6.4c0-1.2.9-1.9 2-1.9s2 .7 2 1.8c0 1.3-2 1.5-2 2.9M8 11.5v.1" />
    </>
  ),
  circle: <circle cx="8" cy="8" r="5.5" />,
  mould: <rect x="2" y="3" width="12" height="10" rx="1" strokeDasharray="2.6 2.2" />,
  left: <path d="M13 8H3M7 4L3 8l4 4" />,
  right: <path d="M3 8h10M9 4l4 4-4 4" />,
  octagon: (
    <>
      <path d="M5 1h6l4 4v6l-4 4H5l-4-4V5z" />
      <path d="M4.5 8h7" />
    </>
  )
};

export type IconName = keyof typeof PATHS;

/** A 16px line icon. Always beside a word that says the same, so it is hidden from screen readers. */
export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="ic" viewBox="0 0 16 16" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

/** Three bars that light one after the other while something loads; they stand still with less motion. */
export function Waiting({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p className="waiting" role="status" data-testid={testId}>
      <svg className="ic" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="2" y="4" width="3" height="8" />
        <rect x="6.5" y="4" width="3" height="8" />
        <rect x="11" y="4" width="3" height="8" />
      </svg>
      {children}
    </p>
  );
}

/** Idle, Changed and Saved lie on top of each other in one place, so nothing moves when one replaces another. */
export function Mark({ state, saved = 'Saved' }: { state: 'idle' | 'changed' | 'saved'; saved?: string }) {
  return (
    <span className="mark" data-mark={state}>
      <span className="idle" />
      <span className="chg">
        <Icon name="pencil" />
        Changed, not saved
      </span>
      <span className="ok">
        <Icon name="tick" />
        <span role="status">{state === 'saved' ? saved : ''}</span>
      </span>
    </span>
  );
}

/** The steel band under the bar: the screen's title and one line about it. */
export function Band({ children }: { children: ReactNode }) {
  return (
    <div className="band">
      <div className="in">{children}</div>
    </div>
  );
}

/** Which field was changed last: only its Save is the ember one, so a screen never shows two. */
const EmberContext = createContext<{ id: string | null; set: (id: string) => void }>({ id: null, set: () => {} });

export function EmberScope({ children }: { children: ReactNode }) {
  const [id, set] = useState<string | null>(null);
  return <EmberContext.Provider value={{ id, set }}>{children}</EmberContext.Provider>;
}

/** For one field: whether its Save is the ember one, and the call to make when it is changed. */
export function useEmber(fieldId: string, changed: boolean): { go: boolean; touch: () => void } {
  const ember = useContext(EmberContext);
  return { go: changed && ember.id === fieldId, touch: () => ember.set(fieldId) };
}
