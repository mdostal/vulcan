# Vertical Plan: vulcan-workspace-adapters

Each slice leaves Vulcan in a genuinely more-capable, working state.

## Slice 1 — Workspace entity (CLI-usable end to end)

Layers 1-2: `lib/workspace.mjs` + the `workspace create/list/add-project/
status` CLI subcommands. **Working state after this slice:** an operator can
create a workspace, attach existing/imported repos to it, and see its
checklist status — entirely via the CLI, no adapter or server required yet.

## Slice 2 — Adapter ABI + Multica adapter

Layers 3-4: the shared `dispatch`/`capabilities` contract plus a real,
working Multica adapter. **Working state after this slice:** a workspace can
be synced to a real Multica project via `vulcan workspace sync <id> --adapter
multica` (or equivalent), proving the ABI against one real, already-proven
integration before the harder one.

## Slice 3 — Pantheon adapter (request/response + reconcile)

Layer 5: both calling patterns. **Working state after this slice:** a
workspace can also sync to Pantheon (one-shot), and a standalone reconcile
script can be run (manually, or later via cron/launchd — scheduling itself
is out of scope) to keep it in sync on an interval, matching Pantheon's own
established idiom.

## Slice 4 — Linear/Jira interface stubs

Layer 6: proves the adapter seam is real and extensible without committing
to untested third-party API integration. **Working state after this slice:**
`vulcan workspace sync <id> --adapter linear` fails with a clear, correct
`OPERATION_UNSUPPORTED` error rather than a crash or a silent no-op —
demonstrable, testable behavior, not a TODO comment.

## Slice 5 — Local API server (capstone)

Layer 7: the Fastify server wrapping everything above. **Working state after
this slice:** every operation available via the CLI (workspace CRUD, all
four adapters) is also available over HTTP, tested at the HTTP layer
directly — the real, working foundation `vulcan-brand-and-dashboard`'s
front-end will call from its first story.

## Deferred, explicitly out of scope for this epic

- Dashboard front-end, Tauri wrapper, brand identity pipeline, dogfooding
  close — all `vulcan-brand-and-dashboard` (see design-discussion §0
  revision 1).
- Reconcile-loop scheduling (cron/launchd/systemd wiring) — the script from
  slice 3 exists and works when invoked; automating its cadence is a
  separate, smaller follow-up story whenever it's actually needed.
