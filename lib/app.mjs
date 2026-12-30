// `vulcan app install|start|stop|update|record <product>` (PANT-4453, part of
// vulcan#136): install, start, stop and update a product on this computer
// from its own GitHub releases, so its makers use the same package as
// everybody else.
//
//   install  the newest release package for this system: an AppImage (else a
//            .deb) on Linux, a .dmg on macOS. An AppImage goes to
//            ~/Applications/<name>.AppImage with a desktop entry; a .deb goes
//            through dpkg; a .dmg's .app is copied to /Applications (or
//            ~/Applications when that is not writable).
//   start    through the system's own way: `gtk-launch <desktop id>` on Linux,
//            `open -a <app>` on macOS. No port is assumed: the product opens
//            at its local name (http://<name>.localhost, vulcan#134).
//   stop     `osascript ... quit` on macOS; on Linux a TERM to the pid the app
//            wrote to the local-names list, else to the process running the
//            installed file.
//   update   the newest release over the installed one. It never touches the
//            data folder (vulcan#64); with --data-dir it checksums the folder
//            before and after and records whether it is the same.
//   record   a draft install-test record (templates/install-test/record.yaml)
//            from the evidence the other actions wrote.
//
// Every side effect goes through `run` (lib/exec.mjs) and the injected `io`,
// so tests use a fake runner and a temp home: nothing is installed in CI.
//
// Each action appends one line to ${VULCAN_HOME:-~/.vulcan}/apps/<name>/evidence.jsonl
// and the install record (what is installed, where) is
// ${VULCAN_HOME:-~/.vulcan}/apps/<name>/installed.json.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run as defaultRun } from './exec.mjs';
import { checkSlug, classifyFailure } from './repo-read.mjs';

export const APP_ACTIONS = ['install', 'start', 'stop', 'update', 'record'];

