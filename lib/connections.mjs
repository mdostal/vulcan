// Connections (vulcan#135, PANT-4426): one product finds the other apps on
// this computer and connects to them only after the other app's owner says
// yes. docs/connections.md is the contract; this module is the shared piece
// products import or copy, so the rules are not rewritten per product.
//
// Two sides of one connection:
//   - the asked app keeps a *grant* (peer id, scopes, the key's SHA-256 hash,
//     last used, paused) and checks every call against it (`authorize`);
//   - the asking app keeps the *held key* for that peer and uses it through
//     its adapter (`keyFor`).
// Both are stored by app id, never by address: the address is looked up in
// the list of running apps (local names, vulcan#134) at each call, so a
// connection survives a restart, an update and a new port.
//
// Zero dependencies beyond Node on purpose (like lib/local-names): products
// in JavaScript import it, others follow the contract page.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const SCHEMA = 1;
/** A scope is `<thing>.<verb>`, named by the app that owns the data. */
export const SCOPE_RE = /^[a-z][a-z0-9_-]{0,40}(?:\.[a-z][a-z0-9_-]{0,40}){1,3}$/;
/** An ask without an answer, or a granted key nobody collected, expires. */
export const ASK_TTL_MS = 15 * 60 * 1000;
/** A one-time code for an app on another computer. */
export const CODE_TTL_MS = 10 * 60 * 1000;
/** A connected app not seen on the list for this long is shown as missing. */
export const MISSING_AFTER_MS = 90 * 24 * 60 * 60 * 1000;
const WHY_MAX = 300;
const ID_MAX = 200;

