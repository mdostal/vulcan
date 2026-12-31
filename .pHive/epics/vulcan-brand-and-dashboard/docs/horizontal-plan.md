# Horizontal Plan: vulcan-brand-and-dashboard

## Layers

1. **Front-end scaffold** (`web/`, new) — Vite + React 18 + TypeScript,
   config mirrored from Consus's own `vite.config.ts`/`tsconfig.json`. A
   thin API client module (`web/src/api.ts`) wrapping fetch calls to
   `server/`'s base URL (env-configurable, default `http://localhost:4200`).
2. **Server extensions** (`server/`, extends the shipped module) —
   `PATCH /workspaces/:id`, `GET/PATCH /config`,
   `GET/PATCH /projects/:owner/:repo/profile`. Same thin-routing discipline
   as the existing routes.
3. **Dashboard screens** (`web/src/screens/`) — workspace list/create,
   workspace detail (metadata/branding/vision forms), defaults/config
   editor. Each screen is a thin consumer of layers 1-2's API client.
4. **Project map** (`web/src/screens/ProjectMap.tsx`) — `@xyflow/react`
   graph view, one node per project, click/hover surfaces the existing
   15-item provisioning checklist.
5. **Adapter sync UI** (`web/src/screens/`, extends workspace detail) — a
   sync button + per-project result display, consuming the already-shipped
   `POST /workspaces/:id/sync`.
6. **Tauri desktop wrapper** (`src-tauri/`, new) — wraps the `web/` build;
   spawns `server/` as a local sidecar process on app start.
7. **Brand identity** (`.pHive/brand/`, `branding/`) — dispatches
   `/plugin-hive:brand-system` then `/plugin-hive:logo-exploration`; updates
   the existing `docs/index.html` GitHub Pages site with the approved brand.
8. **Dogfooding close** (operational, no new files) — runs Vulcan's own
   `--pantheon-home` registration against itself.

## Cross-layer dependencies

- Layer 3 depends on layers 1-2 (needs the API client and the PATCH routes
  its edit forms call).
- Layer 4 depends on layer 1 only (read-only, uses already-shipped GET
  routes from `vulcan-workspace-adapters`).
- Layer 5 depends on layer 1 only (uses the already-shipped POST /sync
  route).
- Layer 6 depends on layers 1-5 all existing (wraps the finished web app).
- Layer 7 is independent of layers 1-6 — a Hive-skill dispatch, not code;
  can run in parallel with front-end work.
- Layer 8 depends on layer 7 (branding informs the dogfooding registration's
  own metadata) and on `vulcan-propagation-and-import`'s already-shipped
  `--pantheon-home` steps (external dependency, not built here).