/** A local name: one lowercase DNS label (docs/local-names.md). */
const NAME_RE = /^(?!(?:localhost|www|front-door)$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The real filesystem, the default `io`. Tests pass their own or a temp home. */
export const realIo = {
  exists: (p) => fs.existsSync(p),
  readFile: (p) => fs.readFileSync(p, 'utf8'),
  writeFile: (p, text, mode) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text, mode ? { mode } : undefined);
  },
  appendFile: (p, text) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.appendFileSync(p, text);
  },
  readdir: (p) => fs.readdirSync(p),
  mkdir: (p) => fs.mkdirSync(p, { recursive: true }),
  mkdtemp: (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix)),
  rm: (p) => fs.rmSync(p, { recursive: true, force: true }),
  writable: (p) => {
    try {
      fs.accessSync(p, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  },
  sleep: (ms) => {
    if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  }
};

/** This computer: { platform: linux|macos, arch: x64|arm64, home, vulcanHome }. */
export function thisSystem(env = process.env) {
  const platform =
    process.platform === 'darwin' ? 'macos' : process.platform === 'linux' ? 'linux' : null;
  const home = env.HOME || os.homedir();
  return {
    platform,
    arch: process.arch,
    home,
    vulcanHome: env.VULCAN_HOME || path.join(home, '.vulcan'),
    localNamesDir: localNamesDir(platform, home, env)
  };
}

/** The local-names list folder (docs/local-names.md), or null. */
export function localNamesDir(platform, home, env = process.env) {
  if (env.LOCAL_NAMES_DIR) return env.LOCAL_NAMES_DIR;
  if (platform === 'macos') return path.join(home, 'Library/Application Support/local-names');
  if (platform === 'linux') {
    if (env.XDG_RUNTIME_DIR) return path.join(env.XDG_RUNTIME_DIR, 'local-names');
    const uid = process.getuid?.();
    if (uid !== undefined) {
      const runtime = path.join('/run/user', String(uid));
      const dir = fs.statSync(runtime, { throwIfNoEntry: false });
      if (dir?.isDirectory() && dir.uid === uid) return path.join(runtime, 'local-names');
    }
    return path.join(env.XDG_STATE_HOME || path.join(home, '.local/state'), 'local-names');
  }
  return null;
}

/**
 * `<owner/repo>` or a bare local name already installed here ->
 * { slug, name } | { error }. The local name defaults to the repo name.
 */
export function resolveProduct(product, { name, sys, io = realIo } = {}) {
  if (typeof product !== 'string' || !product) return { error: 'name a product: <owner/repo>' };
  if (product.includes('/')) {
    if (!checkSlug(product)) return { error: `not a repo: ${product}` };
    const local = (name || product.split('/')[1]).toLowerCase();
    if (!NAME_RE.test(local))
      return { error: `"${local}" is not a local name; pass --name <a-z0-9->` };
    return { slug: product, name: local };
  }
  const local = product.toLowerCase();
  if (!NAME_RE.test(local)) return { error: `not a product: ${product}` };
  const state = readState(sys, local, io);
  if (!state) return { error: `${local} is not installed here; name it as <owner/repo>` };
  return { slug: state.slug, name: local };
}

const appDir = (sys, name) => path.join(sys.vulcanHome, 'apps', name);
const statePath = (sys, name) => path.join(appDir(sys, name), 'installed.json');
export const evidencePath = (sys, name) => path.join(appDir(sys, name), 'evidence.jsonl');

export function readState(sys, name, io = realIo) {
  const p = statePath(sys, name);
  if (!io.exists(p)) return null;
  try {
    return JSON.parse(io.readFile(p));
  } catch {
    return null;
  }
}

// Arch words in release asset names.
const ARCH_WORDS = {
  x64: /(x86_64|amd64|x64)/i,
  arm64: /(aarch64|arm64)/i
};
const OTHER_ARCH = { x64: ARCH_WORDS.arm64, arm64: ARCH_WORDS.x64 };

/**
 * The release asset to install on this system, or null. Linux prefers an
 * AppImage (no root needed), then a .deb; macOS takes a .dmg. An asset named
 * for the other arch is never picked; one named for neither (universal) is.
 */
export function pickPackage(assetNames, platform, arch) {
  const kinds =
    platform === 'linux'
      ? [
          ['appimage', /\.AppImage$/i],
          ['deb', /\.deb$/i]
        ]
      : platform === 'macos'
        ? [['dmg', /\.dmg$/i]]
        : [];
  for (const [kind, re] of kinds) {
    const fits = (assetNames || []).filter(
      (n) => re.test(n) && !(OTHER_ARCH[arch] && OTHER_ARCH[arch].test(n))
    );
    const exact = fits.find((n) => ARCH_WORDS[arch] && ARCH_WORDS[arch].test(n));
    const pick = exact || fits[0];
    if (pick) return { kind, asset: pick };
  }
  return null;
}

/** The latest release: { state: 'ok', tag, assets } | { state: 'missing'|'unknown', why }. */
export function latestRelease(run, slug) {
  const r = run('gh', [
    'api',
    `repos/${slug}/releases/latest`,
    '--jq',
    '[.tag_name, (.assets[].name)] | join("\\n")'
  ]);
  if (r.code !== 0) {
    const f = classifyFailure(r);
    return f.state === 'missing'
      ? { state: 'missing', why: 'no release' }
      : { state: 'unknown', why: f.why };
  }
  const [tag, ...assets] = (r.stdout || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tag) return { state: 'unknown', why: 'release without a tag' };
  return { state: 'ok', tag, assets };
}

const versionOf = (tag) => String(tag || '').replace(/^v/, '');

/**
 * A checksum of a data folder: sha256 over "<sha256>  <relative path>" lines
 * of every file, sorted by path. Null when the folder does not exist. Reads
 * only; never changes the folder.
 */
export function dataChecksum(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) files.push(p);
    }
  };
  walk(dir);
  files.sort();
  const outer = crypto.createHash('sha256');
  for (const f of files) {
    const h = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    outer.update(`${h}  ${path.relative(dir, f)}\n`);
  }
  return outer.digest('hex');
}

function evidence(sys, name, io, entry) {
  const line = { at: new Date().toISOString(), ...entry };
  io.appendFile(evidencePath(sys, name), `${JSON.stringify(line)}\n`);
  return line;
}

/** A runner wrapper that keeps the commands it ran, for the evidence line. */
function recording(run) {
  const commands = [];
  const r = (cmd, args = [], opts) => {
    const res = run(cmd, args, opts);
    commands.push({ cmd: [cmd, ...args].join(' '), code: res.code });
    return res;
  };
  return { run: r, commands };
}

const fail = (why, extra = {}) => ({ ok: false, why, ...extra });

