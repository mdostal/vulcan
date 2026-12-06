// Vulcan's own per-item status bookkeeping, layered on top of the flat
// name/url/branch/work_in meta-manifest entries that metaEntryYaml/metaHasRepo
// (lib/provision.mjs) already append into Dostal-Pantheon-Hive-v1/repos.yaml.
//
// Deliberately plain text manipulation, NOT a full js-yaml parse-mutate-dump
// round trip: a full re-dump would reformat/reorder the whole file (every
// other repo's entry, comments, key order) on every single-item status
// write — exactly the blast radius this story's "rollback-safety"
// cross-cutting concern rules out ("a failed status-map write does not
// corrupt already-recorded entries... never full-file rewrite"). Instead:
//   - reads walk the raw text for this repo's block and its `items:` sub-map
//   - writes either edit that block's `items:` lines in place (existing
//     entry) or append a brand-new entry (repo not yet present) — the same
//     atomic-append shape metaEntryYaml already uses for record-meta.
//
// A useful side effect of never invoking a YAML parser: this module can
// never throw on garbage input. Every read degrades to `null`/`'missing'`
// on its own, with no try/catch required by callers.
//
// Valid item statuses: 'done' | 'missing' | 'pending-decision'. Anything not
// present in an entry's items map is implicitly 'missing' — see itemStatus().

/** Reduce any slug/URL form to a bare repo short-name for block matching.
 * Deliberately NOT provision.mjs's parseSlug()/normalizeSlug() — importing
 * those here would create a provision.mjs <-> meta-manifest.mjs import
 * cycle. This only needs to find the repo's own list-item block by name, so
 * a lightweight local reduction is enough (no owner/repo validation). */
function repoNameFromSlug(slug = '') {
  const parts = bareSlug(slug).split('/');
  return parts[parts.length - 1] || bareSlug(slug);
}

/** Strip the git/https GitHub wrapping off a slug: `owner/repo`, or a bare
 * repo name when that is all the caller gave. */
