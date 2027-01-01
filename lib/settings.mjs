// lib/settings.mjs -- the owner settings model (vulcan-settings epic, vs-02).
//
// The only place settings are parsed, validated, merged, saved and traced
// (design-discussion.md §4.2-4.4, §6.7; security-review.md S-1..S-51).
//
//   validateSettings(doc, {kind})  closed schema + secret scan, value-free errors
//   parseSettingsText(text, opts)  size limit, no anchors, js-yaml CORE_SCHEMA, validate
//   loadShippedSet(name)           settings/ours.yaml | settings/plain.yaml
//   loadSettings(opts)             owner file (or shipped "ours") -> merged settings
//   mergeSettings(parts)           base set < owner file < repo override < env < flags
//   saveSettings(file, doc, opts)  validate, refuse code-root paths, atomic 0600 write
//   saveAppIcon(file, icon, opts)  vs-21: app.icon as a text edit; runs' provenance unchanged
//   provenance(loaded)             {source, sha256, base, schema_version, overrides}
//   appendHistory(entry, opts)     $VULCAN_HOME/settings-history.jsonl
//
//   shippedSettings(name)          a shipped set as loaded settings (module defaults)
//
// Commands call loadSettings() once per run (bin/vulcan.mjs) and pass the
// loaded object down (vs-03); lib/layer-records.mjs turns it into the values
// each command writes. Errors name a JSON path and a rule and never the value
// that failed (S-14).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

export const SCHEMA_VERSION = 1;
/** Documents over this many bytes are refused before parsing (S-50). */
export const MAX_SETTINGS_BYTES = 64 * 1024;
export const STRICTNESS = Object.freeze(['required', 'preferred', 'allowed', 'off']);
export const SET_NAMES = Object.freeze(['ours', 'plain']);
export const KINDS = Object.freeze(['set', 'owner', 'override', 'patch']);
export const HISTORY_ACTORS = Object.freeze(['cli', 'init', 'server']);
/** Reference names in models_keys.refs (S-10). */
export const REF_RE = /^[A-Za-z0-9_.\-/]{1,128}$/;
/** why / reason text: one line, at most this many characters (S-6). */
export const TEXT_MAX = 500;
/**
 * vs-21: the app's own icon. A preference of the app, kept in the owner file
 * as `app.icon`; never part of a set, a repo override, the merged layers or a
 * rule file, and never a difference. The first one is the default.
 */
export const APP_ICONS = Object.freeze(['maker', 'furnace']);
export const DEFAULT_APP_ICON = APP_ICONS[0];

const SETTINGS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'settings');

// ---------------------------------------------------------------------------
// Schema (design §4.1). Every layer has an enumerated choice set (S-5); every
// detail key is enumerated or boolean and says whether a repo may override it.
// Every layer, choice, source, detail and detail value also carries the plain
// words the app shows for it (PANT-4053); the ids stay what files hold.
// ---------------------------------------------------------------------------

/** `{id: 'Label'}` or `{id: ['Label', 'about']}` -> `{id: {label, about?}}`. */
const labelsOf = (named) =>
  Object.freeze(
    Object.fromEntries(
      Object.entries(named).map(([id, v]) => {
        const [label, about] = Array.isArray(v) ? v : [v];
        return [id, Object.freeze(about ? { label, about } : { label })];
      })
    )
  );

const bool = (label, repoMayOverride) => ({ type: 'boolean', label, repo_may_override: repoMayOverride });
const oneOf = (label, named, repoMayOverride) => ({
  type: 'enum',
  label,
  values: Object.freeze(Object.keys(named)),
  labels: labelsOf(named),
  repo_may_override: repoMayOverride
});

/**
 * One layer: `title` and `about` (the one line the app shows under the title),
 * and `choices` (or `sources`) as `{id: label}`; the spec keeps the ids as a
 * list in `choices` / `sources` and the words in `labels`.
 */
function layer({ choices, sources, ...rest }) {
  const named = choices || sources;
  return {
    ...rest,
    ...(choices ? { choices: Object.freeze(Object.keys(choices)) } : {}),
    ...(sources ? { sources: Object.freeze(Object.keys(sources)) } : {}),
    labels: labelsOf(named)
  };
}

/**
 * The 16 layers, in the order of vulcan#89's table. `choices` is the closed
 * set a `choice` must come from; `details` are the schema-declared parameters
 * of a choice. models_keys is the one layer with no `choice`: it holds
 * `{source, refs}` only (S-10).
 */
export const LAYERS = Object.freeze({
  way_of_working: layer({
    title: 'Way of working',
    about: 'How work goes from a plan to a finished change.',
    choices: {
      hive: ['Hive plugin, skills by name', 'Plan, review, test and verify before every merge.'],
      'own-process': 'Your own process'
    },
    details: {
      pr_style: oneOf('Pull requests', { 'single-commit': 'One commit each', 'multi-commit': 'Several commits each' }, true),
      commit_granularity: oneOf(
        'Commit size',
        { fine: 'One for each change', medium: 'One for each task', coarse: 'One for each story' },
        true
      ),
      review_depth: oneOf('Review depth', { light: 'Light', standard: 'Standard', thorough: 'Thorough' }, true),
      collaborative_review: bool('Reviews by more than one agent', true),
      metrics: bool('Keep metrics', true),
      github_forwarding: bool('Forward to GitHub', false),
      state_dir: oneOf('State folder', { '.pHive': '.pHive' }, false),
      escalation: oneOf('Ask a person through', { consus: 'Consus', none: 'Nobody' }, false)
    }
  }),
  tickets: layer({
    title: 'Tickets',
    about: 'Where work is written down.',
    choices: { multica: 'Multica', 'github-issues': 'GitHub Issues', linear: 'Linear', jira: 'Jira' },
    details: { gate_mode: oneOf('Ticket check', { off: 'Off', warning: 'Warns', strict: 'Blocks' }, true) }
  }),
  main_language: layer({
    title: 'Main language',
    about: 'The language a new repo starts in.',
    choices: { node: 'Node.js', python: 'Python', go: 'Go', rust: 'Rust', java: 'Java' }
  }),
  when_python: layer({
    title: 'When Python is right',
    about: 'When a repo may start in Python instead.',
    choices: {
      'library-or-existing': 'When a library needs it or the repo already uses it',
      'any-fit': 'Whenever it fits best',
      never: 'Never'
    }
  }),
  programs_talk: layer({
    title: 'How programs talk',
    about: 'How one product reaches another.',
    choices: {
      'http-mcp-events': 'HTTP, MCP for agents, and events',
      'http-only': 'HTTP only',
      'mcp-only': 'MCP only'
    }
  }),
  interface: layer({
    title: 'Interface (product standard)',
    about: 'What every product has to offer the person using it.',
    choices: { 'product-standard': ['Product standard', 'A full interface, runs alone, ends as a download.'] }
  }),
  ui_framework: layer({
    title: 'UI framework and desktop shell',
    about: 'What screens are built with.',
    choices: {
      'react-vite-tauri': 'React with Vite, Tauri on the desktop',
      'react-vite-next-tauri': 'React with Vite, Next.js for full apps, Tauri on the desktop',
      nextjs: 'Next.js',
      svelte: 'Svelte'
    }
  }),
  local_store: layer({
    title: 'Local store',
    about: 'Where a product keeps its own data.',
    choices: { sqlite: 'SQLite', postgres: 'PostgreSQL', files: 'Files' }
  }),
  tests: layer({
    title: 'Tests',
    about: 'How tests are written and run.',
    choices: {
      'detect-from-epics': ['Method read from the plan', 'Each plan says how its work is tested.'],
      tdd: 'Tests first',
      classic: 'Tests after the code'
    }
  }),
  merge_gate: layer({
    title: 'Merge gate',
    about: 'What has to pass before a change is merged.',
    choices: {
      'verify-plus-pantheon-gate': 'scripts/verify, then the Pantheon gate',
      'verify-local': 'scripts/verify on your computer'
    },
    details: { no_github_actions: bool('No GitHub Actions', false) }
  }),
  git: layer({
    title: 'Git flow',
    about: 'Which branches there are and where a change goes.',
    choices: { 'dev-then-main-merge': 'Into dev first, then main', trunk: 'Straight into main' },
    details: {
      default_pr_base: oneOf(
        'Pull requests go to',
        { dev: 'dev', development: 'development', develop: 'develop', main: 'main' },
        true
      ),
      branch_strategy: oneOf('Branches', { 'per-story': 'One for each story', 'per-epic': 'One for each epic' }, false)
    }
  }),
  look_and_motion: layer({
    title: 'Look and motion',
    about: 'What comes before the first screen.',
    choices: { 'brand-first-ariadne': 'Brand first, checked by Ariadne', 'brand-first': 'Brand first' }
  }),
  models_keys: layer({
    title: 'Models and keys',
    about: 'Where keys come from.',
    sources: { portunus: 'Keys from Portunus', env: 'Keys from the environment', none: 'No keys' },
    keyless: true
  }),
  memory: layer({
    title: 'Memory',
    about: 'Where agents remember things between runs.',
    choices: { mnemosyne: 'Mnemosyne', 'repo-notes': 'Notes in the repo' }
  }),
  updates: layer({
    title: 'Updates',
    about: 'How a product gets its new version.',
    choices: {
      'self-update-standard': ['Self-update standard', 'A product finds and installs its own new version.'],
      manual: 'By hand'
    }
  }),
  licence: layer({
    title: 'Licence',
    about: 'The licence a new repo starts with.',
    choices: {
      mit: 'MIT',
      'apache-2.0': 'Apache 2.0',
      'bsd-3-clause': 'BSD 3-Clause',
      'mpl-2.0': 'Mozilla Public License 2.0',
      'gpl-3.0': 'GNU GPL 3.0',
      'agpl-3.0': 'GNU AGPL 3.0',
      proprietary: 'Proprietary'
    }
  })
});
export const LAYER_IDS = Object.freeze(Object.keys(LAYERS));

