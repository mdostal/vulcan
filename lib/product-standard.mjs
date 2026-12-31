// The product standard (vulcan#71, PANT-3799): every product has a full UI
// for everything it holds and does, runs on its own with its own local store,
// ends as an app ordinary people can download, and links to other products
// only through optional adapters. docs/product-standard.md is the written
// standard; this module reads a repo's declaration of it.
//
// The declaration lives in the repo's `.pHive/project-profile.yaml` (the file
// `setup-vision` scaffolds and `vulcan kickoff` fills in):
//
//   kind: product            # product | library | tool
//   product_standard:
//     ui: unknown            # what the UI covers and where it lives, or `no`
//     runs_alone: unknown    # its own local store, no Pantheon needed
//     download: unknown      # how people download it (desktop/mobile app)
//     links_optional: unknown # links to other products are optional adapters
//     connections: unknown   # finds the other apps, connects after a yes (docs/connections.md)
//     exempt_reason: ''      # required when kind is library or tool
//
// Each item reads as met (a description, or `true`), planned (a string that
// starts with `planned`, e.g. `"planned: PANT-123"`, quoted so it stays valid
// YAML), not-met (`no` / `false`) or undeclared (missing, empty or `unknown`).
import yaml from 'js-yaml';
import { run as defaultRun } from './exec.mjs';
import { READ_WHY, contentsApiPath } from './repo-read.mjs';

/** The five parts of the standard, in report order. */
export const PRODUCT_STANDARD_ITEMS = [
  { key: 'ui', label: 'UI', rule: 'a full UI for everything it holds and does' },
  { key: 'runs_alone', label: 'runs alone', rule: 'runs on its own, with its own local store' },
  { key: 'download', label: 'download', rule: 'ends as an app ordinary people can download' },
  {
    key: 'links_optional',
    label: 'links optional',
    rule: 'links to other products go through adapters and are optional'
  },
  {
    key: 'connections',
    label: 'connections',
    rule: 'finds the other apps on this computer and connects to them only after their owner says yes (vulcan docs/connections.md)'
  }
];

/** Kinds that may be exempt from the standard, with a written reason. */
export const EXEMPT_KINDS = ['library', 'tool'];

/** The profile path, repo-relative POSIX (provision.mjs's VISION_SCAFFOLD_RELPATH;
 * not imported from there, since provision.mjs imports this module). */
export const PROFILE_REL_PATH = '.pHive/project-profile.yaml';

/** The `product_standard` block a fresh scaffold carries: every item undeclared. */
export function productStandardScaffold() {
  return {
    ui: 'unknown',
    runs_alone: 'unknown',
    download: 'unknown',
    links_optional: 'unknown',
    connections: 'unknown',
    exempt_reason: ''
  };
}

/** One declared value -> { status, detail? }. */
export function itemState(value) {
  if (value === true) return { status: 'met' };
  if (value === false) return { status: 'not-met' };
  if (value === null || value === undefined) return { status: 'undeclared' };
  const s = String(value).trim();
  if (s === '' || /^unknown$/i.test(s)) return { status: 'undeclared' };
  if (/^(no|false|none)$/i.test(s)) return { status: 'not-met' };
  if (/^planned\b/i.test(s)) return { status: 'planned', detail: s };
  return { status: 'met', detail: s };
}

/**
 * Read the standard off a parsed project profile (null when there is none).
 * Returns { kind, exempt, reason?, items: [{ key, label, status, detail? }],
 * meets, problem? }. `meets` is true when every item is met, or the repo is a
 * library/tool exempt with a reason. A library/tool without a reason is not
 * exempt: `problem` says so and its items are read like a product's.
 */
export function readProductStandard(profile) {
  const p = profile && typeof profile === 'object' ? profile : {};
  const kind = typeof p.kind === 'string' && p.kind.trim() ? p.kind.trim() : 'product';
  const block =
    p.product_standard && typeof p.product_standard === 'object' ? p.product_standard : {};
  const reason = typeof block.exempt_reason === 'string' ? block.exempt_reason.trim() : '';
  const exemptKind = EXEMPT_KINDS.includes(kind);

  if (exemptKind && reason) {
    return {
      kind,
      exempt: true,
      reason,
      items: PRODUCT_STANDARD_ITEMS.map(({ key, label }) => ({ key, label, status: 'exempt' })),
      meets: true
    };
  }
  const items = PRODUCT_STANDARD_ITEMS.map(({ key, label }) => ({
    key,
    label,
    ...itemState(block[key])
  }));
  return {
    kind,
    exempt: false,
    items,
    meets: items.every((i) => i.status === 'met'),
    ...(exemptKind
      ? { problem: `kind ${kind} is exempt only with product_standard.exempt_reason` }
      : {})
  };
}

/** Parse profile text; null on empty or unparsable text. */
export function parseProfile(text) {
  if (!text) return null;
  try {
    const doc = yaml.load(text);
    return doc && typeof doc === 'object' ? doc : null;
  } catch {
    return null;
  }
}