function bareSlug(slug = '') {
  let s = String(slug).trim();
  s = s.replace(/^git@github\.com:/, '').replace(/^https?:\/\/github\.com\//, '');
  return s.replace(/\/+$/, '').replace(/\.git$/, '').replace(/\/+$/, '');
}

/** The ssh url for a slug, or `null` when the slug carries no owner. A url
 * without its owner (`git@github.com:fama.git`) is not a repo address, so it
 * is never written (PANT-1315). */
function sshUrlFromSlug(slug = '') {
  const m = bareSlug(slug).match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  return m ? `git@github.com:${m[1]}/${m[2]}.git` : null;
}

/** Every manifest this module returns ends with exactly one newline. */
function withFinalNewline(text) {
  return text.replace(/\n*$/, '') + '\n';
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripInlineComment(s) {
  return s.replace(/\s+#.*$/, '').trim();
}

function coerceValue(raw) {
  const v = stripInlineComment(raw).replace(/^["']|["']$/g, '');
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

const FIELD_RE = /^([A-Za-z0-9_-]+):\s*(.*)$/;

/** Locate this repo's `- name: <repo>` list-item block in the raw manifest
 * text. Returns { start, end, dashIndent, fieldIndent, lines } (line indices
 * into text.split('\n')), or `null` if the repo isn't listed at all. A
 * commented-out line (`  # - name: x`) never matches — the regex requires
 * the first non-space character to be the list dash itself. */
function findEntryBlock(text, repo) {
  const lines = text.split('\n');
  const startRe = new RegExp(`^(\\s*)-\\s*name:\\s*${escapeRegExp(repo)}\\s*$`);
  let start = -1;
  let dashIndent = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(startRe);
    if (m) {
      start = i;
      dashIndent = m[1].length;
      break;
    }
  }
  if (start === -1) return null;

  // fields (url/branch/work_in/items) are indented 2 past the dash+space
  // that opens the list item, e.g. "  - name: x" (dashIndent=2) -> "    url:"
  // sits at column 4. The block ends at the first line, after the start,
  // whose indentation dedents back to <= dashIndent (either a new list item
  // at the same level, or a dedent out of the `repos:` list entirely).
  const fieldIndent = dashIndent + 2;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const leading = line.match(/^(\s*)/)[1].length;
    if (leading <= dashIndent) {
      end = i;
      break;
    }
  }
  // Blank lines after the entry's last field (the separator before the next
  // entry, or the file's final newline) are not part of the block: anything
  // inserted at `end` goes directly under the entry's own lines.
  while (end > start + 1 && lines[end - 1].trim() === '') end--;
  return { start, end, dashIndent, fieldIndent, lines };
}

/** Parse a located block into a structured entry: { name, url, branch,
 * work_in, items: {...}, ... }. Never throws — any line that doesn't parse
 * as a simple `key: value` pair (at the expected indent) is just skipped,
 * so a malformed field or items sub-block degrades to "missing from the
 * entry" rather than blowing up the whole read. */
function parseEntryFromBlock({ start, end, fieldIndent, lines }) {
  const entry = { items: {} };
  const nameMatch = lines[start].match(/^\s*-\s*name:\s*(.+)$/);
  if (nameMatch) entry.name = stripInlineComment(nameMatch[1]);

  let i = start + 1;
  while (i < end) {
    const line = lines[i];
    if (line.trim() === '') {
      i++;
      continue;
    }
    const leading = line.match(/^(\s*)/)[1].length;
    if (leading !== fieldIndent) {
      // Not a top-level field of this entry (e.g. deeper-nested content we
      // don't otherwise understand) — skip rather than misparse.
      i++;
      continue;
    }
    const m = line.trim().match(FIELD_RE);
    if (!m) {
      i++;
      continue;
    }
    const [, key, rawValue] = m;
    if (key === 'items') {
      const itemIndent = fieldIndent + 2;
      let j = i + 1;
      while (j < end) {
        const iline = lines[j];
        if (iline.trim() === '') {
          j++;
          continue;
        }
        const iLeading = iline.match(/^(\s*)/)[1].length;
        if (iLeading < itemIndent) break;
        if (iLeading === itemIndent) {
          const im = iline.trim().match(FIELD_RE);
          if (im) entry.items[im[1]] = coerceValue(im[2]);
        }
        j++;
      }
      i = j;
      continue;
    }
    entry[key] = coerceValue(rawValue);
    i++;
  }
  return entry;
}

/**
 * Parse the flat meta-manifest text and return this repo's entry, or `null`
 * if the repo isn't listed at all. Degrades safely on any garbage input
 * (empty string, non-string, malformed/garbled text, a commented-out block
 * that merely looks like an entry) — this function never throws.
 */
export function readMetaEntry(manifestText, slug) {
  if (!manifestText || typeof manifestText !== 'string') return null;
  const repo = repoNameFromSlug(slug);
  let block;
  try {
    block = findEntryBlock(manifestText, repo);
  } catch {
    return null;
  }
  if (!block) return null;
  try {
    return parseEntryFromBlock(block);
  } catch {
    // An otherwise-located block that fails to parse still degrades to
    // "not found" rather than surfacing a half-parsed/corrupt entry.
    return null;
  }
}

/** Pure helper: the status of one checklist item on an entry. Never throws —
 * a null/undefined entry, or one with no items map at all, simply means
 * every item is 'missing'. */
export function itemStatus(entry, itemId) {
  return entry?.items?.[itemId] || 'missing';
}

/** Render `{ itemId: status }` pairs as `items:` sub-map lines at the given
 * indent (in spaces), preserving the map's own key order. */
function renderItemsLines(items, indentSpaces) {
  const pad = ' '.repeat(indentSpaces);
  return Object.entries(items).map(([k, v]) => `${pad}${k}: ${v}`);
}

/**
 * Merge `updates.items` into this repo's entry in `manifestText`, returning
 * the NEW full manifest text.
 *
 * - Existing repo entry: its `items:` sub-block (if any) is edited in place
 *   — existing keys keep their value updated, brand-new keys are appended —
 *   the rest of the file (every other repo's entry, comments, formatting) is
 *   untouched text. If the entry has no `items:` sub-block yet, one is
 *   inserted at the end of the entry's own field list.
 * - No existing entry for this repo (including when `manifestText` is
 *   empty, unreadable-as-YAML, or otherwise doesn't contain the repo): a
 *   brand-new entry is appended, atomic-append style — the same shape
 *   metaEntryYaml() produces — with its `items:` sub-block set from
 *   `updates.items`. This never throws; a missing/garbled `manifestText`
 *   just becomes the seed for a fresh `repos:` root.
 */
export function writeMetaEntry(manifestText, slug, updates = {}) {
  const repo = repoNameFromSlug(slug);
  const newItems = updates.items || {};
  const base = typeof manifestText === 'string' ? manifestText : '';

  let block = null;
  try {
    block = findEntryBlock(base, repo);
  } catch {
    block = null;
  }

  if (!block) {
    // Brand-new entry: atomic append (never rewrites existing content),
    // mirroring metaEntryYaml's own shape, plus an items: sub-block when
    // there's anything to record.
    let text = base;
    if (text.trim() === '') text = 'repos:\n';
    else if (!/\n$/.test(text)) text += '\n';

    const branch = updates.branch || 'main';
    const description = updates.description || '';
    // The url keeps its owner; with no owner in the slug and no explicit
    // url, the line is left out rather than written wrong (PANT-1315).
    const url = updates.url || sshUrlFromSlug(slug);
    const lines = [
      `  - name: ${repo}`,
      ...(url ? [`    url: ${url}`] : []),
      `    branch: ${branch}`,
      `    work_in: true${description ? `   # ${description}` : ''}`
    ];
    if (Object.keys(newItems).length > 0) {
      lines.push('    items:');
      lines.push(...renderItemsLines(newItems, 6));
    }
    return text + lines.join('\n') + '\n';
  }

  // Existing entry: parse it, merge items, then rewrite only its own lines.
  const { start, end, fieldIndent, lines } = block;
  const entry = parseEntryFromBlock(block);
  const mergedItems = { ...entry.items, ...newItems };

  // Find the existing `items:` sub-block (if any) within [start+1, end).
  let itemsLineIdx = -1;
  let itemsBlockEnd = end;
  const itemIndent = fieldIndent + 2;
  for (let i = start + 1; i < end; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const leading = line.match(/^(\s*)/)[1].length;
    if (leading === fieldIndent && /^items:\s*$/.test(line.trim())) {
      itemsLineIdx = i;
      let j = i + 1;
      while (j < end) {
        const l2 = lines[j];
        if (l2.trim() === '') {
          j++;
          continue;
        }
        const l2Leading = l2.match(/^(\s*)/)[1].length;
        if (l2Leading < itemIndent) break;
        j++;
      }
      itemsBlockEnd = j;
      break;
    }
  }

  const newItemsLines =
    Object.keys(mergedItems).length > 0
      ? [`${' '.repeat(fieldIndent)}items:`, ...renderItemsLines(mergedItems, itemIndent)]
      : [];

  const newLines =
    itemsLineIdx === -1
      ? [...lines.slice(0, end), ...newItemsLines, ...lines.slice(end)]
      : [...lines.slice(0, itemsLineIdx), ...newItemsLines, ...lines.slice(itemsBlockEnd)];

  return withFinalNewline(newLines.join('\n'));
}