// Install the downloaded file; returns the facts start/stop need, or { error }.
function installLinuxAppImage({ run, io, sys, name, file }) {
  const dest = path.join(sys.home, 'Applications', `${name}.AppImage`);
  io.mkdir(path.dirname(dest));
  const cp = run('install', ['-m', '755', file, dest]);
  if (cp.code !== 0) return { error: `copy failed: ${cp.stderr.trim()}` };
  const desktopId = `vulcan-${name}`;
  const entry = [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${name}`,
    `Exec="${dest}" %U`,
    `Icon=${name}`,
    'Terminal=false',
    'Categories=Utility;',
    `X-Vulcan-Product=${name}`,
    ''
  ].join('\n');
  io.writeFile(path.join(sys.home, '.local/share/applications', `${desktopId}.desktop`), entry);
  run('update-desktop-database', [path.join(sys.home, '.local/share/applications')]);
  return { path: dest, exec: dest, desktopId };
}

function installLinuxDeb({ run, file }) {
  const pkg = run('dpkg-deb', ['-f', file, 'Package']);
  if (pkg.code !== 0) return { error: `not a .deb: ${pkg.stderr.trim()}` };
  const pkgName = pkg.stdout.trim();
  // -n: never prompt. Without passwordless sudo, say what to run.
  const inst = run('sudo', ['-n', 'dpkg', '-i', file]);
  if (inst.code !== 0)
    return { error: `dpkg -i needs root; run: sudo dpkg -i ${file} (${inst.stderr.trim()})` };
  const list = run('dpkg', ['-L', pkgName]);
  const lines = (list.stdout || '').split('\n').map((s) => s.trim());
  const desktop = lines.find((l) => /^\/usr\/share\/applications\/[^/]+\.desktop$/.test(l));
  const exec = lines.find((l) => /^\/usr\/bin\/[^/]+$/.test(l)) || null;
  if (!desktop) return { error: `${pkgName} installs no desktop entry` };
  return { path: `deb:${pkgName}`, exec, desktopId: path.basename(desktop, '.desktop'), pkgName };
}

function installMacDmg({ run, io, sys, file, dest }) {
  const mount = io.mkdtemp('vulcan-dmg-');
  const at = run('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, file]);
  if (at.code !== 0) {
    io.rm(mount);
    return { error: `hdiutil attach failed: ${at.stderr.trim()}` };
  }
  try {
    const app = io.readdir(mount).find((n) => n.endsWith('.app'));
    if (!app) return { error: 'the .dmg holds no .app' };
    const dir =
      dest ||
      (io.writable('/Applications') ? '/Applications' : path.join(sys.home, 'Applications'));
    const target = path.join(dir, app);
    // ditto copies the bundle with its signature and attributes; the old copy
    // goes first so no stale file survives an update.
    if (io.exists(target)) run('rm', ['-rf', target]);
    const cp = run('ditto', [path.join(mount, app), target]);
    if (cp.code !== 0) return { error: `copy failed: ${cp.stderr.trim()}` };
    return {
      path: target,
      exec: path.join(target, 'Contents/MacOS'),
      appName: app.replace(/\.app$/, '')
    };
  } finally {
    run('hdiutil', ['detach', mount, '-quiet']);
    io.rm(mount);
  }
}

/** Download and install the newest release. Shared by install and update. */
function installNewest({ run, io, sys, slug, name, dest }) {
  const rel = latestRelease(run, slug);
  if (rel.state !== 'ok') return { error: `${slug}: latest release ${rel.state} (${rel.why})` };
  const pick = pickPackage(rel.assets, sys.platform, sys.arch);
  if (!pick)
    return {
      error: `${slug} ${rel.tag} has no ${sys.platform === 'macos' ? '.dmg' : 'AppImage or .deb'} for ${sys.arch}`,
      tag: rel.tag
    };
  const dl = io.mkdtemp('vulcan-app-');
  try {
    const got = run('gh', [
      'release',
      'download',
      rel.tag,
      '-R',
      slug,
      '-p',
      pick.asset,
      '-D',
      dl,
      '--clobber'
    ]);
    if (got.code !== 0) return { error: `download failed: ${got.stderr.trim()}`, tag: rel.tag };
    const file = path.join(dl, pick.asset);
    const done =
      pick.kind === 'appimage'
        ? installLinuxAppImage({ run, io, sys, name, file })
        : pick.kind === 'deb'
          ? installLinuxDeb({ run, file })
          : installMacDmg({ run, io, sys, file, dest });
    if (done.error) return { error: done.error, tag: rel.tag, package: pick.asset };
    return { tag: rel.tag, package: pick.asset, kind: pick.kind, ...done };
  } finally {
    io.rm(dl);
  }
}

// Match only this user's executable, never a path in another program's arguments.
function processFilter(state) {
  const literal = state.exec.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
  const suffix = state.kind === 'dmg' ? '/' : '([[:space:]]|$)';
  return ['-u', String(process.getuid()), '-f', '^' + literal + suffix];
}

/** Is the installed product running? true | false. */
function isRunning(run, state) {
  if (!state.exec) return false;
  return run('pgrep', processFilter(state)).code === 0;
}

/** The product's entry in the local-names list, if it wrote one and its pid is alive. */
export function localNameEntry(sys, name, io = realIo, alive = pidAlive) {
  if (!sys.localNamesDir) return null;
  const p = path.join(sys.localNamesDir, `${name}.json`);
  if (!io.exists(p)) return null;
  try {
    const e = JSON.parse(io.readFile(p));
    if (e.schema !== 1 || e.name !== name || typeof e.url !== 'string') return null;
    const match = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/.exec(e.url);
    if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535) return null;
    // Never allow a process-group signal, init, or a value truncated to a signed PID.
    if (!Number.isInteger(e.pid) || e.pid <= 1 || e.pid > 0x7fffffff || !alive(e.pid)) return null;
    return e;
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function systemLine(run, sys) {
  if (sys.platform === 'macos') {
    const v = run('sw_vers', ['-productVersion']);
    return v.code === 0 ? `macOS ${v.stdout.trim()} (${sys.arch})` : `macOS (${sys.arch})`;
  }
  const v = run('sh', ['-c', '. /etc/os-release && echo "$PRETTY_NAME"']);
  return v.code === 0 && v.stdout.trim()
    ? `${v.stdout.trim()} (${sys.arch})`
    : `Linux (${sys.arch})`;
}

function doStart({ run, sys, state }) {
  const launch =
    sys.platform === 'macos'
      ? run('open', ['-a', state.path])
      : run('gtk-launch', [state.desktopId]);
  if (launch.code !== 0) return { launched: false, why: launch.stderr.trim() || 'launch failed' };
  return { launched: true };
}

function doStop({ run, io, sys, state, alive }) {
  if (sys.platform === 'macos') {
    const q = run('osascript', ['-e', `quit app "${state.appName.replace(/"/g, '')}"`]);
    return q.code === 0 ? { stopped: true } : { stopped: false, why: q.stderr.trim() };
  }
  const entry = localNameEntry(sys, state.name, io, alive);
  const k = entry
    ? run('kill', ['-TERM', String(entry.pid)])
    : state.exec
      ? run('pkill', ['-TERM', ...processFilter(state)])
      : { code: 1, stderr: 'no pid and no installed file to match' };
  // pkill exits 1 when nothing matched: it was not running, which is stopped.
  if (k.code === 0 || (!entry && k.code === 1 && !k.stderr)) return { stopped: true };
  return { stopped: false, why: (k.stderr || '').trim() || 'kill failed' };
}

