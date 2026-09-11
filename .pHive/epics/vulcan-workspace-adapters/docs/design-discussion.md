# Design Discussion: vulcan-workspace-adapters

## 0. Prelude

Follows directly from `vulcan-propagation-and-import` (shipped as v0.3.0): that
epic gave Vulcan a `--pantheon-home`-gated registration flow for individual
repos/gods, but no entity above a single repo. This epic adds that entity (a
workspace, holding a list of projects, adapter-backed sync to Multica and
Pantheon).

**Revision 1 (grill round 1, resolved):** the original draft also included a
brand-new front-end dashboard, a Tauri desktop wrapper, a brand-identity
pipeline, and the dogfooding registration close — four things requiring a
materially different engineering discipline (frontend/UI, desktop packaging,
brand dispatch) than the backend logic in §2 below, bundled against this
project's own per-epic PR/ship cadence. Split at the epic boundary: this epic
is backend-only (workspace entity + adapter ABI + Multica/Pantheon adapters +
a local API server for the dashboard to eventually call). The front-end,
Tauri wrapper, brand pipeline, and dogfooding close move to a follow-up epic,
`vulcan-brand-and-dashboard`, which depends on this epic's API server.

## 1. Goal

Operator's own words (2026-09-11), the workspace/adapter portion:

> "we should be able to tie in something (linear, jira, multica, etc) and
> create basically a workspace / company level with the metadata, branding,
> overview, vision, etc and then we should be able to add a map and list of
> projects and import or create inside of there... pantheon will obfuscate
> and tie in and allow similar creation — we will use it's adapter plugin
> patterns for creating and integrating with it for these creation levels."

A workspace entity above individual repos — metadata, a scaffold for
branding/vision (content authored later, same scaffold-only discipline as
`setup-vision`), a list of projects — synced out to external systems through
a pluggable adapter, not hardcoded to any one of them. Project-level
checklists already exist (the 15-item `probeState`/`planProvision` checklist
the last epic built); this epic adds the workspace-level equivalent.

## 2. Proposed approach

### 2a. Workspace entity (Vulcan-native, backend logic — `lib/`)

A workspace is a new top-level Vulcan concept, sibling to (not replacing) the
existing per-repo meta-manifest. Stored the same way that manifest already
is — a flat file, extended, not a new storage system:
`Dostal-Pantheon-Hive-v1/workspaces.yaml`. Shape:

```yaml
workspaces:
  - id: <slug>
    name: <display name>
    metadata: { description, created_at }
    branding: { logo_ref, primary_color, ... }   # scaffold-only, like setup-vision
    vision: { goal, audience, expected_scale, pain_points }  # scaffold-only
    projects: [<repo-slug>, ...]                  # the "list"
    checklist:
      has_metadata: done | missing
      has_branding: done | pending-decision | missing
      has_vision: done | missing
      has_adapters: done | missing
```

`vulcan workspace create <name>`, `vulcan workspace list`, `vulcan workspace
add-project <workspace> <repo>` (attach an existing/imported repo),
`vulcan workspace status <workspace>` (the workspace-level checklist,
mirroring `vulcan status <repo>`'s project-level one). Every mutation
funnels through the same injectable `run()`/`runHttp()` primitives already
established — no new execution pattern, just a new entity type reusing the
existing one.

### 2b. Adapter ABI (backend logic — `lib/adapters/`)

Mirrors Hive's `task-tracking-dispatch` shape (`dispatch({method, params})`,
a mandatory first `capabilities()` call, ABI error codes, `gate_mode`), which
is the only proven pluggable-adapter precedent in this ecosystem — but
extends it with the method group Hive's ABI is missing:
`createWorkspace`, `getWorkspace`, `syncProject`. v1 ships two adapters:

