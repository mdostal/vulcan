// server/settings-routes.mjs: the settings routes (vs-12, design §6.6). A thin
// wrapper over lib/settings.mjs and lib/settings-write.mjs: every rule (the
// schema, the secret scan, the weaken check, the guarded write, the history
// line) lives there, so the CLI and this server refuse the same inputs (S-11).
//
//   GET   /settings                 layers, options, counts, base, path, writable, ETag
//   GET   /settings/layers/:layer   one layer row, ETag
//   PATCH /settings/layers/:layer   merge one layer; If-Match + bearer token required
//   GET   /settings/differences     the vs-08 report plus per-layer counts and per-choice repo counts
//   POST  /settings/differences/check   start a check in the background; no token (it writes nothing)
//   GET   /settings/differences/check   that check's progress: {running, total, done, current, checked_at, error}
//   GET   /settings/differences/last    the last check's report, or {checked_at: null} (PANT-4057)
//   GET   /settings/sets            the two shipped sets: description, counts, walk steps (vs-14)
//   POST  /settings/init            the web first-run walk's one write; bearer token required (vs-14)
//   GET   /settings/app             the app's own preferences: {icon, icons} (vs-21)
//   PATCH /settings/app             {icon}; If-Match + bearer token required
//
// `app` is a preference of the app, not a rule for repos: it never enters a
// layer row, a difference count or a run's provenance (lib/settings.mjs).
//
// The settings file is resolved once, when the app is built (S-24): no route
// parameter, query or body field selects a file. The app-wide Host/Origin
// hook lives in server/index.mjs (S-21).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LAYERS,
  LAYER_IDS,
  STRICTNESS,
  MAX_SETTINGS_BYTES,
  SET_NAMES,
  SettingsError,
  validateSettings,
  validateOwnerChange,
  settingsCandidates,
  loadSettings,
  shippedSettings,
  vulcanHome,
  loadShippedSet,
  layerRow,
  appendHistory,
  APP_ICONS,
  appIcon,
  saveAppIcon
} from '../lib/settings.mjs';
import {
  writeRefusal,
  planLayerSet,
  lowersRequired,
  commitOwnerWrite,
  logRejected,
  historyShape
} from '../lib/settings-write.mjs';
import { runSettingsInit, walkSteps } from '../lib/settings-walk.mjs';
import { differenceTotals, settingsDifferences } from '../lib/working-branch.mjs';
import { ruleFileState } from '../lib/ways-of-working.mjs';
import { knownHashes, renderedLogPath } from '../lib/known-outputs.mjs';
import { resolveBaselineRepos } from '../lib/fleet-baseline.mjs';
import { resolveProfile } from '../lib/multica-workspace.mjs';

const TOKEN_FILE = 'server-token';
const NOT_WRITABLE = ['schema_version', 'base', 'accepted_deviations'];

/**
 * `file` as the screens show it: under `home` it starts with `~` (vs-20, the
 * drawings show `~/.vulcan/settings.yaml`). Anything else stays as it is.
 */
export function shownPath(file, home = os.homedir()) {
  if (!file || !home) return file;
  const h = home.endsWith(path.sep) ? home.slice(0, -1) : home;
  if (file === h) return '~';
  return file.startsWith(h + path.sep) ? '~' + file.slice(h.length) : file;
}

export function serverTokenPath({ env = process.env, home = os.homedir() } = {}) {
  return path.join(vulcanHome({ env, home }), TOKEN_FILE);
}

/**
 * S-22: write a fresh random token to `$VULCAN_HOME/server-token`, mode 0600.
 * Called once per server start; the dashboard or Tauri shell reads the file
 * and sends `Authorization: Bearer <token>` on settings writes.
 */
