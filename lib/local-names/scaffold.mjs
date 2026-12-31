// Local-names scaffold for `vulcan provision` (vulcan#134, story ln-04, PANT-4448).
// Gives a newly provisioned product a zero-dependency Node ESM server start that:
//   - listens on loopback (127.0.0.1) on port 0 (or explicit PORT setting, never a fixed default)
//   - enforces the Host check on every request and WebSocket upgrade (421 otherwise)
//   - registers its name in the per-user local-names folder and cleans up on exit
//   - opts in to a tailnet name, and believes who is asking only with the front door's proof
import path from 'node:path';
import { NAME_RE, RESERVED_NAMES } from '../local-names-check.mjs';

export const LOCAL_NAMES_SERVER_RELPATH = path.join('server', 'index.mjs');

/**
 * Derive a valid, unreserved local-names DNS label from a repo name.
 * Contract: docs/local-names.md section 2.
 */
export function localNameForRepo(repo) {
  let label = String(repo || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
  if (!label || !NAME_RE.test(label)) label = 'app';
  if (RESERVED_NAMES.has(label)) label = `${label}-app`;
  return label;
}

/**
 * Render a standalone server/index.mjs starter following docs/local-names.md.
 * Contains no fixed default port.
 */
export function localNamesServerTemplate(repo) {
  const name = localNameForRepo(repo);
  return `// Server starter provisioned by Vulcan (docs/local-names.md).
// Listens on loopback on a system-picked port (port 0), registers its local name,
// and refuses any request or WebSocket upgrade with a foreign Host (421).
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const APP_NAME = ${JSON.stringify(name)};

export function localNamesDir(env = process.env, platform = process.platform) {
  if (env.LOCAL_NAMES_DIR) return env.LOCAL_NAMES_DIR;
  const home = env.HOME || os.homedir();
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'local-names');
  }
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'local-names');
  }
  if (env.XDG_RUNTIME_DIR) return path.join(env.XDG_RUNTIME_DIR, 'local-names');
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (uid !== null) {
    const run = \`/run/user/\${uid}\`;
    try {
      if (fs.statSync(run).uid === uid) return path.join(run, 'local-names');
    } catch {
      // fall through to XDG_STATE_HOME
    }
  }
  return path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'local-names');
}

export function isHostAllowed(rawHost, { name = APP_NAME, port }) {
  if (typeof rawHost !== 'string' || !rawHost) return false;
  const host = rawHost.trim().toLowerCase();
  const bare = host.replace(/:\\d+$/, '').replace(/\\.$/, '');
  if (bare === \`\${name}.localhost\`) return true;
  return (
    host === \`127.0.0.1:\${port}\` ||
    host === \`localhost:\${port}\` ||
    host === \`[::1]:\${port}\`
  );
}

// Who is asking at the app's tailnet name (docs/local-names.md section 9). Only
// the front door's proof makes it true; without it those headers are removed. The
// proof is for this running app (id), this person and this minute.
export function tailnetUser(req, dir, id) {
  const proof = req.headers['x-local-names-proof'];
  const login = req.headers['tailscale-user-login'];
  const name = req.headers['tailscale-user-name'] ?? '';
  const drop = (h) => /^(?:tailscale|x-local-names)-/i.test(h.replaceAll('_', '-'));
  for (const h of Object.keys(req.headers)) if (drop(h)) delete req.headers[h];
  for (let i = req.rawHeaders.length - 2; i >= 0; i -= 2) {
    if (drop(req.rawHeaders[i])) req.rawHeaders.splice(i, 2);
  }
  const at = /^v1\\.(\\d{1,12})\\.[a-f0-9]{64}$/.exec(proof ?? '')?.[1];
  if (!at || !login || !id || Math.abs(Date.now() / 1000 - Number(at)) > 60) return null;
  let key;
  try {
    key = fs.readFileSync(path.join(dir, '.tailnet-proof'), 'utf8').trim();
  } catch {
    return null;
  }
  if (!/^[a-f0-9]{64}$/.test(key)) return null;
  const said = Buffer.from([at, id, login, name].join('\\n'), 'latin1');
  const right = \`v1.\${at}.\${crypto.createHmac('sha256', key).update(said).digest('hex')}\`;
  return crypto.timingSafeEqual(Buffer.from(proof), Buffer.from(right)) ? { login, name } : null;
}

function registerEntry(name, port, dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = crypto.randomUUID();
  const entry = {
    schema: 1,
    id,
    name,
    version: null,
    url: \`http://127.0.0.1:\${port}\`,
    pid: process.pid,
    health: '/healthz',
    connect: null,
    tailnet: 'identity',
    started_at: new Date().toISOString()
  };
  const file = path.join(dir, \`\${name}.json\`);
  fs.writeFileSync(file, \`\${JSON.stringify(entry, null, 2)}\\n\`, { flag: 'wx', mode: 0o600 });
  return { file, id, entry };
}

function unregisterEntry(file, id) {
  try {
    const current = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (current?.id === id) fs.unlinkSync(file);
  } catch {
    // already gone
  }
}

export function createServer() {
  return http.createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, name: APP_NAME }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    // Being let in is not permission to act: decide here what each person may do.
    const who = req.tailnetUser ? \` You are \${req.tailnetUser.login}.\` : '';
    res.end(\`\${APP_NAME} is running.\${who}\\n\`);
  });
}

export async function startServer({ name = APP_NAME, port = 0, dir = localNamesDir() } = {}) {
  const server = createServer();
  const requested = process.env.PORT ? Number(process.env.PORT) : port;
  const listenPort = Number.isInteger(requested) && requested > 0 ? requested : 0;

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port: listenPort, host: '127.0.0.1' }, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const actualPort = server.address().port;
  let reg = null;
  // req.tailnetUser is who is asking at the tailnet name. null means the request came
  // from this computer, from any program on it: that says nothing about a person.
  const allowed = (req) => {
    req.tailnetUser = tailnetUser(req, dir, reg?.id);
    return Boolean(req.tailnetUser) || isHostAllowed(req.headers.host, { name, port: actualPort });
  };

  const requestHandlers = server.listeners('request');
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    if (!allowed(req)) {
      res.writeHead(421, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Wrong host for this app.\\n');
      return;
    }
    for (const h of requestHandlers) h.call(server, req, res);
  });

  const upgradeHandlers = server.listeners('upgrade');
  server.removeAllListeners('upgrade');
  server.on('upgrade', (req, socket, head) => {
    if (!allowed(req)) {
      socket.end(
        'HTTP/1.1 421 Misdirected Request\\r\\nconnection: close\\r\\ncontent-length: 0\\r\\n\\r\\n'
      );
      return;
    }
    if (!upgradeHandlers.length) {
      socket.destroy();
      return;
    }
    for (const h of upgradeHandlers) h.call(server, req, socket, head);
  });

  try {
    reg = registerEntry(name, actualPort, dir);
  } catch {
    // Name already taken or registry unavailable; still reachable at direct address.
  }

  const cleanup = () => {
    if (reg) unregisterEntry(reg.file, reg.id);
  };
  process.once('exit', cleanup);

  const directUrl = \`http://127.0.0.1:\${actualPort}\`;
  return {
    server,
    name,
    port: actualPort,
    directUrl,
    entry: reg?.entry ?? null,
    stop: async () => {
      cleanup();
      process.off('exit', cleanup);
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const started = await startServer();
  process.stdout.write(\`\${started.name} listening on \${started.directUrl}\\n\`);
  const shutdown = () => started.stop().finally(() => process.exit(0));
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
`;
}