- **Multica adapter** (`lib/adapters/multica.mjs`): request/response, shells
  out via the existing `run()` to `multica project create`/`multica project
  list` (already proven in the last epic's `create-multica-project` step) —
  this adapter is largely a thin, testable wrapper around what already
  exists, not new capability.
- **Pantheon adapter** (`lib/adapters/pantheon.mjs`): same
  `dispatch`/`capabilities` contract for the request/response half (used for
  one-shot calls like "register this workspace"), but the workspace-level
  `syncProject` method is designed to also be called **periodically** by a
  caller that behaves like Pantheon's own `god-project-reconciler.ts` — diff
  declared workspace state against `pantheon.gods.yaml`, repair gaps,
  write results back. This is the "both" answer from this session's own
  decision: one ABI, two calling patterns, matching what each side actually
  needs rather than forcing symmetry.
- Linear/Jira: interface only (the same `dispatch`/`capabilities` shape a
  third adapter would implement) — no real implementation, no live API
  research, in this epic. A stub file with a clear `NOT_IMPLEMENTED` error
  demonstrates the seam without inventing untested integration code.

### 2c. Local API server (new — `server/`)

Mirrors Consus's `server/` (Fastify) + `web/` split — the one sibling god
with both halves fully built. Wraps the existing `lib/*.mjs` + new
`lib/adapters/*.mjs` functions as a small local HTTP API
(`workspace.create`, `workspace.list`, `workspace.status`, `project.import`,
`project.status`, `adapter.sync`) that a future dashboard will call. This is
deliberately thin — no business logic lives in `server/`, only routing +
serialization; the actual logic stays in `lib/`, callable identically from
the CLI or the server (same pattern the CLI already uses: pure logic,
injectable side effects). No front-end is built in this epic — the server
exists and is tested (HTTP-level tests against the same injected-fake
pattern used throughout) so `vulcan-brand-and-dashboard` has a real,
working API to build against from day one of that epic.

### 2d-2g. Deferred to `vulcan-brand-and-dashboard`

Dashboard front-end (React/Vite/`@xyflow/react` project map, metrics,
defaults editor), Tauri desktop wrapper, brand identity pipeline
(`/plugin-hive:brand-system` + `/plugin-hive:logo-exploration`), and the
dogfooding close (`vulcan provision mdostal/vulcan --pantheon-home <path>`
against Vulcan's own real repo) — all out of scope here, planned as their own
epic once this one ships.

## 3. Scale assessment

**Medium.** A new backend entity, a new adapter ABI extending existing
precedent, two adapter implementations, and a thin local API server — all
the same engineering discipline (Node/TS, injectable side effects, node:test)
as everything shipped so far. No new tooling, no new front-end stack. H/V
planning warranted (multiple layers, cross-cutting through `lib/provision.mjs`
and the new `server/`), but not the full structured-outline ceremony a Large
epic requires.

## 4. Risks

- **Adapter ABI scope creep.** Extending Hive's ABI with workspace-creation
  methods risks scope drift into redesigning Hive's own module (a different
  repo/package). Mitigation: Vulcan's adapter ABI is its own, freestanding
  module (`lib/adapters/`) — inspired by Hive's shape, not a shared
  dependency on it. No changes to plugin-hive's own code in this epic.
- **Pantheon adapter's dual calling pattern is unproven.** No other adapter
  in this ecosystem is called both request/response AND periodically by the
  same interface. Mitigation: keep the ABI itself calling-pattern-agnostic
  (it's just `dispatch`/`capabilities`); the periodic-caller behavior lives
  entirely in a thin wrapper script, easy to change later without touching
  the ABI.
- **Server built ahead of any consumer.** `server/` is built and tested in
  this epic with no real front-end calling it yet (that's next epic).
  Mitigation: test at the HTTP layer directly (supertest-style requests
  against the running Fastify instance) so the server is proven correct on
  its own terms, not dependent on a future front-end to validate it.

## 5. Open questions

None blocking — the operator's decisions from this session (workspace is
Vulcan-native; adapter ABI is request/response + periodic-for-Pantheon; v1
ships Multica + Pantheon only, Linear/Jira interface-only) resolve every
material fork for this epic's scope.

## 6. Dependencies

- `vulcan-propagation-and-import` (shipped, v0.3.0) — `create-multica-project`
  and the `--pantheon-home` registration steps the Multica/Pantheon adapters
  wrap.
- No dependency on `pant-124` resolving — this epic's workspace entity is
  deliberately decoupled from it.
