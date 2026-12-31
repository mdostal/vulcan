// Local names in a product (vulcan#134, story ln-05, PANT-4449). The written
// contract is docs/local-names.md; its section 7 says what Vulcan checks, and
// this module is that check. `vulcan maintain` reports it per product, and the
// check-up (docs/checkup.md, vulcan#93) reads the same result through
// localNamesPiece(). Three findings:
//
// - fixed default port: a source file gives the listen port a literal default
//   (`process.env.PORT || 3000`, `.listen(8080)`, `os.environ.get("PORT", 8000)`);
// - no name: the profile has no valid `local_names: { name }` block
//   (`.pHive/project-profile.yaml`, the block ln-04's scaffold writes), or no
//   source file registers one;
// - not on the list: an install of the product listens on this computer but
//   has no live entry in the user's list of running apps. Local check only:
//   it reads the list folder and the process table of the machine it runs on;
// - no tailnet name: the product has a local name but does not say how it knows
//   its user at its tailnet name (section 9), or says so and no source does it.
//
// It only reads. A library or tool exempt from the product standard with a
// written reason is not reported. Findings are advisory: they never change
// maintain's `ok`, like the product standard itself.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run as defaultRun } from './exec.mjs';

/** docs/local-names.md section 2. */
export const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const RESERVED_NAMES = new Set(['localhost', 'www', 'front-door']);
export const TAILNET_MODES = ['own-sign-in', 'identity'];
const FRONT_DOOR_FILE = 'front-door.state.json';

/** At most this many source files are read per repo (one contents call each). */
export const MAX_SOURCE_READS = 40;

const SOURCE_EXT = /\.(?:m?[jt]sx?|cjs|cts|py|go|rs|rb|java|kt|php|ex|exs|cs)$/i;
// Tests, fixtures, docs, examples and vendored or built code ship no default.
const SKIP_DIR =
  /(?:^|\/)(?:node_modules|vendor|dist|build|out|target|coverage|\.git|\.pHive|docs?|examples?|fixtures?|tests?|__tests__|spec|e2e|test-results|playwright-report)\//i;
const SKIP_FILE = /(?:\.|_|-)(?:test|spec)\.[a-z]+$|(?:^|\/)test_[^/]+\.py$|\.d\.ts$/i;
// Files that most likely start the server, read first.
const LIKELY =
  /(?:^|\/|[-_.])(?:server|serve|index|main|app|start|listen|http|api|local[-_]names|config)(?:[-_.]|\/|$)/i;

/** True for a path the check reads: root package.json, vite configs and source files. */
export function isScannedPath(p) {
  if (p === 'package.json') return true;
  if (/(?:^|\/)vite\.config\.[cm]?[jt]s$/.test(p)) return !SKIP_DIR.test(p);
  return SOURCE_EXT.test(p) && !SKIP_DIR.test(p) && !SKIP_FILE.test(p);
}

/** The files to read, most likely first, capped at `max`. */
export function pickScanFiles(paths, max = MAX_SOURCE_READS) {
  const all = [...paths].filter(isScannedPath);
  const rank = (p) =>
    (p === 'package.json' || /vite\.config/.test(p) ? 0 : LIKELY.test(p) ? 1 : 2) +
    p.split('/').length / 100;
  all.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return { files: all.slice(0, max), total: all.length };
}

const PORT_NUM = '([1-9]\\d{1,4})(?![\\d.])';
// Each pattern's first group is the literal port. Port 0 never matches.
const FIXED_PORT_PATTERNS = [
  // process.env.PORT || 3000, env.PORT ?? '3000', Number(process.env.PORT) || 4200,
  // os.environ.get("PORT", 8000), os.getenv('PORT', '8000'), ${PORT:-3000}
  new RegExp(`\\bPORT\\b['"]?\\s*\\)*\\s*(?:\\|\\||\\?\\?|,|:-)\\s*['"]?${PORT_NUM}`),
  // const PORT = 3000, DEFAULT_PORT: 8080, HTTP_PORT = '5000'
  new RegExp(
    `\\b(?:DEFAULT_|HTTP_|SERVER_|APP_|DEV_)?PORT\\s*(?::\\s*(?:number|int)\\s*)?[:=]\\s*['"]?${PORT_NUM}`
  ),
  // const port = 3000, let defaultPort: number = 8080, Python `port = 8000`
  new RegExp(
    `(?:\\b(?:const|let|var)\\s+|^\\s*)(?:default|http|server|app|dev|listen)?_?port\\s*(?::\\s*\\w+\\s*)?=\\s*['"]?${PORT_NUM}`,
    'i'
  ),
  // .listen(3000), .listen(':8080'), .listen({ port: 3000 })
  new RegExp(`\\.listen\\(\\s*['"]?:?${PORT_NUM}`),
  new RegExp(`\\.listen\\(\\s*\\{[^}]*\\bport\\s*:\\s*['"]?${PORT_NUM}`),
  // http.ListenAndServe(":8080", ...)
  new RegExp(`ListenAndServe(?:TLS)?\\(\\s*"[^":]*:${PORT_NUM}"`),
  // app.run(port=5000), uvicorn.run(app, port=8000), web.run_app(app, port=8080)
  new RegExp(`\\b(?:run|run_app|serve)\\([^)]*\\bport\\s*=\\s*['"]?${PORT_NUM}`),
  // vite.config server: { port: 5173 }, package.json "dev": "vite --port 5173"
  new RegExp(`\\bserver\\s*:\\s*\\{[^}]*\\bport\\s*:\\s*${PORT_NUM}`),
  new RegExp(`--port[= ]${PORT_NUM}`)
];

