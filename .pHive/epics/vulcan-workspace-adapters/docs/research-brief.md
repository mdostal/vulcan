# Research Brief: vulcan-workspace-and-dashboard

## What exists today (confirmed 2026-09-11)

**Vulcan itself:** a working Node/TS CLI (`bin/vulcan.mjs` + `lib/*.mjs`, plus an
in-progress `src/**/*.ts` layer) implementing `provision`/`status`/`verify`/
`drift-check`/`import`/`kickoff`/`skill install`/`mcp add`. Two epics shipped
(v0.3.0): the core provisioning orchestrator with rollback, and a standalone
bootstrap + `--pantheon-home`-gated Pantheon-integration layer (`link-pantheon-repos`,
`register-gods-yaml`, `create-multica-project`, `register-mnemosyne-scope`,
`create-dispatch-agent`). All of this is CLI-only — zero front-end code exists.
Vulcan already has a public GitHub Pages docs/marketing site
(`docs/index.html`, `docs/styles.css`, `docs/vision.md`, `docs/architecture.md`,
shipped in the v1 epic's PAN-7161 story) — this is the "explainer" surface, not
a product UI.

**Sibling god pattern (spot-checked: Consus, Mnemosyne, Portunus, Janus,
Auriga, Heimdall), confirmed consistent across every repo that has a mature
front-end:**

- Every god keeps **two decoupled surfaces**. (1) A public docs/marketing
  GitHub Pages site, either an implicit single `docs/index.html` served by
  branch settings (Mnemosyne, Auriga, Heimdall, Vulcan's own existing site) or
  an explicit Pages-Action/mkdocs deploy (Janus, Portunus). (2) An actual
  interactive **product dashboard**, wrapped as a **Tauri desktop app**
  (`src-tauri/` + a web front-end packaged into it), which is **never**
  deployed to a public web host (no Vercel anywhere in this ecosystem) — it
  ships as a signed desktop binary via a tag-triggered release workflow
  (Portunus's `release-desktop.yml` is the one fully-built example) or runs
  locally in dev.
- Front-end framework varies per god — Consus: React 18 + Vite + TS (uses
  `@xyflow/react` for graph views — directly relevant prior art for a project
  map). Portunus: Next.js (App Router). Mnemosyne/Janus: vanilla JS/HTML/CSS,
  no framework. There is no single mandated framework across the ecosystem.
- A local backend server pairs with the front-end where the god has real
  domain logic to expose: Consus has `server/` (Fastify) alongside `web/`
  (React), run together via `concurrently`. This is the shape Vulcan's own
  provisioning/workspace logic would need too — the CLI's `lib/*.mjs`
  functions become the thing a local API server wraps for the dashboard to
  call, rather than the dashboard reimplementing that logic in JS/browser
  code.
- Brand: **only Consus has run a complete brand-system pipeline** — real
  `.pHive/brand/{brand-system.yaml, logo-concepts.yaml, brand-guide.html}`
  plus a human-browsable mirror at `branding/` with a README, and a
  Consus-recorded decision ("Monogram logo concept, approved 2026-09-10").
  Every other god (including Vulcan) has no formal brand asset convention —
  just an inline SVG favicon on the docs page. Vulcan doing this properly
  would establish, not copy, an ecosystem-wide convention.

**Existing adapter/plugin precedent (from prior research this session):**

- Hive's `task-tracking-dispatch` (`hive/lib/task-tracking-dispatch/`): a
  clean request/response ABI — `dispatch({method, params})`, a mandatory
  first `capabilities` call returning `{abi_version, hierarchy,
  supported_states, ...}`, 5 ABI error codes + 3 Hive-virtual codes, `gate_mode`
  (warning/hard), config-driven loading (`adapter: "github"|"linear"|"multica"|
  <filesystem path>`), credential propagation via env vars set right before a
  dynamic `import()`. **Scoped strictly to tickets/stories** — no
  `createWorkspace`/`createProject` method exists anywhere in this ABI.
- Pantheon's `core/plugins/god-project-reconciler.ts`: not request/response —
  a periodic reconcile loop (`core/runners/reconciler.ts`, `setInterval`)
  diffing declared state (`pantheon.gods.yaml`) against real downstream state
  (Multica) and creating/repairing what's missing, writing results back
  atomically (tmp+rename). `MulticaBoardAdapter.createProject({title,
  description}) -> MulticaProject` is the actual project-creation primitive —
  the piece missing from Hive's ABI.
- **`pant-124`** is an already-open, independently-tracked decision in
  pantheon-v2 about workspace hierarchy above individual gods — `gods.yaml`
  today is a flat list, no workspace/org/company entity exists anywhere in
  that data model. Vulcan's own `lib/provision.mjs` already carries a
  forward-referencing comment about this exact gap.
- Multica itself has a **native** workspace concept (`multica workspace
  switch`, `MULTICA_WORKSPACE_ID`, `--workspace-id`/`--workspace`,
  `--profile` for full multi-org isolation) — pre-existing entities you
  switch into, not created via the CLI surfaces referenced in Vulcan's docs
  so far.

## Operator decisions already made this session (2026-09-11)

1. Vulcan's new workspace entity is **Vulcan-native** (own metadata,
   adapter-translated out) — not directly a Multica workspace. Decouples
   Vulcan from `pant-124`'s still-open resolution.
2. Adapter shape: **request/response as the primary contract** (mirroring
   Hive's ABI, extended with workspace/project-creation methods), with
   **reconcile-style periodic calls layered on top specifically for
   Pantheon** (matching Pantheon's own existing reconciler idiom rather than
   forcing it into a pure request/response shape).
3. v1 adapter scope: **Multica + Pantheon only** — both have real, proven
   CLI/code precedent in this ecosystem already. Linear/Jira get the
   interface defined (so a third adapter is a clean drop-in later) but no
   real implementation yet.
4. The "project map" is a **real visual dependency graph/dashboard**, not
   just CLI output — this requires the real front-end described above.
5. **Every Pantheon god requires a real front-end/interface as standing
   scope** — this is not a per-project decision to ask about.
6. Once brand + front-end + workspace/adapter layer exist, the natural close
   is **dogfooding**: run Vulcan's own `--pantheon-home` registration flow
   (already shipped: `link-pantheon-repos`, `register-gods-yaml`,
   `create-multica-project`, `register-mnemosyne-scope`,
   `create-dispatch-agent`) on Vulcan itself, pulling Vulcan into Pantheon for
   real and tying in the pieces the operator described.
