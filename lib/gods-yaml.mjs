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
//   - `gate_steps` (PANT-2260) is the repo's Pantheon merge gate: the
//     { step, command } list the build lane runs and reports in the PR
//     body. pantheon-v2 copies it into the tenant registry when the
//     registry has none. GitHub Actions is not used, so this is the gate.
import yaml from 'js-yaml';

/** Lifecycle values the registry header documents for `phase`. */
export const GOD_PHASES = ['concept', 'spec', 'building', 'engine-proven', 'built', 'live'];
/** Values the registry header documents for `shape`. */
export const GOD_SHAPES = ['service', 'runner', 'host'];
export const DEFAULT_GOD_PHASE = 'building';
export const DEFAULT_GOD_SHAPE = 'service';
export const ROLE_PLACEHOLDER =
  'TODO: one-line responsibility (registered by Vulcan; fill in before merge)';

/** The gate a repo gets when it declares none: its own `scripts/verify`, run
 * as step `verify` (cardea's convention; scripts/gate-summary wraps it). */
export const DEFAULT_GATE_STEP = Object.freeze({ step: 'verify', command: 'scripts/verify' });
export const DEFAULT_GATE_SCRIPT = 'scripts/verify';

/**
 * True when `steps` is a non-empty list the tenant registry accepts: each
 * `{ step, command }` a non-empty string, `step` without `|` or a newline
 * (it is a table cell in the PR body's gate block).
 */
export function validGateSteps(steps) {
  return (
    Array.isArray(steps) &&
    steps.length > 0 &&
    steps.every(
      (s) =>
        s &&
        typeof s === 'object' &&
        typeof s.step === 'string' &&
        /^[^|\n]+$/.test(s.step.trim()) &&
        typeof s.command === 'string' &&
        s.command.trim() !== ''
    )
  );
}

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
  return godEntryIndex(parsed, repoName, slug) !== -1;
}

/** Index of this god's entry in `parsed.gods` (same match as hasGodEntry), or -1. */
export function godEntryIndex(parsed, repoName, slug) {
  const list = parsed && Array.isArray(parsed.gods) ? parsed.gods : [];
  return list.findIndex(
    (entry) => entry && (entry.name === repoName || (slug && entry.repo === slug))
  );
}

/** This god's entry, or undefined. */
export function findGodEntry(parsed, repoName, slug) {
  const i = godEntryIndex(parsed, repoName, slug);
  return i === -1 ? undefined : parsed.gods[i];
}

/**
 * Build a registry entry in the schema pantheon.gods.yaml documents, with
 * keys in the file's own order. `multica_agent`/`multica_project` start null
 * (god-project-reconciler fills the project in once phase is `building` and
 * `repo` is real); `role` is a placeholder the PR reviewer replaces.
 */
export function buildGodEntry({
  slug,
  repo,
  phase,
  shape,
  role,
  workingBranch,
  gateSteps,
  humanMerge = false,
  multicaAgent = null,
  multicaProject = null
} = {}) {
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
    // PANT-3788: false is auto ship (the review closer merges on a green
    // gate); true holds the repo for a human merge.
    human_merge: Boolean(humanMerge),
    local: repo,
    role: oneLineRole(role) || ROLE_PLACEHOLDER,
    phase: p,
    shape: s,
    working_branch: workingBranch || 'dev',
    multica_agent: multicaAgent || null,
    multica_project: multicaProject || null,
    ...(validGateSteps(gateSteps) ? { gate_steps: copyGateSteps(gateSteps) } : {})
  };
}

/** The registry's `role` is one line: the first non-empty line of the
 * operator's --description, whitespace collapsed. */
export function oneLineRole(text) {
  const line = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  return line ? line.replace(/\s+/g, ' ') : '';
}

const copyGateSteps = (steps) => steps.map((s) => ({ step: s.step.trim(), command: s.command }));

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

/** Render `entry` as block-sequence item lines at the given indent. A value
 * that is a list of flat objects (`gate_steps`) renders as a nested block
 * list under its key. */
function entryLines(entry, indent) {
  const pad = ' '.repeat(indent);
  return Object.entries(entry).flatMap(([key, value], i) => {
    const lead = `${pad}${i === 0 ? '- ' : '  '}`;
    return Array.isArray(value)
      ? keyListLines(key, value, indent + 2, lead)
      : [`${lead}${key}: ${scalar(value)}`];
  });
}

