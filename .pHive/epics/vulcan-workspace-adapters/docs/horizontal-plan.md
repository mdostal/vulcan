# Horizontal Plan: vulcan-workspace-adapters

## Layers

1. **Workspace storage** (`lib/workspace.mjs`, new) — the flat-file
   read/write layer for `Dostal-Pantheon-Hive-v1/workspaces.yaml`, mirroring
   `lib/meta-manifest.mjs`'s shape (pure read/write helpers, atomic-append
   semantics, degrade-safe on malformed/missing state).
2. **Workspace CLI surface** (`bin/vulcan.mjs`, extends existing) —
   `workspace create/list/add-project/status` subcommands.
3. **Adapter ABI** (`lib/adapters/base.mjs`, new) — the shared
   `dispatch`/`capabilities`/error-code/`gate_mode` contract every adapter
   implements. No I/O of its own — a schema/contract module plus a loader
   (config-driven, mirroring Hive's `adapter: "multica"|"pantheon"|<path>`
   resolution).
4. **Multica adapter** (`lib/adapters/multica.mjs`, new) — implements the
   ABI by shelling out via the existing `run()`, reusing
   `create-multica-project`'s already-proven command shape.
5. **Pantheon adapter** (`lib/adapters/pantheon.mjs`, new) — implements the
   ABI's request/response methods via the existing `--pantheon-home`
   registration steps (`register-gods-yaml`, etc.) plus a periodic-reconcile
   wrapper script (`lib/adapters/pantheon-reconcile.mjs`) that calls the same
   `syncProject` method on an interval, mirroring
   `core/plugins/god-project-reconciler.ts`'s diff-and-repair idiom.
6. **Linear/Jira stub adapters** (`lib/adapters/linear.mjs`,
   `lib/adapters/jira.mjs`, new) — implement `capabilities()` truthfully
   (declaring no supported methods) and return a clear
   `OPERATION_UNSUPPORTED` ABI error for every other method. Proves the seam
   without inventing untested integration code.
7. **Local API server** (`server/`, new — a new package, Fastify, matching
   Consus's stack) — wraps layers 1-6 as HTTP endpoints. Its own
   `package.json`/`tsconfig` (or plain `.mjs`, matching the CLI's own
   language choice — see story-writing-time decision), run via `npm run
   dev:server`, alongside the existing `npm test`.

## Cross-layer dependencies

- Layer 2 (CLI) depends on layer 1 (storage) only — no adapter dependency to
  create/list a workspace.
- Layers 4-6 (adapter implementations) depend on layer 3 (the ABI contract)
  — each adapter is independently buildable once the ABI shape is fixed.
- Layer 5's reconcile wrapper depends on layer 4 existing as a pattern
  reference (same shelling-out style) but not on layer 4's actual code.
- Layer 7 (server) depends on layers 1-6 all existing — it's the integration
  point, built last.
