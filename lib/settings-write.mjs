// lib/settings-write.mjs -- the CLI write path for owner settings (vs-06).
//
//   vulcan settings set <layer> [--choice X] [--strictness Y] [--why "..."]
//                               [--detail k=v]... [--source S] [--ref R]... [--yes]
//   vulcan settings accept-deviation <owner/repo> <layer> [--branch B] [--code-root D]
//
// Every write re-reads the owner file, builds the whole new document, runs it
// through validateSettings (S-11), re-checks the file's sha256 just before the
// write (S-26), writes atomically with mode 0600 (S-16) and appends one history
// line (S-41). A rejection names a path and a rule, never the value (S-14), and
// writes nothing but a value-free history line. Lowering a `required` layer
// needs a confirmation or --yes (S-25). Nothing is written inside the container
// or to a read-only owner file (S-33). accepted_deviations is written only here
// (B8): the server PATCH refuses it.
//
// The functions below return {status, out, err} instead of printing, so the
// CLI stays a thin wrapper and the tests can drive every path in-process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { run as defaultRun } from './exec.mjs';
import { WORKING_BRANCH_CANDIDATES } from './working-branch.mjs';
import {
  LAYERS,
  LAYER_IDS,
  SettingsError,
  validateSettings,
  parseSettingsText,
  loadSettings,
  loadShippedSet,
  mergeSettings,
  assertOutsideCodeRoot,
  atomicWriteFileSync,
  appendHistory,
  historyPath,
  credentialRule,
  looksHighEntropy,
  sha256
} from './settings.mjs';

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Rules that mean "this looked like a secret": the argv rotation warning applies (S-14). */
export function isSecretRule(rule) {
  return typeof rule === 'string' && (rule.startsWith('credential:') || rule === 'secret-key-name' || rule === 'high-entropy');
}

export const ARGV_WARNING =
  'that value came in on the command line, so it may be saved in your shell history: rotate the credential and remove it from the history';

const SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DETAIL_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;

// ---------------------------------------------------------------------------
// Write guards (S-33)
// ---------------------------------------------------------------------------

