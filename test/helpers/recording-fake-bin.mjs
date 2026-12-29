#!/usr/bin/env node
// The one program behind the recording fakes' `gh`, `git` and `multica` shims
// (test/helpers/recording-fakes.mjs, vs-01). Invoked as
//   node recording-fake-bin.mjs <gh|git|multica> <argv...>
// It appends one JSON line per call to $FAKE_STATE/record.jsonl and answers:
//
// - git: real git; the fakes' global config maps every GitHub URL onto a local
//   bare repo under $FAKE_STATE/remotes/<owner>/<repo>.git (url.insteadOf). A `push` also records what
//   reached the remote: per updated ref, the new commits' messages and every
//   changed file's bytes, read from the pushed objects (not the working tree).
// - gh: a small GitHub emulator over those bare repos (repo view/create, the
//   branches, contents, trees, compare, protection and repo-settings API, pr
//   list/create), after any matching rule in $FAKE_STATE/rules.json.
// - multica: rules first, then empty lists and deterministic ids.
//
// Never touches the network. Only test code runs this.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const STATE = process.env.FAKE_STATE;
const REAL_GIT = process.env.FAKE_REAL_GIT || 'git';
const [bin, ...argv] = process.argv.slice(2);
const REMOTES = path.join(STATE, 'remotes');
const RECORD = path.join(STATE, 'record.jsonl');

function readStdin() {
  try {
    if (process.stdin.isTTY) return undefined;
    const buf = fs.readFileSync(0);
    return buf.length ? buf.toString('utf8') : undefined;
  } catch {
    return undefined;
  }
}

function record(entry) {
  fs.appendFileSync(RECORD, `${JSON.stringify(entry)}\n`);
}

function finish({ code = 0, stdout = '', stderr = '' }) {
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exit(code);
}

function nextCounter(name) {
  const p = path.join(STATE, `counter-${name}`);
  const n = (fs.existsSync(p) ? Number(fs.readFileSync(p, 'utf8')) : 0) + 1;
  fs.writeFileSync(p, String(n));
  return n;
}

// --- rules -------------------------------------------------------------------
// rules.json: [{ bin, match: <regex over argv joined by spaces>, code, stdout,
// stderr, times? }]. The first matching rule with uses left answers the call.
function matchRule(joined) {
  const p = path.join(STATE, 'rules.json');
  if (!fs.existsSync(p)) return null;
  const rules = JSON.parse(fs.readFileSync(p, 'utf8'));
  const usesPath = path.join(STATE, 'rule-uses.json');
  const uses = fs.existsSync(usesPath) ? JSON.parse(fs.readFileSync(usesPath, 'utf8')) : {};
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (r.bin !== bin || !new RegExp(r.match).test(joined)) continue;
    if (r.times !== undefined && (uses[i] || 0) >= r.times) continue;
    uses[i] = (uses[i] || 0) + 1;
    fs.writeFileSync(usesPath, JSON.stringify(uses));
    return {
      code: r.code ?? 0,
      stdout: typeof r.stdout === 'string' ? r.stdout : r.stdout ? JSON.stringify(r.stdout) : '',
      stderr: r.stderr || ''
    };
  }
  return null;
}

// --- bare remotes ------------------------------------------------------------
const GITHUB_URL =
  /^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/;

const remoteDir = (slug) => path.join(REMOTES, `${slug}.git`);
const remoteExists = (slug) => fs.existsSync(path.join(remoteDir(slug), 'HEAD'));

function git(args, opts = {}) {
  return execFileSync(REAL_GIT, args, {
    encoding: opts.encoding === 'buffer' ? undefined : 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts
  });
}
function gitTry(args, opts) {
  try {
    return git(args, opts);
  } catch {
    return null;
  }
}
const bareGit = (slug, args, opts) => gitTry(['--git-dir', remoteDir(slug), ...args], opts);