/** `key:` then each flat object of `items` as a block-list item two deeper. */
function keyListLines(key, items, keyIndent, lead = ' '.repeat(keyIndent)) {
  return [`${lead}${key}:`, ...items.flatMap((item) => entryLines(item, keyIndent + 2))];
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

/**
 * Add `gate_steps` to an existing god entry by splicing text into
 * `yamlText`, the same way appendGodEntryText() adds an entry: every other
 * byte is left alone. The lines go at the end of that entry's item, backed
 * up over trailing blank lines and comments (they introduce the next
 * entry). Throws when the entry is missing, already has `gate_steps`, the
 * steps are invalid, or the patched text would not parse to the original
 * document plus exactly this one key.
 */
export function addGateStepsText(yamlText, repoName, slug, gateSteps, { append = false } = {}) {
  if (!validGateSteps(gateSteps)) {
    throw new Error('gate_steps must be a non-empty list of { step, command }');
  }
  const original = typeof yamlText === 'string' ? yamlText : '';
  const before = original.trim() === '' ? undefined : yaml.load(original);
  const bareList = Array.isArray(before);
  const parsed = bareList ? { gods: before } : before;
  const index = godEntryIndex(parsed, repoName, slug);
  if (index === -1) throw new Error(`pantheon.gods.yaml has no entry for ${slug || repoName}`);
  const prior = parsed.gods[index].gate_steps;
  if (prior !== undefined && !append) {
    throw new Error(`pantheon.gods.yaml: ${slug || repoName} already has gate_steps`);
  }

  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const lines = original.split(/\r?\n/);

  // The list block: after `gods:` up to the next top-level key, or the whole
  // file for a bare list.
  let start = 0;
  let end = lines.length;
  if (!bareList) {
    const godsIdx = lines.findIndex((l) => /^gods:(\s|$)/.test(l));
    if (godsIdx === -1) throw new Error("pantheon.gods.yaml: no 'gods:' block");
    start = godsIdx + 1;
    for (let i = start; i < lines.length; i++) {
      if (isTopLevelKey(lines[i])) {
        end = i;
        break;
      }
    }
  }
  const firstItem = lines.slice(start, end).findIndex((l) => /^\s*- /.test(l));
  if (firstItem === -1) throw new Error("pantheon.gods.yaml: 'gods:' is not a block list");
  const indent = lines[start + firstItem].match(/^(\s*)/)[1].length;
  const itemStart = new RegExp(`^ {${indent}}- `);
  const starts = [];
  for (let i = start; i < end; i++) if (itemStart.test(lines[i])) starts.push(i);
  if (starts.length !== parsed.gods.length) {
    throw new Error(
      'pantheon.gods.yaml: could not line up the gods list items; add gate_steps by hand'
    );
  }

  let insertAt = index + 1 < starts.length ? starts[index + 1] : end;
  while (
    insertAt > starts[index] + 1 &&
    (isBlank(lines[insertAt - 1]) || lines[insertAt - 1].trim().startsWith('#'))
  ) {
    insertAt--;
  }
  const steps = copyGateSteps(gateSteps);
  let additions = keyListLines('gate_steps', steps, indent + 2);
  if (append && validGateSteps(prior)) {
    // Insert at the beginning of the block, retaining comments and custom fields.
    const key = lines.findIndex(
      (line, i) => i >= starts[index] && i < insertAt && line.trim().startsWith('gate_steps:')
    );
    if (key < 0) throw new Error('Expected a gate_steps block');
    insertAt = key + 1;
    additions = additions.slice(1);
    steps.push(...prior);
  }
  const out = [...lines.slice(0, insertAt), ...additions, ...lines.slice(insertAt)];
  const next = out.join(eol);

  const gods = parsed.gods.map((g, i) => (i === index ? { ...g, gate_steps: steps } : g));
  const expected = bareList ? gods : { ...before, gods };
  if (JSON.stringify(yaml.load(next)) !== JSON.stringify(expected)) {
    throw new Error(
      'pantheon.gods.yaml: adding gate_steps as text did not produce the expected document; ' +
        'refusing to write it (add gate_steps by hand)'
    );
  }
  return next;
}
