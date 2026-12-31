// lookalikes: find scripts that do the same job in more than one place, so the
// shared tool set can take them over (PANT-4766, pantheon-v2#1139).
//
// A REPORT, never a gate: it reads files and `git ls-files`, prints groups of
// scripts that look alike, most places first, and changes nothing.
//
// A "place" is a repo (by its GitHub slug, so ten checkouts of one repo are one
// place) or a scratch task dir. A group needs scripts from two places or more.
//
// Two scripts look alike when their code, without comments and spacing, is the
// same, or when the 5-token runs of the two overlap enough (Jaccard index at or
// above `similarity`). Each script joins the group whose first (longest) member
// it is closest to, so groups don't chain together through in-between scripts.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { run as defaultRun } from './exec.mjs';
import { slugFromRemote } from './reap.mjs';

export const DEFAULTS = { similarity: 0.6, minPlaces: 2, minLines: 8, top: 20 };

const SCRIPT_EXT = /\.(sh|bash|zsh|py|mjs|cjs|js|ts|rb|pl)$/;
const SCRIPT_DIR = /(^|\/)(scripts?|tools?|bin|hack)\//;
const SKIP_DIR =
  /(^|\/)(node_modules|vendor|third_party|dist|build|out|coverage|target|\.next|\.venv|venv|site-packages|__pycache__|\.cache|\.git|goldens?|fixtures?)(\/|$)/;
const TEST_FILE =
  /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.|(^|\/)test_[^/]*\.py$|_test\.py$/;
// Config a tool looks for by name is not a script.
const CONFIG_FILE = /(^|\/)[^/]*\.config\.[cm]?[jt]s$|\.d\.ts$|\.min\.js$/;
// Vulcan writes these into every repo on purpose.
const VULCAN_FILE = /(^|\/)(scripts\/verify|\.githooks\/[^/]+)$/;
const PUBLIC_TOOL_SET = /(^|\/)dostal-tools$/;