function settingsPath(slug) {
  return path.join(REMOTES, `${slug}.settings.json`);
}
function readSettings(slug) {
  const p = settingsPath(slug);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
}
function writeSettings(slug, s) {
  fs.mkdirSync(path.dirname(settingsPath(slug)), { recursive: true });
  fs.writeFileSync(settingsPath(slug), JSON.stringify(s, null, 2));
}

function refsOf(slug) {
  const out = bareGit(slug, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']);
  const refs = {};
  for (const line of (out || '').split('\n').filter(Boolean)) {
    const [ref, sha] = line.split(' ');
    refs[ref] = sha;
  }
  return refs;
}

function defaultBranch(slug) {
  const s = readSettings(slug);
  if (s.default_branch) return s.default_branch;
  const branches = Object.keys(refsOf(slug)).map((r) => r.replace('refs/heads/', ''));
  if (branches.includes('main')) return 'main';
  return branches[0] || 'main';
}

function blobText(buf) {
  const s = buf.toString('utf8');
  return Buffer.from(s, 'utf8').equals(buf) ? { content: s } : { base64: buf.toString('base64') };
}

// What one pushed commit changed against its first parent, with file bytes.
function commitChanges(gitDir, sha) {
  const message = git(['--git-dir', gitDir, 'log', '-1', '--format=%B', sha]).replace(/\n+$/, '');
  const diff = git([
    '--git-dir',
    gitDir,
    'diff-tree',
    '-r',
    '--root',
    '--no-commit-id',
    '--no-renames',
    '-z',
    sha
  ]);
  // -z raw format: ":<srcmode> <dstmode> <src> <dst> <status>\0<path>\0"
  const parts = diff.split('\0').filter((x) => x !== '');
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, dstMode, , , status] = parts[i].replace(/^:/, '').split(' ');
    const file = parts[i + 1];
    if (status === 'D') {
      files.push({ path: file, deleted: true });
      continue;
    }
    const buf = git(['--git-dir', gitDir, 'cat-file', 'blob', `${sha}:${file}`], {
      encoding: 'buffer'
    });
    files.push({ path: file, mode: dstMode, status, ...blobText(buf) });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { message, files };
}

function slugForUrl(url) {
  const m = String(url || '').match(/^file:\/\/(.+)\.git$/);
  if (!m || !m[1].startsWith(REMOTES + path.sep)) return null;
  return path.relative(REMOTES, m[1]).split(path.sep).join('/');
}

// --- git ---------------------------------------------------------------------
// GitHub URLs reach the bare remotes through `url.<file>.insteadOf` in the
// fakes' global git config, so checkouts keep their GitHub-looking origin.
// `remote get-url` answers with that configured URL (real git would expand it).
function slugOfUrl(url) {
  const gh = String(url || '').match(GITHUB_URL);
  if (gh) return `${gh[1]}/${gh[2]}`;
  return slugForUrl(url);
}

