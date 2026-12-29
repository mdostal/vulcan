// The one safe repo reader (rc-02, design §3.2). Every check-up read of a
// GitHub repo goes through it, and the older private readers (fetchFile in
// lib/local-verify.mjs, fetchGitHubFile in lib/ways-of-working.mjs) use its
// encoder, so there is one encoder.
//
// A read returns a result, never null:
//   { state: 'ok', text | bytes | doc, sha }
//   { state: 'missing' }                    (GitHub answered 404)
//   { state: 'unknown', why }               (anything else; `why` from READ_WHY)
//
// Rules (security review RC-S-10..RC-S-13):
//   - slug, ref and path are checked before any argv is built, and the path
//     (per segment) and ref are encodeURIComponent-ed;
//   - a 404 is `missing`; every other failure is `unknown` with a fixed why;
//   - the tree is one recursive call; `.truncated` turns "not found" into
//     `unknown`, and symlink entries (mode 120000) count as not present and
//     read `unknown`;
//   - files are capped (256 KiB text/YAML/JSON, 2 MiB PNG) with a matching
//     `maxBuffer`; YAML parses with js-yaml JSON_SCHEMA, anchors refused.
import yaml from 'js-yaml';
import { run as defaultRun } from './exec.mjs';
import { resolveWorkingBranch } from './ways-of-working.mjs';

/** The fixed table of `why` values an `unknown` result can carry. */
export const READ_WHY = Object.freeze({
  invalid: 'invalid repo name, ref or path',
  forbidden: 'access refused (403)',
  rateLimited: 'GitHub rate limit',
  timeout: 'timed out',
  server: 'GitHub server error',
  failed: 'read failed',
  tooLarge: 'file too large',
  treeTooLarge: 'repo too large for one tree call',
  symlink: 'symlink, not followed',
  notFile: 'not a file',
  badAnswer: 'unexpected answer from GitHub',
  yamlAnchors: 'YAML anchors and aliases are not allowed',
  yamlParse: 'YAML does not parse',
  jsonParse: 'JSON does not parse'
});

export const TEXT_MAX_BYTES = 256 * 1024;
export const PNG_MAX_BYTES = 2 * 1024 * 1024;
/** stdout budget for the one recursive tree call. Overflow reads as too large. */
export const TREE_MAX_BUFFER = 64 * 1024 * 1024;

/** The byte cap for a repo path: 2 MiB for .png, 256 KiB for everything else. */
export function capFor(relPath) {
  return /\.png$/i.test(relPath) ? PNG_MAX_BYTES : TEXT_MAX_BYTES;
}

/**
 * The `maxBuffer` a contents read of a file capped at `cap` bytes runs with:
 * the base64 of `cap` bytes, GitHub's newline every 60 characters, and room
 * for the type/size/sha header line.
 */
export function maxBufferFor(cap) {
  const b64 = Math.ceil(cap / 3) * 4;
  return b64 + Math.ceil(b64 / 60) + 1024;
}

const SLUG_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

/** True for an `owner/repo` that matches GitHub's naming rule (RC-S-10). */
export function checkSlug(slug) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return false;
  const repo = slug.slice(slug.indexOf('/') + 1);
  return repo !== '.' && repo !== '..';
}

/**
 * True for a ref git's check-ref-format would accept as a branch name or a
 * commit sha: no control characters, space, `~ ^ : ? * [ \`, no `..`, `@{`,
 * `//`, leading `-` or `/`, trailing `/`, `.` or `.lock`, no component that
 * starts with `.`. Characters git allows (such as `&` or `=`) pass and are
 * encoded where they reach a URL. lib/settings.mjs's REF_RE is the stricter
 * shape check for refs a settings file names; a repo's own branch name can
 * carry characters REF_RE refuses, so it is not used here.
 */
export function checkRef(ref) {
  if (typeof ref !== 'string' || ref.length === 0 || ref.length > 255) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f~^:?*[\\]/.test(ref)) return false;
  if (ref.includes('..') || ref.includes('@{') || ref.includes('//')) return false;
  if (ref === '@' || ref.startsWith('-') || ref.startsWith('/')) return false;
  if (ref.endsWith('/') || ref.endsWith('.') || ref.endsWith('.lock')) return false;
  return ref.split('/').every((c) => c.length > 0 && !c.startsWith('.') && !c.endsWith('.lock'));
}

/**
 * A repo-relative path encoded segment by segment, or null when it is refused:
 * empty, a leading `/`, an empty segment, `.` or `..`.
 */
export function encodePath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.startsWith('/')) return null;
  const segments = relPath.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  return segments.map(encodeURIComponent).join('/');
}

/** A ref encoded for a URL, or null when checkRef refuses it. */
export function encodeRef(ref) {
  return checkRef(ref) ? encodeURIComponent(ref) : null;
}