/** Wait up to waitMs for the product to run (or stop): true when it did. */
function waitFor({ run, io, sys, state, want, waitMs, alive }) {
  const step = 500;
  for (let t = 0; ; t += step) {
    const up = isRunning(run, state) || Boolean(localNameEntry(sys, state.name, io, alive));
    if (up === want) return true;
    if (t >= waitMs) return false;
    io.sleep(step);
  }
}

/**
 * Run one action. Returns { ok, action, slug, name, ... } and writes one
 * evidence line (not for `record`, which only reads).
 *
 * opts: { product, name, dest, dataDir, waitMs, cleanSystem, tester,
 *         run, io, sys, alive }
 */
export function runApp(action, opts = {}) {
  const io = opts.io || realIo;
  const sys = opts.sys || thisSystem();
  const alive = opts.alive || pidAlive;
  const waitMs = opts.waitMs ?? 5000;
  if (!APP_ACTIONS.includes(action))
    return fail(`unknown action "${action}"; one of ${APP_ACTIONS.join(', ')}`);
  if (!sys.platform) return fail(`${process.platform} is not supported yet (Linux and macOS)`);
  const prod = resolveProduct(opts.product, { name: opts.name, sys, io });
  if (prod.error) return fail(prod.error);
  const { slug, name } = prod;
  if (action === 'record') return draftRecord({ ...opts, sys, io, name, slug });

  const rec = recording(opts.run || defaultRun);
  const run = rec.run;
  const base = { action, slug, name, platform: sys.platform };
  const done = (res) => {
    const line = evidence(sys, name, io, { ...base, ...res, commands: rec.commands });
    return { ...line, evidence: evidencePath(sys, name) };
  };
  const localUrl = `http://${name}.localhost`;

  if (action === 'install') {
    const prev = readState(sys, name, io);
    if (prev) return done({ ok: false, why: `already installed (${prev.version}); use update` });
    const got = installNewest({ run, io, sys, slug, name, dest: opts.dest });
    if (got.error)
      return done({
        ok: false,
        why: got.error,
        version: versionOf(got.tag),
        package: got.package,
        steps: { install: 'fail' }
      });
    const state = {
      slug,
      name,
      platform: sys.platform,
      version: versionOf(got.tag),
      tag: got.tag,
      package: got.package,
      kind: got.kind,
      path: got.path,
      exec: got.exec,
      desktopId: got.desktopId || null,
      appName: got.appName || null,
      installed_at: new Date().toISOString()
    };
    io.writeFile(statePath(sys, name), `${JSON.stringify(state, null, 2)}\n`);
    return done({
      ok: true,
      version: state.version,
      package: state.package,
      path: state.path,
      system: systemLine(run, sys),
      steps: { install: 'pass' }
    });
  }

  const state = readState(sys, name, io);
  if (!state)
    return done({
      ok: false,
      why: `${name} is not installed here; run vulcan app install ${slug}`
    });
  if (state.slug.toLowerCase() !== slug.toLowerCase())
    return done({ ok: false, why: name + ' belongs to ' + state.slug });
  state.name = name;

  if (action === 'start') {
    const s = doStart({ run, io, sys, state });
    if (!s.launched)
      return done({
        ok: false,
        version: state.version,
        why: s.why,
        steps: { first_start: 'fail' }
      });
    const up = waitFor({ run, io, sys, state, want: true, waitMs, alive });
    const entry = localNameEntry(sys, name, io, alive);
    return done({
      ok: up,
      version: state.version,
      running: up,
      local_url: entry ? localUrl : null,
      direct_url: entry ? entry.url : null,
      // Started from the OS launcher and seen running. A window opening is
      // for the person to confirm; the draft record leaves it to them.
      steps: { first_start: up ? 'pass' : 'fail', local_name: entry ? 'pass' : '' },
      ...(up ? {} : { why: `launched, but not running after ${waitMs} ms` })
    });
  }

  if (action === 'stop') {
    const s = doStop({ run, io, sys, state, alive });
    if (!s.stopped) return done({ ok: false, version: state.version, why: s.why });
    const down = waitFor({ run, io, sys, state, want: false, waitMs, alive });
    return done({
      ok: down,
      version: state.version,
      running: !down,
      ...(down ? {} : { why: `still running after ${waitMs} ms` })
    });
  }

  // update
  const rel = latestRelease(run, slug);
  if (rel.state !== 'ok')
    return done({
      ok: false,
      version: state.version,
      why: `latest release ${rel.state} (${rel.why})`
    });
  if (rel.tag === state.tag)
    return done({
      ok: true,
      version: state.version,
      from_version: state.version,
      up_to_date: true
    });
  const before = opts.dataDir ? dataChecksum(opts.dataDir) : undefined;
  const wasRunning = isRunning(run, state) || Boolean(localNameEntry(sys, name, io, alive));
  if (wasRunning) {
    const s = doStop({ run, io, sys, state, alive });
    if (!s.stopped || !waitFor({ run, io, sys, state, want: false, waitMs, alive }))
      return done({
        ok: false,
        version: state.version,
        why: `could not stop it before the update: ${s.why || 'still running'}`
      });
  }
  // The new package replaces the program in place (installMacDmg removes the
  // old bundle first); the data folder is never named here.
  const got = installNewest({
    run,
    io,
    sys,
    slug,
    name,
    dest: opts.dest || (state.kind === 'dmg' ? path.dirname(state.path) : undefined)
  });
  if (got.error)
    return done({
      ok: false,
      version: state.version,
      from_version: state.version,
      why: got.error,
      steps: { update: 'fail' }
    });
  const next = {
    ...state,
    version: versionOf(got.tag),
    tag: got.tag,
    package: got.package,
    kind: got.kind,
    path: got.path,
    exec: got.exec,
    desktopId: got.desktopId || null,
    appName: got.appName || null,
    previous_version: state.version,
    updated_at: new Date().toISOString()
  };
  delete next.name;
  io.writeFile(statePath(sys, name), `${JSON.stringify(next, null, 2)}\n`);
  const after = opts.dataDir ? dataChecksum(opts.dataDir) : undefined;
  const data =
    opts.dataDir === undefined
      ? { data_checked: false }
      : {
          data_dir: opts.dataDir,
          data_before: before,
          data_after: after,
          data_unchanged: before === after
        };
  let restarted;
  if (wasRunning) restarted = doStart({ run, io, sys, state: { ...next, name } }).launched;
  const dataOk = opts.dataDir === undefined || before === after;
  return done({
    ok: dataOk,
    version: next.version,
    from_version: state.version,
    package: next.package,
    system: systemLine(run, sys),
    ...data,
    ...(restarted === undefined ? {} : { restarted }),
    steps: {
      update: 'pass',
      ...(opts.dataDir === undefined ? {} : { data_unchanged: dataOk ? 'pass' : 'fail' })
    },
    ...(dataOk ? {} : { why: 'the data folder changed during the update' })
  });
}