function runGit() {
  let i = 0;
  let cwd = process.cwd();
  while (i < argv.length && argv[i].startsWith('-')) {
    if (argv[i] === '-C') {
      cwd = path.resolve(cwd, argv[i + 1]);
      i += 2;
    } else if (['-c', '--git-dir', '--work-tree'].includes(argv[i])) i += 2;
    else i += 1;
  }
  const sub = argv[i];
  const entry = { bin, argv, cwd: process.cwd() };

  if (sub === 'remote' && argv[i + 1] === 'get-url' && !argv.includes('--push')) {
    const name = argv[i + 2] || 'origin';
    const url = gitTry(['-C', cwd, 'config', '--get', `remote.${name}.url`]);
    record({ ...entry, code: url === null ? 2 : 0 });
    if (url === null) finish({ code: 2, stderr: `error: No such remote '${name}'\n` });
    finish({ code: 0, stdout: url });
  }

  let pushSlug = null;
  let before = null;
  if (sub === 'push') {
    const rest = argv.slice(i + 1).filter((a) => !a.startsWith('-'));
    const remote = rest[0] || 'origin';
    const url = gitTry(['-C', cwd, 'config', '--get', `remote.${remote}.url`])?.trim() || remote;
    pushSlug = slugOfUrl(url);
    if (pushSlug && remoteExists(pushSlug)) before = refsOf(pushSlug);
    else pushSlug = null;
  }

  const r = spawnSync(REAL_GIT, argv, { encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'] });
  if (pushSlug && r.status === 0) {
    const after = refsOf(pushSlug);
    const gitDir = remoteDir(pushSlug);
    const oldTips = Object.values(before);
    const refs = [];
    for (const ref of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      if (before[ref] === after[ref]) continue;
      const branch = ref.replace('refs/heads/', '');
      if (!after[ref]) {
        refs.push({ branch, deleted: true });
        continue;
      }
      const shas = git([
        '--git-dir',
        gitDir,
        'rev-list',
        '--reverse',
        after[ref],
        ...oldTips.map((s) => `^${s}`)
      ])
        .split('\n')
        .filter(Boolean);
      refs.push({
        branch,
        created: !before[ref],
        commits: shas.map((s) => commitChanges(gitDir, s))
      });
    }
    entry.push = { repo: pushSlug, refs };
  }
  record({ ...entry, code: r.status ?? 1 });
  finish({ code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr });
}

// --- gh ----------------------------------------------------------------------
const notFound = (what = 'Not Found') => ({
  code: 1,
  stderr: `gh: ${what} (HTTP 404)\n`
});

function flagValue(args, name) {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

function getPath(obj, expr) {
  if (expr === '.') return obj;
  let cur = [obj];
  for (const part of expr.replace(/^\./, '').split('.')) {
    if (part === '[]') cur = cur.flatMap((x) => (Array.isArray(x) ? x : []));
    else if (part.endsWith('[]')) {
      const k = part.slice(0, -2);
      cur = cur.flatMap((x) => (x && Array.isArray(x[k]) ? x[k] : []));
    } else cur = cur.map((x) => (x == null ? null : x[part] === undefined ? null : x[part]));
  }
  return cur;
}

function jqOut(values) {
  return values
    .map((v) => (typeof v === 'string' ? v : JSON.stringify(v)))
    .map((s) => `${s}\n`)
    .join('');
}

// The jq filters Vulcan passes, evaluated in JS.
function applyJq(data, jq) {
  if (jq === undefined) return `${JSON.stringify(data)}\n`;
  if (jq === '.tree[] | select(.type == "blob") | "\\(.mode) \\(.path)"') {
    return jqOut(data.tree.filter((t) => t.type === 'blob').map((t) => `${t.mode} ${t.path}`));
  }
  if (jq === '.[] | select(.pull_request == null) | .html_url') {
    return jqOut(data.filter((x) => x.pull_request == null).map((x) => x.html_url));
  }
  if (jq.startsWith('[.[] | {number')) {
    return `${JSON.stringify(
      data.map((p) => ({
        number: p.number,
        head: p.head?.ref,
        sha: p.head?.sha,
        created_at: p.created_at,
        url: p.html_url,
        title: p.title
      }))
    )}\n`;
  }
  if (jq.startsWith('{ahead_by')) {
    return `${JSON.stringify({
      ahead_by: data.ahead_by,
      behind_by: data.behind_by,
      oldest: data.commits?.[0]?.commit?.committer?.date ?? null
    })}\n`;
  }
  const proj = jq.match(/^\{([a-z_,]+)\}$/);
  if (proj) {
    return `${JSON.stringify(Object.fromEntries(proj[1].split(',').map((k) => [k, data[k] ?? null])))}\n`;
  }
  if (/^\.[A-Za-z_.[\]]*$/.test(jq)) return jqOut(getPath(data, jq));
  throw new Error(`recording fake gh: unsupported --jq ${jq}`);
}

const REPO_SETTING_DEFAULTS = {
  allow_rebase_merge: true,
  allow_squash_merge: true,
  allow_merge_commit: true,
  delete_branch_on_merge: false
};

function treeOf(slug, ref) {
  const out = bareGit(slug, ['ls-tree', '-r', '-t', ref]);
  if (out === null) return null;
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [meta, p] = line.split('\t');
      const [mode, type, sha] = meta.split(' ');
      return { path: p, mode, type, sha };
    });
}

function apiGet(slug, rest, query) {
  if (!remoteExists(slug)) return notFound();
  const ref = query.get('ref') || defaultBranch(slug);
  if (rest === '') {
    const s = readSettings(slug);
    return {
      data: {
        name: slug.split('/')[1],
        full_name: slug,
        private: s.private ?? true,
        default_branch: defaultBranch(slug),
        ...REPO_SETTING_DEFAULTS,
        ...s
      }
    };
  }
  if (rest === 'branches') {
    return {
      data: Object.keys(refsOf(slug))
        .map((r) => r.replace('refs/heads/', ''))
        .sort()
        .slice(0, 30)
        .map((name) => ({ name, commit: { sha: refsOf(slug)[`refs/heads/${name}`] } }))
    };
  }
  let m = rest.match(/^branches\/([^/]+)\/protection$/);
  if (m) {
    const name = decodeURIComponent(m[1]);
    if (!refsOf(slug)[`refs/heads/${name}`]) return notFound('Branch not found');
    const prot = readSettings(slug).protection?.[name];
    if (!prot) return notFound('Branch not protected');
    return { data: { url: `https://api.github.com/repos/${slug}/branches/${name}/protection` } };
  }
  m = rest.match(/^branches\/(.+)$/);
  if (m) {
    const name = decodeURIComponent(m[1]);
    const sha = refsOf(slug)[`refs/heads/${name}`];
    return sha ? { data: { name, commit: { sha } } } : notFound('Branch not found');
  }
  // vs-08: the working-branch head the override reader pins its read to.
  m = rest.match(/^commits\/(.+)$/);
  if (m) {
    const name = decodeURIComponent(m[1]);
    const sha = refsOf(slug)[`refs/heads/${name}`];
    return sha ? { data: { sha } } : notFound('No commit found for SHA');
  }
  m = rest.match(/^contents\/?(.*)$/);
  if (m) {
    const rel = decodeURIComponent(m[1]).replace(/\/$/, '');
    const tree = treeOf(slug, ref);
    if (!tree) return notFound();
    const node = tree.find((t) => t.path === rel);
    if (rel === '' || node?.type === 'tree') {
      const prefix = rel ? `${rel}/` : '';
      return {
        data: tree
          .filter((t) => t.path.startsWith(prefix) && !t.path.slice(prefix.length).includes('/'))
          .map((t) => ({
            name: t.path.slice(prefix.length),
            path: t.path,
            type: t.type === 'tree' ? 'dir' : 'file',
            sha: t.sha
          }))
      };
    }
    if (!node) return notFound();
    const buf = bareGit(slug, ['cat-file', 'blob', node.sha], { encoding: 'buffer' });
    return {
      data: {
        type: 'file',
        name: path.posix.basename(rel),
        path: rel,
        sha: node.sha,
        encoding: 'base64',
        content: `${buf
          .toString('base64')
          .replace(/(.{60})/g, '$1\n')
          .replace(/\n$/, '')}\n`
      }
    };
  }
  m = rest.match(/^git\/trees\/(.+)$/);
  if (m) {
    const tree = treeOf(slug, decodeURIComponent(m[1]));
    if (!tree) return notFound();
    return {
      data: {
        tree: tree.map((t) => ({ path: t.path, mode: t.mode, type: t.type, sha: t.sha }))
      }
    };
  }
  m = rest.match(/^compare\/(.+)\.\.\.(.+)$/);
  if (m) {
    const [base, head] = [decodeURIComponent(m[1]), decodeURIComponent(m[2])];
    const ahead = bareGit(slug, ['rev-list', '--count', `${base}..${head}`]);
    const behind = bareGit(slug, ['rev-list', '--count', `${head}..${base}`]);
    if (ahead === null || behind === null) return notFound();
    const oldest = bareGit(slug, ['log', '--reverse', '--format=%cI', `${base}..${head}`]);
    const first = (oldest || '').split('\n').filter(Boolean)[0];
    return {
      data: {
        ahead_by: Number(ahead),
        behind_by: Number(behind),
        commits: first ? [{ commit: { committer: { date: first } } }] : []
      }
    };
  }
  if (/^(pulls|issues|hooks)(\?|$)/.test(rest)) return { data: [] };
  return notFound();
}

// -f/-F key=value pairs into a nested object (enough for the writes Vulcan makes).
function fields(args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    if (!['-f', '-F', '--field', '--raw-field'].includes(args[i])) continue;
    const kv = args[i + 1];
    const eq = kv.indexOf('=');
    let v = kv.slice(eq + 1);
    if (args[i] !== '-f' && args[i] !== '--raw-field') {
      if (v === 'true' || v === 'false' || v === 'null') v = JSON.parse(v);
      else if (/^\d+$/.test(v)) v = Number(v);
    }
    out[kv.slice(0, eq)] = v;
  }
  return out;
}