const isWords = (s) => typeof s === 'string' && s.trim() !== '' && s.length <= TEXT_MAX && !/[\r\n]/.test(s);

/**
 * PANT-4053: the schema's own words. Every layer has a one-line `about`, and
 * every choice, source, detail and enum detail value has a one-line label
 * (`about` optional), with no label for an id the schema doesn't hold.
 * Returns [{path, rule, message}], empty when the words are complete.
 */
export function schemaWordProblems(layers = LAYERS) {
  const out = [];
  const words = (p, s) => {
    if (!isWords(s)) out.push(err(p, 'bad-text'));
    else if (credentialRule(s)) out.push(err(p, credentialRule(s)));
  };
  const named = (p, ids, labels) => {
    for (const id of ids) {
      const l = labels && Object.hasOwn(labels, id) ? labels[id] : null;
      if (!l) out.push(err(fmtPath(p, id), 'missing-key'));
      else {
        words(fmtPath(fmtPath(p, id), 'label'), l.label);
        if (l.about !== undefined) words(fmtPath(fmtPath(p, id), 'about'), l.about);
      }
    }
    for (const id of Object.keys(labels || {})) if (!ids.includes(id)) out.push(err(fmtPath(p, id), 'unknown-key'));
  };
  for (const [id, spec] of Object.entries(layers)) {
    const p = fmtPath('layers', id);
    words(fmtPath(p, 'title'), spec.title);
    words(fmtPath(p, 'about'), spec.about);
    named(fmtPath(p, 'labels'), spec.keyless ? spec.sources : spec.choices, spec.labels);
    for (const [key, d] of Object.entries(spec.details || {})) {
      const dp = fmtPath(fmtPath(p, 'details'), key);
      words(fmtPath(dp, 'label'), d.label);
      if (d.type === 'enum') named(fmtPath(dp, 'labels'), d.values, d.labels);
    }
  }
  return out;
}

/** Non-layer values (§2 "Places"). Owner file and shipped sets only, never a repo override (S-4). */
const PLACE_KEYS = Object.freeze([
  'code_root',
  'meta_repo',
  'reference_agent',
  'promotion',
  'branch_policy',
  'gate_steps',
  'test_policy',
  'release_schedule'
]);
const PROMOTION_KEYS = Object.freeze(['lag_commits', 'lag_days', 'stale_days']);
const BRANCH_POLICY_KEYS = Object.freeze([
  'allow_rebase_merge',
  'allow_squash_merge',
  'allow_merge_commit',
  'delete_branch_on_merge'
]);
const AGENT_NAME_RE = /^[A-Za-z0-9_.-]{0,128}$/;
// places.test_policy (PANT-4224): fleet defaults plus one entry per repo; a
// repo's own .vulcan/settings.yaml may add its suite map and exceptions
// (OVERRIDE_TEST_POLICY_KEYS), never its release branch, windows or machines.
export const TEST_POLICY_ENFORCE = Object.freeze(['advisory', 'blocking']);
const TEST_POLICY_KEYS = Object.freeze(['enforce', 'defaults', 'repos']);
const TEST_POLICY_ENTRY_KEYS = Object.freeze([
  'suites',
  'force_all',
  'smoke',
  'max_workers',
  'release_branch',
  'release_timezone',
  'release_windows',
  'full_suite_machines'
]);
const OVERRIDE_TEST_POLICY_KEYS = Object.freeze(['suites', 'force_all', 'smoke', 'max_workers', 'reason']);
const SUITE_KEYS = Object.freeze(['command', 'paths', 'release_only']);
export const SUITE_NAME_RE = /^[a-z][a-z0-9_:.-]{0,47}$/;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TIMEZONE_RE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/;
export const WINDOW_RE = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const MACHINE_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const COMMAND_MAX = 512;
const GLOB_MAX = 256;
const MAX_WORKERS_CAP = 64;
const PATH_MAX = 4096;

// ---------------------------------------------------------------------------
// Errors. A SettingsError carries [{path, rule, message}]; no field ever holds
// the value that failed (S-14).
// ---------------------------------------------------------------------------

export class SettingsError extends Error {
  constructor(errors, { prefix = 'settings refused' } = {}) {
    const list = errors.map((e) => `${e.path || '(document)'}: ${e.message}`);
    super(`${prefix}: ${list.join('; ')}`);
    this.name = 'SettingsError';
    this.errors = errors;
  }
}

const RULE_TEXT = {
  'credential:github-token': 'looks like a GitHub token',
  'credential:openai-key': 'looks like an API key (sk-)',
  'credential:anthropic-key': 'looks like an Anthropic API key',
  'credential:slack-token': 'looks like a Slack token',
  'credential:aws-access-key': 'looks like an AWS access key',
  'credential:google-api-key': 'looks like a Google API key',
  'credential:private-key': 'looks like a private key block',
  'credential:jwt': 'looks like a JWT',
  'credential:url-userinfo': 'URL carries a user name and password',
  'secret-key-name': 'key name looks like a secret; settings hold no secrets',
  'high-entropy': 'looks like a random secret, not a name',
  'prototype-key': 'prototype keys are not allowed',
  'unknown-key': 'unknown key',
  'not-an-object': 'must be a mapping',
  'not-a-list': 'must be a list',
  'not-a-string': 'must be a string',
  'not-a-boolean': 'must be true or false',
  'not-an-integer': 'must be a whole number, 0 or more',
  'missing-key': 'is required',
  'bad-choice': 'not an allowed choice',
  'bad-value': 'not an allowed value',
  'bad-strictness': `must be one of ${STRICTNESS.join(', ')}`,
  'bad-schema-version': `must be ${SCHEMA_VERSION}`,
  'bad-base': `must be one of ${SET_NAMES.join(', ')}`,
  'bad-ref': 'reference name must match ^[A-Za-z0-9_.\\-/]{1,128}$',
  'bad-text': `must be one line of at most ${TEXT_MAX} characters`,
  'bad-not-chosen': 'an open layer is exactly {not_chosen: true}',
  'missing-why': 'a chosen layer needs a why line',
  'choice-not-allowed': 'this layer holds {source, refs}, not a choice',
  'detail-not-overridable': 'a repo may not override this detail',
  'plain-no-portunus': 'the plain set never names portunus; use env or leave it open',
  'not-writable': 'not writable here',
  'too-large': `document is over ${MAX_SETTINGS_BYTES} bytes`,
  'anchors-not-allowed': 'YAML anchors and aliases are not allowed',
  'yaml-parse': 'not valid YAML',
  'duplicate-layer': 'layer appears twice',
  'bad-suite-name': 'suite name must match ^[a-z][a-z0-9_:.-]{0,47}$',
  'bad-command': `must be one command line of at most ${COMMAND_MAX} characters, no pipe`,
  'bad-max-workers': `must be a whole number from 1 to ${MAX_WORKERS_CAP}`,
  'bad-window': 'must be a time of day as HH:MM (24-hour)',
  'bad-repo': 'must be owner/repo'
};

function err(p, rule, extra) {
  const base = RULE_TEXT[rule] || rule;
  return { path: p, rule, message: extra ? `${base} (${extra})` : base };
}

// ---------------------------------------------------------------------------
// Secret scanner (S-13)
// ---------------------------------------------------------------------------