/** Every evidence line for a product, oldest first. */
export function readEvidence(sys, name, io = realIo) {
  const p = evidencePath(sys, name);
  if (!io.exists(p)) return [];
  return io
    .readFile(p)
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
}

const RECORD_STEPS = [
  'install',
  'first_start',
  'login_start',
  'single_instance',
  'no_fixed_port',
  'local_name',
  'finds_others',
  'version_shown',
  'update',
  'uninstall',
  'data_unchanged'
];

/**
 * A draft install-test record from the evidence: the newest result per step
 * that an action proved, the rest left empty for the person running the test.
 * clean_system stays false unless --clean-system says so: Vulcan cannot tell.
 */
export function draftRecord({ sys, io, name, slug, cleanSystem = false, tester = '' }) {
  const lines = readEvidence(sys, name, io).filter(
    (l) => l.platform === sys.platform && l.slug.toLowerCase() === slug.toLowerCase()
  );
  if (!lines.length) return fail(`no evidence for ${name} on ${sys.platform}; run install first`);
  const steps = Object.fromEntries(RECORD_STEPS.map((k) => [k, '']));
  let version = '';
  let fromVersion = '';
  let pkg = '';
  let system = '';
  for (const l of lines) {
    for (const [k, v] of Object.entries(l.steps || {})) if (k in steps && v) steps[k] = v;
    if (l.version && (l.action === 'install' || l.action === 'update')) version = l.version;
    if (l.action === 'update' && l.from_version && !l.up_to_date) fromVersion = l.from_version;
    if (l.package) pkg = l.package;
    if (l.system) system = l.system;
  }
  const first = lines.find((l) => l.action === 'install' && l.ok) || lines[0];
  const record = {
    date: (lines[lines.length - 1].at || '').slice(0, 10),
    platform: sys.platform,
    system,
    clean_system: Boolean(cleanSystem),
    tester,
    version,
    from_version: fromVersion,
    package: pkg,
    steps,
    notes: `Drafted by vulcan app record from ${lines.length} evidence lines (first ${first.at}); steps left empty were not checked by vulcan app.`
  };
  return { ok: true, action: 'record', slug, name, record, yaml: recordYaml(record) };
}

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** The record as YAML in the template's field order. */
export function recordYaml(r) {
  return [
    `date: ${q(r.date)}`,
    `platform: ${r.platform}`,
    `system: ${q(r.system)}`,
    `clean_system: ${r.clean_system}`,
    `tester: ${q(r.tester)}`,
    `version: ${q(r.version)}`,
    `from_version: ${q(r.from_version)}`,
    `package: ${q(r.package)}`,
    'steps:',
    ...RECORD_STEPS.map((k) => `  ${k}: ${q(r.steps[k])}`),
    `notes: ${q(r.notes)}`,
    ''
  ].join('\n');
}

/** One line for a person. */
export function formatAppResult(r) {
  if (r.action === 'record' && r.ok) return r.yaml;
  const head = `${r.name || '?'}: ${r.action || 'app'} ${r.ok ? 'ok' : 'FAILED'}`;
  const bits = [];
  if (r.version)
    bits.push(
      r.from_version && r.from_version !== r.version
        ? `${r.from_version} -> ${r.version}`
        : r.version
    );
  if (r.up_to_date) bits.push('up to date');
  if (r.path) bits.push(r.path);
  if (r.local_url) bits.push(`at ${r.local_url}`);
  if (r.data_checked === false) bits.push('data folder not checked (pass --data-dir)');
  if (r.data_unchanged === true) bits.push('data folder unchanged');
  if (r.why) bits.push(r.why);
  return `${head}${bits.length ? ` (${bits.join('; ')})` : ''}${r.evidence ? `\n  evidence: ${r.evidence}` : ''}`;
}
