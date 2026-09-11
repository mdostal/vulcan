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
import path from 'node:path';
import {
  createWorkspace,
  listWorkspaces,
  getWorkspace,
  computeWorkspaceChecklist,
  setWorkspaceChecklistField,
  DEFAULT_WORKSPACES_FILE
} from '../lib/workspace.mjs';
import { syncWorkspaceProjects } from '../lib/workspace-sync.mjs';
import { probeState } from '../lib/provision.mjs';

/**
 * Builds (but does not start) a Fastify app instance exposing
 * lib/workspace.mjs's operations over HTTP. Returned BEFORE `.listen()` is
 * called, per Fastify's own recommended testing pattern — callers (tests,
 * the CLI entrypoint below) use `app.inject()` or `app.listen()` themselves.
 *
 * `opts.workspacesFile` overrides which file every route reads/writes,
 * defaulting to lib/workspace.mjs's own DEFAULT_WORKSPACES_FILE — the same
 * real-path-under-the-operator's-home constant bin/vulcan.mjs's `workspace`
 * subcommand group reads/writes. A direct opts override (rather than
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
 * shell-out needed in tests. Defaults to `{}` (probeState()'s own real
 * defaultRun/defaultRunHttp/DEFAULT_CODE_ROOT/DEFAULT_META_REPO), matching
 * `vulcan status <owner/repo>`'s own unopinionated `probeState(pos[0], {})`
 * call in bin/vulcan.mjs.
 */
export function buildServer(opts = {}) {
  const workspacesFile = opts.workspacesFile || DEFAULT_WORKSPACES_FILE;
  const probeStateOpts = opts.probeStateOpts || {};
  const app = Fastify({ logger: false });

  // Top-level error handler: any unexpected thrown error (i.e. anything not
  // already handled by a route's own try/catch below) becomes a clean JSON
  // 500 rather than Fastify's raw default error page. The specific 400/404
  // cases in each route run BEFORE this — they reply directly and return,
  // never throwing, so this handler only ever sees genuinely unexpected
  // failures.
  app.setErrorHandler((err, _request, reply) => {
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

  return app;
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
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT) || 4200;
  const app = buildServer();
  app.listen({ port }).then(() => {
    // eslint-disable-next-line no-console
    console.log(`vulcan server listening on :${port} (workspaces: ${DEFAULT_WORKSPACES_FILE})`);
  });
}
