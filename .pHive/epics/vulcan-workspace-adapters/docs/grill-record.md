---
round_number: 1
unresolved_count: 0
---

# Grill Record: vulcan-workspace-and-dashboard

Self-adversarial review of `docs/design-discussion.md` against the real
constraints already established this session (vertical-slice-must-leave-a-
working-state, per-epic PR/ship cadence, no live external calls during
implementation).

## Finding 1 — convention violation: two epics' worth of engineering
conflated into one

**Description:** The design bundles workspace-entity backend logic (same
engineering discipline as everything shipped so far: `lib/*.mjs`, injectable
`run()`, node:test) together with a brand-new front-end application
(React/Vite/Tauri — zero prior code, a materially different discipline and
review surface) and a brand-identity pipeline (a Hive-skill dispatch, not
code at all). This epic's own established PR/ship cadence is per-epic, not
per-slice — bundling all of it into one epic means the backend work (which
is ready to build now, directly continuing shipped work) waits on front-end
scaffolding risk (§ Risk 1 in the design doc) before it can ship.

**Resolution:** Split at the epic boundary, not just the slice boundary.
This epic (`vulcan-workspace-adapters`) covers §2a (workspace entity), §2b
(adapter ABI), the Multica adapter, the Pantheon adapter, and §2c (local API
server) — everything backend, CLI/API-testable, no new front-end tooling. A
follow-up epic (`vulcan-brand-and-dashboard`) covers §2d (dashboard
front-end), §2e (Tauri wrapper), §2f (brand identity), and §2g (dogfooding
close) — it depends on this epic's API server existing, matching the
operator's own stated order (workspace/adapters mentioned first, front-end
"also" second).

## Finding 2 — hidden assumption: the metrics screen has no data behind it
yet

**Description:** §2d's dashboard design describes a metrics screen that
"surfaces the `metric:` blocks already being written into every story YAML"
as if this were free — but no aggregation logic exists anywhere in this
codebase today. Scanning `.pHive/epics/*/stories/*.yaml` for `metric:`
blocks and correlating them against `.pHive/metrics/events/*.jsonl` is real,
non-trivial new logic.

**Resolution:** Moved out of this epic's scope entirely (it's a
`vulcan-brand-and-dashboard` concern per Finding 1's split) — noted here so
that epic's own planning doesn't repeat the same free-lunch assumption. When
that epic is planned, a metrics-aggregation module is its own story, not a
sub-task of a dashboard screen.

## Non-blocking notes (not counted in unresolved_count)

- **Verified sound, not challenged:** treating the workspace as a sibling
  flat-file entity (new `workspaces.yaml`, not merged into the existing
  per-repo `repos.yaml`) avoids the exact "mixed-shape single file" hazard
  that would have made both harder to maintain — correctly separated in the
  original design, no change needed.
- **Verified sound:** decoupling from `pant-124`'s resolution (operator
  decision 1) holds regardless of the epic split — neither resulting epic
  gains or loses a dependency on it.