const CREDENTIAL_SHAPES = [
  ['credential:private-key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
  ['credential:jwt', /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/],
  ['credential:github-token', /(?:^|[^A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/],
  ['credential:anthropic-key', /(?:^|[^A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{10,}/],
  ['credential:openai-key', /(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/],
  ['credential:slack-token', /(?:^|[^A-Za-z0-9])xox[abpr]-[A-Za-z0-9-]{10,}/],
  ['credential:aws-access-key', /(?:^|[^A-Za-z0-9])AKIA[0-9A-Z]{16}(?![0-9A-Z])/],
  ['credential:google-api-key', /(?:^|[^A-Za-z0-9])AIza[0-9A-Za-z_-]{30,}/],
  ['credential:url-userinfo', /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/]
];
const SECRET_KEY_RE = /token|secret|password|passwd|api[_-]?key|private[_-]?key|credential/i;
const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Rule id of the first credential shape `s` matches, else null. */
export function credentialRule(s) {
  if (typeof s !== 'string') return null;
  for (const [rule, re] of CREDENTIAL_SHAPES) if (re.test(s)) return rule;
  return null;
}

/** Shannon entropy in bits per character. */
export function entropy(s) {
  const counts = new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) || 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** S-13(c): 24+ characters, no whitespace, base64/hex alphabet, letters and
 * digits mixed, above 4.0 bits per character. Applied to choice and refs only. */
export function looksHighEntropy(s) {
  return (
    typeof s === 'string' &&
    s.length >= 24 &&
    /^[A-Za-z0-9+/=_-]+$/.test(s) &&
    /[0-9]/.test(s) &&
    /[A-Za-z]/.test(s) &&
    entropy(s) > 4.0
  );
}

const fmtPath = (parent, key) =>
  typeof key === 'number' ? `${parent}[${key}]` : parent ? `${parent}.${key}` : String(key);

/**
 * Walk every key and string leaf: prototype keys, secret-like key names,
 * credential shapes, and the entropy check on `choice` / `refs` entries.
 */
function scan(node, p, errors, parentKey) {
  if (typeof node === 'string') {
    const rule = credentialRule(node);
    if (rule) errors.push(err(p, rule));
    else if ((parentKey === 'choice' || parentKey === 'refs') && looksHighEntropy(node)) {
      errors.push(err(p, 'high-entropy'));
    }
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((v, i) => scan(v, fmtPath(p, i), errors, parentKey));
    return;
  }
  if (node && typeof node === 'object') {
    for (const key of Object.keys(node)) {
      const kp = fmtPath(p, key);
      if (PROTO_KEYS.has(key)) {
        errors.push(err(kp, 'prototype-key'));
        continue;
      }
      // A credential-shaped KEY is reported at its parent's path: the key
      // itself is the secret, so it never goes into the error (S-14).
      const keyRule = credentialRule(key) || (looksHighEntropy(key) ? 'high-entropy' : null);
      if (keyRule) {
        errors.push(err(p, keyRule));
        continue;
      }
      // Other capitals or separators (`github.tOKEN`, `api.key`) count as the
      // plain spelling: a reader may normalise the name (found in Vesta, vesta#23).
      if (SECRET_KEY_RE.test(key) || SECRET_KEY_RE.test(key.replace(/[^A-Za-z0-9]/g, ''))) {
        errors.push(err(kp, 'secret-key-name'));
        continue;
      }
      scan(node[key], kp, errors, key);
    }
  }
}

// ---------------------------------------------------------------------------
// Schema checks
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function closed(obj, allowed, p, errors) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) errors.push(err(fmtPath(p, key), 'unknown-key'));
  }
}

function checkText(v, p, errors) {
  if (typeof v !== 'string') return errors.push(err(p, 'not-a-string'));
  // eslint-disable-next-line no-control-regex
  if (v.length > TEXT_MAX || /[\u0000-\u001f\u007f]/.test(v)) errors.push(err(p, 'bad-text'));
}

function checkDetails(layerId, details, p, errors, { kind }) {
  const spec = LAYERS[layerId].details || {};
  if (!isObj(details)) return errors.push(err(p, 'not-an-object'));
  closed(details, Object.keys(spec), p, errors);
  for (const [key, v] of Object.entries(details)) {
    const d = spec[key];
    if (!d) continue;
    const kp = fmtPath(p, key);
    if (kind === 'override' && !d.repo_may_override) {
      errors.push(err(kp, 'detail-not-overridable'));
      continue;
    }
    if (d.type === 'boolean' && typeof v !== 'boolean') errors.push(err(kp, 'not-a-boolean'));
    if (d.type === 'enum' && !d.values.includes(v)) {
      errors.push(err(kp, 'bad-value', `one of ${d.values.join(', ')}`));
    }
  }
}

function checkChoice(layerId, v, p, errors) {
  const choices = LAYERS[layerId].choices;
  if (typeof v !== 'string' || !choices.includes(v)) {
    errors.push(err(p, 'bad-choice', `one of ${choices.join(', ')}`));
  }
}

function checkModelsKeys(rec, p, errors, { requireAll, base }) {
  const spec = LAYERS.models_keys;
  if ('source' in rec) {
    if (!spec.sources.includes(rec.source)) {
      errors.push(err(fmtPath(p, 'source'), 'bad-value', `one of ${spec.sources.join(', ')}`));
    } else if (base === 'plain' && rec.source === 'portunus') {
      errors.push(err(fmtPath(p, 'source'), 'plain-no-portunus'));
    }
  } else if (requireAll) {
    errors.push(err(fmtPath(p, 'source'), 'missing-key'));
  }
  if ('refs' in rec) {
    if (!Array.isArray(rec.refs)) errors.push(err(fmtPath(p, 'refs'), 'not-a-list'));
    else {
      rec.refs.forEach((r, i) => {
        if (typeof r !== 'string' || !REF_RE.test(r)) {
          errors.push(err(fmtPath(fmtPath(p, 'refs'), i), 'bad-ref'));
        }
      });
    }
  }
}

/**
 * One layer record: `{choice, strictness, why, details?}` (models_keys:
 * `{source, refs?, strictness, why}`) or exactly `{not_chosen: true}`.
 * `requireAll` is false for patches (a partial record).
 */
function checkRecord(layerId, rec, p, errors, { requireAll, base }) {
  if (!isObj(rec)) return errors.push(err(p, 'not-an-object'));
  if ('not_chosen' in rec) {
    if (rec.not_chosen !== true || Object.keys(rec).length !== 1) {
      errors.push(err(p, 'bad-not-chosen'));
    }
    return;
  }
  const spec = LAYERS[layerId];
  const allowed = spec.keyless
    ? ['source', 'refs', 'strictness', 'why']
    : ['choice', 'strictness', 'why', ...(spec.details ? ['details'] : [])];
  if (spec.keyless && 'choice' in rec) errors.push(err(fmtPath(p, 'choice'), 'choice-not-allowed'));
  closed(
    rec,
    spec.keyless ? [...allowed, 'choice'] : allowed,
    p,
    errors
  );
  if (spec.keyless) checkModelsKeys(rec, p, errors, { requireAll, base });
  else if ('choice' in rec) checkChoice(layerId, rec.choice, fmtPath(p, 'choice'), errors);
  else if (requireAll) errors.push(err(fmtPath(p, 'choice'), 'missing-key'));

  if ('strictness' in rec) {
    if (!STRICTNESS.includes(rec.strictness)) errors.push(err(fmtPath(p, 'strictness'), 'bad-strictness'));
  } else if (requireAll) errors.push(err(fmtPath(p, 'strictness'), 'missing-key'));

  if ('why' in rec) checkText(rec.why, fmtPath(p, 'why'), errors);
  else if (requireAll) errors.push(err(fmtPath(p, 'why'), 'missing-why'));

  if ('details' in rec && spec.details) {
    checkDetails(layerId, rec.details, fmtPath(p, 'details'), errors, { kind: 'owner' });
  }
}

function checkLayers(layers, p, errors, { requireAll, everyLayer, base }) {
  if (!isObj(layers)) return errors.push(err(p, 'not-an-object'));
  closed(layers, LAYER_IDS, p, errors);
  for (const id of LAYER_IDS) {
    const lp = fmtPath(p, id);
    if (!(id in layers)) {
      if (everyLayer) errors.push(err(lp, 'missing-key'));
      continue;
    }
    checkRecord(id, layers[id], lp, errors, { requireAll, base });
  }
}

function checkPlaces(places, p, errors) {
  if (!isObj(places)) return errors.push(err(p, 'not-an-object'));
  closed(places, PLACE_KEYS, p, errors);
  for (const key of ['code_root', 'meta_repo']) {
    if (!(key in places)) continue;
    const v = places[key];
    const kp = fmtPath(p, key);
    if (typeof v !== 'string') errors.push(err(kp, 'not-a-string'));
    // eslint-disable-next-line no-control-regex
    else if (v.length > PATH_MAX || /[\u0000-\u001f\u007f]/.test(v)) errors.push(err(kp, 'bad-value'));
  }
  if ('reference_agent' in places) {
    const v = places.reference_agent;
    if (typeof v !== 'string' || !AGENT_NAME_RE.test(v)) {
      errors.push(err(fmtPath(p, 'reference_agent'), 'bad-value'));
    }
  }
  if ('promotion' in places) {
    const pp = fmtPath(p, 'promotion');
    const v = places.promotion;
    if (!isObj(v)) errors.push(err(pp, 'not-an-object'));
    else {
      closed(v, PROMOTION_KEYS, pp, errors);
      for (const k of PROMOTION_KEYS) {
        if (k in v && !(Number.isInteger(v[k]) && v[k] >= 0)) {
          errors.push(err(fmtPath(pp, k), 'not-an-integer'));
        }
      }
    }
  }
  if ('branch_policy' in places) {
    const bp = fmtPath(p, 'branch_policy');
    const v = places.branch_policy;
    if (!isObj(v)) errors.push(err(bp, 'not-an-object'));
    else {
      closed(v, BRANCH_POLICY_KEYS, bp, errors);
      for (const k of BRANCH_POLICY_KEYS) {
        if (k in v && typeof v[k] !== 'boolean') errors.push(err(fmtPath(bp, k), 'not-a-boolean'));
      }
    }
  }
  if ('gate_steps' in places) {
    const gp = fmtPath(p, 'gate_steps');
    const v = places.gate_steps;
    if (!Array.isArray(v)) errors.push(err(gp, 'not-a-list'));
    else {
      v.forEach((s, i) => {
        const sp = fmtPath(gp, i);
        if (!isObj(s)) return errors.push(err(sp, 'not-an-object'));
        closed(s, ['step', 'command'], sp, errors);
        for (const k of ['step', 'command']) {
          if (typeof s[k] !== 'string' || !s[k] || /[|\r\n]/.test(s[k])) {
            errors.push(err(fmtPath(sp, k), 'bad-value'));
          }
        }
      });
    }
  }
  // Read and checked by the release scheduler; Vulcan only carries it, so one file serves both (PANT-4930).
  if ('release_schedule' in places && !isObj(places.release_schedule)) {
    errors.push(err(fmtPath(p, 'release_schedule'), 'not-an-object'));
  }
  if ('test_policy' in places) checkTestPolicySchema(places.test_policy, fmtPath(p, 'test_policy'), errors);
}

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function checkGlobList(v, p, errors) {
  if (!Array.isArray(v)) return errors.push(err(p, 'not-a-list'));
  v.forEach((g, i) => {
    if (typeof g !== 'string' || !g || g.length > GLOB_MAX || CONTROL_RE.test(g)) {
      errors.push(err(fmtPath(p, i), 'bad-value'));
    }
  });
}

function checkSuites(v, p, errors) {
  if (!isObj(v)) return errors.push(err(p, 'not-an-object'));
  for (const [name, suite] of Object.entries(v)) {
    const sp = fmtPath(p, name);
    if (!SUITE_NAME_RE.test(name)) errors.push(err(sp, 'bad-suite-name'));
    if (!isObj(suite)) {
      errors.push(err(sp, 'not-an-object'));
      continue;
    }
    closed(suite, SUITE_KEYS, sp, errors);
    // One command line, like a gate step: no pipe, no newline (the gate runs it
    // as argv through the same runner).
    const c = suite.command;
    if (!('command' in suite)) errors.push(err(fmtPath(sp, 'command'), 'missing-key'));
    else if (typeof c !== 'string' || !c.trim() || c.length > COMMAND_MAX || /[|\r\n]/.test(c) || CONTROL_RE.test(c)) {
      errors.push(err(fmtPath(sp, 'command'), 'bad-command'));
    }
    if ('paths' in suite) checkGlobList(suite.paths, fmtPath(sp, 'paths'), errors);
    if ('release_only' in suite && typeof suite.release_only !== 'boolean') {
      errors.push(err(fmtPath(sp, 'release_only'), 'not-a-boolean'));
    }
  }
}

function checkMaxWorkers(v, p, errors) {
  if (!Number.isInteger(v) || v < 1 || v > MAX_WORKERS_CAP) errors.push(err(p, 'bad-max-workers'));
}

function checkTestPolicyEntry(v, p, errors, allowed = TEST_POLICY_ENTRY_KEYS) {
  if (!isObj(v)) return errors.push(err(p, 'not-an-object'));
  closed(v, allowed, p, errors);
  if ('suites' in v) checkSuites(v.suites, fmtPath(p, 'suites'), errors);
  if ('force_all' in v) checkGlobList(v.force_all, fmtPath(p, 'force_all'), errors);
  if ('smoke' in v && (typeof v.smoke !== 'string' || !SUITE_NAME_RE.test(v.smoke))) {
    errors.push(err(fmtPath(p, 'smoke'), 'bad-suite-name'));
  }
  if ('max_workers' in v) checkMaxWorkers(v.max_workers, fmtPath(p, 'max_workers'), errors);
  if ('release_branch' in v && (typeof v.release_branch !== 'string' || !REF_RE.test(v.release_branch))) {
    errors.push(err(fmtPath(p, 'release_branch'), 'bad-ref'));
  }
  if ('release_timezone' in v && (typeof v.release_timezone !== 'string' || !TIMEZONE_RE.test(v.release_timezone))) {
    errors.push(err(fmtPath(p, 'release_timezone'), 'bad-value'));
  }
  if ('release_windows' in v) {
    const wp = fmtPath(p, 'release_windows');
    if (!Array.isArray(v.release_windows)) errors.push(err(wp, 'not-a-list'));
    else {
      v.release_windows.forEach((w, i) => {
        if (typeof w !== 'string' || !WINDOW_RE.test(w)) errors.push(err(fmtPath(wp, i), 'bad-window'));
      });
    }
  }
  if ('full_suite_machines' in v) {
    const mp = fmtPath(p, 'full_suite_machines');
    if (!Array.isArray(v.full_suite_machines)) errors.push(err(mp, 'not-a-list'));
    else {
      v.full_suite_machines.forEach((m, i) => {
        if (typeof m !== 'string' || !MACHINE_RE.test(m)) errors.push(err(fmtPath(mp, i), 'bad-value'));
      });
    }
  }
  if ('reason' in v && typeof v.reason !== 'string') errors.push(err(fmtPath(p, 'reason'), 'not-a-string'));
}

function checkTestPolicySchema(v, p, errors) {
  if (!isObj(v)) return errors.push(err(p, 'not-an-object'));
  closed(v, TEST_POLICY_KEYS, p, errors);
  if ('enforce' in v && !TEST_POLICY_ENFORCE.includes(v.enforce)) {
    errors.push(err(fmtPath(p, 'enforce'), 'bad-value', `one of ${TEST_POLICY_ENFORCE.join(', ')}`));
  }
  if ('defaults' in v) checkTestPolicyEntry(v.defaults, fmtPath(p, 'defaults'), errors);
  if ('repos' in v) {
    const rp = fmtPath(p, 'repos');
    if (!isObj(v.repos)) errors.push(err(rp, 'not-an-object'));
    else {
      for (const [slug, entry] of Object.entries(v.repos)) {
        const ep = fmtPath(rp, slug);
        if (!REPO_SLUG_RE.test(slug)) errors.push(err(ep, 'bad-repo'));
        else checkTestPolicyEntry(entry, ep, errors);
      }
    }
  }
}

function checkApp(app, p, errors) {
  if (!isObj(app)) return errors.push(err(p, 'not-an-object'));
  closed(app, ['icon'], p, errors);
  if ('icon' in app && !APP_ICONS.includes(app.icon)) {
    errors.push(err(fmtPath(p, 'icon'), 'bad-value', `one of ${APP_ICONS.join(', ')}`));
  }
}

/** The owner's icon (vs-21): `app.icon`, or the maker when the file has none. */
export function appIcon(doc) {
  const icon = isObj(doc) && isObj(doc.app) ? doc.app.icon : undefined;
  return APP_ICONS.includes(icon) ? icon : DEFAULT_APP_ICON;
}

function checkAcceptedDeviations(list, p, errors) {
  if (!Array.isArray(list)) return errors.push(err(p, 'not-a-list'));
  list.forEach((d, i) => {
    const dp = fmtPath(p, i);
    if (!isObj(d)) return errors.push(err(dp, 'not-an-object'));
    closed(d, ['repo', 'layer', 'reason_sha256', 'accepted_at'], dp, errors);
    if (typeof d.repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(d.repo)) {
      errors.push(err(fmtPath(dp, 'repo'), 'bad-value'));
    }
    if (!LAYER_IDS.includes(d.layer)) errors.push(err(fmtPath(dp, 'layer'), 'bad-value'));
    if (typeof d.reason_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(d.reason_sha256)) {
      errors.push(err(fmtPath(dp, 'reason_sha256'), 'bad-value'));
    }
    if (typeof d.accepted_at !== 'string' || Number.isNaN(Date.parse(d.accepted_at))) {
      errors.push(err(fmtPath(dp, 'accepted_at'), 'bad-value'));
    }
  });
}

function checkOverrides(list, p, errors) {
  if (!Array.isArray(list)) return errors.push(err(p, 'not-a-list'));
  const seen = new Set();
  list.forEach((o, i) => {
    const op = fmtPath(p, i);
    if (!isObj(o)) return errors.push(err(op, 'not-an-object'));
    closed(o, ['layer', 'choice', 'details', 'reason'], op, errors);
    if (!LAYER_IDS.includes(o.layer)) {
      errors.push(err(fmtPath(op, 'layer'), 'bad-value'));
      return;
    }
    if (seen.has(o.layer)) errors.push(err(fmtPath(op, 'layer'), 'duplicate-layer'));
    seen.add(o.layer);
    const spec = LAYERS[o.layer];
    if ('choice' in o) {
      if (spec.keyless) errors.push(err(fmtPath(op, 'choice'), 'choice-not-allowed'));
      else checkChoice(o.layer, o.choice, fmtPath(op, 'choice'), errors);
    }
    if ('details' in o) {
      if (!spec.details) errors.push(err(fmtPath(op, 'details'), 'unknown-key'));
      else checkDetails(o.layer, o.details, fmtPath(op, 'details'), errors, { kind: 'override' });
    }
    // A missing reason is allowed and reported as an advisory reason-missing
    // finding (vs-08). A reason is repo text: any string is accepted (the
    // secret scan above still runs over it) and it is only ever shown through
    // sanitizeReason() (S-6), never rendered into Vulcan's outputs.
    if ('reason' in o && typeof o.reason !== 'string') errors.push(err(fmtPath(op, 'reason'), 'not-a-string'));
  });
}

/**
 * The only validator (S-11). Runs the secret scan first; a document with a
 * secret-shaped value or a prototype key is refused on that alone (S-13, S-51),
 * otherwise the closed schema runs. Kinds:
 *   set      a shipped set: every layer present, base names the set itself
 *   owner    the owner file: any subset of layers, full records
 *   override a repo's .vulcan/settings.yaml: {schema_version, overrides: [...]}
 *   patch    a partial change to the owner file (CLI set, server PATCH);
 *            schema_version, base and accepted_deviations are not writable
 * Returns {ok, errors}; never throws on bad input.
 */
export function validateSettings(doc, { kind = 'owner' } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`validateSettings: unknown kind ${kind}`);
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: [err('', 'not-an-object')] };
  scan(doc, '', errors, null);
  if (errors.length) return { ok: false, errors };

  if (kind === 'override') {
    closed(doc, ['schema_version', 'overrides', 'test_policy'], '', errors);
    if (doc.schema_version !== SCHEMA_VERSION) errors.push(err('schema_version', 'bad-schema-version'));
    // A repo that only carries its suite map (PANT-4224) needs no overrides list.
    if (!('overrides' in doc)) {
      if (!('test_policy' in doc)) errors.push(err('overrides', 'missing-key'));
    } else checkOverrides(doc.overrides, 'overrides', errors);
    if ('test_policy' in doc) {
      checkTestPolicyEntry(doc.test_policy, 'test_policy', errors, OVERRIDE_TEST_POLICY_KEYS);
    }
    return { ok: errors.length === 0, errors };
  }

  if (kind === 'patch') {
    for (const key of ['schema_version', 'base', 'accepted_deviations']) {
      if (key in doc) errors.push(err(key, 'not-writable'));
    }
    closed(doc, ['schema_version', 'base', 'accepted_deviations', 'layers', 'places'], '', errors);
    if ('layers' in doc) checkLayers(doc.layers, 'layers', errors, { requireAll: false, everyLayer: false });
    if ('places' in doc) checkPlaces(doc.places, 'places', errors);
    return { ok: errors.length === 0, errors };
  }

  const topKeys =
    kind === 'set'
      ? ['schema_version', 'base', 'layers', 'places']
      : ['schema_version', 'base', 'layers', 'places', 'accepted_deviations', 'app'];
  closed(doc, topKeys, '', errors);
  if (doc.schema_version !== SCHEMA_VERSION) errors.push(err('schema_version', 'bad-schema-version'));
  if ('base' in doc) {
    if (!SET_NAMES.includes(doc.base)) errors.push(err('base', 'bad-base'));
  } else if (kind === 'set') errors.push(err('base', 'missing-key'));
  const base = kind === 'set' ? doc.base : undefined;
  if ('layers' in doc) {
    checkLayers(doc.layers, 'layers', errors, { requireAll: true, everyLayer: kind === 'set', base });
  } else if (kind === 'set') errors.push(err('layers', 'missing-key'));
  if ('places' in doc) checkPlaces(doc.places, 'places', errors);
  if ('accepted_deviations' in doc) {
    checkAcceptedDeviations(doc.accepted_deviations, 'accepted_deviations', errors);
  }
  if (kind === 'owner' && 'app' in doc) checkApp(doc.app, 'app', errors);
  return { ok: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// Parsing (S-50)
// ---------------------------------------------------------------------------

export const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

/**
 * Parse and validate settings text. Refuses documents over 64 KiB and any
 * document with YAML anchors or aliases, parses with js-yaml `load` and
 * CORE_SCHEMA, then runs validateSettings. Throws a SettingsError (path and
 * rule only; a YAML syntax error reports its line, not the text).
 */
export function parseSettingsText(text, { kind = 'owner', label } = {}) {
  const prefix = label ? `${label} refused` : 'settings refused';
  if (Buffer.byteLength(text, 'utf8') > MAX_SETTINGS_BYTES) {
    throw new SettingsError([err('', 'too-large')], { prefix });
  }
  let state;
  let doc;
  try {
    doc = yaml.load(text, {
      schema: yaml.CORE_SCHEMA,
      listener(_event, s) {
        state = s;
      }
    });
  } catch (e) {
    const line = e && e.mark && Number.isInteger(e.mark.line) ? `line ${e.mark.line + 1}` : undefined;
    throw new SettingsError([err('', 'yaml-parse', line)], { prefix });
  }
  if (state && state.anchorMap && Object.keys(state.anchorMap).length) {
    throw new SettingsError([err('', 'anchors-not-allowed')], { prefix });
  }
  const { ok, errors } = validateSettings(doc, { kind });
  if (!ok) throw new SettingsError(errors, { prefix });
  return doc;
}

const shippedCache = new Map();

/** A shipped set, parsed and validated (kind `set`). */
export function loadShippedSet(name, { dir = SETTINGS_DIR } = {}) {
  if (!SET_NAMES.includes(name)) throw new Error(`unknown settings set "${name}"`);
  const key = `${dir}\0${name}`;
  if (!shippedCache.has(key)) {
    const file = path.join(dir, `${name}.yaml`);
    const text = fs.readFileSync(file, 'utf8');
    const doc = parseSettingsText(text, { kind: 'set', label: `settings/${name}.yaml` });
    if (doc.base !== name) {
      throw new SettingsError([err('base', 'bad-base', `settings/${name}.yaml must say base: ${name}`)]);
    }
    shippedCache.set(key, { doc, text, sha256: sha256(text), file });
  }
  return shippedCache.get(key);
}

// ---------------------------------------------------------------------------
// Paths (B1, S-34)
// ---------------------------------------------------------------------------

export function vulcanHome({ env = process.env, home = os.homedir() } = {}) {
  return env.VULCAN_HOME || path.join(home, '.vulcan');
}

/** The owner-file candidates, in order: VULCAN_SETTINGS, then $VULCAN_HOME/settings.yaml. */
export function settingsCandidates({ env = process.env, home = os.homedir() } = {}) {
  const out = [];
  if (env.VULCAN_SETTINGS) out.push(path.resolve(env.VULCAN_SETTINGS));
  const homeFile = path.join(vulcanHome({ env, home }), 'settings.yaml');
  if (!out.includes(path.resolve(homeFile))) out.push(path.resolve(homeFile));
  return out;
}

/** realpath of `p`, or of its nearest existing ancestor joined with the rest. */
function realpathLoose(p) {
  const abs = path.resolve(p);
  let cur = abs;
  const tail = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...tail.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

function defaultCodeRoot({ env = process.env, home = os.homedir() } = {}) {
  return env.VULCAN_CODE_ROOT || path.join(home, 'code');
}

/** S-34: the owner file may not resolve under the code root (after realpath). */
export function assertOutsideCodeRoot(file, { env = process.env, home = os.homedir(), codeRoot } = {}) {
  const root = realpathLoose(codeRoot || defaultCodeRoot({ env, home }));
  const real = realpathLoose(file);
  const rel = path.relative(root, real);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new SettingsError(
      [{ path: '', rule: 'under-code-root', message: `${file} resolves under the code root ${root}; the owner file lives outside checkouts` }],
      { prefix: 'settings refused' }
    );
  }
}

// ---------------------------------------------------------------------------
// Merge (§4.3)
// ---------------------------------------------------------------------------

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/**
 * Places replace key by key, except test_policy (PANT-4224): its defaults
 * merge key by key and its repos entry by entry, so an owner file that sets
 * one repo's suites keeps the shipped fleet defaults.
 */
function mergePlaces(base, next) {
  const out = { ...base, ...clone(next) };
  if (isObj(base.test_policy) && isObj(next.test_policy)) {
    const b = base.test_policy;
    const n = clone(next.test_policy);
    out.test_policy = {
      ...b,
      ...n,
      defaults: { ...(b.defaults || {}), ...(n.defaults || {}) },
      repos: { ...(b.repos || {}), ...(n.repos || {}) }
    };
  }
  return out;
}
const reasonSha = (reason) => sha256(String(reason ?? ''));

/** Apply an owner-trust record (owner file, env, flags) over `cur`. */
function applyOwnerRecord(id, cur, rec) {
  if (!rec) return cur;
  if (rec.not_chosen) return { not_chosen: true };
  if (cur.not_chosen) return clone(rec);
  const next = { ...clone(cur), ...clone(rec) };
  const sameChoice = LAYERS[id].keyless || cur.choice === next.choice;
  if (cur.details || rec.details) {
    next.details = sameChoice ? { ...(cur.details || {}), ...(rec.details || {}) } : clone(rec.details);
    if (!next.details) delete next.details;
  }
  return next;
}

/**
 * Merge, lowest to highest: base set, owner file, repo override, env, flags.
 * Inputs are already validated documents (S-51: never call this on raw input).
 *
 *   base      shipped set doc (the owner file's recorded base, or "ours")
 *   owner     owner file doc or null
 *   override  repo override doc ({overrides: [...]}) or null
 *   repo      owner/repo the override belongs to (for accepted_deviations)
 *   env,flags patch-shaped docs ({layers?, places?}) or null
 *
 * A required layer's choice always comes from the owner side: a repo override
 * on it is returned in `deviations` and never applied (S-1). Overridable
 * details still apply. Places never come from a repo override (S-4).
 * A layer missing from the owner file comes from `base` only (S-35).
 */
export function mergeSettings({ base, owner = null, override = null, repo = null, env = null, flags = null }) {
  if (!base || !isObj(base.layers)) throw new Error('mergeSettings: base set required');
  const baseName = base.base;
  const layers = {};
  const sources = {};
  for (const id of LAYER_IDS) {
    layers[id] = clone(base.layers[id]);
    sources[id] = `shipped:${baseName}`;
  }
  let places = clone(base.places || {});

  if (owner) {
    for (const id of LAYER_IDS) {
      if (owner.layers && id in owner.layers) {
        layers[id] = applyOwnerRecord(id, layers[id], owner.layers[id]);
        sources[id] = 'owner';
      }
    }
    if (owner.places) places = mergePlaces(places, owner.places);
  }

  const deviations = [];
  if (override && Array.isArray(override.overrides)) {
    const accepted = (owner && owner.accepted_deviations) || [];
    for (const o of override.overrides) {
      const cur = layers[o.layer];
      const required = !cur.not_chosen && cur.strictness === 'required';
      const next = cur.not_chosen ? { strictness: 'preferred' } : clone(cur);
      let applied = false;
      if ('choice' in o && o.choice !== cur.choice) {
        if (required) {
          const sha = reasonSha(o.reason);
          const acc = accepted.find((a) => a.repo === repo && a.layer === o.layer && a.reason_sha256 === sha);
          deviations.push({
            repo,
            layer: o.layer,
            choice: o.choice,
            effective: cur.choice,
            reason: o.reason,
            reason_sha256: sha,
            accepted: !!acc,
            ...(acc ? { accepted_at: acc.accepted_at } : {})
          });
        } else {
          next.choice = o.choice;
          if (next.choice !== cur.choice) delete next.details;
          applied = true;
        }
      }
      if (o.details) {
        next.details = { ...(next.details || {}), ...clone(o.details) };
        applied = true;
      }
      if (applied) {
        if (cur.not_chosen && !next.choice) continue; // details alone can't answer an open layer
        next.reason = o.reason;
        layers[o.layer] = next;
        sources[o.layer] = 'override';
      }
    }
  }

  for (const [label, patch] of [
    ['env', env],
    ['flags', flags]
  ]) {
    if (!patch) continue;
    for (const id of LAYER_IDS) {
      if (patch.layers && id in patch.layers) {
        layers[id] = applyOwnerRecord(id, layers[id], patch.layers[id]);
        sources[id] = label;
      }
    }
    if (patch.places) places = mergePlaces(places, patch.places);
  }

  return { layers, places, sources, deviations };
}

// ---------------------------------------------------------------------------
// Load (B1, B6, S-30, S-34, S-35)
// ---------------------------------------------------------------------------

/**
 * Load the owner settings. Looks for VULCAN_SETTINGS, then
 * $VULCAN_HOME/settings.yaml (default ~/.vulcan/settings.yaml).
 *
 * - An owner file is refused when it resolves under the code root (S-34),
 *   is over 64 KiB, uses anchors, fails the schema or carries a secret.
 * - `mutating: true` refuses an owner file with no `base` (S-35, B6) and, with
 *   no owner file at all, refuses unless `VULCAN_SETTINGS_SET` (or
 *   `settingsSet`) names a shipped set (S-30, S-31).
 * - Read-only runs with no owner file use shipped "ours", labelled
 *   `shipped:ours (no owner file)`.
 *
 * Returns {doc, path, text, sha256, source, base, schema_version, merged,
 * tried, base_assumed}.
 */
export function loadSettings({
  env = process.env,
  home = os.homedir(),
  codeRoot,
  mutating = false,
  settingsSet,
  setsDir
} = {}) {
  const tried = settingsCandidates({ env, home });
  let file = null;
  for (const candidate of tried) {
    if (fs.existsSync(candidate)) {
      file = candidate;
      break;
    }
  }
  const explicitSet = settingsSet || env.VULCAN_SETTINGS_SET;
  // Where the explicit choice came from, for the error and the recorded source (S-31).
  const via = settingsSet ? '--settings-set' : 'VULCAN_SETTINGS_SET';
  if (explicitSet !== undefined && explicitSet !== '' && !SET_NAMES.includes(explicitSet)) {
    throw new SettingsError([{ path: '', rule: 'bad-base', message: `${via} must be one of ${SET_NAMES.join(', ')}` }]);
  }

  if (!file) {
    if (mutating && !explicitSet) {
      throw new SettingsError(
        [{ path: '', rule: 'no-owner-file', message: `no owner settings file (tried ${tried.join(', ')}); set VULCAN_SETTINGS_SET=ours|plain or pass --settings-set ours|plain to run on a shipped set` }],
        { prefix: 'settings refused' }
      );
    }
    const name = explicitSet || 'ours';
    const source = explicitSet ? `shipped:${name} (${via})` : `shipped:${name} (no owner file)`;
    return traced(env, { ...shippedSettings(name, { setsDir, source }), tried });
  }

  assertOutsideCodeRoot(file, { env, home, codeRoot });
  const text = fs.readFileSync(file, 'utf8');
  const doc = parseSettingsText(text, { kind: 'owner', label: file });
  if (!doc.base && mutating) {
    throw new SettingsError([{ path: 'base', rule: 'missing-base', message: 'owner file has no base (ours or plain); mutating runs refuse it' }], {
      prefix: `${file} refused`
    });
  }
  const baseName = doc.base || 'ours';
  const shipped = loadShippedSet(baseName, setsDir ? { dir: setsDir } : {});
  const merged = mergeSettings({ base: shipped.doc, owner: doc });
  for (const id of LAYER_IDS) {
    if (merged.sources[id] === 'owner') merged.sources[id] = `owner:${file}`;
  }
  return traced(env, {
    doc,
    path: file,
    text,
    sha256: sha256(text),
    source: file,
    base: doc.base || null,
    base_assumed: !doc.base,
    schema_version: doc.schema_version,
    merged,
    tried
  });
}

/**
 * Read and parse one owner file for a writer that replaces it whole
 * (`settings init --force`). Returns {doc, text, sha256}; throws a
 * SettingsError for a file that doesn't validate.
 */
export function readOwnerFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  return { doc: parseSettingsText(text, { kind: 'owner', label: file }), text, sha256: sha256(text) };
}

/** A shipped set's 16 layer records, cloned (the walk prefills from these). */
export function shippedLayers(name, { setsDir } = {}) {
  return clone(loadShippedSet(name, setsDir ? { dir: setsDir } : {}).doc.layers);
}

export function parseRepoOverride(text, { repo, ref, commit_sha }) {
  const doc = parseSettingsText(text, { kind: 'override', label: `${repo} ${ref}:.vulcan/settings.yaml` });
  return { doc, text, sha256: sha256(text), repo, ref, commit_sha };
}

export function effectiveSettings(owner, { baseName, override, setsDir } = {}) {
  const base = loadShippedSet(owner?.base || baseName || 'ours', { dir: setsDir });
  return mergeSettings({ base: base.doc, owner, override: override?.doc, repo: override?.repo });
}

export function validateOwnerChange(doc, { setsDir } = {}) {
  const result = validateSettings(doc, { kind: 'owner' });
  if (!result.ok) return result;
  return { ok: true, merged: effectiveSettings(doc, { setsDir }) };
}

// VULCAN_SETTINGS_TRACE=1 prints one stderr line per load, so a test can count
// the loads of a whole CLI run (vs-03: exactly one per run).
function traced(env, loaded) {
  if (env.VULCAN_SETTINGS_TRACE === '1') process.stderr.write(`vulcan: settings loaded (${loaded.source})\n`);
  return loaded;
}

/**
 * A shipped set in loadSettings()'s shape, with no owner file. Library
 * functions called without settings (unit tests, the static goldens) use
 * shipped "ours" through this; commands always pass what loadSettings() read.
 */
export function shippedSettings(name = 'ours', { setsDir, source = `shipped:${name} (no owner file)` } = {}) {
  const shipped = loadShippedSet(name, setsDir ? { dir: setsDir } : {});
  const merged = mergeSettings({ base: shipped.doc });
  return {
    doc: null,
    path: null,
    text: shipped.text,
    sha256: shipped.sha256,
    source,
    base: name,
    base_assumed: false,
    schema_version: shipped.doc.schema_version,
    merged: { ...merged, sources: Object.fromEntries(LAYER_IDS.map((id) => [id, source])) },
    tried: []
  };
}

/**
 * The owner file's text without its top-level `app:` block (vs-21). The app's
 * own preferences never change what a run reports: a file that only gained or
 * changed `app.icon` hashes as it did before. A file with no `app` key is
 * returned unchanged, so its hash is the file's own.
 */
export function withoutAppBlock(text) {
  const lines = String(text).split('\n');
  const out = [];
  let inApp = false;
  for (const line of lines) {
    if (/^app\s*:/.test(line)) {
      inApp = true;
      continue;
    }
    // The block is its indented lines; it ends at the next line that starts
    // at column 0 (a key, a comment or `---`). Blank lines are kept.
    if (inApp && /^\s+\S/.test(line)) continue;
    if (line.trim() !== '') inApp = false;
    out.push(line);
  }
  return out.join('\n');
}

/** The hash a run reports for the settings it used: the file's, minus `app` (vs-21). */
export function rulesSha256(loaded) {
  if (!loaded || !loaded.path || !isObj(loaded.doc) || !('app' in loaded.doc)) return loaded?.sha256;
  return sha256(withoutAppBlock(loaded.text));
}

/** S-40 provenance for run results and runs.jsonl. */
export function provenance(loaded, { overrides = [] } = {}) {
  return {
    source: loaded.source,
    sha256: rulesSha256(loaded),
    base: loaded.base,
    schema_version: loaded.schema_version,
    overrides: overrides.map((o) => ({ repo: o.repo, ref: o.ref, commit_sha: o.commit_sha, sha256: o.sha256 }))
  };
}

// ---------------------------------------------------------------------------
// Repo overrides (vs-08, §6.3, S-1 to S-7)
// ---------------------------------------------------------------------------

/** Where a repo keeps its override, read only off its merged working branch. */
export const OVERRIDE_PATH = '.vulcan/settings.yaml';

/**
 * A repo-written reason as Vulcan shows it (S-6): one line, control
 * characters and line breaks turned into spaces, at most TEXT_MAX characters,
 * and inert as Markdown so it can't mention anyone. Backslashes are escaped
 * first (so `\@` can't undo the `@` escape), then `@` and the Markdown link,
 * autolink and code characters (`[ ] ( ) < > \``), and the `mention:` scheme
 * is broken so a Multica mention link can't form. null when there is no reason.
 */
export function sanitizeReason(reason) {
  if (reason === undefined || reason === null) return null;
  const line = String(reason)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\@[\]()<>`]/g, (c) => `\\${c}`)
    .replace(/mention:/gi, (m) => `${m.slice(0, -1)}\\:`);
  if (line.length <= TEXT_MAX) return line;
  // Every backslash in `line` starts an escape pair, so a cut that leaves an
  // odd run of trailing backslashes has split a pair: drop the dangling one.
  let cut = line.slice(0, TEXT_MAX - 1);
  if ((cut.match(/\\+$/)?.[0].length ?? 0) % 2 === 1) cut = cut.slice(0, -1);
  return `${cut}…`;
}

const sha12 = (s) => String(s || '').slice(0, 12);

/**
 * Re-merge `loaded` (loadSettings() shape) with a parsed repo override:
 * overridden layers read `override:<repo>@<sha12>`. Returns a loaded-shaped
 * object plus {override, deviations}.
 */
export function mergeRepoOverride(loaded, override, { setsDir } = {}) {
  if (!override) return { ...loaded, override: null, deviations: [] };
  const merged = effectiveSettings(loaded.doc, { baseName: loaded.base, override, setsDir });
  for (const id of LAYER_IDS) {
    if (merged.sources[id] === 'owner') merged.sources[id] = `owner:${loaded.path}`;
    else if (merged.sources[id] === 'override') merged.sources[id] = `override:${override.repo}@${sha12(override.commit_sha)}`;
    else if (!loaded.path) merged.sources[id] = loaded.merged.sources[id];
  }
  return { ...loaded, merged, override, deviations: merged.deviations };
}

/** A layer record's value as one display string ("open" for an open layer). */
function recordValue(id, rec) {
  if (!rec || rec.not_chosen) return 'open';
  if (LAYERS[id].keyless) return `source ${rec.source}`;
  return rec.choice ?? 'open';
}

/**
 * The choice each layer uses in one repo, as the walk's fleet hint counts it:
 * the owner value (a keyless layer's source), or the choice the repo's
 * override declares for that layer (a deviation counts as what the repo
 * declares). null for an open layer.
 */
function layerChoices(merged, overrides = []) {
  const out = {};
  for (const id of LAYER_IDS) {
    const rec = merged.layers[id];
    out[id] = !rec || rec.not_chosen ? null : ((LAYERS[id].keyless ? rec.source : rec.choice) ?? null);
  }
  for (const o of overrides) if ('choice' in o && o.layer in out) out[o.layer] = String(o.choice);
  return out;
}

function overrideValue(id, o, ownerRec) {
  const bits = [];
  if ('choice' in o) bits.push(String(o.choice));
  else bits.push(recordValue(id, ownerRec));
  if (o.details) bits.push(`(${Object.entries(o.details).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  return bits.join(' ');
}

/**
 * Apply what readWorkingBranchOverride() read for `repo` to the owner
 * settings `loaded`. `read` is
 *   {state: 'absent', ref, commit_sha}
 *   {state: 'present', text, ref, commit_sha}
 *   {state: 'error', error, ref?}
 * Returns
 *   settings    loaded-shaped settings for this repo: the owner settings with
 *               the override merged, or `loaded` itself when there is none or
 *               it was refused (no entry is ever partly applied, S-4)
 *   override    {repo, ref, commit_sha, sha256} of an applied override, else null
 *   seen        {repo, ref, commit_sha, sha256, refused} of any override file
 *               found, refused or not (fleet's override hash, S-7), else null
 *   deviations  mergeSettings() deviations (required layers, S-1/S-2)
 *   findings    maintain-shaped findings: a refused or unreadable file and an
 *               unaccepted deviation block; an accepted deviation and a
 *               missing reason are advisory
 *   rows        one difference row per override entry (`settings differences`),
 *               with reason_state (reasonState()) and, on an accepted
 *               deviation, the owner file's accepted_at
 *   choices     {layer: value|null}, the choice each layer uses in this repo
 *               (layerChoices()); null when the file was unreadable or refused
 * Error details carry paths and rule ids, never a value from the file (S-14).
 */
/**
 * Where a row's reason stands (the differences screen, PANT-4055):
 *   accepted  a deviation the owner accepted for this exact reason
 *   waiting   a deviation with a reason, waiting on accept-deviation
 *   missing   no reason written
 *   given     a reason, nothing waits on it
 */
function reasonState(dev, reason) {
  if (dev && dev.accepted) return 'accepted';
  if (reason === undefined) return 'missing';
  return dev ? 'waiting' : 'given';
}

export function resolveRepoOverride(loaded, read, { repo, setsDir } = {}) {
  const none = { settings: loaded, override: null, seen: null, deviations: [], findings: [], rows: [] };
  if (!read || read.state === 'absent') return { ...none, choices: layerChoices(loaded.merged) };
  if (read.state !== 'present') {
    return {
      ...none,
      choices: null,
      findings: [
        {
          check: 'settings-override',
          expected: `${OVERRIDE_PATH} readable on the working branch`,
          actual: 'probe failed',
          fixable: false,
          detail: read.error || 'read failed'
        }
      ]
    };
  }
  const meta = { repo, ref: read.ref, commit_sha: read.commit_sha, sha256: sha256(read.text) };
  let override;
  try {
    override = parseRepoOverride(read.text, { repo, ref: read.ref, commit_sha: read.commit_sha });
  } catch (e) {
    if (!(e instanceof SettingsError)) throw e;
    const where = `${read.ref}@${sha12(read.commit_sha)}:${OVERRIDE_PATH}`;
    const paths = e.errors.map((x) => `${x.path || '(document)'} [${x.rule}]`).join('; ');
    return {
      ...none,
      seen: { ...meta, refused: true },
      choices: null,
      findings: [
        {
          check: 'settings-override',
          expected: `a valid ${OVERRIDE_PATH}`,
          actual: 'refused',
          fixable: false,
          detail: `${where}: ${paths}; no entry applied`
        }
      ],
      rows: [{ layer: null, owner: null, repo: null, strictness: null, reason: null, status: `refused: ${paths}` }]
    };
  }

  const settings = mergeRepoOverride(loaded, override, { setsDir });
  const findings = [];
  const rows = [];
  for (const o of override.doc.overrides || []) {
    const ownerRec = loaded.merged.layers[o.layer];
    const dev = settings.deviations.find((d) => d.layer === o.layer);
    const reason = sanitizeReason(o.reason);
    let status;
    if (dev) {
      status = dev.accepted ? 'deviation, accepted (advisory)' : 'deviation (blocking)';
      findings.push({
        check: `settings-deviation.${o.layer}`,
        expected: dev.effective,
        actual: dev.choice,
        fixable: false,
        ...(dev.accepted ? { advisory: true } : {}),
        detail:
          `required layer; the owner choice stays in effect` +
          (dev.accepted
            ? '; accepted in the owner file'
            : `; accept with \`vulcan settings accept-deviation ${repo} ${o.layer}\``) +
          (reason ? `; reason: ${reason}` : '')
      });
    } else if (settings.merged.sources[o.layer] !== loaded.merged.sources[o.layer]) {
      status = 'applied';
    } else {
      status = 'same as owner';
    }
    if (o.reason === undefined) {
      status += ', reason missing (advisory)';
      findings.push({
        check: `settings-override-reason.${o.layer}`,
        expected: 'a reason',
        actual: 'missing',
        fixable: false,
        advisory: true,
        detail: `${OVERRIDE_PATH} overrides ${o.layer} without saying why`
      });
    }
    rows.push({
      layer: o.layer,
      owner: recordValue(o.layer, ownerRec),
      repo: overrideValue(o.layer, o, ownerRec),
      strictness: ownerRec && !ownerRec.not_chosen ? ownerRec.strictness : 'open',
      reason,
      status,
      reason_state: reasonState(dev, o.reason),
      ...(dev && dev.accepted ? { accepted_at: dev.accepted_at } : {})
    });
  }
  return {
    settings,
    override: meta,
    seen: { ...meta, refused: false },
    deviations: settings.deviations,
    findings,
    rows,
    choices: layerChoices(loaded.merged, override.doc.overrides || [])
  };
}

/** `vulcan settings differences`: one line per repo and override entry. */
export function formatDifferences(report) {
  const out = [];
  for (const r of report.repos) {
    const at = r.ref ? ` (${r.ref}@${sha12(r.commit_sha)})` : '';
    if (r.error) {
      out.push(`${r.slug}: ${r.error}`);
      continue;
    }
    if (!r.rows.length) {
      out.push(`${r.slug}${at}: no override`);
      continue;
    }
    out.push(`${r.slug}${at}:`);
    for (const row of r.rows) {
      if (!row.layer) {
        out.push(`  - ${row.status}`);
        continue;
      }
      out.push(
        `  - ${row.layer}: owner ${row.owner}, repo ${row.repo}, ${row.strictness}; ${row.status}` +
          `; reason: ${row.reason ?? '(none)'}`
      );
    }
  }
  if (!report.repos.length) out.push('no repos');
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Save (S-16, S-26)
// ---------------------------------------------------------------------------

/**
 * Atomically overwrite `filePath` with `text`: write a sibling temp file in
 * the same directory (same filesystem, so the rename is atomic), then rename
 * it over the real path. A failure partway leaves the real file untouched.
 * `mode` (e.g. 0o600) is applied to the temp file before the rename.
 * Moved here from server/index.mjs; the /config and profile PATCH routes use it.
 */
export function atomicWriteFileSync(filePath, text, { mode } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`
  );
  if (mode === undefined) fs.writeFileSync(tmpPath, text);
  else {
    fs.writeFileSync(tmpPath, text, { mode });
    fs.chmodSync(tmpPath, mode);
  }
  fs.renameSync(tmpPath, filePath);
}

/**
 * Validate `doc` as an owner file, refuse a path under the code root (S-34),
 * and write it once, atomically, mode 0600 (S-16). Nothing is written on a
 * rejection. Returns {path, sha256_before, sha256_after}.
 */
export function saveSettings(file, doc, { env = process.env, home = os.homedir(), codeRoot, expectedSha } = {}) {
  const { ok, errors } = validateSettings(doc, { kind: 'owner' });
  if (!ok) throw new SettingsError(errors);
  assertOutsideCodeRoot(file, { env, home, codeRoot });
  let before = null;
  try {
    before = sha256(fs.readFileSync(file, 'utf8'));
  } catch {
    before = null;
  }
  if (expectedSha !== undefined && before !== expectedSha) {
    throw new SettingsError(
      [{ path: '', rule: 'changed-on-disk', message: `${file} changed on disk since it was read; nothing was written, run the command again` }],
      { prefix: 'settings refused' }
    );
  }
  const text = yaml.dump(doc, { schema: yaml.CORE_SCHEMA, noRefs: true, lineWidth: 100 });
  atomicWriteFileSync(file, text, { mode: 0o600 });
  return { path: file, sha256_before: before, sha256_after: sha256(text) };
}

/**
 * vs-21: set `app.icon` in the owner file. The file is changed as text, not
 * dumped again: an existing top-level `app:` block is replaced where it is,
 * otherwise one is added at the end, and every other byte stays. So the file
 * minus its `app` block, and with it every run's provenance hash, is the same
 * as before. The new text is validated whole and written like saveSettings()
 * (code-root refusal, sha re-check, atomic, 0600). Returns
 * {path, icon, before, sha256_before, sha256_after, changed}.
 */
export function saveAppIcon(file, icon, { env = process.env, home = os.homedir(), codeRoot, expectedSha } = {}) {
  if (!APP_ICONS.includes(icon)) {
    throw new SettingsError([err('app.icon', 'bad-value', `one of ${APP_ICONS.join(', ')}`)]);
  }
  assertOutsideCodeRoot(file, { env, home, codeRoot });
  const text = fs.readFileSync(file, 'utf8');
  const before = sha256(text);
  if (expectedSha !== undefined && before !== expectedSha) {
    throw new SettingsError(
      [{ path: '', rule: 'changed-on-disk', message: `${file} changed on disk since it was read; nothing was written, try again` }],
      { prefix: 'settings refused' }
    );
  }
  const doc = parseSettingsText(text, { kind: 'owner', label: file });
  const was = appIcon(doc);
  if (isObj(doc.app) && doc.app.icon === icon) {
    return { path: file, icon, before: was, sha256_before: before, sha256_after: before, changed: false };
  }
  const block = `app:\n  icon: ${icon}`;
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^app\s*:/.test(l));
  let next;
  if (start === -1) {
    next = `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${block}\n`;
  } else {
    let end = start + 1;
    while (end < lines.length && /^\s+\S/.test(lines[end])) end++;
    next = [...lines.slice(0, start), block, ...lines.slice(end)].join('\n');
  }
  const checked = parseSettingsText(next, { kind: 'owner', label: file });
  if (appIcon(checked) !== icon) throw new SettingsError([err('app.icon', 'bad-value')]);
  atomicWriteFileSync(file, next, { mode: 0o600 });
  return { path: file, icon, before: was, sha256_before: before, sha256_after: sha256(next), changed: true };
}

// ---------------------------------------------------------------------------
// History (S-41)
// ---------------------------------------------------------------------------

export function historyPath({ file, env = process.env, home = os.homedir() } = {}) {
  return file || path.join(vulcanHome({ env, home }), 'settings-history.jsonl');
}

function assertNoSecret(value, label) {
  const errors = [];
  scan({ v: value }, label, errors, null);
  if (errors.length) throw new SettingsError(errors, { prefix: 'history refused' });
}

/**
 * Append one line to the settings history. Three shapes, picked field by field
 * so nothing else can ride along:
 *   accepted  {ts, actor, layer, field, before, after, weakened_required,
 *              file_sha_before, file_sha_after}
 *   init      {ts, actor: init, field: init, base, kept, changed, not_chosen,
 *              weakened_required, file_sha_before, file_sha_after}
 *              (`init: true`; the three lists hold layer ids, never values)
 *   rejected  {ts, actor, path, rule}   (`rejected: true`; never a value)
 *   app       {ts, actor, field: app.icon, before, after, file_sha_before,
 *              file_sha_after}   (`app: true`, vs-21; before/after are icon names)
 * Returns the record written.
 */
export function appendHistory(entry, { file, env = process.env, home = os.homedir(), now = () => new Date() } = {}) {
  if (!HISTORY_ACTORS.includes(entry.actor)) {
    throw new Error(`appendHistory: actor must be one of ${HISTORY_ACTORS.join(', ')}`);
  }
  const ts = now().toISOString();
  let rec;
  if (entry.rejected) {
    rec = { ts, actor: entry.actor, path: String(entry.path ?? ''), rule: String(entry.rule ?? '') };
  } else if (entry.app) {
    const name = (v) => (v == null ? null : APP_ICONS.includes(v) ? v : null);
    rec = {
      ts,
      actor: entry.actor,
      field: 'app.icon',
      before: name(entry.before),
      after: name(entry.after),
      file_sha_before: entry.file_sha_before ?? null,
      file_sha_after: entry.file_sha_after ?? null
    };
  } else if (entry.init) {
    if (!SET_NAMES.includes(entry.base)) throw new Error('appendHistory: init needs a base set');
    const ids = (list) => {
      const out = Array.isArray(list) ? list.filter((id) => LAYER_IDS.includes(id)) : [];
      if (out.length !== (list || []).length) throw new Error('appendHistory: init lists hold layer ids only');
      return out;
    };
    rec = {
      ts,
      actor: entry.actor,
      field: 'init',
      base: entry.base,
      kept: ids(entry.kept),
      changed: ids(entry.changed),
      not_chosen: ids(entry.not_chosen),
      weakened_required: !!entry.weakened_required,
      file_sha_before: entry.file_sha_before ?? null,
      file_sha_after: entry.file_sha_after ?? null
    };
  } else {
    if (!LAYER_IDS.includes(entry.layer)) throw new Error('appendHistory: unknown layer');
    assertNoSecret(entry.before, 'before');
    assertNoSecret(entry.after, 'after');
    rec = {
      ts,
      actor: entry.actor,
      layer: entry.layer,
      field: String(entry.field ?? ''),
      before: entry.before ?? null,
      after: entry.after ?? null,
      weakened_required: !!entry.weakened_required,
      file_sha_before: entry.file_sha_before ?? null,
      file_sha_after: entry.file_sha_after ?? null
    };
  }
  const target = historyPath({ file, env, home });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.appendFileSync(target, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
  return rec;
}

// ---------------------------------------------------------------------------
// Display (vulcan settings show / get)
// ---------------------------------------------------------------------------

/** One layer as a display row: open layers read "open", never off/none. */
export function layerRow(id, merged) {
  const rec = merged.layers[id];
  const source = merged.sources[id];
  if (rec.not_chosen) {
    return { layer: id, title: LAYERS[id].title, open: true, choice: null, strictness: null, why: null, details: null, source };
  }
  const choice = LAYERS[id].keyless
    ? `source ${rec.source}${rec.refs && rec.refs.length ? ` (refs: ${rec.refs.join(', ')})` : ''}`
    : rec.choice;
  return {
    layer: id,
    title: LAYERS[id].title,
    open: false,
    choice,
    strictness: rec.strictness ?? null,
    why: rec.why ?? null,
    details: rec.details ?? null,
    source
  };
}

function formatRow(r) {
  const lines = [];
  if (r.open) {
    lines.push(`${r.layer}: open (not chosen yet)`);
  } else {
    lines.push(`${r.layer}: ${r.choice}, ${r.strictness}`);
    if (r.why) lines.push(`  why: ${r.why}`);
    if (r.details) {
      const d = Object.entries(r.details).map(([k, v]) => `${k} ${v}`).join(', ');
      if (d) lines.push(`  details: ${d}`);
    }
  }
  lines.push(`  source: ${r.source}`);
  return lines.join('\n');
}

/**
 * `vulcan settings show`. `lastChange` is the formatted last history line
 * (S-42); `override` / `deviations` come from `show --repo` (vs-06).
 */
export function formatSettingsShow(loaded, { lastChange, override, deviations = [] } = {}) {
  const head = [
    `settings: ${loaded.source}`,
    `base: ${loaded.base ?? 'none recorded (shown as ours; mutating runs refuse this file)'}`,
    `sha256: ${loaded.sha256}`
  ];
  if (override) head.push(`repo override: ${override.repo} ${override.ref}@${override.commit_sha.slice(0, 12)} (sha256 ${override.sha256})`);
  for (const d of deviations) {
    head.push(`deviation: ${d.layer} in ${d.repo} wants ${d.choice}, owner requires ${d.effective} (${d.accepted ? 'accepted' : 'not accepted'})`);
  }
  if (lastChange) head.push(lastChange);
  head.push('');
  const rows = LAYER_IDS.map((id) => formatRow(layerRow(id, loaded.merged)));
  return [...head, ...rows].join('\n');
}

export function formatSettingsGet(loaded, id) {
  return formatRow(layerRow(id, loaded.merged));
}
