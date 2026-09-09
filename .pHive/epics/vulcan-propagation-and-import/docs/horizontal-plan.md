# Horizontal Plan: vulcan-propagation-and-import

## Layers

1. **Execution primitives** (`lib/exec.mjs`) — one new addition: `runHttp(method, url, body)`, a thin `fetch` wrapper with a timeout, matching `run()`'s own existing `{code, stdout, stderr}`-shaped return so callers don't need two different result-handling conventions. Needed by exactly one step (`register-mnemosyne-scope`) — every other new step shells out via the existing `run()` to the `multica` CLI, confirmed real (`project create/list/get`, `agent create/list/get`).

2. **Provisioning steps** (`lib/provision.mjs`) — five new cases in the existing `provision()` step switch, five new corresponding `probeState()` detections, five new `planProvision()` gap-checks. This is the layer that does the real work; every step here is additive to the existing switch/detection pattern, not a rewrite of it.

3. **Cross-repo write path** — a real, distinct sub-concern of `register-gods-yaml` specifically (the only step touching a git repo other than the one being provisioned): resolve `--pantheon-home`/`VULCAN_PANTHEON_HOME`, read+patch `pantheon.gods.yaml` in place (preserve YAML formatting/comments — a naive full-file rewrite would nuke the file's own extensive inline documentation, confirmed present when this session read it directly), commit, push to `main`.

4. **CLI surface** (`bin/vulcan.mjs`) — new `import` command (reuses `provision()`'s internals with import-specific defaults), new flags on both `provision`/`import` (`--pantheon-home`, `--workspace`, `--verify-only` on `import` only), updated `status`/`usage` text.

## Cross-layer dependencies

- Layer 2's `register-gods-yaml` step depends on layer 2's `create-multica-project` step's output (the real project ID) — sequencing matters within the step list, not just across layers.
- Layer 4's `import` command depends on layer 2's probeState detections being real for ALL five new steps (not just the original five) — import mode's entire safety property (never re-doing/corrupting already-correct state) rests on this.
- Layer 1 is a hard prerequisite for exactly one layer-2 step (`register-mnemosyne-scope`); every other layer-2 step only needs the `run()` primitive that already exists.
