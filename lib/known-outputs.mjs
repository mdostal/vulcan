// Known Vulcan outputs (vulcan-settings vs-05, design §6.2, owner question B9).
//
// "maintain never overwrites a repo's own choice": a rule file Vulcan finds in a
// repo is one of
//   missing     -> written, as before
//   current     -> equal to today's render, nothing to do
//   drifted     -> equal to an output Vulcan produced earlier: an update PR
//   repo_owned  -> anything else: the repo wrote it, so it is kept (ok, advisory)
//
// "Produced earlier" is the union of
//   templates/known-outputs.json  sha256 of every version of the old static
//                                 template and of CLAUDE_MD_POINTER, built once
//                                 from git history (scripts/known-outputs.mjs),
//                                 plus the shipped sets' renders (`shipped`,
//                                 only ever appended to)
//   $VULCAN_HOME/rendered.jsonl   one line per distinct render this machine
//                                 wrote (recordRender)
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { vulcanHome } from './settings.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.join(THIS_DIR, '..');
export const KNOWN_OUTPUTS_PATH = path.join(REPO_ROOT, 'templates', 'known-outputs.json');

/** Where the static rule template and the pointer constant lived before vs-04. */
export const TEMPLATE_HISTORY_PATH = 'templates/pantheon-ways-of-working.md';
export const POINTER_HISTORY_PATH = 'lib/ways-of-working.mjs';

export const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

/** templates/known-outputs.json, parsed. */
export function loadKnownOutputs(file = KNOWN_OUTPUTS_PATH) {
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    rule_file: list(doc.rule_file),
    pointer: list(doc.pointer),
    shipped: { rule_file: list(doc.shipped?.rule_file), pointer: list(doc.shipped?.pointer) }
  };
}

/** ${VULCAN_HOME:-~/.vulcan}/rendered.jsonl */
export function renderedLogPath({ file, env = process.env, home } = {}) {
  if (file) return file;
  return path.join(vulcanHome({ env, ...(home ? { home } : {}) }), 'rendered.jsonl');
}

/** Every { kind, sha256 } line of the render log (unreadable lines are skipped). */
export function readRenderLog(file) {
  if (!file || !fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row.sha256 === 'string') out.push(row);
    } catch {
      /* a torn line never makes a repo's file "known" */
    }
  }
  return out;
}

/**
 * Append a render's sha256 to the render log, once per (kind, hash). Never
 * throws: a log that cannot be written only means that render is not
 * recognised later (it would be reported repo_owned, the safe side).
 *
 * @returns {{ appended: boolean, sha256: string, file: string, error?: string }}
 */
export function recordRender(
  text,
  { kind = 'rule_file', rulePath, file, env, now = () => new Date() } = {}
) {
  const log = renderedLogPath({ file, env });
  const hash = sha256(text);
  try {
    if (readRenderLog(log).some((r) => r.sha256 === hash && (r.kind || 'rule_file') === kind)) {
      return { appended: false, sha256: hash, file: log };
    }
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const row = {
      at: now().toISOString(),
      kind,
      sha256: hash,
      ...(rulePath ? { path: rulePath } : {})
    };
    fs.appendFileSync(log, `${JSON.stringify(row)}\n`, 'utf8');
    return { appended: true, sha256: hash, file: log };
  } catch (e) {
    return { appended: false, sha256: hash, file: log, error: String(e?.message || e) };
  }
}

/**
 * The set of sha256 values Vulcan knows it produced for `kind`
 * ('rule_file' | 'pointer'): the checked-in list plus the render log.
 */
export function knownHashes(kind = 'rule_file', { knownFile, logFile, env } = {}) {
  const known = loadKnownOutputs(knownFile);
  const set = new Set([
    ...known[kind].map((e) => e.sha256),
    ...known.shipped[kind].map((e) => e.sha256)
  ]);
  for (const r of readRenderLog(renderedLogPath({ file: logFile, env }))) {
    if ((r.kind || 'rule_file') === kind) set.add(r.sha256);
  }
  return set;
}

/**
 * Classify a repo's rule file against today's render and the known outputs.
 *
 * @param {string | null} existing the repo's file, or null when absent
 * @param {string} current today's render
 * @param {{ known?: Set<string> }} [opts]
 * @returns {'missing' | 'current' | 'drifted' | 'repo_owned'}
 */
export function classifyRuleFile(existing, current, { known } = {}) {
  if (existing === null || existing === undefined) return 'missing';
  if (existing === current) return 'current';
  const set = known ?? knownHashes('rule_file');
  return set.has(sha256(existing)) ? 'drifted' : 'repo_owned';
}

// ---------------------------------------------------------------------------
// Building the history lists (scripts/known-outputs.mjs and its test)
// ---------------------------------------------------------------------------

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

/** Is `cwd` a shallow clone (history incomplete)? */
export function isShallow(cwd = REPO_ROOT) {
  return git(['rev-parse', '--is-shallow-repository'], cwd).trim() === 'true';
}

/** Read the CLAUDE_MD_POINTER string literal out of one version of the module. */
export function extractPointerLiteral(source) {
  const m = /export const CLAUDE_MD_POINTER =\s*'((?:[^'\\]|\\.)*)';/.exec(source);
  if (!m) return null;
  return m[1].replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
}

function distinctByHash(rows) {
  const seen = new Set();
  return rows.filter((r) => (seen.has(r.sha256) ? false : seen.add(r.sha256)));
}

/**
 * Recompute the history lists from git: every version of the static rule
 * template, and every distinct CLAUDE_MD_POINTER literal, oldest first.
 *
 * @returns {{ rule_file: {commit: string, sha256: string}[], pointer: {commit: string, sha256: string}[] }}
 */
export function historyFromGit(cwd = REPO_ROOT) {
  const commits = (p) =>
    git(['log', '--reverse', '--full-history', '--format=%H', '--', p], cwd).split('\n').filter(Boolean);
  const show = (c, p) => {
    try {
      return git(['show', `${c}:${p}`], cwd);
    } catch {
      return null; // deleted in this commit
    }
  };
  const rule = [];
  for (const c of commits(TEMPLATE_HISTORY_PATH)) {
    const text = show(c, TEMPLATE_HISTORY_PATH);
    if (text !== null) rule.push({ commit: c.slice(0, 12), sha256: sha256(text) });
  }
  const pointer = [];
  for (const c of commits(POINTER_HISTORY_PATH)) {
    const src = show(c, POINTER_HISTORY_PATH);
    const lit = src === null ? null : extractPointerLiteral(src);
    if (lit !== null) pointer.push({ commit: c.slice(0, 12), sha256: sha256(lit) });
  }
  return { rule_file: distinctByHash(rule), pointer: distinctByHash(pointer) };
}
