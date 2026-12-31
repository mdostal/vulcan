// Flat-file storage layer for Vulcan **workspaces** — a new top-level
// concept, sibling to (not replacing) the existing per-repo meta-manifest
// (lib/meta-manifest.mjs, Dostal-Pantheon-Hive-v1/repos.yaml). Workspaces
// live in their own file (workspaces.yaml) and hold a list of project repo
// slugs plus their own metadata/branding/vision/checklist bookkeeping — a
// genuinely different entity shape from meta-manifest.mjs's per-repo item
// status map, not a variant of it.
//
// APPROACH: this module uses a full js-yaml parse/mutate/dump round trip
// (yaml.load/yaml.dump), NOT meta-manifest.mjs's raw-text block-editing
// style. meta-manifest.mjs is deliberately text-based because repos.yaml
// coexists with hand-written, non-YAML-shaped content and its per-entry
// writes must never reformat/reorder unrelated entries (see that file's own
// header comment). workspaces.yaml carries none of that baggage: it's a
// brand-new file this module owns exclusively, holding only homogeneous
// structured records with no hand-authored content to preserve, so a clean
// parse-mutate-dump round trip is simpler and less error-prone here than
// hand-rolling indentation-sensitive text surgery for a second entity shape.
// This mirrors lib/gods-yaml.mjs's precedent (readGodsYaml/addGodEntry/
// serializeGodsYaml) for exactly the same reason.
//
// DEGRADE-SAFETY: every read (listWorkspaces, getWorkspace) and every
// write's STARTING manifestText tolerates empty/missing/garbled input by
// treating it as `{ workspaces: [] }` — yaml.load() throwing, returning a
// non-object, or returning an object without a `workspaces` array, all
// collapse to the same empty-list base via parseWorkspacesYaml(). Reads
// never throw. Writes only throw for the specific, documented business-rule
// violations: createWorkspace on a duplicate id, addProjectToWorkspace on an
// unknown workspace id — never merely because the starting text was garbage.

import yaml from 'js-yaml';
import path from 'node:path';
import { DEFAULT_META_REPO } from './provision.mjs';

// workspaces.yaml is a sibling of the existing per-repo meta-manifest file
// (Dostal-Pantheon-Hive-v1/repos.yaml, see lib/provision.mjs's
// DEFAULT_META_REPO) -- same meta repo, same on-disk convention, different
// file for this module's own entity shape. This is only the no-env-vars
// default: the CLI and server resolve the real path via lib/provision.mjs's
// resolvePaths() (VULCAN_WORKSPACES_FILE > VULCAN_META_REPO >
// VULCAN_CODE_ROOT), never this constant directly (PANT-1316). This module
// itself remains pure text-in/text-out and never touches the filesystem.
export const DEFAULT_WORKSPACES_FILE = path.join(DEFAULT_META_REPO, 'workspaces.yaml');

const VISION_FIELDS = ['goal', 'audience', 'expected_scale', 'pain_points'];

/** Parse workspaces.yaml-shaped text into `{ workspaces: [...] }`. Never
 * throws: missing/empty/non-string/malformed text, or otherwise-valid YAML
 * that isn't shaped like a workspaces manifest, all degrade to an empty
 * list. */
function parseWorkspacesYaml(manifestText) {
  const hasText = typeof manifestText === 'string' && manifestText.trim() !== '';
  if (!hasText) return { workspaces: [] };
  let parsed;
  try {
    parsed = yaml.load(manifestText);
  } catch {
    return { workspaces: [] };
  }
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.workspaces)) {
    return parsed;
  }
  return { workspaces: [] };
}

function serializeWorkspacesYaml(parsed) {
  return yaml.dump(parsed && typeof parsed === 'object' ? parsed : { workspaces: [] });
}

/**
 * Pure: returns NEW manifest text with a freshly-appended workspace entry
 * for `id`/`name`. Throws a clear error if a workspace with that id already
 * exists in `manifestText` (no silent overwrite) — the one write-time rule
 * this module actually enforces. A malformed/garbled starting `manifestText`
 * degrades to an empty `workspaces:` list to build from rather than
 * throwing (mirrors writeMetaEntry's create-on-write behavior).
 */