export function ensureServerToken({ env = process.env, home = os.homedir() } = {}) {
  const file = serverTokenPath({ env, home });
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const token = crypto.randomBytes(32).toString('hex');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${token}\n`, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  return { file, token };
}

/** The token, or null when the file is missing, empty, or readable by group/others (fail closed). */
export function readServerToken({ env = process.env, home = os.homedir() } = {}) {
  const file = serverTokenPath({ env, home });
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || (st.mode & 0o077) !== 0) return null;
    const token = fs.readFileSync(file, 'utf8').trim();
    return token || null;
  } catch {
    return null;
  }
}

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

function bearerMatches(header, token) {
  if (!token || typeof header !== 'string') return false;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!m) return false;
  return crypto.timingSafeEqual(digest(m[1]), digest(token));
}

/** If-Match values, quotes and weak prefixes removed. `*` matches any existing file. */
function ifMatchTags(header) {
  return String(header)
    .split(',')
    .map((t) => t.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
}

const etag = (sha) => `"${sha}"`;

/** {id: {label, about?}} as plain objects. */
const labelsOut = (labels) =>
  Object.fromEntries(Object.entries(labels || {}).map(([id, l]) => [id, l.about ? { label: l.label, about: l.about } : { label: l.label }]));

/** What a choice may be, per layer, for the UI's pickers, with the words to show for each id (PANT-4053). */
function layerOptions() {
  return LAYER_IDS.map((id) => {
    const spec = LAYERS[id];
    return {
      layer: id,
      title: spec.title,
      about: spec.about,
      keyless: !!spec.keyless,
      choices: spec.keyless ? null : [...spec.choices],
      sources: spec.keyless ? [...spec.sources] : null,
      labels: labelsOut(spec.labels),
      strictness: [...STRICTNESS],
      details: spec.details
        ? Object.fromEntries(
            Object.entries(spec.details).map(([k, d]) => [
              k,
              {
                type: d.type,
                label: d.label,
                values: d.values ? [...d.values] : null,
                labels: d.labels ? labelsOut(d.labels) : null,
                repo_may_override: d.repo_may_override
              }
            ])
          )
        : null
    };
  });
}

function layerCounts(rows) {
  const by = Object.fromEntries(STRICTNESS.map((s) => [s, 0]));
  let open = 0;
  for (const r of rows) {
    if (r.open) open++;
    else if (r.strictness in by) by[r.strictness]++;
  }
  return { layers: rows.length, chosen: rows.length - open, open, by_strictness: by };
}

/**
 * A shipped set's description: its header comment after the first line, up to
 * the "Open layers" note. The picker's card text comes from the set file, not UI copy.
 */
export function setDescription(text) {
  const lines = [];
  for (const line of String(text).split('\n').slice(1)) {
    if (!line.startsWith('#')) break;
    const t = line.replace(/^#\s?/, '').trim();
    if (/^Open layers/i.test(t)) break;
    if (t) lines.push(t);
  }
  return lines.join(' ');
}

/**
 * The walk's fleet hint (PANT-4056): per layer, how many repos use each
 * choice. A repo whose override couldn't be read has no `choices` and is
 * left out, so it never counts toward any choice.
 */
export function choiceCounts(repos) {
  const out = Object.fromEntries(LAYER_IDS.map((id) => [id, Object.create(null)]));
  for (const repo of repos) {
    if (!repo.choices) continue;
    for (const id of LAYER_IDS) {
      const value = repo.choices[id];
      if (value == null) continue;
      out[id][value] = (out[id][value] ?? 0) + 1;
    }
  }
  return out;
}

const INIT_KEYS = ['set', 'layers'];
const INIT_STATUS = { 'owner-file-exists': 409, 'read-only': 409, 'changed-on-disk': 409 };

function reject(reply, code, errors) {
  reply.code(code).send({ errors: errors.map((e) => ({ path: e.path ?? '', rule: e.rule, message: e.message ?? e.rule })) });
}

/**
 * Register the settings routes on `app`. Options (all set when the app is
 * built, never per request): env, home, codeRoot, run, setsDir, and
 * `differenceEntries` (an array or `() => array` of `{slug, workingBranch?}`;
 * defaults to the fleet list `vulcan settings differences` uses).
 */
export function settingsRoutes(app, opts, done) {
  const env = opts.env || process.env;
  const home = opts.home || os.homedir();
  const { codeRoot, run, setsDir } = opts;
  // S-24: the one file this server reads and writes, fixed now.
  const candidates = settingsCandidates({ env, home });
  const settingsFile = candidates.find((c) => fs.existsSync(c)) || candidates[0];
  const fileEnv = { ...env, VULCAN_SETTINGS: settingsFile };
  const histOpts = { env, home };

  function load() {
    if (!fs.existsSync(settingsFile)) return { ...shippedSettings('ours', { setsDir }), tried: [settingsFile] };
    return loadSettings({ env: fileEnv, home, codeRoot, setsDir });
  }

  function differenceEntries() {
    const e = opts.differenceEntries;
    if (Array.isArray(e)) return e;
    if (typeof e === 'function') return e();
    return resolveBaselineRepos({
      pantheonHome: env.VULCAN_PANTHEON_HOME || null,
      codeRoot,
      includeMultica: true,
      multicaProfile: resolveProfile(undefined),
      run
    });
  }

  // JSON only, parsed with plain JSON.parse: Fastify's default parser answers
  // `__proto__` with a 400, and S-23 wants the validator's 422 (prototype-key).
  // A parse failure never echoes the body (V8's message quotes the input).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: MAX_SETTINGS_BYTES }, (_req, body, next) => {
    try {
      next(null, JSON.parse(body));
    } catch {
      const e = new Error('the body is not valid JSON');
      e.statusCode = 400;
      next(e);
    }
  });

  // Order: unknown layer (404, before any lookup), token (401), media type (415).
  // All three run before the body is read.
  app.addHook('onRequest', async (request, reply) => {
    const { layer } = request.params || {};
    if (layer !== undefined && !Object.hasOwn(LAYERS, layer)) {
      return reject(reply, 404, [{ path: 'layer', rule: 'unknown-layer', message: `unknown layer; one of ${LAYER_IDS.join(', ')}` }]);
    }
    if (request.method !== 'PATCH' && request.method !== 'POST') return undefined;
    // Starting a check reads repos and writes nothing, like GET /settings/differences.
    if (request.routeOptions?.url === '/settings/differences/check') return undefined;
    if (!bearerMatches(request.headers.authorization, readServerToken({ env, home }))) {
      return reject(reply, 401, [{ path: '', rule: 'no-token', message: `settings writes need Authorization: Bearer <token> from ${serverTokenPath({ env, home })}` }]);
    }
    const type = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') {
      return reject(reply, 415, [{ path: '', rule: 'not-json', message: 'settings writes take Content-Type: application/json only' }]);
    }
    return undefined;
  });

  app.get('/settings', async (_request, reply) => {
    const loaded = load();
    const rows = LAYER_IDS.map((id) => layerRow(id, loaded.merged));
    const exists = !!loaded.path;
    if (exists) reply.header('ETag', etag(loaded.sha256));
    return {
      path: settingsFile,
      shown_path: shownPath(settingsFile, home),
      exists,
      writable: exists && !writeRefusal(settingsFile, { env }),
      source: loaded.source,
      base: loaded.base,
      schema_version: loaded.schema_version,
      sha256: exists ? loaded.sha256 : null,
      layers: rows,
      options: layerOptions(),
      counts: layerCounts(rows),
      app: appBody(loaded)
    };
  });

  function appBody(loaded) {
    return { icon: appIcon(loaded.doc), icons: [...APP_ICONS] };
  }

  // GET /settings/app: the shell reads this on start. A file it can't read
  // still opens the app, with the maker (the default).
  app.get('/settings/app', async () => {
    try {
      return appBody(load());
    } catch (e) {
      if (!(e instanceof SettingsError)) throw e;
      return { icon: APP_ICONS[0], icons: [...APP_ICONS] };
    }
  });

  app.patch('/settings/app', { bodyLimit: MAX_SETTINGS_BYTES }, async (request, reply) => {
    const refuse = (code, errors) => {
      logRejected(errors, histOpts, 'server');
      return reject(reply, code, errors);
    };
    const ro = writeRefusal(settingsFile, { env });
    if (ro) return reject(reply, 409, [{ path: '', rule: 'read-only', message: ro }]);
    if (!fs.existsSync(settingsFile)) {
      return reject(reply, 409, [{ path: '', rule: 'no-owner-file', message: 'no owner settings file to change; create one first (vulcan settings init)' }]);
    }
    const ifMatch = request.headers['if-match'];
    if (ifMatch === undefined) {
      return refuse(428, [{ path: '', rule: 'if-match-required', message: 'send If-Match with the ETag from GET /settings' }]);
    }
    const body = request.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return refuse(422, [{ path: 'app', rule: 'not-an-object', message: 'the body is {icon}' }]);
    }
    const doc = { schema_version: 1, app: Object.assign(Object.create(null), body) };
    const shape = validateSettings(doc, { kind: 'owner' });
    if (!shape.ok) return refuse(422, shape.errors);
    if (!('icon' in body)) return refuse(422, [{ path: 'app.icon', rule: 'missing-key', message: 'is required' }]);

    let loaded;
    try {
      loaded = load();
    } catch (e) {
      if (!(e instanceof SettingsError)) throw e;
      return refuse(409, e.errors);
    }
    const current = ifMatchTags(ifMatch);
    if (!current.includes('*') && !current.includes(loaded.sha256)) {
      return refuse(412, [{ path: '', rule: 'changed-on-disk', message: 'the settings file changed since your GET; reload and try again' }]);
    }
    let saved;
    try {
      saved = saveAppIcon(settingsFile, body.icon, { env, home, codeRoot, expectedSha: loaded.sha256 });
    } catch (e) {
      if (!(e instanceof SettingsError)) throw e;
      return refuse(e.errors.some((x) => x.rule === 'changed-on-disk') ? 412 : 422, e.errors);
    }
    if (saved.changed) {
      appendHistory(
        { actor: 'server', app: true, before: saved.before, after: saved.icon, file_sha_before: saved.sha256_before, file_sha_after: saved.sha256_after },
        histOpts
      );
    }
    reply.header('ETag', etag(saved.sha256_after));
    return { changed: saved.changed, icon: saved.icon, icons: [...APP_ICONS], sha256: saved.sha256_after };
  });

  app.get('/settings/layers/:layer', async (request, reply) => {
    const loaded = load();
    if (loaded.path) reply.header('ETag', etag(loaded.sha256));
    return layerRow(request.params.layer, loaded.merged);
  });

  // Each repo's rule file too, so one the repo wrote itself is listed (PANT-4055).
  function ruleFiles() {
    const known = knownHashes('rule_file', { logFile: renderedLogPath({ env, home }) });
    return { ruleFile: (slug, branch, settings) => ruleFileState(run, { slug, branch, settings, known }) };
  }

  function withCounts(report) {
    const counts = Object.fromEntries(LAYER_IDS.map((id) => [id, 0]));
    for (const repo of report.repos) {
      const seen = new Set();
      for (const row of repo.rows || []) {
        if (row.layer && !String(row.status).startsWith('same as owner')) seen.add(row.layer);
      }
      for (const id of seen) if (id in counts) counts[id]++;
    }
    return { ...report, counts, choice_counts: choiceCounts(report.repos) };
  }

  // PANT-4057: the last report and the check under way live in this process
  // only. After a restart nothing has been checked, and the screen says so.
  let last = null; // { checked_at, report }
  let check = null; // { total, done, current }
  let checkError = null;

  function remember(report) {
    last = { checked_at: new Date().toISOString(), report };
    return report;
  }

  /** One repo at a time, yielding between repos so progress can be read while it runs. */
  function startCheck() {
    if (check) return;
    checkError = null;
    let entries;
    let loaded;
    let options;
    try {
      entries = differenceEntries();
      loaded = load();
      options = ruleFiles();
    } catch (err) {
      checkError = err.message;
      return;
    }
    const repos = [];
    check = { total: entries.length, done: 0, current: entries[0]?.slug ?? null };
    const next = (i) => {
      if (i >= entries.length) {
        const blocking = repos.some((r) => r.error || (r.findings || []).some((f) => !f.advisory));
        remember(withCounts({ ok: !blocking, repos, totals: differenceTotals(repos) }));
        check = null;
        return;
      }
      check.current = entries[i].slug;
      setImmediate(() => {
        try {
          repos.push(...settingsDifferences(run, [entries[i]], loaded, options).repos);
        } catch (err) {
          repos.push({ slug: entries[i].slug, error: err.message, rows: [] });
        }
        check.done = i + 1;
        next(i + 1);
      });
    };
    next(0);
  }

  function checkState() {
    return {
      running: !!check,
      total: check ? check.total : null,
      done: check ? check.done : null,
      current: check ? check.current : null,
      checked_at: last ? last.checked_at : null,
      error: checkError
    };
  }

  app.get('/settings/differences', async () => {
    const loaded = load();
    return remember(withCounts(settingsDifferences(run, differenceEntries(), loaded, ruleFiles())));
  });

  app.post('/settings/differences/check', async (_request, reply) => {
    startCheck();
    reply.code(checkError ? 500 : 202);
    return checkState();
  });

  app.get('/settings/differences/check', async () => checkState());

  app.get('/settings/differences/last', async () => (last ? last : { checked_at: null, report: null }));

  app.get('/settings/sets', async () => ({
    sets: SET_NAMES.map((name) => {
      const steps = walkSteps(name, { setsDir }).map((s) => ({ layer: s.id, title: s.title, open: s.open, record: s.record }));
      const open = steps.filter((s) => s.open).length;
      return {
        name,
        description: setDescription(loadShippedSet(name, setsDir ? { dir: setsDir } : {}).text),
        counts: { layers: steps.length, chosen: steps.length - open, open },
        steps
      };
    })
  }));

  // The web walk's one write (vs-14): the same runSettingsInit() as
  // `vulcan settings init`, so the same validator and the same single atomic
  // write (S-11, S-16). Never --force: an existing owner file is a 409.
  app.post('/settings/init', { bodyLimit: MAX_SETTINGS_BYTES }, async (request, reply) => {
    const body = request.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      const errors = [{ path: '', rule: 'not-an-object', message: 'the body is {set, layers}' }];
      logRejected(errors, histOpts, 'server');
      return reject(reply, 422, errors);
    }
    const unknown = Object.keys(body).filter((k) => !INIT_KEYS.includes(k));
    if (unknown.length) {
      const errors = [{ path: '', rule: 'unknown-key', message: `the body takes ${INIT_KEYS.join(' and ')} only` }];
      logRejected(errors, histOpts, 'server');
      return reject(reply, 422, errors);
    }
    const result = await runSettingsInit({
      set: body.set,
      answers: body.layers,
      actor: 'server',
      file: settingsFile,
      env,
      home,
      codeRoot,
      setsDir
    });
    if (result.status !== 0) {
      const errors = result.errors.length ? result.errors : [{ path: '', rule: 'refused', message: 'settings init refused' }];
      return reject(reply, INIT_STATUS[errors[0].rule] ?? 422, errors);
    }
    const after = load();
    reply.header('ETag', etag(after.sha256));
    reply.code(201);
    return { path: settingsFile, base: after.base, sha256: after.sha256, layers: LAYER_IDS.map((id) => layerRow(id, after.merged)) };
  });

  app.patch('/settings/layers/:layer', { bodyLimit: MAX_SETTINGS_BYTES }, async (request, reply) => {
    const { layer } = request.params;
    const refuse = (code, errors) => {
      logRejected(errors, histOpts, 'server');
      return reject(reply, code, errors);
    };

    const ro = writeRefusal(settingsFile, { env });
    if (ro) return reject(reply, 409, [{ path: '', rule: 'read-only', message: ro }]);
    if (!fs.existsSync(settingsFile)) {
      return reject(reply, 409, [{ path: '', rule: 'no-owner-file', message: 'no owner settings file to change; create one first (vulcan settings init)' }]);
    }

    const ifMatch = request.headers['if-match'];
    if (ifMatch === undefined) {
      return refuse(428, [{ path: '', rule: 'if-match-required', message: 'send If-Match with the ETag from GET /settings' }]);
    }

    const body = request.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return refuse(422, [{ path: `layers.${layer}`, rule: 'not-an-object', message: 'the body is one layer record' }]);
    }
    // The request as a patch document first: unknown keys at any depth,
    // prototype keys, secret-like keys or values, and the keys PATCH may
    // never change (schema_version, base, accepted_deviations), before any merge.
    const { confirm_weaken: confirmWeaken, ...rest } = body;
    // Null-prototype objects: assigning a `__proto__` key keeps it an own key
    // the scan can see, instead of setting the prototype.
    const top = Object.create(null);
    const record = Object.create(null);
    for (const [k, v] of Object.entries(rest)) (NOT_WRITABLE.includes(k) ? top : record)[k] = v;
    const shape = validateSettings({ ...top, layers: { [layer]: record } }, { kind: 'patch' });
    if (!shape.ok) return refuse(422, shape.errors);
    if (confirmWeaken !== undefined && confirmWeaken !== layer) {
      return refuse(422, [{ path: 'confirm_weaken', rule: 'bad-confirm-weaken', message: 'confirm_weaken must be the layer name' }]);
    }

    let loaded;
    try {
      loaded = load();
    } catch (e) {
      if (!(e instanceof SettingsError)) throw e;
      return refuse(409, e.errors);
    }
    const current = ifMatchTags(ifMatch);
    if (!current.includes('*') && !current.includes(loaded.sha256)) {
      return refuse(412, [{ path: '', rule: 'changed-on-disk', message: 'the settings file changed since your GET; reload and try again' }]);
    }

    const plan = record.not_chosen === true ? planNotChosen(loaded, layer) : planLayerSet(loaded, layer, toChange(record), { setsDir });
    if (!plan.ok) return refuse(422, plan.errors);
    if (!plan.changes.length) {
      reply.header('ETag', etag(loaded.sha256));
      return { layer, changed: false, row: layerRow(layer, loaded.merged) };
    }
    if (plan.weakened && confirmWeaken !== layer) {
      return refuse(422, [
        { path: `layers.${layer}.strictness`, rule: 'weaken-not-confirmed', message: `${layer} is required and this lowers it; send confirm_weaken: "${layer}"` }
      ]);
    }

    let shas;
    try {
      shas = commitOwnerWrite(settingsFile, plan.doc, loaded.sha256, { env, home, codeRoot });
    } catch (e) {
      if (!(e instanceof SettingsError)) throw e;
      return refuse(e.errors.some((x) => x.rule === 'changed-on-disk') ? 412 : 422, e.errors);
    }
    appendHistory(
      {
        actor: 'server',
        layer,
        ...historyShape(plan.changes),
        weakened_required: plan.weakened,
        file_sha_before: shas.sha_before,
        file_sha_after: shas.sha_after
      },
      histOpts
    );
    const after = load();
    reply.header('ETag', etag(after.sha256));
    return { layer, changed: true, weakened_required: plan.weakened, row: layerRow(layer, after.merged) };
  });

  function planNotChosen(loaded, layer) {
    const doc = JSON.parse(JSON.stringify(loaded.doc));
    doc.layers = { ...(doc.layers || {}), [layer]: { not_chosen: true } };
    const res = validateOwnerChange(doc, { setsDir });
    if (!res.ok) return res;
    const before = loaded.merged.layers[layer];
    const changes = before.not_chosen ? [] : [{ field: 'not_chosen', before: false, after: true }];
    return { ok: true, errors: [], doc, changes, weakened: lowersRequired(layer, before, res.merged.layers[layer]) };
  }

  done();
}

/** A validated layer record as planLayerSet()'s `change` (details as k=v, like --detail). */
function toChange(record) {
  const change = {};
  for (const k of ['choice', 'strictness', 'why', 'source', 'refs']) {
    if (k in record) change[k] = record[k];
  }
  if (record.details) change.details = Object.entries(record.details).map(([k, v]) => `${k}=${v}`);
  return change;
}
