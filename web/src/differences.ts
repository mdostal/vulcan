// Reading a differences report: which word a repo difference reads as
// (Blocking, Advisory, Information), shared by the differences screen (vs-15),
// the settings summary (PANT-4054), and the finished-check notice and lowering
// dialog (PANT-4057). Everything here is worked out from the server's report;
// nothing is kept or guessed on the side.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getDifferencesCheck,
  startDifferencesCheck,
  type DifferencesCheck,
  type SettingsDifferenceRepo,
  type SettingsDifferenceRow,
  type SettingsDifferences
} from './api';
import { plainError, type IconName } from './parts';

export type Kind = 'blocking' | 'advisory' | 'information';

export const KIND: Record<Kind, { word: string; icon: IconName }> = {
  blocking: { word: 'Blocking', icon: 'octagon' },
  advisory: { word: 'Advisory', icon: 'page' },
  information: { word: 'Information', icon: 'info' }
};

export const KIND_ORDER: Record<Kind, number> = { blocking: 0, advisory: 1, information: 2 };

/** One difference: a row the server sent that isn't the same as the owner's. */
export interface Difference {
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
export const RULE_FILE = 'rule_file';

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

export function differencesOf(body: SettingsDifferences): Difference[] {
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

/** What a difference is waiting on, in a few words ("no reason written"); null when it just differs. */
export function noteOf(d: Difference): string | null {
  const s = d.row.status;
  if (d.rule) return 'writes its own rule file';
  if (d.row.layer === null || s.startsWith('refused')) return 'its settings file was refused';
  if (s.includes('reason missing')) return 'no reason written';
  if (d.waits) return 'waits for your yes';
  if (s.startsWith('deviation, accepted')) return 'accepted by you';
  if (d.kind === 'advisory') return 'reason given';
  return null;
}

/** One layer's mark on the settings screen: its worst difference and how many repos differ. */
export interface LayerFlag {
  kind: Kind;
  repos: number;
  /** "1 repo, no reason written", "1 repo differs", "3 repos differ". */
  text: string;
  /** The single difference had no reason: the page icon is drawn empty. */
  noReason: boolean;
}

export function layerFlags(body: SettingsDifferences): Map<string, LayerFlag> {
  const byLayer = new Map<string, Difference[]>();
  for (const d of differencesOf(body)) {
    if (d.row.layer === null) continue;
    byLayer.set(d.row.layer, [...(byLayer.get(d.row.layer) ?? []), d]);
  }
  const flags = new Map<string, LayerFlag>();
  for (const [layer, diffs] of byLayer) {
    const repos = body.counts[layer] ?? new Set(diffs.map((d) => d.repo.slug)).size;
    if (!repos) continue;
    // differencesOf sorts worst first.
    const worst = diffs[0];
    const note = repos === 1 ? noteOf(worst) : null;
    const text = note ? `1 repo, ${note}` : `${repos} ${repos === 1 ? 'repo differs' : 'repos differ'}`;
    flags.set(layer, { kind: worst.kind, repos, text, noReason: repos === 1 && note === 'no reason written' });
  }
  return flags;
}

/** The settings summary: what blocks, and how many of the other repos differ by word. */
export interface DifferenceSummary {
  blocking: Difference[];
  blockingRepos: number;
  /** Repos that differ but don't block, by their worst word. */
  others: { advisory: number; information: number };
  otherRepos: number;
}

export function summaryOf(body: SettingsDifferences): DifferenceSummary {
  const diffs = differencesOf(body);
  const blocking = diffs.filter((d) => d.kind === 'blocking');
  const blockingSlugs = new Set(blocking.map((d) => d.repo.slug));
  const worst = new Map<string, Kind>();
  for (const d of diffs) {
    if (blockingSlugs.has(d.repo.slug) || worst.has(d.repo.slug)) continue;
    worst.set(d.repo.slug, d.kind);
  }
  const others = { advisory: 0, information: 0 };
  for (const kind of worst.values()) if (kind !== 'blocking') others[kind]++;
  return { blocking, blockingRepos: blockingSlugs.size, others, otherRepos: worst.size };
}

/** Repos checked, repos that differ, and how many of those block (a repo that can't be read blocks). */
export function checkCountsOf(report: SettingsDifferences): { repos: number; differ: number; block: number } {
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
  const worst = new Map<string, Kind>();
  // differencesOf sorts worst first, so a repo's first row on the layer is its worst.
  for (const d of differencesOf(report)) {
    if (d.row.layer === layer && !worst.has(d.repo.slug)) worst.set(d.repo.slug, d.kind);
  }
  const blocking: string[] = [];
  const other: string[] = [];
  for (const [slug, kind] of worst) (kind === 'blocking' ? blocking : other).push(slug);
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
