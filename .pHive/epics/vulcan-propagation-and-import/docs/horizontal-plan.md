# Horizontal Plan: vulcan-propagation-and-import (revision 2)

## Layers

1. **Execution primitives** (`lib/exec.mjs`) — one new addition, shared across BOTH the standalone and Pantheon-integration layers: `runHttp(method, url, body)`, a thin `fetch` wrapper with a timeout, matching `run()`'s own existing `{code, stdout, stderr}`-shaped return. Needed by exactly two callers: `register-mnemosyne-scope` (Mnemosyne's `POST /lanes`) and the shared dispatch-to-Consus mechanism (`resolve-name`/`setup-branding`'s `POST /api/decisions`, Consus's real, confirmed REST API). Every other new step across both layers shells out via the existing `run()` to `gh`/`git`/`multica` CLIs — all real, confirmed subcommands.

2. **Dispatch-and-defer primitive** (new, shared by `resolve-name` + `setup-branding`) — `multica issue create` (task dispatch to a naming/branding-focused agent) + `runHttp POST /api/decisions` (file the resulting options as a real Consus decision). This is genuinely a small new shared capability, not duplicated per-step — build once, both checklist items call it with a different task brief/decision payload.

3. **Standalone bootstrap steps** (`lib/provision.mjs`, extends the existing step switch) — `resolve-name`, `seed-dev-branch`, `configure-branch-policy`, `setup-branding`, `setup-vision` (scaffold-only). Layer 3 depends on layer 2 for two of its five steps; the other three (`seed-dev-branch`, `configure-branch-policy`, `setup-vision`'s scaffold) only need the existing `run()`.

4. **Pantheon integration steps** (`lib/provision.mjs`, same switch, `--pantheon-home`-gated) — `link-pantheon-repos`, `register-gods-yaml`, `create-multica-project`, `register-mnemosyne-scope`, `create-dispatch-agent`. Unchanged from revision 1's already-resolved design.

5. **Vulcan's own memory** (extends v1's existing meta-manifest) — per-item status tracking (done/missing/pending-Consus-decision) for every step in layers 3 and 4, read by `probeState()`, the thing that makes `planProvision()`'s gap-detection real for all 10 new items, not just the original 5.

6. **CLI surface** (`bin/vulcan.mjs`) — 10 new independent subcommands (one per checklist item, both layers) alongside the existing full `provision`/new `import` runs; a new `vulcan kickoff` command (the real, interactive north-star-questions step); updated flags (`--pantheon-home`, `--workspace`, `--verify-only`, `--name`).

## Cross-layer dependencies

- Layer 3's `resolve-name`/`setup-branding` depend on layer 2 (dispatch-and-defer) existing first.
- Layer 4's `register-gods-yaml` depends on layer 4's `create-multica-project` (needs the real project ID) and, for the repo's resolved name, on layer 3's `resolve-name` having already completed (a decision made, not pending).
- Layer 6's `import` command depends on layer 5 (memory/probeState) covering ALL of layers 3 and 4's steps, not just v1's original five — this is the real crux of import mode's safety property.
- Layer 1 (`runHttp`) is a hard prerequisite for layer 2 and for `register-mnemosyne-scope`; nothing else needs it.
