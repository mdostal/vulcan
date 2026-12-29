// Reading a differences report (vs-15), shared by the differences screen and
// the settings screen (PANT-4057: the finished-check notice and the lowering
// dialog). Only server fields are read; the one thing worked out here is which
// of the three words a status reads as.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getDifferencesCheck,
  startDifferencesCheck,
  type DifferencesCheck,
  type SettingsDifferenceRow,
  type SettingsDifferences
} from './api';
import { plainError } from './parts';

export type Kind = 'blocking' | 'advisory' | 'information';

/**
 * Which word a server status reads as (lib/settings.mjs resolveRepoOverride):
 * a refused file or an unaccepted deviation blocks; an accepted deviation, a
 * Preferred layer or a missing reason is advice; anything else is information.
 */
export function kindOf(row: SettingsDifferenceRow): Kind {
  const s = row.status;
  if (row.layer === null || s.startsWith('refused') || s.startsWith('deviation (blocking)')) return 'blocking';
  if (s.startsWith('deviation, accepted') || row.strictness === 'preferred' || s.includes('reason missing')) return 'advisory';
  return 'information';
}

/** Rows equal to the owner's don't differ; the server's per-layer counts skip them too. */
export function differs(row: SettingsDifferenceRow): boolean {
  return !row.status.startsWith('same as owner');
}

/** Repos checked, repos that differ, and how many of those block (a repo that can't be read blocks). */
export function summaryOf(report: SettingsDifferences): { repos: number; differ: number; block: number } {
  let differ = 0;
  let block = 0;
  for (const repo of report.repos) {
    const rows = repo.rows.filter(differs);
    if (repo.error || rows.length) differ++;
    if (repo.error || rows.some((r) => kindOf(r) === 'blocking')) block++;
  }
  return { repos: report.repos.length, differ, block };
}

/** The repos that differ on one layer: those that block now, and those already accepted or only advised. */
export function layerDifferences(report: SettingsDifferences, layer: string): { blocking: string[]; other: string[] } {
  const blocking: string[] = [];
  const other: string[] = [];
  for (const repo of report.repos) {
    const rows = repo.rows.filter((r) => r.layer === layer && differs(r));
    if (!rows.length) continue;
    (rows.some((r) => kindOf(r) === 'blocking') ? blocking : other).push(repo.slug);
  }
  return { blocking, other };
}

/** How often a running check is read again. Tests make it short. */
export const checkPoll = { ms: 500 };

/**
 * The server's background check: read once, then again while it runs. `start`
 * begins one (or joins the one under way). `finished` counts the checks seen
 * to end while this screen was open.
 */
export function useDifferencesCheck() {
  const [state, setState] = useState<DifferencesCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finished, setFinished] = useState(0);
  const wasRunning = useRef(false);

  const take = useCallback((next: DifferencesCheck) => {
    if (wasRunning.current && !next.running) setFinished((n) => n + 1);
    wasRunning.current = next.running;
    setState(next);
    setError(next.error);
  }, []);

  const refresh = useCallback(async () => {
    try {
      take(await getDifferencesCheck());
    } catch (err) {
      wasRunning.current = false;
      setState((s) => s && { ...s, running: false });
      setError(plainError(err, 'Check again, or run vulcan settings differences.'));
    }
  }, [take]);

  const start = useCallback(async () => {
    setError(null);
    try {
      take(await startDifferencesCheck());
    } catch (err) {
      setError(plainError(err, 'Check again, or run vulcan settings differences.'));
    }
  }, [take]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!state?.running) return undefined;
    const t = setTimeout(() => void refresh(), checkPoll.ms);
    return () => clearTimeout(t);
  }, [state, refresh]);

  return { state, error, finished, start };
}
