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
  DEFAULT_WORKSPACES_FILE
} from '../lib/workspace.mjs';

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
 */
export function buildServer(opts = {}) {
  const workspacesFile = opts.workspacesFile || DEFAULT_WORKSPACES_FILE;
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
