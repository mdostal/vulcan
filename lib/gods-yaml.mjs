// Pure read/check/patch helpers for pantheon-v2's `pantheon.gods.yaml` —
// the god registry `register-gods-yaml` (lib/provision.mjs) patches via a
// real cross-repo PR. No side effects live here; all git/gh mechanics are in
// provision.mjs's registerGodsYaml(), which calls these as pure steps
// (read -> check -> build entry -> append as text) around its own git
// plumbing.
//
// The real file (mdostal/pantheon-v2, `pantheon.gods.yaml` on `dev`) is a
// heavily commented top-level mapping: a header documenting every field,
// `version:`/`updated:`, a `host:` mapping, the `gods:` list, and then MORE
// top-level keys after it (`runners:`, with its own comment block). Entries
// carry inline provenance comments. So:
//
//   - This module NEVER re-serializes the document (PANT-1310: the old
//     yaml.dump round-trip stripped every comment). appendGodEntryText()
//     splices the new entry's lines into the original text at the end of the
//     `gods:` block and leaves every other byte alone.
//   - The entry follows the registry schema documented in that file's
//     header (name, repo, local, role, phase, shape, working_branch,
//     multica_agent, multica_project), so god-project-reconciler can act on
//     it. The old `{ name, url }` shape had no `repo`/`phase`, so the
//     reconciler skipped it.
import yaml from 'js-yaml';

/** Lifecycle values the registry header documents for `phase`. */
export const GOD_PHASES = ['concept', 'spec', 'building', 'engine-proven', 'built', 'live'];
/** Values the registry header documents for `shape`. */
export const GOD_SHAPES = ['service', 'runner', 'host'];
export const DEFAULT_GOD_PHASE = 'building';
export const DEFAULT_GOD_SHAPE = 'service';
export const ROLE_PLACEHOLDER =
  'TODO: one-line responsibility (registered by Vulcan; fill in before merge)';

/**
 * Parse `pantheon.gods.yaml`-shaped text into its parsed structure.
 * Empty/missing text parses to `{ gods: [] }` rather than throwing. Accepts
 * either the canonical `{ gods: [...] }` shape or a bare top-level list.
 */
export function readGodsYaml(yamlText) {
  const hasText = typeof yamlText === 'string' && yamlText.trim() !== '';
  const parsed = hasText ? yaml.load(yamlText) : undefined;
  if (Array.isArray(parsed)) return { gods: parsed };
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.gods)) return parsed;
  return { gods: [] };
}

/**
 * True if the registry already has this god: an entry whose `name` equals
 * `repoName`, or (when `slug` is given) whose `repo` equals the `owner/name`
 * slug — a god registered under a different canonical name still counts.
 */
export function hasGodEntry(parsed, repoName, slug) {
  const list = parsed && Array.isArray(parsed.gods) ? parsed.gods : [];
  return list.some((entry) => entry && (entry.name === repoName || (slug && entry.repo === slug)));
}

/**
 * Build a registry entry in the schema pantheon.gods.yaml documents, with
 * keys in the file's own order. `multica_agent`/`multica_project` start null
 * (god-project-reconciler fills the project in once phase is `building` and
 * `repo` is real); `role` is a placeholder the PR reviewer replaces.
 */
export function buildGodEntry({ slug, repo, phase, shape, role, workingBranch } = {}) {
  if (!slug || !repo) throw new Error('buildGodEntry: slug (owner/name) and repo are required');
  const p = phase || DEFAULT_GOD_PHASE;
  const s = shape || DEFAULT_GOD_SHAPE;
  if (!GOD_PHASES.includes(p)) {
    throw new Error(`invalid god phase "${p}" (expected one of: ${GOD_PHASES.join(', ')})`);
  }
  if (!GOD_SHAPES.includes(s)) {
    throw new Error(`invalid god shape "${s}" (expected one of: ${GOD_SHAPES.join(', ')})`);
  }
  return {
    name: repo,
    repo: slug,
    local: repo,
    role: role || ROLE_PLACEHOLDER,
    phase: p,
    shape: s,
    working_branch: workingBranch || 'dev',
    multica_agent: null,
    multica_project: null
  };
}

const PLAIN_SCALAR = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const YAML_KEYWORDS = /^(true|false|yes|no|on|off|null|~|y|n)$/i;

/** One YAML scalar: plain when that is unambiguous, else double-quoted
 * (JSON string syntax is valid YAML double-quoted syntax). */
function scalar(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const s = String(value);
  if (PLAIN_SCALAR.test(s) && !YAML_KEYWORDS.test(s) && !/^[0-9.+-]+$/.test(s)) return s;
  return JSON.stringify(s);
}

