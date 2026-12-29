// lib/layer-records.mjs -- what each command writes, read off loaded settings (vs-03).
//
// Commands load settings once (bin/vulcan.mjs -> loadSettings()) and pass the
// loaded object down as `settings`. This module never reads or parses a
// settings file: it only turns `settings.merged` into the values a command
// writes or checks. Called without settings (unit tests, the static goldens)
// it uses shipped "ours", whose values equal the old hard-coded defaults.
//
// Strictness (design-discussion.md §6.1): a layer that is required or
// preferred has its choice written where the repo has none; allowed, off and
// not_chosen write nothing new and produce no finding (B5).
import os from 'node:os';
import path from 'node:path';
import { provenance, shippedSettings } from './settings.mjs';

/** The loaded settings to use: the caller's, else shipped "ours". */
export function settingsOf(settings) {
  return settings || shippedSettings('ours');
}

/** S-40 provenance of the settings a run used. */
export function settingsProvenance(settings) {
  return provenance(settingsOf(settings));
}

/** The merged record for one layer ({not_chosen: true} for an open layer). */
export function layerRecord(settings, id) {
  return settingsOf(settings).merged.layers[id] || { not_chosen: true };
}

/** True when the layer's choice is written: required or preferred, and chosen. */
export function writesLayer(record) {
  return (
    !!record &&
    !record.not_chosen &&
    (record.strictness === 'required' || record.strictness === 'preferred')
  );
}

/** One `places` value from the owner side (B12: never from a repo override). */
export function placeValue(settings, key) {
  return settingsOf(settings).merged.places?.[key];
}

/** A places path with a leading `~` expanded; '' or missing is null. */
export function placePath(settings, key, { home = os.homedir() } = {}) {
  const v = placeValue(settings, key);
  if (typeof v !== 'string' || v.trim() === '') return null;
  return v === '~' ? home : v.startsWith('~/') ? path.join(home, v.slice(2)) : v;
}

const yamlBool = (v) => (typeof v === 'boolean' ? String(v) : v);

/**
 * The hive.config.yaml records: {layer, section, key, value} in file order.
 * The full kickoff renderer writes all of them (13 under "ours"), the minimal
 * one four. `baseBranch` (the repo's resolved working branch) wins over
 * git.details.default_pr_base; `methodology` is what the repo's epics use.
 */
export function hiveRecords(settings, { baseBranch, methodology } = {}) {
  const wow = layerRecord(settings, 'way_of_working');
  const tests = layerRecord(settings, 'tests');
  const git = layerRecord(settings, 'git');
  const tickets = layerRecord(settings, 'tickets');
  const hive = writesLayer(wow) && wow.choice === 'hive';
  const w = wow.details || {};
  const g = git.details || {};
  const t = tickets.details || {};
  const rows = [
    [null, 'schema_version', null, '"1.2"'],
    ...(hive
      ? [
          ['way_of_working', 'paths', 'state_dir', w.state_dir],
          ['way_of_working', 'metrics', 'enabled', w.metrics]
        ]
      : []),
    ...(writesLayer(tests) && methodology
      ? [['tests', 'execution', 'default_methodology', methodology]]
      : []),
    ...(hive
      ? [
          ['way_of_working', 'developer', 'pr_style', w.pr_style],
          ['way_of_working', 'developer', 'commit_granularity', w.commit_granularity],
          ['way_of_working', 'developer', 'review_depth', w.review_depth],
          ['way_of_working', 'planning', 'collaborative_review', w.collaborative_review],
          ['way_of_working', 'meta_team', 'github_forwarding', w.github_forwarding]
        ]
      : []),
    ...(writesLayer(git)
      ? [
          ['git', 'git_flow', 'default_pr_base', baseBranch || g.default_pr_base],
          ['git', 'git_flow', 'branch_strategy', g.branch_strategy]
        ]
      : []),
    ...(writesLayer(tickets)
      ? [
          ['tickets', 'task_tracking', 'adapter', tickets.choice],
          ['tickets', 'task_tracking', 'gate_mode', t.gate_mode]
        ]
      : [])
  ];
  return rows
    .filter(([, , , v]) => v !== undefined && v !== null && v !== '')
    .map(([layer, section, key, value]) => ({ layer, section, key, value: yamlBool(value) }));
}