function ghApi(args) {
  const VALUE_FLAGS = ['-X', '--method', '--jq', '-q', '-f', '-F', '--field', '--raw-field', '-H', '--header', '--input', '-t', '--template'];
  const target = args.find(
    (a, i) => i > 0 && !a.startsWith('-') && !VALUE_FLAGS.includes(args[i - 1])
  );
  const method = (flagValue(args, '-X') || flagValue(args, '--method') || 'GET').toUpperCase();
  const jq = flagValue(args, '--jq');
  const url = new URL(`https://x/${String(target || '').replace(/^\//, '')}`);
  const m = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/?(.*)$/);
  if (!m) return notFound();
  const slug = m[1];
  const rest = m[2];
  if (method === 'GET') {
    const res = apiGet(slug, rest, url.searchParams);
    if (!res.data) return res;
    return { code: 0, stdout: applyJq(res.data, jq) };
  }
  if (!remoteExists(slug)) return notFound();
  const s = readSettings(slug);
  if (method === 'PATCH' && rest === '') {
    // GitHub stores repo settings as booleans whichever way gh sent them.
    const patch = Object.fromEntries(
      Object.entries(fields(args)).map(([k, v]) => [k, v === 'true' ? true : v === 'false' ? false : v])
    );
    writeSettings(slug, { ...s, ...patch });
    return { code: 0, stdout: applyJq({ full_name: slug, ...fields(args) }, jq) };
  }
  const prot = rest.match(/^branches\/([^/]+)\/protection$/);
  if (prot && method === 'PUT') {
    writeSettings(slug, {
      ...s,
      protection: { ...(s.protection || {}), [decodeURIComponent(prot[1])]: fields(args) }
    });
    return { code: 0, stdout: applyJq({ url: `repos/${slug}/branches/${prot[1]}/protection` }, jq) };
  }
  return { code: 0, stdout: applyJq({}, jq) };
}

