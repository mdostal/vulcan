# Vertical Plan: vulcan-propagation-and-import

Each slice leaves Vulcan in a genuinely more-capable, working state — no slice is "half a feature."

## Slice 1 — Mnemosyne propagation (smallest real increment)

`runHttp()` primitive (layer 1) + `register-mnemosyne-scope` step (layer 2), wired into `provision()`'s existing planner. **Working state after this slice:** `vulcan provision <repo>` (or a manual `vulcan status` gap-check) makes the repo's own recall/remember scope real in Mnemosyne — directly extending this session's own just-shipped Mnemosyne-mandate work to repos beyond the original 7. Smallest slice; proves the one genuinely new execution primitive works before anything else depends on it.

## Slice 2 — Container visibility

`link-pantheon-repos` step (local filesystem only, no new primitive). **Working state after this slice:** a Vulcan-provisioned repo's checkout is visible inside every containerized god's `/repos` mount (Mnemosyne, core-api's repo-access facade, etc.) with zero pantheon-v2 redeploy — closes the real, silent gap this epic's own research found (v1's `DEFAULT_CODE_ROOT` checkout was never actually reachable from any container).

## Slice 3 — "Work can be assigned"

`create-multica-project` + `create-dispatch-agent` steps (both same `multica` CLI shell-out capability). **Working state after this slice:** a provisioned/imported repo gets a real Multica project and a real, dispatchable build agent (instructions derived live from `auriga-build`, so it inherits the Mnemosyne mandate and any future template changes automatically) — the operator's own "work can be assigned" bar is met.

## Slice 4 — Full gods.yaml registration

`register-gods-yaml` step (the cross-repo commit+push path), sequenced after slice 3 so the real Multica project ID from that slice is available to write into the entry. **Working state after this slice:** a provisioned/imported repo is a complete, first-class entry in `pantheon.gods.yaml` — the single source of truth every other Pantheon reconciler (`god-project-reconciler.ts`, `god-review-automation-reconciler.ts`, the release-currency checker) already reads.

## Slice 5 — Import mode (capstone)

`vulcan import <owner/repo>` (layer 4), built on top of all four prior slices' now-real `probeState()` detections, plus import-specific defaults (`--no-seed` default, `--verify-only` preview mode). **Working state after this slice:** the operator's full original ask is met — new repos AND existing repos both reach the same "fully propagated, work can be assigned" end state, with a safe, reviewable preview path for anything already real.

## Deferred, explicitly out of scope for this epic

- Workspace-per-tenant-aware routing beyond the plumbed-through `--workspace`/`--profile` flag (waits on the operator's real `pant-124` decision; this epic's flag just avoids blocking on it).
- Consus knowledge-graph integration (`v-05`, still `pending` from v1) — real, but a separate, smaller, lower-priority extension not part of the operator's stated ask this round; can be picked up independently later without touching this epic's work.