/** Extra tool-set repo names from VULCAN_PRIVATE_TOOLS_REPO (comma-separated). Never hard-coded. */
export function privateToolRepos() {
  return (process.env.VULCAN_PRIVATE_TOOLS_REPO || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function inToolSetRepo(repo) {
  if (PUBLIC_TOOL_SET.test(repo || '')) return true;
  const names = privateToolRepos();
  if (!names.length) return false;
  const base = String(repo || '').split('/').pop();
  return names.includes(repo) || names.includes(base);
}
const MAX_BYTES = 256 * 1024;
const MAX_DEPTH = 5;
const SHINGLE = 5;
// A run of tokens in this many scripts is boilerplate; it can't suggest a pair.
const COMMON_SHINGLE = 60;

/** Whether a repo-relative path is worth reading as a script. `loose`: any script extension counts. */
export function isScriptPath(rel, { loose = false } = {}) {
  if (SKIP_DIR.test(rel) || TEST_FILE.test(rel) || CONFIG_FILE.test(rel)) return false;
  if (SCRIPT_EXT.test(rel)) return loose || SCRIPT_DIR.test(rel);
  return !path.posix.basename(rel).includes('.') && (loose || SCRIPT_DIR.test(rel));
}

/** The code lines of a script: no comments on their own line, no blank lines, spacing collapsed. */
export function codeLines(text) {
  return text
    .replace(/^\s*("""|''')[\s\S]*?\1/gm, '')
    .replace(/^\s*\/\*[\s\S]*?\*\//gm, '')
    .split('\n')
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('//'));
}

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

export function shingles(lines) {
  const tokens = lines.join('\n').match(/[A-Za-z_][A-Za-z0-9_]*|\d+|[^\sA-Za-z0-9_]/g) || [];
  const set = new Set();
  for (let i = 0; i + SHINGLE <= tokens.length; i++) {
    set.add(tokens.slice(i, i + SHINGLE).join(' '));
  }
  return set;
}

/** Shared items over all items of two sets. */
export function jaccard(a, b) {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let both = 0;
  for (const x of small) if (big.has(x)) both++;
  const all = a.size + b.size - both;
  return all ? both / all : 0;
}

const readDir = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** Git checkouts and loose files under `root`; never looks inside a checkout. */
function survey(root) {
  const checkouts = [];
  const loose = [];
  (function visit(dir, depth) {
    const entries = readDir(dir);
    if (entries.some((e) => e.name === '.git')) {
      checkouts.push(dir);
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && !e.name.startsWith('.') && !SKIP_DIR.test(e.name)) {
          visit(p, depth + 1);
        }
      } else if (e.isFile()) loose.push(p);
    }
  })(root, 0);
  return { checkouts, loose };
}

const gitFiles = (run, dir, args) => {
  const r = run('git', ['-C', dir, 'ls-files', '-z', ...args], { maxBuffer: 64 * 1024 * 1024 });
  return r.code === 0 ? r.stdout.split('\0').filter(Boolean) : null;
};

/**
 * Every script under the roots, as { place, repo, path, lines, code }, plus what was not read.
 * `scratch:<a>/<b>` is the place of a file no repo tracks.
 */
export function collectScripts({ codeRoot, scratchRoot, minLines, run = defaultRun }) {
  const scripts = [];
  const seen = new Set();
  const skipped = { vulcanFiles: 0, tooShort: 0, unreadableRepos: [] };
  const repos = new Set();

  const add = (file, rel, place, repo) => {
    const key = `${place}:${rel}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (repo && VULCAN_FILE.test(rel)) {
      skipped.vulcanFiles++;
      return;
    }
    let text;
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > MAX_BYTES) return;
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return;
    }
    if (!SCRIPT_EXT.test(rel) && !text.startsWith('#!')) return;
    const code = codeLines(text);
    if (code.length < minLines) {
      skipped.tooShort++;
      return;
    }
    scripts.push({ place, repo, path: rel, lines: code.length, code });
  };

  for (const [root, scratch] of [
    [codeRoot, false],
    [scratchRoot, true]
  ]) {
    if (!root) continue;
    const { checkouts, loose } = survey(root);
    const scratchPlace = (p) =>
      `scratch:${path.relative(root, p).split(path.sep).slice(0, 2).join('/')}`;
    for (const dir of checkouts) {
      const tracked = gitFiles(run, dir, []);
      if (!tracked) {
        skipped.unreadableRepos.push(path.relative(root, dir) || path.basename(dir));
        continue;
      }
      const remote = run('git', ['-C', dir, 'remote', 'get-url', 'origin']);
      const slug = slugFromRemote(remote.stdout) || path.basename(dir);
      repos.add(slug);
      for (const rel of tracked) if (isScriptPath(rel)) add(path.join(dir, rel), rel, slug, slug);
      if (!scratch) continue;
      for (const rel of gitFiles(run, dir, ['--others', '--exclude-standard']) || []) {
        if (isScriptPath(rel, { loose: true })) {
          add(path.join(dir, rel), `${path.basename(dir)}/${rel}`, scratchPlace(dir), null);
        }
      }
    }
    if (!scratch) continue;
    for (const p of loose) {
      const rel = path.relative(root, p).split(path.sep).slice(2).join('/');
      if (rel && isScriptPath(rel, { loose: true })) add(p, rel, scratchPlace(p), null);
    }
  }
  return { scripts, repos: [...repos].sort(), skipped };
}

/** Group scripts that look alike. Returns [[script, ...]], each group's longest script first. */
export function groupScripts(scripts, similarity) {
  // The same code is one item however many copies it has, which keeps this fast.
  const byCode = new Map();
  for (const s of scripts) {
    const key = hash(s.code.join('\n'));
    if (!byCode.has(key)) byCode.set(key, { members: [], set: shingles(s.code) });
    byCode.get(key).members.push(s);
  }
  const items = [...byCode.values()].sort(
    (a, b) => b.set.size - a.set.size || (a.members[0].path < b.members[0].path ? -1 : 1)
  );
  const uses = new Map();
  for (const it of items) for (const g of it.set) uses.set(g, (uses.get(g) || 0) + 1);

  const groups = [];
  const leadersBy = new Map();
  for (const it of items) {
    const near = new Set();
    for (const g of it.set) {
      if (uses.get(g) <= COMMON_SHINGLE) for (const l of leadersBy.get(g) || []) near.add(l);
    }
    let best = null;
    let score = 0;
    for (const g of near) {
      // The overlap can't exceed the smaller size over the larger one.
      if (it.set.size / g.set.size < similarity) continue;
      const j = jaccard(it.set, g.set);
      if (j >= similarity && j > score) [best, score] = [g, j];
    }
    if (best) {
      best.members.push(...it.members);
      best.variants++;
      best.lowest = Math.min(best.lowest, score);
      continue;
    }
    const group = { set: it.set, members: [...it.members], variants: 1, lowest: 1 };
    groups.push(group);
    for (const g of it.set) {
      if (uses.get(g) > COMMON_SHINGLE) continue;
      if (!leadersBy.has(g)) leadersBy.set(g, []);
      leadersBy.get(g).push(group);
    }
  }
  return groups;
}

/**
 * Findings whose members sit in the same directories of the same places were copied as one kit,
 * so they become one finding: `files` counts them, `lines` adds up, `copies` is the most of any file.
 */
function mergeKits(findings) {
  const kits = new Map();
  for (const f of findings) {
    const key = [...new Set(f.members.map((m) => path.posix.dirname(m)))].sort().join('\n');
    if (!kits.has(key)) kits.set(key, []);
    kits.get(key).push(f);
  }
  return [...kits.values()].map((kit) => {
    if (kit.length === 1) return kit[0];
    const [lead] = [...kit].sort((a, b) => b.lines - a.lines || (a.name < b.name ? -1 : 1));
    return {
      ...lead,
      files: kit.length,
      names: kit.map((f) => f.name).sort(),
      copies: Math.max(...kit.map((f) => f.copies)),
      variants: Math.max(...kit.map((f) => f.variants)),
      lines: kit.reduce((n, f) => n + f.lines, 0),
      lowest_similarity: Math.min(...kit.map((f) => f.lowest_similarity)),
      in_tool_set: kit.flatMap((f) => f.in_tool_set).sort(),
      members: kit.flatMap((f) => f.members).sort()
    };
  });
}

export function planLookalikes({
  codeRoot,
  scratchRoot,
  similarity = DEFAULTS.similarity,
  minPlaces = DEFAULTS.minPlaces,
  minLines = DEFAULTS.minLines,
  top = DEFAULTS.top,
  exclude = [],
  run = defaultRun
} = {}) {
  const found = collectScripts({ codeRoot, scratchRoot, minLines, run });
  const { skipped } = found;
  const scripts = found.scripts.filter((s) => !exclude.includes(s.repo));
  const repos = found.repos.filter((r) => !exclude.includes(r));
  const findings = groupScripts(scripts, similarity)
    .map((g) => {
      const places = [...new Set(g.members.map((m) => m.place))].sort();
      return {
        name: path.posix.basename(g.members[0].path),
        files: 1,
        names: [path.posix.basename(g.members[0].path)],
        places: places.length,
        repos: places.filter((p) => !p.startsWith('scratch:')).length,
        copies: g.members.length,
        variants: g.variants,
        lines: g.members[0].lines,
        lowest_similarity: Number(g.lowest.toFixed(2)),
        in_tool_set: g.members
          .filter((m) => inToolSetRepo(m.repo))
          .map((m) => `${m.repo}:${m.path}`),
        members: g.members.map((m) => `${m.place}:${m.path}`).sort()
      };
    })
    .filter((g) => g.places >= minPlaces);
  const groups = mergeKits(findings).sort(
    (a, b) =>
      b.places - a.places ||
      b.copies - a.copies ||
      b.lines - a.lines ||
      (a.members[0] < b.members[0] ? -1 : 1)
  );
  return {
    code_root: codeRoot || null,
    scratch_root: scratchRoot || null,
    repos,
    excluded: found.repos.filter((r) => exclude.includes(r)),
    scripts: scripts.length,
    skipped: {
      vulcan_files: skipped.vulcanFiles,
      too_short: skipped.tooShort,
      unreadable_repos: skipped.unreadableRepos
    },
    groups_total: groups.length,
    groups: groups.slice(0, top)
  };
}

export function formatLookalikes(plan, { members = 8 } = {}) {
  const out = [
    `lookalikes: ${plan.scripts} scripts in ${plan.repos.length} repos` +
      (plan.scratch_root ? ' and scratch' : ' (scratch not searched: no --scratch-root)'),
    `  not compared: ${plan.skipped.vulcan_files} files Vulcan writes itself, ${plan.skipped.too_short} too short`
  ];
  if (plan.excluded.length) out.push(`  left out on request: ${plan.excluded.join(', ')}`);
  for (const r of plan.skipped.unreadable_repos) out.push(`  NOT READ: ${r} (git ls-files failed)`);
  if (!plan.groups.length) out.push('', 'No scripts look alike across places.');
  plan.groups.forEach((g, i) => {
    out.push(
      '',
      `${i + 1}. ${g.files > 1 ? `${g.files} files copied together (${g.names.join(', ')})` : g.name}: ${g.copies} copies in ${g.places} places (${g.repos} repos), ${g.variants} variant${g.variants === 1 ? '' : 's'}, ${g.lines} lines`
    );
    if (g.in_tool_set.length) out.push(`   already in the tool set: ${g.in_tool_set.join(', ')}`);
    for (const m of g.members.slice(0, members)) out.push(`   ${m}`);
    if (g.members.length > members) out.push(`   ... and ${g.members.length - members} more`);
  });
  if (plan.groups_total > plan.groups.length) {
    out.push('', `${plan.groups_total - plan.groups.length} more groups; --top N shows them.`);
  }
  return out.join('\n');
}