const COMMENT_LINE = /^\s*(?:\/\/|#|\*|\/\*|--)/;

/**
 * The fixed default ports in one file: [{ line, port, text }]. Comment lines
 * are skipped. A number above 65535 is not a port.
 */
export function findFixedPorts(text) {
  const hits = [];
  const lines = String(text ?? '').split('\n');
  lines.forEach((raw, i) => {
    if (COMMENT_LINE.test(raw)) return;
    for (const re of FIXED_PORT_PATTERNS) {
      const m = raw.match(re);
      if (m && Number(m[1]) <= 65535) {
        hits.push({ line: i + 1, port: Number(m[1]), text: raw.trim().slice(0, 160) });
        return;
      }
    }
  });
  return hits;
}

// Code that takes part in tailnet names: the helper's option, or the proof header.
const OPTS_IN = /\btailnet['"]?\s*:|x-local-names-proof/i;

// Code that registers a name: imports Vulcan's lib/local-names, or writes the
// list itself (LOCAL_NAMES_DIR, a `local-names` folder).
const REGISTERS = /local[-_]names\b|LOCAL_NAMES_DIR/;

/** True when a source file's text registers a local name. */
export function registersName(text) {
  return REGISTERS.test(String(text ?? ''));
}

/**
 * The `local_names` block of a parsed profile: { state: 'ok', name } |
 * { state: 'missing' } | { state: 'invalid', name, why }.
 */
export function readLocalNamesBlock(profile) {
  const block = profile && typeof profile === 'object' ? profile.local_names : undefined;
  if (block === undefined || block === null) return { state: 'missing' };
  const name = block && typeof block === 'object' ? block.name : block;
  if (typeof name !== 'string' || !name.trim()) {
    return { state: 'invalid', name: name ?? null, why: 'local_names.name is not set' };
  }
  if (!NAME_RE.test(name)) {
    return { state: 'invalid', name, why: `${name} is not one DNS label (a-z, 0-9, -)` };
  }
  if (RESERVED_NAMES.has(name)) return { state: 'invalid', name, why: `${name} is reserved` };
  return { state: 'ok', name };
}

/**
 * What the profile says about the product's tailnet name (section 9). Returns
 * null when the choice is a valid one, else what is wrong with it.
 */
export function tailnetChoiceProblem(profile) {
  const { tailnet, tailnet_reason: reason } = profile?.local_names || {};
  if (TAILNET_MODES.includes(tailnet)) return null;
  if (tailnet === 'none') {
    return String(reason ?? '').trim() ? null : '`tailnet: none` needs a written `tailnet_reason`';
  }
  return (
    'local_names has no `tailnet: own-sign-in | identity` (or `none` with a `tailnet_reason`), ' +
    'so it gets no private address on the tailnet'
  );
}

/**
 * The list folder, resolved the way docs/local-names.md section 3 says.
 * (ln-02's lib/local-names/registry.mjs resolves it the same way; this copy
 * keeps the check free of the front door until that lands.)
 */
export function listDir(env = process.env, platform = process.platform) {
  if (env.LOCAL_NAMES_DIR) return env.LOCAL_NAMES_DIR;
  const home = env.HOME || os.homedir();
  if (platform === 'darwin')
    return path.join(home, 'Library', 'Application Support', 'local-names');
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'local-names');
  }
  if (env.XDG_RUNTIME_DIR) return path.join(env.XDG_RUNTIME_DIR, 'local-names');
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (uid !== null) {
    const run = `/run/user/${uid}`;
    try {
      if (fs.statSync(run).uid === uid) return path.join(run, 'local-names');
    } catch {
      // no /run/user/<uid>: the state folder below
    }
  }
  return path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'local-names');
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

const LOOPBACK_URL = /^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):\d{1,5}\/?$/;

/**
 * The entries in `dir` that count as running (section 3, Reading): parses,
 * schema 1, name equals the file name, a loopback url, a live pid. Health is
 * not checked: this is a report, not a route. A missing folder is no entries.
 */
