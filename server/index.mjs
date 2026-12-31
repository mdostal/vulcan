// server/index.mjs — a small local HTTP API wrapping lib/workspace.mjs's
// pure functions, mirroring Consus's server/ (Fastify) + web/ split (the
// one sibling god with both halves fully built — see
// pantheon/consus/server/index.ts). Deliberately thin: every route here
// does the exact same read-file/call-pure-function/write-file dance
// bin/vulcan.mjs's `workspace` CLI subcommand group already does around
// createWorkspace/listWorkspaces/getWorkspace/addProjectToWorkspace/
// computeWorkspaceChecklist — just serialized as JSON over HTTP instead of
// printed to stdout. No business logic lives in this file.
import Fastify from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import {
  createWorkspace,
  listWorkspaces,
  getWorkspace,
  computeWorkspaceChecklist,
  setWorkspaceChecklistField,
  patchWorkspace
} from '../lib/workspace.mjs';
import { syncWorkspaceProjects } from '../lib/workspace-sync.mjs';
import { atomicWriteFileSync } from '../lib/settings.mjs';
import { probeState, localPathFor, resolvePaths, VISION_SCAFFOLD_RELPATH } from '../lib/provision.mjs';
import { countInPlace } from '../lib/project-checklist.mjs';
import { slugFromRemote } from '../lib/reap.mjs';
import { run as defaultRun } from '../lib/exec.mjs';
import { settingsRoutes, ensureServerToken, shownPath } from './settings-routes.mjs';

// hive.config.yaml lives at this project's own repo root — there's no
// existing constant for it (grep confirms no other module reads this file
// today), so this server is the first consumer and picks the obvious
// default: resolved against process.cwd(), matching how `npm run
// dev:server`/`node server/index.mjs` are always invoked from the repo
// root. `opts.hiveConfigPath` (see buildServer() below) overrides this for
// tests exactly like `opts.workspacesFile` already does for workspaces.yaml.
const DEFAULT_HIVE_CONFIG_PATH = path.join(process.cwd(), 'hive.config.yaml');

// atomicWriteFileSync() moved to lib/settings.mjs (PANT-3947): the settings
// model saves the owner file with it, and the /config and profile PATCH routes
// below keep using the same helper.

/**
 * Builds (but does not start) a Fastify app instance exposing
 * lib/workspace.mjs's operations over HTTP. Returned BEFORE `.listen()` is
 * called, per Fastify's own recommended testing pattern — callers (tests,
 * the CLI entrypoint below) use `app.inject()` or `app.listen()` themselves.
 *
 * Paths (PANT-1316): the code root, meta repo and workspaces file are
 * resolved via lib/provision.mjs's resolvePaths() — the same resolver
 * bin/vulcan.mjs uses — so VULCAN_CODE_ROOT, VULCAN_META_REPO and
 * VULCAN_WORKSPACES_FILE move them (dragon: VULCAN_CODE_ROOT=/pantheon/code).
 * `opts.env` (default process.env) is the env read; `opts.codeRoot`,
 * `opts.metaRepo` and `opts.workspacesFile` win over it. The resolved
 * triple is exposed as `app.vulcanPaths`.
 *
 * `opts.workspacesFile` overrides which file every route reads/writes. A direct opts override (rather than
 * bin/vulcan.mjs's sandboxed-HOME-env-var approach, see
 * test/workspace-cli.test.mjs's header comment) is the simpler seam for
 * HTTP-level tests: it lets each test point the whole app at its own
 * fs.mkdtempSync()'d temp file with no subprocess/env-var indirection.
 *
 * `opts.probeStateOpts` is the equivalent seam for
 * GET /workspaces/:id/projects/:owner/:repo/status: it's spread verbatim
 * into every probeState() call (see lib/provision.mjs), so a test can pass
 * `{ run, codeRoot, metaRepo }` the exact same way test/provision.test.mjs's
 * own probeState() tests inject a fake `run()` — no real gh/git/multica
 * shell-out needed in tests. The resolved codeRoot/metaRepo are passed by
 * default, and anything in opts.probeStateOpts wins over them.
 *
 * `opts.codeRoot` overrides the root local checkouts are resolved under for
 * GET/PATCH /projects/:owner/:repo/profile (see lib/provision.mjs's
 * localPathFor, reused here rather than reimplemented). `opts.hiveConfigPath` overrides
 * which file GET/PATCH /config read/write, defaulting to
 * DEFAULT_HIVE_CONFIG_PATH above. Both follow the exact same
 * injectable-opts-for-test-isolation pattern as opts.workspacesFile.
 *
 * `opts.run` (default lib/exec.mjs's run) is the shell runner GET
 * /config/source asks git with; tests pass a fake one.
 */