/** Render `entry` as block-sequence item lines at the given indent. */
function entryLines(entry, indent) {
  const pad = ' '.repeat(indent);
  return Object.entries(entry).map(
    ([key, value], i) => `${pad}${i === 0 ? '- ' : '  '}${key}: ${scalar(value)}`
  );
}

const isBlank = (line) => line.trim() === '';
const isTopLevelComment = (line) => line.startsWith('#');
const isTopLevelKey = (line) => /^[^\s#-][^:]*:(\s|$)/.test(line);

/**
 * Append `entry` to the `gods:` list by splicing text into `yamlText`.
 * Every byte outside the inserted lines is preserved: comments, key order,
 * quoting, flow sequences, the `runners:` block that follows `gods:`.
 *
 * The insertion point is the end of the `gods:` block: just before the next
 * top-level key, backed up over the blank lines and column-0 comments that
 * lead into that key (they document the next key, not the last god). The
 * item indent is copied from the first existing `- ` item (default 2).
 *
 * Shapes handled: missing/empty text, no `gods:` key (appended at the end),
 * `gods:` with an empty block, `gods: []`, and a bare top-level list. Any
 * other flow form (`gods: [{...}]`) throws rather than guessing. The result
 * is re-parsed and must equal the original document plus exactly the new
 * entry, or this throws instead of returning a corrupted file.
 */
export function appendGodEntryText(yamlText, entry) {
  const original = typeof yamlText === 'string' ? yamlText : '';
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const lines = original.length ? original.split(/\r?\n/) : [];
  // split() leaves a trailing '' for a final newline; keep it out of the scan.
  const hadFinalNewline = lines.length > 0 && lines[lines.length - 1] === '';
  if (hadFinalNewline) lines.pop();

  const before = original.trim() === '' ? undefined : yaml.load(original);
  const bareList = Array.isArray(before);

  let out;
  if (bareList) {
    out = [...lines, ...entryLines(entry, 0)];
  } else {
    const godsIdx = lines.findIndex((l) => /^gods:(\s|$)/.test(l));
    if (godsIdx === -1) {
      const prefix = lines.length && !isBlank(lines[lines.length - 1]) ? [...lines, ''] : lines;
      out = [...prefix, 'gods:', ...entryLines(entry, 2)];
    } else {
      const rest = lines[godsIdx]
        .slice('gods:'.length)
        .replace(/\s+#.*$/, '')
        .trim();
      if (rest !== '' && rest !== '[]') {
        throw new Error(
          `pantheon.gods.yaml: unsupported inline 'gods:' value "${rest}" — ` +
            'expected a block list; add the entry by hand'
        );
      }
      // End of the gods block: the next top-level key after `gods:`.
      let end = lines.length;
      for (let i = godsIdx + 1; i < lines.length; i++) {
        if (isTopLevelKey(lines[i])) {
          end = i;
          break;
        }
      }
      // Back up over the blank lines / column-0 comments that introduce the
      // next key (or trail the file).
      let insertAt = end;
      while (
        insertAt > godsIdx + 1 &&
        (isBlank(lines[insertAt - 1]) || isTopLevelComment(lines[insertAt - 1]))
      ) {
        insertAt--;
      }
      const block = lines.slice(godsIdx + 1, insertAt);
      const firstItem = block.find((l) => /^\s*- /.test(l));
      const indent = firstItem ? firstItem.match(/^(\s*)/)[1].length : 2;
      // Keep the file's convention of a blank line between entries when the
      // existing entries use one.
      const spaced = block.some((l, i) => isBlank(l) && /^\s*- /.test(block[i + 1] || ''));
      const head = lines.slice(0, insertAt);
      if (rest === '[]') head[godsIdx] = lines[godsIdx].replace(/^gods:\s*\[\]/, 'gods:');
      out = [
        ...head,
        ...(spaced && firstItem ? [''] : []),
        ...entryLines(entry, indent),
        ...lines.slice(insertAt)
      ];
    }
  }

  const next = out.join(eol) + (hadFinalNewline || !original.length ? eol : '');

  // Safety net: the patched text must parse to the original document with
  // exactly one entry appended to `gods`. Anything else is a bug here, and
  // shipping it would corrupt the registry, so fail loudly instead.
  const expected = bareList
    ? [...before, entry]
    : {
        ...(before && typeof before === 'object' ? before : {}),
        gods: [...(before && Array.isArray(before.gods) ? before.gods : []), entry]
      };
  const actual = yaml.load(next);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      'pantheon.gods.yaml: appending the entry as text did not produce the expected document; ' +
        'refusing to write it (add the entry by hand)'
    );
  }
  return next;
}