export function createWorkspace(manifestText, id, name, opts = {}) {
  const parsed = parseWorkspacesYaml(manifestText);
  if (parsed.workspaces.some((w) => w && w.id === id)) {
    throw new Error(`createWorkspace: a workspace with id "${id}" already exists`);
  }

  const createdAt = typeof opts.now === 'function' ? opts.now() : new Date().toISOString();
  const entry = {
    id,
    name,
    metadata: {
      description: opts.description || '',
      created_at: createdAt
    },
    branding: { logo_ref: null, primary_color: null },
    vision: {
      goal: 'unknown',
      audience: 'unknown',
      expected_scale: 'unknown',
      pain_points: 'unknown'
    },
    projects: [],
    checklist: {
      has_metadata: 'missing',
      has_branding: 'missing',
      has_vision: 'missing',
      has_adapters: 'missing'
    }
  };

  return serializeWorkspacesYaml({ ...parsed, workspaces: [...parsed.workspaces, entry] });
}

/**
 * Parse `manifestText` and return every workspace entry, or `[]` if the
 * file is empty/absent/malformed. Degrade-safe — never throws.
 */
export function listWorkspaces(manifestText) {
  const { workspaces } = parseWorkspacesYaml(manifestText);
  return workspaces.filter((w) => w && typeof w === 'object');
}

/**
 * Return the single workspace entry matching `id`, or `null` if absent (or
 * if `manifestText` is empty/malformed). Degrade-safe — never throws.
 */
export function getWorkspace(manifestText, id) {
  return listWorkspaces(manifestText).find((w) => w.id === id) || null;
}

/**
 * Pure: returns NEW manifest text with `repoSlug` appended to workspace
 * `id`'s `projects` list. If `repoSlug` is already present, returns
 * `manifestText` UNCHANGED (dedup, not error, and no reformatting of an
 * otherwise-untouched file). Throws a clear error if no workspace with `id`
 * exists — including when a malformed/garbled `manifestText` degrades to an
 * empty workspace list, since there is then nothing to append to.
 */
export function addProjectToWorkspace(manifestText, id, repoSlug) {
  const parsed = parseWorkspacesYaml(manifestText);
  const idx = parsed.workspaces.findIndex((w) => w && w.id === id);
  if (idx === -1) {
    throw new Error(`addProjectToWorkspace: no workspace with id "${id}"`);
  }

  const entry = parsed.workspaces[idx];
  const projects = Array.isArray(entry.projects) ? entry.projects : [];
  if (projects.includes(repoSlug)) {
    return manifestText;
  }

  const updatedWorkspaces = [...parsed.workspaces];
  updatedWorkspaces[idx] = { ...entry, projects: [...projects, repoSlug] };
  return serializeWorkspacesYaml({ ...parsed, workspaces: updatedWorkspaces });
}

/**
 * Pure: returns NEW manifest text with workspace `id`'s
 * `checklist[field]` set to `value`. Same find-mutate-reserialize shape as
 * addProjectToWorkspace above (throws a clear error if no workspace with
 * `id` exists, including when a malformed/garbled `manifestText` degrades
 * to an empty workspace list). Used by `vulcan workspace sync`
 * (bin/vulcan.mjs) as the read-modify-write mechanism for recording
 * checklist.has_adapters once at least one project has synced
 * successfully -- mirroring the exact persistence path createWorkspace/
 * addProjectToWorkspace already establish (readWorkspacesFile -> pure lib
 * function -> writeWorkspacesFile), rather than inventing a new one.
 */
export function setWorkspaceChecklistField(manifestText, id, field, value) {
  const parsed = parseWorkspacesYaml(manifestText);
  const idx = parsed.workspaces.findIndex((w) => w && w.id === id);
  if (idx === -1) {
    throw new Error(`setWorkspaceChecklistField: no workspace with id "${id}"`);
  }

  const entry = parsed.workspaces[idx];
  const checklist = entry.checklist && typeof entry.checklist === 'object' ? entry.checklist : {};
  const updatedWorkspaces = [...parsed.workspaces];
  updatedWorkspaces[idx] = { ...entry, checklist: { ...checklist, [field]: value } };
  return serializeWorkspacesYaml({ ...parsed, workspaces: updatedWorkspaces });
}