/** The keys the minimal hive.config.yaml (ways-of-working PR) carries. */
export const MINIMAL_HIVE_KEYS = Object.freeze([
  'schema_version',
  'paths.state_dir',
  'git_flow.default_pr_base',
  'task_tracking.adapter'
]);

export const recordKey = (r) => (r.key === null ? r.section : `${r.section}.${r.key}`);

/** The adapter the tickets layer writes into task_tracking.adapter, or null. */
export function ticketsAdapter(settings) {
  const tickets = layerRecord(settings, 'tickets');
  return writesLayer(tickets) ? tickets.choice : null;
}

/** A layer's choice when it is written (writesLayer), else null. */
export function writtenChoice(settings, id) {
  const record = layerRecord(settings, id);
  return writesLayer(record) ? record.choice : null;
}

// vs-09 (design §5 Stage 4, grill H5): the plain gating table. Each step that
// only makes sense with one operator system runs only when the settings
// choose that system; shipped ours chooses all of them, so it keeps today.

/** Multica steps and probes run only when tickets is multica. */
export const usesMultica = (settings) => ticketsAdapter(settings) === 'multica';

/** register-mnemosyne-scope runs only when memory is mnemosyne. */
export const usesMnemosyne = (settings) => writtenChoice(settings, 'memory') === 'mnemosyne';

/** setup-branding (Consus) runs only when look_and_motion is brand-first-ariadne. */
export const usesBranding = (settings) =>
  writtenChoice(settings, 'look_and_motion') === 'brand-first-ariadne';

/**
 * Neutral text (vs-09): pushed text names the Pantheon gate only when the
 * merge_gate layer is verify-plus-pantheon-gate, else it speaks of the local
 * verify script alone.
 */
export const usesPantheonGate = (settings) =>
  writtenChoice(settings, 'merge_gate') === 'verify-plus-pantheon-gate';

/** Pushed text names Portunus only when models_keys reads from it. */
export function keysFromPortunus(settings) {
  const keys = layerRecord(settings, 'models_keys');
  return !keys.not_chosen && keys.source === 'portunus';
}

/** record-meta and the item statuses are written only when places.meta_repo is set. */
export function metaRepoName(settings) {
  const v = placeValue(settings, 'meta_repo');
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

/**
 * The merge-button settings maintain checks and configure-branch-policy
 * writes: places.branch_policy, when the git layer is written. Null when the
 * git layer is allowed, off or not chosen (nothing checked, nothing written).
 */
export function desiredBranchPolicy(settings) {
  if (!writesLayer(layerRecord(settings, 'git'))) return null;
  const policy = placeValue(settings, 'branch_policy');
  return policy && typeof policy === 'object' ? { ...policy } : null;
}

/**
 * S-8: a legacy pantheon.gods.yaml working_branch cannot lower a required git
 * layer. Under a required dev-then-main-merge, `main` as the working branch
 * would send every PR straight to main, so it is ignored (the probe by name
 * decides) and `ignored` says why.
 */
export function legacyWorkingBranch(settings, branch) {
  const git = layerRecord(settings, 'git');
  if (
    branch === 'main' &&
    !git.not_chosen &&
    git.strictness === 'required' &&
    git.choice === 'dev-then-main-merge'
  ) {
    return {
      branch: null,
      ignored:
        'registry working_branch main is ignored: the required git layer (dev-then-main-merge) merges into a working branch, then promotes to main'
    };
  }
  return { branch, ignored: null };
}

/**
 * S-8: legacy gate_steps lower a required verify-plus-pantheon-gate merge
 * gate when no step runs the verify script. Returns the reason, or null.
 */
export function legacyGateStepsLower(settings, steps) {
  const gate = layerRecord(settings, 'merge_gate');
  if (gate.not_chosen || gate.strictness !== 'required') return null;
  if (gate.choice !== 'verify-plus-pantheon-gate' || !Array.isArray(steps) || !steps.length) {
    return null;
  }
  const runsVerify = steps.some(
    (s) =>
      s &&
      (String(s.step || '').trim() === 'verify' ||
        /(^|[\s/])scripts\/verify(\s|$)/.test(String(s.command || '')))
  );
  return runsVerify
    ? null
    : 'gate_steps run no verify step; the required merge gate (verify-plus-pantheon-gate) needs scripts/verify';
}