/** Why a write here is refused, or null. Checks the container flag and the file's write bit. */
export function writeRefusal(file, { env = process.env } = {}) {
  if (env.VULCAN_CONTAINER === '1') {
    return 'settings are read-only inside the Vulcan container (VULCAN_CONTAINER=1); change them on the host with `vulcan settings set`';
  }
  if (file) {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      return null;
    }
    // The owner write bit, not access(2): root passes access() on a 0444 file.
    let writable = (st.mode & 0o200) !== 0;
    if (writable) {
      try {
        fs.accessSync(file, fs.constants.W_OK);
        fs.accessSync(path.dirname(file), fs.constants.W_OK);
      } catch {
        writable = false;
      }
    }
    if (!writable) return `${file} is read-only; settings are not changed through a read-only file`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The guarded write (S-16, S-26, S-34)
// ---------------------------------------------------------------------------

/**
 * Write `doc` over `file` only if the file still has sha256 `expectedSha`.
 * Validates the whole document as an owner file, refuses a code-root path,
 * then writes atomically with mode 0600. Throws a SettingsError with rule
 * `changed-on-disk` when another writer got there first; nothing is written.
 * Returns {sha_before, sha_after}.
 */
export function commitOwnerWrite(file, doc, expectedSha, { env = process.env, home = os.homedir(), codeRoot } = {}) {
  const { ok, errors } = validateSettings(doc, { kind: 'owner' });
  if (!ok) throw new SettingsError(errors);
  assertOutsideCodeRoot(file, { env, home, codeRoot });
  let current;
  try {
    current = sha256(fs.readFileSync(file, 'utf8'));
  } catch {
    current = null;
  }
  if (current !== expectedSha) {
    throw new SettingsError(
      [{ path: '', rule: 'changed-on-disk', message: `${file} changed on disk since it was read; nothing was written, run the command again` }],
      { prefix: 'settings refused' }
    );
  }
  const text = yaml.dump(doc, { schema: yaml.CORE_SCHEMA, noRefs: true, lineWidth: 100 });
  atomicWriteFileSync(file, text, { mode: 0o600 });
  return { sha_before: expectedSha, sha_after: sha256(text) };
}

// ---------------------------------------------------------------------------
// settings set: plan the change
// ---------------------------------------------------------------------------

function detailErr(layer, rule, message) {
  return { path: `layers.${layer}.details`, rule, message };
}

/**
 * Turn `--detail k=v` strings into a details object. Keys are checked here so
 * an unknown or credential-shaped key never ends up in an error path.
 */
export function parseDetails(layer, pairs) {
  const errors = [];
  const details = {};
  const spec = LAYERS[layer].details || {};
  for (const pair of pairs) {
    const eq = typeof pair === 'string' ? pair.indexOf('=') : -1;
    if (eq <= 0) {
      errors.push(detailErr(layer, 'bad-detail', '--detail takes key=value'));
      continue;
    }
    const key = pair.slice(0, eq);
    const raw = pair.slice(eq + 1);
    const keyRule = credentialRule(key) || (looksHighEntropy(key) ? 'high-entropy' : null);
    if (keyRule) {
      errors.push(detailErr(layer, keyRule, 'a detail key looks like a secret; settings hold no secrets'));
      continue;
    }
    if (!DETAIL_KEY_RE.test(key) || !(key in spec)) {
      // A secret-looking key name keeps its own rule (S-13b); its path is safe to show.
      if (DETAIL_KEY_RE.test(key) && /token|secret|password|passwd|api[_-]?key|private[_-]?key|credential/i.test(key)) {
        errors.push({ path: `layers.${layer}.details.${key}`, rule: 'secret-key-name', message: 'key name looks like a secret; settings hold no secrets' });
        continue;
      }
      const known = Object.keys(spec);
      errors.push(detailErr(layer, 'unknown-key', known.length ? `unknown detail; known: ${known.join(', ')}` : 'this layer has no details'));
      continue;
    }
    let value = raw;
    if (spec[key].type === 'boolean') {
      if (raw === 'true') value = true;
      else if (raw === 'false') value = false;
    }
    details[key] = value;
  }
  return { details, errors };
}

/** True when going from `cur` (owner-side effective record) to `next` lowers a required layer (S-25). */
export function lowersRequired(layer, cur, next) {
  if (!cur || cur.not_chosen || cur.strictness !== 'required') return false;
  if (!next || next.not_chosen) return true;
  if (next.strictness !== 'required') return true;
  if (LAYERS[layer].keyless) return next.source !== cur.source;
  return next.choice !== cur.choice;
}

/**
 * Plan `settings set` against a loaded owner file. `change` holds the flags:
 * {choice?, strictness?, why?, details?: ["k=v"], source?, refs?: [..]}.
 * Returns {ok, errors, doc, record, changes: [{field, before, after}], weakened}.
 */
export function planLayerSet(loaded, layer, change, { setsDir } = {}) {
  const errors = [];
  if (!LAYER_IDS.includes(layer)) {
    return { ok: false, errors: [{ path: 'layers', rule: 'unknown-layer', message: `unknown layer; one of ${LAYER_IDS.join(', ')}` }] };
  }
  const spec = LAYERS[layer];
  if (spec.keyless && change.choice !== undefined) {
    errors.push({ path: `layers.${layer}.choice`, rule: 'choice-not-allowed', message: 'this layer holds {source, refs}, not a choice: use --source and --ref' });
  }
  if (!spec.keyless && (change.source !== undefined || (change.refs && change.refs.length))) {
    errors.push({ path: `layers.${layer}`, rule: 'unknown-key', message: '--source and --ref apply to models_keys only' });
  }
  const { details, errors: detailErrors } = parseDetails(layer, change.details || []);
  errors.push(...detailErrors);
  if (errors.length) return { ok: false, errors };

  const doc = clone(loaded.doc);
  doc.layers = doc.layers || {};
  const effective = loaded.merged.layers[layer];
  const ownerRec = doc.layers[layer];
  let next;
  if (ownerRec && !ownerRec.not_chosen) next = clone(ownerRec);
  else if (!ownerRec && !effective.not_chosen) next = clone(effective);
  else next = {};

  if (change.choice !== undefined && next.choice !== change.choice) {
    next.choice = change.choice;
  }
  if (change.strictness !== undefined) next.strictness = change.strictness;
  if (change.why !== undefined) next.why = change.why;
  if (change.source !== undefined) next.source = change.source;
  if (change.refs && change.refs.length) next.refs = [...change.refs];
  if (Object.keys(details).length) next.details = { ...(next.details || {}), ...details };

  doc.layers[layer] = next;
  const res = validateSettings(doc, { kind: 'owner' });
  if (!res.ok) return { ok: false, errors: res.errors };

  // Compare owner-side effective records (shipped base + owner file), before and
  // after, so a detail inherited from the base set is not reported as unset.
  const baseName = (loaded.doc && loaded.doc.base) || 'ours';
  const base = loadShippedSet(baseName, setsDir ? { dir: setsDir } : {}).doc;
  const beforeRec = mergeSettings({ base, owner: loaded.doc }).layers[layer];
  const afterRec = mergeSettings({ base, owner: doc }).layers[layer];
  const before = beforeRec.not_chosen ? {} : beforeRec;
  const after = afterRec.not_chosen ? {} : afterRec;
  const changes = [];
  const fields = spec.keyless ? ['source', 'refs', 'strictness', 'why'] : ['choice', 'strictness', 'why'];
  for (const f of fields) {
    if (!same(before[f], after[f])) changes.push({ field: f, before: before[f] ?? null, after: after[f] ?? null });
  }
  const detailKeys = new Set([...Object.keys(before.details || {}), ...Object.keys(after.details || {})]);
  for (const k of detailKeys) {
    const b = (before.details || {})[k];
    const a = (after.details || {})[k];
    if (!same(b, a)) changes.push({ field: `details.${k}`, before: b ?? null, after: a ?? null });
  }
  if (beforeRec.not_chosen && !afterRec.not_chosen && !changes.length) changes.push({ field: 'not_chosen', before: true, after: false });
  return { ok: true, errors: [], doc, record: next, changes, weakened: lowersRequired(layer, beforeRec, afterRec) };
}

/** One history entry for a set of field changes: scalar for one field, keyed objects for several. */
function historyShape(changes) {
  if (changes.length === 1) return { field: changes[0].field, before: changes[0].before, after: changes[0].after };
  return {
    field: changes.map((c) => c.field).join(','),
    before: Object.fromEntries(changes.map((c) => [c.field, c.before])),
    after: Object.fromEntries(changes.map((c) => [c.field, c.after]))
  };
}

function rejectLines(errors) {
  return errors.map((e) => `  ${e.path || '(document)'}: ${e.message} [${e.rule}]`);
}

function logRejected(errors, histOpts) {
  const e = errors[0] || { path: '', rule: 'refused' };
  try {
    appendHistory({ actor: 'cli', rejected: true, path: e.path, rule: e.rule }, histOpts);
  } catch {
    // A history failure never turns a refusal into a crash.
  }
}

function loadForWrite({ env, home, codeRoot, setsDir }) {
  const loaded = loadSettings({ env, home, codeRoot, mutating: true, setsDir });
  if (!loaded.path) {
    throw new SettingsError(
      [{ path: '', rule: 'no-owner-file', message: `no owner settings file to change (tried ${loaded.tried.join(', ')}); create one first (vulcan settings init)` }],
      { prefix: 'settings refused' }
    );
  }
  return loaded;
}

/**
 * The whole `vulcan settings set` command. Options:
 *   layer, change   see planLayerSet
 *   yes             --yes: confirm a lowered required layer
 *   confirm         async (layer) => boolean, an interactive prompt (TTY only)
 *   beforeWrite     test hook, called after confirmation and before the write
 * Returns {status, out: [lines], err: [lines]}.
 */
export async function runSettingsSet({
  layer,
  change = {},
  yes = false,
  confirm = null,
  env = process.env,
  home = os.homedir(),
  codeRoot,
  setsDir,
  now,
  beforeWrite
} = {}) {
  const out = [];
  const errOut = [];
  const histOpts = { env, home, ...(now ? { now } : {}) };
  const done = (status) => ({ status, out, err: errOut });

  const container = writeRefusal(null, { env });
  if (container) {
    errOut.push(`settings refused: ${container}`);
    return done(1);
  }
  const touched =
    change.choice !== undefined ||
    change.strictness !== undefined ||
    change.why !== undefined ||
    change.source !== undefined ||
    (change.refs && change.refs.length) ||
    (change.details && change.details.length);
  if (!touched) {
    errOut.push('usage: vulcan settings set <layer> [--choice X] [--strictness Y] [--why "..."] [--detail k=v] [--source S] [--ref R] [--yes]');
    return done(1);
  }

  let loaded;
  try {
    loaded = loadForWrite({ env, home, codeRoot, setsDir });
  } catch (e) {
    errOut.push(e.message);
    return done(1);
  }
  const ro = writeRefusal(loaded.path, { env });
  if (ro) {
    errOut.push(`settings refused: ${ro}`);
    return done(1);
  }

  const plan = planLayerSet(loaded, layer, change, { setsDir });
  if (!plan.ok) {
    errOut.push('settings refused; nothing was written:', ...rejectLines(plan.errors));
    if (plan.errors.some((e) => isSecretRule(e.rule))) errOut.push(`warning: ${ARGV_WARNING}`);
    logRejected(plan.errors, histOpts);
    return done(1);
  }
  if (!plan.changes.length) {
    out.push(`${layer}: no change (the value is already set); nothing written`);
    return done(0);
  }

  if (plan.weakened && !yes) {
    let ok = false;
    if (confirm) ok = await confirm(layer);
    if (!ok) {
      errOut.push(
        `settings refused: ${layer} is required and this lowers it (strictness or choice); ` +
          (confirm ? 'not confirmed' : 'confirm interactively or pass --yes') +
          '; nothing was written'
      );
      logRejected([{ path: `layers.${layer}.strictness`, rule: 'weaken-not-confirmed' }], histOpts);
      return done(1);
    }
  }

  if (beforeWrite) await beforeWrite(loaded);
  let shas;
  try {
    shas = commitOwnerWrite(loaded.path, plan.doc, loaded.sha256, { env, home, codeRoot });
  } catch (e) {
    if (!(e instanceof SettingsError)) throw e;
    errOut.push(e.message);
    logRejected(e.errors, histOpts);
    return done(1);
  }
  appendHistory(
    {
      actor: 'cli',
      layer,
      ...historyShape(plan.changes),
      weakened_required: plan.weakened,
      file_sha_before: shas.sha_before,
      file_sha_after: shas.sha_after
    },
    histOpts
  );
  for (const c of plan.changes) out.push(`${layer}.${c.field}: ${fmtVal(c.before)} -> ${fmtVal(c.after)}`);
  if (plan.weakened) out.push(`${layer}: lowered a required layer (recorded in history as weakened_required)`);
  out.push(`wrote ${loaded.path}`);
  return done(0);
}

const fmtVal = (v) => (v === null || v === undefined ? '(unset)' : Array.isArray(v) ? v.join(', ') : String(v));

// ---------------------------------------------------------------------------
// Repo overrides from the merged working branch (S-3)
// ---------------------------------------------------------------------------

/**
 * Read `owner/repo`'s `.vulcan/settings.yaml` from its merged working branch,
 * never the working tree: `git fetch origin`, then
 * `git show origin/<branch>:.vulcan/settings.yaml` in the checkout under the
 * code root. `branch` defaults to the first of dev/development/develop that
 * exists on origin. Returns {doc, text, sha256, repo, ref, commit_sha} or
 * null when the branch has no override. Throws on a missing checkout or a
 * refused override (path and rule only).
 */
export function readMergedOverride(repo, { codeRoot, branch, run = defaultRun, fetch = true } = {}) {
  if (!SLUG_RE.test(repo || '')) throw new Error(`invalid repo "${repo}" (want owner/repo)`);
  const dir = path.join(codeRoot, repo.split('/')[1]);
  if (!fs.existsSync(path.join(dir, '.git'))) {
    throw new Error(`no checkout of ${repo} at ${dir}; clone it under the code root (--code-root) first`);
  }
  const git = (...args) => run('git', ['-C', dir, ...args]);
  if (fetch) {
    const f = git('fetch', '--quiet', 'origin');
    if (f.code !== 0) throw new Error(`git fetch origin failed in ${dir}: ${(f.stderr || '').trim().slice(0, 200)}`);
  }
  let wb = branch;
  if (!wb) {
    wb = WORKING_BRANCH_CANDIDATES.find((b) => git('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`).code === 0);
    if (!wb) throw new Error(`${repo} has no dev, development or develop branch on origin; pass --branch`);
  }
  const ref = `origin/${wb}`;
  const head = git('rev-parse', '--verify', '--quiet', `refs/remotes/${ref}`);
  if (head.code !== 0) throw new Error(`${repo} has no ${ref}`);
  const commitSha = head.stdout.trim();
  const shown = git('show', `${commitSha}:.vulcan/settings.yaml`);
  if (shown.code !== 0) return null;
  const doc = parseSettingsText(shown.stdout, { kind: 'override', label: `${repo} ${ref}:.vulcan/settings.yaml` });
  return { doc, text: shown.stdout, sha256: sha256(shown.stdout), repo, ref, commit_sha: commitSha };
}

// ---------------------------------------------------------------------------
// accept-deviation (S-2, B8)
// ---------------------------------------------------------------------------

/**
 * `vulcan settings accept-deviation <owner/repo> <layer>`: add
 * {repo, layer, reason_sha256, accepted_at} to the owner file's
 * accepted_deviations, with the hash of the reason in the repo's merged
 * override. Refuses when that override doesn't deviate from a required layer.
 */
export async function runAcceptDeviation({
  repo,
  layer,
  branch,
  env = process.env,
  home = os.homedir(),
  codeRoot,
  setsDir,
  run = defaultRun,
  fetch = true,
  now = () => new Date()
} = {}) {
  const out = [];
  const errOut = [];
  const histOpts = { env, home, now };
  const done = (status) => ({ status, out, err: errOut });

  const container = writeRefusal(null, { env });
  if (container) {
    errOut.push(`settings refused: ${container}`);
    return done(1);
  }
  if (!SLUG_RE.test(repo || '') || !LAYER_IDS.includes(layer)) {
    errOut.push(`usage: vulcan settings accept-deviation <owner/repo> <layer> (layer one of ${LAYER_IDS.join(', ')})`);
    return done(1);
  }
  let loaded;
  try {
    loaded = loadForWrite({ env, home, codeRoot, setsDir });
  } catch (e) {
    errOut.push(e.message);
    return done(1);
  }
  const ro = writeRefusal(loaded.path, { env });
  if (ro) {
    errOut.push(`settings refused: ${ro}`);
    return done(1);
  }
  const root = codeRoot || env.VULCAN_CODE_ROOT || path.join(home, 'Documents/work/dostal/code');
  let override;
  try {
    override = readMergedOverride(repo, { codeRoot: root, branch, run, fetch });
  } catch (e) {
    errOut.push(`accept-deviation refused: ${e.message}`);
    return done(1);
  }
  if (!override) {
    errOut.push(`accept-deviation refused: ${repo} has no .vulcan/settings.yaml on its working branch; nothing to accept`);
    return done(1);
  }
  const base = loadShippedSet(loaded.doc.base, setsDir ? { dir: setsDir } : {});
  const merged = mergeSettings({ base: base.doc, owner: loaded.doc, override: override.doc, repo });
  const dev = merged.deviations.find((d) => d.layer === layer);
  if (!dev) {
    errOut.push(`accept-deviation refused: ${repo}'s override at ${override.commit_sha.slice(0, 12)} does not deviate from a required ${layer}; nothing to accept`);
    return done(1);
  }

  const doc = clone(loaded.doc);
  const list = Array.isArray(doc.accepted_deviations) ? doc.accepted_deviations : [];
  if (list.some((a) => a.repo === repo && a.layer === layer && a.reason_sha256 === dev.reason_sha256)) {
    out.push(`${repo} ${layer}: already accepted for this reason; nothing written`);
    return done(0);
  }
  const previous = list.find((a) => a.repo === repo && a.layer === layer);
  const entry = { repo, layer, reason_sha256: dev.reason_sha256, accepted_at: now().toISOString() };
  doc.accepted_deviations = [...list.filter((a) => !(a.repo === repo && a.layer === layer)), entry];

  let shas;
  try {
    shas = commitOwnerWrite(loaded.path, doc, loaded.sha256, { env, home, codeRoot });
  } catch (e) {
    if (!(e instanceof SettingsError)) throw e;
    errOut.push(e.message);
    logRejected(e.errors, histOpts);
    return done(1);
  }
  appendHistory(
    {
      actor: 'cli',
      layer,
      field: `accepted_deviations.${repo}`,
      before: previous ? previous.reason_sha256 : null,
      after: dev.reason_sha256,
      weakened_required: false,
      file_sha_before: shas.sha_before,
      file_sha_after: shas.sha_after
    },
    histOpts
  );
  out.push(
    `accepted ${repo} ${layer}: repo wants ${dev.choice}, owner requires ${dev.effective}; reason sha256 ${dev.reason_sha256} (${override.ref} @ ${override.commit_sha.slice(0, 12)})`,
    'Vulcan still writes the owner value; the finding turns advisory until the reason changes.',
    `wrote ${loaded.path}`
  );
  return done(0);
}

// ---------------------------------------------------------------------------
// History tail and show provenance (S-42)
// ---------------------------------------------------------------------------

/** The last parseable line of settings-history.jsonl, or null. */
export function lastHistoryEntry({ env = process.env, home = os.homedir(), file } = {}) {
  let text;
  try {
    text = fs.readFileSync(historyPath({ file, env, home }), 'utf8');
  } catch {
    return null;
  }
  const lines = text.split('\n').filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      // skip a torn line
    }
  }
  return null;
}

/** One line for the last history entry. */
export function formatHistoryEntry(h) {
  if (!h) return 'last change: none recorded';
  if (!h.layer) return `last change: ${h.ts} ${h.actor} refused ${h.path || '(document)'} [${h.rule}]`;
  const show = (v) => (v && typeof v === 'object' ? JSON.stringify(v) : fmtVal(v));
  return `last change: ${h.ts} ${h.actor} ${h.layer}.${h.field} ${show(h.before)} -> ${show(h.after)}${h.weakened_required ? ' (lowered a required layer)' : ''}`;
}

/**
 * Re-merge `loaded` with a repo's merged override for `settings show --repo`:
 * overridden layers read `override:<repo>@<sha12>`. Returns a loaded-shaped
 * object plus {override, deviations}.
 */
export function withRepoOverride(loaded, override, { setsDir } = {}) {
  if (!override) return { ...loaded, override: null, deviations: [] };
  const baseName = (loaded.doc && loaded.doc.base) || loaded.base || 'ours';
  const base = loadShippedSet(baseName, setsDir ? { dir: setsDir } : {});
  const merged = mergeSettings({ base: base.doc, owner: loaded.doc, override: override.doc, repo: override.repo });
  for (const id of LAYER_IDS) {
    if (merged.sources[id] === 'owner') merged.sources[id] = `owner:${loaded.path}`;
    else if (merged.sources[id] === 'override') merged.sources[id] = `override:${override.repo}@${override.commit_sha.slice(0, 12)}`;
    else if (!loaded.path) merged.sources[id] = loaded.merged.sources[id];
  }
  return { ...loaded, merged, override, deviations: merged.deviations };
}

