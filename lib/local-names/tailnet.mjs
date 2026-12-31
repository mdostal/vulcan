// Tailnet names (PANT-4789, docs/local-names.md section 9, ADR 0005): while an
// app that opted in runs and its switch is on, it has its own device on the
// person's tailnet, and so its own private https name. The front door runs
// this. Off by default, and then it starts nothing.
//
// Each device is one tools/local-names/tailnet-node process. It passes requests
// to our private Unix socket with the name of who is asking; `admit` decides.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { checkTailnetName } from './tailnet-check.mjs';
import { TAILNET_MODES, ensureDir, listLive } from './registry.mjs';
import { isOn, proofKey, readSettings } from './tailnet-settings.mjs';

export const TICK_MS = 2000;
/** The front door repeats the loud check this often while a name is up. */
export const RECHECK_MS = 10 * 60_000;
/** After a device fails, wait this long before the next try. */
const RETRY_MS = 30_000;

/** The helper, where scripts/build-tailnet-node puts it. null when it is not installed. */
export function helperPath(stateDir, env = process.env) {
  const file = env.LOCAL_NAMES_TAILNET_HELPER || path.join(stateDir, 'bin', 'tailnet-node');
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return file;
  } catch {
    return null;
  }
}

/** Only Tailscale's own sign-in page is ever shown as a link. */
export function safeAuthUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol === 'https:' && u.host === 'login.tailscale.com' && !u.username && !u.password)
      return u.href;
  } catch {
    /* not a link */
  }
  return null;
}

const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** Start one helper process. `onState` gets each line; `onExit` once. */
export function spawnNode(helper, config, { onState, onExit }) {
  const child = spawn(helper, [], { stdio: ['pipe', 'pipe', 'ignore'] });
  let over = false;
  const exited = new Promise((resolve) => {
    const end = () => {
      if (over) return;
      over = true;
      resolve();
      onExit();
    };
    child.once('error', end);
    child.once('exit', end);
  });
  child.stdin.on('error', () => {});
  child.stdin.write(`${JSON.stringify(config)}\n`);
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      onState(JSON.parse(line));
    } catch {
      /* not one of our lines */
    }
  });
  return {
    async stop() {
      child.stdin.end(); // the helper ends itself, and also when we crash
      const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
      await exited;
      clearTimeout(timer);
    }
  };
}

/**
 * Watches the list and the settings. `start(options)` is for tests in place of
 * spawnNode; `check` in place of the loud check.
 */