/**
 * The standard as `vulcan maintain` reports it, read from the profile on
 * `ref` through the contents API. Adds `profile`: 'present' | 'missing' |
 * 'unparsable' | 'probe failed' (with `detail`). Never throws.
 *
 * `reader` (optional) is a snapshot from openSnapshot() (lib/repo-read.mjs):
 * the profile is then read at its pinned sha and parsed with JSON_SCHEMA,
 * anchors refused; an unknown read is 'probe failed' with the reader's why.
 */
export function probeProductStandard(run = defaultRun, { slug, ref = 'dev', reader = null }) {
  if (reader) return probeWithReader(reader);
  const target = contentsApiPath(slug, PROFILE_REL_PATH, ref);
  if (target === null) {
    return {
      profile: 'probe failed',
      detail: 'invalid ref',
      ...readProductStandard(null),
      meets: false
    };
  }
  const r = run('gh', ['api', target, '--jq', '.content']);
  if (r.code !== 0) {
    const err = (r.stderr || r.stdout || '').trim().slice(0, 300);
    if (/\b404\b|not found/i.test(err)) return { profile: 'missing', ...readProductStandard(null) };
    return { profile: 'probe failed', detail: err, ...readProductStandard(null), meets: false };
  }
  const text = Buffer.from((r.stdout || '').replace(/\s+/g, ''), 'base64').toString('utf8');
  const doc = parseProfile(text);
  if (!doc) return { profile: 'unparsable', ...readProductStandard(null) };
  return { profile: 'present', ...readProductStandard(doc) };
}

function probeWithReader(reader) {
  const r = reader.readYaml(PROFILE_REL_PATH);
  if (r.state === 'missing') return { profile: 'missing', ...readProductStandard(null) };
  if (r.state === 'ok') {
    const doc = r.doc && typeof r.doc === 'object' ? r.doc : null;
    if (!doc) return { profile: 'unparsable', ...readProductStandard(null) };
    return { profile: 'present', ...readProductStandard(doc) };
  }
  if (r.why === READ_WHY.yamlParse || r.why === READ_WHY.yamlAnchors) {
    return { profile: 'unparsable', detail: r.why, ...readProductStandard(null) };
  }
  return { profile: 'probe failed', detail: r.why, ...readProductStandard(null), meets: false };
}

/** True when a new product still needs a UI planning ticket: not exempt and
 * the UI is neither met nor already planned. */
export function needsUiPlan(standard) {
  if (!standard || standard.exempt) return false;
  const ui = standard.items.find((i) => i.key === 'ui');
  return !ui || (ui.status !== 'met' && ui.status !== 'planned');
}

/** The planning ticket a new product without a UI gets instead of code. */
export function uiPlanTicket(slug) {
  const rules = PRODUCT_STANDARD_ITEMS.map((i) => `- **${i.label}:** ${i.rule}.`).join('\n');
  return {
    title: `[plan] ${slug}: plan the full UI before any code is generated`,
    description:
      `${slug} is a new product and its \`${PROFILE_REL_PATH}\` does not declare a UI yet.\n\n` +
      'Per the product standard (vulcan `docs/product-standard.md`), a product without a UI ' +
      'gets a planning ticket, not generated code. Do not write product code on this ticket.\n\n' +
      '## The standard\n' +
      `${rules}\n\n` +
      '## Done when\n' +
      '- [ ] Every entity the product holds and every action it does is listed, with the screen that shows or does it.\n' +
      '- [ ] The local store it runs on without Pantheon is chosen.\n' +
      '- [ ] The download target (desktop and/or mobile app) is chosen.\n' +
      '- [ ] Links to other products are listed as optional adapters.\n' +
      '- [ ] The Connections screen in settings is planned (vulcan `docs/connections.md`).\n' +
      `- [ ] \`${PROFILE_REL_PATH}\` sets \`product_standard\` (\`ui: "planned: <this ticket>"\`, quoted, until it is built), ` +
      'or sets `kind: library` / `kind: tool` with an `exempt_reason`.\n' +
      '- [ ] Build tickets for the UI are filed from the plan.\n'
  };
}

/** One line for the non-JSON maintain report. */
export function formatProductStandard(ps) {
  if (!ps) return '';
  if (ps.exempt) return `product standard: exempt (${ps.kind}: ${ps.reason})`;
  const word = { met: 'yes', 'not-met': 'no', planned: 'planned', undeclared: 'undeclared' };
  const parts = ps.items.map(
    (i) => `${i.label} ${word[i.status] ?? i.status}${i.detail ? ` (${i.detail})` : ''}`
  );
  const notes = [];
  if (ps.profile && ps.profile !== 'present') {
    notes.push(`${PROFILE_REL_PATH} ${ps.profile}${ps.detail ? `: ${ps.detail}` : ''}`);
  }
  if (ps.problem) notes.push(ps.problem);
  return `product standard (${ps.kind}): ${parts.join('; ')}${notes.length ? ` [${notes.join('; ')}]` : ''}`;
}