export function buildServer(opts = {}) {
  const paths = resolvePaths({
    codeRoot: opts.codeRoot,
    metaRepo: opts.metaRepo,
    workspacesFile: opts.workspacesFile,
    env: opts.env || process.env
  });
  const { codeRoot, metaRepo, workspacesFile } = paths;
  const probeStateOpts = { codeRoot, metaRepo, ...(opts.probeStateOpts || {}) };
  const hiveConfigPath = opts.hiveConfigPath || DEFAULT_HIVE_CONFIG_PATH;
  const run = opts.run || defaultRun;
  const app = Fastify({ logger: false });
  app.decorate('vulcanPaths', paths);

  // S-21 (vs-12): every route, settings or not. A Host other than
  // 127.0.0.1/localhost is DNS rebinding and gets a 400; a state-changing
  // request from a browser page outside ALLOWED_ORIGINS is CSRF and gets a
  // 403. No Origin at all (the CLI, curl) is allowed. The port is checked
  // once it is known: `opts.port`, else the port the app is listening on;
  // app.inject() before listen() checks the name only. There is no CORS
  // header anywhere (S-9): the web dev server reaches this through its proxy.
  const allowedOrigins = new Set([...ALLOWED_ORIGINS, ...(opts.allowedOrigins || [])]);
  app.addHook('onRequest', async (request, reply) => {
    const port = opts.port ?? (app.server.listening ? app.server.address()?.port : undefined);
    if (!hostAllowed(request.headers.host, port)) {
      reply.code(400).send({ error: 'Host not allowed: this server answers to 127.0.0.1 and localhost only' });
      return reply;
    }
    const origin = request.headers.origin;
    if (origin !== undefined && !SAFE_METHODS.has(request.method)) {
      const own = port !== undefined && (origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`);
      if (!own && !allowedOrigins.has(origin)) {
        reply.code(403).send({ error: 'Origin not allowed' });
        return reply;
      }
    }
    return undefined;
  });

  // Top-level error handler: any unexpected thrown error (i.e. anything not
  // already handled by a route's own try/catch below) becomes a clean JSON
  // 500 rather than Fastify's raw default error page. The specific 400/404
  // cases in each route run BEFORE this — they reply directly and return,
  // never throwing, so this handler mostly only ever sees genuinely
  // unexpected failures.
  //
  // One exception: Fastify's own built-in JSON body parser throws BEFORE a
  // route handler ever runs when the request body isn't valid JSON (e.g. a
  // malformed PATCH payload) — that error arrives here too, already tagged
  // with `statusCode: 400` (Fastify's FST_ERR_CTP_INVALID_JSON). Honor that
  // tag rather than collapsing it to a generic 500: a malformed request body
  // is a caller mistake, not a server failure, exactly like every explicit
  // 400 this file's routes already send. Anything untagged (no 4xx
  // statusCode) is a genuinely unexpected error and still becomes a 500.
  app.setErrorHandler((err, _request, reply) => {
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      reply.code(err.statusCode).send({ error: err.message || 'bad request' });
      return;
    }
    app.log?.error?.(err);
    reply.code(500).send({ error: 'internal error' });
  });

  function readWorkspacesFile() {
    try {
      return fs.readFileSync(workspacesFile, 'utf8');
    } catch {
      return '';
    }
  }

  function writeWorkspacesFile(text) {
    fs.mkdirSync(path.dirname(workspacesFile), { recursive: true });
    fs.writeFileSync(workspacesFile, text);
  }

  app.post('/workspaces', async (request, reply) => {
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const { id, name, description } = body;
    if (!id || typeof id !== 'string') {
      reply.code(400).send({ error: 'POST /workspaces requires a string "id"' });
      return;
    }
    if (!name || typeof name !== 'string') {
      reply.code(400).send({ error: 'POST /workspaces requires a string "name"' });
      return;
    }

    const current = readWorkspacesFile();
    let next;
    try {
      next = createWorkspace(current, id, name, { description: description || '' });
    } catch (e) {
      reply.code(400).send({ error: e.message });
      return;
    }

    writeWorkspacesFile(next);
    reply.code(201).send(getWorkspace(next, id));
  });

  app.get('/workspaces', async (_request, reply) => {
    reply.code(200).send(listWorkspaces(readWorkspacesFile()));
  });

  app.get('/workspaces/:id', async (request, reply) => {
    const entry = getWorkspace(readWorkspacesFile(), request.params.id);
    if (!entry) {
      reply.code(404).send({ error: `no workspace with id "${request.params.id}"` });
      return;
    }
    reply.code(200).send(entry);
  });

  app.get('/workspaces/:id/status', async (request, reply) => {
    const entry = getWorkspace(readWorkspacesFile(), request.params.id);
    if (!entry) {
      reply.code(404).send({ error: `no workspace with id "${request.params.id}"` });
      return;
    }
    reply.code(200).send(computeWorkspaceChecklist(entry));
  });

  // POST /workspaces/:id/sync — the HTTP-equivalent of `vulcan workspace
  // sync <id> --adapter <name> [--pantheon-home <path>] [--workspace
  // <multica-workspace-name>]`. Body: {adapter, pantheonHome?, workspace?},
  // matching those three CLI flags one-for-one. Shares its entire
  // adapter-resolution + per-project dispatch loop with bin/vulcan.mjs's
  // `workspace sync` command via lib/workspace-sync.mjs's
  // syncWorkspaceProjects() — see that module's header comment for why it's
  // a standalone lib module rather than an import from bin/vulcan.mjs
  // itself. Same continue-past-failure semantics: a single project's
  // syncProject failure is caught and reported in that project's own result
  // entry, never stopping the rest.
  app.post('/workspaces/:id/sync', async (request, reply) => {
    const { id } = request.params;
    const current = readWorkspacesFile();
    const entry = getWorkspace(current, id);
    if (!entry) {
      reply.code(404).send({ error: `no workspace with id "${id}"` });
      return;
    }

    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const { adapter, pantheonHome, workspace } = body;
    const extraParams = {
      ...(pantheonHome ? { pantheonHome } : {}),
      ...(workspace ? { workspace } : {})
    };

    // loadAdapter's own clear AdapterError (unknown built-in name, not a
    // filesystem path either — see lib/adapters/base.mjs's
    // resolveAdapterPath) is a 400, not a 500: it's a caller/config mistake
    // (a bad "adapter" value in the request body), not an unexpected server
    // failure. Its message is returned unwrapped/unmodified, same as
    // bin/vulcan.mjs's die(e.message) for the CLI equivalent.
    let results;
    try {
      results = await syncWorkspaceProjects(entry, id, adapter, extraParams);
    } catch (e) {
      reply.code(400).send({ error: e.message });
      return;
    }

    if (results.some((r) => r.ok)) {
      const next = setWorkspaceChecklistField(current, id, 'has_adapters', 'done');
      writeWorkspacesFile(next);
    }

    reply.code(200).send(results);
  });

  // GET /workspaces/:id/projects/:owner/:repo/status — the HTTP-equivalent
  // of `vulcan status <owner/repo>`, scoped to one workspace's own project
  // list. Reuses lib/provision.mjs's ALREADY-SHIPPED probeState() (the same
  // 15-item provisioning checklist `vulcan status`/`vulcan provision` build
  // on) rather than reimplementing any of that probing logic here.
  //
  // Path-param shape: a real repo slug is `owner/repo` (contains a slash),
  // which a single Fastify `:repo` segment can't hold without either
  // URL-encoding on the client or an internal split/join. This route
  // instead accepts TWO path params, `:owner` and `:repo`, rejoined here as
  // `${owner}/${repo}` — no encoding step required on either side, and the
  // URL stays a plain, readable path
  // (`/workspaces/acme/projects/mdostal/newrepo/status`). This is the
  // documented choice for this story; a query-param or URL-encoded-segment
  // alternative would also have worked but adds encode/decode ceremony this
  // two-segment approach avoids entirely.
  //
  // Validates `owner/repo` against the workspace's OWN `projects` list
  // before probing — this is what stops the endpoint from being used to
  // probe arbitrary unrelated repos never added to this workspace; an
  // unlisted repo is a 404, exactly like an unknown workspace id.
  app.get('/workspaces/:id/projects/:owner/:repo/status', async (request, reply) => {
    const { id, owner, repo } = request.params;
    const entry = getWorkspace(readWorkspacesFile(), id);
    if (!entry) {
      reply.code(404).send({ error: `no workspace with id "${id}"` });
      return;
    }

    const slug = `${owner}/${repo}`;
    const projects = Array.isArray(entry.projects) ? entry.projects : [];
    if (!projects.includes(slug)) {
      reply.code(404).send({ error: `"${slug}" is not a project in workspace "${id}"` });
      return;
    }

    reply.code(200).send(await probeState(slug, probeStateOpts));
  });

  // GET /workspaces/:id/projects/summary (vs-22) — how many of the 15
  // checklist points (lib/project-checklist.mjs) are in place, for every
  // project of the workspace, so the project map can show it on each node
  // before one is picked. One probeState() per project, run side by side; a
  // project whose probe throws gets `{ slug, error }` and the others still
  // count. Reply: Array<{ slug, inPlace, total } | { slug, error }>, in the
  // order of the workspace's `projects`.
  app.get('/workspaces/:id/projects/summary', async (request, reply) => {
    const { id } = request.params;
    const entry = getWorkspace(readWorkspacesFile(), id);
    if (!entry) {
      reply.code(404).send({ error: `no workspace with id "${id}"` });
      return;
    }
    const projects = Array.isArray(entry.projects) ? entry.projects : [];
    const summary = await Promise.all(
      projects.map(async (slug) => {
        try {
          return { slug, ...countInPlace(await probeState(slug, probeStateOpts)) };
        } catch (e) {
          return { slug, error: e?.message || String(e) };
        }
      })
    );
    reply.code(200).send(summary);
  });

  // PATCH /workspaces/:id — the write-side counterpart to GET
  // /workspaces/:id, for a future dashboard's edit screens. Body: `updates`
  // shaped `{metadata?, branding?, vision?}`, handed verbatim to
  // lib/workspace.mjs's patchWorkspace() — see that function's own header
  // comment for the partial-merge semantics (unspecified fields on each
  // sub-object are left completely untouched; `projects`/`checklist` are
  // never touchable through this route, since patchWorkspace() itself
  // ignores any other key).
  //
  // Existence is checked via getWorkspace() BEFORE calling patchWorkspace()
  // so an unknown id is a clean 404 here, not a caught-exception 400 (the
  // pattern every other :id route above already follows) — patchWorkspace()
  // would itself throw on an unknown id, but that's not the code path this
  // route takes.
  app.patch('/workspaces/:id', async (request, reply) => {
    const { id } = request.params;
    const current = readWorkspacesFile();
    if (!getWorkspace(current, id)) {
      reply.code(404).send({ error: `no workspace with id "${id}"` });
      return;
    }

    const body = request.body && typeof request.body === 'object' ? request.body : {};
    let next;
    try {
      next = patchWorkspace(current, id, body);
    } catch (e) {
      reply.code(400).send({ error: e.message });
      return;
    }

    writeWorkspacesFile(next);
    reply.code(200).send(getWorkspace(next, id));
  });

  // GET/PATCH /config — this project's own hive.config.yaml, parsed/dumped
  // via js-yaml (matching lib/workspace.mjs's own yaml.load/yaml.dump
  // round-trip approach for structured, non-hand-preserved YAML — see that
  // module's header comment for why that's the right approach for a file
  // like this one, as opposed to meta-manifest.mjs's raw-text style).
  //
  // PATCH does a SHALLOW merge of the request body into the file's
  // TOP-LEVEL keys only: `{ ...current, ...body }` per top-level key, each
  // key's own value replaced wholesale by whatever the body provides for it
  // (not recursively merged into that key's own nested fields). This is
  // documented, deliberate scope for this story — hive.config.yaml's
  // top-level keys (metrics, execution, developer, planning, meta_team,
  // paths, ...) are each already a self-contained settings block in
  // practice, so a caller wanting to change one nested field re-sends that
  // whole top-level block; deep-merging arbitrary config isn't needed here.
  // Writes atomically via atomicWriteFileSync() above so a failure mid-write
  // (e.g. a JS exception during yaml.dump) never leaves hive.config.yaml
  // half-written.
  function readHiveConfig() {
    return fs.readFileSync(hiveConfigPath, 'utf8');
  }

  app.get('/config', async (_request, reply) => {
    let text;
    try {
      text = readHiveConfig();
    } catch {
      reply.code(404).send({ error: `no config file at "${hiveConfigPath}"` });
      return;
    }
    reply.code(200).send(yaml.load(text) || {});
  });

  // GET /config/source (vs-22) — which repo hive.config.yaml belongs to and
  // where the file is, for the head of the Repo config screen. `repo` is
  // owner/repo from the git remote `origin` of the file's folder, or the
  // folder's name when it has no GitHub remote. `exists` says whether the
  // file is there; this route never 404s, so the screen can name the repo
  // even before the file is written.
  app.get('/config/source', async (_request, reply) => {
    const dir = path.dirname(hiveConfigPath);
    const remote = run('git', ['-C', dir, 'remote', 'get-url', 'origin']);
    const repo = (remote.code === 0 && slugFromRemote(remote.stdout)) || path.basename(dir);
    reply.code(200).send({
      repo,
      path: hiveConfigPath,
      shown_path: shownPath(hiveConfigPath, opts.home || os.homedir()),
      exists: fs.existsSync(hiveConfigPath)
    });
  });

  app.patch('/config', async (request, reply) => {
    let text;
    try {
      text = readHiveConfig();
    } catch {
      reply.code(404).send({ error: `no config file at "${hiveConfigPath}"` });
      return;
    }

    const current = yaml.load(text) || {};
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const next = { ...current, ...body };

    atomicWriteFileSync(hiveConfigPath, yaml.dump(next));
    reply.code(200).send(next);
  });

  // GET/PATCH /projects/:owner/:repo/profile — the same read/write pair as
  // /config above, scoped instead to one repo's own local
  // .pHive/project-profile.yaml scaffold (see lib/provision.mjs's
  // VISION_SCAFFOLD_RELPATH/visionScaffoldYaml — the `setup-vision`
  // provisioning step that first creates this file). The local checkout
  // path is resolved via lib/provision.mjs's OWN localPathFor(repo,
  // codeRoot) — the exact same helper probeState()/provision() already use
  // — rather than reimplementing that join here; note localPathFor() takes
  // the bare repo name, not the full owner/repo slug (see its own
  // definition), matching how every existing call site invokes it.
  //
  // PATCH never creates this file: it edits an existing scaffold only,
  // exactly like the GET route it pairs with (both 404 the same way when
  // the file doesn't exist locally yet — provisioning/`setup-vision` is
  // what creates it, not this route).
  function projectProfilePath(owner, repo) {
    return path.join(localPathFor(repo, codeRoot), VISION_SCAFFOLD_RELPATH);
  }

  app.get('/projects/:owner/:repo/profile', async (request, reply) => {
    const { owner, repo } = request.params;
    const profilePath = projectProfilePath(owner, repo);
    let text;
    try {
      text = fs.readFileSync(profilePath, 'utf8');
    } catch {
      reply.code(404).send({ error: `no local project-profile.yaml for "${owner}/${repo}"` });
      return;
    }
    reply.code(200).send(yaml.load(text) || {});
  });

  app.patch('/projects/:owner/:repo/profile', async (request, reply) => {
    const { owner, repo } = request.params;
    const profilePath = projectProfilePath(owner, repo);
    let text;
    try {
      text = fs.readFileSync(profilePath, 'utf8');
    } catch {
      reply.code(404).send({ error: `no local project-profile.yaml for "${owner}/${repo}"` });
      return;
    }

    const current = yaml.load(text) || {};
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const next = { ...current, ...body };

    atomicWriteFileSync(profilePath, yaml.dump(next));
    reply.code(200).send(next);
  });

  // vs-12: /settings, /settings/layers/:layer, /settings/differences.
  app.register(settingsRoutes, {
    env: opts.env || process.env,
    home: opts.home,
    codeRoot,
    run,
    setsDir: opts.setsDir,
    differenceEntries: opts.differenceEntries
  });

  return app;
}

// S-21 allowlist: the Tauri shell's origins and the Vite dev server.
export const ALLOWED_ORIGINS = Object.freeze([
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'http://127.0.0.1:5173',
  'http://localhost:5173'
]);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** `127.0.0.1[:port]` or `localhost[:port]`; the port must equal `port` when that is known. */
export function hostAllowed(host, port) {
  const m = /^(127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/i.exec(String(host ?? ''));
  if (!m) return false;
  if (port === undefined) return true;
  return Number(m[2] ?? 80) === Number(port);
}

// Entrypoint guard mirrors lib/adapters/pantheon-reconcile.mjs's own
// `if (import.meta.url === \`file://${process.argv[1]}\`)` convention — the
// one place this module touches a real port/filesystem; buildServer() itself
// stays side-effect-free until called.
//
// PORT default: 4200. Consus's dev server defaults to :8722 (see
// pantheon/consus/server/index.ts) and Mnemosyne's own standalone service
// runs on a port in that same high-8000s range per this epic's research
// brief — 4200 sits well clear of both, plus this project's own tooling
// (vitest, etc.), so `npm run dev:server` never collides with a sibling
// god's dev instance running alongside it. Override with PORT=<n> as usual.
//
// HOST: always 127.0.0.1 (PANT-1316). This is a local, unauthenticated API
// that reads and writes files under the code root, so it must never listen
// on every interface (Fastify's default host is localhost, which can resolve
// to ::1 only on some boxes). The dashboard's default base URL matches.
export const SERVER_HOST = '127.0.0.1';

/**
 * Build the app, bind it to 127.0.0.1:`port`, and log one line with the
 * resolved code root / meta repo / workspaces file, so a wrong env is
 * visible at startup. Resolves to the listening app.
 */
export async function startServer({ port = 4200, env = process.env, log = console.log, ...opts } = {}) {
  const app = buildServer({ ...opts, env });
  // S-22: a fresh bearer token for settings writes on every start.
  ensureServerToken({ env, home: opts.home });
  await app.listen({ port, host: SERVER_HOST });
  const { port: bound } = app.server.address();
  const { codeRoot, metaRepo, workspacesFile } = app.vulcanPaths;
  log(
    `vulcan server listening on ${SERVER_HOST}:${bound} ` +
      `(code root: ${codeRoot}, meta repo: ${metaRepo}, workspaces: ${workspacesFile})`
  );
  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer({ port: Number(process.env.PORT) || 4200 }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