function runGh() {
  const [sub, sub2] = argv;
  if (sub === 'api') return ghApi(argv);
  if (sub === 'repo' && sub2 === 'view') {
    const slug = argv[2];
    if (!remoteExists(slug))
      return { code: 1, stderr: `GraphQL: Could not resolve to a Repository with the name '${slug}'.\n` };
    return { code: 0, stdout: `${JSON.stringify({ name: slug.split('/')[1] })}\n` };
  }
  if (sub === 'repo' && sub2 === 'create') {
    const slug = argv[2];
    fs.mkdirSync(path.dirname(remoteDir(slug)), { recursive: true });
    git(['init', '--quiet', '--bare', '--initial-branch=main', remoteDir(slug)]);
    writeSettings(slug, { private: !argv.includes('--public') });
    return { code: 0, stdout: `https://github.com/${slug}\n` };
  }
  if (sub === 'pr' && sub2 === 'list') return { code: 0, stdout: '[]\n' };
  if (sub === 'pr' && sub2 === 'create') {
    const slug = flagValue(argv, '--repo') || 'unknown/unknown';
    const n = nextCounter(`pr-${slug.replace(/[^A-Za-z0-9]+/g, '-')}`);
    return { code: 0, stdout: `https://github.com/${slug}/pull/${n}\n` };
  }
  if (sub === 'issue' && sub2 === 'list') return { code: 0, stdout: '[]\n' };
  return { code: 1, stderr: `recording fake gh: no answer for: gh ${argv.join(' ')}\n` };
}

