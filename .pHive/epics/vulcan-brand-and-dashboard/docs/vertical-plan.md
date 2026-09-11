# Vertical Plan: vulcan-brand-and-dashboard

Each slice leaves Vulcan in a genuinely more-capable, working state.

## Slice 1 — Front-end scaffold + workspace list/create (proves the stack)

Layer 1 + the workspace-list/create half of layer 3. **Working state:** `npm
run dev:web` (alongside the already-shipped `npm run dev:server`) serves a
real page listing/creating workspaces against the real API — the whole
web-app-talks-to-server stack proven end to end before anything more
elaborate is built on top.

## Slice 2 — Server extensions + workspace detail/edit

Layer 2 + the rest of layer 3. **Working state:** an operator can view and
edit a workspace's metadata/branding/vision fields and its defaults/config
through the dashboard, not just the CLI.

## Slice 3 — Project map

Layer 4. **Working state:** the "visual dependency graph/dashboard" called
out explicitly this session — a real, working graph view of a workspace's
projects.

## Slice 4 — Adapter sync UI

Layer 5. **Working state:** an operator can trigger and observe an adapter
sync from the dashboard, not just the CLI — the dashboard now surfaces
everything the CLI can do for a workspace.

## Slice 5 — Tauri desktop wrapper

Layer 6. **Working state:** `vulcan-dashboard` is a real, launchable desktop
app, matching every other Pantheon god's shipped distribution pattern.

## Slice 6 — Brand identity

Layer 7. **Working state:** Vulcan has a real logo/brand guide, and its
public GitHub Pages site reflects it. Independent of slices 1-5 — can be
executed in any order relative to them.

## Slice 7 — Dogfooding close (capstone)

Layer 8. **Working state:** Vulcan is a real, registered Pantheon god —
`pantheon.gods.yaml` entry, Multica project, Mnemosyne scope, dispatch
agent — closing the loop the operator described at the start of this work.

## Deferred, explicitly out of scope for this epic

- Metrics screen / aggregation layer — no data source exists yet (carried
  forward from `vulcan-workspace-adapters`'s own grill record).
- Signed desktop release pipeline (code-signing, auto-update) — slice 5
  ships a working dev/build loop; a Portunus-style signed release workflow
  is an explicit fast-follow.