export function createTailnet({
  dir,
  stateDir,
  socket,
  helper = () => helperPath(stateDir),
  start = spawnNode,
  check = checkTailnetName,
  platform = process.platform,
  extra = {},
  onRevoke = () => {},
  now = Date.now,
  tickMs = TICK_MS
}) {
  const nodes = new Map(); // name -> { entry id, view, proc, retryAt, checkAt, stopping }
  let settings = readSettings(stateDir);
  let ticking = null;
  let closed = false;

  const letIn = (node, login) =>
    typeof login === 'string' &&
    login !== '' &&
    [node.view.owner, ...settings.allow].filter(Boolean).includes(login.toLowerCase());

  /** Decide one request from a device. Returns { name } or { status, text }. */
  function admit(headers) {
    const node = nodes.get(headers['x-local-names-node']);
    if (!node?.view.host || node.stopping) return { status: 404, text: 'No such app.' };
    if (Object.keys(headers).some((h) => h.replaceAll('_', '-').startsWith('tailscale-funnel')))
      return { status: 403, text: 'This app is never open to the internet.' };
    if (String(headers.host).toLowerCase().replace(/:443$/, '') !== node.view.host)
      return { status: 421, text: 'This address only answers its own name.' };
    if (!letIn(node, headers['tailscale-user-login']))
      return { status: 403, text: 'This app is private. Its owner can let you in.' };
    // Closed to everybody until the check has passed.
    if (node.view.state !== 'ready')
      return { status: 503, text: 'This address is being checked. Try again in a moment.' };
    return { name: node.name };
  }

  async function drop(node) {
    node.stopping = true;
    await node.proc?.stop();
    if (nodes.get(node.name) === node) nodes.delete(node.name);
  }

  function up(entry, file) {
    const nodeDir = path.join(stateDir, 'nodes', entry.name);
    ensureDir(stateDir);
    ensureDir(path.join(stateDir, 'nodes'));
    ensureDir(nodeDir);
    const node = { name: entry.name, entryId: entry.id, view: { state: 'starting' }, checkAt: 0 };
    nodes.set(entry.name, node);
    let authKey;
    if (settings.auth_key_file) {
      try {
        authKey = fs.readFileSync(settings.auth_key_file, 'utf8').trim();
      } catch {
        node.keyError = 'the sign-in key file could not be read';
      }
    }
    node.proc = start(
      file,
      { name: entry.name, dir: nodeDir, socket, auth_key: authKey, ...extra },
      {
        onState(s) {
          if (node.stopping || node.view.state === 'unsafe') return;
          node.view =
            s.state === 'ready' && HOST_RE.test(s.host ?? '')
              ? // `checking` until the loud check passed once: only then is the name shown as open.
                { state: 'checking', host: s.host, owner: s.owner || null }
              : {
                  state: s.state === 'ready' ? 'error' : String(s.state),
                  ...(safeAuthUrl(s.auth_url) ? { auth_url: safeAuthUrl(s.auth_url) } : {}),
                  ...(s.message ? { message: String(s.message).slice(0, 300) } : {})
                };
          if (node.view.state === 'checking') tick();
        },
        onExit() {
          if (node.stopping) return;
          node.proc = null;
          if (node.view.state !== 'unsafe')
            node.view = {
              state: 'error',
              message: node.view.state === 'error' ? node.view.message : 'the device stopped'
            };
          node.retryAt = now() + RETRY_MS;
        }
      }
    );
  }

  async function recheck(node, entry) {
    node.checkAt = now() + RECHECK_MS;
    const { host, owner } = node.view;
    const report = await check({ entry, host, owner, socket });
    if (node.stopping || node.view.host !== host) return;
    node.report = report;
    if (report.some((r) => r.result === 'failed')) {
      // Taken down, and it stays down until the app restarts or its switch is flipped.
      node.view = { state: 'unsafe', message: report.find((r) => r.result === 'failed').text };
      const proc = node.proc;
      node.proc = null;
      await proc?.stop();
    } else if (report.some((r) => r.required && r.result !== 'passed')) {
      node.view = { ...node.view, state: 'checking' };
      node.checkAt = now() + 5000;
    } else node.view = { ...node.view, state: 'ready' };
  }

  async function step() {
    const before = settings.allow;
    settings = readSettings(stateDir);
    // Somebody was taken off the list: end what they still have open.
    if (before.some((l) => !settings.allow.includes(l))) onRevoke();
    const anyOn = settings.all || Object.values(settings.apps).some(Boolean);
    if (!anyOn && nodes.size === 0) return;
    const apps = await listLive({ dir });
    const file = platform === 'win32' ? null : helper();
    const wanted = new Map(
      apps
        .filter((e) => file && isOn(settings, e.name) && TAILNET_MODES.includes(e.tailnet))
        .map((e) => [e.name, e])
    );
    await Promise.all(
      [...nodes.values()].filter((n) => wanted.get(n.name)?.id !== n.entryId).map(drop)
    );
    if (closed) return;
    if (wanted.size) proofKey(dir, { create: true });
    for (const [name, entry] of wanted) {
      const node = nodes.get(name);
      if (!node) up(entry, file);
      else if (node.view.state === 'error' && !node.proc && now() >= node.retryAt) up(entry, file);
    }
    await Promise.all(
      [...nodes.values()]
        .filter((n) => n.view.host && now() >= n.checkAt)
        .map((n) => recheck(n, wanted.get(n.name)))
    );
  }

  function tick() {
    if (closed) return Promise.resolve();
    // One at a time. A change during a pass is picked up by the next one.
    return (ticking ??= step()
      .catch(() => {})
      .finally(() => {
        ticking = null;
      }));
  }

  /** What to show a person. Never a key. */
  async function status() {
    settings = readSettings(stateDir);
    const apps = await listLive({ dir });
    const why = (e) => {
      if (!TAILNET_MODES.includes(e.tailnet)) return { state: 'not_supported' };
      if (!isOn(settings, e.name)) return { state: 'off' };
      if (platform === 'win32') return { state: 'not_on_windows' };
      const n = nodes.get(e.name);
      if (!n) return { state: helper() ? 'starting' : 'no_helper' };
      return {
        ...n.view,
        entry: { name: e.name, url: e.url, health: e.health },
        ...(n.keyError ? { key_error: n.keyError } : {}),
        check: n.report ?? null
      };
    };
    return {
      apps: apps.map((e) => ({ name: e.name, on: isOn(settings, e.name), ...why(e) })),
      settings: { all: settings.all, allow: settings.allow },
      ...(settings.error ? { error: settings.error } : {})
    };
  }

  const timer = setInterval(tick, tickMs);
  timer.unref();
  tick();
  return {
    admit,
    tick,
    status,
    async close() {
      closed = true;
      clearInterval(timer);
      await ticking;
      await Promise.all([...nodes.values()].map(drop));
    }
  };
}
