# Design Discussion: vulcan-brand-and-dashboard

## 0. Prelude

Follows directly from `vulcan-workspace-adapters` (shipped as v0.4.0), which
was itself split off from a broader original design (see that epic's
grill-record §Finding 1) specifically so this front-end/brand work could be
planned and executed against a *real, already-working* API rather than a
hypothetical one. `server/` (Fastify) already exposes workspace CRUD, sync,
and project status over HTTP — this epic's dashboard is the first real
consumer of it.

## 1. Goal

Operator's own words (2026-09-11): Vulcan needs "a front end and a
deployable app so you can work with it for creating, discussing the
creations and metrics, setting up defaults, etc," "a true brand with icons
etc and github page etc so we can get this fully out," and this state then
"prefaces and gives a solid initial for the pantheon to pull in vulcan and
help tie in the parts." Every Pantheon god ships with a real front-end as
standing scope — not a question to re-litigate per project.

Four things, in dependency order: (1) a product dashboard (React/Vite,
matching Consus's stack) consuming the already-shipped API server; (2) a
Tauri desktop wrapper, matching every other god's shipped distribution
pattern; (3) a real brand identity (logo, colors, guide) via the existing
Hive brand-system pipeline; (4) the dogfooding close — Vulcan registering
itself into Pantheon for real, using its own propagation/adapter layers.

## 2. Proposed approach

### 2a. Dashboard front-end (new — `web/`)

React 18 + Vite + TypeScript, matching Consus's stack exactly (the only
sibling god with a fully-built React+Vite+Tauri front-end to mirror config
files from — copy its `vite.config.ts`/`tsconfig.json` shape rather than
inventing new tooling choices). Talks to `server/`'s already-shipped API
(`http://localhost:4200` by default). Screens, each backed by an existing,
real endpoint:

- **Workspace list/create** — `GET/POST /workspaces`.
- **Workspace detail** — `GET /workspaces/:id` + `/status`: metadata,
  branding, vision (editable forms — writing back requires new `PATCH`
  endpoints this epic adds to `server/`, since today's server is read/create
  only for those fields), project list.
- **Project map** — a `@xyflow/react` graph of a workspace's projects (the
  "visual dependency graph/dashboard" called out explicitly earlier this
  session), backed by `GET /workspaces/:id` (projects list) +
  `GET /workspaces/:id/projects/:owner/:repo/status` per node (the
  already-shipped 15-item provisioning checklist, surfaced as node detail on
  click/hover).
- **Adapter sync** — a button per workspace triggering
  `POST /workspaces/:id/sync`, showing per-project results.
- **Defaults/config editor** — reads/writes `hive.config.yaml` and
  `project-profile.yaml` (new, small server endpoints this epic adds — thin
  wrappers, same "no business logic in server/" discipline already
  established).
- **Metrics** — deferred to its own later story/epic (see design-discussion
  Finding 2 in `vulcan-workspace-adapters`'s own grill record — no
  aggregation layer exists yet; this epic does NOT build one preemptively).

### 2b. Local API server extensions (`server/`, extends existing)

A handful of new thin routes the dashboard's edit screens need that today's
read/create-only server doesn't have: `PATCH /workspaces/:id` (metadata/
branding/vision field updates), `GET/PATCH /config` (hive.config.yaml),
`GET/PATCH /projects/:owner/:repo/profile` (project-profile.yaml). Same
discipline as the existing server code: thin routing over existing
lib/ read/write functions, no new business logic invented here.

### 2c. Tauri desktop wrapper (new — `src-tauri/`)

Matches every other god's shipped pattern — wraps the `web/` build, `server/`
runs as a local sidecar process the Tauri shell spawns (matching how a
desktop app needs its own backend running locally, not a separate manual
step). Scaffold + working `tauri dev`/`tauri build` loop in this epic; a
signed release pipeline (Portunus's `release-desktop.yml` is the reference)
is an explicit fast-follow, not blocking.

### 2d. Brand identity (new — `.pHive/brand/` + `branding/`)

Runs `/plugin-hive:brand-system` then `/plugin-hive:logo-exploration`
against Vulcan itself, producing the same artifact shape Consus already has.
The GitHub Pages docs site (already shipped) gets updated to reflect the
approved brand once decided — not rebuilt from scratch. **Known constraint:**
`/plugin-hive:logo-exploration` needs the `openai-image` MCP tool, which was
disconnected at planning time — this story is written to degrade gracefully
(the skill itself is documented as non-blocking/best-effort on image
generation failure) and can be re-run once the tool is available; it does
not block the rest of this epic.

### 2e. Dogfooding close (capstone — operational, not code)

Run `vulcan provision mdostal/vulcan --pantheon-home <path>` for real against
Vulcan's own already-existing repo — registering it in `pantheon.gods.yaml`
(via the real cross-repo PR flow), creating its Multica project, registering
its Mnemosyne scope, creating its dispatch agent. Per this epic's own
established convention, this is a deliberate, final, human-confirmed
operational action — not something `/execute`'s fake-backed test cycle
triggers automatically.

## 3. Scale assessment

**Large.** A brand-new front-end application (React/Vite/Tauri — zero prior
code), new server routes, a brand-identity pipeline, and a real operational
dogfooding step. Full H/V planning + structured outline warranted (this is
qualitatively different engineering discipline from the three prior
Node/TS-only epics).

## 4. Risks

- **Front-end from zero.** No existing React/Vite/Tauri tooling in this
  repo. Mitigation: mirror Consus's actual config files, don't invent new
  tooling choices.
- **`openai-image` MCP unavailable at planning time.** Mitigation: §2d above
  — the logo-exploration story degrades gracefully and is independently
  re-runnable; does not block other stories.
- **Dogfooding step has real external side effects** (a real PR against
  pantheon-v2, a real Multica project, a real Mnemosyne scope). Mitigation:
  explicitly the LAST story, requiring explicit human confirmation at
  execution time, never auto-run.
- **Server PATCH endpoints (2b) are new backend surface inside a
  front-end-focused epic.** Mitigation: kept deliberately thin (same
  discipline as the already-shipped GET/POST routes) — a few small stories,
  not a redesign of `server/`.

## 5. Open questions

None blocking. The front-end-is-standing-scope question is resolved (see
research brief). Signed desktop release pipeline timing is an explicit
fast-follow per §2c, not gold-plated into this epic.

## 6. Dependencies

- `vulcan-workspace-adapters` (shipped, v0.4.0) — `server/`'s existing
  routes this epic's dashboard consumes and extends.
- `/plugin-hive:brand-system` + `/plugin-hive:logo-exploration` (existing
  Hive skills; the latter needs `openai-image` MCP live at execution time).
