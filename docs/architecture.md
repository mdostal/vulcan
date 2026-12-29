# Architecture

Vulcan is the Pantheon's provisioning layer. While the orchestrator (Auriga) routes stories and handles task assignment, Vulcan creates the physical structure where those tasks take place.

## Role in the Pantheon

```mermaid
graph TD
    Auriga[Auriga<br/>orchestrates & routes] -->|story targets a repo| Pantheon
    Pantheon[Pantheon<br/>event: unprovisioned target_repo] -->|triggers one-shot run| Vulcan
    Vulcan[Vulcan<br/>provisions & wires] -->|repo is ready| RepoSwarm[Repo swarm<br/>kickoff → plan → execute]
    RepoSwarm -->|build story lands| Result[Shipped feature]
```

New repo · new project · new node · new capability → Vulcan brings it online. Auriga only routes; Vulcan does the setup. This separation is deliberate — the routing policy and the provisioning policy evolve independently.

## Planner / Runner separation

Every Vulcan command that touches external state follows the same internal pattern:

```
Command (bin/vulcan.mjs)
  └─ Planner (lib/*.mjs)          ← pure, testable logic
       └─ Runner (lib/exec.mjs)   ← injectable side-effects
```

**Planner** functions (`planProvision`, `probeState`, etc.) receive the current observed state and return a description of what needs to happen — a list of steps, a plan object. They never make network calls or touch the filesystem directly.

**Runner** (`lib/exec.mjs`) shells out to `gh`, `git`, and `multica`. It is passed as a parameter (`run`) to every Planner function that needs it. In unit tests, a fake `run` is injected instead, so the full provisioning logic can be exercised without a real GitHub account or internet connection.

```js
// Production: real run
await provision({ repo: 'mdostal/my-god' }, { run: realRun });

// Test: injected fake
await provision({ repo: 'mdostal/my-god' }, { run: fakeRun });
```

This makes Vulcan's provisioning logic 100% unit-testable.

## Adapter model

Vulcan's workspace sync surface uses a pluggable adapter layer defined in `lib/adapters/base.mjs`. Every adapter implements the same `WorkspaceAdapter` contract:

```js
{
  capabilities()              // returns what methods this adapter supports
  dispatch(req)               // { method, params } → result
}
```

Supported methods (the `WorkspaceAdapter` set):

| Method | Description |
|--------|-------------|
| `createWorkspace` | Create a workspace entity in the target system |
| `getWorkspace` | Fetch workspace metadata |
| `syncProject` | Register or update a project within the workspace |

Built-in adapters live in `lib/adapters/`:

| Adapter | File | Status |
|---------|------|--------|
| Multica | `multica.mjs` | Implemented |
| Pantheon reconciler | `pantheon-reconcile.mjs` | Implemented |
| Pantheon | `pantheon.mjs` | Implemented |
| Linear | `linear.mjs` | Interface stub (not yet implemented) |
| Jira | `jira.mjs` | Interface stub (not yet implemented) |

A custom adapter is a plain `.mjs` file that exports `capabilities()` and `dispatch(req)`. Pass its path to `--adapter`:

```bash
vulcan workspace sync my-workspace --adapter ./my-adapter.mjs
```

`loadAdapter()` in `base.mjs` handles both built-in names and filesystem paths, so the calling code is identical in both cases.

### Error codes

All adapters share the same 8-code ABI error vocabulary (defined in `base.mjs`):

| Code | Meaning |
|------|---------|
| `NOT_FOUND` | Requested resource does not exist |
| `AUTH_FAILURE` | Credentials missing or rejected |
| `RATE_LIMIT` | Provider is rate-limiting requests |
| `UNKNOWN_METHOD` | Adapter does not know this method |
| `OPERATION_UNSUPPORTED` | Adapter knows the method but can't do it |
| `INTERNAL_ERROR` | Unexpected failure inside the adapter |
| `TIMEOUT` | Request timed out |
| `NO_ADAPTER` | No adapter was configured at all |

Plus one Vulcan-only code, `INVALID_ADAPTER_CONFIG`, raised before the adapter is even loaded (e.g., a bad path or missing field in the config).

## Runtime model and Pantheon integration

Vulcan runs as a containerized **one-shot runner** ([ADR 0001](decisions/0001-pant-899-runtime-ui-maintain.md), PANT-899). When a story's `target_repo:` isn't provisioned, Pantheon triggers a Vulcan run for that repo. The run provisions it, reports the result and exits. Vulcan is not a long-running service and does not poll. Auriga does not call Vulcan directly; its unwired `vulcan-hook.mjs` is being deleted (PANT-2114).

The container (PANT-2113) and the pantheon-v2 trigger (PANT-2117) are in progress. Until they land, Vulcan is run as a CLI.

The key contract: by the time Vulcan reports a repo ready, an agent can immediately `git clone`, create a `dev` branch, and open a PR — no manual setup required.

`maintain()` will follow the same model: event-triggered one-shot runs, with branch-policy and CI scaffold drift checked first (PANT-2115).

## Workspace model

A workspace is a lightweight entity that groups related repos together with shared metadata (name, description, branding). Workspaces live in `workspaces.yaml` in the project root. Each workspace has:

- An `id` (string slug)
- A `name` and optional `description`
- A `projects` list (list of `owner/repo` slugs)
- A `checklist` object tracking onboarding completeness

The workspace sync command (`vulcan workspace sync`) reads `workspaces.yaml`, loads the named adapter, and calls `syncProject` once per repo in the workspace. A single project failure does not abort the rest — errors are collected and reported in the final output.

## Desktop app (Tauri)

!!! note "Frozen except settings (PANT-899, ADR 0002)"
    `web/`, `server/` and `src-tauri/` get bug fixes only, no new UI features, except the settings screens. See [ADR 0001](decisions/0001-pant-899-runtime-ui-maintain.md) and [ADR 0002](decisions/0002-vulcan-settings-ui.md).

The `web/` directory contains a dashboard UI (Vite + React). The `server/index.mjs` is a Fastify API server that mirrors the workspace commands over HTTP. These two are bundled into a native desktop app using Tauri:

```
npm run tauri dev    # dev mode: web dev server + sidecar API
npm run tauri build  # release bundle
```

The Tauri shell spawns `server/index.mjs` as a sidecar process on launch and kills it on quit. This matches the Pantheon's distribution pattern: every god ships as a local desktop app, not a public web host.

## Test strategy

Vulcan's tests are Node `--test` suites (`test/**/*.test.mjs`) for the MJS library modules, using injected `run()` to avoid real network calls. Run them with `npm test`. The `web/` dashboard has its own Vitest suite (`npm --prefix web test`). Tests run locally (GitHub Actions is not used), enforced via `husky` pre-commit hooks; the merge gate is Pantheon's `gate_steps`.
