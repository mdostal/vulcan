# Structured Outline: vulcan-brand-and-dashboard

## 1. Summary

Vulcan's first front-end: a React/Vite dashboard consuming the already-shipped
`server/` API, wrapped in a Tauri desktop app matching every other Pantheon
god's distribution pattern. Paired with a real brand identity (via the
existing Hive brand-system pipeline) and closed out by dogfooding — Vulcan
registering itself into Pantheon using its own propagation/adapter layers.

## 2. Approach detail (per layer)

See `horizontal-plan.md` §Layers 1-8 for the full breakdown; summarized here
only where story-writing needs more precision:

- **API client (layer 1):** a single `web/src/api.ts` module, typed thin
  wrappers per endpoint, base URL from `import.meta.env.VITE_API_URL`
  (defaulting to `http://localhost:4200`), matching Vite's standard env-var
  convention.
- **Server PATCH routes (layer 2):** `PATCH /workspaces/:id` accepts a
  partial `{metadata?, branding?, vision?}` body, merges into the existing
  entry (never wholesale-replaces), returns the updated entry. `/config` and
  `/profile` routes are simple read/write wrappers around the existing YAML
  files `/hive:kickoff` already manages — no new schema invented.
- **Tauri sidecar (layer 6):** the Tauri shell's `tauri.conf.json` declares
  `server/index.mjs` as an external binary/sidecar process, started on app
  launch and killed on app quit — the standard Tauri sidecar pattern, not a
  custom process-management layer.

## 3. File manifest

| File | Change |
|---|---|
| `web/package.json`, `web/vite.config.ts`, `web/tsconfig.json` | new front-end tooling, mirrored from Consus |
| `web/src/api.ts` | API client module |
| `web/src/screens/WorkspaceList.tsx`, `WorkspaceDetail.tsx`, `ProjectMap.tsx`, `Config.tsx` | dashboard screens |
| `server/index.mjs` | extend with PATCH routes |
| `src-tauri/tauri.conf.json`, `src-tauri/src/main.rs` | Tauri scaffold |
| `.pHive/brand/*`, `branding/*` | brand-system + logo-exploration output |
| `docs/index.html`, `docs/styles.css` | updated with approved brand |
| `package.json` (root) | new `dev:web`/`build:web`/`tauri` scripts |

## 4. Risk Registry

| ID | Risk | Severity | Mitigation |
|---|---|---|---|
| R-1 | Front-end tooling from zero — first slice pays real setup cost | medium | Mirror Consus's actual config files, don't invent new tooling choices |
| R-2 | `openai-image` MCP unavailable at planning time, needed for logo-exploration | medium | Story is independently re-runnable; skill degrades gracefully on image-gen failure per its own documented contract; doesn't block other stories |
| R-3 | Tauri sidecar process management (start/stop `server/` alongside the desktop app) is new territory for this codebase | low | Verified Rust/Cargo toolchain present (grill round 1); standard Tauri sidecar pattern, not custom |
| R-4 | Dogfooding close has real external side effects (PR against pantheon-v2, real Multica project, real Mnemosyne scope) | high | Last story, explicit human confirmation required at execution time, never auto-run by `/execute`'s fake-backed cycle |
| R-5 | `PATCH /workspaces/:id` merge semantics could silently clobber fields if not carefully scoped | medium | Explicit partial-merge (not replace) acceptance criteria in that story; dedicated test for "unspecified fields survive a PATCH" |

## 5. Elicitation

**Q1: Does this epic need a real backend redesign, or thin extensions?**
A: Thin extensions only (layer 2) — the same "no business logic in server/"
discipline already established in `vulcan-workspace-adapters` holds here.

**Q2: Is the metrics screen in scope?**
A: No — carried forward as explicitly deferred from
`vulcan-workspace-adapters`'s own grill record (no aggregation layer exists).

**Q3: Does the Tauri wrapper need a signed release pipeline in this epic?**
A: No — a working dev/build loop is the bar for this epic; signing/
auto-update is an explicit fast-follow, matching Portunus's own maturity
curve rather than gold-plating.

**Q4: Does the dogfooding close get auto-executed as part of `/execute`?**
A: No — it's the epic's capstone story but requires explicit human
confirmation at execution time (real external side effects), same
convention already established for the previous epic's own risky steps.

## 6. Scale confirmation

**Large** (confirmed, unchanged from design discussion §3): a brand-new
front-end application stack, new server surface, a brand-identity pipeline,
and a real operational capstone step.
