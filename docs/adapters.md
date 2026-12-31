# Workspace Adapters

Vulcan's workspace sync surface is fully pluggable. Any external system that can represent a "workspace" and "project" can be targeted by writing an adapter that conforms to the `WorkspaceAdapter` contract.

## What adapters do

When you run:

```bash
vulcan workspace sync <workspace-id> --adapter <name>
```

Vulcan loads your adapter, calls `syncProject` once per repo in the workspace, and prints per-project results. A single failure does not abort the rest.

## The WorkspaceAdapter contract

Every adapter is an ES module (`.mjs`) that exports two functions:

### `capabilities()`

Returns an object describing what this adapter can do:

```js
export function capabilities() {
  return {
    createWorkspace: true,
    getWorkspace: true,
    syncProject: true,
  };
}
```

Vulcan calls `capabilities()` before dispatching any request and will skip methods that return `false` (rather than throwing).

### `dispatch(req)`

The single entry point for all requests:

```js
export async function dispatch(req) {
  const { method, params } = req;
  // handle method
}
```

`req.method` is one of the supported `WorkspaceAdapter` methods (see table below). `req.params` is a method-specific object.

## Supported methods

| Method | `req.params` shape | Description |
|--------|--------------------|-------------|
| `createWorkspace` | `{ id, name, description? }` | Create a workspace entity in the target system |
| `getWorkspace` | `{ id }` | Fetch current workspace metadata |
| `syncProject` | `{ workspaceId, repo, name? }` | Register or update a project in the workspace |

## Built-in adapters

### Multica (`multica`)

Shells out to the `multica` CLI to manage workspaces and projects. Uses `multica project create` and `multica project list` under the hood.

Configuration: requires a valid `multica` CLI on `PATH`, authenticated with a workspace.

```bash
vulcan workspace sync my-ws --adapter multica --workspace my-multica-workspace
```

### Pantheon (`pantheon`)

Syncs workspace projects into the Pantheon god registry (`pantheon.gods.yaml`). A project with no entry gets one through a PR to pantheon-v2: the entry is appended as text at the end of the `gods:` list (the file's comments and formatting are untouched) in the registry schema (`name`, `repo`, `local`, `role` placeholder, `phase`, `shape`, `working_branch`, `multica_agent`, `multica_project`). `provision`/`import` take `--phase` (default `building`) and `--shape` (default `service`) for that entry.

```bash
vulcan workspace sync my-ws --adapter pantheon --pantheon-home ~/code/pantheon-v2
```

### Pantheon reconciler (`pantheon-reconcile`)

A heavier variant of the Pantheon adapter that also reconciles binding state (Multica project IDs, agent IDs) against the live registry.

### Linear (stub)

Interface stub — `capabilities()` returns all `false`. Returns a `"not yet implemented"` error for any dispatch call. Drop-in implementation is a future story.

### Jira (stub)

Same as Linear — interface only, no implementation yet.

## Writing a custom adapter

Create `./my-adapter.mjs`:

```js
export function capabilities() {
  return {
    createWorkspace: true,
    getWorkspace: false,   // not supported
    syncProject: true,
  };
}

export async function dispatch(req) {
  const { method, params } = req;

  if (method === 'createWorkspace') {
    // ... create the workspace in your system
    return { id: params.id, created: true };
  }

  if (method === 'syncProject') {
    // ... register the project
    return { repo: params.repo, synced: true };
  }

  // Always throw AdapterError for unknown methods
  const { AdapterError, UNKNOWN_METHOD } = await import('./lib/adapters/base.mjs');
  throw new AdapterError(UNKNOWN_METHOD, `Unknown method: ${method}`);
}
```

Then use it:

```bash
vulcan workspace sync my-ws --adapter ./my-adapter.mjs
```

## Error handling

Adapters should throw `AdapterError` (from `lib/adapters/base.mjs`) for expected failures. Vulcan catches these and includes them in the per-project result output without aborting the rest of the sync.

```js
import { AdapterError, NOT_FOUND, AUTH_FAILURE } from '../lib/adapters/base.mjs';

// Resource doesn't exist
throw new AdapterError(NOT_FOUND, 'Workspace not found');

// Bad credentials
throw new AdapterError(AUTH_FAILURE, 'API key rejected');
```

See [Architecture → Error codes](architecture.md#error-codes) for the full list of ABI error codes.

## gate_mode

`dispatchWithGate(adapterConfig, req, gateMode)` in `base.mjs` lets callers control what happens when no adapter is configured:

| `gateMode` | Behavior |
|------------|---------|
| `'soft'` | Returns a `no-op` result; does not throw |
| `'strict'` | Throws `AdapterError(NO_ADAPTER, ...)` |

Use `'soft'` for optional integrations (e.g., Multica registration is nice-to-have), `'strict'` for required ones (e.g., `syncProject` must succeed to proceed).
