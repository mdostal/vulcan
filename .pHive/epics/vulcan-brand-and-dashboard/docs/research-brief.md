# Research Brief: vulcan-brand-and-dashboard

## What exists today (confirmed 2026-09-11)

**Shipped this session:** `vulcan-v1-provisioning` (v0.2.0), `vulcan-propagation-and-import`
(v0.3.0, standalone bootstrap + `--pantheon-home`-gated Pantheon integration),
and `vulcan-workspace-adapters` (v0.4.0) — a workspace entity
(`lib/workspace.mjs`), a pluggable adapter ABI (`lib/adapters/base.mjs`) with
real Multica and Pantheon adapters plus Linear/Jira stubs, and a local
Fastify API server (`server/`, `npm run dev:server`) exposing the full
workspace/sync/project-status surface over HTTP. **This is the real,
working foundation this epic's front-end builds against — not a
hypothetical.** Zero front-end code exists anywhere in this repo yet.

**Carried over from prior research this session (sibling-god pattern,
spot-checked: Consus, Mnemosyne, Portunus, Janus, Auriga, Heimdall):**

- Every mature god keeps two decoupled surfaces: a public GitHub Pages
  docs/marketing site (Vulcan already has one — `docs/index.html` etc., from
  the v1 epic's PAN-7161 story) and an interactive product dashboard shipped
  as a **Tauri desktop app**, never deployed to a public web host.
- Front-end framework varies (Consus: React 18 + Vite + TS, uses
  `@xyflow/react` for graph views; Portunus: Next.js; Mnemosyne/Janus:
  vanilla JS). Consus is the most complete example and the direct pattern to
  mirror, including its `@xyflow/react` dependency for a project map/graph
  view.
- Only Consus has run a complete brand-system pipeline
  (`.pHive/brand/{brand-system.yaml, logo-concepts.yaml, brand-guide.html}`
  mirrored at `branding/`) — every other god just has an inline SVG favicon.
  Vulcan doing this properly establishes, not copies, an ecosystem convention.
- No god uses Vercel. Portunus's `release-desktop.yml` is the one
  fully-built signed-desktop-release pipeline in the ecosystem.

**Operator's own words (2026-09-11), the reason this epic exists:**

> "vulcan, just like the other gods, requires a front end and a deployable
> app so you can work with it for creating, discussing the creations and
> metrics, setting up defaults, etc... we'll need a true brand with icons
> etc and github page etc so we can get this fully out... once there, that
> also prefaces and gives a solid initial for the pantheon to pull in vulcan
> and help tie in the parts."

> "I called this out and keep saying that none of my frameworks come
> without an interface" — every Pantheon god ships with a real front-end as
> standing scope; this is not a per-project decision (see memory
> `feedback_gods-always-have-ui`).

## Known constraint

The `openai-image` MCP tool (used by `/plugin-hive:logo-exploration` to
generate real logo concept images) was disconnected in this session at
planning time. This does not block planning or most of this epic's stories —
only the specific logo-generation story needs it live at execution time.