/**
 * The `gh api` path for `relPath` on `ref` through the contents API, with the
 * path and ref encoded; null when either is refused. An empty or absent `ref`
 * leaves the query off (the repo's default branch), as the older readers did.
 * The slug is not checked here: the reader checks it, and the older private
 * readers keep their callers' slugs.
 */
export function contentsApiPath(slug, relPath, ref) {
  const p = encodePath(relPath);
  if (p === null) return null;
  if (ref === undefined || ref === null || ref === '') return `repos/${slug}/contents/${p}`;
  const r = encodeRef(ref);
  return r === null ? null : `repos/${slug}/contents/${p}?ref=${r}`;
}

/**
 * Map a failed run result to a read result. A 404 is `missing`; anything else
 * is `unknown` with a why from READ_WHY. A rate-limit body wins over its 403.
 */
export function classifyFailure(r) {
  const text = `${r?.stderr || ''}\n${r?.stdout || ''}`;
  const unknown = (why) => ({ state: 'unknown', why });
  if (/rate limit|\bHTTP 429\b/i.test(text)) return unknown(READ_WHY.rateLimited);
  if (/ETIMEDOUT|timed out|SIGTERM/i.test(text)) return unknown(READ_WHY.timeout);
  if (/ENOBUFS|maxBuffer/i.test(text)) return unknown(READ_WHY.tooLarge);
  if (/\bHTTP 403\b|\b403\b/.test(text)) return unknown(READ_WHY.forbidden);
  if (/\bHTTP 404\b|\b404\b|not found/i.test(text)) return { state: 'missing' };
  if (/\bHTTP 5\d\d\b/.test(text)) return unknown(READ_WHY.server);
  if (/cannot index array/i.test(text)) return unknown(READ_WHY.notFile);
  return unknown(READ_WHY.failed);
}

const unknown = (why) => ({ state: 'unknown', why });

/**
 * Parse YAML text with js-yaml JSON_SCHEMA. Refuses text over the 256 KiB cap
 * and any document with an anchor or alias (so an alias bomb never reaches a
 * merge or render). Returns { state: 'ok', doc } or { state: 'unknown', why }.
 */
export function parseYamlSafe(text) {
  if (typeof text !== 'string') return unknown(READ_WHY.badAnswer);
  if (Buffer.byteLength(text, 'utf8') > TEXT_MAX_BYTES) return unknown(READ_WHY.tooLarge);
  // An alias without an anchor is a parse error; one with an anchor leaves the
  // anchor in the parser state, which is refused below.
  let state;
  let doc;
  try {
    doc = yaml.load(text, {
      schema: yaml.JSON_SCHEMA,
      listener(_event, s) {
        state = s;
      }
    });
  } catch (e) {
    return /alias|anchor/i.test(String(e?.message))
      ? unknown(READ_WHY.yamlAnchors)
      : unknown(READ_WHY.yamlParse);
  }
  if (state && state.anchorMap && Object.keys(state.anchorMap).length) {
    return unknown(READ_WHY.yamlAnchors);
  }
  return { state: 'ok', doc };
}

const CONTENT_JQ = '[.type, (.size|tostring), .sha, (.content // "")] | join(" ")';

/**
 * Read `relPath` at `ref` (a pinned sha, ideally) through the contents API.
 * A .png comes back as `bytes` (a Buffer); anything else as `text`.
 */
export function readFile(run = defaultRun, slug, relPath, ref) {
  if (!checkSlug(slug)) return unknown(READ_WHY.invalid);
  const target = contentsApiPath(slug, relPath, ref);
  if (target === null || !ref) return unknown(READ_WHY.invalid);
  const cap = capFor(relPath);
  const r = run('gh', ['api', target, '--jq', CONTENT_JQ], { maxBuffer: maxBufferFor(cap) });
  if (r.code !== 0) return classifyFailure(r);
  const m = (r.stdout || '').match(/^(\S+) (\d+) ([0-9a-f]{40}) ?([\s\S]*)$/);
  if (!m) return unknown(READ_WHY.badAnswer);
  const [, type, size, sha, b64raw] = m;
  if (type === 'symlink') return unknown(READ_WHY.symlink);
  if (type !== 'file') return unknown(READ_WHY.notFile);
  if (Number(size) > cap) return unknown(READ_WHY.tooLarge);
  const b64 = b64raw.replace(/\s+/g, '');
  if (!b64 && Number(size) > 0) return unknown(READ_WHY.tooLarge);
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.length > cap) return unknown(READ_WHY.tooLarge);
  if (cap === PNG_MAX_BYTES) return { state: 'ok', bytes, sha };
  return { state: 'ok', text: bytes.toString('utf8'), sha };
}

const TREE_JQ =
  '"truncated=\\(.truncated)", (.tree[] | select(.type == "blob") | "\\(.mode) \\(.path | @json)")';

