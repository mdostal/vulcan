// The rule file, CLAUDE.md pointer and PR text, rendered from the merged
// settings over templates/sentence-map.yaml (vulcan-settings vs-04, design §5
// Stage 3, grill H4). Under the "ours" set the output is byte-equal to the
// static rule file it replaces; a layer the owner leaves open, sets off or
// chooses differently drops or swaps the sentences it owns, with no code
// change. The merged layers' `reason` (repo override text) is never read (S-6).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { LAYERS, LAYER_IDS } from './settings.mjs';
import { settingsOf } from './layer-records.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const SENTENCE_MAP_PATH = path.join(THIS_DIR, '..', 'templates', 'sentence-map.yaml');

let mapCache = null;

/** The parsed sentence map (validated once). */
export function loadSentenceMap(file = SENTENCE_MAP_PATH) {
  if (file === SENTENCE_MAP_PATH && mapCache) return mapCache;
  const map = yaml.load(fs.readFileSync(file, 'utf8'), { schema: yaml.CORE_SCHEMA });
  const errors = validateSentenceMap(map);
  if (errors.length) throw new Error(`${path.basename(file)}: ${errors.join('; ')}`);
  if (file === SENTENCE_MAP_PATH) mapCache = map;
  return map;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Parse one owner condition: `layer`, `layer:choice` or `layer.detail=value`.
 * Returns {layer, choice?, detail?, value?} or null when malformed.
 */
export function parseOwner(owner) {
  if (typeof owner !== 'string') return null;
  let m = /^([a-z_]+)$/.exec(owner);
  if (m) return { layer: m[1] };
  m = /^([a-z_]+):([a-z0-9.-]+)$/.exec(owner);
  if (m) return { layer: m[1], choice: m[2] };
  m = /^([a-z_]+)\.([a-z_]+)=(.+)$/.exec(owner);
  if (m) return { layer: m[1], detail: m[2], value: m[3] };
  return null;
}

function ownerError(owner) {
  const o = parseOwner(owner);
  if (!o) return `bad owner "${owner}"`;
  const spec = LAYERS[o.layer];
  if (!spec) return `owner "${owner}" names no layer`;
  if (o.choice !== undefined) {
    const allowed = spec.keyless ? spec.sources : spec.choices;
    if (!allowed.includes(o.choice)) return `owner "${owner}" names no choice of ${o.layer}`;
  }
  if (o.detail !== undefined && !(spec.details && o.detail in spec.details)) {
    return `owner "${owner}" names no detail of ${o.layer}`;
  }
  return null;
}

/** Every leaf in a node, in order. */
export function leavesOf(node, out = []) {
  if (Array.isArray(node)) {
    for (const n of node) leavesOf(n, out);
  } else if (isObj(node)) {
    if ('parts' in node) leavesOf(node.parts, out);
    else if ('list' in node) leavesOf(node.list, out);
    else out.push(node);
  }
  return out;
}

/** Every node of the map with a label, for validation and tests. */
export function mapNodes(map) {
  const nodes = [];
  (map.rules || []).forEach((s, i) => {
    nodes.push([`rules[${i}].heading`, s.heading]);
    (s.blocks || []).forEach((b, j) => {
      (b || []).forEach((line, k) => nodes.push([`rules[${i}].blocks[${j}][${k}]`, line]));
    });
  });
  for (const [k, v] of Object.entries(map.paths || {})) nodes.push([`paths.${k}`, v]);
  if (map.pointer) nodes.push(['pointer', map.pointer]);
  for (const [k, v] of Object.entries(map.pr || {})) {
    if (Array.isArray(v)) v.forEach((n, i) => nodes.push([`pr.${k}[${i}]`, n]));
    else nodes.push([`pr.${k}`, v]);
  }
  return nodes;
}

/**
 * Check the map's shape: every leaf has a string `text`, a string `plain`
 * (possibly empty) and at least one owner naming a real layer, choice or
 * detail. Returns a list of error strings.
 */
export function validateSentenceMap(map) {
  const errors = [];
  if (!isObj(map) || map.schema !== 1) return ['schema must be 1'];
  if (!Array.isArray(map.rules) || map.rules.length === 0)
    errors.push('rules must be a non-empty list');
  for (const key of ['rule_path', 'branch']) {
    if (!map.paths || !map.paths[key]) errors.push(`paths.${key} is missing`);
  }
  if (!map.pointer) errors.push('pointer is missing');
  for (const key of [
    'name',
    'title',
    'title_local_verify',
    'title_kickoff',
    'commit_update_suffix',
    'body_intro',
    'body_lines',
    'body_hive_config',
    'verify_line'
  ]) {
    if (!map.pr || !(key in map.pr)) errors.push(`pr.${key} is missing`);
  }
  const check = (label, node) => {
    if (Array.isArray(node) || !isObj(node)) {
      errors.push(`${label}: a node is a leaf, {parts} or {list}`);
      return;
    }
    if ('parts' in node || 'list' in node) {
      const kids = node.parts ?? node.list;
      if (!Array.isArray(kids) || kids.length === 0)
        errors.push(`${label}: parts/list must be a non-empty list`);
      else kids.forEach((k, i) => check(`${label}.${'parts' in node ? 'parts' : 'list'}[${i}]`, k));
      // Optional guard: the whole node renders nothing unless these hold.
      if ('owners' in node) {
        if (!Array.isArray(node.owners) || node.owners.length === 0)
          errors.push(`${label}: a guard's owners must name at least one layer`);
        else
          for (const o of node.owners) {
            const e = ownerError(o);
            if (e) errors.push(`${label}: ${e}`);
          }
      }
      return;
    }
    if (typeof node.text !== 'string') errors.push(`${label}: text must be a string`);
    if (typeof node.plain !== 'string')
      errors.push(`${label}: plain must be a string (possibly empty)`);
    if (!Array.isArray(node.owners) || node.owners.length === 0) {
      errors.push(`${label}: owners must name at least one layer`);
    } else {
      for (const o of node.owners) {
        const e = ownerError(o);
        if (e) errors.push(`${label}: ${e}`);
      }
    }
  };
  if (Array.isArray(map.rules)) {
    map.rules.forEach((s, i) => {
      if (!isObj(s) || !s.heading || !Array.isArray(s.blocks))
        errors.push(`rules[${i}] needs a heading and blocks`);
      else
        s.blocks.forEach(
          (b, j) =>
            Array.isArray(b) || errors.push(`rules[${i}].blocks[${j}] must be a list of lines`)
        );
    });
  }
  for (const [label, node] of mapNodes(map)) if (node !== undefined) check(label, node);
  return errors;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/**
 * The merged layers from whatever the caller holds: loadSettings() output,
 * mergeSettings() output, or nothing (shipped "ours").
 */
export function settingsLayers(settings) {
  if (settings && isObj(settings.merged) && isObj(settings.merged.layers))
    return settings.merged.layers;
  if (settings && isObj(settings.layers)) return settings.layers;
  return settingsOf().merged.layers;
}

/**
 * Does one owner condition hold? A layer that is open (not_chosen) or off
 * holds nothing (design §6.1). Only choice, source, strictness and details
 * are read; never `reason` or `why`.
 */
export function ownerHolds(owner, layers) {
  const o = parseOwner(owner);
  if (!o || !LAYER_IDS.includes(o.layer)) return false;
  const rec = layers[o.layer];
  if (!rec || rec.not_chosen || rec.strictness === 'off') return false;
  const picked = LAYERS[o.layer].keyless ? rec.source : rec.choice;
  if (picked === undefined || picked === null) return false;
  if (o.choice !== undefined) return picked === o.choice;
  if (o.detail !== undefined) {
    const v = rec.details ? rec.details[o.detail] : undefined;
    return v !== undefined && String(v) === o.value;
  }
  return true;
}

function joinList(items, { sep = ', ', two, last, prefix = '', suffix = '' }) {
  if (items.length === 0) return '';
  let body;
  if (items.length === 1) body = items[0];
  else if (items.length === 2) body = `${items[0]}${two ?? sep}${items[1]}`;
  else body = `${items.slice(0, -1).join(sep)}${last ?? sep}${items[items.length - 1]}`;
  return `${prefix}${body}${suffix}`;
}

/**
 * Render one node against the merged layers. A parts/list node's optional
 * `owners` guard drops the whole node, plain fragments included.
 */
export function renderNode(node, layers) {
  if (('parts' in node || 'list' in node) && node.owners) {
    if (!node.owners.every((o) => ownerHolds(o, layers))) return '';
  }
  if ('parts' in node) return node.parts.map((p) => renderNode(p, layers)).join('');
  if ('list' in node) {
    return joinList(
      node.list.map((p) => renderNode(p, layers)).filter((s) => s !== ''),
      node
    );
  }
  return node.owners.every((o) => ownerHolds(o, layers)) ? node.text : node.plain;
}

/** Where the rule file lives and the branch its PR comes from (B11). */
export function rulePaths(settings) {
  const layers = settingsLayers(settings);
  const map = loadSentenceMap();
  return {
    rulePath: renderNode(map.paths.rule_path, layers),
    branch: renderNode(map.paths.branch, layers)
  };
}

/** The rule file's full text for these settings. */
export function renderRules(settings) {
  const layers = settingsLayers(settings);
  const map = loadSentenceMap();
  const { rulePath } = rulePaths(settings);
  const sections = [];
  let n = 0;
  for (const section of map.rules) {
    let heading = renderNode(section.heading, layers);
    if (heading === '') continue;
    const blocks = section.blocks
      .map((lines) =>
        lines
          .map((l) => renderNode(l, layers))
          .filter((s) => s !== '')
          .join('\n')
      )
      .filter((b) => b !== '');
    if (blocks.length === 0) continue;
    if (heading.includes('{n}')) heading = heading.replaceAll('{n}', String(++n));
    sections.push([heading, ...blocks].join('\n\n'));
  }
  return `${sections.join('\n\n').replaceAll('{rule_path}', rulePath)}\n`;
}

/** The section appended to an existing CLAUDE.md. */
export function claudeMdPointer(settings) {
  const layers = settingsLayers(settings);
  const { rulePath } = rulePaths(settings);
  return renderNode(loadSentenceMap().pointer, layers).replaceAll('{rule_path}', rulePath);
}

/**
 * The commit message / PR title for a ways-of-working run, and the fixed
 * PR body text. `files` fills the body intro.
 */
export function prText(settings, { kickoff = false, localVerify = false, files = [] } = {}) {
  const layers = settingsLayers(settings);
  const pr = loadSentenceMap().pr;
  const r = (node) => renderNode(node, layers);
  const title = r(kickoff ? pr.title_kickoff : localVerify ? pr.title_local_verify : pr.title);
  const lines = pr.body_lines.map(r).filter((s) => s !== '');
  if (!kickoff) {
    const hive = r(pr.body_hive_config);
    if (hive) lines.push(hive);
  }
  return {
    name: r(pr.name),
    title,
    updateCommit: `${title}${r(pr.commit_update_suffix)}`,
    bodyIntro: r(pr.body_intro).replaceAll('{files}', files.join(', ')),
    bodyLines: lines,
    verifyLine: r(pr.verify_line)
  };
}