export function readLiveEntries(dir, { alive = pidAlive } = {}) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const live = [];
  for (const file of names) {
    if (!file.endsWith('.json') || file === FRONT_DOOR_FILE) continue;
    let e;
    try {
      e = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch {
      continue;
    }
    if (!e || e.schema !== 1 || `${e.name}.json` !== file || !NAME_RE.test(e.name)) continue;
    if (typeof e.url !== 'string' || !LOOPBACK_URL.test(e.url) || !alive(e.pid)) continue;
    live.push({ name: e.name, pid: e.pid, url: e.url });
  }
  return live;
}

/** True when `name` is `base` or `base-2` .. `base-99`. */
export function nameOfProduct(name, base) {
  if (name === base) return true;
  const m = name.match(/^(.*)-(\d{1,2})$/);
  return Boolean(m && m[1] === base && Number(m[2]) >= 2);
}

/**
 * The processes listening on TCP on this computer, with their command lines:
 * { ok: true, procs: [{ pid, command }] } or { ok: false, why }. Uses `lsof`
 * (macOS and most Linux) for the listening pids and `ps` for the commands.
 */
export function listeningProcesses(run = defaultRun) {
  const l = run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fp']);
  if (l.code !== 0 && !String(l.stdout || '').trim()) {
    return { ok: false, why: `lsof failed: ${(l.stderr || 'not available').trim().slice(0, 120)}` };
  }
  const pids = new Set(
    String(l.stdout || '')
      .split('\n')
      .filter((s) => /^p\d+$/.test(s))
      .map((s) => Number(s.slice(1)))
  );
  const p = run('ps', ['-axo', 'pid=,command=']);
  if (p.code !== 0) return { ok: false, why: 'ps failed' };
  const procs = [];
  for (const line of String(p.stdout || '').split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.+)$/);
    if (m && pids.has(Number(m[1]))) procs.push({ pid: Number(m[1]), command: m[2] });
  }
  return { ok: true, procs };
}

/**
 * True when a command line is an install of the product: its executable is
 * named after it (`sosia`, `Sosia.app/.../Sosia`), or a path in it runs
 * through a folder of that name (`node /home/me/sosia/server/index.mjs`).
 */
export function commandIsProduct(command, names) {
  const want = new Set([...names].map((n) => n.toLowerCase()));
  for (const tok of String(command).split(/\s+/)) {
    const segs = tok.toLowerCase().split(/[\\/]/).filter(Boolean);
    if (!segs.length) continue;
    // A path through the product's folder or bundle.
    if (segs.length > 1 && segs.slice(0, -1).some((s) => want.has(s.replace(/\.app$/, '')))) {
      return true;
    }
    if (want.has(segs.at(-1).replace(/\.(?:exe|app)$/, ''))) return true;
  }
  return false;
}

/**
 * Not on the list, local check only: { state, why?, procs?, entries? }.
 * `state` is 'listed' (a running install has a live entry), 'not-running'
 * (nothing of the product listens here), 'not-listed' (it listens with no
 * entry) or 'unknown' (the process table could not be read).
 */
export function checkOnList(
  { base, names = [base] },
  { run = defaultRun, dir = listDir(), alive } = {}
) {
  if (process.platform === 'win32') return { state: 'unknown', why: 'not checked on Windows' };
  const lp = listeningProcesses(run);
  if (!lp.ok) return { state: 'unknown', why: lp.why };
  const procs = lp.procs.filter((p) => p.pid !== process.pid && commandIsProduct(p.command, names));
  if (!procs.length) return { state: 'not-running' };
  const entries = readLiveEntries(dir, alive ? { alive } : {}).filter(
    (e) => nameOfProduct(e.name, base) || procs.some((p) => p.pid === e.pid)
  );
  if (entries.length) return { state: 'listed', entries, procs };
  return { state: 'not-listed', procs };
}

/**
 * Check one product. `profile` is the parsed project profile (null when there
 * is none), `standard` its readProductStandard() result, `probe` a reader
 * { tree() -> { ok, files: Map }, read(rel) -> text | null } (local-verify's
 * repoFileProbe, or a fixture folder in tests). `repo` is the repo name, the
 * base name when the profile names none. `local` turns on the not-on-the-list
 * check, with `run` and `dir` for its process table and list folder.
 *
 * Returns { exempt, reason?, name, nameSource, findings: [{ check, actual,
 * detail }], scanned: { files, total } | null, onList?, unknown: [why] }.
 */