/**
 * Pure: returns NEW manifest text with workspace `id`'s `metadata`,
 * `branding`, and/or `vision` sub-objects partially merged with `updates`.
 * `updates` may contain `{metadata?, branding?, vision?}` — any OTHER key
 * (in particular `projects` or `checklist`, which already have their own
 * dedicated mutators: addProjectToWorkspace/setWorkspaceChecklistField) is
 * silently ignored here, never touched by this generic patch.
 *
 * The merge is a TRUE PARTIAL merge, one level deep per sub-object: only the
 * fields actually present in `updates.metadata` (etc.) are overwritten on
 * the existing sub-object; every field NOT mentioned is left byte-for-byte
 * as it was. This is a shallow `{ ...existing.metadata, ...updates.metadata
 * }` per sub-object — never a wholesale replace of `metadata`/`branding`/
 * `vision` as a whole, and never a deep merge into nested values (none of
 * these three sub-objects nest further in this schema, so shallow is
 * sufficient). A sub-object omitted from `updates` entirely is left
 * completely untouched, including its identity in the reserialized output.
 *
 * Throws a clear error if no workspace with `id` exists — same
 * find-mutate-reserialize shape as addProjectToWorkspace/
 * setWorkspaceChecklistField above, including when a malformed/garbled
 * `manifestText` degrades to an empty workspace list.
 */
export function patchWorkspace(manifestText, id, updates = {}) {
  const parsed = parseWorkspacesYaml(manifestText);
  const idx = parsed.workspaces.findIndex((w) => w && w.id === id);
  if (idx === -1) {
    throw new Error(`patchWorkspace: no workspace with id "${id}"`);
  }

  const entry = parsed.workspaces[idx];
  const safeUpdates = updates && typeof updates === 'object' ? updates : {};
  const nextEntry = { ...entry };

  for (const key of ['metadata', 'branding', 'vision']) {
    const patch = safeUpdates[key];
    if (!patch || typeof patch !== 'object') continue;
    const existing = entry[key] && typeof entry[key] === 'object' ? entry[key] : {};
    nextEntry[key] = { ...existing, ...patch };
  }

  const updatedWorkspaces = [...parsed.workspaces];
  updatedWorkspaces[idx] = nextEntry;
  return serializeWorkspacesYaml({ ...parsed, workspaces: updatedWorkspaces });
}

/**
 * Pure, no I/O: derives `{ has_metadata, has_branding, has_vision,
 * has_adapters }` from a workspace entry's own fields.
 *
 * - has_metadata: 'done' if `metadata.description` is a non-empty string,
 *   else 'missing'.
 * - has_branding: 'done' if `branding.logo_ref` is set (truthy), else
 *   'missing'.
 * - has_vision: derived from how many of the 4 vision fields (goal,
 *   audience, expected_scale, pain_points) hold something other than the
 *   literal string 'unknown' — 'missing' if the vision block is absent
 *   entirely OR none of its fields are answered yet (0/4, the same state a
 *   freshly-scaffolded createWorkspace() entry starts in), 'done' if all 4
 *   are answered, 'pending-decision' if some but not all are answered.
 * - has_adapters: NOT derived here — it's set externally by a future sync
 *   operation this story doesn't own. This just passes through whatever
 *   value is already recorded at `entry.checklist.has_adapters`, defaulting
 *   to 'missing' if absent.
 */
export function computeWorkspaceChecklist(entry) {
  const metadata = entry?.metadata;
  const branding = entry?.branding;
  const vision = entry?.vision;

  const has_metadata =
    typeof metadata?.description === 'string' && metadata.description.length > 0
      ? 'done'
      : 'missing';

  const has_branding = branding?.logo_ref ? 'done' : 'missing';

  let has_vision;
  if (!vision || typeof vision !== 'object') {
    has_vision = 'missing';
  } else {
    const answeredCount = VISION_FIELDS.filter(
      (field) => vision[field] !== undefined && vision[field] !== 'unknown'
    ).length;
    if (answeredCount === VISION_FIELDS.length) has_vision = 'done';
    else if (answeredCount === 0) has_vision = 'missing';
    else has_vision = 'pending-decision';
  }

  const has_adapters = entry?.checklist?.has_adapters || 'missing';

  return { has_metadata, has_branding, has_vision, has_adapters };
}