// --- multica -----------------------------------------------------------------
// A tiny stateful workspace in $FAKE_STATE/multica.json ({ <kind>: [rows] },
// seeded by the scenario): `<kind> list` returns the rows, `create` adds one
// built from the flags, `get`/`update` find one by id, `repo add` registers a URL.
const MULTICA_VALUE_FLAGS = new Set([
  '--profile',
  '--output',
  '--workspace-id',
  '--title',
  '--name',
  '--description',
  '--instructions',
  '--runtime-id',
  '--model',
  '--permission-mode',
  '--status',
  '--priority',
  '--assignee',
  '--assignee-id',
  '--parent',
  '--project',
  '--description-file',
  '--content',
  '--content-file',
  '--limit',
  '--stage',
  '--due-date'
]);

function multicaArgs() {
  const words = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      if (MULTICA_VALUE_FLAGS.has(a)) opts[a.slice(2)] = argv[++i];
      else opts[a.slice(2)] = true;
    } else words.push(a);
  }
  return { words, opts };
}

function runMultica() {
  const p = path.join(STATE, 'multica.json');
  const db = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
  const save = () => fs.writeFileSync(p, JSON.stringify(db, null, 2));
  const { words, opts } = multicaArgs();
  const [kind, verb, target] = words;
  const rows = (db[kind] ||= []);
  const json = (v) => ({ code: 0, stdout: `${JSON.stringify(v, null, 2)}\n` });
  if (verb === 'list') return json(rows);
  if (kind === 'repo' && verb === 'add') {
    rows.push({ url: target });
    save();
    return json({ url: target });
  }
  const fields = { ...opts };
  for (const k of ['profile', 'output', 'workspace-id', 'public-to-workspace']) delete fields[k];
  const shaped = Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [k.replace(/-/g, '_'), v])
  );
  if (opts['public-to-workspace']) shaped.invocation_targets = [{ target_type: 'workspace' }];
  if (verb === 'create') {
    const n = nextCounter(`multica-${kind}`);
    const row = {
      id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      ...(kind === 'issue' ? { identifier: `GOLD-${n}` } : {}),
      ...shaped
    };
    rows.push(row);
    save();
    return json(row);
  }
  if (verb === 'get' || verb === 'update') {
    const row = rows.find((r) => r.id === target || r.identifier === target);
    if (!row) return { code: 1, stderr: `${kind} ${target} not found\n` };
    if (verb === 'update') Object.assign(row, shaped);
    save();
    return json(row);
  }
  return json({});
}

// --- main --------------------------------------------------------------------
if (bin === 'git') runGit();
else {
  const stdin = readStdin();
  const entry = { bin, argv, cwd: process.cwd(), ...(stdin !== undefined ? { stdin } : {}) };
  let res;
  try {
    res = matchRule(argv.join(' ')) || (bin === 'gh' ? runGh() : runMultica());
  } catch (e) {
    res = { code: 1, stderr: `recording fake ${bin}: ${e.message}\n` };
  }
  record({ ...entry, code: res.code ?? 0 });
  finish(res);
}