export function checkLocalNames({
  profile,
  standard,
  probe,
  repo,
  local = false,
  run = defaultRun,
  dir,
  alive
}) {
  if (standard?.exempt) {
    return {
      exempt: true,
      reason: `${standard.kind}: ${standard.reason}`,
      findings: [],
      unknown: []
    };
  }
  const findings = [];
  const unknown = [];
  const block = readLocalNamesBlock(profile);
  const fallback = String(repo || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
  const name = block.state === 'ok' ? block.name : fallback;

  let scanned = null;
  let registers = false;
  let optsIn = false;
  const tree = probe?.tree();
  if (!tree || !tree.ok) {
    unknown.push(`source not read: ${tree?.error || 'no tree'}`);
  } else {
    const pick = pickScanFiles(tree.files.keys());
    scanned = { files: pick.files.length, total: pick.total };
    const ports = [];
    for (const rel of pick.files) {
      const text = probe.read(rel);
      if (text === null || text === undefined) continue;
      if (rel !== 'package.json' && registersName(text)) registers = true;
      if (rel !== 'package.json' && OPTS_IN.test(text)) optsIn = true;
      for (const h of findFixedPorts(text)) ports.push({ file: rel, ...h });
    }
    for (const p of ports) {
      findings.push({
        check: 'fixed-default-port',
        actual: p.port,
        file: p.file,
        line: p.line,
        detail: `${p.file}:${p.line} \`${p.text}\`; listen on port 0 unless a setting names a port`
      });
    }
  }

  if (block.state === 'missing') {
    findings.push({
      check: 'no-name',
      actual: 'no local_names block',
      detail: '.pHive/project-profile.yaml has no `local_names: { name }`'
    });
  } else if (block.state === 'invalid') {
    findings.push({ check: 'no-name', actual: 'invalid name', detail: block.why });
  } else if (scanned && !registers) {
    const partial = scanned.files < scanned.total;
    findings.push({
      check: 'no-name',
      actual: 'not registered',
      detail:
        `declares ${name}, but no source file registers it (lib/local-names or LOCAL_NAMES_DIR)` +
        (partial ? `; read ${scanned.files} of ${scanned.total} source files` : '')
    });
  }

  // Only for a product that has a name: without one, `no-name` is the finding.
  // A tree that could not be read stays unknown.
  if (block.state === 'ok' && scanned && registers) {
    const says = profile.local_names.tailnet;
    let detail = tailnetChoiceProblem(profile);
    if (!detail && says !== 'none' && !optsIn) {
      detail = `declares tailnet: ${says}, but no source file read opts in (docs/local-names.md section 9)`;
    }
    if (detail) findings.push({ check: 'no-tailnet-name', actual: says ?? 'not set', detail });
  }

  let onList;
  if (local && name) {
    const names = new Set([name, fallback].filter(Boolean));
    onList = checkOnList({ base: name, names }, { run, dir: dir ?? listDir(), alive });
    if (onList.state === 'not-listed') {
      findings.push({
        check: 'not-on-the-list',
        actual: onList.procs.map((p) => p.pid),
        detail:
          `${onList.procs.map((p) => `pid ${p.pid} (${p.command.slice(0, 80)})`).join(', ')} ` +
          `listens on this computer, but the list has no live ${name} entry`
      });
    } else if (onList.state === 'unknown') unknown.push(`not on the list: ${onList.why}`);
  }

  return {
    exempt: false,
    name: name || null,
    nameSource: block.state === 'ok' ? 'profile' : 'repo name',
    findings,
    scanned,
    ...(onList ? { onList: onList.state } : {}),
    unknown
  };
}

/** One section for the non-JSON maintain report. */
export function formatLocalNames(ln) {
  if (!ln) return [];
  if (ln.exempt) return [`local names: exempt (${ln.reason})`];
  const head =
    ln.findings.length === 0
      ? 'local names: no findings'
      : `local names: ${ln.findings.length} finding(s) [advisory]`;
  const bits = [];
  if (ln.scanned) bits.push(`read ${ln.scanned.files} of ${ln.scanned.total} source files`);
  bits.push(ln.onList ? `on the list: ${ln.onList}` : 'on the list: not checked (local only)');
  return [
    `${head} (${bits.join('; ')})`,
    ...ln.findings.map((f) => `  - ${f.check}: ${f.detail}`),
    ...ln.unknown.map((w) => `  - unknown: ${w}`)
  ];
}

/**
 * The check-up's `local_names` piece (docs/checkup.md): { status, why }.
 * Exempt is not_needed; any finding is missing; a read that could not tell is
 * unknown, never missing; otherwise there.
 */
export function localNamesPiece(ln) {
  if (!ln) return { status: 'unknown', why: 'not checked' };
  if (ln.exempt) return { status: 'not_needed', why: ln.reason };
  if (ln.findings.length) {
    return { status: 'missing', why: ln.findings.map((f) => f.check).join(', ') };
  }
  if (ln.unknown.length) return { status: 'unknown', why: ln.unknown.join('; ') };
  return { status: 'there', why: `opens as ${ln.name}.localhost` };
}