/**
 * The whole tree at `ref` in one recursive call:
 *   { state: 'ok', truncated, files: Map<path, mode>, symlinks: Set<path> }
 * or { state: 'unknown' | 'missing', why? }. Symlinks (mode 120000) are kept
 * out of `files`: they count as not present and are never read.
 */
export function readTree(run = defaultRun, slug, ref) {
  if (!checkSlug(slug)) return unknown(READ_WHY.invalid);
  const encRef = encodeRef(ref);
  if (encRef === null) return unknown(READ_WHY.invalid);
  const r = run('gh', ['api', `repos/${slug}/git/trees/${encRef}?recursive=1`, '--jq', TREE_JQ], {
    maxBuffer: TREE_MAX_BUFFER
  });
  if (r.code !== 0) {
    const c = classifyFailure(r);
    return c.why === READ_WHY.tooLarge ? unknown(READ_WHY.treeTooLarge) : c;
  }
  const lines = (r.stdout || '').split('\n');
  const head = lines.shift();
  if (head !== 'truncated=true' && head !== 'truncated=false') return unknown(READ_WHY.badAnswer);
  const files = new Map();
  const symlinks = new Set();
  for (const line of lines) {
    const m = line.match(/^(\d{6}) ("(?:[^"\\]|\\.)*")$/);
    if (!m) continue;
    let p;
    try {
      p = JSON.parse(m[2]);
    } catch {
      continue;
    }
    if (m[1] === '120000') symlinks.add(p);
    else files.set(p, m[1]);
  }
  return { state: 'ok', truncated: head === 'truncated=true', files, symlinks };
}

/**
 * Is `relPath` in `tree` (a readTree result)? { state: 'ok', mode } when it
 * is; `missing` only when the tree is whole and the path is not in it;
 * `unknown` for a symlink, a truncated tree or a tree that could not be read.
 */
export function presence(tree, relPath) {
  if (!tree || tree.state !== 'ok') return unknown(tree?.why || READ_WHY.failed);
  if (tree.symlinks.has(relPath)) return unknown(READ_WHY.symlink);
  if (tree.files.has(relPath)) return { state: 'ok', mode: tree.files.get(relPath) };
  if (tree.truncated) return unknown(READ_WHY.treeTooLarge);
  return { state: 'missing' };
}

/**
 * One snapshot per check-up (design §3.2.3): the working branch (`branch`,
 * else resolveWorkingBranch with `preferred`) is resolved to its head sha
 * once, and every later tree and contents read is at that sha.
 *
 * Returns { state: 'ok', slug, branch, sha, tree(), presence(p), readText(p),
 * readBytes(p), readYaml(p), readJson(p) } or { state: 'unknown' | 'missing', why? }.
 */
export function openSnapshot(run = defaultRun, slug, { branch, preferred = null } = {}) {
  if (!checkSlug(slug)) return unknown(READ_WHY.invalid);
  const name = branch ?? resolveWorkingBranch(run, slug, preferred);
  const encBranch = encodeRef(name);
  if (encBranch === null) return unknown(READ_WHY.invalid);
  const head = run('gh', ['api', `repos/${slug}/commits/${encBranch}`, '--jq', '.sha']);
  if (head.code !== 0) return classifyFailure(head);
  const sha = (head.stdout || '').trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) return unknown(READ_WHY.badAnswer);

  let tree = null;
  const getTree = () => (tree ??= readTree(run, slug, sha));
  const read = (relPath) => {
    // A symlink entry in the tree is never read (RC-S-12).
    const t = getTree();
    if (t.state === 'ok' && t.symlinks.has(relPath)) return unknown(READ_WHY.symlink);
    return readFile(run, slug, relPath, sha);
  };
  const asText = (relPath) => {
    const r = read(relPath);
    if (r.state === 'ok' && r.bytes) return unknown(READ_WHY.notFile);
    return r;
  };
  return {
    state: 'ok',
    slug,
    branch: name,
    sha,
    tree: getTree,
    presence: (relPath) => presence(getTree(), relPath),
    readText: asText,
    readBytes: (relPath) => {
      const r = read(relPath);
      return r.state === 'ok' && !r.bytes ? unknown(READ_WHY.notFile) : r;
    },
    readYaml: (relPath) => {
      const r = asText(relPath);
      if (r.state !== 'ok') return r;
      const p = parseYamlSafe(r.text);
      return p.state === 'ok' ? { ...r, doc: p.doc } : p;
    },
    readJson: (relPath) => {
      const r = asText(relPath);
      if (r.state !== 'ok') return r;
      try {
        return { ...r, doc: JSON.parse(r.text) };
      } catch {
        return unknown(READ_WHY.jsonParse);
      }
    }
  };
}