/** A refusal with the HTTP status and code the contract names. */
export class ConnectError extends Error {
  constructor(status, code, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const hashSecret = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function sameHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

const isText = (s, max) => typeof s === 'string' && s.trim() !== '' && s.length <= max;

function cleanApp(app) {
  if (!app || typeof app !== 'object') throw new ConnectError(400, 'bad_ask', 'from is missing');
  if (!isText(app.id, ID_MAX)) throw new ConnectError(400, 'bad_ask', 'from.id is missing');
  if (!isText(app.name, ID_MAX)) throw new ConnectError(400, 'bad_ask', 'from.name is missing');
  return {
    id: app.id.trim(),
    name: app.name.trim(),
    version: typeof app.version === 'string' ? app.version.slice(0, 50) : null
  };
}

function emptyState() {
  return { schema: SCHEMA, asks: {}, grants: {}, held: {}, codes: {} };
}

function loadState(file) {
  if (!file) return emptyState();
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return emptyState();
    throw e;
  }
  const s = JSON.parse(text);
  if (!s || s.schema !== SCHEMA)
    throw new Error(`${file}: not a connections file (schema ${SCHEMA})`);
  return { ...emptyState(), ...s };
}

/** Write owner-only, atomically (temp file + rename), so a crash never leaves half a file. */
function saveState(file, state) {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * The connection store of one app.
 *
 * self:      { id, name, version } of this app (id kept in its own settings).
 * catalogue: { '<scope>': { label: 'read your posts' } }, the scopes this app
 *            offers, each with the plain words its owner sees.
 * file:      where to keep the state (owner-only); null keeps it in memory.
 */
export function createConnectionStore({
  self,
  catalogue = {},
  file = null,
  now = () => Date.now(),
  random = (n) => crypto.randomBytes(n)
} = {}) {
  const me = cleanApp(self);
  for (const scope of Object.keys(catalogue)) {
    if (!SCOPE_RE.test(scope)) throw new Error(`catalogue: "${scope}" is not a scope name`);
  }
  let state = loadState(file);
  const save = () => saveState(file, state);
  const secret = (bytes = 32) => random(bytes).toString('base64url');
  const label = (scope) => catalogue[scope]?.label ?? scope;

  function dropExpired() {
    const t = now();
    let changed = false;
    for (const [id, a] of Object.entries(state.asks)) {
      if (t - a.created > ASK_TTL_MS) {
        // A granted key nobody collected goes with its ask: the grant it made
        // can never be used, so it is removed too.
        if (
          a.status === 'granted' &&
          a.key &&
          state.grants[a.from.id]?.key_hash === hashSecret(a.key)
        ) {
          delete state.grants[a.from.id];
        }
        delete state.asks[id];
        changed = true;
      }
    }
    for (const [h, c] of Object.entries(state.codes)) {
      if (t > c.expires) {
        delete state.codes[h];
        changed = true;
      }
    }
    if (changed) save();
  }

  // --- the asked side -------------------------------------------------------

  /**
   * File an ask from another app. `remote` is true when the request did not
   * come from this computer: it then needs a valid one-time code. Returns
   * { ask_id, poll_token } and nothing else.
   */
  function ask(body, { remote = false } = {}) {
    dropExpired();
    const from = cleanApp(body?.from);
    if (from.id === me.id) throw new ConnectError(400, 'bad_ask', 'an app cannot ask itself');
    const items = Array.isArray(body?.asks) ? body.asks : [];
    if (items.length === 0) throw new ConnectError(400, 'bad_ask', 'asks is empty');
    const asks = [];
    for (const it of items) {
      const scope = typeof it?.scope === 'string' ? it.scope : '';
      if (!Object.hasOwn(catalogue, scope)) {
        throw new ConnectError(400, 'unknown_scope', `unknown scope: ${scope.slice(0, 80)}`);
      }
      if (asks.some((a) => a.scope === scope)) continue;
      asks.push({ scope, why: typeof it.why === 'string' ? it.why.slice(0, WHY_MAX) : '' });
    }
    if (remote) {
      const code = typeof body?.code === 'string' ? body.code.trim() : '';
      const h = code ? hashSecret(code) : '';
      if (!h || !state.codes[h]) throw new ConnectError(403, 'code_required');
      delete state.codes[h];
    }
    // One open ask per asking app: a new one replaces it.
    for (const [id, a] of Object.entries(state.asks)) {
      if (a.from.id === from.id && a.status === 'pending') delete state.asks[id];
    }
    const id = crypto.randomUUID();
    const poll = secret();
    state.asks[id] = {
      id,
      from,
      asks,
      remote: !!remote,
      address: remote && typeof body?.address === 'string' ? body.address.slice(0, 300) : null,
      poll_hash: hashSecret(poll),
      created: now(),
      status: 'pending'
    };
    save();
    return { ask_id: id, poll_token: poll };
  }

  /** Open asks, for the owner: each scope with this app's own label, the why quoted. */
  function openAsks() {
    dropExpired();
    return Object.values(state.asks)
      .filter((a) => a.status === 'pending')
      .map((a) => ({
        ask_id: a.id,
        from: a.from,
        remote: a.remote,
        created: a.created,
        items: a.asks.map((x) => ({ scope: x.scope, label: label(x.scope), why: x.why }))
      }));
  }

  function pendingAsk(askId) {
    dropExpired();
    const a = state.asks[askId];
    if (!a || a.status !== 'pending') throw new ConnectError(404, 'not_found');
    return a;
  }

  /**
   * The owner's yes, for all asked scopes or the subset `scopes`. Only now is
   * a key made, for this pair and only these scopes. A yes on top of an
   * existing grant widens it and replaces its key (the old key ends).
   */
  function allow(askId, scopes = null) {
    const a = pendingAsk(askId);
    const asked = a.asks.map((x) => x.scope);
    const chosen = scopes === null ? asked : [...new Set(scopes)];
    if (chosen.length === 0) return deny(askId);
    for (const s of chosen) {
      if (!asked.includes(s)) throw new ConnectError(400, 'not_asked', `${s} was not asked for`);
    }
    const key = secret();
    const prev = state.grants[a.from.id];
    state.grants[a.from.id] = {
      peer: a.from,
      scopes: [...new Set([...(prev?.scopes ?? []), ...chosen])].sort(),
      key_hash: hashSecret(key),
      created: prev?.created ?? now(),
      granted: now(),
      last_used: prev?.last_used ?? null,
      last_seen: now(),
      paused: prev?.paused ?? false,
      remote: a.remote,
      address: a.address ?? prev?.address ?? null
    };
    a.status = 'granted';
    a.key = key;
    save();
    return { peer: a.from, scopes: state.grants[a.from.id].scopes };
  }

  function deny(askId) {
    const a = pendingAsk(askId);
    a.status = 'denied';
    save();
    return { peer: a.from };
  }

  /**
   * The asking app reads the answer with its poll token. A granted key is
   * handed out once. A wrong token and an unknown ask look the same.
   */
  function poll(askId, pollToken) {
    dropExpired();
    const a = state.asks[askId];
    if (!a || !sameHash(a.poll_hash, hashSecret(pollToken ?? ''))) {
      throw new ConnectError(404, 'not_found');
    }
    if (a.status === 'pending') return { status: 'pending' };
    if (a.status === 'denied') {
      delete state.asks[askId];
      save();
      return { status: 'denied' };
    }
    const g = state.grants[a.from.id];
    delete state.asks[askId];
    save();
    // Disconnected between the yes and the collect: the key would not work.
    if (!g || !sameHash(g.key_hash, hashSecret(a.key))) return { status: 'denied' };
    return { status: 'granted', key: a.key, scopes: [...g.scopes] };
  }

  function grantForKey(key, appId) {
    if (typeof key !== 'string' || !key || typeof appId !== 'string') return null;
    const g = state.grants[appId];
    return g && sameHash(g.key_hash, hashSecret(key)) ? g : null;
  }

  /**
   * The check on every call: key, then app id, then pause, then scope.
   * Returns { ok: true, peer, scopes } or { ok: false, status, code }.
   * Nothing is cached, so a pause or a Disconnect holds on the next call.
   */
  function authorize({ key, appId, scope } = {}) {
    const g = grantForKey(key, appId);
    if (!g) return { ok: false, status: 401, code: 'not_connected' };
    if (g.paused) return { ok: false, status: 403, code: 'paused' };
    if (scope && !g.scopes.includes(scope)) {
      return { ok: false, status: 403, code: 'scope_not_granted' };
    }
    g.last_used = now();
    save();
    return { ok: true, peer: g.peer, scopes: [...g.scopes] };
  }

  /** A key holder asks what its key may do. */
  function check(key, appId) {
    const g = grantForKey(key, appId);
    if (!g) throw new ConnectError(401, 'not_connected');
    return { scopes: [...g.scopes], paused: g.paused };
  }

  /** A key holder ends its own key (Disconnect from its side). */
  function end(key, appId) {
    const g = grantForKey(key, appId);
    if (!g) throw new ConnectError(401, 'not_connected');
    delete state.grants[appId];
    save();
    return { ended: true };
  }

  /** A one-time code for an app on another computer: shown once, one use. */
  function makeCode() {
    dropExpired();
    const code = random(10).toString('base64url').replace(/[-_]/g, 'x').slice(0, 12).toUpperCase();
    state.codes[hashSecret(code)] = { expires: now() + CODE_TTL_MS };
    save();
    return { code, expires: now() + CODE_TTL_MS };
  }

  // --- the asking side ------------------------------------------------------

  /**
   * Keep a key this app received. `address` only for an app on another
   * computer: one on this computer is looked up by id on the list each time.
   */
  function keep(peer, { key, scopes = [], address = null, labels = {} } = {}) {
    const p = cleanApp(peer);
    if (!isText(key, 200)) throw new Error('keep: key is missing');
    const prev = state.held[p.id];
    state.held[p.id] = {
      peer: p,
      key,
      scopes: [...new Set(scopes)].sort(),
      labels,
      address,
      created: prev?.created ?? now(),
      last_used: prev?.last_used ?? null,
      last_seen: now(),
      paused: prev?.paused ?? false
    };
    save();
  }

  /** The key to call `peerId` with, or null when there is none or it is paused. */
  function keyFor(peerId) {
    const h = state.held[peerId];
    if (!h || h.paused) return null;
    h.last_used = now();
    save();
    return h.key;
  }

  // --- both sides -----------------------------------------------------------

  /** The pause switch on the Connected row: holds both directions of the pair here. */
  function setPaused(peerId, paused) {
    let found = false;
    for (const side of [state.grants, state.held]) {
      if (side[peerId]) {
        side[peerId].paused = !!paused;
        found = true;
      }
    }
    if (!found) throw new ConnectError(404, 'not_found');
    save();
  }

  /**
   * Disconnect: the grant ends at once, and the held key is forgotten.
   * Returns the held key (or null) so the caller can tell the other app to
   * end it too (`POST <connect>/end`), best effort.
   */
  function disconnect(peerId) {
    const held = state.held[peerId] ?? null;
    delete state.grants[peerId];
    delete state.held[peerId];
    save();
    return held ? { peer: held.peer, key: held.key, address: held.address } : null;
  }

  /** Record that these app ids are on the list now (for running / stopped / missing). */
  function noteSeen(ids) {
    const t = now();
    let changed = false;
    for (const id of ids) {
      for (const side of [state.grants, state.held]) {
        if (side[id]) {
          side[id].last_seen = t;
          changed = true;
        }
      }
    }
    if (changed) save();
  }

  /** Reload from the file (another process of the same app may have written it). */
  function reload() {
    state = loadState(file);
  }

  return {
    self: me,
    catalogue,
    label,
    ask,
    openAsks,
    allow,
    deny,
    poll,
    authorize,
    check,
    end,
    makeCode,
    keep,
    keyFor,
    setPaused,
    disconnect,
    noteSeen,
    reload,
    grants: () => Object.values(state.grants).map((g) => ({ ...g, key_hash: undefined })),
    held: () => Object.values(state.held).map((h) => ({ ...h, key: undefined }))
  };
}

// --- HTTP -------------------------------------------------------------------

/** `Bearer <token>` -> token, else ''. */
export function bearer(headers = {}) {
  const h = headers.authorization ?? headers.Authorization ?? '';
  const m = /^Bearer\s+(\S+)$/i.exec(String(h).trim());
  return m ? m[1] : '';
}

const appIdHeader = (headers = {}) => String(headers['x-app-id'] ?? headers['X-App-Id'] ?? '');

/**
 * The per-call check for a product's own routes: pass the request headers
 * and the scope the route needs. Same answer shape as `store.authorize`.
 */
export function authorizeRequest(store, headers, scope) {
  return store.authorize({ key: bearer(headers), appId: appIdHeader(headers), scope });
}

/**
 * The connect endpoint as one framework-free function. Mount it under the
 * entry's `connect` path and pass the rest of the path:
 *
 *   handle({ method, path: '/asks', headers, body, remote })
 *     -> { status, body }
 *
 * `remote` is true when the request did not come from this computer.
 */
export function createConnectHandler(store) {
  return async function handle({ method, path: p, headers = {}, body = null, remote = false }) {
    try {
      const m = String(method).toUpperCase();
      const route = String(p || '/').replace(/\/+$/, '') || '/';
      if (m === 'POST' && route === '/asks') {
        return { status: 202, body: store.ask(body, { remote }) };
      }
      const askMatch = /^\/asks\/([0-9a-f-]{36})$/.exec(route);
      if (m === 'GET' && askMatch) {
        return { status: 200, body: store.poll(askMatch[1], bearer(headers)) };
      }
      if (m === 'POST' && route === '/end') {
        return { status: 200, body: store.end(bearer(headers), appIdHeader(headers)) };
      }
      if (m === 'GET' && route === '/check') {
        return { status: 200, body: store.check(bearer(headers), appIdHeader(headers)) };
      }
      return { status: 404, body: { error: 'not_found' } };
    } catch (e) {
      if (e instanceof ConnectError) return { status: e.status, body: { error: e.code } };
      return { status: 500, body: { error: 'internal' } };
    }
  };
}

/**
 * The asking side's calls to another app's connect endpoint. `target` is
 * `{ url, connect }` (an entry from the list, or a typed remote address).
 */
export function connectClient({ self, fetch: fetchFn = globalThis.fetch }) {
  const me = cleanApp(self);
  const base = (target) =>
    new URL(target.connect || '/connect', target.url).href.replace(/\/+$/, '');
  async function call(target, method, sub, { token = '', body } = {}) {
    const res = await fetchFn(`${base(target)}${sub}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-app-id': me.id,
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, body: data };
  }
  return {
    ask: (target, asks, { code, address } = {}) =>
      call(target, 'POST', '/asks', {
        body: { from: me, asks, ...(code ? { code, address } : {}) }
      }),
    poll: (target, askId, pollToken) => call(target, 'GET', `/asks/${askId}`, { token: pollToken }),
    check: (target, key) => call(target, 'GET', '/check', { token: key }),
    end: (target, key) => call(target, 'POST', '/end', { token: key })
  };
}

// --- the screen -------------------------------------------------------------

/**
 * The four parts of the Connections screen, from the list of running apps
 * (`apps`: entries from the local-names list) and this app's store.
 */
export function connectionsView({ apps = [], store, now = Date.now() }) {
  const others = apps.filter((e) => e && e.id && e.id !== store.self.id);
  const byId = new Map(others.map((e) => [e.id, e]));
  store.noteSeen([...byId.keys()]);
  const grants = new Map(store.grants().map((g) => [g.peer.id, g]));
  const held = new Map(store.held().map((h) => [h.peer.id, h]));
  const peerIds = [...new Set([...grants.keys(), ...held.keys()])];

  const rows = peerIds.map((id) => {
    const g = grants.get(id);
    const h = held.get(id);
    const entry = byId.get(id);
    const lastSeen = Math.max(g?.last_seen ?? 0, h?.last_seen ?? 0);
    const remote = !!(g?.remote || h?.address);
    const state = entry ? 'running' : now - lastSeen > MISSING_AFTER_MS ? 'missing' : 'stopped';
    return {
      id,
      name: entry?.name ?? g?.peer.name ?? h?.peer.name,
      version: entry?.version ?? g?.peer.version ?? h?.peer.version ?? null,
      state: remote && !entry ? 'remote' : state,
      remote,
      address: h?.address ?? g?.address ?? null,
      theyMay: (g?.scopes ?? []).map((s) => ({ scope: s, label: store.label(s) })),
      weMay: (h?.scopes ?? []).map((s) => ({ scope: s, label: h.labels?.[s] ?? s })),
      lastUsed: Math.max(g?.last_used ?? 0, h?.last_used ?? 0) || null,
      paused: !!(g?.paused || h?.paused)
    };
  });

  return {
    asks: store.openAsks(),
    onThisComputer: others
      .filter((e) => !grants.has(e.id) && !held.has(e.id))
      .map((e) => ({
        id: e.id,
        name: e.name,
        version: e.version ?? null,
        canConnect: !!e.connect
      })),
    connected: rows.filter((r) => !r.remote),
    somewhereElse: rows.filter((r) => r.remote)
  };
}

/**
 * Tell the screen when an app joins or leaves the list, without a restart.
 * `listApps` is the local-names reader (async, returns entries); `dir`, when
 * given, is watched so a change shows at once, with polling as the fallback.
 * Returns stop().
 */
export function watchApps(listApps, onChange, { dir = null, intervalMs = 2000 } = {}) {
  let last = null;
  let stopped = false;
  let running = false;
  const sig = (apps) =>
    apps
      .map((e) => `${e.id}@${e.url}`)
      .sort()
      .join('|');
  async function tick() {
    if (stopped || running) return;
    running = true;
    try {
      const apps = await listApps();
      const s = sig(apps);
      if (s !== last) {
        last = s;
        if (!stopped) onChange(apps);
      }
    } catch {
      // A failed read is retried on the next tick; the screen keeps the last list.
    } finally {
      running = false;
    }
  }
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  let watcher = null;
  if (dir) {
    try {
      watcher = fs.watch(dir, () => tick());
      watcher.unref?.();
    } catch {
      watcher = null;
    }
  }
  tick();
  return () => {
    stopped = true;
    clearInterval(timer);
    watcher?.close();
  };
}
