# Vertical Plan: vulcan-propagation-and-import (revision 2)

Each slice leaves Vulcan in a genuinely more-capable, working state.

## Slice 1 — Shared primitives (foundation, not directly user-visible alone)

`runHttp()` (layer 1) + the dispatch-and-defer mechanism (layer 2: `multica issue create` + `POST /api/decisions`). **Working state after this slice:** Vulcan can file a real Consus decision from a dispatched task's output — proven with a real, minimal end-to-end test (dispatch something trivial, confirm a real decision appears in Consus) before either real consumer (naming, branding) is built on top.

## Slice 2 — Standalone bootstrap complete

`resolve-name`, `setup-branding` (both consume slice 1), `seed-dev-branch`, `configure-branch-policy`, `setup-vision`'s scaffold, and the new `vulcan kickoff` command (the real, interactive north-star step). **Working state after this slice:** `vulcan provision <repo>` (or a bare name-optional invocation) takes ANY repo — Pantheon or not — from nothing to: named (via a real Consus decision if not given), branded (via a dispatched `/plugin-hive:brand-system` run, decision surfaced the same way), a real `dev`/`main` CI/CD convention enforced via GitHub's own repo settings, and a vision scaffold ready for the operator's own `vulcan kickoff` pass whenever they're ready. This is the operator's own "standalone capable" bar, met in full, independent of anything Pantheon-specific.

## Slice 3 — Vulcan's own memory, extended

Layer 5: per-item status tracking for all 10 checklist items (not just v1's original 5), in the existing flat-file meta-manifest. **Working state after this slice:** `vulcan status <repo>` reports real, complete state across everything slices 1-2 (and, once built, layer 4) can do — the foundation import mode's safety property rests on.

## Slice 4 — Pantheon integration layer

`link-pantheon-repos`, `register-gods-yaml`, `create-multica-project`, `register-mnemosyne-scope`, `create-dispatch-agent` (layer 4, `--pantheon-home`-gated) — unchanged in substance from revision 1, now built on top of slice 2's real resolved name/branding rather than assuming them. **Working state after this slice:** a Vulcan-provisioned (or imported) repo becomes a real, first-class Pantheon god — registered, visible to every container, given a real Multica project, and immediately dispatchable — the operator's original "work can be assigned" bar, met in full.

## Slice 5 — Import mode (capstone)

`vulcan import <owner/repo>`, built on slices 1-4's now-complete `probeState()` coverage, plus import-specific guards (`--no-seed`/`--no-seed-dev` defaults, `--verify-only` preview). **Working state after this slice:** the operator's full original ask, both new and existing repos reaching the same complete end state, with a safe, reviewable preview path.

## Deferred, explicitly out of scope for this epic

- Consus knowledge-graph integration (v1's own `v-05`, still `pending`) — real, separate, lower priority, independently pickupable later.
- Using Mnemosyne itself (rather than the flat-file manifest) as Vulcan's own memory — a real, deliberately-deferred idea (design-discussion §5, item 4), compatible with but not required by this epic's chosen approach.
